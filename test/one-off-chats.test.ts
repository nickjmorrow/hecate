// One-off chats are a concept of their own: not a project in the model, not in any list, not reachable through any
// /v1/projects route. They are stored in a private row (kind 'home'); store.project() never returns it, store.place()
// does, and only for the runner's paths that need the chat's folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { Store } from "../src/hub/db.ts";
import { claimShip, cannotShip } from "../src/hub/ship.ts";
import { RULES } from "../src/shared/models.ts";
import { ORCH, RUNNER, startHub, until } from "./helpers.ts";

let fake: Awaited<ReturnType<typeof startFakeModel>>;
const scratch = mkdtempSync(join(tmpdir(), "hecate-one-off-"));
process.env.HECATE_HOME = join(scratch, "home");

before(async () => {
  fake = await startFakeModel();
});
after(() => {
  fake.server.close();
  rmSync(scratch, { recursive: true, force: true });
});

const yesNo = [
  { label: "Yes", text: "Do it." },
  { label: "No", text: "Don't." },
];

/** A hub with one real project (orchard) and one free chat; the chat's home id is returned with it. */
async function withChat(name: string) {
  const projectsDir = join(scratch, name);
  mkdirSync(projectsDir, { recursive: true });
  const h = await startHub({ projectsDir });
  await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: join(scratch, `${name}-orchard`) });
  const made = await h.app("POST", "/v1/chats", { kind: "ask", title: "New chat" });
  assert.equal(made.status, 200);
  const home = h.store.homeProject()!.id;
  return { h, projectsDir, home, chatId: made.body.chat.chatId as string };
}

