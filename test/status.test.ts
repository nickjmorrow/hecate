import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub } from "./helpers.ts";
import { ruleFor, sweep } from "../src/hub/status.ts";

const row = async (h: Awaited<ReturnType<typeof startHub>>, id: string) => (await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === id);
const DAY = 86_400_000;

test("rules set a project's status from its tasks and record which rule; a status he set aside is never overridden", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/anvil", { name: "Anvil", path: "/tmp/anvil" });
    await h.runner("POST", "/v1/runner/heartbeat");
    assert.equal((await row(h, "anvil")).status, null, "no status before anything happens");

    const t = (await h.app("POST", "/v1/projects/anvil/tasks", { brief: "Fix the parser" })).body;
    let s = (await row(h, "anvil")).status;
    assert.equal(s.status, "working");
    assert.equal(s.by, "rule");
    assert.equal(s.rule, "a task is running");

    await h.runner("POST", "/v1/tasks/claim");
    const asked = (await h.runner("POST", "/v1/inbox", { projectId: "anvil", taskId: t.id, kind: "question", title: "Which parser?", options: [{ label: "A" }, { label: "B" }], defaultLabel: "A" })).body;
    assert.equal((await row(h, "anvil")).status.status, "waiting");
    await h.app("POST", `/v1/inbox/${asked.id}/answer`, { answer: "A" });
    assert.equal((await row(h, "anvil")).status.status, "working");

    await h.runner("POST", "/v1/events", { projectId: "anvil", taskId: t.id, kind: "verify_started" });
    assert.equal((await row(h, "anvil")).status.status, "checking");
    await h.runner("POST", "/v1/events", { projectId: "anvil", taskId: t.id, kind: "task_done", data: { summary: "Parser fixed" } });
    s = (await row(h, "anvil")).status;
    assert.deepEqual([s.status, s.by, s.rule], ["done", "rule", "its last task finished"]);

    // He archives it: new work doesn't move it, it raises a reactivate suggestion instead.
    const set = (await h.app("POST", "/v1/projects/status", { projectIds: ["anvil"], status: "archived", why: "finished for now" })).body;
    assert.equal(set.changed[0].prev.status, "done", "the change says what it was, for Undo");
    await h.app("POST", "/v1/projects/anvil/tasks", { brief: "One more fix" });
    const r = await row(h, "anvil");
    assert.equal(r.status.status, "archived");
    assert.equal(r.status.by, "owner");
    assert.equal(r.suggestion.kind, "reactivate");
    assert.match(r.suggestion.why, /Anvil is archived but has new work/);

    // Accepting brings it back, as his change; the history keeps every step with who made it.
    const decided = (await h.app("POST", "/v1/projects/suggestions", { ids: [r.suggestion.id], accept: true })).body;
    assert.equal(decided.decided, 1);
    assert.equal(decided.changed[0].prev.status, "archived");
    assert.equal((await row(h, "anvil")).status.status, "working");
    assert.equal((await row(h, "anvil")).suggestion, null);
    const hist = (await h.app("GET", "/v1/projects/anvil/status")).body.history;
    assert.deepEqual(hist.map((x: any) => [x.status, x.by]).reverse(), [
      ["working", "rule"],
      ["waiting", "rule"],
      ["working", "rule"],
      ["checking", "rule"],
      ["done", "rule"],
      ["archived", "owner"],
      ["working", "owner"],
    ]);

    // Undo: the app sends back what each was before; null clears a status.
    await h.app("POST", "/v1/projects/status", { changes: [{ projectId: "anvil", status: null }] });
    assert.equal((await row(h, "anvil")).status, null);
    assert.equal((await h.app("POST", "/v1/projects/status", { projectIds: ["anvil"], status: "gone" })).status, 400);
    assert.equal((await h.app("POST", "/v1/projects/status", { projectIds: ["nope"], status: "done" })).status, 404);
    assert.equal((await h.runner("POST", "/v1/projects/status", { projectIds: ["anvil"], status: "done" })).status, 403);
  } finally {
    await h.stop();
  }
});

