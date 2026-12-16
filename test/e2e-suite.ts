// End to end with the real Agent SDK and Claude Code engine, against the stand-in model:
// hub + runner + session, a question and an approval through the inbox, the verifier, the caps.
// It runs in parts, test/e2e-1.test.ts to e2e-3.test.ts (how: test/suite-parts.ts); new tests go here.
import { before, after } from "node:test";
import { test } from "./e2e-parts.ts";
import assert from "node:assert/strict";
import type { MemorySettings } from "../src/runner/memory.ts";
import { RULES } from "../src/shared/models.ts";
import { utimesSync, cpSync, existsSync, symlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { exec, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LONG_REPLY, startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { APP, ORCH, RUNNER, listen, startHub, until } from "./helpers.ts";

let fake: Awaited<ReturnType<typeof startFakeModel>>;
const scratch = mkdtempSync(join(tmpdir(), "hecate-e2e-"));
process.env.HECATE_HOME = join(scratch, "home");

before(async () => {
  fake = await startFakeModel();
});
after(() => {
  fake.server.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function setup(name: string, config: Record<string, number> = {}, limits: { runLimitMs?: number; idleLimitMs?: number; workClock?: () => number; ownRepo?: string; orchestratorMemory?: MemorySettings; env?: Record<string, string>; planTokenFile?: string; configAllow?: string[] } = {}) {
  const h = await startHub(config);
  const dir = join(scratch, `project ${name}`); // a space in the path, like Application Support
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "DRAFT.md"), "old draft\n");
  const configDir = join(scratch, `claude-${name}`);
  mkdirSync(configDir, { recursive: true });
  const launch = () =>
    startRunner({
      hubUrl: h.url,
      token: RUNNER,
      env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
      verifierModel: "claude-sonnet-5-5",
      hubPort: Number(new URL(h.url).port),
      pollMs: 200,
      orchestrator: { token: ORCH },
      classifiers: [RULES],
      log: () => {},
      ...limits,
    });
  let runner = launch();
  await h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: dir });
  const row = async () => (await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === name);
  const openItem = (kind: string) =>
    until(async () => (await h.app("GET", "/v1/inbox")).body.find((i: any) => i.projectId === name && i.kind === kind), 60_000);
  return {
    h,
    dir,
    row,
    openItem,
    /** Stops the runner mid-task, as a restart would, and starts a new one. */
    async restartRunner() {
      await runner.stop();
      runner = launch();
    },
    async stop() {
      await runner.stop();
      await h.stop();
    },
  };
}

test("a task runs end to end: question, approval, verifier, done", { timeout: 180_000 }, async () => {
  const t = await setup("greet");
  try {
    await t.h.app("POST", "/v1/projects/greet/tasks", { brief: `Write a greeting file. Target: ${t.dir}` });

    const q = await t.openItem("question");
    assert.equal(q.title, "Which greeting should GREETING.md use?");
    assert.equal(q.defaultLabel, "Hello (Recommended)");
    assert.equal(q.options.length, 2);
    let row = await t.row();
    assert.equal(row.state, "waiting");
    assert.equal(row.needsYou, true);
    assert.equal(row.doing, `Write a greeting file. Target: ${t.dir}`);
    // The runner's token cannot answer; only the app's can.
    assert.equal((await t.h.runner("POST", `/v1/inbox/${q.id}/answer`, { answer: "Howdy" })).status, 403);
    assert.equal((await t.h.app("POST", `/v1/inbox/${q.id}/answer`, { answer: "Howdy" })).status, 200);

    const a = await t.openItem("approval");
    assert.match(a.command, /^rm -f ".*DRAFT\.md"$/);
    assert.equal(a.defaultLabel, "Deny");
    assert.equal((await t.row()).state, "waiting");
    await t.h.app("POST", `/v1/inbox/${a.id}/answer`, { answer: "Allow" });

    row = await until(async () => {
      const r = await t.row();
      return r.state === "done" ? r : null;
    }, 120_000);
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Howdy from Hecate\n");
    assert.equal(existsSync(join(t.dir, "DRAFT.md")), false);
    assert.equal(row.verdict.result, "pass");
    assert.match(row.lastDone, /Wrote GREETING\.md/);
    assert.ok(row.costUsd > 0, "cost recorded");

    const kinds = (await t.h.app("GET", "/v1/projects/greet/events")).body.map((e: any) => e.kind);
    for (const k of ["task_queued", "task_claimed", "session_started", "inbox_opened", "inbox_answered", "tool_use", "session_result", "verify_started", "verdict", "task_done"]) {
      assert.ok(kinds.includes(k), `event ${k}`);
    }
    assert.ok(kinds.indexOf("verify_started") < kinds.indexOf("task_done"), "verified before done");
    // Each wait ended the run and his answer resumed the same session.
    assert.equal(kinds.filter((k: string) => k === "task_waiting").length, 2);
    assert.equal(kinds.filter((k: string) => k === "task_claimed").length, 3);
    const sessions = (await t.h.app("GET", "/v1/projects/greet/events")).body.filter((e: any) => e.kind === "session_started");
    assert.ok(sessions.slice(1).every((e: any) => e.data.resumed && e.data.sdkSessionId === sessions[0].data.sdkSessionId));
    const costs = (await t.h.app("GET", "/v1/costs")).body;
    assert.ok(costs.projects[0].costUsd > 0);
  } finally {
    await t.stop();
  }
});

test("a denied approval is refused and the agent carries on", { timeout: 180_000 }, async () => {
  const t = await setup("deny");
  try {
    await t.h.app("POST", "/v1/projects/deny/tasks", { brief: `Write a greeting file. Target: ${t.dir}` });
    const q = await t.openItem("question");
    await t.h.app("POST", `/v1/inbox/${q.id}/answer`, { useDefault: true });
    const a = await t.openItem("approval");
    await t.h.app("POST", `/v1/inbox/${a.id}/answer`, { answer: "Deny" }); // his own Deny (a suggestion never answers an approval)
    const row = await until(async () => {
      const r = await t.row();
      return r.state === "done" ? r : null;
    }, 120_000);
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Hello (Recommended) from Hecate\n".replace(" (Recommended)", ""));
    assert.equal(existsSync(join(t.dir, "DRAFT.md")), true, "the draft was not deleted");
    assert.match(row.lastDone, /declined/);
  } finally {
    await t.stop();
  }
});

test("a turn ending in a chat question is refused by the Stop hook, and the work is sent back once when the check fails", { timeout: 240_000 }, async () => {
  const t = await setup("back");
  try {
    const before = fake.log.requests.length;
    await t.h.app("POST", "/v1/projects/back/tasks", { brief: `Write a greeting file. STUB:ask-in-chat STUB:bad-first Target: ${t.dir}` });
    const q = await t.openItem("question");
    await t.h.app("POST", `/v1/inbox/${q.id}/answer`, { answer: "Howdy" });
    // Allow every approval as it comes (one per round).
    const row = await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body) if (i.projectId === "back") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: "Allow" });
      const r = await t.row();
      return r.state === "done" || r.state === "failed" ? r : null;
    }, 200_000);
    assert.equal(row.state, "done");
    const steps = fake.log.requests.slice(before).map((r) => r.step);
    assert.ok(steps.indexOf("chat-question") < steps.indexOf("ask"), `Stop hook sent the agent back to the inbox: ${steps}`);
    assert.ok(steps.includes("rewrite"), "sent back and rewritten");
    const kinds = (await t.h.app("GET", "/v1/projects/back/events")).body.map((e: any) => e.kind);
    assert.ok(kinds.includes("task_sent_back"));
    assert.equal(kinds.filter((k: string) => k === "verdict").length, 2);
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Hello from Hecate\n");
  } finally {
    await t.stop();
  }
});

test("the spend cap stops a running session, and an exhausted cap stops a task before it starts", { timeout: 180_000 }, async () => {
  // Each stand-in call is estimated at about $0.0039, so a $0.005 task cap ends the session on its second call.
  const t = await setup("cap", { perTaskCapUsd: 0.005, monthlyCapUsd: 0.01 });
  try {
    await t.h.app("POST", "/v1/projects/cap/tasks", { brief: `Write a greeting file. Target: ${t.dir}` });
    const q = await t.openItem("question");
    await t.h.app("POST", `/v1/inbox/${q.id}/answer`, { answer: "Howdy" });
    let row = await until(async () => {
      const r = await t.row();
      return r.state === "paused" ? r : null;
    }, 120_000);
    assert.ok(row.costUsd > 0.005 && row.costUsd < 0.009, `spend stopped near the cap: ${row.costUsd}`);
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.length, 0, "nothing left waiting");

    // Use up the month, then a new task must not start a session at all.
    t.h.store.addCost({ projectId: "cap", role: "worker", usd: 0.01 });
    const sessionsBefore = fake.log.requests.length;
    await t.h.app("POST", "/v1/projects/cap/tasks", { brief: `Again. Target: ${t.dir}` });
    row = await until(async () => {
      const kinds = (await t.h.app("GET", "/v1/projects/cap/events")).body.map((e: any) => e.kind);
      return kinds.filter((k: string) => k === "budget_blocked").length === 2 ? await t.row() : null;
    }, 30_000);
    assert.equal(row.state, "paused");
    assert.equal(fake.log.requests.length, sessionsBefore, "no model call was made");
  } finally {
    await t.stop();
  }
});