test("every /v1/projects/:id route with the home id is a 404, and the same routes still find a real project", async () => {
  const { h, home } = await withChat("table");
  try {
    // One body with every field any of these routes reads, so a 404 can't be a 400 for a missing field.
    const body = {
      brief: "x", text: "x", icon: "hammer.fill", command: null, tools: [], model: "auto", steps: ["echo hi"], kind: "build", title: "x",
      name: "X", path: join(scratch, "elsewhere"), status: "done", checkFiles: [], installCommand: null, check: null,
    };
    const walk = h.routes.filter((r) => /^\/v1\/projects\/:id(\/|$)/.test(r.path));
    assert.ok(walk.length >= 20, `found ${walk.length} routes under /v1/projects/:id`);
    for (const r of walk) {
      const roles = r.roles === "public" ? ["app"] : r.roles;
      const as = (roles.includes("app") ? h.app : roles.includes("runner") ? h.runner : h.orch) as typeof h.app;
      const fill = (id: string) => r.path.replace(":id", id).replace(":sid", "0123456789abcdef0123456789abcdef0123");
      const hit = await as(r.method, fill(home), r.method === "GET" ? undefined : body);
      assert.equal(hit.status, 404, `${r.method} ${r.path} with the home id gave ${hit.status}`);
    }
    // The runner has no way to the home through a project route, only its own place route.
    assert.equal((await h.runner("GET", `/v1/projects/${home}`)).status, 403);
    assert.equal((await h.runner("GET", `/v1/places/${home}`)).status, 200);
    assert.equal((await h.app("GET", `/v1/places/${home}`)).status, 403);
    assert.equal((await h.orch("GET", `/v1/places/${home}`)).status, 403);
    // A real project is still found by the plain reads.
    assert.equal((await h.app("GET", "/v1/projects/orchard")).status, 200);
    assert.equal((await h.app("GET", "/v1/projects/orchard/events")).status, 200);
    assert.equal((await h.app("GET", "/v1/projects/orchard/agents")).status, 200);
    // And a project of that id can't be made over the home.
    assert.equal((await h.app("PUT", `/v1/projects/${home}`, { name: "X", path: join(scratch, "x") })).status, 404);
    assert.throws(() => h.store.upsertProject({ id: home, name: "X", path: join(scratch, "x") }), /Hecate's own/);
    assert.equal(h.store.place(home)?.kind, "home");
  } finally {
    await h.stop();
  }
});

test("store.project() is projects only, store.place() finds the home too; the lists and the status rules leave it out", async () => {
  const { h, home, chatId } = await withChat("place");
  try {
    assert.equal(h.store.project(home), null);
    assert.equal(h.store.place(home)?.kind, "home");
    assert.equal(h.store.project("orchard")?.kind, "project");
    assert.deepEqual(h.store.projects().map((p) => p.id), ["orchard"]);
    const board = (await h.app("GET", "/v1/board")).body;
    assert.equal(board.projects.some((p: any) => p.id === home), false);
    // The home's events don't stop the status rules for the real projects (and give the home no status).
    const task = h.store.addTask({ projectId: home, brief: "A turn", chatId });
    h.store.addEvent({ projectId: home, taskId: task.id, kind: "task_queued" } as any);
    h.store.addEvent({ projectId: "orchard", kind: "task_queued" } as any);
    const { applyRules, statusOf } = await import("../src/hub/status.ts");
    assert.doesNotThrow(() => applyRules(h.store));
    assert.equal(statusOf(h.store, home), null);
    // Its id is taken for any project made later (adopt and the orchestrator both check it).
    assert.equal(h.store.place("chats")?.id, home);
  } finally {
    await h.stop();
  }
});

test("a one-off chat is reached only through /v1/chats, and what the apps see of it names no project", async () => {
  const { h, home, chatId } = await withChat("surface");
  try {
    const list = await h.app("GET", "/v1/chats");
    assert.equal(list.status, 200);
    assert.deepEqual(Object.keys(list.body).sort(), ["chats", "counts"]);
    assert.equal(list.body.chats.length, 1);
    const made = await h.app("POST", "/v1/chats", { kind: "artifact", title: "A page" });
    for (const c of [...list.body.chats, made.body.chat]) {
      assert.equal("projectId" in c, false, "a free chat has no projectId");
      assert.equal("inPlace" in c, false);
      assert.ok(c.chatId && c.title && c.state && c.kind);
    }
    assert.equal("projectId" in made.body, false);
    // The board's own feed of them says the same.
    const board = (await h.app("GET", "/v1/board")).body;
    assert.ok(board.chats.length >= 1);
    for (const c of board.chats) assert.equal("projectId" in c, false);
    // A turn goes through the chat's own route; the project routes for a task or a message are 404 on the home id.
    assert.equal((await h.app("POST", `/v1/chats/${chatId}/messages`, { text: "Compare two kilns" })).status, 200);
    assert.equal((await h.app("POST", `/v1/projects/${home}/tasks`, { brief: "x", chatId })).status, 404);
    assert.equal((await h.app("POST", `/v1/projects/${home}/messages`, { text: "x" })).status, 404);
    // The kinds that need a project are refused here.
    assert.equal((await h.app("POST", "/v1/chats", { kind: "build", title: "x" })).status, 400);
  } finally {
    await h.stop();
  }
});

test("a free chat works end to end: made, sent a message, and the runner works in the chats folder", { timeout: 180_000 }, async () => {
  const { h, projectsDir, home, chatId } = await withChat("e2e");
  const configDir = join(scratch, "claude-e2e");
  mkdirSync(configDir, { recursive: true });
  const runner = startRunner({
    hubUrl: h.url,
    token: RUNNER,
    env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
    verifierModel: "claude-sonnet-5-5",
    hubPort: Number(new URL(h.url).port),
    pollMs: 200,
    orchestrator: { token: ORCH },
    classifiers: [RULES],
    log: () => {},
  });
  try {
    const sent = await h.app("POST", `/v1/chats/${chatId}/messages`, { text: "STUB:quick Target: cwd" });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.started, true);
    const taskId = sent.body.taskId as string;
    // The runner read the chat's row through its own place route and began a session there.
    const began = await until(() => h.store.events(home, 0).find((e) => e.taskId === taskId && e.kind === "session_started"), 60_000).catch(() => {
      throw new Error(`no session began; events: ${JSON.stringify(h.store.events(home, 0).map((e) => [e.kind, e.data]))}`);
    });
    assert.ok(began);
    assert.equal(h.store.place(home)!.path, join(projectsDir, ".chats"));
    // Writing a file asks him first: the runner's question about the chat's turn reaches the hub (it names the home as its place), and he answers it.
    const ask = await until(async () => (await h.app("GET", "/v1/inbox")).body.find((i: any) => i.chatId === chatId && i.kind === "approval"), 60_000);
    assert.equal((await h.app("POST", `/v1/inbox/${ask.id}/answer`, { answer: "Allow" })).status, 200);
    await until(() => existsSync(join(projectsDir, ".chats", "GREETING.md")), 60_000);
    // It is still no project, however far it got.
    assert.equal((await h.app("GET", `/v1/projects/${home}/events`)).status, 404);
    assert.equal(h.store.project(home), null);
  } finally {
    await runner.stop();
    await h.stop();
  }
});

