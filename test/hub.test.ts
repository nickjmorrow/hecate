import { test } from "node:test";
import assert from "node:assert/strict";
import { derive } from "../src/hub/board.ts";
import type { HubEvent } from "../src/shared/types.ts";
import { startHub } from "./helpers.ts";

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

test("a restarted runner releases tasks the last run left half-done", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/a", { name: "A", path: "/tmp/a" });
    await h.app("POST", "/v1/projects/a/tasks", { brief: "one" });
    const second = (await h.app("POST", "/v1/projects/a/tasks", { brief: "two" })).body;
    assert.ok((await h.runner("POST", "/v1/tasks/claim")).body.task);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task, null, "one task per project at a time");
    assert.equal((await h.runner("POST", "/v1/runner/started")).body.released, 1);
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task.id, second.id);
    assert.equal((await h.app("POST", "/v1/runner/started")).status, 403);
  } finally {
    await h.stop();
  }
});
