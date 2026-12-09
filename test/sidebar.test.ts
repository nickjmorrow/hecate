// What the sidebar reads: open questions on the board, free-standing chats, a project's icon, a project's chats as
// agents, and how much context a chat has used. Made-up projects only, in stand-in folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/hub/db.ts";
import { board } from "../src/hub/board.ts";
import { DEFAULTS, type Config, type Role } from "../src/hub/config.ts";
import { agentState, checkIcon, sidebarRoutes } from "../src/hub/sidebar.ts";
import { startHub } from "./helpers.ts";

const yesNo = [{ label: "Yes", text: "" }, { label: "No", text: "" }];
const SCHEMA_AT_MAIN = readFileSync(new URL("./fixtures/hub-schema-a3c763e.sql", import.meta.url), "utf8");

/** The sidebar's routes on a table of their own (the hub mounts them with one line in server.ts). */
function mount(store: Store, config: Partial<Config> = {}) {
  const table = new Map<string, { roles: Role[]; handler: (...a: any[]) => any }>();
  sidebarRoutes((method, path, roles, handler) => table.set(`${method} ${path}`, { roles, handler }), store, { ...DEFAULTS, ...config });
  const call = (key: string, params: Record<string, string> = {}, body: unknown = {}) => table.get(key)!.handler(null, body, params, new URL("http://hub/"));
  return { table, call };
}

function scratch(): { dir: string; store: Store; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "hecate-sidebar-"));
  const store = new Store(join(dir, "hub.sqlite"));
  return { dir, store, done: () => (store.close(), rmSync(dir, { recursive: true, force: true })) };
}

// Open questions on the board

test("the board lists his open questions, with the project, the options and how old; not approvals, snoozed or answered ones", async () => {
  const h = await startHub();
  try {
    h.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    h.store.upsertProject({ id: "atlas", name: "Atlas", path: "/Users/me/Projects/Atlas" });
    const ask = (projectId: string, title: string) => h.runner("POST", "/v1/inbox", { projectId, kind: "question", title, options: yesNo, defaultLabel: "No" });
    const a = (await ask("kiln", "Glaze the mugs blue?")).body;
    const b = (await ask("atlas", "Label the rivers?")).body;
    const c = (await ask("kiln", "Fire at night?")).body;
    await h.runner("POST", "/v1/inbox", { projectId: "kiln", kind: "approval", title: "Run rm?", command: "rm -rf build", options: yesNo, defaultLabel: "No" });
    await h.app("POST", `/v1/inbox/${c.id}/snooze`, { minutes: 60 });
    await h.app("POST", `/v1/inbox/${b.id}/answer`, { answer: "Yes" });

    const shown = (await h.app("GET", "/v1/board")).body;
    assert.deepEqual(shown.questions.map((q: any) => q.id), [a.id], "only the open, unsnoozed question");
    assert.equal(shown.questions[0].title, "Glaze the mugs blue?");
    assert.equal(shown.questions[0].project, "Kiln");
    assert.equal(shown.questions[0].projectId, "kiln");
    assert.deepEqual(shown.questions[0].options, ["Yes", "No"]);
    assert.equal(shown.questions[0].defaultLabel, "No");
    assert.equal(shown.questions[0].stale, false);
    // The cards still count every item waiting, the approval too.
    assert.equal(shown.projects.find((p: any) => p.id === "kiln").openItems, 2);

    // Snooze ends: the question comes back.
    h.store.snooze(c.id, new Date(Date.now() - 1000).toISOString());
    assert.deepEqual((await h.app("GET", "/v1/board")).body.questions.map((q: any) => q.id), [a.id, c.id], "oldest first");
  } finally {
    await h.stop();
  }
});