test("nothing ships from a free chat: refused at the route, at claimShip and at the trigger", async () => {
  const { h, home, chatId } = await withChat("ships");
  try {
    const task = h.store.addTask({ projectId: home, brief: "A turn", chatId });
    // The route: a project's ship routes don't find it; a ship of its task is refused.
    assert.equal((await h.app("GET", `/v1/projects/${home}/ship`)).status, 404);
    assert.equal((await h.app("PUT", `/v1/projects/${home}/ship`, { steps: ["echo hi"] })).status, 404);
    const r = await h.app("POST", `/v1/tasks/${task.id}/ship`, {});
    assert.equal(r.status, 409);
    assert.equal(cannotShip(h.store, task.id), "Free chats have nothing to ship.");
    // The trigger: not even code that tries can make a ship row for the home.
    const insert = () => h.store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, plan) VALUES ('s1', ?, ?, 'button', '[\"echo hi\"]')").run(task.id, home);
    assert.throws(insert, /nothing to ship/);
    assert.equal((h.store.db.prepare("SELECT COUNT(*) AS n FROM ships").get() as any).n, 0);
    // claimShip: with the trigger gone (a row that is already there from older data), the row is refused, never handed out.
    // An existing ship row can't be moved to the home either (a raw UPDATE of project_id).
    h.store.db.exec("DROP TRIGGER ships_not_for_chats");
    insert();
    h.store.db.prepare("UPDATE ships SET project_id = 'orchard' WHERE id = 's1'").run();
    assert.throws(() => h.store.db.prepare("UPDATE ships SET project_id = ? WHERE id = 's1'").run(home), /nothing to ship/);
    assert.equal((h.store.db.prepare("SELECT project_id FROM ships WHERE id = 's1'").get() as any).project_id, "orchard");
    h.store.db.prepare("DELETE FROM ships WHERE id = 's1'").run();
    h.store.db.exec("DROP TRIGGER ships_not_moved_to_chats");
    insert();
    assert.equal(claimShip(h.store), null);
    const row = h.store.db.prepare("SELECT state, note FROM ships WHERE id = 's1'").get() as any;
    assert.equal(row.state, "refused");
    assert.equal(row.note, "Free chats have nothing to ship.");
  } finally {
    await h.stop();
  }
});

test("a free chat's question names the chat, not the private project id: on the board, in the inbox for the app, and in the alert", async () => {
  const { h, home, chatId } = await withChat("origin");
  try {
    const task = h.store.addTask({ projectId: home, brief: "A turn", chatId });
    const q = h.store.addInbox({ projectId: home, taskId: task.id, kind: "question", title: "Which kiln?", options: yesNo, defaultLabel: "Yes" });
    const real = h.store.addInbox({ projectId: "orchard", kind: "question", title: "Which tree?", options: yesNo, defaultLabel: "Yes" });
    const board = (await h.app("GET", "/v1/board")).body;
    const bq = board.questions.find((x: any) => x.id === q.id);
    assert.equal(bq.projectId, null);
    assert.equal(bq.chatId, chatId);
    assert.equal(bq.project, "Chats");
    assert.equal(board.questions.find((x: any) => x.id === real.id).projectId, "orchard");
    const inbox = (await h.app("GET", "/v1/inbox")).body;
    const item = inbox.find((x: any) => x.id === q.id);
    assert.equal(item.projectId, null);
    assert.equal(item.chatId, chatId);
    assert.equal(inbox.find((x: any) => x.id === real.id).projectId, "orchard");
    assert.doesNotMatch(JSON.stringify([board.questions, inbox]), new RegExp(`"projectId":"${home}"`));
    // The runner still sees the real row it asked about.
    assert.equal((await h.runner("GET", "/v1/inbox")).body.find((x: any) => x.id === q.id).projectId, home);
    const answered = await h.app("POST", `/v1/inbox/${q.id}/answer`, { useDefault: true });
    assert.equal(answered.body.projectId, null);
    // The alert reads the home's name; push.ts asks place() for it.
    const { payloadFor } = await import("../src/hub/push.ts");
    assert.match(payloadFor(h.store.item(q.id)!, h.store.place(home)!.name).aps.alert.body, /^Question in Chats$/);
  } finally {
    await h.stop();
  }
});

