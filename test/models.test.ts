// Which model each agent runs on: Automatic's picks, his choices for the orchestrator, a project and a task, and the
// model a run really used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULES, decide, pickForVerifier, pickModel, ruleFamily, type Classifier } from "../src/shared/models.ts";
import { graphView } from "../src/hub/graph.ts";
import { startHub } from "./helpers.ts";

const CATALOG = [
  { value: "default", displayName: "Default", description: "Claude Code's default" },
  { value: "opus", displayName: "Opus", description: "Opus · most capable", resolvedModel: "claude-opus-9-9" },
  { value: "sonnet", displayName: "Sonnet", description: "Sonnet · everyday", resolvedModel: "claude-sonnet-9-9" },
  { value: "haiku", displayName: "Haiku", description: "Haiku · fastest", resolvedModel: "claude-haiku-9-9" },
];

const task = (text: string, owns?: number) => ruleFamily({ text, kind: "task", owns })?.family ?? null;

test("Automatic: the rules decide the clear cases and leave the rest to the next engine", async () => {
  assert.equal(task("Redesign the settings screen"), "opus");
  assert.equal(task("Research how the sync conflicts happen"), "opus");
  assert.equal(task("x".repeat(1600)), "opus", "a long brief");
  assert.equal(task("Add a button", 7), "opus", "many files");
  assert.equal(task("Fix the typo in the header"), "haiku");
  assert.equal(task("Fix the typo in the header", 3), null, "small, but across files: not clear");
  assert.equal(task("Add a dark mode toggle to the menu"), null, "not clear: the next engine decides");
  const orch = (text: string) => ruleFamily({ text, kind: "orchestrator" })?.family ?? null;
  assert.equal(orch("What's going on?"), "sonnet");
  assert.equal(orch("Plan the move to the new API"), "opus");
  assert.equal(orch("y".repeat(400)), null);

  // Engines are asked in turn; the first that decides wins and is recorded; one that fails is skipped.
  const asked: string[] = [];
  const fake = (name: string, family: "opus" | "sonnet" | "haiku" | null, fail = false): Classifier => ({
    name,
    classify: async () => {
      asked.push(name);
      if (fail) throw new Error("down");
      return family ? { family, why: `${name} says so`, costUsd: 0.0004, model: "claude-haiku-9-9" } : null;
    },
  });
  let d = await decide({ text: "Fix the typo", kind: "task" }, [RULES, fake("haiku", "sonnet")]);
  assert.deepEqual([d.family, d.engine, asked], ["haiku", "rules", []], "the rules decided: no model is called");
  d = await decide({ text: "Add a dark mode toggle", kind: "task" }, [RULES, fake("broken", null, true), fake("haiku", "opus")]);
  assert.deepEqual([d.family, d.engine, d.costUsd, asked], ["opus", "haiku", 0.0004, ["broken", "haiku"]]);
  d = await decide({ text: "Add a dark mode toggle", kind: "task" }, [RULES, fake("unsure", null)]);
  assert.deepEqual([d.family, d.engine], ["sonnet", "default"]);

  // His pick wins and calls nothing; Automatic passes the family's alias; the reviewer follows the worker.
  asked.length = 0;
  assert.deepEqual(await pickModel("claude-opus-9-9", { text: "x", kind: "task" }, [fake("haiku", "haiku")]), { model: "claude-opus-9-9", why: null, engine: "you", decision: null });
  assert.equal(asked.length, 0);
  const typo = await pickModel("auto", { text: "Fix the typo", kind: "task" }, [RULES]);
  assert.deepEqual([typo.model, typo.engine], ["haiku", "rules"]);
  assert.match(typo.why ?? "", /^Haiku: /);
  assert.equal(pickForVerifier(typo, "auto").model, "sonnet");
  assert.equal(pickForVerifier({ model: "opus", why: "x", engine: "rules" }, "auto").model, "opus");
  assert.equal(pickForVerifier(typo, "claude-sonnet-9-9").model, "claude-sonnet-9-9");
});

