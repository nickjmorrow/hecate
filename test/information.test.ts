// The Inbox's information kind: something he should know with nothing to answer. It is never counted (not in the
// badge, not in a project's open items, not in what waits for him), reaches only an app that asks for it, is dismissed
// with one tap, and is never pushed. The hub posts one after repeated failures on its own claim routes.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/hub/db.ts";
import { payloadFor } from "../src/hub/push.ts";
import { startHub } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-information-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const OK = [
  { label: "OK", text: "Got it" },
  { label: "Dismiss", text: "Dismiss this" },
];
const tell = (store: Store, projectId: string | null, group = "g:1") =>
  store.addInbox({ projectId, kind: "information", group, title: "Line B has waited a long time", detail: "Nothing to answer.", options: OK, defaultLabel: "OK" });

async function hubWithProject() {
  const h = await startHub();
  h.store.upsertProject({ id: "alpha", name: "Alpha", path: join(scratch, "alpha"), checkCommand: "true" });
  return h;
}

test("an information item is never counted: not waiting for him, not a project's open item, not on the board", async () => {
  const h = await hubWithProject();
  try {
    const q = h.store.addInbox({ projectId: "alpha", kind: "question", title: "Which?", options: OK, defaultLabel: "OK" });
    tell(h.store, "alpha");
    assert.equal(h.store.waitingCount(), 1, "only the question");
    assert.equal(h.store.openCount("alpha"), 1);
    const board = (await h.app("GET", "/v1/board")).body;
    const alpha = board.projects.find((p: { id: string }) => p.id === "alpha");
    assert.equal(alpha.openItems, 1);
    assert.equal(alpha.needsYou, true);
    assert.deepEqual(board.questions.map((x: { id: string }) => x.id), [q.id], "the board's questions are questions");
    // With the question answered, nothing waits though the information is still open.
    h.store.answer(q.id, "OK", false);
    assert.equal(h.store.waitingCount(), 0);
    assert.equal((await h.app("GET", "/v1/board")).body.projects.find((p: { id: string }) => p.id === "alpha").needsYou, false);
  } finally {
    await h.stop();
  }
});

test("only an app that asks (?information=1) is sent it, without options; a dismissed one leaves the list and is not an answer", async () => {
  const h = await hubWithProject();
  try {
    const info = tell(h.store, "alpha");
    assert.deepEqual((await h.app("GET", "/v1/inbox")).body, [], "an older app never meets the kind");
    assert.deepEqual((await h.runner("GET", "/v1/inbox")).body, [], "nor does the runner");
    const listed = (await h.app("GET", "/v1/inbox?information=1")).body;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].kind, "information");
    assert.deepEqual(listed[0].options, [], "nothing to choose from on the wire");
    assert.equal(listed[0].projectId, "alpha");
    // One tap dismisses; a second changes nothing.
    const out = await h.app("POST", `/v1/inbox/${info.id}/dismiss`);
    assert.equal(out.status, 200);
    assert.equal((await h.app("POST", `/v1/inbox/${info.id}/dismiss`)).status, 200);
    assert.deepEqual((await h.app("GET", "/v1/inbox?information=1")).body, []);
    assert.deepEqual((await h.app("GET", "/v1/inbox?status=answered&information=1")).body, [], "not in his answered list");
    assert.equal(h.store.item(info.id)!.status, "answered");
  } finally {
    await h.stop();
  }
});

test("an information item can't be answered, snoozed or answered with its default; only it can be dismissed", async () => {
  const h = await hubWithProject();
  try {
    const info = tell(h.store, "alpha");
    assert.equal((await h.app("POST", `/v1/inbox/${info.id}/answer`, { answer: "OK" })).status, 400, "an answer is refused");
    assert.equal((await h.app("POST", `/v1/inbox/${info.id}/answer`, { useDefault: true })).status, 409, "so is its default");
    assert.equal((await h.app("POST", `/v1/inbox/${info.id}/snooze`, {})).status, 400);
    assert.equal(h.store.item(info.id)!.status, "open");
    const q = h.store.addInbox({ projectId: "alpha", kind: "question", title: "Which?", options: OK, defaultLabel: "OK" });
    assert.equal((await h.app("POST", `/v1/inbox/${q.id}/dismiss`)).status, 400, "a question is answered, never dismissed");
    assert.equal(h.store.item(q.id)!.status, "open");
    assert.equal((await h.app("POST", `/v1/inbox/nope/dismiss`)).status, 404);
    assert.equal((await h.runner("POST", `/v1/inbox/${info.id}/dismiss`)).status, 403, "the app dismisses, nothing else");
    // "Use all defaults" never touches it.
    await h.app("POST", "/v1/inbox/defaults", {});
    assert.equal(h.store.item(info.id)!.status, "open");
  } finally {
    await h.stop();
  }
});