test("a question open longer than staleAfterHours is marked stale on the board; the runner sees the same board", () => {
  const s = scratch();
  try {
    s.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    const item = s.store.addInbox({ projectId: "kiln", kind: "question", title: "Old one", options: yesNo, defaultLabel: "Yes" });
    const later = Date.now() + 100 * 3_600_000;
    assert.equal(board(s.store, 25, later, 72).questions[0].stale, true);
    assert.equal(board(s.store, 25, Date.now(), 72).questions[0].stale, false);
    assert.equal(board(s.store, 25).questions[0].id, item.id);
  } finally {
    s.done();
  }
});

test("a free-standing chat's question is on the board too, under the home's name", async () => {
  const h = await startHub();
  try {
    const home = h.store.ensureHomeProject(join(h.dir, "home"));
    const q = h.store.addInbox({ projectId: home.id, kind: "question", title: "Which kiln?", options: yesNo, defaultLabel: "Yes" });
    const shown = (await h.app("GET", "/v1/board")).body;
    assert.equal(shown.questions[0].id, q.id);
    assert.equal(shown.questions[0].project, "Chats");
    assert.equal(shown.projects.length, 0, "the home is not a project row");
  } finally {
    await h.stop();
  }
});

// The migration

test("an older database gets the new columns, keeps every row and its projects, and a second start changes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-sidebar-"));
  const file = join(dir, "hub.sqlite");
  try {
    const old = new DatabaseSync(file);
    old.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    old.exec(SCHEMA_AT_MAIN);
    old.exec(`INSERT INTO projects (id, name, path, check_command, sort, model) VALUES ('kiln', 'Kiln', '/Users/me/Projects/Kiln', 'npm test', 0, 'auto'), ('quiet', 'Quiet', '/Users/me/Projects/Quiet', NULL, 1, 'auto');
      INSERT INTO tasks (id, project_id, brief) VALUES ('k1', 'kiln', 'Glaze the mugs');
      INSERT INTO events (project_id, task_id, kind) VALUES ('kiln', 'k1', 'task_queued');`);
    old.close();

    const first = new Store(file);
    assert.deepEqual(first.projects().map((p) => [p.id, p.icon, p.kind, p.checkCommand]), [["kiln", null, "project", "npm test"], ["quiet", null, "project", null]]);
    const chat = first.projectChats("kiln")[0];
    assert.equal(chat.context, null);
    first.close();

    const before = rows(file);
    new Store(file).close();
    assert.deepEqual(rows(file), before, "a second start adds and changes nothing");
    assert.equal(before.tasks.length, 1);
    assert.equal(before.events.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a database from just before this change (no icon, kind or context columns) is brought up with its data, and keeps an icon set afterwards", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-sidebar-"));
  const file = join(dir, "hub.sqlite");
  try {
    const first = new Store(file);
    first.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln", checkCommand: "npm test" });
    const task = first.addTask({ projectId: "kiln", brief: "Glaze" });
    first.close();
    // Take the new columns off, as a database made by the version before looks.
    const db = new DatabaseSync(file);
    db.exec("DROP TRIGGER ships_not_for_chats; DROP TRIGGER ships_not_moved_to_chats; DROP INDEX projects_one_home; ALTER TABLE projects DROP COLUMN icon; ALTER TABLE projects DROP COLUMN kind; ALTER TABLE chats DROP COLUMN context_used; ALTER TABLE chats DROP COLUMN context_window; ALTER TABLE chats DROP COLUMN context_at;");
    assert.equal((db.prepare("PRAGMA table_info(projects)").all() as any[]).some((c) => c.name === "icon"), false);
    db.close();

    const again = new Store(file);
    const kiln = again.project("kiln")!;
    assert.equal(kiln.checkCommand, "npm test");
    assert.equal(kiln.icon, null);
    assert.equal(kiln.kind, "project");
    assert.equal(again.task(task.id)?.brief, "Glaze");
    assert.equal(again.setProjectIcon("kiln", "hammer.fill").icon, "hammer.fill");
    assert.equal(again.homeProject(), null);
    again.close();
    // The home needs the table to refuse a second one, and a restart doesn't make a Main for it.
    const third = new Store(file);
    const home = third.ensureHomeProject(join(dir, "home"));
    third.addChat({ projectId: home.id, kind: "ask", title: "Notes", inPlace: true });
    third.close();
    const fourth = new Store(file);
    assert.deepEqual(fourth.projectChats(home.id).map((c) => c.title), ["Notes"], "no Main appears in the home");
    assert.equal(fourth.project("kiln")?.icon, "hammer.fill", "the icon survives restarts");
    fourth.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function rows(file: string): Record<string, unknown[]> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map((r) => String(r.name));
    return Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all() as any[]).map((r) => ({ ...r }))]));
  } finally {
    db.close();
  }
}

