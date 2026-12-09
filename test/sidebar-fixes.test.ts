// The sidebar review's fixes: the orchestrator never sees the hidden home of free chats, the chats folder is checked, no
// project can be the home or share its folder, a context report needs the task's own project, and a suggestion never
// answers an approval. Made-up projects only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-sidebar-fixes-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
before(() => undefined);

const yesNo = [
  { label: "Yes", text: "Do it." },
  { label: "No", text: "Don't." },
];
const spec = { objective: "Tidy the notes", acceptance: "The notes are tidy", owns: ["notes/"] };

test("the orchestrator cannot see or start work in the hidden home of free chats: every route on it is a 404 and nothing is made", async () => {
  const h = await startHub({ projectsDir: join(scratch, "orch-projects") });
  try {
    const made = await h.app("POST", "/v1/chats", { kind: "ask", title: "New chat" });
    const chatId = made.body.chat.chatId;
    await h.app("POST", `/v1/chats/${chatId}/messages`, { text: "my private first message" });
    const count = (table: string) => (h.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
    const before = [count("chats"), count("tasks")];

    const tries: [string, string, unknown?][] = [
      ["POST", "/v1/orchestrator/tasks", { projectId: "chats", ...spec }],
      ["GET", "/v1/orchestrator/projects/chats"],
      ["POST", "/v1/orchestrator/projects/chats/status", { status: "done", why: "x" }],
      ["POST", "/v1/orchestrator/projects/chats/messages", { text: "x" }],
      ["POST", "/v1/orchestrator/ask", { projectId: "chats", question: "Which?", options: yesNo, default: "Yes" }],
    ];
    for (const [method, path, body] of tries) {
      const r = await h.orch(method, path, body);
      assert.equal(r.status, 404, `${method} ${path}`);
      assert.doesNotMatch(JSON.stringify(r.body), /private first message/);
    }
    assert.deepEqual([count("chats"), count("tasks")], before, "nothing was made, no Main chat in the home");
    assert.throws(() => h.store.mainChat("chats"), /no such project/);
    assert.equal((await h.orch("GET", "/v1/orchestrator/board")).body.projects.some((p: any) => p.id === "chats"), false);
  } finally {
    await h.stop();
  }
});

test("the chats folder: a link or a plain file in its place is refused without a path in the message, and an existing one is made private", async () => {
  const projectsDir = join(scratch, "folder-projects");
  mkdirSync(projectsDir, { recursive: true });
  const elsewhere = join(scratch, "elsewhere");
  mkdirSync(elsewhere);
  const h = await startHub({ projectsDir });
  try {
    symlinkSync(elsewhere, join(projectsDir, ".chats"));
    const link = await h.app("POST", "/v1/chats", { kind: "ask", title: "x" });
    assert.equal(link.status, 409);
    assert.doesNotMatch(JSON.stringify(link.body), /\//);
    assert.equal(h.store.homeProject(), null, "nothing was made");
    assert.deepEqual(readdirSync(elsewhere), [], "nothing went through the link");
    unlinkSync(join(projectsDir, ".chats"));

    writeFileSync(join(projectsDir, ".chats"), "a file");
    const file = await h.app("POST", "/v1/chats", { kind: "ask", title: "x" });
    assert.equal(file.status, 409);
    assert.doesNotMatch(JSON.stringify(file.body), /\//);
    unlinkSync(join(projectsDir, ".chats"));

    mkdirSync(join(projectsDir, ".chats"));
    chmodSync(join(projectsDir, ".chats"), 0o755);
    assert.equal((await h.app("POST", "/v1/chats", { kind: "ask", title: "x" })).status, 200);
    assert.equal(statSync(join(projectsDir, ".chats")).mode & 0o777, 0o700);
  } finally {
    await h.stop();
  }
});

test("no project can be the home or share its folder", async () => {
  const projectsDir = join(scratch, "put-projects");
  const h = await startHub({ projectsDir });
  try {
    // Before the home exists, its folder is still not for a project.
    assert.equal((await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: join(projectsDir, ".chats") })).status, 409);
    await h.app("POST", "/v1/chats", { kind: "ask", title: "New chat" });
    const path = h.store.homeProject()!.path;
    assert.equal((await h.app("PUT", "/v1/projects/chats", { name: "Mine", path: join(scratch, "else") })).status, 404, "the home's id is not a project's");
    assert.equal(h.store.homeProject()!.path, path, "the home's path is not rewritten");
    assert.equal((await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path })).status, 409);
    assert.equal(h.store.project("orchard"), null);
    assert.equal((await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: join(scratch, "orchard") })).status, 200);
  } finally {
    await h.stop();
  }
});