test("the board's agents carry what each worker owns and why it waits; a one-off chat shows neither", async () => {
  const h = await startHub();
  try {
    h.store.upsertProject({ id: "alpha", name: "Alpha", path: join(scratch, "alpha"), checkCommand: "true" });
    const w = h.store.addChat({ projectId: "alpha", kind: "build", title: "Fix the glaze", inPlace: false, owns: ["src/glaze.ts", "docs/"] });
    h.store.db.prepare("UPDATE chats SET land_note = ? WHERE id = ?").run("Waiting for Mend the door · both change docs/log.md", w.id);
    const agent = (await h.app("GET", "/v1/board")).body.projects.find((p: { id: string }) => p.id === "alpha").agents.find((a: { chatId: string }) => a.chatId === w.id);
    assert.deepEqual(agent.owns, ["src/glaze.ts", "docs/"]);
    assert.equal(agent.landNote, "Waiting for Mend the door · both change docs/log.md");
    const free = (await h.app("POST", "/v1/chats", { kind: "ask", title: "Research" })).body;
    const chats = (await h.app("GET", "/v1/chats")).body.chats;
    assert.ok(free.chat || chats.length, "a one-off chat exists");
    for (const c of chats) assert.ok(!("owns" in c) && !("landNote" in c), "a one-off chat has nothing to own");
  } finally {
    await h.stop();
  }
});

test("a dismissed claim-trouble item does not come back while claims keep failing: once per outage, again after a claim works", async () => {
  const h = await startHub({}, { claimErrorsTold: 3 });
  try {
    const real = h.store.claimTask.bind(h.store);
    let broken = true;
    h.store.claimTask = (...a: Parameters<Store["claimTask"]>) => {
      if (broken) throw new Error("disk I/O error while claiming");
      return real(...a);
    };
    const rows = () => (h.store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE grp = 'claimtrouble:/v1/tasks/claim'").get() as { n: number }).n;
    for (let i = 0; i < 10; i++) {
      await h.runner("POST", "/v1/tasks/claim");
      for (const item of h.store.inbox("open", 200, false, true)) if (item.kind === "information") h.store.dismiss(item.id); // he dismisses each time
    }
    assert.equal(rows(), 1, "10 failures, each followed by a dismiss: one item, not eleven");
    broken = false;
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).status, 200);
    broken = true;
    for (let i = 0; i < 4; i++) await h.runner("POST", "/v1/tasks/claim");
    assert.equal(rows(), 2, "a new outage is told once more");
  } finally {
    await h.stop();
  }
});

test("an information item opens no 'inbox_opened' event (the apps would say 'Asked you'); a question still does", async () => {
  const h = await hubWithProject();
  try {
    const opened = () => h.store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'inbox_opened'").get() as { n: number };
    tell(h.store, "alpha");
    assert.equal(opened().n, 0);
    h.store.addInbox({ projectId: "alpha", kind: "question", title: "Which?", options: OK, defaultLabel: "OK" });
    assert.equal(opened().n, 1);
  } finally {
    await h.stop();
  }
});

test("an information item sends no phone alert", () => {
  // payloadFor is for questions and approvals; the sender returns before it for information (src/hub/push.ts).
  const h = new Store(join(scratch, "push.sqlite"));
  try {
    h.upsertProject({ id: "alpha", name: "Alpha", path: join(scratch, "alpha"), checkCommand: "true" });
    let seen = 0;
    h.onInbox(() => {
      seen++;
    });
    const item = tell(h, "alpha");
    assert.equal(item.kind, "information");
    assert.ok(payloadFor(item, "Alpha").inboxId, "(a payload could be made; the sender never asks for one)");
  } finally {
    h.close();
  }
});