test("several projects at once; a status he set that isn't setting it aside follows the next event", async () => {
  const h = await startHub();
  try {
    for (const id of ["atlas", "kiln", "orchard"]) await h.app("PUT", `/v1/projects/${id}`, { name: id[0].toUpperCase() + id.slice(1), path: `/tmp/${id}` });
    const out = (await h.app("POST", "/v1/projects/status", { projectIds: ["atlas", "kiln"], status: "inactive" })).body;
    assert.deepEqual(out.changed.map((c: any) => [c.projectId, c.prev]), [["atlas", null], ["kiln", null]]);
    assert.equal((await row(h, "atlas")).status.status, "inactive");

    await h.app("POST", "/v1/projects/status", { projectIds: ["orchard"], status: "done" });
    await h.app("POST", "/v1/projects/orchard/tasks", { brief: "Prune" });
    const r = await row(h, "orchard");
    assert.deepEqual([r.status.status, r.status.by], ["working", "rule"], "done by hand isn't sticky");

    // A rule's pause (a cap, a stop) is overridden by the next task.
    await h.runner("POST", "/v1/runner/heartbeat");
    const task = (await h.runner("POST", "/v1/tasks/claim")).body.task;
    await h.runner("POST", "/v1/events", { projectId: "orchard", taskId: task.id, kind: "task_stopped", data: { reason: "stopped by you" } });
    assert.deepEqual([(await row(h, "orchard")).status.status, (await row(h, "orchard")).status.rule], ["paused", "you stopped its last task"]);
    await h.app("POST", "/v1/projects/orchard/tasks", { brief: "Prune again" });
    assert.equal((await row(h, "orchard")).status.status, "working");
  } finally {
    await h.stop();
  }
});

test("the first run proposes a status for every project from its activity, never archives, and applies nothing", async () => {
  const h = await startHub({ inactiveAfterDays: 14 });
  try {
    for (const id of ["busy", "chatty", "quiet", "old"]) await h.app("PUT", `/v1/projects/${id}`, { name: id, path: `/tmp/${id}` });
    await h.app("POST", "/v1/projects/busy/tasks", { brief: "Work" });
    const now = Date.now();
    h.store.db.prepare("UPDATE projects SET created_at = ? WHERE id IN ('chatty', 'old')").run(new Date(now - 40 * DAY).toISOString());
    h.store.db.prepare("UPDATE projects SET created_at = ? WHERE id = 'quiet'").run(new Date(now - 5 * DAY).toISOString());
    const chats: Record<string, string> = { chatty: new Date(now - 3_600_000).toISOString(), adopted: new Date(now - 9 * DAY).toISOString() };
    await h.app("PUT", "/v1/projects/adopted", { name: "adopted", path: "/tmp/adopted" }); // added today, last chat 9 days ago
    const made = await sweep(h.store, 14, async (id) => chats[id] ?? null, now);
    assert.equal(made, 4, "busy already has its status from the rules");
    const b = (await h.app("GET", "/v1/board")).body.projects;
    const got = Object.fromEntries(b.map((p: any) => [p.id, [p.suggestion?.status, p.suggestion?.kind, p.suggestion?.why]]));
    assert.deepEqual(got.busy, [undefined, undefined, undefined]);
    const busy = b.find((p: any) => p.id === "busy");
    assert.deepEqual([busy.status.status, busy.status.by], ["working", "rule"]);
    assert.deepEqual(got.chatty, ["working", "first_run", "a Claude Code chat today"]);
    assert.deepEqual(got.quiet, ["done", "first_run", "last activity 5 days ago, nothing running"]);
    assert.deepEqual(got.old, ["inactive", "first_run", "nothing for 40 days"]);
    assert.deepEqual(got.adopted, ["done", "first_run", "last activity 9 days ago, nothing running"], "being added isn't activity");
    assert.ok(b.every((p: any) => p.suggestion?.status !== "archived"));
    assert.equal(b.find((p: any) => p.id === "old").status, null, "a suggestion is never applied by itself");
    assert.equal(await sweep(h.store, 14, async () => null, now), 0, "the first run happens once; open ones aren't repeated");

    // Accept all, then Skip leaves nothing open.
    const ids = b.filter((p: any) => p.suggestion).map((p: any) => p.suggestion.id);
    const done = (await h.app("POST", "/v1/projects/suggestions", { ids, accept: true })).body;
    assert.equal(done.changed.length, 4);
    assert.equal((await row(h, "old")).status.status, "inactive");
    assert.equal((await row(h, "old")).status.by, "owner");
  } finally {
    await h.stop();
  }
});

