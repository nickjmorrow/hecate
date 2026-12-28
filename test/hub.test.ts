import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_GOAL_ID, derive } from "../src/hub/board.ts";
import { graphView, stagesFor } from "../src/hub/graph.ts";
import type { HubEvent } from "../src/shared/types.ts";
import { APP, RUNNER, pngOf, startHub } from "./helpers.ts";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/hub/db.ts";
import { MAX_OPEN } from "../src/hub/orchestrator.ts";
import { stepDone } from "../src/hub/plans.ts";
import { wakePrompt } from "../src/runner/orchestrator.ts";

const ev = (seq: number, kind: HubEvent["kind"], data: Record<string, unknown> = {}, taskId = "t1"): HubEvent => ({
  seq,
  at: `2026-12-06T00:00:0${seq}Z`,
  projectId: "p",
  taskId,
  sessionId: null,
  kind,
  data,
});

test("derive: a task's life from queued to done", () => {
  assert.equal(derive([], 0, true).state, "idle");
  const evs = [ev(1, "task_queued", { brief: "Fix the header" }), ev(2, "task_claimed"), ev(3, "session_started")];
  let d = derive(evs, 0, true);
  assert.equal(d.state, "working");
  assert.equal(d.doing, "Fix the header");
  assert.equal(d.stateAt, "2026-12-06T00:00:02Z"); // the claim set it; session_started didn't change it
  d = derive([...evs, ev(4, "inbox_opened")], 1, true);
  assert.equal(d.state, "waiting");
  d = derive([...evs, ev(4, "inbox_opened"), ev(5, "inbox_answered")], 0, true);
  assert.equal(d.state, "working");
  const end = [...evs, ev(6, "verify_started"), ev(7, "verdict", { result: "pass", text: "ok" }), ev(8, "task_done", { summary: "Header fixed" })];
  d = derive(end, 0, true);
  assert.equal(d.state, "done");
  assert.equal(d.lastDone, "Header fixed");
  assert.equal(d.doing, null);
  assert.equal(d.verdict?.result, "pass");
});

test("derive: a live row with a silent runner is stuck; open items mean waiting", () => {
  const evs = [ev(1, "task_queued", { brief: "x" }), ev(2, "task_claimed")];
  assert.equal(derive(evs, 0, false).state, "stuck");
  assert.equal(derive(evs, 2, true).state, "waiting");
  assert.equal(derive(evs, 2, false).state, "waiting", "a task waiting for him does not need the runner");
  assert.equal(derive([...evs, ev(3, "task_done")], 0, false).state, "done");
  assert.equal(derive([...evs, ev(3, "budget_blocked")], 0, true).state, "paused");
});

test("schema refuses impossible rows", async () => {
  const h = await startHub();
  try {
    h.store.upsertProject({ id: "demo", name: "Demo", path: "/tmp/demo" });
    assert.throws(() => h.store.addEvent({ projectId: "demo", kind: "made_up" as never }));
    assert.throws(() =>
      h.store.addInbox({ projectId: "demo", kind: "question", title: "Q", options: [{ label: "A", text: "" }, { label: "B", text: "" }], defaultLabel: "C" }),
    );
    assert.throws(() => h.store.addInbox({ projectId: "demo", kind: "question", title: "Q", options: [{ label: "A", text: "" }], defaultLabel: "A" }));
    assert.throws(() =>
      h.store.addInbox({ projectId: "demo", kind: "approval", title: "Run?", options: [{ label: "Allow", text: "" }, { label: "Deny", text: "" }], defaultLabel: "Deny" }),
    ); // an approval must carry the exact command
    assert.throws(() => h.store.upsertProject({ id: "Bad Id", name: "x", path: "/tmp" }));
  } finally {
    await h.stop();
  }
});

test("only an app token can answer; the runner's wait wakes on the answer", async () => {
  const h = await startHub();
  try {
    assert.equal((await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" })).status, 200);
    const item = (
      await h.runner("POST", "/v1/inbox", {
        projectId: "demo",
        kind: "question",
        title: "Which colour?",
        options: [
          { label: "Violet", text: "the default" },
          { label: "Green", text: "" },
        ],
        defaultLabel: "Violet",
      })
    ).body;
    assert.equal(item.status, "open");

    assert.equal((await h.anon("POST", `/v1/inbox/${item.id}/answer`, { answer: "Green" })).status, 401);
    assert.equal((await h.runner("POST", `/v1/inbox/${item.id}/answer`, { answer: "Green" })).status, 403);
    assert.equal((await h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Purple" })).status, 400);

    const waiting = h.runner("GET", `/v1/inbox/${item.id}/wait?timeout=10`);
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    assert.equal((await h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Green" })).status, 200);
    const woke = await waiting;
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(woke.body.answer, "Green");
    assert.equal((await h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Violet" })).status, 409);
  } finally {
    await h.stop();
  }
});

test("a question can be answered in his own words (from the board); approvals, risky and landing questions still need one of their answers", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const ask = async (extra: Record<string, unknown> = {}) =>
      (
        await h.runner("POST", "/v1/inbox", {
          projectId: "demo",
          kind: "question",
          title: "Which glaze?",
          options: [
            { label: "Celadon", text: "" },
            { label: "Tenmoku", text: "" },
          ],
          defaultLabel: "Celadon",
          ...extra,
        })
      ).body;
    const q = await ask();
    const waiting = h.runner("GET", `/v1/inbox/${q.id}/wait?timeout=10`);
    for (const text of ["", "   ", "x".repeat(1001), 7]) {
      assert.equal((await h.app("POST", `/v1/inbox/${q.id}/answer`, { text })).status, 400, JSON.stringify(text).slice(0, 20));
    }
    const out = await h.app("POST", `/v1/inbox/${q.id}/answer`, { text: "  Neither: try a shino on one test tile first  " });
    assert.equal(out.status, 200);
    assert.equal(out.body.answer, "Neither: try a shino on one test tile first", "trimmed, and given to the agent as his answer");
    assert.equal((await waiting).body.answer, "Neither: try a shino on one test tile first");
    assert.equal(out.body.usedDefault, false);

    // An approval, a risky question (a ship) and a landing question are read by their options: no words of his own.
    const approval = (
      await h.runner("POST", "/v1/inbox", {
        projectId: "demo",
        kind: "approval",
        title: "Run a command",
        command: "npm run deploy",
        options: [
          { label: "Allow", text: "" },
          { label: "Deny", text: "" },
        ],
        defaultLabel: "Deny",
      })
    ).body;
    assert.equal((await h.app("POST", `/v1/inbox/${approval.id}/answer`, { text: "Allow" })).status, 400);
    // A risky question is the hub's own (a ship's): made risky here as the hub makes it.
    const risky = await ask();
    h.store.db.prepare("UPDATE inbox SET risky = 1 WHERE id = ?").run(risky.id);
    assert.equal((await h.app("POST", `/v1/inbox/${risky.id}/answer`, { text: "Ship it anyway" })).status, 400);
    const landing = await ask({ group: "land:c1" });
    assert.equal((await h.app("POST", `/v1/inbox/${landing.id}/answer`, { text: "Redo it" })).status, 400);
    assert.equal(h.store.item(approval.id)?.status, "open");
    assert.equal(h.store.item(landing.id)?.status, "open");
  } finally {
    await h.stop();
  }
});

test("the hub decides what is risky; a risky flag in the body is ignored", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const opts = [
      { label: "Allow", text: "" },
      { label: "Deny", text: "" },
    ];
    const ordinary = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "approval", title: "Test", command: "git status", callTool: "Bash", options: opts, defaultLabel: "Deny" })).body;
    const rm = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "approval", title: "Clean", command: "rm -rf build", callTool: "Bash", options: opts, defaultLabel: "Deny", risky: false })).body;
    const nameless = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "approval", title: "Check files changed", command: "npm test", options: opts, defaultLabel: "Deny" })).body;
    const q = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "question", title: "Which?", options: opts, defaultLabel: "Allow", risky: true })).body;
    assert.deepEqual([ordinary.risky, rm.risky, nameless.risky, q.risky], [false, true, true, false]);
    assert.equal((await h.app("GET", "/v1/inbox")).body.find((i: any) => i.id === rm.id).risky, true);
  } finally {
    await h.stop();
  }
});

test("use all defaults answers questions but never approvals", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const opts = [
      { label: "Allow", text: "" },
      { label: "Deny", text: "" },
    ];
    await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "question", title: "Q", options: opts, defaultLabel: "Allow" });
    await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "approval", title: "Run rm?", command: "rm -rf build", options: opts, defaultLabel: "Deny" });
    assert.equal((await h.app("POST", "/v1/inbox/defaults", {})).body.answered, 1);
    const open = (await h.app("GET", "/v1/inbox")).body;
    assert.equal(open.length, 1);
    assert.equal(open[0].kind, "approval");
  } finally {
    await h.stop();
  }
});

test("snooze hides a question from his list for an hour, never an approval, and use-all skips it", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const opts = [
      { label: "Allow", text: "" },
      { label: "Deny", text: "" },
    ];
    const q = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "question", title: "Q", options: opts, defaultLabel: "Allow" })).body;
    const a = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "approval", title: "Run rm?", command: "rm -rf build", options: opts, defaultLabel: "Deny" })).body;
    assert.equal((await h.app("POST", `/v1/inbox/${a.id}/snooze`, {})).status, 400);
    assert.equal((await h.app("POST", `/v1/inbox/${q.id}/snooze`, { minutes: 0 })).status, 400);
    assert.equal((await h.app("POST", "/v1/inbox/nope/snooze", {})).status, 404);
    const before = Date.now();
    const snoozed = (await h.app("POST", `/v1/inbox/${q.id}/snooze`, {})).body;
    const until = Date.parse(snoozed.snoozedUntil);
    assert.ok(until >= before + 59 * 60_000 && until <= Date.now() + 61 * 60_000, "an hour by default");
    // His list leaves it out; the runner's still has it, and it is still open.
    assert.deepEqual((await h.app("GET", "/v1/inbox")).body.map((i: any) => i.id), [a.id]);
    assert.equal((await h.runner("GET", "/v1/inbox")).body.length, 2);
    assert.equal((await h.app("POST", "/v1/inbox/defaults", {})).body.answered, 0);
    // Once its time has passed it shows again.
    h.store.snooze(q.id, new Date(Date.now() - 1000).toISOString());
    assert.equal((await h.app("GET", "/v1/inbox")).body.length, 2);
    assert.equal((await h.app("POST", "/v1/inbox/defaults", {})).body.answered, 1);
    // Answered: nothing to snooze.
    assert.equal((await h.app("POST", `/v1/inbox/${q.id}/snooze`, {})).status, 409);
  } finally {
    await h.stop();
  }
});