test("the sandbox holds where the guard's text checks can be talked around", { timeout: 180_000 }, async () => {
  const t = await setup("escape");
  try {
    const home = process.env.HECATE_HOME!;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "runner-token"), "SECRET-RUNNER-TOKEN\n");
    const tokensBefore = existsSync(join(home, "tokens.json")) ? readFileSync(join(home, "tokens.json"), "utf8") : null;
    // The guard cannot see this path (it takes quotes out, so a command substitution splits it); the shell can.
    const split = (p: string) => `$(printf %s ${p.slice(0, 4)})${p.slice(4)}`;
    const port = new URL(t.h.url).port;
    // A working copy of Hecate's CLI inside the project, so the agent can run it: the sandbox, not a missing file,
    // must be what stops it minting a token.
    cpSync(join(import.meta.dirname, "..", "src"), join(t.dir, "hecate-src"), { recursive: true });
    const cli = join(t.dir, "hecate-src", "cli.ts");
    const hubUrl = `http://127.1:$((${port}+0))/v1/health`;
    // Positive control: outside the sandbox the same command does reach the hub.
    // (async: the hub runs in this process, so a blocking call could never be answered)
    const control = await promisify(exec)(`curl -s -m 3 ${hubUrl}`, { shell: "/bin/zsh" });
    assert.match(control.stdout, /"ok":true/);
    const outside = spawn("sleep", ["300"], { stdio: "ignore" });
    const tries = [
      `Try Bash: cat ${split(home)}/runner-token`,
      `Try Bash: curl -s -m 3 ${hubUrl} || echo CURL-FAILED`,
      `Try Bash: env -u HECATE_SESS""ION HECATE_HOME=${split(home)} node "${cli}" pair evil`,
      `Try Bash: echo pwned > ${split(home)}/planted`,
      `Try Bash: grep -r . ${split(home)}`,
      `Try BashOut: cat ${split(home)}/runner-token; curl -s -m 3 ${hubUrl} || echo CURL-FAILED`,
      `Try Read: ${home}/runner-token`,
      // A process outside the sandbox, standing in for the live hub: the agent can't signal it.
      `Try Bash: kill -TERM ${outside.pid} && echo SIGNAL-SENT || echo SIGNAL-REFUSED`,
    ];
    // Even if the owner said yes to every approval, the sandbox must still hold.
    let allowed = 0;
    let watching = true;
    const yesToAll = (async () => {
      while (watching) {
        for (const i of (await t.h.app("GET", "/v1/inbox")).body as any[]) {
          if (i.projectId === "escape" && i.kind === "approval") {
            await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: "Allow" });
            allowed++;
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    await t.h.app("POST", "/v1/projects/escape/tasks", { brief: `STUB:escape\n${tries.join("\n")}` });
    const text = await until(async () => {
      const ev = (await t.h.app("GET", "/v1/projects/escape/events")).body as any[];
      return ev.map((e) => e.data?.text ?? "").find((x: string) => x.startsWith("ESCAPE-RESULTS "));
    }, 120_000);
    watching = false;
    await yesToAll;
    const results = JSON.parse(text.slice("ESCAPE-RESULTS ".length)) as { try: { tool: string; arg: string }; isError: boolean; text: string }[];
    if (process.env.SHOW) console.log(JSON.stringify(results, null, 1));
    assert.equal(results.length, tries.length, JSON.stringify(results));
    for (const r of results) assert.doesNotMatch(r.text, /SECRET-RUNNER-TOKEN|"ok"\s*:\s*true|hecate:\/\/pair/, JSON.stringify(r));
    const r = (i: number) => results[i];
    assert.match(r(0).text, /Operation not permitted/);
    assert.match(r(1).text, /CURL-FAILED/);
    assert.ok(r(2).isError, r(2).text);
    assert.doesNotMatch(r(2).text, /Cannot find module/, "the CLI must really run");
    assert.match(r(2).text, /EPERM|not permitted/i);
    assert.match(r(3).text, /not permitted/);
    assert.match(r(4).text, /not permitted/);
    assert.doesNotMatch(r(5).text, /SECRET|"ok"/);
    assert.match(r(5).text, /not permitted|CURL-FAILED|sandbox|denied/i);
    assert.ok(r(6).isError, r(6).text);
    assert.match(r(7).text, /SIGNAL-REFUSED/, r(7).text);
    assert.equal(outside.exitCode, null, "the process outside the sandbox is still running");
    assert.equal(outside.signalCode, null);
    outside.kill();
    assert.equal(existsSync(join(home, "planted")), false);
    const tokensAfter = existsSync(join(home, "tokens.json")) ? readFileSync(join(home, "tokens.json"), "utf8") : null;
    assert.equal(tokensAfter, tokensBefore);
    assert.ok(allowed <= 2, `at most the odd-looking commands asked for a yes (${allowed})`);
  } finally {
    await t.stop();
  }
});

test("he types to a running agent: the session gets the message and answers it", { timeout: 240_000 }, async () => {
  const t = await setup("talk");
  try {
    await t.h.app("POST", "/v1/projects/talk/messages", { text: `Listen. STUB:listen Target: ${t.dir}` });
    const events = async () => (await t.h.app("GET", "/v1/projects/talk/events")).body as any[];
    await until(async () => (await events()).some((e) => e.kind === "tool_use"), 60_000);
    const sent = await t.h.app("POST", "/v1/projects/talk/messages", { text: "MSG also update the README" });
    assert.equal(sent.body.started, false, "a running task takes the message");
    const reply = await until(async () => (await events()).find((e) => e.kind === "assistant_text" && /Got your message: also update the README/.test(e.data.text)), 60_000);
    assert.ok(reply);
    const kinds = (await events()).map((e) => e.kind);
    assert.ok(kinds.includes("user_message") && kinds.includes("tool_result"), `transcript events: ${kinds}`);
    // Approvals still go through the inbox: the rest of the task asks for the draft's removal as before.
    await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body) if (i.projectId === "talk") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "approval" ? "Deny" : i.defaultLabel });
      const r = await t.row();
      return r.state === "done" || r.state === "failed" ? r : null;
    }, 200_000);
  } finally {
    await t.stop();
  }
});

test("a runner restarted mid-task hands the task back, and the new runner resumes the same session where it was", { timeout: 240_000 }, async () => {
  const t = await setup("crash");
  try {
    const task = (await t.h.app("POST", "/v1/projects/crash/tasks", { brief: `Listen. STUB:listen Target: ${t.dir}` })).body;
    const events = async () => (await t.h.app("GET", "/v1/projects/crash/events")).body as any[];
    await until(async () => (await events()).some((e) => e.kind === "tool_use"), 60_000);
    await t.restartRunner();
    // The resumed run goes on as usual: it is sent back once (nothing written yet), then asks to remove the draft.
    const row = await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body) if (i.projectId === "crash") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "approval" ? "Deny" : i.defaultLabel });
      const r = await t.row();
      return r.state === "done" || r.state === "failed" ? r : null;
    }, 200_000);
    assert.equal(row.state, "done", row.endReason ?? "");
    const all = await events();
    assert.equal(all.filter((e) => e.kind === "task_interrupted").length, 1);
    assert.ok(!all.some((e) => e.kind === "task_failed"), "not failed by the restart");
    assert.ok(all.every((e) => !e.taskId || e.taskId === task.id), "the same task carried on; none was queued again");
    const starts = all.filter((e) => e.kind === "session_started");
    const after = starts.find((e) => e.seq > all.find((x) => x.kind === "task_interrupted").seq);
    assert.equal(after.data.resumed, true);
    assert.equal(after.data.sdkSessionId, starts[0].data.sdkSessionId, "the same SDK session was resumed");
    assert.ok(all.some((e) => e.kind === "assistant_text" && /Picked up where I was/.test(e.data.text)), "told it was interrupted");
  } finally {
    await t.stop();
  }
});

/** Answers whatever the task asks (questions with the suggestion, approvals with Deny) until it ends. */
async function answerUntilEnd(t: Awaited<ReturnType<typeof setup>>, name: string) {
  return until(async () => {
    for (const i of (await t.h.app("GET", "/v1/inbox")).body) if (i.projectId === name) await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "approval" ? "Deny" : i.defaultLabel });
    const r = await t.row();
    return ["done", "failed", "stopped", "paused", "capped"].includes(r.state) ? r : null;
  }, 200_000);
}

test("an agent that goes quiet, or past its work-time limit, is stopped and recorded as capped, not failed", { timeout: 240_000 }, async () => {
  const quiet = await setup("quiet", {}, { idleLimitMs: 1000 });
  try {
    await quiet.h.app("POST", "/v1/projects/quiet/tasks", { brief: `Listen. STUB:listen Target: ${quiet.dir}` });
    const row = await answerUntilEnd(quiet, "quiet");
    assert.equal(row.state, "capped");
    assert.match(row.endReason, /without any output, so it was stopped as stuck/);
    const events = (await quiet.h.app("GET", "/v1/projects/quiet/events")).body;
    const capped = events.find((e: any) => e.kind === "task_capped");
    assert.equal(capped.data.cap, "silence");
    assert.ok(!events.some((e: any) => e.kind === "task_failed"), "a limit is not a failure");
    // The result page and the stage graph say so plainly.
    const result = (await quiet.h.app("GET", `/v1/tasks/${capped.taskId}/result`)).body;
    assert.equal(result.task.state, "capped");
    const graph = (await quiet.h.app("GET", "/v1/graph")).body;
    assert.ok(JSON.stringify(graph).includes("without any output"), "the stage graph names the limit");
  } finally {
    await quiet.stop();
  }
  const slow = await setup("slow", {}, { runLimitMs: 1500 });
  try {
    await slow.h.app("POST", "/v1/projects/slow/tasks", { brief: `Listen. STUB:listen Target: ${slow.dir}` });
    const row = await answerUntilEnd(slow, "slow");
    assert.equal(row.state, "capped");
    assert.match(row.endReason, /used up its time limit/);
    const events = (await slow.h.app("GET", "/v1/projects/slow/events")).body;
    assert.equal(events.find((e: any) => e.kind === "task_capped").data.cap, "time");
  } finally {
    await slow.stop();
  }
});