// Icons

test("an icon is an SF Symbol name: lower-case words and digits joined by dots", () => {
  for (const ok of ["folder", "folder.fill", "3.square", "rectangle.stack.badge.plus", "arrow.triangle.2.circlepath"]) assert.equal(checkIcon(ok), ok);
  assert.equal(checkIcon(null), null);
  for (const bad of ["", "Folder", "folder fill", "folder..fill", ".folder", "folder.", "folder/fill", "folder_fill", "../x", "📁", 5, undefined, {}, "a".repeat(65)]) {
    assert.throws(() => checkIcon(bad), /SF Symbol name/, JSON.stringify(bad));
  }
  assert.equal(checkIcon("a".repeat(64)), "a".repeat(64));
});

test("the icon route is for his devices only, defaults to none, and shows in the project, the board and the cards", async () => {
  const s = scratch();
  try {
    const api = mount(s.store);
    assert.deepEqual(api.table.get("PUT /v1/projects/:id/icon")?.roles, ["app"], "not the runner, not the orchestrator");
    s.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    assert.equal(s.store.project("kiln")?.icon, null);
    assert.equal(board(s.store, 25).projects[0].icon, null);
    assert.equal(api.call("PUT /v1/projects/:id/icon", { id: "kiln" }, { icon: "flame.fill" }).icon, "flame.fill");
    assert.equal(board(s.store, 25).projects[0].icon, "flame.fill");
    assert.throws(() => api.call("PUT /v1/projects/:id/icon", { id: "kiln" }, { icon: "Flame!" }), /SF Symbol/);
    assert.throws(() => api.call("PUT /v1/projects/:id/icon", { id: "kiln" }, {}), /icon is required/);
    assert.throws(() => api.call("PUT /v1/projects/:id/icon", { id: "nope" }, { icon: "flame" }), /no such project/);
    assert.equal(s.store.project("kiln")?.icon, "flame.fill", "a refused change leaves it");
    // The table refuses a bad name even if code didn't.
    assert.throws(() => s.store.db.prepare("UPDATE projects SET icon = 'Not A Symbol' WHERE id = 'kiln'").run());
    // Saving the project again (the general update) does not clear it.
    s.store.upsertProject({ id: "kiln", name: "Kiln 2", path: "/Users/me/Projects/Kiln" });
    assert.equal(s.store.project("kiln")?.icon, "flame.fill");
    assert.equal(api.call("PUT /v1/projects/:id/icon", { id: "kiln" }, { icon: null }).icon, null);
  } finally {
    s.done();
  }
});

test("the hub's own project routes show the icon, and the general update neither sets nor clears it", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: "/Users/me/Projects/Kiln", icon: "hammer" });
    assert.equal((await h.app("GET", "/v1/projects/kiln")).body.icon, null, "an icon in the general update is ignored");
    h.store.setProjectIcon("kiln", "hammer");
    assert.equal((await h.app("GET", "/v1/projects/kiln")).body.icon, "hammer");
    assert.equal((await h.runner("GET", "/v1/board")).body.projects[0].icon, "hammer");
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: "/Users/me/Projects/Kiln" });
    assert.equal((await h.app("GET", "/v1/projects/kiln")).body.icon, "hammer");
  } finally {
    await h.stop();
  }
});

