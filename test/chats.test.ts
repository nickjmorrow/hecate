// Chats: the migration that makes each project's conversation its first chat (Main), tried on a database shaped like
// his, and the claim rules: a chat in his own folder is alone in its project; chats with folders of their own run
// beside each other within the limits. Made-up projects only, in stand-in folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/hub/db.ts";
import { board } from "../src/hub/board.ts";
import { DEFAULTS, loadConfig } from "../src/hub/config.ts";
import { TASK_ENDS } from "../src/shared/types.ts";
import { startHub } from "./helpers.ts";

type Row = Record<string, unknown>;
const SCHEMA_AT_MAIN = readFileSync(new URL("./fixtures/hub-schema-a3c763e.sql", import.meta.url), "utf8");
const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
const options = JSON.stringify([{ label: "Yes", text: "" }, { label: "No", text: "" }]);
const parked = (itemId: string) =>
  JSON.stringify({ start: { commit: "abc1234", dirty: [] }, checkFiles: null, round: 0, park: { kind: "question", itemIds: [itemId], tool: null, command: null, title: "Glaze?", inputHash: null }, interrupted: false, interrupts: 0, activeMs: 1000, failures: [] });
const interrupted = JSON.stringify({ start: { commit: "abc1234", dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: true, interrupts: 1, activeMs: 500, failures: [] });

/** A database as main (a3c763e) leaves it, with his kind of history: every task state, events, inbox, ships, files. */
function oldDatabase(file: string): void {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_AT_MAIN);
  db.exec(`
    INSERT INTO projects (id, name, path, check_command, sort, model) VALUES
      ('kiln', 'Kiln', '/Users/me/Projects/Kiln', 'npm test', 0, 'auto'),
      ('atlas', 'Atlas', '/Users/me/Projects/Atlas', 'scripts/check', 1, 'claude-sonnet-4-5'),
      ('orchard', 'Orchard', '/Users/me/Projects/Orchard', NULL, 2, 'auto'),
      ('quiet', 'Quiet', '/Users/me/Projects/Quiet', NULL, 3, 'auto');
    INSERT INTO goals (id, title, budget_usd) VALUES ('g1', 'Spring firing', 5);
    INSERT INTO goal_projects (goal_id, project_id) VALUES ('g1', 'kiln');
    INSERT INTO tasks (id, project_id, goal_id, brief, created_at, claimed_at, state, origin, model, chat) VALUES
      ('k-done', 'kiln', 'g1', 'Glaze the mugs', '2026-11-01T10:00:00.000Z', NULL, NULL, 'owner', 'auto', NULL),
      ('k-run', 'kiln', NULL, 'Fire the bowls', '2026-11-02T10:00:00.000Z', '2026-11-02T10:01:00.000Z', NULL, 'orchestrator', 'auto', NULL),
      ('k-queued', 'kiln', NULL, 'Sweep the shelves', '2026-11-02T11:00:00.000Z', NULL, NULL, 'owner', 'auto', NULL),
      ('a-wait', 'atlas', NULL, 'Redraw the coast', '2026-11-03T10:00:00.000Z', NULL, '${parked("q-wait")}', 'owner', 'auto', NULL),
      ('a-failed', 'atlas', NULL, 'Label the rivers', '2026-11-01T09:00:00.000Z', NULL, NULL, 'owner', 'auto', NULL),
      ('a-queued', 'atlas', NULL, 'Add a legend', '2026-11-03T11:00:00.000Z', NULL, NULL, 'owner', 'auto', NULL),
      ('o-stopped', 'orchard', NULL, 'Prune the rows', '2026-11-01T08:00:00.000Z', NULL, NULL, 'owner', 'auto', NULL),
      ('o-blocked', 'orchard', NULL, 'Graft the pears', '2026-11-01T08:30:00.000Z', NULL, NULL, 'owner', 'auto', NULL),
      ('o-chat', 'orchard', NULL, 'Keep going', '2026-11-01T09:30:00.000Z', NULL, NULL, 'owner', 'auto', '00000000-0000-4000-8000-000000000001'),
      ('o-interrupted', 'orchard', NULL, 'Water the saplings', '2026-11-04T08:00:00.000Z', NULL, '${interrupted}', 'owner', 'auto', NULL),
      ('o-queued', 'orchard', NULL, 'Count the apples', '2026-11-04T09:00:00.000Z', NULL, NULL, 'owner', 'auto', NULL);
    INSERT INTO events (at, project_id, task_id, kind, data) VALUES
      ('2026-11-01T08:00:00.000Z', 'orchard', 'o-stopped', 'task_queued', '{"brief":"Prune the rows"}'),
      ('2026-11-01T08:05:00.000Z', 'orchard', 'o-stopped', 'task_stopped', '{"reason":"Stopped by you."}'),
      ('2026-11-01T08:30:00.000Z', 'orchard', 'o-blocked', 'task_queued', '{}'),
      ('2026-11-01T08:40:00.000Z', 'orchard', 'o-blocked', 'budget_blocked', '{"reason":"the monthly cap"}'),
      ('2026-11-01T09:00:00.000Z', 'atlas', 'a-failed', 'task_queued', '{}'),
      ('2026-11-01T09:10:00.000Z', 'atlas', 'a-failed', 'task_failed', '{"reason":"the check failed"}'),
      ('2026-11-01T09:30:00.000Z', 'orchard', 'o-chat', 'task_queued', '{"chat":"00000000-0000-4000-8000-000000000001"}'),
      ('2026-11-01T09:35:00.000Z', 'orchard', 'o-chat', 'task_done', '{"summary":"Replied."}'),
      ('2026-11-01T10:00:00.000Z', 'kiln', 'k-done', 'task_queued', '{}'),
      ('2026-11-01T10:01:00.000Z', 'kiln', 'k-done', 'assistant_text', '{"text":"Glazing."}'),
      ('2026-11-01T10:30:00.000Z', 'kiln', 'k-done', 'task_done', '{"summary":"Glazed.","commit":"abc1234"}'),
      ('2026-11-02T10:00:00.000Z', 'kiln', 'k-run', 'task_queued', '{}'),
      ('2026-11-02T10:01:00.000Z', 'kiln', 'k-run', 'task_claimed', '{}'),
      ('2026-11-02T11:00:00.000Z', 'kiln', 'k-queued', 'task_queued', '{}'),
      ('2026-11-03T10:00:00.000Z', 'atlas', 'a-wait', 'task_queued', '{}'),
      ('2026-11-03T10:05:00.000Z', 'atlas', 'a-wait', 'inbox_opened', '{"itemId":"q-wait"}'),
      ('2026-11-03T10:06:00.000Z', 'atlas', 'a-wait', 'task_waiting', '{"itemIds":["q-wait"]}'),
      ('2026-11-03T11:00:00.000Z', 'atlas', 'a-queued', 'task_queued', '{}'),
      ('2026-11-04T08:00:00.000Z', 'orchard', 'o-interrupted', 'task_queued', '{}'),
      ('2026-11-04T08:10:00.000Z', 'orchard', 'o-interrupted', 'task_interrupted', '{"reason":"The runner stopped."}'),
      ('2026-11-04T09:00:00.000Z', 'orchard', 'o-queued', 'task_queued', '{}');
    INSERT INTO inbox (id, project_id, task_id, kind, title, command, options, default_label, status, answer, answered_at, asked_by, created_at) VALUES
      ('q-wait', 'atlas', 'a-wait', 'question', 'Glaze?', NULL, '${options}', 'Yes', 'open', NULL, NULL, NULL, '2026-11-03T10:05:00.000Z'),
      ('ap-done', 'kiln', 'k-done', 'approval', 'Run the kiln script?', 'scripts/fire', '${options}', 'No', 'answered', 'Yes', '2026-11-01T10:10:00.000Z', NULL, '2026-11-01T10:05:00.000Z'),
      ('q-orch', 'orchard', NULL, 'question', 'Plant more pears?', NULL, '${options}', 'No', 'open', NULL, NULL, 'orchestrator', '2026-11-04T07:00:00.000Z'),
      ('h-1', NULL, NULL, 'harness', '2 agent-setup changes to review', NULL, '${options}', 'No', 'open', NULL, NULL, NULL, '2026-11-04T07:30:00.000Z');
    INSERT INTO sessions (id, project_id, task_id, role, sdk_session_id, cost_total) VALUES ('s1', 'kiln', 'k-done', 'worker', 'sdk-1', 0.4);
    INSERT INTO costs (at, project_id, task_id, session_id, role, usd, model, paid_by) VALUES
      ('2026-11-01T10:30:00.000Z', 'kiln', 'k-done', 's1', 'worker', 0.4, 'claude-sonnet-4-5', 'api'),
      ('2026-11-01T10:31:00.000Z', NULL, NULL, NULL, 'orchestrator', 0.05, 'claude-opus-4-5', 'plan');
    INSERT INTO holds (task_id, project_id, usd) VALUES ('k-run', 'kiln', 1.5);
    INSERT INTO messages (id, task_id, text) VALUES ('m1', 'k-run', 'Use the slow cool.');
    INSERT INTO ship_recipes (project_id, steps) VALUES ('kiln', '[{"name":"push","run":"git push"}]');
    INSERT INTO ships (id, task_id, project_id, via, state, plan) VALUES
      ('sh-1', 'k-done', 'kiln', 'button', 'passed', '{}'),
      ('sh-2', 'k-done', 'kiln', 'auto', 'queued', '{}');
    INSERT INTO task_attachments (id, task_id, name, type, size, data) VALUES ('at-1', 'k-done', 'notes.txt', 'text/plain', 5, X'68656C6C6F');
    INSERT INTO chat (id, sender, text, handled) VALUES ('c1', 'owner', 'Fire the bowls in Kiln.', 1), ('c2', 'orchestrator', 'Started it.', 1);
    INSERT INTO chat_attachments (id, message_id, name, type, size, data) VALUES ('ca-1', 'c1', 'plan.md', 'text/markdown', 2, X'6869');
    INSERT INTO steps (after, text) VALUES (1, 'Started agent in Kiln');
    INSERT INTO project_status (project_id, status, set_by) VALUES ('kiln', 'working', 'rule');
    INSERT INTO orchestrator (key, value) VALUES ('cursor', '3');
  `);
  db.close();
}