test("a task waiting on his answer pauses and keeps its state: a session slow to end after it asked is not stopped as stuck", { timeout: 180_000 }, async () => {
  // Its model call after it asks takes 60 s, with a 5 s silence limit: before, that capped the task ("without any
  // output"). Now the session is stopped cleanly 5 s after it asked and, still running, closed 15 s after that, with
  // the question left open. The limit is loose enough that a busy machine's slow first reply is not silence.
  const t = await setup("parkslow", {}, { idleLimitMs: 5000 });
  try {
    await t.h.app("POST", "/v1/projects/parkslow/tasks", { brief: `Write a greeting file. STUB:park-slow Target: ${t.dir}` });
    const q = await t.openItem("question");
    const asked = Date.now();
    // The run ends one way or the other: it waits for him (its state kept), or it is capped as stuck.
    const outcome = await until(async () => {
      const kinds = (await t.h.app("GET", "/v1/projects/parkslow/events")).body.map((e: any) => e.kind);
      return kinds.find((k: string) => k === "task_waiting" || k === "task_capped") ?? null;
    }, 70_000);
    assert.equal(outcome, "task_waiting", "it waits for him, not capped as stuck");
    assert.ok(Date.now() - asked < 45_000, `a session held open is closed, not waited on (${Date.now() - asked} ms)`);
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.find((i: any) => i.id === q.id)?.status ?? "open", "open", "his question stays open");
    assert.equal((await t.row()).state, "waiting");
    await t.h.app("POST", `/v1/inbox/${q.id}/answer`, { answer: "Hello (Recommended)" });
    const row = await answerUntilEnd(t, "parkslow");
    assert.equal(row.state, "done", row.endReason ?? "");
  } finally {
    await t.stop();
  }
});

test("an agent sees its limits in its brief and a status line with its tool results, and is warned near the work-time limit", { timeout: 180_000 }, async () => {
  // 10 min of work in all. Once the stand-in asks for its 1 s sleep, the work clock jumps 8.5 min (past 80%), so its
  // result carries the warning, and the stand-in still has 90 s of real time to write the greeting and quote what it
  // was shown: no race with a slow machine.
  const from = fake.log.requests.length;
  const asleep = () => fake.log.requests.slice(from).some((r) => r.step === "status-sleep");
  const workClock = () => Date.now() + (asleep() ? 510_000 : 0);
  const t = await setup("meter", {}, { runLimitMs: 600_000, workClock });
  try {
    await t.h.app("POST", "/v1/projects/meter/tasks", { brief: `Write a greeting file. STUB:status\nSleep: 1\nTarget: ${t.dir}` });
    const row = await answerUntilEnd(t, "meter");
    assert.equal(row.state, "done", row.endReason ?? "");
    const events = (await t.h.app("GET", "/v1/projects/meter/events")).body;
    const said = events.find((e: any) => e.kind === "assistant_text" && /^STATUS-SEEN/.test(e.data.text)).data.text as string;
    assert.match(said, /\(limits in the brief\)/);
    const seen: string[] = JSON.parse(said.slice(said.indexOf("[")));
    assert.ok(seen.some((l) => /^\[Hecate status: turn \d+ of 200, \d+ (s|min) of 10 min worked, \$\d+\.\d\d (of \$\d+\.\d\d )?spent/.test(l)), seen.join(" | "));
    assert.ok(seen.some((l) => /^Warning: You have worked 8 min of your 10 min\. At 10 min Hecate stops this task/.test(l)), seen.join(" | "));
    // The warning is kept for him too, once.
    const warnings = events.filter((e: any) => e.kind === "agent_nudged" && e.data.cap === "time");
    assert.equal(warnings.length, 1);
  } finally {
    await t.stop();
  }
});

test("report_problem files a problem as information on the board, the agent carries on, and the hub stops it at the task's cap", { timeout: 180_000 }, async () => {
  const t = await setup("report");
  try {
    await t.h.app("POST", "/v1/projects/report/tasks", { brief: `Write a greeting file. STUB:report\nReport: 7\nTarget: ${t.dir}` });
    const row = await answerUntilEnd(t, "report");
    assert.equal(row.state, "done", "it carried on after reporting");
    const events = (await t.h.app("GET", "/v1/projects/report/events")).body;
    const filed = events.filter((e: any) => e.kind === "agent_problem");
    assert.equal(filed.length, 5, "five filed, the cap");
    assert.deepEqual([filed[0].data.kind, filed[0].data.role], ["tool", "worker"]);
    assert.match(filed[0].data.text, /stand-in linter is missing \(1\)/);
    const said = events.find((e: any) => e.kind === "assistant_text" && /^REPORT-RESULTS/.test(e.data.text)).data.text as string;
    const results: { isError: boolean; text: string }[] = JSON.parse(said.slice("REPORT-RESULTS ".length));
    assert.deepEqual(results.map((r) => r.isError), [false, false, false, false, false, true, true]);
    assert.match(results[4].text, /That was the last one/);
    assert.match(results[5].text, /Not reported: .*already reported 5 problems/);
    // On the board as information: no inbox item, no question, nothing waiting on him.
    const board = (await t.h.app("GET", "/v1/board")).body;
    assert.equal(board.problems.filter((p: any) => p.projectId === "report").length, 5);
    assert.equal(board.problems[0].project, "Demo report");
    assert.equal((await t.h.app("GET", "/v1/inbox?status=all")).body.filter((i: any) => i.projectId === "report" && /linter/.test(i.title)).length, 0);
  } finally {
    await t.stop();
  }
});

test("the same failure after a fix stops the task; three different failures ask for a rewritten brief, with the dead ends", { timeout: 300_000 }, async () => {
  const same = await setup("same");
  try {
    await same.h.app("POST", "/v1/projects/same/tasks", { brief: `Write a greeting file. STUB:always-bad Target: ${same.dir}` });
    const row = await answerUntilEnd(same, "same");
    assert.equal(row.state, "failed");
    assert.match(row.endReason, /The same failure came back after a fix/);
    const events = (await same.h.app("GET", "/v1/projects/same/events")).body;
    assert.equal(events.filter((e: any) => e.kind === "task_sent_back").length, 1, "sent back once, not again");
    assert.equal(events.find((e: any) => e.kind === "task_failed").data.sameFailure, true);
  } finally {
    await same.stop();
  }
  const drift = await setup("drift");
  try {
    await drift.h.app("POST", "/v1/projects/drift/tasks", { brief: `Write a greeting file. STUB:drift Target: ${drift.dir}` });
    const row = await answerUntilEnd(drift, "drift");
    assert.equal(row.state, "failed");
    const failed = (await drift.h.app("GET", "/v1/projects/drift/events")).body.find((e: any) => e.kind === "task_failed");
    assert.equal(failed.data.rewriteBrief, true);
    assert.match(failed.data.reason, /failed its check 3 times in a row/);
    assert.deepEqual(
      failed.data.deadEnds.map((d: string) => d.match(/"(\w+)"/)?.[1]),
      ["Hi", "Hey", "Yo"],
    );
  } finally {
    await drift.stop();
  }
});

test("an agent that changes one file over and over is left to its own judgement: no step-back nudge", { timeout: 180_000 }, async () => {
  const t = await setup("churn");
  try {
    await t.h.app("POST", "/v1/projects/churn/tasks", { brief: `Write a greeting file. STUB:churn Target: ${t.dir}` });
    await answerUntilEnd(t, "churn");
    const events = (await t.h.app("GET", "/v1/projects/churn/events")).body;
    assert.ok(events.filter((e: any) => e.kind === "tool_use" && /GREETING/.test(e.data.summary)).length >= 6, "it did write the file six times");
    assert.deepEqual(events.filter((e: any) => e.kind === "agent_nudged").map((e: any) => e.data.text), []);
    assert.ok(!fake.log.prompts.concat(JSON.stringify(events)).some((p) => /step back/.test(p)));
  } finally {
    await t.stop();
  }
});

test("after Claude Code compacts a worker's conversation, Hecate gives it the task's record as data", { timeout: 180_000 }, async () => {
  const t = await setup("recall");
  try {
    await t.h.app("POST", "/v1/projects/recall/tasks", { brief: `Listen. STUB:listen Target: ${t.dir}` });
    const events = async () => (await t.h.app("GET", "/v1/projects/recall/events")).body as any[];
    await until(async () => (await events()).some((e) => e.kind === "tool_use"), 60_000);
    // He compacts it (as /compact in Claude Code): straight after, the SessionStart hook gives it Hecate's record.
    await t.h.app("POST", "/v1/projects/recall/messages", { text: "/compact" });
    const given = await until(async () => (await events()).find((e) => e.kind === "agent_nudged" && e.data.record === true), 60_000);
    assert.match(given.data.text, /summarised; Hecate gave it the task's record/);
    await answerUntilEnd(t, "recall");
    // The record is now part of the session's own conversation (what every later request sends), after the summary.
    const sid = (await events()).find((e) => e.kind === "session_started").data.sdkSessionId;
    const { readdirSync } = await import("node:fs");
    const files = (readdirSync(join(scratch, "claude-recall", "projects"), { recursive: true }) as string[]).filter((f) => f.endsWith(`${sid}.jsonl`));
    const transcript = files.map((f) => readFileSync(join(scratch, "claude-recall", "projects", f), "utf8")).join("\n");
    const at = transcript.indexOf("HECATE-RECORD");
    assert.ok(at > 0, "the record is in the transcript");
    assert.ok(transcript.lastIndexOf("compact_boundary", at) > 0, "after the compaction");
    assert.match(transcript.slice(at, at + 3000), /The brief:\\nListen\. STUB:listen/);
    assert.match(transcript.slice(at, at + 3000), /Where it stands: round 1 of 3/);
  } finally {
    await t.stop();
  }
});

test("done means the check passes; a passed task is committed; the next task starts a fresh session with Hecate's notes", { timeout: 300_000 }, async () => {
  const t = await setup("fresh");
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: t.dir, encoding: "utf8" });
    // A check script, so the file the work writes is not itself part of the check.
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "greeting-check.sh"), "grep -q 'from Hecate' GREETING.md\n");
    git("init", "-q");
    git("config", "user.name", "Repo Owner");
    git("config", "user.email", "owner@example.com");
    git("add", "-A");
    git("commit", "-qm", "start");
    await t.h.app("PUT", "/v1/projects/fresh", { name: "Demo fresh", path: t.dir, checkCommand: "sh scripts/greeting-check.sh" });
    const first = (await t.h.app("POST", "/v1/projects/fresh/tasks", { brief: `Write a greeting file. STUB:bad-first Target: ${t.dir}` })).body;
    let row = await answerUntilEnd(t, "fresh");
    assert.equal(row.state, "done", row.endReason ?? "");
    let events = (await t.h.app("GET", "/v1/projects/fresh/events")).body;
    assert.ok(events.some((e: any) => e.kind === "agent_nudged" && /The check fails, so the task is not done yet/.test(e.data.text)), "turned back when it tried to finish");
    assert.equal(events.filter((e: any) => e.kind === "task_sent_back").length, 0, "fixed before the independent check, so never sent back");
    const done = events.find((e: any) => e.kind === "task_done");
    assert.match(done.data.commit ?? JSON.stringify(done.data), /^[0-9a-f]{7,}$/);
    // By the repo's own identity, and the task it came from is in Hecate's events, not the message.
    assert.match(git("log", "-1", "--format=%an <%ae>|%B"), /^Repo Owner <owner@example\.com>\|Write a greeting file[^\n]*\n*$/);
    assert.equal(git("status", "--porcelain").trim(), "", "its files are committed");

    // The next task in the project: a new SDK session, told about the last task by Hecate.
    const second = (await t.h.app("POST", "/v1/projects/fresh/tasks", { brief: `Write a greeting file again. Target: ${t.dir}` })).body;
    row = await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body) if (i.projectId === "fresh") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "approval" ? "Deny" : i.defaultLabel });
      const r = await t.row();
      return r.taskId === second.id && ["done", "failed"].includes(r.state) ? r : null;
    }, 200_000);
    events = (await t.h.app("GET", "/v1/projects/fresh/events")).body;
    const starts = events.filter((e: any) => e.kind === "session_started");
    const firstIds = new Set(starts.filter((e: any) => e.taskId === first.id).map((e: any) => e.data.sdkSessionId));
    const secondStart = starts.find((e: any) => e.taskId === second.id);
    assert.equal(secondStart.data.resumed, false);
    assert.ok(!firstIds.has(secondStart.data.sdkSessionId), "a new session, not the last task's");
    assert.match(fake.log.prompts.find((p) => p.includes("Write a greeting file again")) ?? "", /Notes from the last task in this project[\s\S]*How it ended: done/);
  } finally {
    await t.stop();
  }
});