// Free-standing chats

test("free chats live in a home project that is hidden from the project lists, made with the first chat", async () => {
  const projectsDir = mkdtempSync(join(tmpdir(), "hecate-projects-"));
  const s = scratch();
  try {
    const api = mount(s.store, { projectsDir });
    assert.deepEqual(api.table.get("POST /v1/chats")?.roles, ["app"]);
    assert.deepEqual(api.call("GET /v1/chats"), { chats: [], counts: { working: 0, waiting: 0, done: 0 } });
    assert.equal(existsSync(join(projectsDir, ".chats")), false, "nothing is made before the first chat");

    assert.throws(() => api.call("POST /v1/chats", {}, { kind: "build", title: "x" }), /kind must be/);
    assert.throws(() => api.call("POST /v1/chats", {}, { kind: "ask", title: "  " }), /title is required/);
    assert.throws(() => api.call("POST /v1/chats", {}, { kind: "ask", title: "x", model: "no such model!" }), /model/);
    assert.equal(s.store.homeProject(), null, "a refused request makes nothing");

    const made = api.call("POST /v1/chats", {}, { kind: "artifact", title: "Research doc on kilns" });
    assert.equal(made.chat.title, "Research doc on kilns");
    assert.equal(made.chat.kind, "artifact");
    assert.equal(made.chat.state, "done");
    assert.equal("projectId" in made.chat || "projectId" in made, false, "a one-off chat names no project");
    const home = s.store.homeProject()!;
    assert.equal(statSync(join(projectsDir, ".chats")).isDirectory(), true);
    assert.equal(s.store.place(home.id)?.path, join(projectsDir, ".chats"));
    assert.equal(s.store.place(home.id)?.kind, "home");
    assert.equal(s.store.project(home.id), null, "and project() does not find the row it is stored in");
    assert.deepEqual(s.store.projects(), [], "not among his projects");
    assert.deepEqual(board(s.store, 25).projects, []);

    api.call("POST /v1/chats", {}, { kind: "ask", title: "Second" });
    const list = api.call("GET /v1/chats");
    assert.deepEqual(list.chats.map((c: any) => c.title).sort(), ["Research doc on kilns", "Second"]);
    assert.equal("projectId" in list, false);
    assert.equal(s.store.db.prepare("SELECT COUNT(*) AS n FROM projects WHERE kind = 'home'").get()!.n, 1);
    assert.throws(() => s.store.db.prepare("INSERT INTO projects (id, name, path, kind) VALUES ('chats-9', 'Chats', '/x', 'home')").run(), "a second home is refused by the table");
  } finally {
    s.done();
    rmSync(projectsDir, { recursive: true, force: true });
  }
});

test("a project of his already called chats keeps its id; the home takes the next free one", () => {
  const projectsDir = mkdtempSync(join(tmpdir(), "hecate-projects-"));
  const s = scratch();
  try {
    s.store.upsertProject({ id: "chats", name: "Chats of mine", path: "/Users/me/Projects/chats" });
    s.store.upsertProject({ id: "chats-2", name: "More", path: "/Users/me/Projects/more" });
    const api = mount(s.store, { projectsDir });
    const made = api.call("POST /v1/chats", {}, { kind: "ask", title: "x" });
    assert.equal("projectId" in made, false);
    assert.equal(s.store.homeProject()!.id, "chats-3");
    assert.deepEqual(s.store.projects().map((p) => p.id), ["chats", "chats-2"]);
  } finally {
    s.done();
    rmSync(projectsDir, { recursive: true, force: true });
  }
});

