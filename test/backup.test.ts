// The nightly backup of the hub's database (src/hub/backup.ts): off unless nightlyBackup is on; on, the schedule tick
// copies the database once a day into backups/ beside it (temp file, then rename), keeps the newest 14 by name, and
// reports a failure once per outage as information. Everything here works on made-up databases in temp folders.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { Store } from "../src/hub/db.ts";
import { BACKUP_GROUP, BACKUP_KEEP, NightlyBackup, backupDatabase, backupsDir, pruneBackups } from "../src/hub/backup.ts";
import { DEFAULTS, loadConfig } from "../src/hub/config.ts";
import { createHub } from "../src/hub/server.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-backup-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(scratch, `db-${++n}`);
  mkdirSync(dir);
  return dir;
};

/** A made-up hub database with rows in the tables that grow. */
function madeUp(dir: string): { store: Store; dbFile: string } {
  const dbFile = join(dir, "hub.sqlite");
  const store = new Store(dbFile);
  store.upsertProject({ id: "kiln", name: "Kiln", path: join(dir, "kiln"), checkCommand: "true" });
  for (let i = 0; i < 50; i++) store.addEvent({ projectId: "kiln", kind: "assistant_text", data: { text: `line ${i}` } });
  store.addPicture("image/png", Buffer.alloc(2048, 7));
  store.addInbox({ projectId: "kiln", kind: "question", title: "Which glaze?", options: [{ label: "A", text: "a" }, { label: "B", text: "b" }], defaultLabel: "A" });
  return { store, dbFile };
}

function counts(file: string): Record<string, number> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
    return Object.fromEntries(tables.map((t) => [t.name, Number((db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get() as { n: number }).n)]));
  } finally {
    db.close();
  }
}

function integrity(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return String((db.prepare("PRAGMA integrity_check").get() as Record<string, unknown>).integrity_check);
  } finally {
    db.close();
  }
}

test("a backup of a made-up database restores into a temp file with the same row counts and a clean integrity_check", async () => {
  const { store, dbFile } = madeUp(fresh());
  try {
    const { file, pruned } = await backupDatabase(store, dbFile, "2026-12-10");
    assert.equal(file, join(backupsDir(dbFile), "hub-2026-12-10.sqlite"));
    assert.deepEqual(pruned, []);
    assert.equal(statSync(file).mode & 0o777, 0o600, "owner-only");
    assert.equal(statSync(backupsDir(dbFile)).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(backupsDir(dbFile)), ["hub-2026-12-10.sqlite"], "no temp file left");
    // Restore: the backup copied into a fresh temp file, as one would to bring it back.
    const restored = join(fresh(), "restored.sqlite");
    const src = new DatabaseSync(file, { readOnly: true });
    await backup(src, restored);
    src.close();
    const live = counts(dbFile);
    assert.ok(live.events >= 50 && live.pictures === 1 && live.inbox === 1, JSON.stringify(live));
    assert.deepEqual(counts(restored), live);
    assert.equal(integrity(restored), "ok");
    assert.equal(integrity(file), "ok");
  } finally {
    store.close();
  }
});

test("pruning keeps the newest 14 nightly backups and touches nothing else in the folder", () => {
  const dir = join(fresh(), "backups");
  mkdirSync(dir);
  const days = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
  for (const d of days) writeFileSync(join(dir, `hub-${d}.sqlite`), "x");
  const others = ["notes.txt", "hub-2026-11-01.sqlite.bak", "hub-latest.sqlite", ".hub-2026-11-02.sqlite.tmp-1", "hub-2026-1-01.sqlite"];
  for (const o of others) writeFileSync(join(dir, o), "keep me");
  const gone = pruneBackups(dir);
  assert.deepEqual(gone.sort(), days.slice(0, 6).map((d) => `hub-${d}.sqlite`));
  const left = readdirSync(dir);
  for (const o of others) assert.ok(left.includes(o), `${o} is left alone`);
  assert.equal(left.filter((f) => /^hub-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).length, BACKUP_KEEP);
});