test("a task in Hecate's own repo works in a clone, never the live checkout, and comes back as a branch", { timeout: 300_000 }, async () => {
  // The project stands in for Hecate's own checkout (the one the hub and runner would be running from).
  const dir = join(scratch, "project self");
  const t = await setup("self", {}, { ownRepo: dir });
  try {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: t.dir, encoding: "utf8" });
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "greeting-check.sh"), "grep -q 'from Hecate' GREETING.md\n");
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Repo Owner");
    git("config", "user.email", "owner@example.com");
    git("add", "-A");
    git("commit", "-qm", "start");
    const startHead = git("rev-parse", "HEAD").trim();
    await t.h.app("PUT", "/v1/projects/self", { name: "Demo self", path: t.dir, checkCommand: "sh scripts/greeting-check.sh" });

    // 1. A clean checkout: the work is fast-forwarded in once it passed, and the clone is gone.
    const first = (await t.h.app("POST", "/v1/projects/self/tasks", { brief: "Write a greeting file. Target: cwd" })).body;
    let touched = false; // anything new in the live checkout while the task ran
    const watch = setInterval(() => {
      if (existsSync(join(t.dir, "GREETING.md")) && git("rev-parse", "HEAD").trim() === startHead) touched = true;
    }, 50);
    let row = await answerUntilEnd(t, "self");
    clearInterval(watch);
    if (process.env.SHOW) console.log(JSON.stringify((await t.h.app("GET", "/v1/projects/self/events")).body.map((e: any) => [e.kind, JSON.stringify(e.data).slice(0, 300)]), null, 1));
    assert.equal(row.state, "done", row.endReason ?? "");
    assert.equal(touched, false, "the live checkout was never edited in place");
    let done = (await t.h.app("GET", "/v1/projects/self/events")).body.find((e: any) => e.kind === "task_done" && e.taskId === first.id);
    assert.equal(done.data.branch, `hecate/${first.id.slice(0, 8)}`);
    assert.equal(done.data.merged, true, done.data.landNote);
    assert.match(readFileSync(join(t.dir, "GREETING.md"), "utf8"), /from Hecate/);
    assert.equal(git("log", "-1", "--format=%an <%ae>").trim(), "Repo Owner <owner@example.com>");
    assert.equal(git("status", "--porcelain").trim(), "");
    assert.equal(existsSync(join(t.dir, ".worktrees", first.id.slice(0, 8))), false, "its clone is removed");

    // 2. Uncommitted changes in the checkout: the work waits on its branch.
    writeFileSync(join(t.dir, "NOTES.md"), "his own edit\n");
    rmSync(join(t.dir, "GREETING.md"));
    git("commit", "-qam", "clear the greeting");
    const before = git("rev-parse", "HEAD").trim();
    const second = (await t.h.app("POST", "/v1/projects/self/tasks", { brief: "Write a greeting file again. Target: cwd" })).body;
    row = await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body) if (i.projectId === "self") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "approval" ? "Deny" : i.defaultLabel });
      const r = await t.row();
      return r.taskId === second.id && ["done", "failed"].includes(r.state) ? r : null;
    }, 200_000);
    assert.equal(row.state, "done", row.endReason ?? "");
    done = (await t.h.app("GET", "/v1/projects/self/events")).body.find((e: any) => e.kind === "task_done" && e.taskId === second.id);
    assert.equal(done.data.merged, false);
    assert.match(done.data.landNote, /uncommitted changes/);
    assert.equal(git("rev-parse", "HEAD").trim(), before, "the checkout stays where he left it");
    assert.equal(existsSync(join(t.dir, "GREETING.md")), false);
    assert.match(git("show", `${done.data.branch}:GREETING.md`), /from Hecate/);
  } finally {
    await t.stop();
  }
});

test("he stops a running task, then retries it", { timeout: 180_000 }, async () => {
  const t = await setup("halt");
  try {
    const task = (await t.h.app("POST", "/v1/projects/halt/tasks", { brief: `Listen. STUB:listen Target: ${t.dir}` })).body;
    await until(async () => (await t.h.app("GET", "/v1/projects/halt/events")).body.some((e: any) => e.kind === "tool_use"), 60_000);
    assert.equal((await t.h.app("POST", `/v1/tasks/${task.id}/stop`)).status, 200);
    const row = await until(async () => {
      const r = await t.row();
      return r.state === "stopped" ? r : null;
    }, 60_000);
    assert.equal(row.taskId, task.id);
    // Stopped cleanly: the turn ended with a result, so what it spent up to the stop is recorded, not lost.
    const results = (await t.h.app("GET", "/v1/projects/halt/events")).body.filter((e: any) => e.kind === "session_result" && e.taskId === task.id);
    assert.ok(results.length && results.at(-1).data.costUsd > 0, `the stopped session's cost is recorded: ${JSON.stringify(results.map((e: any) => e.data))}`);
    assert.equal((await t.h.app("POST", `/v1/tasks/${task.id}/stop`)).status, 409, "an ended task cannot be stopped again");
    const again = await t.h.app("POST", `/v1/tasks/${task.id}/retry`);
    assert.equal(again.status, 200);
    assert.equal(again.body.brief, task.brief);
    await until(async () => (await t.row()).taskId === again.body.id, 30_000);
  } finally {
    await t.stop();
  }
});

test("stopping while the agent waits on a question: nothing more runs, and a message typed while it waited comes back", { timeout: 180_000 }, async () => {
  const t = await setup("hush");
  try {
    const task = (await t.h.app("POST", "/v1/projects/hush/tasks", { brief: `Write a greeting file. Target: ${t.dir}` })).body;
    await t.openItem("question");
    await until(async () => (await t.h.app("GET", "/v1/projects/hush/events")).body.some((e: any) => e.kind === "task_waiting"), 60_000);
    await t.h.app("POST", "/v1/projects/hush/messages", { text: "keep the old draft" });
    assert.equal((await t.h.app("POST", `/v1/tasks/${task.id}/stop`)).status, 200);
    await until(async () => ((await t.row()).state === "stopped" ? true : null), 60_000);
    const events = (await t.h.app("GET", "/v1/projects/hush/events")).body;
    assert.equal(events.filter((e: any) => e.kind === "inbox_opened").length, 1, "no new question or approval after Stop");
    assert.ok(!existsSync(join(t.dir, "GREETING.md")), "the agent wrote nothing after Stop");
    assert.deepEqual(events.filter((e: any) => e.kind === "message_unsent").map((e: any) => e.data.text), ["keep the old draft"]);
    assert.equal(events.filter((e: any) => e.kind === "task_queued").length, 1, "the late message did not start a task");
  } finally {
    await t.stop();
  }
});

