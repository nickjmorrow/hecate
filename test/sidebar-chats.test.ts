// What the sidebar reads from the board (each project's other chats as agents, its Main's context, the free chats) and
// from one chat (its own events and messages). Made-up projects only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/hub/db.ts";
import { board } from "../src/hub/board.ts";
import { DEFAULTS, type Config, type Role } from "../src/hub/config.ts";
import { sidebarRoutes } from "../src/hub/sidebar.ts";

function mount(store: Store, config: Partial<Config> = {}) {
  const table = new Map<string, { roles: Role[]; handler: (...a: any[]) => any }>();
  sidebarRoutes((method, path, roles, handler) => table.set(`${method} ${path}`, { roles, handler }), store, { ...DEFAULTS, ...config });
  const call = (key: string, params: Record<string, string> = {}, body: unknown = {}, url = "http://hub/") => table.get(key)!.handler(null, body, params, new URL(url));
  return { table, call };
}

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "hecate-sidebar-"));
  const store = new Store(join(dir, "hub.sqlite"));
  return { dir, store, done: () => (store.close(), rmSync(dir, { recursive: true, force: true })) };
}

test("the board carries each project's other chats as agents, its Main's context, and the free chats", () => {
  const projectsDir = mkdtempSync(join(tmpdir(), "hecate-projects-"));
  const s = scratch();
  try {
    s.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    s.store.upsertProject({ id: "atlas", name: "Atlas", path: "/Users/me/Projects/Atlas" });
    const main = s.store.mainChat("kiln");
    const mainTask = s.store.addTask({ projectId: "kiln", brief: "Main work", chatId: main.id });
    s.store.addCost({ projectId: "kiln", taskId: mainTask.id, role: "worker", usd: 0, contextTokens: 124_000, contextWindow: 200_000 });
    const second = s.store.addChat({ projectId: "kiln", kind: "build", title: "Fix the glaze", inPlace: false });
    const gone = s.store.addChat({ projectId: "kiln", kind: "build", title: "Landed work", inPlace: false });
    s.store.closeChat(gone.id);
    mount(s.store, { projectsDir }).call("POST /v1/chats", {}, { kind: "ask", title: "Research" });

    const b = board(s.store, 25);
    const kiln = b.projects.find((p) => p.id === "kiln")!;
    assert.deepEqual(kiln.context && [kiln.context.usedTokens, kiln.context.windowTokens], [124_000, 200_000]);
    assert.deepEqual(kiln.agents.map((a) => a.chatId), [second.id], "Main is the row itself; an ended chat is not listed");
    assert.equal(b.projects.find((p) => p.id === "atlas")!.context, null);
    assert.deepEqual(b.projects.find((p) => p.id === "atlas")!.agents, []);
    assert.deepEqual(b.chats.map((c) => c.title), ["Research"]);
  } finally {
    s.done();
    rmSync(projectsDir, { recursive: true, force: true });
  }
});

test("one chat has its own events and messages: a message joins its open turn, else starts a new turn of that chat", () => {
  const s = scratch();
  try {
    s.store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    const api = mount(s.store);
    assert.deepEqual(api.table.get("POST /v1/chats/:id/messages")?.roles, ["app"]);
    assert.deepEqual(api.table.get("GET /v1/chats/:id/events")?.roles, ["app"]);
    const one = s.store.addChat({ projectId: "kiln", kind: "ask", title: "One", inPlace: false });
    const two = s.store.addChat({ projectId: "kiln", kind: "ask", title: "Two", inPlace: false });
    const sent = api.call("POST /v1/chats/:id/messages", { id: one.id }, { text: "  First question  " });
    assert.equal(sent.started, true);
    assert.equal(s.store.task(sent.taskId)?.chatId, one.id);
    assert.equal(s.store.task(sent.taskId)?.brief, "First question");
    const more = api.call("POST /v1/chats/:id/messages", { id: one.id }, { text: "And another" });
    assert.deepEqual([more.started, more.taskId], [false, sent.taskId]);
    api.call("POST /v1/chats/:id/messages", { id: two.id }, { text: "Other chat" });
    assert.deepEqual(api.call("GET /v1/chats/:id/events", { id: one.id }).map((e: any) => e.kind), ["task_queued", "user_message"]);
    assert.equal(api.call("GET /v1/chats/:id/events", { id: two.id }).length, 1, "the other chat's events stay its own");
    assert.equal(api.call("GET /v1/chats/:id/events", { id: one.id }, {}, "http://hub/?latest=1").length, 1);
    assert.throws(() => api.call("GET /v1/chats/:id/events", { id: one.id }, {}, "http://hub/?latest=0"), /latest/);
    assert.throws(() => api.call("POST /v1/chats/:id/messages", { id: one.id }, { text: " " }), /text is required/);
    assert.throws(() => api.call("POST /v1/chats/:id/messages", { id: "nope" }, { text: "x" }), /no such chat/);
    // A chat made as "New chat" takes its name from its first message, once.
    const fresh = s.store.addChat({ projectId: "kiln", kind: "ask", title: "New chat", inPlace: false });
    api.call("POST /v1/chats/:id/messages", { id: fresh.id }, { text: "Compare home batteries\nplease" });
    assert.equal(s.store.chat(fresh.id)?.title, "Compare home batteries");
    const three = s.store.addChat({ projectId: "kiln", kind: "ask", title: "Three", inPlace: false });
    s.store.closeChat(three.id);
    assert.throws(() => api.call("POST /v1/chats/:id/messages", { id: three.id }, { text: "x" }), /the chat is/);
  } finally {
    s.done();
  }
});