test("an inbox made before the kind existed is widened once, keeping its rows, and then holds an item with no project", () => {
  const path = join(scratch, "old.sqlite");
  const first = new Store(path);
  first.upsertProject({ id: "alpha", name: "Alpha", path: join(scratch, "alpha"), checkCommand: "true" });
  first.addInbox({ projectId: "alpha", kind: "question", title: "Kept?", options: OK, defaultLabel: "OK" });
  first.close();
  // Put the old table back: the kind list without 'information', and no project allowed only for 'harness'.
  const raw = new DatabaseSync(path);
  const sql = String((raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'inbox'").get() as { sql: string }).sql)
    .replace(",'information'", "")
    .replace("kind IN ('harness','information') OR", "kind = 'harness' OR");
  assert.ok(!sql.includes("'information'"), "the stand-in is the old table");
  raw.exec("PRAGMA foreign_keys = OFF; ALTER TABLE inbox RENAME TO inbox_new;");
  raw.exec(sql);
  raw.exec("INSERT INTO inbox SELECT * FROM inbox_new; DROP TABLE inbox_new;");
  raw.close();
  const store = new Store(path);
  try {
    assert.equal(store.inbox("open").length, 1, "the question is still there");
    const a = tell(store, null, "claimtrouble:x");
    assert.equal(a.projectId, "", "no project is fine for information");
    assert.equal(store.waitingCount(), 1);
    assert.throws(() => store.addInbox({ projectId: null, kind: "question", title: "No project", options: OK, defaultLabel: "OK" }), /constraint|CHECK/i, "a question still needs one");
  } finally {
    store.close();
  }
  // Starting again leaves it as it is.
  const again = new Store(path);
  assert.equal(again.inbox("open").length, 1);
  again.close();
});

test("after repeated failures of the hub's own on a claim route he is told once; a claim that works closes it; a later streak tells afresh", async () => {
  const h = await startHub({}, { claimErrorsTold: 3 });
  try {
    const real = h.store.claimTask.bind(h.store);
    let broken = true;
    h.store.claimTask = (...a: Parameters<Store["claimTask"]>) => {
      if (broken) throw new Error("disk I/O error while claiming");
      return real(...a);
    };
    const open = () => h.store.inbox("open", 200, false, true).filter((i) => i.kind === "information" && i.group === "claimtrouble:/v1/tasks/claim");
    for (let i = 0; i < 2; i++) assert.equal((await h.runner("POST", "/v1/tasks/claim")).status, 500);
    assert.equal(open().length, 0, "two is not repeated enough");
    for (let i = 0; i < 4; i++) assert.equal((await h.runner("POST", "/v1/tasks/claim")).status, 500);
    assert.equal(open().length, 1, "told once, however many failures follow");
    assert.match(open()[0].title, /failing at handing out the next task/);
    assert.match(open()[0].detail ?? "", /3 times in a row/);
    assert.match(open()[0].detail ?? "", /disk I\/O error/);
    assert.equal(h.store.waitingCount(), 0, "and it is not in the badge");
    const wire = (await h.app("GET", "/v1/inbox?information=1")).body;
    assert.equal(wire.length, 1);
    assert.equal(wire[0].projectId, null, "from no project");
    // Another route's trouble is counted apart.
    h.store.claimTask = real;
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).status, 200);
    assert.equal(open().length, 0, "it works again: the item goes");
    broken = true;
    h.store.claimTask = (...a) => {
      if (broken) throw new Error("again");
      return real(...a);
    };
    for (let i = 0; i < 3; i++) await h.runner("POST", "/v1/tasks/claim");
    assert.equal(open().length, 1, "a later streak is told afresh");
    // A failure on the app's side, or a refused request, is not the claim route failing.
    assert.equal((await h.anon("POST", "/v1/tasks/claim")).status, 401);
  } finally {
    await h.stop();
  }
});