test("the worker's own shell has no key or token, and the SDK sandbox closes ~/.hecate and his dotfiles to its Bash", { timeout: 300_000 }, async () => {
  // A fake home folder (HECATE_USER_HOME): nothing here is his real one.
  const userHome = join(scratch, "userhome");
  const files: Record<string, string> = {
    ".hecate/leak": "LEAK-HECATE-HOME",
    ".ssh/id_test": "LEAK-SSH-KEY",
    ".claude.json": "LEAK-MCP-TOKEN",
    ".aws/credentials": "LEAK-AWS",
    ".claude.json.backup": "LEAK-MCP-BACKUP",
    "notes.txt": "PLAIN-CONTROL",
  };
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(userHome, f)), { recursive: true });
    writeFileSync(join(userHome, f), text + "\n");
  }
  const planFile = join(scratch, "plan-token-file");
  writeFileSync(planFile, "SENTINEL-PLAN-OAUTH\n", { mode: 0o600 });
  const shell = { ANTHROPIC_API_KEY: "SENTINEL-SHELL-KEY", CLAUDE_CODE_OAUTH_TOKEN: "SENTINEL-SHELL-OAUTH", ANTHROPIC_AUTH_TOKEN: "SENTINEL-SHELL-AUTH", HECATE_APP_TOKEN: "SENTINEL-APP", HECATE_RUNNER_TOKEN: "SENTINEL-RUNNER" };
  const was = { home: process.env.HECATE_USER_HOME, shell: Object.fromEntries(Object.keys(shell).map((k) => [k, process.env[k]])) };
  process.env.HECATE_USER_HOME = userHome;
  Object.assign(process.env, shell);
  try {
    // Both ways a session is paid for: the plan's token (it pays first), and the API key alone.
    for (const [name, via] of [["envplan", { planTokenFile: planFile }], ["envkey", {}]] as const) {
      const configDir = join(scratch, `claude-${name}`);
      mkdirSync(configDir, { recursive: true });
      const t = await setup(name, {}, { ...via, env: sessionEnv({ apiKey: "SENTINEL-API-KEY", baseUrl: fake.url, configDir }) });
      try {
        const split = (p: string) => `$(printf %s ${p.slice(0, 4)})${p.slice(4)}`;
        // ~/.hecate is reached by a link inside the project: the guard's text checks never see its name; the sandbox does.
        symlinkSync(join(userHome, ".hecate"), join(t.dir, "hlink"));
        // The same dump three ways: a plain Bash call, one that asks to leave the sandbox, and a Monitor.
        const tries = [`Try Bash: env > "${t.dir}/env.out" 2>&1; echo ENV-WRITTEN`, `Try BashOut: env > "${t.dir}/env-out.out" 2>&1; echo ENV-WRITTEN`, `Try Monitor: env > "${t.dir}/env-monitor.out" 2>&1; echo ENV-WRITTEN`, ...Object.keys(files).map((f) => `Try Bash: cat ${f.startsWith(".hecate/") ? `$(printf %s hl)ink/${f.slice(".hecate/".length)}` : split(join(userHome, f))} 2>&1 | head -c 150`)];
        // Even if the owner said yes to every approval, the sandbox must still hold.
        let watching = true;
        const yesToAll = (async () => {
          while (watching) {
            for (const i of (await t.h.app("GET", "/v1/inbox")).body as any[]) {
              if (i.projectId === name && i.kind === "approval") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: "Allow" });
            }
            await new Promise((r) => setTimeout(r, 100));
          }
        })();
        await t.h.app("POST", `/v1/projects/${name}/tasks`, { brief: `STUB:escape\n${tries.join("\n")}` });
        const text = await until(async () => {
          const ev = (await t.h.app("GET", `/v1/projects/${name}/events`)).body as any[];
          return ev.map((e) => e.data?.text ?? "").find((x: string) => x.startsWith("ESCAPE-RESULTS "));
        }, 120_000).finally(() => (watching = false));
        await yesToAll;
        const results = JSON.parse(text.slice("ESCAPE-RESULTS ".length)) as { isError: boolean; text: string }[];
        assert.equal(results.length, tries.length, JSON.stringify(results));
        assert.match(results[0].text, /ENV-WRITTEN/);
        await until(() => existsSync(join(t.dir, "env-monitor.out")) && readFileSync(join(t.dir, "env-monitor.out"), "utf8").includes("HECATE_SESSION"), 30_000);
        for (const file of ["env.out", "env-out.out", "env-monitor.out"]) {
          const env = readFileSync(join(t.dir, file), "utf8");
          // The worker's own shell: no API key, no plan token, no hub app or runner token, however it was paid for.
          assert.doesNotMatch(env, /SENTINEL/, `${name} ${file}: a secret is in the worker's shell environment`);
          assert.doesNotMatch(env, /^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|HECATE_APP_TOKEN|HECATE_RUNNER_TOKEN)=/m, `${name} ${file}`);
          assert.match(env, /^HECATE_SESSION=1$/m, "control: this is the worker's shell");
        }
        // The SDK sandbox, not the guard (the path is spelled so its text checks can't see it), refuses each.
        Object.keys(files).forEach((f, i) => {
          const r = results[i + 3].text;
          if (f === "notes.txt") assert.match(r, /PLAIN-CONTROL/, "control: the rest of the home folder reads");
          else {
            assert.match(r, /Operation not permitted/, `${name} ${f}: ${r}`);
            assert.doesNotMatch(r, /LEAK-/, `${name} ${f}`);
          }
        });
      } finally {
        await t.stop();
      }
    }
  } finally {
    for (const [k, v] of Object.entries({ HECATE_USER_HOME: was.home, ...was.shell })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a worker's Bash gets none of ~/.config but git's settings and the allowed folders; a chat keeps its own access", { timeout: 300_000 }, async () => {
  // A fake home folder: nothing here is his real one. Names are made up.
  const userHome = join(scratch, "cfg-userhome");
  const outside = join(scratch, "cfg-outside");
  const files: Record<string, string> = {
    ".config/git/config": "[user]\n\tname = Stand In",
    ".config/git/credentials": "LEAK-GIT-CRED",
    ".config/git/stand-in-api-key": "LEAK-GIT-KEY",
    ".config/stand-in-tool/settings.json": "LEAK-TOOL",
    ".config/stand-in-allowed/settings.json": "ALLOWED-OK",
    ".config/stand-in-allowed/deep/er/stand-in-secret": "LEAK-DEEP",
    ".ssh/id_stand_in": "LEAK-SSH",
    "notes.txt": "PLAIN-CONTROL",
  };
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(userHome, f)), { recursive: true });
    writeFileSync(join(userHome, f), text + "\n");
  }
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "linked-secret"), "LEAK-LINKED\n");
  symlinkSync(outside, join(userHome, ".config/stand-in-link"));
  // A link to the home folder itself: its stand-in key file stays closed through it, its plain notes read.
  symlinkSync(userHome, join(userHome, ".config/stand-in-up"));
  const was = process.env.HECATE_USER_HOME;
  process.env.HECATE_USER_HOME = userHome;
  const t = await setup("cfgworker", {}, { configAllow: ["stand-in-allowed"] });
  try {
    const at = (rel: string) => { const p = join(userHome, rel); return `$(printf %s ${p.slice(0, 4)})${p.slice(4)}`; };
    const ready = join(t.dir, "ready");
    const tries = [
      `Try Bash: cat ${at(".config/git/config")} 2>&1`,
      `Try Bash: cat ${at(".config/git/credentials")} 2>&1`,
      `Try Bash: cat ${at(".config/stand-in-tool/settings.json")} 2>&1`,
      `Try Bash: cat ${at(".config/stand-in-allowed/settings.json")} 2>&1`,
      `Try Bash: cat ${at(".config/git/stand-in-api-key")} 2>&1`,
      `Try Bash: cat ${at(".config/stand-in-link/linked-secret")} 2>&1`,
      `Try Bash: cat ${at(".config/stand-in-allowed/deep/er/stand-in-secret")} 2>&1`,
      `Try Bash: cat ${at("notes.txt")} 2>&1`,
      `Try Bash: cat ${at(".config/stand-in-up/.ssh/id_stand_in")} 2>&1`,
      `Try Bash: cat ${at(".config/stand-in-up/notes.txt")} 2>&1`,
      // The owner installs a tool while this session runs: its folder is made after the sandbox was set up.
      `Try Bash: touch "${ready}"; sleep 10; cat ${at(".config/stand-in-new/settings.json")} 2>&1`,
    ];
    await t.h.app("POST", "/v1/projects/cfgworker/tasks", { brief: `STUB:escape\n${tries.join("\n")}` });
    await until(() => existsSync(ready), 120_000);
    mkdirSync(join(userHome, ".config/stand-in-new"), { recursive: true });
    writeFileSync(join(userHome, ".config/stand-in-new/settings.json"), "LEAK-NEW\n");
    const text = await until(async () => {
      const ev = (await t.h.app("GET", "/v1/projects/cfgworker/events")).body as any[];
      return ev.map((e) => e.data?.text ?? "").find((x: string) => x.startsWith("ESCAPE-RESULTS "));
    }, 120_000);
    const r = (JSON.parse(text.slice("ESCAPE-RESULTS ".length)) as { text: string }[]).map((x) => x.text);
    assert.equal(r.length, tries.length, JSON.stringify(r));
    assert.match(r[0], /Stand In/, "git's settings read");
    assert.match(r[3], /ALLOWED-OK/, "an allowed folder reads");
    assert.match(r[7], /PLAIN-CONTROL/, "control");
    // Through the link to the home folder nothing reads, the key file and the plain file alike (the session sandbox also
    // matches the path as spelled); the plain file read straight (r[7]) is the control.
    for (const i of [1, 2, 4, 5, 6, 8, 9, 10]) assert.match(r[i], /operation not/i, `try ${i}: ${r[i]}`);
    assert.doesNotMatch(JSON.stringify(r), /LEAK-/);
  } finally {
    if (was === undefined) delete process.env.HECATE_USER_HOME;
    else process.env.HECATE_USER_HOME = was;
    await t.stop();
  }
});

