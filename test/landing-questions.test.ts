// Several workers per project, the landing's half (Lane L): the catch-up cap and its plain question, a conflict named by
// whose landing brought the other side ("B and A both changed a.ts") and his three answers, the one item for a long
// wait, a landing held for files outside its owns, the landing lock, and the runner's hub-call back-off. Made-up
// projects in stand-in folders, the hub's store driven directly; nothing pushed anywhere.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/hub/db.ts";
import {
  CATCH_UP_MARK,
  LAND_MERGE_AGAIN,
  LAND_OK,
  LAND_RETRY,
  REDO_MARK,
  afterTaskEvent,
  catchupsTotal,
  claimLanding,
  conflictNote,
  landingAnswered,
  landingHeld,
  landingHeldSql,
  reportLanding,
  withinOwns,
} from "../src/hub/landing.ts";
import { conflictWith } from "../src/runner/landfolder.ts";
import { HUB_FAILURES_TOLD, HubBackoff } from "../src/runner/main.ts";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "hecate-landq-")));
after(() => rmSync(scratch, { recursive: true, force: true }));

let at = Date.parse("2026-01-01T00:00:00Z");
function hub(name: string) {
  const dir = mkdtempSync(join(scratch, `${name}-`));
  const folder = join(dir, "folder");
  mkdirSync(folder);
  const store = new Store(join(dir, "hub.sqlite"));
  store.upsertProject({ id: name, name: `Project ${name}`, path: folder });
  const ready = (title: string, x: { owns?: string[]; startedBy?: "owner" | "orchestrator"; commit?: string } = {}) => {
    const chat = store.addChat({ projectId: name, kind: "build", title, inPlace: false, owns: x.owns, startedBy: x.startedBy });
    const task = store.addTask({ projectId: name, brief: `Make ${title}`, chatId: chat.id });
    store.addEvent({ projectId: name, taskId: task.id, kind: "task_done", data: {} });
    store.db
      .prepare("UPDATE chats SET state = 'ready', ready_at = ?, ready_commit = ?, ready_task = ?, work_dir = ?, branch = ?, base_branch = 'main', base_commit = ? WHERE id = ?")
      .run(new Date((at += 1000)).toISOString(), x.commit ?? "c".repeat(40), task.id, join(dir, "clones", chat.id), `hecate/${chat.id}`, "a".repeat(40), chat.id);
    return { chat: store.chat(chat.id)!, task: task.id };
  };
  /** A chat that has landed (its record in `landings`), as the other side of a conflict. */
  const landed = (title: string, merge: string) => {
    const { chat, task } = ready(title);
    store.db.prepare("UPDATE chats SET state = 'landed' WHERE id = ?").run(chat.id);
    store.db
      .prepare("INSERT INTO landings (id, project_id, chat_id, task_id, title, merge_commit, before, chat_commit, branch) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'main')")
      .run(`L-${chat.id}`, name, chat.id, task, title, merge, "a".repeat(40), "c".repeat(40));
    return chat;
  };
  const row = (id: string) => store.db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as Record<string, any>;
  const claimNow = (id: string, claim: string) => store.db.prepare("UPDATE chats SET state = 'landing', land_claim = ? WHERE id = ?").run(claim, id);
  const asked = (id: string) => store.inbox("open").find((i) => i.group === `land:${id}`);
  const answer = (id: string, label: string) => landingAnswered(store, store.answer(id, label, false));
  const end = (taskId: string, kind: "task_done" | "task_failed", data: Record<string, unknown>) => afterTaskEvent(store, store.addEvent({ projectId: name, taskId, kind, data }));
  const briefOf = (taskId: string) => store.task(taskId)!.brief;
  return { store, folder, ready, landed, row, claimNow, asked, answer, end, briefOf };
}

