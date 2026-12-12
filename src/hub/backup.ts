// The nightly backup of the hub's database, run by the hub's own schedule tick (every 30 s, src/hub/main.ts), never by
// launchd. Once a local day, from BACKUP_HOUR on, SQLite's online backup API copies the live database into
// `backups/hub-YYYY-MM-DD.sqlite` beside it: written under a temporary name, then renamed, so a half-written copy never
// carries a backup's name. The newest BACKUP_KEEP backups are kept; older ones are removed by their name pattern only,
// and nothing else in the folder is touched. A failure goes to the hub log every time and, once per outage, to the
// inbox as information (nothing to answer); the next backup that works takes that item away.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { backup } from "node:sqlite";
import type { Store } from "./db.ts";

/** Nightly backups kept; older ones are removed. */
export const BACKUP_KEEP = 14;
/** The local hour from which a day's backup is made (a hub started later that day makes it at once). */
export const BACKUP_HOUR = 3;
/** After a failed backup, the next try waits this long (each tick would otherwise retry every 30 s). */
export const BACKUP_RETRY_MS = 3_600_000;
/** The inbox group of the "backups are failing" item: one open at a time, once per outage. */
export const BACKUP_GROUP = "backup:failing";
/** A nightly backup's name; the only files pruning ever removes. */
export const BACKUP_NAME = /^hub-\d{4}-\d{2}-\d{2}\.sqlite$/;

export const backupsDir = (dbFile: string): string => join(dirname(dbFile), "backups");

/** The local calendar day and hour of an instant, in a zone (default: the process's). */
function localDay(now: Date, timeZone?: string): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit" }).formatToParts(now);
  const v = (t: string) => parts.find((p) => p.type === t)!.value;
  return { day: `${v("year")}-${v("month")}-${v("day")}`, hour: Number(v("hour")) };
}

/**
 * Copies the database into `<dir>/hub-<day>.sqlite` (temp file, then rename) and prunes to the newest `keep`.
 * Throws on any failure, leaving no temp file behind.
 */
export async function backupDatabase(store: Store, dbFile: string, day: string, keep = BACKUP_KEEP): Promise<{ file: string; pruned: string[] }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`not a day: ${day}`);
  const dir = backupsDir(dbFile);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `hub-${day}.sqlite`);
  const tmp = join(dir, `.hub-${day}.sqlite.tmp-${process.pid}`);
  try {
    rmSync(tmp, { force: true });
    await backup(store.db, tmp);
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return { file, pruned: pruneBackups(dir, keep) };
}

/** Removes all but the newest `keep` files named like a nightly backup; anything else in the folder is left alone. */
export function pruneBackups(dir: string, keep = BACKUP_KEEP): string[] {
  // Plain files only: a folder, link or anything else that happens to carry a backup's name is left alone, quietly.
  const plainFile = (n: string): boolean => {
    try {
      return lstatSync(join(dir, n)).isFile();
    } catch {
      return false;
    }
  };
  const names = readdirSync(dir)
    .filter((n) => BACKUP_NAME.test(n) && plainFile(n))
    .sort()
    .reverse();
  const gone = names.slice(keep);
  for (const n of gone) rmSync(join(dir, n), { force: true });
  return gone;
}

export interface NightlyOptions {
  /** The database file being backed up (the backups folder goes beside it). */
  dbFile: string;
  /** IANA zone for the local day and hour (default: the process's). */
  timeZone?: string;
  log?: (line: string) => void;
}

/** Decides on each tick whether today's backup is due, runs at most one at a time, and reports failures. */
export class NightlyBackup {
  private running: Promise<void> | null = null;
  private failedAt = 0;
  private told = false;
  private readonly log: (line: string) => void;
  private readonly store: Store;
  private readonly o: NightlyOptions;

  constructor(store: Store, o: NightlyOptions) {
    this.store = store;
    this.o = o;
    this.log = o.log ?? ((l) => console.error(l));
  }

  /** Starts today's backup if it is due and none is running; returns its promise (null when nothing started). */
  tick(now: Date): Promise<void> | null {
    if (this.running) return null;
    const { day, hour } = localDay(now, this.o.timeZone);
    if (hour < BACKUP_HOUR) return null;
    if (this.failedAt && now.getTime() - this.failedAt < BACKUP_RETRY_MS) return null;
    if (existsSync(join(backupsDir(this.o.dbFile), `hub-${day}.sqlite`))) return null;
    this.running = this.run(day, now).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Waits for a backup under way (the hub's close). */
  async settle(): Promise<void> {
    await this.running;
  }

  private async run(day: string, now: Date): Promise<void> {
    try {
      const { file, pruned } = await backupDatabase(this.store, this.o.dbFile, day);
      this.failedAt = 0;
      this.told = false;
      this.log(`backup: wrote ${file}${pruned.length ? `, removed ${pruned.length} older` : ""}`);
      const open = this.store.openInformation(BACKUP_GROUP);
      if (open) this.store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE id = ?").run(open.id);
    } catch (e) {
      this.failedAt = now.getTime();
      const why = String((e as Error)?.message ?? e)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      this.log(`backup: failed: ${why}`);
      if (this.told) return;
      try {
        // The "told" mark is in memory only: after a restart, an item still open from before is this outage's notice.
        if (this.store.openInformation(BACKUP_GROUP)) {
          this.told = true;
          return;
        }
        this.store.addInbox({
          projectId: null,
          taskId: null,
          group: BACKUP_GROUP,
          kind: "information",
          title: "The nightly backup of Hecate's database failed",
          detail: `Hecate could not back up its database tonight. It tries again every hour.${why ? `\n\nLast error: ${why}` : ""}\n\nNothing to answer: this goes once a backup works again.`,
          options: [
            { label: "OK", text: "Got it" },
            { label: "Dismiss", text: "Dismiss this" },
          ],
          defaultLabel: "OK",
        });
        this.told = true; // only once it is kept: a failed insert is tried again by the next failure
      } catch (e2) {
        this.log(`backup: could not post the inbox item: ${String((e2 as Error)?.message ?? e2)}`);
      }
    }
  }
}