test("after the first run: quiet projects are suggested inactive once, and a set-aside one with a new chat gets reactivate", async () => {
  const h = await startHub();
  try {
    for (const id of ["lantern", "quill"]) await h.app("PUT", `/v1/projects/${id}`, { name: id === "quill" ? "Quill" : "Lantern", path: `/tmp/${id}` });
    const now = Date.now();
    h.store.setSetting("statusFirstRun", new Date(now).toISOString());
    h.store.db.prepare("UPDATE projects SET created_at = ?").run(new Date(now - 30 * DAY).toISOString());
    assert.equal(await sweep(h.store, 14, async () => null, now), 2);
    const s = (await row(h, "lantern")).suggestion;
    assert.deepEqual([s.status, s.kind, s.why], ["inactive", "inactive", "nothing for 30 days"]);
    await h.app("POST", "/v1/projects/suggestions", { ids: [s.id], accept: false });
    assert.equal(await sweep(h.store, 14, async () => null, now + DAY), 0, "skipped: not asked again while it stays quiet");

    // Quill archived by him; a chat after that raises reactivate (the rule never touches it).
    await h.app("POST", "/v1/projects/suggestions", { ids: [(await row(h, "quill")).suggestion.id], accept: false });
    await h.app("POST", "/v1/projects/status", { projectIds: ["quill"], status: "archived" });
    const later = new Date(Date.now() + 60_000).toISOString();
    assert.equal(await sweep(h.store, 14, async (id) => (id === "quill" ? later : null), now + 2 * DAY), 1);
    const q = await row(h, "quill");
    assert.equal(q.status.status, "archived");
    assert.deepEqual([q.suggestion.kind, q.suggestion.status, q.suggestion.why], ["reactivate", "working", "Quill is archived but has a new chat: reactivate?"]);
  } finally {
    await h.stop();
  }
});

test("the orchestrator: resting projects are left out of its board, refused new work unless he names them, and its status changes are its own", async () => {
  const h = await startHub();
  try {
    // Real folders: owned paths are checked on disk, and a project folder that isn't there refuses them.
    for (const id of ["atlas", "kiln"]) await h.app("PUT", `/v1/projects/${id}`, { name: id === "kiln" ? "Kiln" : "Atlas", path: mkdtempSync(join(tmpdir(), `hecate-${id}-`)), checkCommand: "true" });
    await h.app("POST", "/v1/projects/status", { projectIds: ["kiln"], status: "archived" });
    let b = (await h.orch("GET", "/v1/orchestrator/board")).body;
    assert.deepEqual(b.projects.map((p: any) => p.id), ["atlas"]);
    assert.equal(b.restingLeftOut, 1);
    b = (await h.orch("GET", "/v1/orchestrator/board?all=1")).body;
    assert.deepEqual(b.projects.map((p: any) => [p.id, p.status]), [["atlas", null], ["kiln", "archived"]]);

    const brief = { projectId: "kiln", objective: "Fire the kiln", acceptance: "true", owns: ["src"] };
    const refused = await h.orch("POST", "/v1/orchestrator/tasks", brief);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /Kiln is archived/);
    // His message that doesn't name it doesn't count; one that does lets it start.
    const vague = (await h.app("POST", "/v1/chat", { text: "Do the usual" })).body;
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", { ...brief, requestId: vague.id })).status, 409);
    const named = (await h.app("POST", "/v1/chat", { text: "Please fire up kiln again" })).body;
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", { ...brief, requestId: named.id })).status, 200);

    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/atlas/status", { status: "paused" })).status, 400, "why is required");
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/atlas/status", { status: "paused", why: "he asked to hold Atlas" })).status, 200);
    const a = (await row(h, "atlas")).status;
    assert.deepEqual([a.status, a.by, a.why], ["paused", "orchestrator", "he asked to hold Atlas"]);
    const steps = h.store.db.prepare("SELECT text, detail FROM steps ORDER BY n").all() as any[];
    assert.deepEqual([steps.at(-1).text, steps.at(-1).detail], ["Marked Atlas paused", "he asked to hold Atlas"]);
  } finally {
    await h.stop();
  }
});