test("a conflict: the row names whose work it merges with; the one automatic catch-up failing asks 'B and A both changed a.ts'; Redo is a turn of his with A's changes named, and its failure asks again", () => {
  const h = hub("conflict");
  const a = h.landed("Line A", "d".repeat(40));
  const { chat: b } = h.ready("Line B");
  h.claimNow(b.id, "k1");
  // The runner's report is data: a chat of another project, or one that never landed, is not named.
  const r = reportLanding(h.store, b.id, { outcome: "catch_up", claim: "k1", conflict: { paths: ["a.ts"], by: [{ chatId: a.id, paths: ["a.ts"] }, { chatId: "no-such-chat", paths: ["a.ts"] }] } });
  assert.ok(r.taskId);
  assert.equal(h.row(b.id).land_note, "Merging with Line A: both changed a.ts");
  assert.match(h.briefOf(r.taskId!), /It conflicts with Line A, which changed a\.ts too\./);
  assert.match(h.briefOf(r.taskId!), new RegExp(`git diff ${"d".repeat(40)}\\^1 ${"d".repeat(40)}`));
  // The catch-up leaves markers: asked, never a second try on its own.
  h.end(r.taskId!, "task_failed", { reason: "It couldn't resolve the conflicts", unresolved: true, conflicted: ["a.ts"] });
  const ask = h.asked(b.id)!;
  assert.equal(ask.title, "Line B and Line A both changed a.ts");
  assert.deepEqual(ask.options.map((o) => o.label), ["Redo Line B on top of Line A", LAND_MERGE_AGAIN, "Close Line B"]);
  assert.equal(ask.defaultLabel, "Redo Line B on top of Line A");
  assert.equal(ask.risky, true, "each answer acts: 'use all defaults' never takes Redo for him");
  const stopped = h.store.latestEvents("conflict", 50).find((e) => e.kind === "land_stopped" && e.data.chatId === b.id)!;
  assert.deepEqual([stopped.data.conflictWith, stopped.data.paths], ["Line A", "a.ts"], "the orchestrator reads it as data");
  // Redo (the default): a new turn of B, a catch-up on top of his latest work, that names A's changes; it counts as his turn.
  const kept = { branch: h.row(b.id).branch, work_dir: h.row(b.id).work_dir, ready_commit: h.row(b.id).ready_commit };
  h.answer(ask.id, ask.defaultLabel);
  assert.equal(h.row(b.id).state, "catching_up");
  const redo = h.store.db.prepare("SELECT id FROM tasks WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1").get(b.id) as { id: string };
  assert.deepEqual(h.store.task(redo.id)!.gitStep, { op: "catch_up", builder: null, redo: true }, "told apart by its git step, not its words");
  assert.ok(h.briefOf(redo.id).startsWith(REDO_MARK));
  // B's branch is kept: the redo is a turn of the same chat, in its own clone, on its own branch, from its checked commit.
  assert.equal(h.store.task(redo.id)!.chatId, b.id);
  assert.deepEqual({ branch: h.row(b.id).branch, work_dir: h.row(b.id).work_dir, ready_commit: h.row(b.id).ready_commit }, kept);
  assert.match(h.briefOf(redo.id), /keep the other work's version and make this chat's change again on top of it/);
  assert.match(h.briefOf(redo.id), /Make Line B/, "with its brief");
  assert.equal(catchupsTotal(h.store, b.id), 0, "his redo starts the count again");
  // The redo fails: asked again, nothing retried.
  h.end(redo.id, "task_failed", { reason: "the verifier sent it back" });
  const again = h.asked(b.id)!;
  assert.equal(again.title, "Line B and Line A both changed a.ts");
  // "Let an agent try the merge again": one catch-up, the plain kind.
  h.answer(again.id, LAND_MERGE_AGAIN);
  const merge = h.store.db.prepare("SELECT id FROM tasks WHERE chat_id = ? ORDER BY rowid DESC LIMIT 1").get(b.id) as { id: string };
  assert.ok(h.briefOf(merge.id).startsWith(CATCH_UP_MARK));
  assert.equal(h.row(b.id).land_note, conflictNote({ paths: ["a.ts"], with: [{ chatId: a.id, title: "Line A", merge: null }] }));
  // It passes; the next landing conflicts again: asked, never a second automatic catch-up.
  h.end(merge.id, "task_done", { chatHead: "1".repeat(40), gitBase: "e".repeat(40) });
  assert.equal(h.row(b.id).state, "ready");
  h.claimNow(b.id, "k2");
  const second = reportLanding(h.store, b.id, { outcome: "catch_up", claim: "k2", conflict: { paths: ["a.ts"], by: [{ chatId: a.id, paths: ["a.ts"] }] } });
  assert.equal(second.taskId, undefined);
  assert.equal(h.asked(b.id)!.title, "Line B and Line A both changed a.ts");
  // "Close Line B": closed, its work on its branch.
  h.answer(h.asked(b.id)!.id, "Close Line B");
  assert.equal(h.row(b.id).state, "closed");
});