test("pruning skips a folder or link named like a backup, quietly, and still prunes the plain files", async () => {
  const { store, dbFile } = madeUp(fresh());
  try {
    const dir = backupsDir(dbFile);
    mkdirSync(dir);
    const days = Array.from({ length: 16 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
    for (const d of days) writeFileSync(join(dir, `hub-${d}.sqlite`), "x");
    mkdirSync(join(dir, "hub-2026-10-01.sqlite")); // oldest name of all: would be pruned first
    symlinkSync(join(dir, "hub-2026-11-16.sqlite"), join(dir, "hub-2026-10-02.sqlite"));
    const gone = pruneBackups(dir);
    assert.deepEqual(gone.sort(), ["hub-2026-11-01.sqlite", "hub-2026-11-02.sqlite"]);
    assert.ok(statSync(join(dir, "hub-2026-10-01.sqlite")).isDirectory(), "the folder is left");
    assert.ok(lstatSync(join(dir, "hub-2026-10-02.sqlite")).isSymbolicLink(), "the link is left");
    // A night with such a folder in the way still backs up and prunes.
    const { pruned } = await backupDatabase(store, dbFile, "2026-12-11");
    assert.deepEqual(pruned, ["hub-2026-11-03.sqlite"]);
  } finally {
    store.close();
  }
});

test("after a restart, an outage notice still open is not posted again", async () => {
  const { store, dbFile } = madeUp(fresh());
  try {
    writeFileSync(backupsDir(dbFile), "a file where the folder goes");
    await new NightlyBackup(store, { dbFile, timeZone: "UTC", log: () => {} }).tick(new Date("2026-12-11T03:00:00Z"));
    // A new hub process: its "told" mark starts empty.
    await new NightlyBackup(store, { dbFile, timeZone: "UTC", log: () => {} }).tick(new Date("2026-12-11T05:00:00Z"));
    const open = store.inbox("open", undefined, false, true).filter((i) => i.group === BACKUP_GROUP);
    assert.equal(open.length, 1, "one notice for the outage, across the restart");
  } finally {
    store.close();
  }
});

test("the nightly tick: nothing before 3:00, one backup a day from then, none while one exists", async () => {
  const { store, dbFile } = madeUp(fresh());
  const lines: string[] = [];
  try {
    const nb = new NightlyBackup(store, { dbFile, timeZone: "UTC", log: (l) => lines.push(l) });
    assert.equal(nb.tick(new Date("2026-12-11T02:59:00Z")), null, "before 3:00");
    assert.equal(existsSync(backupsDir(dbFile)), false, "nothing written");
    await nb.tick(new Date("2026-12-11T03:00:30Z"));
    assert.ok(existsSync(join(backupsDir(dbFile), "hub-2026-12-11.sqlite")));
    assert.equal(nb.tick(new Date("2026-12-11T09:00:00Z")), null, "today's is there");
    await nb.tick(new Date("2026-12-12T15:00:00Z"));
    assert.deepEqual(readdirSync(backupsDir(dbFile)).sort(), ["hub-2026-12-11.sqlite", "hub-2026-12-12.sqlite"]);
    assert.ok(lines.every((l) => l.startsWith("backup: wrote")), lines.join("\n"));
  } finally {
    store.close();
  }
});

test("a failure goes to the log every time and to the inbox once per outage; a backup that works takes the item away", async () => {
  const { store, dbFile } = madeUp(fresh());
  const lines: string[] = [];
  try {
    writeFileSync(backupsDir(dbFile), "a file where the folder goes"); // mkdir fails
    const nb = new NightlyBackup(store, { dbFile, timeZone: "UTC", log: (l) => lines.push(l) });
    await nb.tick(new Date("2026-12-11T03:00:00Z"));
    assert.equal(nb.tick(new Date("2026-12-11T03:30:00Z")), null, "waits an hour before trying again");
    await nb.tick(new Date("2026-12-11T04:01:00Z"));
    assert.equal(lines.filter((l) => l.startsWith("backup: failed")).length, 2);
    const open = store.inbox("open", undefined, false, true).filter((i) => i.group === BACKUP_GROUP);
    assert.equal(open.length, 1, "told once for the outage");
    assert.equal(open[0].kind, "information");
    assert.ok(!open[0].projectId, "no project's item");
    rmSync(backupsDir(dbFile));
    await nb.tick(new Date("2026-12-11T05:02:00Z"));
    assert.equal(store.openInformation(BACKUP_GROUP), null, "the item goes once a backup works");
    assert.ok(existsSync(join(backupsDir(dbFile), "hub-2026-12-11.sqlite")));
  } finally {
    store.close();
  }
});

/** A hub on a made-up database (never listening), as main.ts makes it: the backup is given the database file. */
function hubOn(config: Partial<typeof DEFAULTS>) {
  const { store, dbFile } = madeUp(fresh());
  const hub = createHub({ store, config: { ...DEFAULTS, ...config }, auth: () => null, timeZone: "UTC", shipSeedRepo: null, onlineCheckMs: 0, backupOf: { dbFile, log: () => {} } });
  return { store, dbFile, hub };
}

test("nightlyBackup off (the default): the hub's tick schedules nothing and writes nothing", async () => {
  assert.equal(DEFAULTS.nightlyBackup, false);
  const { store, dbFile, hub } = hubOn({});
  try {
    for (const at of ["2026-12-11T03:00:00Z", "2026-12-11T12:00:00Z", "2026-12-12T04:00:00Z", "2026-12-13T23:59:00Z"]) hub.tick(new Date(at));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(existsSync(backupsDir(dbFile)), false, "no backups folder, no file");
    assert.equal(store.openInformation(BACKUP_GROUP), null);
  } finally {
    await hub.close();
    store.close();
  }
});

test("nightlyBackup on: the hub's own tick writes the day's backup beside the database, and it restores whole", async () => {
  const { store, dbFile, hub } = hubOn({ nightlyBackup: true });
  try {
    hub.tick(new Date("2026-12-11T02:00:00Z"));
    hub.tick(new Date("2026-12-11T03:05:00Z"));
    const file = join(backupsDir(dbFile), "hub-2026-12-11.sqlite");
    for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(existsSync(file));
    await hub.close(); // waits for the backup under way
    const restored = join(fresh(), "restored.sqlite");
    const src = new DatabaseSync(file, { readOnly: true });
    await backup(src, restored);
    src.close();
    assert.deepEqual(counts(restored), counts(dbFile));
    assert.equal(integrity(restored), "ok");
  } finally {
    store.close();
  }
});

test("the config: nightlyBackup missing means off; anything but true or false refuses to start", () => {
  const dir = fresh();
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    assert.equal(loadConfig().nightlyBackup, false);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ nightlyBackup: true }));
    assert.equal(loadConfig().nightlyBackup, true);
    for (const bad of ["yes", 1, null, {}]) {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ nightlyBackup: bad }));
      assert.throws(loadConfig, /nightlyBackup must be true or false/, JSON.stringify(bad));
    }
  } finally {
    process.env.HECATE_HOME = was;
  }
});