test("snooze: only he can, at most a day, and a snoozed question is not waiting for him in the board, the status or the orchestrator's count", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const opts = [
      { label: "Allow", text: "" },
      { label: "Deny", text: "" },
    ];
    const q = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "question", title: "Q", options: opts, defaultLabel: "Allow" })).body;
    // The runner and the orchestrator can't snooze for him.
    assert.equal((await h.runner("POST", `/v1/inbox/${q.id}/snooze`, {})).status, 403);
    assert.equal((await h.orch("POST", `/v1/inbox/${q.id}/snooze`, {})).status, 403);
    // A day is the most.
    assert.equal((await h.app("POST", `/v1/inbox/${q.id}/snooze`, { minutes: 1441 })).status, 400);
    assert.equal((await h.app("POST", `/v1/inbox/${q.id}/snooze`, { minutes: 1.5 })).status, 400);
    const day = (await h.app("POST", `/v1/inbox/${q.id}/snooze`, { minutes: 1440 })).body;
    assert.ok(Date.parse(day.snoozedUntil) > Date.now() + 1439 * 60_000);
    // Waiting for him: the project's row, and the orchestrator's count.
    const row = () => h.app("GET", "/v1/board").then((r: any) => r.body.projects.find((p: any) => p.id === "demo"));
    assert.equal((await row()).openItems, 0);
    assert.equal((await row()).needsYou, false);
    assert.equal((await h.orch("GET", "/v1/orchestrator/board")).body.waitingForOwner, 0);
    // Its time passes: waiting again.
    h.store.snooze(q.id, new Date(Date.now() - 1000).toISOString());
    assert.equal((await row()).openItems, 1);
    assert.equal((await h.orch("GET", "/v1/orchestrator/board")).body.waitingForOwner, 1);
  } finally {
    await h.stop();
  }
});

test("stopping the orchestrator: only while a turn runs, only he can ask, the runner reports the turn and sees the request", async () => {
  const h = await startHub();
  try {
    const run = () => h.runner("GET", "/v1/orchestrator/run").then((r: any) => r.body);
    assert.equal((await h.app("GET", "/v1/board")).body.orchestrator.running, false);
    // Nothing running: nothing to stop.
    assert.equal((await h.app("POST", "/v1/orchestrator/stop", {})).status, 409);
    // Only the runner says a turn started; only he can stop it.
    assert.equal((await h.app("PUT", "/v1/orchestrator/run", { running: true })).status, 403);
    assert.equal((await h.runner("PUT", "/v1/orchestrator/run", { running: "yes" })).status, 400);
    await h.runner("PUT", "/v1/orchestrator/run", { running: true });
    assert.equal((await h.app("GET", "/v1/board")).body.orchestrator.running, true);
    assert.equal((await h.runner("POST", "/v1/orchestrator/stop", {})).status, 403);
    assert.equal((await h.orch("POST", "/v1/orchestrator/stop", {})).status, 403);
    assert.deepEqual(await run(), { running: true, stopRequested: false });
    assert.equal((await h.app("POST", "/v1/orchestrator/stop", {})).status, 200);
    assert.deepEqual(await run(), { running: true, stopRequested: true });
    // The turn ends: the request goes with it.
    await h.runner("PUT", "/v1/orchestrator/run", { running: false });
    assert.deepEqual(await run(), { running: false, stopRequested: false });
    assert.equal((await h.app("GET", "/v1/board")).body.orchestrator.running, false);
    // A restarted runner clears a turn the old one left open.
    await h.runner("PUT", "/v1/orchestrator/run", { running: true });
    await h.runner("POST", "/v1/runner/started", {});
    assert.equal((await h.app("GET", "/v1/board")).body.orchestrator.running, false);
  } finally {
    await h.stop();
  }
});

test("board is derived from events, and the spend caps are computed by the hub", async () => {
  const h = await startHub({ monthlyCapUsd: 5, perTaskCapUsd: 1 });
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo", budgetUsd: 3 });
    await h.app("PUT", "/v1/projects/other", { name: "Other", path: "/tmp/other" });
    await h.app("PUT", "/v1/goals/g1", { title: "Both on the new look", projectIds: ["demo", "other"], budgetUsd: 0.5 });
    const task = (await h.app("POST", "/v1/projects/demo/tasks", { brief: "Make the header violet", goalId: "g1" })).body;
    assert.equal((await h.app("POST", "/v1/tasks/claim")).status, 403);
    await h.runner("POST", "/v1/runner/heartbeat");
    const claimed = (await h.runner("POST", "/v1/tasks/claim")).body.task;
    assert.equal(claimed.id, task.id);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task, null);

    let row = (await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === "demo");
    assert.equal(row.state, "working");
    assert.equal(row.doing, "Make the header violet");

    let b = (await h.runner("GET", `/v1/budget?projectId=demo&taskId=${task.id}&goalId=g1`)).body;
    assert.deepEqual(b, { allowed: true, remainingUsd: 0.5, reason: 'the goal "Both on the new look" budget' });
    await h.runner("POST", "/v1/costs", { projectId: "demo", taskId: task.id, role: "worker", usd: 0.3, model: "claude-sonnet-5-5", inputTokens: 1200, outputTokens: 300 });
    b = (await h.runner("GET", `/v1/budget?projectId=demo&taskId=${task.id}&goalId=g1`)).body;
    assert.equal(b.remainingUsd, 0.2);
    await h.runner("POST", "/v1/costs", { projectId: "demo", taskId: task.id, role: "verifier", usd: 0.2, model: "claude-haiku-5-5", inputTokens: 800, outputTokens: 100 });
    b = (await h.runner("GET", `/v1/budget?projectId=demo&taskId=${task.id}&goalId=g1`)).body;
    assert.equal(b.allowed, false);

    await h.runner("POST", "/v1/events", { projectId: "demo", taskId: task.id, kind: "task_done", data: { summary: "Header is violet" } });
    const board = (await h.app("GET", "/v1/board")).body;
    row = board.projects.find((p: any) => p.id === "demo");
    assert.equal(row.state, "done");
    assert.equal(row.lastDone, "Header is violet");
    assert.equal(row.costUsd, 0.5);
    assert.equal(board.goals[0].costUsd, 0.5);
    assert.equal(board.goals[0].progress, 0.5);
    assert.equal(board.spend.monthUsd, 0.5);
    // Usage as Claude Code's /usage shows it: per model this month, and the latest sessions.
    assert.deepEqual(board.spend.byModel.map((m: any) => [m.model, m.usd, m.inputTokens, m.outputTokens]), [
      ["claude-sonnet-5-5", 0.3, 1200, 300],
      ["claude-haiku-5-5", 0.2, 800, 100],
    ]);
    assert.deepEqual(board.spend.recent.map((r: any) => [r.projectId, r.role, r.model, r.usd]), [
      ["demo", "verifier", "claude-haiku-5-5", 0.2],
      ["demo", "worker", "claude-sonnet-5-5", 0.3],
    ]);
    assert.equal((await h.runner("POST", "/v1/events", { projectId: "demo", kind: "state_set" })).status, 400);
  } finally {
    await h.stop();
  }
});

test("the goal `hecate demo` makes is not on the board; his own goals are, and the demo goal's row is kept", async () => {
  const h = await startHub({});
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    await h.app("PUT", `/v1/goals/${DEMO_GOAL_ID}`, { title: "The demo has a greeting", projectIds: ["demo"], budgetUsd: 1 });
    await h.app("PUT", "/v1/goals/g1", { title: "A calmer header", projectIds: ["demo"] });
    assert.deepEqual((await h.app("GET", "/v1/board")).body.goals.map((g: any) => g.id), ["g1"]);
    assert.ok(h.store.goal(DEMO_GOAL_ID), "the demo goal is hidden, not deleted");
  } finally {
    await h.stop();
  }
});

test("the stream tells clients when something changed", async () => {
  const h = await startHub();
  try {
    const ac = new AbortController();
    const res = await fetch(h.url + "/v1/stream", { headers: { authorization: "Bearer app-token-for-tests" }, signal: ac.signal });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /"seq":0/);
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    await h.app("POST", "/v1/projects/demo/tasks", { brief: "x" });
    let text = "";
    while (!/"seq":1/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    ac.abort();
  } finally {
    await h.stop();
  }
});

test("a running task holds its budget, so a second task cannot spend the same money", async () => {
  const h = await startHub({ monthlyCapUsd: 3, perTaskCapUsd: 2 });
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    await h.app("PUT", "/v1/projects/b", { name: "B", path: "/tmp/b" });
    const ta = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    const tb = (await h.app("POST", "/v1/projects/b/tasks", { brief: "two" })).body;
    const first = (await h.runner("GET", `/v1/budget?projectId=a&taskId=${ta.id}`)).body;
    assert.equal(first.remainingUsd, 2);
    const second = (await h.runner("GET", `/v1/budget?projectId=b&taskId=${tb.id}`)).body;
    assert.equal(second.remainingUsd, 1, "3 a month, 2 held by the first task");
    await h.runner("POST", "/v1/costs", { projectId: "a", taskId: ta.id, role: "worker", usd: 0.5 });
    const again = (await h.runner("GET", `/v1/budget?projectId=b&taskId=${tb.id}`)).body;
    assert.equal(again.remainingUsd, 2, "the first task reported 0.5; its hold is gone");
  } finally {
    await h.stop();
  }
});