/** Every row of every table, as SQL reads it, so a run can be compared with the one before. */
function snapshot(file: string): Record<string, Row[]> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Row[]).map((r) => String(r.name));
    return Object.fromEntries(tables.map((t) => [t, (db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all() as Row[]).map((r) => ({ ...r }))]));
  } finally {
    db.close();
  }
}

function withLog<T>(fn: () => T): { out: T; lines: string[] } {
  const lines: string[] = [];
  const was = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    return { out: fn(), lines };
  } finally {
    console.log = was;
  }
}

test("the chats migration keeps every row, makes each project's Main, links its tasks, copies the database once, and changes nothing the second time", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-chats-"));
  const file = join(dir, "hub.sqlite");
  try {
    oldDatabase(file);
    const before = snapshot(file);

    const first = withLog(() => new Store(file));
    const store = first.out;
    const copy = `${file}.before-chats`;
    // The copy: next to it, his only, named for the migration, said in the log, and the database as it was.
    assert.equal(statSync(copy).mode & 0o777, 0o600);
    assert.deepEqual(first.lines.filter((l) => l.includes(copy)).length, 1);
    assert.deepEqual(snapshot(copy), before);

    // Every row kept, values unchanged; tasks only gain their chat (and an empty git step) and who started them (the main
    // orchestrator, ''), projects an icon (none) and a kind; chat, steps and inbox rows the scope they were said in ('');
    // inbox rows also the hub's risky word (a waiting approval or agent-setup row counts as risky).
    const after = snapshot(file);
    const unscoped = (rows: Row[], column: string) => rows.map((r) => (assert.equal(r[column], ""), Object.fromEntries(Object.entries(r).filter(([k]) => k !== column))));
    for (const [table, rows] of Object.entries(before)) {
      const now =
        table === "tasks" ? unscoped(after.tasks, "orch_scope").map(({ chat_id, git_step, idea_id, ...rest }) => (assert.equal(idea_id, null, "no old task carries an idea"), rest))
        : table === "projects" ? after.projects.map(({ icon, kind, ...rest }) => (assert.equal(icon, null), assert.equal(kind, "project"), rest))
        : table === "chat" ? unscoped(after.chat, "scope").map(({ from_request, note, suggestion, ...rest }) => (assert.equal(from_request, null), assert.equal(note, null), assert.equal(suggestion, null), rest))
        : table === "steps" ? unscoped(after[table], "scope")
        : table === "messages" ? after.messages.map(({ from_scope, ...rest }) => (assert.equal(from_scope, null, "an old message is his"), rest))
        : table === "inbox" ? unscoped(after.inbox, "asked_scope").map(({ risky, go_ahead_at, went_ahead, ...rest }) => (assert.equal(risky, rest.status === "open" && ["approval", "harness"].includes(String(rest.kind)) ? 1 : 0), assert.deepEqual([go_ahead_at, went_ahead], [null, 0]), rest))
        : after[table];
      assert.deepEqual(now, rows, table);
    }
    // A Main for each project with history, none for the quiet one; every task is a turn of its project's Main.
    const mains = after.chats.map((c) => [c.project_id, c.kind, c.title, c.state, c.in_place, c.work_dir, c.branch, c.started_by, c.owns]);
    assert.deepEqual(mains.sort(), [
      ["atlas", "build", "Main", "open", 1, null, null, "owner", "[]"],
      ["kiln", "build", "Main", "open", 1, null, null, "owner", "[]"],
      ["orchard", "build", "Main", "open", 1, null, null, "owner", "[]"],
    ]);
    const mainOf = Object.fromEntries(after.chats.map((c) => [c.project_id, c.id]));
    for (const t of after.tasks) assert.equal(t.chat_id, mainOf[String(t.project_id)], String(t.id));
    // Dated from the project's history; the project's model kept.
    const kiln = after.chats.find((c) => c.project_id === "kiln")!;
    assert.deepEqual([kiln.created_at, kiln.last_active_at], ["2026-11-01T10:00:00.000Z", "2026-11-02T11:00:00.000Z"]);
    assert.equal(after.chats.find((c) => c.project_id === "atlas")!.model, "claude-sonnet-4-5");
    assert.equal(store.task("o-chat")!.chatId, mainOf.orchard, "a Claude Code chat's turn stays in Main");
    assert.equal(store.task("o-chat")!.chat, "00000000-0000-4000-8000-000000000001");

    // Main's code paths on it: the board, the inbox, the claim (Kiln is running, Atlas waits on him, Orchard is free).
    const b = board(store, DEFAULTS.monthlyCapUsd, Date.parse("2026-11-05T00:00:00Z"));
    assert.deepEqual(b.projects.map((p) => p.id), ["kiln", "atlas", "orchard", "quiet"]);
    assert.deepEqual(store.inbox("open").map((i) => i.id).sort(), ["q-orch", "q-wait"]);
    assert.equal(store.inbox("open", 200, true).length, 3);
    assert.equal(store.claimTask()?.id, "o-interrupted");
    assert.equal(store.claimTask(), null);
    store.close();

    // The second start: nothing changes, and the copy is the first one.
    const settled = snapshot(file);
    const copyAt = statSync(copy).mtimeMs;
    const second = withLog(() => new Store(file));
    second.out.close();
    assert.deepEqual(snapshot(file), settled);
    assert.equal(statSync(copy).mtimeMs, copyAt);
    assert.equal(second.lines.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main's code still works on the migrated database (the supervisor can go back a version), and its tasks join Main on the next start", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-chats-"));
  const file = join(dir, "hub.sqlite");
  try {
    oldDatabase(file);
    withLog(() => new Store(file)).out.close();
    // Main's start: its schema, every statement IF NOT EXISTS as in its db.ts, then its own writes and claim.
    const old = new DatabaseSync(file);
    old.exec("PRAGMA foreign_keys = ON;");
    old.exec(SCHEMA_AT_MAIN.replace(/CREATE (TABLE|INDEX|UNIQUE INDEX|TRIGGER) /g, "CREATE $1 IF NOT EXISTS "));
    old.prepare("INSERT INTO tasks (id, project_id, goal_id, brief, spec, model, chat) VALUES (?, ?, ?, ?, ?, ?, ?)").run("k-old", "kiln", null, "Written by main", null, "auto", null);
    old.prepare("INSERT INTO tasks (id, project_id, goal_id, brief, spec, model, chat) VALUES (?, ?, ?, ?, ?, ?, ?)").run("q-old", "quiet", null, "Quiet's first", null, "auto", null);
    old.prepare("INSERT INTO events (project_id, task_id, kind) VALUES ('quiet', 'q-old', 'task_queued')").run();
    const claimed = old
      .prepare(
        `SELECT * FROM tasks t WHERE claimed_at IS NULL AND stop_requested = 0
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))
           AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.task_id = t.id AND i.status = 'open')
           AND NOT EXISTS (SELECT 1 FROM tasks o WHERE o.project_id = t.project_id AND o.id != t.id
             AND (o.claimed_at IS NOT NULL OR o.state IS NOT NULL)
             AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = o.id AND e.kind IN (${ends})))
         ORDER BY created_at, rowid LIMIT 1`,
      )
      .get() as Row;
    assert.equal(claimed.id, "o-interrupted");
    assert.equal((old.prepare("SELECT COUNT(*) AS n FROM tasks WHERE chat_id IS NULL").get() as Row).n, 2);
    old.close();

    const store = new Store(file);
    try {
      const main = store.mainChat("kiln");
      assert.equal(store.task("k-old")!.chatId, main.id);
      assert.equal(store.task("q-old")!.chatId, store.mainChat("quiet").id, "a project with its first task from main's code gets its Main too");
      assert.equal(store.projectChats("quiet").length, 1);
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE chat_id IS NULL").get()!.n, 0);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** An old database in a folder of its own, and what a start leaves beside it. */
function oldInFolder() {
  const dir = mkdtempSync(join(tmpdir(), "hecate-copy-"));
  const file = join(dir, "hub.sqlite");
  oldDatabase(file);
  const copy = `${file}.before-chats`;
  const beside = () => readdirSync(dir).filter((n) => n.startsWith("hub.sqlite.before-chats")).sort();
  return { dir, file, copy, beside, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a copy already there that isn't a whole database is moved aside, not deleted, and taken again", () => {
  const o = oldInFolder();
  try {
    const before = snapshot(o.file);
    writeFileSync(o.copy, "not a database, cut off mid-write", { mode: 0o644 });
    const errors: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.join(" "));
    try {
      withLog(() => new Store(o.file)).out.close();
    } finally {
      console.error = was;
    }
    const names = o.beside();
    const bad = names.filter((n) => n.includes(".bad-"));
    assert.equal(bad.length, 1);
    assert.equal(readFileSync(join(o.dir, bad[0]), "utf8"), "not a database, cut off mid-write");
    assert.equal(statSync(join(o.dir, bad[0])).mode & 0o777, 0o600);
    assert.equal(statSync(o.copy).mode & 0o777, 0o600);
    assert.deepEqual(snapshot(o.copy), before);
    assert.equal(names.filter((n) => n.includes(".tmp-")).length, 0);
    assert.match(errors.join("\n"), /moved it to/);
  } finally {
    o.close();
  }
});

test("a whole copy already there is kept as it is and made private (0644 becomes 0600)", () => {
  const o = oldInFolder();
  try {
    const source = new DatabaseSync(o.file);
    source.prepare("VACUUM INTO ?").run(o.copy);
    source.close();
    chmodSync(o.copy, 0o644);
    const bytes = readFileSync(o.copy);
    const { lines } = withLog(() => new Store(o.file).close());
    assert.equal(statSync(o.copy).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(o.copy), bytes);
    assert.equal(lines.length, 0);
    assert.deepEqual(o.beside(), ["hub.sqlite.before-chats"]);
  } finally {
    o.close();
  }
});

test("a temporary copy left by a killed start doesn't block the next one and is cleared away", () => {
  const o = oldInFolder();
  try {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid!;
    writeFileSync(`${o.copy}.tmp-${dead}-0000abcd`, "half a copy", { mode: 0o600 });
    withLog(() => new Store(o.file)).out.close();
    assert.deepEqual(o.beside(), ["hub.sqlite.before-chats"]);
    assert.equal(statSync(o.copy).mode & 0o777, 0o600);
    assert.equal(snapshot(o.copy).tasks.length, 11);
  } finally {
    o.close();
  }
});

test("starts racing on one database leave exactly one whole copy from before chats", async () => {
  const o = oldInFolder();
  try {
    const before = snapshot(o.file);
    const db = pathToFileURL(join(import.meta.dirname, "../src/hub/db.ts")).href;
    const start = () =>
      new Promise<number>((done) => {
        const p = spawn(process.execPath, ["--input-type=module", "-e", "const { Store } = await import(process.env.DB_MODULE); new Store(process.env.DB_FILE).close();"], {
          env: { ...process.env, DB_MODULE: db, DB_FILE: o.file },
          stdio: "ignore",
        });
        p.on("exit", (code) => done(code ?? 1));
      });
    assert.deepEqual(await Promise.all([start(), start(), start(), start()]), [0, 0, 0, 0]);
    assert.deepEqual(o.beside(), ["hub.sqlite.before-chats"]);
    assert.equal(statSync(o.copy).mode & 0o777, 0o600);
    assert.deepEqual(snapshot(o.copy), before);
    assert.equal(new DatabaseSync(o.file).prepare("SELECT COUNT(*) AS n FROM tasks WHERE chat_id IS NULL").get()!.n, 0);
  } finally {
    o.close();
  }
});

test("chat limits in config.json are checked: 0, a negative, a fraction or a word is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-config-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    const write = (v: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify(v));
    write({});
    assert.deepEqual([loadConfig().chatsPerProject, loadConfig().askChats, loadConfig().maxConcurrent], [5, 3, 8]);
    for (const key of ["chatsPerProject", "askChats", "maxConcurrent"]) {
      write({ [key]: 2 });
      assert.equal(loadConfig()[key as "askChats"], 2);
      for (const bad of [0, -1, 2.5, "five"]) {
        write({ [key]: bad });
        assert.throws(() => loadConfig(), new RegExp(`${key} must be a whole number, 1 or more`), `${key}: ${bad}`);
      }
    }
  } finally {
    if (was === undefined) delete process.env.HECATE_HOME;
    else process.env.HECATE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fresh store with projects, and chats with folders of their own inserted directly (no code makes them yet). */
function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "hecate-claim-"));
  const store = new Store(join(dir, "hub.sqlite"));
  let n = 0;
  const project = (id: string) => store.upsertProject({ id, name: id, path: `/Users/me/Projects/${id}` });
  const clone = (projectId: string, kind = "build") => {
    const id = `chat-${++n}`;
    store.db.prepare("INSERT INTO chats (id, project_id, kind, title, in_place, work_dir, branch) VALUES (?, ?, ?, ?, 0, ?, ?)").run(id, projectId, kind, `Chat ${n}`, `/Users/me/clones/${id}`, `hecate/${id}`);
    return id;
  };
  const task = (projectId: string, chatId: string | null = null) => store.addTask({ projectId, brief: `Task ${++n}`, chatId }).id;
  /** Its run ends waiting for his answer to one open question: it keeps its chat and gives up its runner place. */
  const wait = (taskId: string) => {
    const t = store.task(taskId)!;
    const q = store.addInbox({ projectId: t.projectId, taskId, kind: "question", title: "Which?", options: [{ label: "A", text: "" }, { label: "B", text: "" }], defaultLabel: "A" });
    const state = { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: { kind: "question" as const, itemIds: [q.id], tool: null, command: null, title: "Which?", inputHash: null }, interrupted: false, interrupts: 0 };
    assert.equal(store.releaseTask(taskId, "waiting", state, "Waiting for you."), "released");
  };
  const end = (taskId: string) => store.addEvent({ projectId: store.task(taskId)!.projectId, taskId, kind: "task_done", data: { summary: "Done." } });
  const claimAll = () => {
    const got: string[] = [];
    for (let t = store.claimTask(DEFAULTS); t; t = store.claimTask(DEFAULTS)) got.push(t.id);
    return got;
  };
  return { store, project, clone, task, wait, end, claimAll, close: () => (store.close(), rmSync(dir, { recursive: true, force: true })) };
}

test("a task with no chat goes to its project's Main, made when missing; Main takes one task at a time and runs beside a chat whose clone exists", () => {
  const f = fresh();
  try {
    f.project("kiln");
    const t1 = f.task("kiln");
    const main = f.store.mainChat("kiln");
    assert.deepEqual([main.kind, main.title, main.inPlace, main.state], ["build", "Main", true, "open"]);
    assert.equal(f.store.task(t1)!.chatId, main.id);
    const t2 = f.task("kiln");
    const side = f.clone("kiln");
    const t3 = f.task("kiln", side);
    // Main's task runs, and so does a chat whose own folder already exists (Main waits only for landings, a clone being
    // made, a catch-up or an Undo); Main's next task waits for its first.
    assert.deepEqual(f.claimAll(), [t1, t3]);
    // Waiting for him, it still holds Main.
    f.wait(t1);
    assert.deepEqual(f.claimAll(), []);
    f.end(t1);
    assert.deepEqual(f.claimAll(), [t2]);
    f.end(t2);
    // While the side chat runs, Main's new task runs too; a chat whose clone is still to be made waits for Main.
    const t4 = f.task("kiln");
    const fresh2 = f.clone("kiln");
    f.store.db.prepare("UPDATE chats SET work_dir = NULL WHERE id = ?").run(fresh2);
    const t5 = f.task("kiln", fresh2);
    assert.deepEqual(f.claimAll(), [t4]);
    f.end(t4);
    assert.deepEqual(f.claimAll(), [t5]);
    f.end(t3);
    f.end(t5);
    // A chat of another project, or one that has ended, takes no task.
    f.project("atlas");
    assert.throws(() => f.task("atlas", side), /no such chat in this project/);
    f.store.db.prepare("UPDATE chats SET state = 'landed' WHERE id = ?").run(side);
    assert.throws(() => f.task("kiln", side), /the chat is landed/);
  } finally {
    f.close();
  }
});

test("chats with folders of their own run side by side: one task per chat, 5 build chats per project, 3 ask chats in all, 8 running in all", () => {
  const f = fresh();
  try {
    for (const p of ["kiln", "atlas", "orchard"]) f.project(p);
    // Six build chats in Kiln: five run, the sixth waits.
    const kiln = Array.from({ length: 6 }, () => f.clone("kiln"));
    const kt = kiln.map((c) => f.task("kiln", c));
    const second = f.task("kiln", kiln[0]);
    assert.deepEqual(f.claimAll(), kt.slice(0, 5));
    // One waiting for his answer keeps its chat: still five held, the sixth still waits.
    f.wait(kt[0]);
    assert.deepEqual(f.claimAll(), []);
    // A chat's turns are one at a time: the second turn of the first chat waits for its first.
    f.end(kt[0]);
    // The freed place goes to the oldest task waiting for one: the sixth chat's, before the first chat's second turn.
    assert.deepEqual(f.claimAll(), [kt[5]]);
    f.end(kt[1]);
    assert.deepEqual(f.claimAll(), [second]);

    // Ask chats: outside the five, three at once across projects.
    const asks = [f.clone("kiln", "ask"), f.clone("atlas", "ask"), f.clone("orchard", "ask"), f.clone("atlas", "ask")].map((c, i) => f.task(["kiln", "atlas", "orchard", "atlas"][i], c));
    assert.deepEqual(f.claimAll(), asks.slice(0, 3));
    f.end(asks[0]);
    assert.deepEqual(f.claimAll(), [asks[3]]);
  } finally {
    f.close();
  }
});

test("at most 8 tasks run at once in all; one waiting for him frees its runner place", () => {
  const f = fresh();
  try {
    for (const p of ["kiln", "atlas"]) f.project(p);
    const tasks = [...Array.from({ length: 5 }, () => f.task("kiln", f.clone("kiln"))), ...Array.from({ length: 5 }, () => f.task("atlas", f.clone("atlas")))];
    assert.deepEqual(f.claimAll(), tasks.slice(0, 8));
    f.wait(tasks[0]);
    assert.deepEqual(f.claimAll(), [tasks[8]]);
    // A setting, not a constant.
    assert.equal(f.store.claimTask({ ...DEFAULTS, maxConcurrent: 20 })?.id, tasks[9]);
  } finally {
    f.close();
  }
});

test("new chats are refused past the limits: 5 open build chats per project, 1 folder chat, and Main is never made twice", () => {
  const f = fresh();
  try {
    f.project("kiln");
    const add = (kind: "build" | "folder" | "ask", inPlace: boolean, i = 0) =>
      f.store.addChat({ projectId: "kiln", kind, title: `${kind} ${i}`, inPlace, workDir: inPlace ? null : `/Users/me/clones/kiln-${kind}-${i}` });
    for (let i = 0; i < 5; i++) assert.equal(add("build", false, i).inPlace, false);
    assert.throws(() => add("build", false, 5), /5 build chats are open/);
    // One that has landed no longer counts.
    f.store.db.prepare("UPDATE chats SET state = 'landed' WHERE title = 'build 0'").run();
    assert.equal(add("build", false, 5).title, "build 5");
    assert.equal(add("folder", true).kind, "folder");
    assert.throws(() => add("folder", true, 1), /a folder chat is already open/);
    assert.throws(() => add("build", true), /its Main/);
    f.store.mainChat("kiln");
    assert.throws(() => f.store.db.prepare("INSERT INTO chats (id, project_id, kind, title) VALUES ('x', 'kiln', 'build', 'Second main')").run(), /UNIQUE/);
    assert.throws(() => f.store.db.prepare("INSERT INTO chats (id, project_id, kind, title, in_place) VALUES ('y', 'kiln', 'folder', 'f', 0)").run(), /CHECK/);
    assert.throws(() => f.store.db.prepare("INSERT INTO chats (id, project_id, kind, title) VALUES ('z', 'kiln', 'chat', 'z')").run(), /CHECK/);
    assert.equal(f.store.projectChats("kiln").filter((c) => c.title === "Main").length, 1);
  } finally {
    f.close();
  }
});

test("the app lists a project's chats with their open task, and tasks carry their chatId", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: join(h.dir, "kiln") });
    const t = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "Glaze the mugs" })).body;
    const main = h.store.mainChat("kiln");
    assert.equal(t.chatId, main.id);
    assert.equal((await h.app("GET", `/v1/tasks/${t.id}`)).body.chatId, main.id);
    const list = (await h.app("GET", "/v1/projects/kiln/chats")).body;
    assert.deepEqual(list.chats, []);
    assert.deepEqual(
      list.projectChats.map((c: any) => [c.title, c.kind, c.state, c.model, c.inPlace, typeof c.lastActiveAt, c.openTask?.id, c.openTask?.running]),
      [["Main", "build", "open", "auto", true, "string", t.id, false]],
    );
    assert.equal((await h.runner("GET", "/v1/projects/kiln/chats")).status, 403);
    assert.equal((await h.orch("GET", "/v1/projects/kiln/chats")).status, 403);
    // A task given a chat of another project is refused; a retry stays in its chat.
    assert.equal((await h.app("POST", "/v1/projects/kiln/tasks", { brief: "x", chatId: "nope" })).status, 404);
    await h.app("POST", `/v1/tasks/${t.id}/stop`);
    assert.equal((await h.app("POST", `/v1/tasks/${t.id}/retry`)).body.chatId, main.id);
  } finally {
    await h.stop();
  }
});