test("a conflict with his own commits (no landing named) reads 'your own latest work'", () => {
  const h = hub("own");
  const { chat: b } = h.ready("Line B");
  h.claimNow(b.id, "k1");
  const r = reportLanding(h.store, b.id, { outcome: "catch_up", claim: "k1", conflict: { paths: ["a.ts", "b.ts", "c.ts", "d.ts"], by: [] } });
  assert.equal(h.row(b.id).land_note, "Merging with your own latest work: both changed a.ts, b.ts, c.ts and 1 more");
  h.end(r.taskId!, "task_failed", { reason: "x", unresolved: true });
  assert.equal(h.asked(b.id)!.title, "Line B and your own latest work both changed a.ts, b.ts, c.ts and 1 more");
});

test("the cap without a conflict: a plain question; his 'Try again' allows exactly one more catch-up; the orchestrator's turns don't start the count again", () => {
  const h = hub("cap");
  const { chat: b } = h.ready("Line B");
  const catchUp = (claim: string) => {
    h.claimNow(b.id, claim);
    return reportLanding(h.store, b.id, { outcome: "catch_up", claim });
  };
  for (let i = 0; i < 3; i++) {
    const r = catchUp(`k${i}`);
    h.end(r.taskId!, "task_done", { chatHead: String(i + 1).repeat(40), gitBase: "e".repeat(40) });
  }
  assert.equal(catchUp("k3").taskId, undefined);
  const ask = h.asked(b.id)!;
  assert.equal(ask.title, "Line B can't land on its own");
  assert.match(ask.detail ?? "", /caught up with your folder's latest work 3 times since your last message/);
  h.answer(ask.id, LAND_RETRY);
  assert.equal(h.row(b.id).state, "ready");
  const one = catchUp("k4");
  assert.ok(one.taskId, "his Try again allows one more");
  h.end(one.taskId!, "task_done", { chatHead: "5".repeat(40), gitBase: "e".repeat(40) });
  assert.equal(catchUp("k5").taskId, undefined, "and only one");
  // A turn the orchestrator sent is not his: the count goes on.
  const t = h.store.addTask({ projectId: "cap", brief: "the orchestrator's follow-up", chatId: b.id });
  h.store.db.prepare("UPDATE tasks SET origin = 'orchestrator' WHERE id = ?").run(t.id);
  assert.equal(catchupsTotal(h.store, b.id), 4, "three, and the one he allowed");
});

test("a wait of more than 30 minutes: one item that names why, once per wait; it goes when the chat lands", async () => {
  const h = hub("wait");
  const { chat: b } = h.ready("Line B");
  const busy = { retryMs: 0, folderBusy: async () => "your Claude Code chat \"made up\" is active there" };
  assert.equal(await claimLanding(h.store, busy, null), null);
  const items = () => h.store.inbox("open", 200, false, true).filter((i) => i.group === `landwait:${b.id}`);
  assert.equal(items().length, 0, "not yet");
  h.store.db.prepare("UPDATE chat_landing SET waiting_since = ? WHERE chat_id = ?").run(new Date(Date.now() - 31 * 60_000).toISOString(), b.id);
  await claimLanding(h.store, busy, null);
  await claimLanding(h.store, busy, null);
  assert.equal(items().length, 1, "told once");
  assert.equal(items()[0].kind, "information", "nothing to answer: it is information, never a question");
  assert.equal(h.store.waitingCount(), 0, "and it never counts as waiting for him");
  assert.equal(h.store.openCount(b.projectId), 0);
  assert.match(items()[0].title, /Line B has waited more than 30 minutes to land/);
  assert.match(items()[0].detail ?? "", /made up/);
  const job = await claimLanding(h.store, { retryMs: 0, folderBusy: async () => null }, null);
  reportLanding(h.store, b.id, { outcome: "begin", claim: job!.claim, before: "a".repeat(40), merge: "b".repeat(40), touched: ["B.md"], branch: "main" });
  reportLanding(h.store, b.id, { outcome: "landed", claim: job!.claim, mergeCommit: "b".repeat(40), before: "a".repeat(40), touched: ["B.md"], branch: "main" });
  assert.equal(items().length, 0, "landed: the item goes");
});

test("an information item that can't be stored never breaks landing: the claim goes on and the chat lands", async () => {
  const h = hub("infofail");
  const { chat: b } = h.ready("Line B");
  const busy = { retryMs: 0, folderBusy: async () => "your Claude Code chat \"made up\" is active there" };
  assert.equal(await claimLanding(h.store, busy, null), null);
  h.store.db.prepare("UPDATE chat_landing SET waiting_since = ? WHERE chat_id = ?").run(new Date(Date.now() - 31 * 60_000).toISOString(), b.id);
  const real = h.store.addInbox.bind(h.store);
  h.store.addInbox = (x: Parameters<Store["addInbox"]>[0]) => {
    if (x.kind === "information") throw new Error("the inbox is full of made-up trouble");
    return real(x);
  };
  const log = console.error;
  console.error = () => {};
  try {
    assert.equal(await claimLanding(h.store, busy, null), null, "the wait tells nobody, and nothing throws");
    const told = () => (h.store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE grp = ?").get(`landwait:${b.id}`) as { n: number }).n;
    assert.equal(told(), 0);
    h.store.addInbox = real; // the inbox works again: the wait was not marked told, so the next pass tells him
    assert.equal(await claimLanding(h.store, busy, null), null);
    assert.equal(told(), 1, "a failed insert is retried, not marked told");
    const job = await claimLanding(h.store, { retryMs: 0, folderBusy: async () => null }, null);
    assert.ok(job, "and the chat is still handed out to land");
  } finally {
    console.error = log;
  }
});

test("files outside its owns: his OK lands exactly that commit; a new commit is asked again; his own chats are never held for it", async () => {
  const h = hub("ownsok");
  const quiet = { retryMs: 0, folderBusy: async () => null };
  const { chat: b } = h.ready("Worker B", { owns: ["src/"], startedBy: "orchestrator" });
  const begin = (id: string, claim: string, touched: string[]) => reportLanding(h.store, id, { outcome: "begin", claim, before: "a".repeat(40), merge: "b".repeat(40), touched, branch: "main" });
  let job = await claimLanding(h.store, quiet, null);
  assert.deepEqual(begin(b.id, job!.claim, ["src/x.ts", "package.json"]), { ok: true, held: true });
  const ask = h.asked(b.id)!;
  assert.equal(ask.title, "Worker B changes files outside what it was given");
  assert.match(ask.detail ?? "", /It was given src\/, and it also changes: package\.json/);
  h.answer(ask.id, LAND_OK);
  assert.equal(h.row(b.id).state, "ready");
  job = await claimLanding(h.store, quiet, null);
  begin(b.id, job!.claim, ["src/x.ts", "package.json"]);
  assert.ok(h.row(b.id).land_before, "his OK covers this commit: it begins");
  h.store.db.prepare("UPDATE chats SET state = 'ready', land_claim = NULL, land_before = NULL, ready_commit = ? WHERE id = ?").run("f".repeat(40), b.id);
  job = await claimLanding(h.store, quiet, null);
  assert.equal((begin(b.id, job!.claim, ["src/x.ts", "package.json"]) as { held?: boolean }).held, true, "a new commit needs a new OK");
  // His own chat that he gave owns lands only those, the same way; one he gave none is his to steer and lands as before.
  h.store.db.prepare("UPDATE chats SET state = 'closed' WHERE id = ?").run(b.id);
  const { chat: c } = h.ready("His chat", { owns: ["src/"] });
  job = await claimLanding(h.store, quiet, null);
  assert.equal((begin(c.id, job!.claim, ["README.md"]) as { held?: boolean }).held, true);
  h.store.db.prepare("UPDATE chats SET state = 'closed' WHERE id = ?").run(c.id);
  const { chat: d } = h.ready("His other chat");
  job = await claimLanding(h.store, quiet, null);
  begin(d.id, job!.claim, ["README.md"]);
  assert.ok(h.row(d.id).land_before);
});

test("owns are compared case-folded and spelled any way; a pattern covers nothing (files and folders only)", () => {
  const cases: [string, string[], boolean][] = [
    ["src/a.ts", ["src/"], true],
    ["SRC/A.ts", ["Src/"], true],
    ["SRC/A.ts", ["src"], false],
    ["src/a.ts", ["./src//"], true],
    ["srcx/a.ts", ["src/"], false],
    ["src/deep/a.ts", ["src/*.ts"], false],
    ["src/a.ts", ["src/*.ts"], false],
    ["src/deep/a.ts", ["src/**/*.ts"], false],
    ["src/a.ts", ["src/**"], false],
    // "Everything" isn't an owned path (refused when a chat or brief is made: that is a turn of Main): it covers
    // nothing, so a landing that leans on it asks him. One normaliser, src/shared/owns.ts.
    ["lib/a.ts", ["**"], false],
    ["src/a.ts", ["SRC/A.TS"], true],
    ["src/a.ts", ["src/a.ts​"], false],
    ["src/a.ts", ["src/{a,b}.ts"], false],
    ["src/a.ts", ["../src/"], false],
    ["src/a.ts", ["/abs/src"], false],
    ["src/a.ts", [], false],
    ["café/x.md", ["café/"], true],
  ];
  for (const [path, owns, want] of cases) assert.equal(withinOwns(path, owns), want, `${path} in ${JSON.stringify(owns)}`);
});

test("the landing lock: held from the claim through the journal, let go when it lands; landingHeldSql reads the same in a claim's own statement", async () => {
  const h = hub("lock");
  const { chat: b } = h.ready("Line B");
  assert.equal(landingHeld(h.store, "lock"), false);
  const job = await claimLanding(h.store, { retryMs: 0, folderBusy: async () => null }, null);
  assert.equal(landingHeld(h.store, "lock"), true);
  reportLanding(h.store, b.id, { outcome: "begin", claim: job!.claim, before: "a".repeat(40), merge: "b".repeat(40), touched: ["B.md"], branch: "main" });
  const sql = (id: string) => (h.store.db.prepare(`SELECT ${landingHeldSql("p.id")} AS held FROM projects p WHERE p.id = ?`).get(id) as { held: number }).held;
  assert.equal(sql("lock"), 1);
  reportLanding(h.store, b.id, { outcome: "landed", claim: job!.claim, mergeCommit: "b".repeat(40), before: "a".repeat(40), touched: ["B.md"], branch: "main" });
  assert.equal(landingHeld(h.store, "lock"), false);
  assert.equal(sql("lock"), 0);
});

test("the runner names the conflicted files and which landing brought them, from the Hecate-Chat trailers since the chat's base", () => {
  const dir = join(scratch, "repo");
  mkdirSync(dir);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.ts"), "one\n");
  writeFileSync(join(dir, "b.ts"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "start");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-qb", "chat-b");
  writeFileSync(join(dir, "a.ts"), "B\n");
  git("commit", "-qam", "B");
  const ready = git("rev-parse", "HEAD");
  git("checkout", "-q", "main");
  git("checkout", "-qb", "chat-a");
  writeFileSync(join(dir, "a.ts"), "A\n");
  git("commit", "-qam", "A");
  git("checkout", "-q", "main");
  git("merge", "-q", "--no-ff", "chat-a", "-m", "Land: Line A\n\nHecate-Chat: 11111111-2222-3333-4444-555555555555\nHecate-Task: t1\n");
  writeFileSync(join(dir, "b.ts"), "his own\n");
  git("commit", "-qam", "his own edit, no trailer");
  const head = git("rev-parse", "HEAD");
  assert.deepEqual(conflictWith(dir, head, { readyCommit: ready, baseCommit: base }), { paths: ["a.ts"], by: [{ chatId: "11111111-2222-3333-4444-555555555555", paths: ["a.ts"] }] });
  assert.equal(conflictWith(dir, head, { readyCommit: git("rev-parse", "chat-a"), baseCommit: base }), null, "no conflict: nothing to name");
  assert.deepEqual(conflictWith(dir, head, { readyCommit: ready, baseCommit: null }), { paths: ["a.ts"], by: [] }, "no base: the files only");
});

test("a hub call that keeps failing backs off, doubling up to a minute, and says which problem after five of one kind", () => {
  const lines: string[] = [];
  const b = new HubBackoff("claiming work", 1000, (l) => lines.push(l));
  const auth = new Error("hub POST /v1/tasks/claim: 401 bad token");
  let now = 0;
  const waits: number[] = [];
  for (let i = 0; i < 9; i++) {
    b.fail(auth, now);
    let w = 0;
    while (!b.due(now + w)) w += 500;
    waits.push(w);
    now += w;
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^claiming work: the hub refused the runner's token \(hub POST \/v1\/tasks\/claim: 401 bad token\) 5 times in a row/);
  // A different kind starts its own count; an answer clears it and says so.
  for (let i = 0; i < HUB_FAILURES_TOLD; i++) b.fail(new Error("hub POST /v1/tasks/claim: 500 boom"), now);
  assert.match(lines.at(-1)!, /the hub failed \(.*500 boom\) 5 times in a row/);
  b.ok();
  assert.equal(lines.at(-1), "claiming work: the hub answers again");
  assert.equal(b.due(now), true);
});
