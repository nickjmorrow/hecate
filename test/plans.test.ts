// Progress plans, the ordinary path: the board carries each row's plan (the orchestrator's, a project's, a worker's), a
// step is ticked by the hub from its own records (a verdict, a landing, his answer), a re-plan keeps what was done, the
// quiet hint shows only after a third fresh start in a day, and the orchestrator is told to plan and can. The attacks
// on all of it are in test/attack.test.ts ("progress plans").
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orchestratorPrompt, orchestratorToolNames, orchestratorTools } from "../src/runner/orchestrator.ts";
import { strainHint } from "../src/hub/plans.ts";
import { startHub } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-plans-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

async function hub(name: string) {
  const projectsDir = join(scratch, name);
  mkdirSync(projectsDir, { recursive: true });
  const h = await startHub({ projectsDir });
  for (const id of ["kiln", "orchard"]) {
    const path = join(projectsDir, id);
    mkdirSync(join(path, "src"), { recursive: true });
    writeFileSync(join(path, "src", "a.ts"), "a\n");
    git(path, "init", "-q");
    git(path, "add", "-A");
    git(path, "commit", "-q", "-m", "start");
    h.store.upsertProject({ id, name: id === "kiln" ? "Kiln" : "Orchard", path, checkCommand: "true" });
  }
  return h;
}
const start = async (h: Awaited<ReturnType<typeof hub>>, projectId: string, owns: string[], where?: string) =>
  (await h.orch("POST", "/v1/orchestrator/tasks", { projectId, objective: `Do ${owns[0]}`, acceptance: "true", owns, ...(where ? { where } : {}) })).body as { taskId: string; chatId: string | null };
const pass = (h: Awaited<ReturnType<typeof hub>>, taskId: string) => {
  const t = h.store.task(taskId)!;
  h.store.addEvent({ projectId: t.projectId, taskId, kind: "verdict", data: { result: "pass", text: "made-up pass" } });
  h.store.addEvent({ projectId: t.projectId, taskId, kind: "task_done", data: { summary: "made-up done" } });
};

test("the board shows each row's plan as done/total, and none where there is no plan", async () => {
  const h = await hub("board");
  try {
    const w = await start(h, "kiln", ["src/a.ts"]);
    let board = (await h.app("GET", "/v1/board")).body;
    assert.equal(board.orchestrator.plan, null, "no plan: no number");
    assert.equal(board.projects.find((p: { id: string }) => p.id === "kiln").plan, null);
    // The global orchestrator, the project's own, and the worker each set theirs.
    assert.equal((await h.orch("POST", "/v1/orchestrator/plan", { steps: [{ name: "Fix the glaze", doneWhen: { taskVerified: w.taskId } }, { name: "Glaze lands", doneWhen: { workerLanded: w.chatId } }] })).status, 200);
    assert.equal((await h.orchOf("kiln")("POST", "/v1/orchestrator/plan", { projectId: "kiln", steps: [{ name: "Fix the glaze", doneWhen: { taskVerified: w.taskId } }] })).status, 200);
    const session = (await h.runner("POST", "/v1/sessions", { projectId: "kiln", taskId: w.taskId, role: "worker" })).body.id;
    assert.equal((await h.runner("PUT", `/v1/tasks/${w.taskId}/plan`, { sessionId: session, steps: [{ name: "Recipe checked", doneWhen: { taskVerified: w.taskId } }, { name: "Recipe landed", doneWhen: { taskLanded: w.taskId } }] })).status, 200);
    board = (await h.app("GET", "/v1/board")).body;
    assert.deepEqual([board.orchestrator.plan.done, board.orchestrator.plan.total], [0, 2]);
    const kiln = board.projects.find((p: { id: string }) => p.id === "kiln");
    assert.deepEqual([kiln.plan.done, kiln.plan.total], [0, 1]);
    assert.equal(kiln.agents.find((a: { chatId: string }) => a.chatId === w.chatId).plan.total, 2);
    assert.equal(board.projects.find((p: { id: string }) => p.id === "orchard").plan, null);
    // The hub ticks a step when it records the event.
    pass(h, w.taskId);
    board = (await h.app("GET", "/v1/board")).body;
    assert.deepEqual(board.orchestrator.plan.steps.map((s: { done: boolean }) => s.done), [true, false]);
    assert.equal(board.projects.find((p: { id: string }) => p.id === "kiln").plan.done, 1);
    // A worker's work lands: its landing row is the event.
    h.store.db
      .prepare("INSERT INTO landings (id, project_id, chat_id, task_id, title, merge_commit, before, chat_commit, branch) VALUES ('land-1', 'kiln', ?, ?, 'Fix the glaze', ?, ?, ?, 'main')")
      .run(w.chatId, w.taskId, "a".repeat(40), "b".repeat(40), "c".repeat(40));
    board = (await h.app("GET", "/v1/board")).body;
    assert.equal(board.orchestrator.plan.done, 2);
    assert.equal(board.projects.find((p: { id: string }) => p.id === "kiln").agents.find((a: { chatId: string }) => a.chatId === w.chatId).plan.done, 2, "verified, then landed");
  } finally {
    await h.stop();
  }
});