test("ruleFor: each board state's status and rule", () => {
  assert.equal(ruleFor("idle"), null);
  assert.equal(ruleFor("failed")?.status, "waiting");
  assert.equal(ruleFor("paused")?.rule, "a spend cap stopped its task");
  assert.equal(ruleFor("stuck")?.status, "working");
});

test("verifier's cases: a rule finding it busy clears stale proposals; undo puts a rule's status back as the rule's; skipped reactivate comes back on newer work; decide skips repeats", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/anvil", { name: "Anvil", path: "/tmp/anvil" });
    const now = Date.now();
    h.store.db.prepare("UPDATE projects SET created_at = ?").run(new Date(now - 40 * DAY).toISOString());
    await sweep(h.store, 14, async () => null, now);
    const stale = (await row(h, "anvil")).suggestion;
    assert.equal(stale.status, "inactive");
    await h.app("POST", "/v1/projects/anvil/tasks", { brief: "Work" });
    assert.equal((await row(h, "anvil")).suggestion, null, "a task started: the inactive proposal is gone");
    assert.equal((await h.app("POST", "/v1/projects/suggestions", { ids: [stale.id, stale.id], accept: true })).body.decided, 0);

    // Undo of archive over a rule's working: back as the rule's, so the next event moves it again.
    const before = (await h.app("POST", "/v1/projects/status", { projectIds: ["anvil"], status: "archived" })).body.changed[0].prev;
    assert.deepEqual([before.status, before.by], ["working", "rule"]);
    await h.app("POST", "/v1/projects/status", { changes: [{ projectId: "anvil", status: before.status, rule: before.rule }] });
    const back = (await row(h, "anvil")).status;
    assert.deepEqual([back.status, back.by, back.rule], ["working", "rule", "a task is running"]);
    assert.equal((await h.app("POST", "/v1/projects/status", { changes: [{ projectId: "anvil", status: null, rule: "x" }] })).status, 400);

    // Archived, new work, skip; newer work asks again.
    await h.app("POST", "/v1/projects/status", { projectIds: ["anvil"], status: "archived" });
    await h.runner("POST", "/v1/runner/heartbeat");
    const t = (await h.runner("POST", "/v1/tasks/claim")).body.task;
    const r1 = (await row(h, "anvil")).suggestion;
    assert.equal(r1.kind, "reactivate");
    await h.app("POST", "/v1/projects/suggestions", { ids: [r1.id], accept: false });
    await h.runner("POST", "/v1/events", { projectId: "anvil", taskId: t.id, kind: "task_done", data: { summary: "ok" } });
    assert.equal((await row(h, "anvil")).suggestion, null, "done is not new work");
    await new Promise((r) => setTimeout(r, 5));
    await h.app("POST", "/v1/projects/anvil/tasks", { brief: "More" });
    assert.equal((await row(h, "anvil")).suggestion?.kind, "reactivate", "newer work after the skip asks again");

    // Projects added after the first run get their own proposal.
    await h.app("PUT", "/v1/projects/lantern", { name: "Lantern", path: "/tmp/lantern" });
    assert.equal(await sweep(h.store, 14, async () => null, Date.now() + 1000), 1);
    assert.equal((await row(h, "lantern")).suggestion.kind, "first_run");
  } finally {
    await h.stop();
  }
});

test("the orchestrator can't set a project aside unless his message names it", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/atlas", { name: "Atlas", path: "/tmp/atlas" });
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/atlas/status", { status: "archived", why: "finished" })).status, 409);
    const asked = (await h.app("POST", "/v1/chat", { text: "archive Atlas please" })).body;
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/atlas/status", { status: "archived", why: "he asked", requestId: asked.id })).status, 200);
    assert.equal((await row(h, "atlas")).status.by, "orchestrator");
  } finally {
    await h.stop();
  }
});