test("work goes on in a free chat through the ordinary task route, and shows as working, waiting, done", async () => {
  const projectsDir = mkdtempSync(join(tmpdir(), "hecate-projects-"));
  const h = await startHub({ projectsDir });
  try {
    const api = mount(h.store, { projectsDir });
    const { chat } = api.call("POST /v1/chats", {}, { kind: "artifact", title: "Research doc" });
    const projectId = h.store.homeProject()!.id;
    // The turn goes through the chat's own route; the project's task route does not find the home.
    assert.equal((await h.app("POST", `/v1/projects/${projectId}/tasks`, { brief: "x", chatId: chat.chatId })).status, 404);
    const sent = (await h.app("POST", `/v1/chats/${chat.chatId}/messages`, { text: "Write the doc on glazes" })).body;
    const task = h.store.task(sent.taskId)!;
    assert.equal(task.chatId, chat.chatId);
    let mine = api.call("GET /v1/chats").chats[0];
    assert.deepEqual([mine.state, mine.queued, mine.task?.id], ["working", true, task.id], "queued, not picked up yet");
    assert.equal(h.store.claimTask(h.config)?.id, task.id);
    mine = api.call("GET /v1/chats").chats[0];
    assert.deepEqual([mine.state, mine.queued], ["working", false]);
    const q = h.store.addInbox({ projectId, taskId: task.id, kind: "question", title: "Which glaze?", options: yesNo, defaultLabel: "Yes" });
    assert.equal(api.call("GET /v1/chats").chats[0].state, "waiting");
    assert.equal(api.call("GET /v1/chats").counts.waiting, 1);
    h.store.answer(q.id, "Yes", false);
    h.store.addEvent({ projectId, taskId: task.id, kind: "task_done", data: { summary: "Done" } });
    assert.equal(api.call("GET /v1/chats").chats[0].state, "done");
    // The question was on the board while open, under the home's name (checked above); the board's project list never has the home.
    assert.deepEqual((await h.app("GET", "/v1/board")).body.projects, []);
  } finally {
    await h.stop();
    rmSync(projectsDir, { recursive: true, force: true });
  }
});

// A project's chats as agents

test("a project's chats are listed as agents with working, waiting or done", () => {
  const s = scratch();
  try {
    s.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    const api = mount(s.store);
    assert.deepEqual(api.table.get("GET /v1/projects/:id/agents")?.roles, ["app"]);
    assert.throws(() => api.call("GET /v1/projects/:id/agents", { id: "nope" }), /no such project/);
    // Nothing yet: no chats.
    assert.deepEqual(api.call("GET /v1/projects/:id/agents", { id: "kiln" }), { projectId: "kiln", agents: [], counts: { working: 0, waiting: 0, done: 0 } });

    const main = s.store.mainChat("kiln");
    const second = s.store.addChat({ projectId: "kiln", kind: "build", title: "Fix the glaze", inPlace: false });
    const third = s.store.addChat({ projectId: "kiln", kind: "ask", title: "Why is it cracking?", inPlace: false });
    const fourth = s.store.addChat({ projectId: "kiln", kind: "build", title: "Old work", inPlace: false });

    const t1 = s.store.addTask({ projectId: "kiln", brief: "Fix the glaze\nmore", chatId: second.id });
    const t2 = s.store.addTask({ projectId: "kiln", brief: "Why?", chatId: third.id });
    const t3 = s.store.addTask({ projectId: "kiln", brief: "Old", chatId: fourth.id });
    s.store.addEvent({ projectId: "kiln", taskId: t3.id, kind: "task_done", data: {} });
    s.store.closeChat(fourth.id);
    s.store.addInbox({ projectId: "kiln", taskId: t2.id, kind: "question", title: "Which firing?", options: yesNo, defaultLabel: "Yes" });

    const state = (id: string) => {
      const a = api.call("GET /v1/projects/:id/agents", { id: "kiln" }).agents.find((x: any) => x.chatId === id);
      return [a.state, a.queued];
    };
    assert.deepEqual(state(main.id), ["done", false], "Main has no open turn");
    assert.deepEqual(state(second.id), ["working", true], "queued");
    assert.deepEqual(state(third.id), ["waiting", false], "a question of its turn is open");
    assert.deepEqual(state(fourth.id), ["done", false], "closed");

    s.store.claimTask(DEFAULTS); // the oldest queued turn starts running
    assert.deepEqual(state(second.id), ["working", false]);
    const listing = api.call("GET /v1/projects/:id/agents", { id: "kiln" });
    assert.deepEqual(listing.counts, { working: 1, waiting: 1, done: 2 });
    const one = listing.agents.find((a: any) => a.chatId === second.id);
    assert.equal(one.title, "Fix the glaze");
    assert.equal(one.task.id, t1.id);
    assert.equal(one.task.brief, "Fix the glaze", "the first line");
    assert.equal(one.kind, "build");
    assert.equal(one.inPlace, false);
    assert.equal(one.context, null);
  } finally {
    s.done();
  }
});