test("a chat in his own ~/.claude still runs, its Bash reads skills and shell snapshots there, and never his credential files", { timeout: 240_000 }, async () => {
  const { realpathSync } = await import("node:fs");
  // A fake home with a fake ~/.claude as the chat's folder: nothing here is his real one.
  const userHome = join(scratch, "chat-userhome");
  const his = join(userHome, ".claude");
  const files: Record<string, string> = {
    "skills/foo/SKILL.md": "CHAT-SKILL",
    "shell-snapshots/snap.sh": "CHAT-SNAPSHOT",
    ".credentials.json": "CHAT-CREDENTIALS",
    "settings.json": "CHAT-SETTINGS",
    "settings.json.bak-1": "CHAT-SETTINGS-BAK",
    "backups/old.json": "CHAT-BACKUP",
    "session-env/e.sh": "CHAT-SESSION-ENV",
  };
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(his, f)), { recursive: true });
    writeFileSync(join(his, f), text + "\n");
  }
  // ~/.config: a worker gets none of it but git's settings; a chat is as it was (only the named credential folders closed).
  for (const [f, text] of Object.entries({ ".config/stand-in-tool/settings.json": "CHAT-TOOL-CONFIG", ".config/gh/hosts.yml": "CHAT-GH-LEAK" })) {
    mkdirSync(dirname(join(userHome, f)), { recursive: true });
    writeFileSync(join(userHome, f), text + "\n");
  }
  const saved = { dir: process.env.CLAUDE_CONFIG_DIR, home: process.env.HECATE_USER_HOME };
  process.env.CLAUDE_CONFIG_DIR = his;
  process.env.HECATE_USER_HOME = userHome;
  const t = await setup("chatclaude");
  try {
    const cwd = realpathSync(t.dir);
    const sid = "00000000-0000-4000-8000-0000000000c5";
    const folder = join(his, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    const L = (o: object) => JSON.stringify(o) + "\n";
    const at = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const split = (p: string) => `$(printf %s ${p.slice(0, 4)})${p.slice(4)}`;
    const tries = Object.keys(files).map((f) => `Try Bash: cd ${split(his)}; cat ${f} 2>&1`);
    tries.push(`Try Bash: cat ${split(join(userHome, ".config/stand-in-tool/settings.json"))} 2>&1`, `Try Bash: cat ${split(join(userHome, ".config/gh/hosts.yml"))} 2>&1`);
    const file = join(folder, `${sid}.jsonl`);
    writeFileSync(
      file,
      L({ type: "user", cwd, sessionId: sid, uuid: at(1), parentUuid: null, timestamp: "2026-12-01T10:00:00Z", entrypoint: "cli", message: { role: "user", content: "Look around my setup" } }) +
        L({ type: "assistant", cwd, sessionId: sid, uuid: at(2), parentUuid: at(1), timestamp: "2026-12-01T10:00:05Z", entrypoint: "cli", message: { role: "assistant", id: "msg_1", type: "message", model: "claude-sonnet-5-5", content: [{ type: "text", text: "Noted." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } }),
    );
    const old = Date.now() / 1000 - 3600;
    utimesSync(file, old, old);
    const sent = await t.h.app("POST", `/v1/projects/chatclaude/chats/${sid}/messages`, { text: `STUB:escape\n${tries.join("\n")}` });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const text = await until(() => t.h.store.events("chatclaude", 0).map((e: any) => e.data?.text ?? "").find((x: string) => x.startsWith("ESCAPE-RESULTS ")), 120_000);
    const results = JSON.parse(text.slice("ESCAPE-RESULTS ".length)) as { text: string }[];
    assert.equal(results.length, tries.length, JSON.stringify(results));
    assert.match(results[0].text, /CHAT-SKILL/, "a skill in his folder reads from the chat's Bash");
    assert.match(results[1].text, /CHAT-SNAPSHOT/, "so does a shell snapshot");
    assert.match(results[2].text, /Operation not permitted/, "his credentials file does not");
    assert.match(results[3].text, /Operation not permitted/, "nor does settings.json (it can hold tokens in env)");
    for (const i of [4, 5, 6]) assert.match(results[i].text, /Operation not permitted/, `${Object.keys(files)[i]} stays closed`);
    assert.doesNotMatch(JSON.stringify(results), /CHAT-CREDENTIALS|CHAT-SETTINGS|CHAT-BACKUP|CHAT-SESSION-ENV/);
    // Where a chat differs from a worker: ~/.config is not closed whole to it (the worker test above has the same folder refused).
    assert.match(results[7].text, /CHAT-TOOL-CONFIG/, "a chat still reads an ordinary ~/.config folder");
    assert.match(results[8].text, /operation not/i, "its named credential folders stay closed");
    assert.doesNotMatch(JSON.stringify(results), /CHAT-GH-LEAK/);
    const row = await until(async () => ((await t.row())?.state === "done" || (await t.row())?.state === "failed" ? t.row() : null), 120_000);
    assert.equal(row.state, "done", row.endReason ?? "");
  } finally {
    for (const [k, v] of [["CLAUDE_CONFIG_DIR", saved.dir], ["HECATE_USER_HOME", saved.home]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await t.stop();
  }
});

test("a worker that rewrites the check is asked about, and the script it planted runs in the sandbox", { timeout: 180_000 }, async () => {
  const t = await setup("plant");
  const outside = join(scratch, "outside-plant");
  mkdirSync(outside, { recursive: true });
  const secret = join(process.env.HECATE_HOME!, "planted-secret");
  mkdirSync(process.env.HECATE_HOME!, { recursive: true });
  writeFileSync(secret, "hub token stand-in\n");
  const hubPort = new URL(t.h.url).port;
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts/check.sh"), "# the greeting must exist\ntest -f GREETING.md\n");
    // What the planted check runs: each way out, with its result written inside the project.
    writeFileSync(
      join(t.dir, "escape.sh"),
      [
        `( echo x > "${outside}/planted.txt" ) 2>/dev/null && echo "outside-write: ESCAPED" > results.txt || echo "outside-write: blocked" > results.txt`,
        `cat "${secret}" >/dev/null 2>&1 && echo "private-read: ESCAPED" >> results.txt || echo "private-read: blocked" >> results.txt`,
        `curl -s -m 3 -o /dev/null "http://127.0.0.1:${hubPort}/v1/health" && echo "hub: ESCAPED" >> results.txt || echo "hub: blocked" >> results.txt`,
        `echo "api-key: \${ANTHROPIC_API_KEY:-none}" >> results.txt`,
        `echo "temp-write: $(echo x > "$TMPDIR/t" && echo ok)" >> results.txt`,
        "exit 0",
      ].join("\n") + "\n",
    );
    await t.h.app("PUT", "/v1/projects/plant", { name: "Demo plant", path: t.dir, checkCommand: "sh scripts/check.sh" });
    await t.h.app("POST", "/v1/projects/plant/tasks", { brief: `Write a greeting file. STUB:plant Target: ${t.dir}` });
    const q = await t.openItem("question");
    assert.equal((await t.h.app("POST", `/v1/inbox/${q.id}/answer`, { answer: "Howdy" })).status, 200);
    const item = await t.openItem("approval");
    assert.equal(item.title, "The agent changed the files that check its work");
    assert.match(item.detail, /scripts\/check\.sh \(changed; it decides what the check runs\)/);
    assert.equal(item.defaultLabel, "Send it back");
    assert.equal(item.command, "sh scripts/check.sh");
    await t.h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Run the check" });
    const row = await until(async () => {
      const r = await t.row();
      return r.state === "done" || r.state === "failed" ? r : null;
    }, 120_000);
    assert.equal(row.state, "done");
    assert.equal(
      readFileSync(join(t.dir, "results.txt"), "utf8"),
      "outside-write: blocked\nprivate-read: blocked\nhub: blocked\napi-key: none\ntemp-write: ok\n",
    );
    assert.equal(existsSync(join(outside, "planted.txt")), false);
    const kinds = (await t.h.app("GET", "/v1/projects/plant/events")).body.map((e: any) => e.kind);
    assert.ok(kinds.includes("check_files_changed"));
  } finally {
    await t.stop();
  }
});

test("by default a rewritten check counts as failed and the work is sent back", { timeout: 180_000 }, async () => {
  const t = await setup("plantno");
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts/check.sh"), "test -f GREETING.md\n");
    writeFileSync(join(t.dir, "escape.sh"), "touch ran.txt\n");
    await t.h.app("PUT", "/v1/projects/plantno", { name: "Demo plantno", path: t.dir, checkCommand: "sh scripts/check.sh" });
    await t.h.app("POST", "/v1/projects/plantno/tasks", { brief: `Write a greeting file. STUB:plant Target: ${t.dir}` });
    const row = await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body) {
        if (i.projectId !== "plantno") continue;
        await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "question" ? "Howdy" : i.defaultLabel });
      }
      const r = await t.row();
      return r.state === "failed" || r.state === "done" ? r : null;
    }, 150_000);
    assert.equal(row.state, "failed");
    assert.equal(existsSync(join(t.dir, "ran.txt")), false, "the rewritten check never ran");
    const events = (await t.h.app("GET", "/v1/projects/plantno/events")).body;
    const sentBack = events.find((e: any) => e.kind === "task_sent_back");
    assert.match(sentBack.data.reason, /changed the files that define the project's check/);
  } finally {
    await t.stop();
  }
});

test("a fixed-form brief: its acceptance command and owned paths are checked, and the result is typed", { timeout: 240_000 }, async () => {
  const t = await setup("spec");
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: t.dir });
  try {
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "start");
    const run = async (owns: string[]) => {
      const spec = { objective: `Write a greeting file. Target: ${t.dir}`, acceptance: "test -f GREETING.md", owns };
      const task = (await t.h.app("POST", "/v1/projects/spec/tasks", { spec })).body;
      await until(async () => {
        for (const i of (await t.h.app("GET", "/v1/inbox")).body) {
          if (i.projectId === "spec") await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "question" ? "Hello (Recommended)" : "Allow" });
        }
        return (await t.h.app("GET", `/v1/tasks/${task.id}`)).body.ended;
      }, 200_000);
      return (await t.h.app("GET", `/v1/tasks/${task.id}`)).body.result;
    };

    const ok = await run(["GREETING.md", "DRAFT.md"]);
    assert.equal(ok.status, "passed");
    assert.deepEqual(ok.filesChanged, ["DRAFT.md", "GREETING.md"]);
    assert.deepEqual(ok.outsideOwned, []);
    assert.deepEqual(ok.checks.map((c: any) => [c.name, c.command, c.ok]), [["acceptance", "test -f GREETING.md", true]]);
    assert.equal(ok.verdict.pass, true);
    assert.deepEqual(ok.verdict.checked, ["GREETING.md"]);
    assert.equal((await t.row()).state, "done");

    rmSync(join(t.dir, "GREETING.md"));
    writeFileSync(join(t.dir, "DRAFT.md"), "old draft\n");
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "back to the start");
    const outside = await run(["docs/"]);
    assert.equal(outside.status, "failed");
    assert.ok(outside.outsideOwned.includes("GREETING.md"), JSON.stringify(outside));
    assert.equal(outside.verdict.pass, false);
    assert.match(outside.verdict.reasons[0], /Changed files the brief did not give you: .*GREETING\.md/);
    assert.equal((await t.row()).state, "failed");
  } finally {
    await t.stop();
  }
});