test("a context report is stored only when the task belongs to the project it names", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: join(scratch, "kiln4") });
    await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: join(scratch, "orchard4") });
    const task = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "Make a mug" })).body;
    const chat = () => h.store.chat(h.store.task(task.id)!.chatId!)!;
    await h.runner("POST", "/v1/costs", { projectId: "orchard", taskId: task.id, sessionId: null, role: "worker", usd: 0, contextTokens: 5_000, contextWindow: 200_000 });
    assert.equal(chat().context, null, "another project's report does not write Kiln's chat");
    await h.runner("POST", "/v1/costs", { projectId: "kiln", taskId: task.id, sessionId: null, role: "worker", usd: 0, contextTokens: 5_000, contextWindow: 200_000 });
    assert.equal(chat().context?.usedTokens, 5_000);
  } finally {
    await h.stop();
  }
});

test("a suggestion answers only a question: an approval asked for its default is refused and stays open", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: join(scratch, "kiln5") });
    const approval = h.store.addInbox({ projectId: "kiln", kind: "approval", title: "Run it", command: "npm run migrate", options: [{ label: "Deny", text: "No." }, { label: "Allow", text: "Yes." }], defaultLabel: "Deny" });
    const r = await h.app("POST", `/v1/inbox/${approval.id}/answer`, { useDefault: true });
    assert.equal(r.status, 409);
    assert.equal(h.store.item(approval.id)?.status, "open");
    const q = h.store.addInbox({ projectId: "kiln", kind: "question", title: "Which?", options: yesNo, defaultLabel: "Yes" });
    assert.equal((await h.app("POST", `/v1/inbox/${q.id}/answer`, { useDefault: true })).status, 200);
    assert.equal((await h.app("POST", `/v1/inbox/${approval.id}/answer`, { answer: "Deny" })).status, 200);
  } finally {
    await h.stop();
  }
});

test("nothing ships from the hidden home of free chats: no recipe, no ship of a turn, and a ship row already there is never claimed", async () => {
  const h = await startHub({ projectsDir: join(scratch, "ship-projects") });
  try {
    const made = await h.app("POST", "/v1/chats", { kind: "ask", title: "New chat" });
    const chatId = made.body.chat.chatId;
    assert.equal((await h.app("PUT", "/v1/projects/chats/ship", { steps: ["echo hi"] })).status, 404);
    assert.equal((await h.app("GET", "/v1/projects/chats/ship")).status, 404);
    const task = h.store.addTask({ projectId: "chats", brief: "A turn", chatId });
    const r = await h.app("POST", `/v1/tasks/${task.id}/ship`, {});
    assert.ok(r.status >= 400, `refused, got ${r.status}`);
    const count = () => (h.store.db.prepare("SELECT COUNT(*) AS n FROM ships").get() as any).n;
    assert.equal(count(), 0);
    // The table refuses the row itself; a row that is already there (older data, from before the trigger) is refused when the runner asks, never handed out.
    assert.throws(() => h.store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, plan) VALUES ('new', ?, 'chats', 'button', '[\"echo hi\"]')").run(task.id), /nothing to ship/);
    h.store.db.exec("DROP TRIGGER ships_not_for_chats; DROP TRIGGER ships_not_moved_to_chats");
    h.store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, plan) VALUES ('old', ?, 'chats', 'button', '[\"echo hi\"]')").run(task.id);
    const claim = await h.runner("POST", "/v1/ships/claim");
    assert.equal(claim.body.ship, null);
    assert.equal((h.store.db.prepare("SELECT state FROM ships WHERE id = 'old'").get() as any).state, "refused");
  } finally {
    await h.stop();
  }
});

test("a project that already sits in the chats folder (old data) is never made to share it with the home", async () => {
  const projectsDir = join(scratch, "share-projects");
  const h = await startHub({ projectsDir });
  try {
    mkdirSync(projectsDir, { recursive: true });
    h.store.upsertProject({ id: "orchard", name: "Orchard", path: join(projectsDir, ".chats") });
    const r = await h.app("POST", "/v1/chats", { kind: "ask", title: "x" });
    assert.equal(r.status, 409);
    assert.equal(h.store.homeProject(), null, "no home was made on top of it");
    assert.equal(h.store.project("orchard")?.path, join(projectsDir, ".chats"));
  } finally {
    await h.stop();
  }
});