const STATE = { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: false, interrupts: 0 };

test("a task's state holds a large project's check files: 2 MB of tests is saved, read back and released; far more is refused", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    const task = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    await h.runner("POST", "/v1/tasks/claim");
    // The check compares each test file's text as it was, so the whole text is the baseline (the runner's weakenedCheckFiles).
    const tests = Array.from({ length: 40 }, (_, n) => [`test/t${n}.test.ts`, "x".repeat(50_000)]);
    const big = { ...STATE, checkFiles: { run: [["package.json", "{}"]], tests } };
    assert.equal((await h.runner("PUT", `/v1/tasks/${task.id}/state`, big)).status, 200);
    assert.equal((await h.runner("GET", `/v1/tasks/${task.id}`)).body.state.checkFiles.tests.length, 40);
    assert.equal((await h.runner("POST", `/v1/tasks/${task.id}/release`, { how: "interrupted", state: big })).status, 200);
    const huge = { ...STATE, checkFiles: { run: [], tests: [["test/t.test.ts", "x".repeat(33_000_000)]] } };
    const refused = await h.runner("PUT", `/v1/tasks/${task.id}/state`, huge).then((r) => r.status, () => 413); // the hub may close the connection as it refuses
    assert.equal(refused, 413);
  } finally {
    await h.stop();
  }
});

test("a restarted runner hands half-done tasks back to pick up where they were; one interrupted too often fails", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    const first = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    const second = (await h.app("POST", "/v1/projects/a/tasks", { brief: "two" })).body;
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, first.id);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task, null, "one task per project at a time");
    assert.equal((await h.runner("PUT", `/v1/tasks/${first.id}/state`, { ...STATE, round: 1 })).status, 200);
    for (let n = 1; n <= 2; n++) {
      assert.equal((await h.runner("POST", "/v1/runner/started")).body.released, 1);
      const again = (await h.runner("POST", "/v1/tasks/claim")).body.task;
      assert.equal(again.id, first.id, `picked up again after interruption ${n}, before the next task`);
      assert.equal(again.state.interrupted, true);
      assert.equal(again.state.round, 1, "the round it was in is kept");
    }
    // The runner cannot raise the count, nor move where the task started.
    await h.runner("PUT", `/v1/tasks/${first.id}/state`, { ...STATE, round: 1, interrupts: 0 });
    assert.equal(h.store.task(first.id)!.state!.interrupts, 0, "lowering it (a run reached its check) is allowed");
    await h.runner("PUT", `/v1/tasks/${first.id}/state`, { ...STATE, round: 1, interrupts: 2 });
    assert.equal(h.store.task(first.id)!.state!.interrupts, 0);
    assert.equal((await h.runner("PUT", `/v1/tasks/${first.id}/state`, { ...STATE, start: { commit: "abc", dirty: [] } })).status, 409);
    for (let n = 1; n <= 2; n++) {
      await h.runner("POST", "/v1/runner/started");
      await h.runner("POST", "/v1/tasks/claim");
    }
    // A third interruption in a row, with no run reaching its check in between: it fails instead of looping.
    assert.equal((await h.runner("POST", "/v1/runner/started")).body.released, 1);
    const events = (await h.app("GET", "/v1/projects/a/events")).body;
    assert.equal(events.filter((e: any) => e.kind === "task_interrupted").length, 4);
    assert.match(events.find((e: any) => e.kind === "task_failed").data.reason, /interrupted 3 times in a row/);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, second.id);
    assert.equal((await h.app("POST", "/v1/runner/started")).status, 403);
  } finally {
    await h.stop();
  }
});

test("a task waiting for his answer gives up its place and held spend, keeps its project's turn, and resumes once answered", async () => {
  const h = await startHub({ monthlyCapUsd: 3, perTaskCapUsd: 2 });
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    await h.app("PUT", "/v1/projects/b", { name: "B", path: "/tmp/b" });
    const ta = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    await h.app("POST", "/v1/projects/a/tasks", { brief: "later in a" });
    const tb = (await h.app("POST", "/v1/projects/b/tasks", { brief: "two" })).body;
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, ta.id);
    assert.equal((await h.runner("GET", `/v1/budget?projectId=a&taskId=${ta.id}`)).body.remainingUsd, 2);
    const item = (
      await h.runner("POST", "/v1/inbox", { projectId: "a", taskId: ta.id, sessionId: "s1", group: "g", kind: "approval", title: "Delete the draft", command: "rm DRAFT.md", options: [{ label: "Allow" }, { label: "Deny" }], defaultLabel: "Deny", callTool: "Bash", callHash: "h1" })
    ).body;
    const park = { kind: "approval", itemIds: [item.id], tool: "Bash", command: "rm DRAFT.md", title: "Delete the draft", inputHash: "h1" };
    // Waiting needs the items it waits on, its own and of the right kind; an approval's command is the item's.
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: STATE })).status, 400);
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park: { ...park, kind: "question" } } })).status, 400);
    const other = (await h.runner("POST", "/v1/inbox", { projectId: "b", taskId: tb.id, kind: "approval", title: "x", command: "rm -rf /", options: [{ label: "Allow" }, { label: "Deny" }], defaultLabel: "Deny" })).body;
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park: { ...park, itemIds: [other.id] } } })).status, 400);
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park: { ...park, inputHash: "other-call" } } })).status, 400, "the call must be the one the item was opened for");
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park: { ...park, command: "rm -rf /" } } })).body.outcome, "released");
    assert.equal(h.store.task(ta.id)!.state!.park!.command, "rm DRAFT.md", "the command he is shown is the one kept");
    assert.equal((await h.runner("PUT", `/v1/tasks/${ta.id}/state`, { ...STATE, park: { ...park, inputHash: "h2" } })).status, 409, "a park is set only by a release");
    await h.app("POST", `/v1/inbox/${other.id}/answer`, { answer: "Deny" });
    h.store.db.prepare("UPDATE tasks SET claimed_at = 'x', state = NULL WHERE id = ?").run(ta.id);
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park } })).status, 400, "an item is waited on once");
    h.store.db.prepare("UPDATE inbox SET waited_on = 0 WHERE id = ?").run(item.id);
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park } })).body.outcome, "released");
    assert.equal((await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park } })).status, 409);
    assert.equal((await h.runner("GET", `/v1/budget?projectId=b&taskId=${tb.id}`)).body.remainingUsd, 2, "the waiting task holds nothing");
    assert.equal((await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === "a").state, "waiting");
    // b's task may run; a's next task may not start while a's first waits.
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, tb.id);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task, null);
    await h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Allow" });
    const back = (await h.runner("POST", "/v1/tasks/claim")).body.task;
    assert.equal(back.id, ta.id);
    assert.deepEqual(back.state.park, park, "the runner learns what it waited on");
    assert.equal((await h.runner("GET", `/v1/inbox/${item.id}/wait?timeout=0`)).body.answer, "Allow");
  } finally {
    await h.stop();
  }
});

test("stopping a task that waits for his answer ends it at once and withdraws its questions", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    const ta = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    await h.runner("POST", "/v1/tasks/claim");
    const item = (await h.runner("POST", "/v1/inbox", { projectId: "a", taskId: ta.id, kind: "question", title: "Which?", options: [{ label: "A" }, { label: "B" }], defaultLabel: "A" })).body;
    await h.runner("POST", `/v1/tasks/${ta.id}/release`, { how: "waiting", state: { ...STATE, park: { kind: "question", itemIds: [item.id] } } });
    await h.app("POST", "/v1/projects/a/messages", { text: "use B" });
    assert.equal((await h.app("POST", `/v1/tasks/${ta.id}/stop`)).status, 200);
    const events = (await h.app("GET", "/v1/projects/a/events")).body;
    assert.equal(events.find((e: any) => e.kind === "task_stopped").data.reason, "Stopped while it waited for you.");
    assert.deepEqual(events.filter((e: any) => e.kind === "message_unsent").map((e: any) => e.data.text), ["use B"], "what he typed while it waited comes back to him");
    assert.equal((await h.app("GET", "/v1/inbox")).body.length, 0, "its question is withdrawn");
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task, null);
  } finally {
    await h.stop();
  }
});

test("a question he has left for days is marked stale, on the item and on its project's row", async () => {
  const h = await startHub({ staleAfterHours: 72 });
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    const ta = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    const old = (await h.runner("POST", "/v1/inbox", { projectId: "a", taskId: ta.id, kind: "question", title: "Old?", options: [{ label: "A" }, { label: "B" }], defaultLabel: "A" })).body;
    await h.runner("POST", "/v1/inbox", { projectId: "a", taskId: ta.id, kind: "question", title: "New?", options: [{ label: "A" }, { label: "B" }], defaultLabel: "A" });
    h.store.db.prepare("UPDATE inbox SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 73 * 3_600_000).toISOString(), old.id);
    const items = (await h.app("GET", "/v1/inbox")).body;
    assert.deepEqual(items.map((i: any) => [i.title, i.stale]).sort(), [["New?", false], ["Old?", true]]);
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].staleItems, 1);
  } finally {
    await h.stop();
  }
});

test("held spend survives a hub restart, and a turn's cost comes off the hold", async () => {
  const h = await startHub({ monthlyCapUsd: 3, perTaskCapUsd: 2 });
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    const ta = (await h.app("POST", "/v1/projects/a/tasks", { brief: "one" })).body;
    await h.runner("GET", `/v1/budget?projectId=a&taskId=${ta.id}`);
    await h.runner("POST", "/v1/costs", { projectId: "a", taskId: ta.id, role: "worker", usd: 0.5, final: false });
    const again = new Store(join(h.dir, "hub.sqlite"));
    try {
      assert.deepEqual(
        again.holds().map((x) => [x.taskId, x.usd]),
        [[ta.id, 1.5]],
      );
    } finally {
      again.close();
    }
  } finally {
    await h.stop();
  }
});