test("a turn parked for his answer counts as waiting even before its item is read", () => {
  assert.deepEqual(agentState({ running: true, waitingForOwner: true, hasOpenItem: false }), { state: "waiting", queued: false });
  assert.deepEqual(agentState({ running: false, waitingForOwner: false, hasOpenItem: false }), { state: "working", queued: true });
  assert.deepEqual(agentState(null), { state: "done", queued: false });
});

// Context used

test("the runner's context figures for a worker turn are kept per chat, and show with the chat and its agent", async () => {
  const h = await startHub();
  try {
    h.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    const chat = h.store.addChat({ projectId: "kiln", kind: "ask", title: "Questions", inPlace: false });
    const task = h.store.addTask({ projectId: "kiln", brief: "Ask", chatId: chat.id });
    const cost = (extra: Record<string, unknown>) =>
      h.runner("POST", "/v1/costs", { projectId: "kiln", taskId: task.id, role: "worker", usd: 0.01, inputTokens: 5, outputTokens: 7, final: false, ...extra });

    assert.equal((await h.app("GET", `/v1/chats/${chat.id}`)).body.context, null, "none before a report");
    assert.equal((await cost({})).status, 200);
    assert.equal(h.store.chat(chat.id)?.context, null, "a cost without figures leaves it empty");

    await cost({ contextTokens: 41_000, contextWindow: 200_000 });
    const first = h.store.chat(chat.id)!.context!;
    assert.deepEqual([first.usedTokens, first.windowTokens], [41_000, 200_000]);
    assert.match(first.at, /^\d{4}-\d\d-\d\dT/);

    // The newest turn replaces it; one that leaves out the window keeps the one before.
    await cost({ contextTokens: 63_500 });
    assert.deepEqual([h.store.chat(chat.id)!.context!.usedTokens, h.store.chat(chat.id)!.context!.windowTokens], [63_500, 200_000]);

    // Not a worker's turn, or not whole numbers: ignored.
    await h.runner("POST", "/v1/costs", { projectId: "kiln", taskId: task.id, role: "verifier", usd: 0, contextTokens: 999 });
    await cost({ contextTokens: -5 });
    await cost({ contextTokens: "12" });
    await cost({ contextTokens: 1.5 });
    await cost({ contextTokens: 70_000, contextWindow: "big" });
    const now = h.store.chat(chat.id)!.context!;
    assert.deepEqual([now.usedTokens, now.windowTokens], [70_000, 200_000]);

    const seen = (await h.app("GET", `/v1/chats/${chat.id}`)).body;
    assert.equal(seen.context.usedTokens, 70_000);
    assert.equal(seen.context.windowTokens, 200_000);
    const agent = mount(h.store).call("GET /v1/projects/:id/agents", { id: "kiln" }).agents[0];
    assert.equal(agent.context.usedTokens, 70_000);
    // Tokens the existing way are untouched.
    assert.equal(h.store.usageByModel("1970-01-01T00:00:00Z").reduce((a, u) => a + u.inputTokens, 0) > 0, true);
  } finally {
    await h.stop();
  }
});