test("his answer ticks a question's step, and a turn of Main lands once verified", async () => {
  const h = await hub("answers");
  try {
    const main = await start(h, "orchard", ["src/a.ts"], "main");
    const q = (await h.orch("POST", "/v1/orchestrator/ask", { projectId: "orchard", question: "Which apples?", options: [{ label: "Red", text: "" }, { label: "Green", text: "" }], default: "Red" })).body.itemId;
    assert.equal((await h.orch("POST", "/v1/orchestrator/plan", { steps: [{ name: "Pick the apples", doneWhen: { questionAnswered: q } }, { name: "Prune the data", doneWhen: { taskLanded: main.taskId } }] })).status, 200);
    assert.equal((await h.app("POST", `/v1/inbox/${q}/answer`, { answer: "Green" })).status, 200);
    pass(h, main.taskId);
    const plan = (await h.app("GET", "/v1/plans?scope=global")).body.current;
    assert.deepEqual(plan.steps.map((s: { done: boolean }) => s.done), [true, true]);
    assert.equal((await h.app("GET", "/v1/plans?scope=project:nowhere")).status, 404);
    assert.equal((await h.app("GET", "/v1/plans?scope=everything")).status, 404);
    assert.equal((await h.runner("GET", "/v1/plans?scope=global")).status, 403, "his devices only");
  } finally {
    await h.stop();
  }
});

test("a re-plan is a new version that keeps what was done, and says when it changed; an ended task's worker can't re-plan", async () => {
  const h = await hub("replan");
  try {
    const a = await start(h, "kiln", ["src/a.ts"]);
    const b = await start(h, "orchard", ["src/a.ts"]);
    assert.equal((await h.orch("POST", "/v1/orchestrator/plan", { steps: [{ name: "Kiln part", doneWhen: { taskVerified: a.taskId } }] })).status, 200);
    pass(h, a.taskId);
    const v2 = (await h.orch("POST", "/v1/orchestrator/plan", { steps: [{ name: "Kiln part, renamed", doneWhen: { taskVerified: a.taskId } }, { name: "Orchard part", doneWhen: { taskVerified: b.taskId } }] })).body;
    assert.deepEqual([v2.version, v2.done, v2.total], [2, 1, 2]);
    assert.ok(v2.changedAt);
    const steps = (await h.app("GET", "/v1/chat")).body;
    assert.ok(steps.some((m: { from: string; text: string }) => m.from === "step" && m.text === "Changed its plan"), "the change is a step in his conversation");
    const session = (await h.runner("POST", "/v1/sessions", { projectId: "kiln", taskId: a.taskId, role: "worker" })).body.id;
    assert.equal((await h.runner("PUT", `/v1/tasks/${a.taskId}/plan`, { sessionId: session, steps: [{ name: "Mine", doneWhen: { taskVerified: a.taskId } }] })).status, 409);
  } finally {
    await h.stop();
  }
});

test("the quiet hint shows only after a third fresh start in a day", async () => {
  const h = await hub("strain");
  try {
    const restart = () => h.runner("POST", "/v1/orchestrator/memory", { event: "restarted", handoff: "made-up handoff note" });
    await restart();
    await restart();
    assert.equal((await h.app("GET", "/v1/board")).body.orchestrator.strain, null);
    await restart();
    assert.match((await h.app("GET", "/v1/board")).body.orchestrator.strain, /^Started afresh 3 times today/);
    assert.equal(strainHint(h.store, "", Date.now() + 2 * 86_400_000), null, "a day later it is gone");
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].strain, null, "one project's fresh starts are its own");
  } finally {
    await h.stop();
  }
});

test("the orchestrator is told to plan his requests in his words, and its set_plan names its own project", async () => {
  const prompt = orchestratorPrompt();
  assert.match(prompt, /set_plan/);
  assert.match(prompt, /words he'd recognise/);
  assert.match(prompt, /You never mark a step done/);
  assert.ok(orchestratorToolNames(false).includes("mcp__hecate__set_plan"));
  assert.ok(orchestratorToolNames(false, true).includes("mcp__hecate__set_plan"));
  const calls: unknown[][] = [];
  const client = { orchestratorPlan: async (...x: unknown[]) => (calls.push(x), { ok: true }) } as never;
  const call = async (scoped: boolean, projectId: string | null) => {
    const t = ((orchestratorTools(client, null, false, scoped, projectId) as any).instance._registeredTools as Record<string, any>).set_plan;
    await (t.handler ?? t.callback)({ steps: [{ name: "Fix the glaze", doneWhen: { taskVerified: "t1", taskLanded: undefined } }] }, {});
  };
  await call(false, null);
  await call(true, "kiln");
  assert.deepEqual(calls[0], [[{ name: "Fix the glaze", doneWhen: { taskVerified: "t1" } }], undefined]);
  assert.deepEqual(calls[1], [[{ name: "Fix the glaze", doneWhen: { taskVerified: "t1" } }], "kiln"]);
});