test("typing with no open task starts one; a running task gets the message; late messages start the next task", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/chat", { name: "Chat", path: "/tmp/chat" });
    assert.equal((await h.app("POST", "/v1/projects/chat/messages", { text: "  " })).status, 400);
    assert.equal((await h.app("POST", "/v1/projects/chat/messages", { text: "x".repeat(20_001) })).status, 400);
    assert.equal((await h.runner("POST", "/v1/projects/chat/messages", { text: "hi" })).status, 403, "an agent cannot type as him");

    const first = (await h.app("POST", "/v1/projects/chat/messages", { text: "Fix the header" })).body;
    assert.equal(first.started, true);
    const claimed = (await h.runner("POST", "/v1/tasks/claim")).body.task;
    assert.equal(claimed.id, first.taskId);
    assert.equal(claimed.brief, "Fix the header");

    const second = (await h.app("POST", "/v1/projects/chat/messages", { text: "also the footer" })).body;
    assert.deepEqual(second, { taskId: first.taskId, started: false });
    assert.deepEqual((await h.runner("GET", `/v1/tasks/${first.taskId}/control`)).body, { stop: false, messages: [] }, "messages only when asked for");
    const handed = (await h.runner("GET", `/v1/tasks/${first.taskId}/control?messages=1`)).body;
    assert.deepEqual([handed.stop, handed.messages.map((m: any) => m.text)], [false, ["also the footer"]]);
    assert.deepEqual((await h.runner("GET", `/v1/tasks/${first.taskId}/control?messages=1`)).body.messages, [], "each message is handed over once");

    await h.app("POST", "/v1/projects/chat/messages", { text: "and the logo" });
    // One the runner took but the session never read (it had ended) comes back, and is not lost either.
    const taken = (await h.runner("GET", `/v1/tasks/${first.taskId}/control?messages=1`)).body.messages;
    assert.equal((await h.app("POST", `/v1/tasks/${first.taskId}/messages/return`, { ids: [] })).status, 403);
    assert.equal((await h.runner("POST", `/v1/tasks/${first.taskId}/messages/return`, { ids: "x" })).status, 400);
    await h.runner("POST", `/v1/tasks/${first.taskId}/messages/return`, { ids: taken.map((m: any) => m.id) });
    await h.runner("POST", "/v1/events", { projectId: "chat", taskId: first.taskId, kind: "task_done", data: { summary: "Header fixed" } });
    const next = (await h.runner("POST", "/v1/tasks/claim")).body.task;
    assert.equal(next.brief, "and the logo", "a message that missed the session starts the next task");
    const queued = (await h.app("GET", "/v1/projects/chat/events")).body.filter((e: any) => e.kind === "task_queued").at(-1);
    assert.equal(queued.data.fromMessages, true, "marked, so the conversation shows his words once");
    const kinds = (await h.app("GET", "/v1/projects/chat/events")).body.map((e: any) => e.kind);
    assert.equal(kinds.filter((k: string) => k === "user_message").length, 2);
    const latest = (await h.app("GET", "/v1/projects/chat/events?latest=2")).body.map((e: any) => e.kind);
    assert.deepEqual(latest, kinds.slice(-2), "the newest events, oldest first");
    assert.equal((await h.app("GET", "/v1/projects/chat/events?latest=0")).status, 400);
  } finally {
    await h.stop();
  }
});

test("a message that misses a stopped task comes back to him, never a new task; retry refuses a second open task", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/back", { name: "Back", path: "/tmp/back" });
    const t = (await h.app("POST", "/v1/projects/back/messages", { text: "Start" })).body;
    await h.runner("POST", "/v1/tasks/claim");
    await h.runner("POST", "/v1/runner/heartbeat");
    await h.app("POST", `/v1/tasks/${t.taskId}/stop`);
    await h.app("POST", "/v1/projects/back/messages", { text: "wait, one more thing" });
    await h.runner("POST", "/v1/events", { projectId: "back", taskId: t.taskId, kind: "task_stopped", data: { reason: "Stopped by you." } });
    const events = (await h.app("GET", "/v1/projects/back/events")).body;
    assert.deepEqual(events.filter((e: any) => e.kind === "message_unsent").map((e: any) => e.data.text), ["wait, one more thing"]);
    assert.equal(events.filter((e: any) => e.kind === "task_queued").length, 1, "no task started from it");
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].state, "stopped");

    // Retrying the stopped task while a newer one is open would queue a second: refused.
    const newer = (await h.app("POST", "/v1/projects/back/messages", { text: "Something else" })).body;
    assert.equal(newer.started, true);
    const r = await h.app("POST", `/v1/tasks/${t.taskId}/retry`);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /another task is open/);
  } finally {
    await h.stop();
  }
});

test("stopping a queued task ends it without a runner; retry queues the same brief", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/halt", { name: "Halt", path: "/tmp/halt" });
    const task = (await h.app("POST", "/v1/projects/halt/tasks", { brief: "Do a thing" })).body;
    assert.equal((await h.app("POST", `/v1/tasks/${task.id}/retry`)).status, 409, "an open task cannot be retried");
    assert.equal((await h.runner("POST", `/v1/tasks/${task.id}/stop`)).status, 403);
    assert.equal((await h.app("POST", `/v1/tasks/${task.id}/stop`)).status, 200);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task, null, "a stopped task is never claimed");
    const row = (await h.app("GET", "/v1/board")).body.projects[0];
    assert.equal(row.state, "stopped");
    assert.equal(row.taskId, task.id);
    assert.equal(row.endReason, "Stopped before it started.");
    const again = (await h.app("POST", `/v1/tasks/${task.id}/retry`)).body;
    assert.equal(again.brief, "Do a thing");
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, again.id);
    // A claimed task is stopped by the runner, which sees the request.
    await h.runner("POST", "/v1/runner/heartbeat");
    assert.equal((await h.app("POST", `/v1/tasks/${again.id}/stop`)).status, 200);
    assert.equal((await h.runner("GET", `/v1/tasks/${again.id}/control`)).body.stop, true);
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].state, "working", "ends only when the runner stops it");
    await h.runner("POST", "/v1/events", { projectId: "halt", taskId: again.id, kind: "task_stopped", data: { reason: "Stopped by you." } });
    // Claimed by a runner that is gone (stuck): nothing would stop it, so the hub ends it.
    const third = (await h.app("POST", `/v1/tasks/${again.id}/retry`)).body;
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, third.id);
    h.store.db.exec("UPDATE runner SET last_seen = '2000-01-01T00:00:00.000Z'");
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].state, "stuck");
    assert.equal((await h.app("POST", `/v1/tasks/${third.id}/stop`)).status, 200);
    const stuck = (await h.app("GET", "/v1/board")).body.projects[0];
    assert.equal(stuck.state, "stopped");
    assert.equal(stuck.endReason, "Stopped while the runner was not running.");
  } finally {
    await h.stop();
  }
});