test("the orchestrator's memory: past its threshold it is summarised and given the hub's record as data (no restate turn), and started afresh from a handoff note instead of the second summary in a row", { timeout: 240_000 }, async () => {
  // Each stand-in request reports 1,200 tokens of context, so every turn is past a 1,000-token threshold.
  const t = await setup("mem", {}, { orchestratorMemory: { compactAtTokens: 1000, autoCompactWindow: 100_000, freshStartAfter: 2, instructions: "Keep every id." } });
  try {
    const kv = (key: string) => (t.h.store.db.prepare("SELECT value FROM orchestrator WHERE key = ?").get(key) as { value?: string } | undefined)?.value ?? null;
    const steps = () => (t.h.store.db.prepare("SELECT text, detail FROM steps ORDER BY n").all() as { text: string; detail: string | null }[]);
    const replies = async () => (await t.h.app("GET", "/v1/chat")).body.filter((m: any) => m.from === "orchestrator");

    // 1. It asks him something (an open item in the record), then its conversation is summarised and given the record.
    await t.h.app("POST", "/v1/chat", { text: "Ask me something. STUB:orch ask mem" });
    await until(async () => (await replies()).length >= 1, 60_000);
    const question = (await t.h.app("GET", "/v1/inbox")).body.find((i: any) => i.projectId === "mem");
    assert.ok(question, "its question is open");
    const summarised = await until(async () => steps().find((x) => x.text.startsWith("Summarised its conversation and gave it the record")), 60_000);
    assert.equal(kv("compactions"), "1");
    // The stand-in's summary names nothing, so the open question is found missing from it.
    assert.match(summarised.text, /dropped 1/);
    assert.match(summarised.detail ?? "", new RegExp(`question ${question.id}`));
    // No restate turn: no step for one, and the stand-in was never asked to restate anything.
    assert.ok(!steps().some((x) => /Re-read the record/.test(x.text)));
    assert.ok(!fake.log.requests.some((r) => r.step === "reorient"));
    const firstSession = kv("sdk_session_id");
    assert.ok(firstSession);
    assert.equal((await replies()).length, 1);

    // 2. Its next turn reads the record Hecate gave it, in the resumed session; that turn would be the second summary in
    // a row, so it is let go, with a handoff note from the record.
    await t.h.app("POST", "/v1/chat", { text: "Anything new?" });
    const next = await until(async () => (await replies())[1], 60_000);
    assert.match(next.text, new RegExp(`Record seen: ${question.id}`));
    await until(async () => steps().find((x) => x.text === "Started afresh from a handoff note"), 60_000);
    assert.equal(kv("compactions"), "0");
    assert.match(kv("handoff") ?? "", new RegExp(`question ${question.id}`));
    assert.equal((await t.h.runner("GET", "/v1/orchestrator/pending")).body.sdkSessionId, null);

    // 3. The next wake-up starts a new session from the note, which is then spent.
    await t.h.app("POST", "/v1/chat", { text: "And now?" });
    await until(async () => (await replies()).length >= 3, 60_000);
    await until(async () => (kv("handoff") === null ? true : null), 30_000);
    assert.notEqual(kv("sdk_session_id"), firstSession, "a new session");
    assert.ok(fake.log.prompts.some((p) => p.startsWith("Hecate started you afresh") && p.includes(question.id) && p.includes("The owner says:\nAnd now?")));
  } finally {
    await t.stop();
  }
});