test("the other home restrictions hold: the orchestrator sees nothing, no Main, no icon, no rename, the folder is not shared", async () => {
  const { h, projectsDir, home } = await withChat("restrict");
  try {
    const count = (table: string) => (h.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
    const before = [count("chats"), count("tasks")];
    const spec = { objective: "Tidy", acceptance: "Tidy", owns: ["notes/"] };
    for (const [method, path, body] of [
      ["POST", "/v1/orchestrator/tasks", { projectId: home, ...spec }],
      ["GET", `/v1/orchestrator/projects/${home}`],
      ["POST", `/v1/orchestrator/projects/${home}/status`, { status: "done", why: "x" }],
      ["POST", `/v1/orchestrator/projects/${home}/messages`, { text: "x" }],
      ["POST", "/v1/orchestrator/ask", { projectId: home, question: "Which?", options: yesNo, default: "Yes" }],
    ] as [string, string, unknown?][]) {
      assert.equal((await h.orch(method, path, body)).status, 404, `${method} ${path}`);
    }
    assert.deepEqual([count("chats"), count("tasks")], before);
    // No Main chat can be made in the home, and no task without a chat falls into one.
    assert.throws(() => h.store.mainChat(home), /no such project/);
    assert.throws(() => h.store.addTask({ projectId: home, brief: "no chat" }), /no such project/);
    // No icon, no rename, no folder shared with a project.
    assert.equal((await h.app("PUT", `/v1/projects/${home}/icon`, { icon: "star" })).status, 404);
    assert.equal((await h.app("GET", `/v1/projects/${home}/icon.png`)).status, 404);
    assert.equal((await h.app("PUT", `/v1/projects/${home}`, { name: "Renamed", path: join(scratch, "r") })).status, 404);
    assert.equal(h.store.place(home)!.name, "Chats");
    assert.equal((await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: join(projectsDir, ".chats") })).status, 409);
    // ensureHomeProject still refuses a folder a project already sits in (old data), and a second call finds the first.
    assert.equal(h.store.ensureHomeProject(join(projectsDir, ".chats")).id, home);
  } finally {
    await h.stop();
  }
});

test("the migration is idempotent on an old-shape database: nothing moves, the trigger is added once, old ids keep working", () => {
  const dir = mkdtempSync(join(scratch, "old-"));
  const file = join(dir, "hub.sqlite");
  // An old-shape file: only what the earliest tables held, plus a free chat's home and a project (made-up rows).
  const raw = new DatabaseSync(file);
  raw.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, check_command TEXT, budget_usd REAL, sort REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), model TEXT NOT NULL DEFAULT 'auto');
    INSERT INTO projects (id, name, path) VALUES ('orchard', 'Orchard', '/tmp/one-off-orchard');
  `);
  raw.close();
  const first = new Store(file);
  const second = (() => {
    first.ensureHomeProject(join(dir, ".chats"));
    first.close();
    return new Store(file);
  })();
  try {
    assert.equal(second.project("chats"), null);
    assert.equal(second.place("chats")?.kind, "home");
    assert.equal(second.project("orchard")?.name, "Orchard");
    const triggers = () => second.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'ships_not_for_chats'").all();
    assert.equal(triggers().length, 1);
    second.close();
    const third = new Store(file); // a third start changes nothing
    assert.equal(third.db.prepare("SELECT COUNT(*) AS n FROM projects").get()!.n, 2);
    assert.equal(third.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name = 'ships_not_for_chats'").get()!.n, 1);
    assert.equal(third.place("chats")?.id, "chats", "the old id keeps working");
    third.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