test("models are chosen for the orchestrator, a project and a task, each Automatic by default", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    // Before the runner reports its list, any id is taken; "auto" is the default everywhere.
    let m = (await h.app("GET", "/v1/models")).body;
    assert.deepEqual([m.models, m.orchestrator, m.orchestratorUsed], [[], "auto", null]);
    assert.equal((await h.app("PUT", "/v1/runner/models", { models: CATALOG })).status, 403, "only the runner reports the list");
    assert.equal((await h.runner("PUT", "/v1/runner/models", { models: CATALOG })).body.models, 3, "Claude Code's own default is left out");
    m = (await h.app("GET", "/v1/models")).body;
    assert.deepEqual(m.models.map((x: any) => x.value), ["opus", "sonnet", "haiku"]);

    // A task takes the project's default unless he picks one; a model not in the list is refused.
    let t = (await h.app("POST", "/v1/projects/demo/tasks", { brief: "One" })).body;
    assert.equal(t.model, "auto");
    assert.equal((await h.app("PUT", "/v1/projects/demo/model", { model: "gpt-4" })).status, 400);
    assert.equal((await h.app("PUT", "/v1/projects/demo/model", { model: "sonnet" })).body.model, "sonnet");
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].model, "sonnet");
    assert.equal((await h.app("POST", "/v1/projects/demo/tasks", { brief: "Two", model: "claude-opus-9-9" })).body.model, "claude-opus-9-9", "a resolved id counts");
    assert.equal((await h.app("POST", "/v1/projects/demo/tasks", { brief: "Three", model: "nope" })).status, 400);
    t = (await h.app("POST", "/v1/projects/demo/tasks", { brief: "Four" })).body;
    assert.equal(t.model, "sonnet", "the project's default");

    // A retry keeps the task's model, or takes the one he picks.
    h.store.addEvent({ projectId: "demo", taskId: t.id, kind: "task_failed", data: { reason: "x" } });
    for (const x of h.store.db.prepare("SELECT id FROM tasks WHERE id != ?").all(t.id) as any[]) h.store.addEvent({ projectId: "demo", taskId: x.id, kind: "task_stopped", data: {} });
    const again = (await h.app("POST", `/v1/tasks/${t.id}/retry`, {})).body;
    assert.equal(again.model, "sonnet");
    h.store.addEvent({ projectId: "demo", taskId: again.id, kind: "task_failed", data: { reason: "x" } });
    assert.equal((await h.app("POST", `/v1/tasks/${again.id}/retry`, { model: "haiku" })).body.model, "haiku");

    // What it really ran on comes from its session, shown on the board and the graph.
    const last = (await h.app("GET", "/v1/board")).body.projects[0];
    assert.deepEqual([last.taskModel, last.taskModelUsed], ["haiku", null]);
    h.store.addEvent({ projectId: "demo", taskId: last.taskId, kind: "session_started", data: { model: "claude-haiku-9-9" } });
    assert.equal((await h.app("GET", "/v1/board")).body.projects[0].taskModelUsed, "claude-haiku-9-9");
    assert.equal(graphView(h.store).yours.find((x) => x.id === last.taskId)?.modelUsed, "claude-haiku-9-9");

    // The orchestrator's choice reaches the runner with what wakes it; its last run's model is shown.
    assert.equal((await h.app("PUT", "/v1/orchestrator/model", { model: "opus" })).body.model, "opus");
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.model, "opus");
    await h.runner("POST", "/v1/costs", { role: "orchestrator", usd: 0.01, model: "claude-opus-9-9" });
    assert.equal((await h.app("GET", "/v1/models")).body.orchestratorUsed, "claude-opus-9-9");
    await h.runner("PUT", "/v1/orchestrator/picked", { model: "sonnet", why: "Sonnet: a short message", engine: "rules" });
    assert.equal((await h.app("GET", "/v1/models")).body.orchestratorPicked.engine, "rules", "which engine decided is kept");
    assert.equal((await h.app("PUT", "/v1/orchestrator/model", {})).body.model, "auto", "nothing picked is Automatic");
    assert.equal((await h.app("GET", "/v1/setup")).body.automatic.length > 2, true, "How it works says how Automatic decides");
  } finally {
    await h.stop();
  }
});