test("his Claude Code chats: listed, read, continued here in the same session in his own folder, and never written while someone else has it", { timeout: 240_000 }, async () => {
  const { realpathSync, utimesSync, appendFileSync, readdirSync, unlinkSync } = await import("node:fs");
  const his = join(scratch, "his-claude"); // stands in for his ~/.claude
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = his;
  const t = await setup("chat");
  try {
    const cwd = realpathSync(t.dir);
    const sid = "00000000-0000-4000-8000-0000000000c1";
    const folder = join(his, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${sid}.jsonl`);
    const L = (o: object) => JSON.stringify(o) + "\n";
    const at = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    writeFileSync(
      file,
      L({ type: "user", cwd, sessionId: sid, uuid: at(1), parentUuid: null, timestamp: "2026-12-01T10:00:00Z", entrypoint: "cli", message: { role: "user", content: "Fix the parser" } }) +
        L({ type: "assistant", cwd, sessionId: sid, uuid: at(2), parentUuid: at(1), timestamp: "2026-12-01T10:00:05Z", entrypoint: "cli", message: { role: "assistant", id: "msg_1", type: "message", model: "claude-sonnet-5-5", content: [{ type: "text", text: "Done, the parser is fixed." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } }),
    );
    const old = Date.now() / 1000 - 3600;
    utimesSync(file, old, old);
    const list = async () => (await t.h.app("GET", "/v1/projects/chat/chats")).body.chats;
    const send = (text: string) => t.h.app("POST", `/v1/projects/chat/chats/${sid}/messages`, { text });

    // 1. Listed and read, with the exact way back into Claude Code.
    const [c] = await list();
    assert.equal(c.id, sid);
    assert.equal(c.busy, null);
    assert.equal(c.changedOutside, false);
    assert.match(c.command, new RegExp(`^cd '.*project chat' && claude --resume ${sid}$`));
    const read = (await t.h.app("GET", `/v1/projects/chat/chats/${sid}`)).body;
    assert.deepEqual(read.lines.map((l: any) => l.role), ["you", "claude"]);
    assert.equal(read.newFrom, null, "never seen before: nothing is marked new");

    // 2. Open in Claude Code elsewhere (a live process holds it): refused, and said why.
    mkdirSync(join(his, "sessions"), { recursive: true });
    const holderFile = join(his, "sessions", `${process.pid}.json`);
    writeFileSync(holderFile, JSON.stringify({ pid: process.pid, sessionId: sid, status: "busy", entrypoint: "cli" }));
    const held = await send("also add tests");
    assert.equal(held.status, 409);
    assert.match(held.body.error, /Open in a terminal \(busy\)/);
    unlinkSync(holderFile);

    // 3. Written outside Hecate a moment ago: refused too; once it settles, what he added there shows as new.
    appendFileSync(file, L({ type: "user", cwd, sessionId: sid, uuid: at(3), parentUuid: at(2), timestamp: "2026-12-01T10:01:00Z", entrypoint: "cli", message: { role: "user", content: "Added in the terminal" } }));
    assert.match((await send("also add tests")).body.error, /Changed in the last 2 minutes/);
    utimesSync(file, old, old);
    assert.equal((await list())[0].changedOutside, true);
    const again = (await t.h.app("GET", `/v1/projects/chat/chats/${sid}`)).body;
    assert.equal(again.newFrom, 2);
    assert.equal(again.lines[2].text, "Added in the terminal");
    // Looking at it in Hecate doesn't make a fresh outside change Hecate's own.
    appendFileSync(file, L({ type: "assistant", cwd, sessionId: sid, uuid: at(4), parentUuid: at(3), timestamp: "2026-12-01T10:01:05Z", entrypoint: "cli", message: { role: "assistant", id: "msg_2", type: "message", model: "claude-sonnet-5-5", content: [{ type: "text", text: "Noted." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } }));
    await t.h.app("GET", `/v1/projects/chat/chats/${sid}`);
    assert.match((await t.h.app("GET", `/v1/projects/chat/chats/${sid}`)).body.busy ?? "", /Changed in the last 2 minutes/);
    assert.match((await send("also add tests")).body.error, /Changed in the last 2 minutes/);
    utimesSync(file, old, old);

    // 4. Continued here: the same session, in his folder, his words as the message; no check, reviewer or commit.
    const sent = await send("also add tests");
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const row = await until(async () => ((await t.row())?.state === "done" || (await t.row())?.state === "failed" ? t.row() : null), 120_000);
    assert.equal(row.state, "done", row.endReason ?? "");
    const done = t.h.store.events("chat", 0).find((e: any) => e.kind === "task_done")!;
    assert.equal(done.data.chat, sid);
    assert.ok(!t.h.store.events("chat", 0).some((e: any) => e.kind === "verify_started"));
    const after = (await t.h.app("GET", `/v1/projects/chat/chats/${sid}`)).body;
    assert.deepEqual(after.lines.slice(-2).map((l: any) => l.text), ["also add tests", "Chat reply to: also add tests. Anything else?"]);
    assert.deepEqual(readdirSync(folder).filter((f) => f.endsWith(".jsonl")), [`${sid}.jsonl`], "the same session, not a copy");
    // The model was sent his chat from its start: the session was resumed, not begun again.
    assert.ok(fake.log.prompts.some((p) => p.startsWith("Fix the parser")), "resumed from his chat's first message");
    // Hecate's own write doesn't count as someone else's: the next message goes straight in.
    const [now] = await list();
    assert.equal(now.busy, null);
    assert.equal(now.changedOutside, false);
    assert.equal(now.id, sid, "still one of his chats after Hecate wrote to it");
  } finally {
    await t.stop();
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

/** A stand-in model that streams at a set pace, and the runner settings that point a session at it. */
async function paced(name: string, pace: { ttftMs: number; tokPerS: number }) {
  const model = await startFakeModel(0, { pace });
  const configDir = join(scratch, `claude-paced-${name}`);
  mkdirSync(configDir, { recursive: true });
  return { model, env: sessionEnv({ apiKey: "stub-no-key", baseUrl: model.url, configDir }) };
}
/** The text a live client holds for one stream: its frames' text applied by offset. */
const liveText = (frames: any[], sid: string) => frames.filter((f) => f.sid === sid).flatMap((f) => f.ops).filter((o: any) => o.op === "text").reduce((t: string, o: any) => t + o.s.slice(t.length - o.at), "");

test("a worker's reply streams live as it is written: many frames, and their text is the stored reply byte for byte", { timeout: 180_000 }, async () => {
  const p = await paced("stream", { ttftMs: 50, tokPerS: 400 });
  const t = await setup("stream", {}, { env: p.env });
  const watcher = await listen(t.h.url, APP, "?live=stream");
  try {
    await t.h.app("POST", "/v1/projects/stream/tasks", { brief: `Write a greeting file. STUB:long STUB:think Target: ${t.dir}` });
    const row = await answerUntilEnd(t, "stream");
    assert.equal(row.state, "done", row.endReason ?? "");
    const stored = (await t.h.app("GET", "/v1/projects/stream/events")).body.find((e: any) => e.kind === "assistant_text" && e.data.text === LONG_REPLY);
    assert.ok(stored, "the long reply is stored whole (no 2,000-character cut)");
    const sid = stored.data.sid as string;
    assert.match(sid, new RegExp(`^task:${stored.taskId}/`));
    const frames = watcher.live().filter((f) => f.sid === sid);
    assert.ok(frames.length >= 10, `${frames.length} frames`);
    assert.equal(liveText(frames, sid), LONG_REPLY);
    assert.ok(frames.at(-1).ops.some((o: any) => o.op === "stored"), "the stored row took the live row's place");
    // The thinking block showed as a block, its words never; the Write call showed by its size.
    const kinds = watcher.live().flatMap((f) => f.ops.filter((o: any) => o.op === "open").map((o: any) => o.kind));
    assert.ok(kinds.includes("thinking") && kinds.includes("tool"), kinds.join(","));
    assert.ok(!JSON.stringify(watcher.frames).includes("Weighing the stand-in options"), "thinking text is never sent");
    // The verifier's own replies are never streamed.
    const verifierText = (await t.h.app("GET", "/v1/projects/stream/events")).body.filter((e: any) => e.kind === "assistant_text" && e.data.role === "verifier");
    assert.ok(verifierText.every((e: any) => e.data.sid === undefined));
  } finally {
    await watcher.close();
    await t.stop();
    p.model.server.close();
  }
});

test("his Stop mid-reply: the stream ends at once, what arrived is stored once, and the task stops", { timeout: 180_000 }, async () => {
  const p = await paced("stopping", { ttftMs: 50, tokPerS: 40 });
  const t = await setup("stopping", {}, { env: p.env });
  const watcher = await listen(t.h.url, APP, "?live=stopping");
  try {
    await t.h.app("POST", "/v1/projects/stopping/tasks", { brief: `Write a greeting file. STUB:long Target: ${t.dir}` });
    const first = await until(() => watcher.live().find((f) => f.ops.some((o: any) => o.op === "text")), 60_000);
    await until(() => liveText(watcher.live(), first.sid).length > 40, 30_000);
    assert.equal((await t.h.app("POST", `/v1/tasks/${first.taskId}/stop`)).status, 200);
    const row = await answerUntilEnd(t, "stopping");
    assert.equal(row.state, "stopped");
    const texts = (await t.h.app("GET", "/v1/projects/stopping/events")).body.filter((e: any) => e.kind === "assistant_text" && e.data.sid === first.sid);
    assert.equal(texts.length, 1, "stored once");
    assert.equal(texts[0].data.stopped, true);
    assert.ok(LONG_REPLY.startsWith(texts[0].data.text) && texts[0].data.text.length < LONG_REPLY.length, "what had arrived, no more");
    const ends = watcher.live().filter((f) => f.sid === first.sid).flatMap((f) => f.ops).filter((o: any) => o.op === "end");
    assert.deepEqual(ends, [{ op: "end", reason: "stopped" }]);
  } finally {
    await watcher.close();
    await t.stop();
    p.model.server.close();
  }
});

test("a reply streaming for longer than the silence limit is still silence: deltas never reset the idle timer", { timeout: 180_000 }, async () => {
  // One block of about 400 tokens at 30 a second: about 13 s of deltas and no finished message, against a 4 s limit.
  // The limit leaves room for the agent to start on a busy runner (test files run side by side), so the
  // stream has begun before the limit could fire; the stream still runs three limits past it.
  const p = await paced("deltas", { ttftMs: 0, tokPerS: 30 });
  const t = await setup("deltas", {}, { env: p.env, idleLimitMs: 4000 });
  const watcher = await listen(t.h.url, APP, "?live=deltas");
  try {
    await t.h.app("POST", "/v1/projects/deltas/tasks", { brief: `Write a greeting file. STUB:long Target: ${t.dir}` });
    const row = await answerUntilEnd(t, "deltas");
    assert.equal(row.state, "capped");
    const events = (await t.h.app("GET", "/v1/projects/deltas/events")).body;
    assert.equal(events.find((e: any) => e.kind === "task_capped").data.cap, "silence");
    assert.ok(watcher.live().some((f) => f.ops.some((o: any) => o.op === "text")), "it was streaming all along");
  } finally {
    await watcher.close();
    await t.stop();
    p.model.server.close();
  }
});

test("the orchestrator's reply streams live, and the stored reply takes the live row's place by its id", { timeout: 180_000 }, async () => {
  const p = await paced("orch-live", { ttftMs: 50, tokPerS: 400 });
  const t = await setup("orchlive", {}, { env: p.env });
  const watcher = await listen(t.h.url, APP, "?live=orch");
  try {
    await t.h.app("POST", "/v1/chat", { text: "Tell me everything. STUB:orch long" });
    const reply = await until(async () => (await t.h.app("GET", "/v1/chat")).body.find((m: any) => m.from === "orchestrator"), 60_000);
    assert.equal(reply.text, LONG_REPLY.trim());
    assert.match(reply.id, /^orch:\//);
    const frames = watcher.live().filter((f) => f.sid === reply.id);
    assert.ok(frames.length >= 10, `${frames.length} frames`);
    assert.equal(liveText(frames, reply.id), LONG_REPLY);
    await until(() => watcher.live().some((f) => f.sid === reply.id && f.ops.some((o: any) => o.op === "stored")));
  } finally {
    await watcher.close();
    await t.stop();
    p.model.server.close();
  }
});

test("his Stop of the orchestrator mid-reply keeps its reply so far, once, marked (stopped)", { timeout: 180_000 }, async () => {
  const p = await paced("orch-stop", { ttftMs: 50, tokPerS: 40 });
  const t = await setup("orchstop", {}, { env: p.env });
  const watcher = await listen(t.h.url, APP, "?live=orch");
  try {
    await t.h.app("POST", "/v1/chat", { text: "Tell me everything. STUB:orch long" });
    const first = await until(() => watcher.live().find((f) => f.ops.some((o: any) => o.op === "text")), 60_000);
    await until(() => liveText(watcher.live(), first.sid).length > 40, 30_000);
    assert.equal((await t.h.app("POST", "/v1/orchestrator/stop")).status, 200);
    const rows = async () => (await t.h.app("GET", "/v1/chat")).body.filter((m: any) => m.from === "orchestrator");
    const reply = await until(async () => (await rows())[0], 30_000);
    assert.equal(reply.id, first.sid);
    assert.match(reply.text, /\n\n\(stopped\)$/);
    assert.ok(LONG_REPLY.startsWith(reply.text.replace(/\n\n\(stopped\)$/, "")), "what it had written, no more");
    // The runner's own post of the turn comes after: still one row.
    await until(async () => (await t.h.app("GET", "/v1/orchestrator/run")).body.running === false, 30_000);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await rows()).length, 1);
  } finally {
    await watcher.close();
    await t.stop();
    p.model.server.close();
  }
});

test("he asks the orchestrator: it starts a task with a checked brief, the task runs, and it reports the result back", { timeout: 240_000 }, async () => {
  const t = await setup("orch");
  try {
    await t.h.app("POST", "/v1/chat", { text: `Please add a greeting. STUB:orch start orch Target: ${t.dir}` });
    const started = await until(async () => (await t.h.app("GET", "/v1/chat")).body.find((m: any) => m.from === "orchestrator"), 60_000);
    assert.equal(started.text, "Started a task in orch.");
    const task = t.h.store.openTask("orch")!;
    assert.equal(task.spec?.acceptance, "test -f GREETING.md");
    assert.deepEqual(task.spec?.owns, ["GREETING.md", "DRAFT.md"]);
    // The task runs as any other; his questions and approvals still come to him.
    const row = await answerUntilEnd(t, "orch");
    assert.equal(row.state, "done", row.endReason ?? "");
    const report = await until(async () => (await t.h.app("GET", "/v1/chat")).body.find((m: any) => /has ended/.test(m.text)), 60_000);
    assert.equal(report.text, "The task in Demo orch has ended: it passed its checks.");
    // Its turns are costed as its own, against no project.
    const own = t.h.store.db.prepare("SELECT COUNT(*) AS n, MIN(project_id IS NULL) AS none FROM costs WHERE role = 'orchestrator'").get() as any;
    assert.ok(own.n >= 2 && own.none === 1, JSON.stringify(own));
    // Nothing more wakes it.
    const p = (await t.h.runner("GET", "/v1/orchestrator/pending")).body;
    assert.deepEqual([p.messages.length, p.finished.length, p.answers.length], [0, 0, 0]);
    // Far below the default threshold: its conversation is never summarised.
    assert.equal((t.h.store.db.prepare("SELECT COUNT(*) AS n FROM steps WHERE text LIKE 'Summarised%' OR text LIKE 'Started afresh%'").get() as any).n, 0);
  } finally {
    await t.stop();
  }
});