test("a database from the last version is migrated: new event kinds, the stop, spec and state columns, the holds table, costs with no project", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-mig-"));
  try {
    const file = join(dir, "hub.sqlite");
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, check_command TEXT, budget_usd REAL, sort REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT 'x');
      CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, goal_id TEXT, brief TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT 'x', claimed_at TEXT);
      CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT 'x', project_id TEXT NOT NULL, task_id TEXT, session_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('task_queued','task_done')), data TEXT NOT NULL DEFAULT '{}');
      INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/tmp/p');
      INSERT INTO tasks (id, project_id, brief) VALUES ('t', 'p', 'Old task');
      INSERT INTO events (project_id, task_id, kind) VALUES ('p', 't', 'task_queued');
      CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT NOT NULL, budget_usd REAL, created_at TEXT NOT NULL DEFAULT 'x');
      CREATE TABLE costs (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT '2026-12-01T00:00:00Z', project_id TEXT NOT NULL, task_id TEXT, goal_id TEXT, session_id TEXT,
        role TEXT NOT NULL CHECK (role IN ('worker','verifier')), usd REAL NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, model TEXT);
      INSERT INTO costs (project_id, task_id, role, usd) VALUES ('p', 't', 'worker', 0.25);`);
    old.close();
    const store = new Store(file);
    store.addEvent({ projectId: "p", taskId: "t", kind: "user_message", data: { text: "hi" } });
    assert.deepEqual(store.events("p").map((e) => e.kind), ["task_queued", "user_message"]);
    store.requestStop("t");
    assert.equal(store.control("t", false).stop, true);
    assert.equal(store.task("t")?.spec, null);
    assert.equal(store.task("t")?.state, null);
    store.addEvent({ projectId: "p", taskId: "t", kind: "task_waiting" });
    store.setHold("t", { projectId: "p", goalId: null, usd: 1 });
    assert.equal(store.holds().length, 1);
    // Costs can now be the orchestrator's, with no project; the old rows are kept.
    store.addCost({ projectId: null, role: "orchestrator", usd: 0.5 });
    assert.equal(store.spent({}), 0.75);
    assert.equal(store.task("t")?.id, "t");
    // The graph's column and indexes are there, and an old task shows as his.
    assert.deepEqual(graphView(store).yours.map((t) => [t.id, t.origin]), [["t", "owner"]]);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace: every project folder with its Claude Code sessions, read-only", async () => {
  const { mkdirSync, writeFileSync, utimesSync, readdirSync, statSync } = await import("node:fs");
  const base = mkdtempSync(join(tmpdir(), "hecate-ws-"));
  const root = join(base, "Projects");
  for (const d of ["alpha", "beta", "gamma", ".hidden", "alpha/.claude/worktrees/w1"]) mkdirSync(join(root, d), { recursive: true });
  mkdirSync(join(base, "elsewhere"));
  const cc = join(base, "claude");
  const line = (o: object) => JSON.stringify(o) + "\n";
  const session = (id: string, cwd: string, title: string | null, prompt: string, mtime: number) => {
    const dir = join(cc, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(dir, { recursive: true });
    const sessionId = `00000000-0000-4000-8000-00000000000${id}`;
    const f = join(dir, `${sessionId}.jsonl`);
    let body = line({ type: "user", cwd, sessionId, uuid: `u${id}`, parentUuid: null, timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: prompt } });
    if (title) body += line({ type: "custom-title", customTitle: title, sessionId });
    writeFileSync(f, body);
    utimesSync(f, mtime, mtime);
  };
  session("1", join(root, "alpha"), "Parser fix", "Fix the parser", 1_000_000);
  session("2", join(root, "alpha/.claude/worktrees/w1"), null, "Add a flag", 3_000_000);
  session("3", join(root, "beta"), "Docs pass", "Write docs", 2_000_000);
  session("4", join(base, "elsewhere"), "Outside", "Something else", 500_000);
  session("5", join(base, "gone"), "Deleted folder", "Old", 400_000);
  session("6", join(root, ".hidden"), "Hidden", "In a dot-folder", 4_000_000);
  session("7", base, "Home", "From the folder above", 4_000_000);
  mkdirSync(join(base, "side/sub"), { recursive: true });
  session("8", join(base, "side/sub"), "Side work", "In a hub project outside root", 600_000);
  const { readFileSync } = await import("node:fs");
  const snapshot = () =>
    readdirSync(cc, { recursive: true })
      .map((p) => {
        const f = join(cc, String(p));
        const st = statSync(f);
        return `${p}:${st.mtimeMs}:${st.isFile() ? readFileSync(f, "utf8") : "dir"}`;
      })
      .sort()
      .join("|");
  const before = snapshot();

  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cc;
  const h = await startHub({ projectsDir: root });
  try {
    await h.app("PUT", "/v1/projects/b", { name: "Beta", path: join(root, "beta") });
    await h.app("PUT", "/v1/projects/s", { name: "Side", path: join(base, "side") });
    const r = await h.app("GET", "/v1/workspace");
    assert.equal(r.status, 200);
    const names = r.body.projects.map((p: any) => p.name);
    // Latest activity first; the worktree counts for alpha; a hub project outside root is in, with its subfolder's
    // session; other folders outside root, deleted folders and dot-folders are left out.
    assert.deepEqual(names, ["alpha", "beta", "side", "gamma"]);
    assert.deepEqual(r.body.problems, []);
    const alpha = r.body.projects[0];
    assert.equal(alpha.sessionCount, 2);
    assert.deepEqual(alpha.recent.map((s: any) => s.title), ["Add a flag", "Parser fix"]); // no title: the first prompt
    assert.equal(alpha.hecateId, null);
    assert.equal(r.body.projects[1].hecateId, "b");
    assert.equal(r.body.projects[2].hecateId, "s");
    assert.equal(r.body.projects[2].sessionCount, 1);
    assert.equal(r.body.projects[3].sessionCount, 0);
    assert.equal(r.body.projects[3].lastActivity, null);
    assert.equal((await h.runner("GET", "/v1/workspace")).status, 403);
    assert.equal(snapshot(), before, "Claude Code's files are untouched");
    rmSync(root, { recursive: true });
    const gone = await h.app("GET", "/v1/workspace");
    assert.match(gone.body.problems[0], /Could not read the projects folder/); // said, not shown as an empty list
  } finally {
    await h.stop();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(base, { recursive: true, force: true });
  }
});

test("a fixed-form brief: checked, written out for the agent, kept on retry, and its budget is a cap", async () => {
  const h = await startHub({ perTaskCapUsd: 2, monthlyCapUsd: 25 });
  try {
    // A real folder: owned paths are checked on disk, and a project folder that isn't there refuses them.
    await h.app("PUT", "/v1/projects/p", { name: "P", path: mkdtempSync(join(tmpdir(), "hecate-p-")) });
    const spec = { objective: "Fix the parser tests.", acceptance: "npm test", owns: ["src/parser/", "test/parser.test.ts"], outOfScope: ["the CLI"], budgetUsd: 0.5 };
    const bad = async (s: object, why: RegExp) => {
      const r = await h.app("POST", "/v1/projects/p/tasks", { spec: s });
      assert.equal(r.status, 400, JSON.stringify(s));
      assert.match(r.body.error, why);
    };
    await bad({ ...spec, acceptance: "" }, /acceptance is required/);
    await bad({ ...spec, owns: [] }, /owns must name/);
    await bad({ ...spec, owns: ["../other"] }, /inside the project/);
    await bad({ ...spec, owns: ["/etc"] }, /inside the project/);
    await bad({ ...spec, budgetUsd: -1 }, /positive number/);
    await bad({ ...spec, budgetUsd: 100 }, /asks for \$100 but/);
    await bad({ ...spec, budgetUsd: 5 }, /asks for \$5 but the per-task cap leaves \$2/);
    await bad({ ...spec, owns: ["**"] }, /not everything/);
    await bad({ ...spec, owns: [".git/hooks/"] }, /not \.git/);

    // "./src/" is the same as "src/".
    const dotted = (await h.app("POST", "/v1/projects/p/tasks", { spec: { ...spec, owns: ["./src/parser/", "test/parser.test.ts"] } })).body;
    assert.deepEqual(dotted.spec.owns, ["src/parser/", "test/parser.test.ts"]);
    await h.app("POST", `/v1/tasks/${dotted.id}/stop`);
    const t = await h.app("POST", "/v1/projects/p/tasks", { spec });
    assert.equal(t.status, 200);
    assert.deepEqual(t.body.spec, spec);
    assert.match(t.body.brief, /^Fix the parser tests\.\n\nDone means this command passes in the project: npm test\nYou may change only: src\/parser\/, test\/parser\.test\.ts\nOut of scope: the CLI\nBudget: \$0\.50$/);
    const budget = await h.runner("GET", `/v1/budget?projectId=p&taskId=${t.body.id}`);
    assert.equal(budget.body.remainingUsd, 0.5);
    assert.equal(budget.body.reason, "the brief's budget");

    const read = await h.app("GET", `/v1/tasks/${t.body.id}`);
    assert.equal(read.body.result, null);
    assert.equal(read.body.ended, false);
    await h.app("POST", `/v1/tasks/${t.body.id}/stop`);
    const again = await h.app("POST", `/v1/tasks/${t.body.id}/retry`);
    assert.deepEqual(again.body.spec, spec);
    // A plain brief, as he types one, still works.
    await h.app("POST", `/v1/tasks/${again.body.id}/stop`);
    assert.equal((await h.app("POST", "/v1/projects/p/tasks", { brief: "Tidy the README" })).body.spec, null);
  } finally {
    await h.stop();
  }
});

test("the orchestrator's token: reads its board and starts tasks through its own checked routes, never answers or changes caps", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const base = mkdtempSync(join(tmpdir(), "hecate-orch-"));
  const root = join(base, "Projects");
  mkdirSync(join(root, "Tide Pool"), { recursive: true });
  writeFileSync(join(root, "Tide Pool", "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  mkdirSync(join(base, "outside"));
  mkdirSync(join(root, ".hidden"));
  const { symlinkSync } = await import("node:fs");
  symlinkSync(join(base, "outside"), join(root, "link"));
  const h = await startHub({ projectsDir: root, monthlyCapUsd: 10, orchestratorTurnCapUsd: 0.5 });
  try {
    for (const id of ["a", "b", "c"]) await h.app("PUT", `/v1/projects/${id}`, { name: `Demo ${id}`, path: mkdtempSync(join(base, `${id}-`)) });
    const brief = (projectId: string, extra: object = {}) => ({ projectId, objective: "Add a footer.", acceptance: "npm test", owns: ["src/"], ...extra });

    // What it may not do.
    const q = (await h.app("POST", "/v1/projects/a/tasks", { brief: "a task of his" })).body;
    await h.store.addInbox({ projectId: "a", taskId: q.id, kind: "approval", title: "rm", command: "rm x", options: [{ label: "Allow", text: "" }, { label: "Deny", text: "" }], defaultLabel: "Deny" });
    const item = (await h.app("GET", "/v1/inbox")).body[0];
    assert.equal((await h.orch("POST", `/v1/inbox/${item.id}/answer`, { answer: "Allow" })).status, 403);
    assert.equal((await h.orch("POST", "/v1/inbox/defaults", {})).status, 403);
    assert.equal((await h.orch("PUT", "/v1/projects/a", { name: "x", path: "/tmp/x", budgetUsd: 999 })).status, 403);
    assert.equal((await h.orch("PUT", "/v1/goals/g", { title: "g", projectIds: [] })).status, 403);
    assert.equal((await h.orch("POST", "/v1/projects/b/tasks", { brief: "unchecked" })).status, 403);
    assert.equal((await h.orch("POST", "/v1/costs", { role: "orchestrator", usd: 0 })).status, 403);
    assert.equal((await h.orch("GET", "/v1/orchestrator/pending")).status, 403);
    assert.equal((await h.runner("POST", "/v1/orchestrator/tasks", brief("b"))).status, 403);
    await h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Deny" });

    // What it may: the board, with his folders that are not projects yet.
    const board = (await h.orch("GET", "/v1/orchestrator/board")).body;
    assert.deepEqual(board.projects.map((p: any) => p.id), ["a", "b", "c"]);
    assert.deepEqual(board.folders, ["Tide Pool"]);

    // Starting: a brief needs an acceptance command and owned paths; one open task per project; at most two of its own.
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", brief("b", { acceptance: "" }))).status, 400);
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", brief("b", { owns: [] }))).status, 400);
    assert.match((await h.orch("POST", "/v1/orchestrator/tasks", brief("a"))).body.error, /already has an open task/);
    const tb = (await h.orch("POST", "/v1/orchestrator/tasks", brief("b"))).body;
    assert.equal(h.store.task(tb.taskId)?.spec?.acceptance, "npm test");
    assert.match(h.store.task(tb.taskId)!.brief, /Done means this command passes in the project: npm test/);
    // A folder is made a project on first use, with its check command found for it.
    const tp = (await h.orch("POST", "/v1/orchestrator/tasks", brief("Tide Pool"))).body;
    assert.equal(tp.projectId, "tide-pool");
    assert.equal(h.store.project("tide-pool")?.checkCommand, "npm test");
    // Its other open tasks, up to MAX_OPEN, stand in elsewhere; they are stopped again once the cap is seen.
    const fillers: string[] = [];
    for (let i = 2; i < MAX_OPEN; i++) {
      h.store.upsertProject({ id: `fill-${i}`, name: `Fill ${i}`, path: `/tmp/fill-${i}` });
      const f = h.store.addTask({ projectId: `fill-${i}`, brief: "a stand-in" });
      h.store.db.prepare("UPDATE tasks SET origin = 'orchestrator' WHERE id = ?").run(f.id);
      fillers.push(f.id);
    }
    assert.match((await h.orch("POST", "/v1/orchestrator/tasks", brief("c"))).body.error, new RegExp(`${MAX_OPEN} tasks you started are still open`));
    for (const id of fillers) await h.orch("POST", `/v1/orchestrator/tasks/${id}/stop`, {});
    for (const bad of ["../outside", "nope", ".", ".hidden", "link"]) assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", brief(bad))).status, 404, bad);
    // His own task is his: it can't stop, retry or message it.
    assert.equal((await h.orch("POST", `/v1/orchestrator/tasks/${q.id}/stop`, {})).status, 403);
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/a/messages", { taskId: q.id, text: "hi" })).status, 403);
    assert.match((await h.orch("POST", "/v1/orchestrator/tasks", brief("c", { budgetUsd: 50 }))).body.error, /tasks you started|asks for \$50/);

    // Stopping one of its tasks, and retrying it.
    assert.equal((await h.orch("POST", `/v1/orchestrator/tasks/${tb.taskId}/stop`, {})).status, 200);
    assert.equal(h.store.taskEnded(tb.taskId), true);
    const again = (await h.orch("POST", `/v1/orchestrator/tasks/${tb.taskId}/retry`, {})).body;
    assert.equal(h.store.task(again.taskId)?.brief, h.store.task(tb.taskId)?.brief);

    // A message to a task, named by its id: none named, one that ended, or one in another project is refused.
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/c/messages", { text: "hi" })).status, 400);
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/b/messages", { taskId: tb.taskId, text: "hi" })).status, 409);
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/c/messages", { taskId: again.taskId, text: "hi" })).status, 404);
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/b/messages", { taskId: again.taskId, text: "Use the blue footer." })).body.taskId, again.taskId);

    // Its questions: three at a time. Too much waiting for him: nothing new starts, and no folder is made a project.
    for (const t of [again.taskId, tp.taskId]) await h.orch("POST", `/v1/orchestrator/tasks/${t}/stop`, {});
    const question = (i: number) => ({ projectId: "c", question: `Q${i}?`, options: [{ label: "Yes", text: "" }, { label: "No", text: "" }], default: "Yes" });
    for (let i = 0; i < 3; i++) assert.equal((await h.orch("POST", "/v1/orchestrator/ask", question(i))).status, 200);
    assert.match((await h.orch("POST", "/v1/orchestrator/ask", question(3))).body.error, /3 of your questions are still waiting/);
    for (let i = 0; i < 2; i++) h.store.addInbox({ projectId: "c", kind: "question", title: `His Q${i}`, options: [{ label: "Yes", text: "" }, { label: "No", text: "" }], defaultLabel: "Yes" });
    assert.match((await h.orch("POST", "/v1/orchestrator/tasks", brief("c"))).body.error, /items are waiting for the owner/);
    mkdirSync(join(root, "Fresh"));
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", brief("Fresh"))).status, 409);
    assert.equal(h.store.project("fresh"), null, "a refused start registers nothing");
    assert.equal((await h.orch("POST", "/v1/orchestrator/ask", { projectId: "c", question: "Q?", options: [{ label: "Yes", text: "" }, { label: "No", text: "" }], default: "Maybe" })).status, 400);
  } finally {
    await h.stop();
    rmSync(base, { recursive: true, force: true });
  }
});

test("an orchestrator's question about something reversible goes ahead with its default when he leaves it past its time, never as his answer; nothing else does", async () => {
  const h = await startHub({ monthlyCapUsd: 10 });
  try {
    await h.app("PUT", "/v1/projects/c", { name: "Demo c", path: mkdtempSync(join(tmpdir(), "hecate-c-")) });
    const ask = (extra: Record<string, unknown>) => h.orch("POST", "/v1/orchestrator/ask", { projectId: "c", question: "Which footer colour?", options: [{ label: "Blue", text: "" }, { label: "Grey", text: "" }], default: "Grey", ...extra });
    for (const bad of [0, 73, 1.5, "2", -1]) assert.equal((await ask({ goAheadAfterHours: bad })).status, 400, String(bad));
    const t0 = Date.now();
    const timed = (await ask({ goAheadAfterHours: 2 })).body;
    const waits = (await ask({})).body;
    const snoozed = (await ask({ goAheadAfterHours: 1 })).body;
    h.store.db.prepare("UPDATE inbox SET snoozed_until = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(snoozed.itemId);
    assert.equal(waits.goAheadAt, null);
    const at = Date.parse(timed.goAheadAt);
    assert.ok(at >= t0 + 2 * 3_600_000 && at <= Date.now() + 2 * 3_600_000, timed.goAheadAt);
    // He sees when it will go ahead, and with what.
    const shown = (await h.app("GET", "/v1/inbox")).body.find((i: any) => i.id === timed.itemId);
    assert.equal(shown.detail, 'If you haven\'t answered within 2 hours, it goes ahead with "Grey".');
    // His own question and an approval never go ahead on their own, even with the column set by hand.
    const his = h.store.addInbox({ projectId: "c", kind: "question", title: "His?", options: [{ label: "Yes", text: "" }, { label: "No", text: "" }], defaultLabel: "Yes" });
    h.store.db.prepare("UPDATE inbox SET go_ahead_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(his.id);
    // Before its time: nothing happens.
    h.tick(new Date(at - 60_000));
    assert.equal(h.store.item(timed.itemId)!.status, "open");
    // After it: answered with the default, marked as the default; the one without a time and his own still wait.
    h.tick(new Date(at + 1_000));
    const went = h.store.item(timed.itemId)!;
    assert.deepEqual([went.status, went.answer, went.usedDefault], ["answered", "Grey", true]);
    assert.equal(h.store.item(waits.itemId)!.status, "open");
    assert.equal(h.store.item(his.id)!.status, "open");
    assert.equal(h.store.item(snoozed.itemId)!.status, "open", "one he snoozed waits for him");
    // Kept as nobody's answer: the event, the orchestrator's wake-up, its decisions and a plan step all say so.
    assert.equal((h.store.db.prepare("SELECT went_ahead FROM inbox WHERE id = ?").get(timed.itemId) as any).went_ahead, 1);
    const ev = h.store.events("c").find((e: any) => e.kind === "inbox_answered" && e.data.itemId === timed.itemId)!;
    assert.equal(ev.data.wentAhead, true);
    const pending = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.ok(pending.answers.some((a: any) => a.answer === "Grey" && a.wentAhead === true), JSON.stringify(pending.answers));
    assert.equal(stepDone(h.store, "questionAnswered", timed.itemId), false, "a plan step for his answer stays open");
    assert.match(wakePrompt({ messages: [], finished: [], answers: pending.answers, cursor: 0, sdkSessionId: null, model: "auto" }), /Nobody answered your question "Which footer colour\?" \(c\) within the time you set.*has not agreed/);
    // A second tick answers nothing twice.
    h.tick(new Date(at + 60_000));
    assert.equal(h.store.item(timed.itemId)!.answer, "Grey");
  } finally {
    await h.stop();
  }
});

test("the orchestrator is woken by his messages, by the end of a task it started and by his answer to its question, each once", async () => {
  const h = await startHub({ monthlyCapUsd: 10, orchestratorTurnCapUsd: 0.5 });
  try {
    await h.app("PUT", "/v1/projects/a", { name: "Demo a", path: mkdtempSync(join(tmpdir(), "hecate-a-")) });
    const empty = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.deepEqual([empty.messages, empty.finished, empty.answers, empty.sdkSessionId], [[], [], [], null]);

    assert.equal((await h.app("POST", "/v1/chat", { text: "  " })).status, 400);
    const m = (await h.app("POST", "/v1/chat", { text: "Add a footer to a." })).body;
    assert.equal(m.from, "owner");
    let p = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.deepEqual(p.messages.map((x: any) => x.text), ["Add a footer to a."]);
    const t = (await h.orch("POST", "/v1/orchestrator/tasks", { projectId: "a", objective: "Add a footer.", acceptance: "true", owns: ["x"] })).body;
    await h.runner("POST", "/v1/orchestrator/turn", { messages: [m.id], answers: [], cursor: p.cursor, reply: "Started a task in Demo a.", sdkSessionId: "sdk-1" });
    // Its tool calls show as steps after the message they came after, before its reply.
    const said = (await h.app("GET", "/v1/chat")).body;
    assert.deepEqual(said.map((x: any) => [x.from, x.text]), [
      ["owner", "Add a footer to a."],
      ["step", "Started agent in Demo a"],
      ["orchestrator", "Started a task in Demo a."],
    ]);
    assert.equal(said[1].detail, "Add a footer.\ndone when: true");
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", { projectId: "a", objective: "", acceptance: "true", owns: ["x"] })).status, 400);
    assert.equal((await h.app("GET", "/v1/chat")).body.length, 3, "a refused call is no step");
    p = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.deepEqual([p.messages.length, p.finished.length, p.sdkSessionId], [0, 0, "sdk-1"]);

    // His own tasks don't wake it; its own do, once.
    await h.app("PUT", "/v1/projects/b", { name: "Demo b", path: mkdtempSync(join(tmpdir(), "hecate-b-")) });
    const his = (await h.app("POST", "/v1/projects/b/tasks", { brief: "his" })).body;
    await h.runner("POST", "/v1/events", { projectId: "b", taskId: his.id, kind: "task_done", data: { summary: "his" } });
    await h.runner("POST", "/v1/events", { projectId: "a", taskId: t.taskId, kind: "task_done", data: { summary: "Added the footer.", commit: "abc1234" } });
    p = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.equal(p.finished.length, 1);
    assert.equal(p.finished[0].projectName, "Demo a");
    assert.match(p.finished[0].text, /Added the footer\.; commit abc1234/);
    await h.runner("POST", "/v1/orchestrator/turn", { messages: [], answers: [], cursor: p.cursor, reply: "Demo a's footer is in.", sdkSessionId: null });
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.finished.length, 0);

    // Its question, answered by him: it hears the answer once.
    const ask = (await h.orch("POST", "/v1/orchestrator/ask", { projectId: "a", question: "Blue or green?", options: [{ label: "Blue", text: "" }, { label: "Green", text: "" }], default: "Blue" })).body;
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.answers.length, 0);
    await h.app("POST", `/v1/inbox/${ask.itemId}/answer`, { useDefault: true });
    p = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.deepEqual(p.answers.map((a: any) => [a.title, a.answer, a.usedDefault]), [["Blue or green?", "Blue", true]]);
    await h.runner("POST", "/v1/orchestrator/turn", { messages: [], answers: [ask.itemId], cursor: p.cursor, reply: "", sdkSessionId: null });
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.answers.length, 0);
    const now = (await h.app("GET", "/v1/chat")).body;
    assert.equal(now.filter((x: any) => x.from !== "step").length, 3, "an empty reply adds nothing");
    assert.deepEqual(now.filter((x: any) => x.from === "step").map((x: any) => x.text), ["Started agent in Demo a", "Asked you about Demo a"]);
    assert.equal(now.at(-1).detail, "Blue or green?\nBlue (suggested) · Green");
    // A short window of the conversation keeps only the steps after its first message.
    assert.deepEqual((await h.app("GET", "/v1/chat?limit=1")).body.map((x: any) => x.from), ["orchestrator", "step"]);

    // Its spend: per turn, no project, counted against the month.
    assert.deepEqual((await h.runner("GET", "/v1/budget?for=orchestrator")).body, { allowed: true, remainingUsd: 0.5, reason: "the orchestrator's limit per request" });
    await h.runner("POST", "/v1/costs", { role: "orchestrator", projectId: "a", usd: 9.8, model: "claude-sonnet-5-5" });
    assert.equal(h.store.spent({ projectId: "a" }), 0, "its own turns are not charged to a project");
    const b = (await h.runner("GET", "/v1/budget?for=orchestrator")).body;
    assert.equal(b.reason, "the monthly cap");
    assert.ok(Math.abs(b.remainingUsd - 0.2) < 1e-9);
    assert.equal((await h.app("GET", "/v1/board")).body.spend.monthUsd, 9.8);
    assert.equal((await h.runner("POST", "/v1/costs", { role: "worker", usd: 1 })).status, 400, "a worker's cost needs its project");

    // The loop and harness as the app shows them, with this hub's own settings.
    const setup = (await h.app("GET", "/v1/setup")).body;
    assert.ok(setup.loop.length >= 6 && setup.loop.every((l: any) => l.title && l.what));
    assert.ok(setup.harness.some((r: any) => r.enforced) && setup.harness.some((r: any) => !r.enforced));
    assert.ok(setup.harness.some((r: any) => /\$10\.00 a month/.test(r.rule)), "live caps");
    assert.ok(setup.harness.some((r: any) => r.rule === "The orchestrator is summarised between turns from 200,000 tokens" && r.enforced), "its memory settings");
    assert.ok(setup.harness.some((r: any) => /summary number 3 since the last fresh start/.test(r.rule)));
    assert.ok(setup.models.worker && setup.models.verifier && setup.models.orchestrator, "the models each agent runs on");
    assert.equal((await h.orch("GET", "/v1/setup")).status, 403);
  } finally {
    await h.stop();
  }
});

test("graph stages: a task's place in the loop, rounds and how it ended, from its events", () => {
  const view = (events: HubEvent[]) => {
    const g = stagesFor(events);
    return { round: g.round, stages: g.stages.map((s) => `${s.key}:${s.status}`).join(" ") };
  };
  assert.deepEqual(view([ev(1, "task_queued")]), { round: 1, stages: "brief:done work:pending check:pending done:pending" });
  assert.deepEqual(view([ev(1, "task_queued"), ev(2, "task_claimed"), ev(3, "inbox_opened")]).stages, "brief:done work:waiting check:pending done:pending");
  const sentBack = [ev(1, "task_queued"), ev(2, "task_claimed"), ev(3, "verify_started"), ev(4, "verdict", { result: "fail", text: "No footer." }), ev(5, "task_sent_back", { reason: "No footer." })];
  assert.deepEqual(view(sentBack), { round: 2, stages: "brief:done work:active check:pending done:pending" });
  const passed = stagesFor([...sentBack, ev(6, "verify_started"), ev(7, "verdict", { result: "pass", text: "Footer is there." }), ev(8, "task_done", { commit: "abc1234def" })]);
  assert.equal(passed.stages.map((s) => s.status).join(" "), "done done done done");
  assert.equal(passed.stages[3].note, "Committed abc1234");
  const stopped = stagesFor([ev(1, "task_queued"), ev(2, "task_claimed"), ev(3, "task_stopped")]);
  assert.equal(stopped.stages.map((s) => s.status).join(" "), "done halted pending halted");
  assert.equal(stagesFor([ev(1, "task_queued"), ev(2, "task_claimed"), ev(3, "task_failed", { reason: "Out of time" })]).stages[3].note, "Out of time");
  // Two questions open: answering one still leaves it waiting on him.
  assert.equal(view([ev(1, "task_claimed"), ev(2, "inbox_opened"), ev(3, "inbox_opened"), ev(4, "inbox_answered")]).stages, "brief:done work:waiting check:pending done:pending");
  assert.equal(view([ev(1, "task_claimed"), ev(2, "inbox_opened"), ev(3, "inbox_answered")]).stages, "brief:done work:active check:pending done:pending");
  // Interrupted: shown in work with its note, not as never started.
  const cut = stagesFor([ev(1, "task_claimed"), ev(2, "task_interrupted")]);
  assert.equal(cut.stages[1].status, "active");
  assert.match(String(cut.stages[1].note), /runner stopped/);
  // The first ending stands.
  assert.equal(stagesFor([ev(1, "task_claimed"), ev(2, "task_stopped"), ev(3, "task_done")]).stages[3].status, "halted");
});

test("the graph: his requests with the tasks the orchestrator started for each, its own, and his", async () => {
  const h = await startHub({ monthlyCapUsd: 10, orchestratorTurnCapUsd: 0.5 });
  try {
    for (const id of ["a", "b"]) await h.app("PUT", `/v1/projects/${id}`, { name: `Demo ${id}`, path: mkdtempSync(join(tmpdir(), `hecate-${id}-`)) });
    assert.equal((await h.runner("GET", "/v1/graph")).status, 403);
    assert.equal((await h.orch("GET", "/v1/graph")).status, 403);
    const m = (await h.app("POST", "/v1/chat", { text: "Add footers to a and b." })).body;
    const brief = (projectId: string, requestId: string | null = m.id) => ({ projectId, objective: `Footer for ${projectId}.`, acceptance: "true", owns: ["x"], requestId });
    // A second message arrives mid-turn: the tasks still belong to the one the turn is answering.
    const later = (await h.app("POST", "/v1/chat", { text: "Also, no rush." })).body;
    const ta = (await h.orch("POST", "/v1/orchestrator/tasks", brief("a"))).body;
    const tb = (await h.orch("POST", "/v1/orchestrator/tasks", brief("b"))).body;
    const p = (await h.runner("GET", "/v1/orchestrator/pending")).body;
    await h.runner("POST", "/v1/orchestrator/turn", { messages: [m.id, later.id], answers: [], cursor: p.cursor, reply: "Started two.", sdkSessionId: "s" });
    await h.runner("POST", "/v1/events", { projectId: "a", taskId: ta.taskId, kind: "task_claimed" });
    await h.runner("POST", "/v1/events", { projectId: "b", taskId: tb.taskId, kind: "task_failed", data: { reason: "Broke the build" } });

    // Retried after his message was handled: still part of the same request. Started with nothing pending: its own.
    const again = (await h.orch("POST", `/v1/orchestrator/tasks/${tb.taskId}/retry`, {})).body;
    await h.runner("POST", "/v1/events", { projectId: "b", taskId: again.taskId, kind: "task_stopped" });
    // A request id that isn't one of his messages links nothing.
    const own = (await h.orch("POST", "/v1/orchestrator/tasks", brief("b", "made-up"))).body;
    await h.runner("POST", "/v1/events", { projectId: "b", taskId: own.taskId, kind: "task_failed", data: { reason: "x" } });
    // His retry from the app keeps the orchestrator's task its own and in its request's row.
    await h.runner("POST", "/v1/events", { projectId: "a", taskId: ta.taskId, kind: "task_failed", data: { reason: "x" } });
    const mine = (await h.app("POST", `/v1/tasks/${ta.taskId}/retry`, {})).body;
    const his = (await h.app("POST", "/v1/projects/b/tasks", { brief: "his own" })).body;

    // The runner took the first task up; the retried one still waits its turn.
    h.store.db.prepare("UPDATE tasks SET claimed_at = ? WHERE id = ?").run("2026-12-07T12:00:00.000Z", ta.taskId);
    const g = (await h.app("GET", "/v1/graph")).body;
    const asked = g.requests.find((r: any) => r.id === m.id);
    assert.equal(asked.tasks[0].claimedAt, "2026-12-07T12:00:00.000Z");
    assert.equal(asked.tasks[3].claimedAt, null);
    assert.equal(asked.text, "Add footers to a and b.");
    assert.deepEqual(g.requests.find((r: any) => r.id === later.id).tasks, []);
    assert.deepEqual(
      asked.tasks.map((t: any) => [t.project, t.objective, t.ended, t.stages[1].status, t.stages[3].status, t.origin]),
      [
        ["Demo a", "Footer for a.", true, "halted", "failed", "orchestrator"],
        ["Demo b", "Footer for b.", true, "pending", "failed", "orchestrator"],
        ["Demo b", "Footer for b.", true, "pending", "halted", "orchestrator"],
        ["Demo a", "Footer for a.", false, "pending", "pending", "orchestrator"],
      ],
    );
    assert.equal(asked.tasks[3].id, mine.id);
    assert.deepEqual(g.unprompted.map((t: any) => t.id), [own.taskId]);
    assert.deepEqual(g.yours.map((t: any) => [t.id, t.objective, t.origin]), [[his.id, "his own", "owner"]]);
  } finally {
    await h.stop();
  }
});

test("the orchestrator's steps stay with the turn they were taken in, even when he writes mid-turn", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/a", { name: "Demo a", path: "/tmp/a" });
    const first = (await h.app("POST", "/v1/chat", { text: "How is a doing?" })).body;
    const p = (await h.runner("GET", "/v1/orchestrator/pending")).body; // the turn begins
    await h.app("POST", "/v1/chat", { text: "And then b." }); // he writes while it works
    assert.equal((await h.orch("GET", "/v1/orchestrator/projects/a")).status, 200);
    await h.runner("POST", "/v1/orchestrator/turn", { messages: [first.id], answers: [], cursor: p.cursor, reply: "a has no tasks yet.", sdkSessionId: null });
    assert.deepEqual((await h.app("GET", "/v1/chat")).body.map((x: any) => [x.from, x.text]), [
      ["owner", "How is a doing?"],
      ["step", "Read Demo a's progress"],
      ["owner", "And then b."],
      ["orchestrator", "a has no tasks yet."],
    ]);
  } finally {
    await h.stop();
  }
});

test("pictures in questions: copied from inside the project's folder, real images only, shown to his devices only", async () => {
  const h = await startHub();
  const project = mkdtempSync(join(tmpdir(), "hecate-pics-"));
  const outside = mkdtempSync(join(tmpdir(), "hecate-outside-"));
  const png = pngOf(2, 2, 18);
  try {
    mkdirSync(join(project, "mockups"));
    writeFileSync(join(project, "mockups", "warm.png"), png);
    writeFileSync(join(project, "notes.png"), "not an image, whatever its name says");
    writeFileSync(join(outside, "secret.png"), png);
    symlinkSync(join(outside, "secret.png"), join(project, "link.png"));
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: project });
    const ask = (options: unknown, picture?: string) =>
      h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "question", title: "Which palette?", options, defaultLabel: "Warm", ...(picture ? { picture } : {}) });

    const r = await ask([{ label: "Warm", text: "Reds", picture: "mockups/warm.png" }, { label: "Cool", text: "Blues" }], "mockups/warm.png");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const item = (await h.app("GET", "/v1/inbox")).body[0];
    assert.match(item.options[0].image, /^[0-9a-f-]{36}$/);
    assert.equal(item.options[1].image, undefined);
    assert.equal(item.options[0].picture, undefined, "his devices get the kept copy, not the agent's path");
    assert.match(item.image, /^[0-9a-f-]{36}$/);

    const get = (token: string) => fetch(`${h.url}/v1/pictures/${item.options[0].image}`, { headers: { authorization: `Bearer ${token}` } });
    const res = await get(APP);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png);
    assert.equal((await get(RUNNER)).status, 403, "agents can't read pictures back");

    for (const [picture, why] of [
      // Outside and missing get the same answer, so asking can't tell what exists elsewhere.
      ["../" + join("..", outside, "secret.png"), /no such file in the project's folder/],
      [join(outside, "secret.png"), /no such file in the project's folder/],
      ["link.png", /no such file in the project's folder/],
      ["notes.png", /not a PNG/],
      ["missing.png", /no such file in the project's folder/],
      ["mockups", /not a file/],
    ] as const) {
      // The first option's picture is fine; the second's is refused, and nothing of the question is kept.
      const bad = await ask([{ label: "Warm", text: "", picture: "mockups/warm.png" }, { label: "Cool", text: "", picture }]);
      assert.equal(bad.status, 400, picture);
      assert.match(bad.body.error, why, picture);
    }
    assert.equal((await h.app("GET", "/v1/inbox")).body.length, 1, "a refused picture opens no question");
    const kept = () => Number((h.store.db.prepare("SELECT COUNT(*) AS n FROM pictures").get() as any).n);
    assert.equal(kept(), 2, "and keeps none of its pictures");

    const q = await h.orch("POST", "/v1/orchestrator/ask", {
      projectId: "demo",
      question: "Which mockup?",
      picture: "mockups/warm.png",
      options: [{ label: "A", text: "", picture: "mockups/warm.png" }, { label: "B", text: "" }],
      default: "A",
    });
    assert.equal(q.status, 200, JSON.stringify(q.body));
    const asked = (await h.app("GET", "/v1/inbox")).body.find((i: any) => i.id === q.body.itemId);
    assert.ok(asked.image && asked.options[0].image);

    // Open questions with pictures are capped per project; one without a picture still goes through.
    for (let i = 0; i < 2; i++) assert.equal((await ask([{ label: "Warm", text: "", picture: "mockups/warm.png" }, { label: "Cool", text: "" }])).status, 200);
    const full = await ask([{ label: "Warm", text: "", picture: "mockups/warm.png" }, { label: "Cool", text: "" }]);
    assert.equal(full.status, 400);
    assert.match(full.body.error, /already waiting/);
    assert.equal((await ask([{ label: "Warm", text: "" }, { label: "Cool", text: "" }])).status, 200);
  } finally {
    await h.stop();
    rmSync(project, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("his real projects: folders with a recent Claude Code chat are made projects, and named folders too, never twice", async () => {
  const { mkdirSync, writeFileSync, utimesSync, symlinkSync } = await import("node:fs");
  const base = mkdtempSync(join(tmpdir(), "hecate-adopt-"));
  const root = join(base, "Projects");
  for (const d of ["kiln", "atlas", "orchard", ".hidden"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "kiln", "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  symlinkSync(join(root, "kiln"), join(root, "abacus"));
  const cc = join(base, "claude");
  const session = (n: string, folder: string, ageDays: number) => {
    const cwd = join(root, folder);
    const dir = join(cc, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(dir, { recursive: true });
    const sessionId = `00000000-0000-4000-8000-00000000000${n}`;
    const f = join(dir, `${sessionId}.jsonl`);
    writeFileSync(f, JSON.stringify({ type: "user", cwd, sessionId, uuid: `u${n}`, parentUuid: null, timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "hi" } }) + "\n");
    const t = Date.now() / 1000 - ageDays * 86_400;
    utimesSync(f, t, t);
  };
  session("1", "kiln", 2);
  session("2", "atlas", 90);
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cc;
  const h = await startHub({ projectsDir: root });
  try {
    const recent = await h.app("POST", "/v1/projects/adopt", { active: 30 });
    assert.deepEqual(recent.body.added, [{ id: "kiln", name: "kiln" }]);
    assert.equal(h.store.project("kiln")!.checkCommand, "npm test", "its check is detected");
    const named = await h.app("POST", "/v1/projects/adopt", { folders: ["atlas", "kiln", ".hidden", "abacus", "../x", "nope"] });
    assert.deepEqual(named.body.added, [{ id: "atlas", name: "atlas" }]);
    assert.deepEqual(named.body.skipped.map((x: any) => x.why), ["already a project", "not a folder name", "no such folder (or a link)", "not a folder name", "no such folder (or a link)"]);
    assert.equal((await h.app("POST", "/v1/projects/adopt", {})).status, 400);
    assert.equal((await h.runner("POST", "/v1/projects/adopt", { active: 30 })).status, 403);
  } finally {
    await h.stop();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(base, { recursive: true, force: true });
  }
});

test("his chats: only Hecate's own last write excuses a recent change, lines written elsewhere during a reply are counted, and chats in Hecate's own repo are refused", async () => {
  const { writeFileSync, appendFileSync, statSync } = await import("node:fs");
  const { busyReason, outsideLinesSince } = await import("../src/hub/chats.ts");
  const { OWN_REPO } = await import("../src/runner/selfrepo.ts");
  const dir = mkdtempSync(join(tmpdir(), "hecate-chat-"));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir; // no running sessions listed here
  try {
    const sid = "00000000-0000-4000-8000-0000000000c9";
    const info = { sessionId: sid, lastModified: Date.now() - 10_000, fileSize: 500 };
    assert.match(busyReason(info, null) ?? "", /Changed in the last 2 minutes/);
    assert.match(busyReason(info, { size: 500, messages: 4, written: null }) ?? "", /Changed/, "seen is not written");
    assert.equal(busyReason(info, { size: 0, messages: 0, written: 500 }), null, "Hecate's own write");
    assert.equal(busyReason({ ...info, lastModified: Date.now() - 600_000 }, null), null, "settled");
    const f = join(dir, "t.jsonl");
    const line = (entrypoint: string) => JSON.stringify({ type: "user", sessionId: sid, entrypoint, message: { role: "user", content: "x" } }) + "\n";
    writeFileSync(f, line("cli"));
    const from = statSync(f).size;
    appendFileSync(f, line("sdk-ts") + line("cli") + line("claude-desktop") + JSON.stringify({ type: "custom-title", sessionId: sid }) + "\n");
    assert.equal(outsideLinesSince(f, sid, from), 2);
    assert.equal(outsideLinesSince(f, sid, statSync(f).size), 0);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/self", { name: "Hecate", path: OWN_REPO });
    const r = await h.app("POST", "/v1/projects/self/chats/00000000-0000-4000-8000-0000000000c9/messages", { text: "hi" });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /own repo/);
  } finally {
    await h.stop();
  }
});
