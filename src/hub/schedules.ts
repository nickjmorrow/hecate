// Schedules: a brief the hub starts as a task on a timetable (once, daily, weekdays, weekly, every N hours). Times of
// day are the Mac's local time zone; next-run times are kept in UTC. A tick (every 30 s, and at start) starts what is
// due exactly as POST /v1/projects/:id/tasks would. It never bursts: a run missed for over 12 hours is skipped, a
// project with a task open is skipped with a note, and several missed times make one run.
import { randomUUID } from "node:crypto";
import { HttpError, type Store } from "./db.ts";
import type { Role } from "./config.ts";
import { Reply } from "./ship.ts";
import { statusOf } from "./status.ts";
import { SCHEDULE_REPEATS, TASK_ENDS, type BriefSpec, type Schedule, type ScheduleRepeat } from "../shared/types.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL, role: Role | null) => unknown) => void;
type Row = Record<string, unknown>;

/** SQLite's "database is locked" (SQLITE_BUSY, code 5), after the busy timeout ran out. */
function isBusy(e: unknown): boolean {
  return (e as { errcode?: number } | null)?.errcode === 5 || /database is locked/i.test(String((e as Error | null)?.message));
}

/** A run missed by longer than this (the hub was down) is skipped, not made up. */
export const MISSED_WINDOW_MS = 12 * 3_600_000;
const MAX_BRIEF = 20_000;

export interface ScheduleDeps {
  checkSpec: (b: unknown) => BriefSpec;
  briefText: (spec: BriefSpec) => string;
  /** A model choice checked (throws 400); undefined when none was given. */
  given: (v: unknown) => string | undefined;
  /** Refuses (400) a spec whose budget the caps no longer leave, as a new task would be. */
  checkBrief: (spec: BriefSpec, projectId: string, goalId: string | null) => void;
  clock?: () => Date;
  /** IANA time zone for times of day; default is the process's. */
  timeZone?: string;
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  brief TEXT NOT NULL,
  spec TEXT CHECK (spec IS NULL OR json_valid(spec)),
  model TEXT NOT NULL DEFAULT 'auto',
  "repeat" TEXT NOT NULL CHECK ("repeat" IN ('once','daily','weekdays','weekly','hours')),
  at TEXT,
  weekday INTEGER,
  every_hours INTEGER,
  once_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  last_task_id TEXT REFERENCES tasks(id),
  last_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS schedules_due ON schedules(next_run_at) WHERE enabled = 1 AND deleted_at IS NULL;
`;

// ---- Time ----

const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The zone's offset from UTC at an instant, in ms. */
function offsetAt(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms));
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant at which the zone's wall clock reads this date and time (a time a clock change skips moves forward). */
export function localToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): number {
  const wall = Date.UTC(y, m, d, h, min);
  const o1 = offsetAt(wall - 86_400_000, tz); // the offset before any change that day
  const o2 = offsetAt(wall + 86_400_000, tz); // and after
  const t1 = wall - o1;
  const t2 = wall - o2;
  if (o1 === o2) return t1;
  const ok = (t: number, o: number) => offsetAt(t, tz) === o;
  // A time that happens twice (clocks went back) is the first one; one that never happens (clocks went forward)
  // becomes the moment the clocks jumped, the first valid time after it.
  const valid = [ok(t1, o1) ? t1 : null, ok(t2, o2) ? t2 : null].filter((t): t is number => t !== null);
  if (valid.length) return Math.min(...valid);
  let lo = Math.min(t1, t2);
  let hi = Math.max(t1, t2);
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2000) * 1000;
    if (offsetAt(mid, tz) === o1) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Year, month (0-11) and day of the zone's calendar at an instant. */
function localDate(ms: number, tz: string): [number, number, number] {
  const d = new Date(ms + offsetAt(ms, tz));
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
}

type Timing = Pick<Schedule, "repeat" | "at" | "weekday" | "everyHours" | "onceAt">;

/** The first run after `after` (an instant, ms), as an ISO UTC string; null when there is none (a once that has passed). */
export function nextRun(s: Timing, after: number, tz: string = systemZone(), anchor?: number): string | null {
  if (s.repeat === "once") return s.onceAt && Date.parse(s.onceAt) > after ? new Date(s.onceAt).toISOString() : null;
  if (s.repeat === "hours") {
    // Steps from the anchor (the time it was due), so a late tick never moves the grid.
    const step = s.everyHours! * 3_600_000;
    const from = anchor ?? after;
    return new Date(from + (Math.floor((after - from) / step) + 1) * step).toISOString();
  }
  const [h, min] = s.at!.split(":").map(Number);
  const [y, m, d] = localDate(after, tz);
  for (let i = 0; i < 9; i++) {
    const day = new Date(Date.UTC(y, m, d + i)).getUTCDay();
    if (s.repeat === "weekdays" && (day === 0 || day === 6)) continue;
    if (s.repeat === "weekly" && day !== s.weekday) continue;
    const t = localToUtc(y, m, d + i, h, min, tz);
    if (t > after) return new Date(t).toISOString();
  }
  return null;
}

// ---- Rows ----

const END_STATE = { task_done: "done", task_failed: "failed", budget_blocked: "blocked", task_stopped: "stopped", task_capped: "capped" } as const;

const toSchedule = (store: Store, r: Row): Schedule => {
  const project = store.project(String(r.project_id));
  const lastTaskId = r.last_task_id ? String(r.last_task_id) : null;
  let lastRun: Schedule["lastRun"] = null;
  if (lastTaskId) {
    const end = store.db.prepare(`SELECT kind, at FROM events WHERE task_id = ? AND kind IN (${TASK_ENDS.map((k) => `'${k}'`).join(",")}) ORDER BY seq LIMIT 1`).get(lastTaskId) as Row | undefined;
    const state = end ? END_STATE[String(end.kind) as keyof typeof END_STATE] : store.task(lastTaskId)?.claimedAt ? "running" : "queued";
    lastRun = { taskId: lastTaskId, state, finishedAt: end ? String(end.at) : null };
  }
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    projectName: project?.name ?? "",
    brief: String(r.brief),
    spec: r.spec ? JSON.parse(String(r.spec)) : null,
    model: String(r.model),
    repeat: String(r.repeat) as ScheduleRepeat,
    at: str(r.at),
    weekday: num(r.weekday),
    everyHours: num(r.every_hours),
    onceAt: str(r.once_at),
    enabled: r.enabled === 1,
    nextRunAt: str(r.next_run_at),
    lastRunAt: str(r.last_run_at),
    lastTaskId,
    lastNote: str(r.last_note),
    lastRun,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
};

export function schedules(store: Store): Schedule[] {
  const rows = store.db.prepare("SELECT * FROM schedules WHERE deleted_at IS NULL ORDER BY created_at, rowid").all() as Row[];
  return rows.map((r) => toSchedule(store, r));
}

const live = (store: Store, id: string): Row => (store.db.prepare("SELECT * FROM schedules WHERE id = ? AND deleted_at IS NULL").get(id) as Row | undefined) ?? fail(404, "no such schedule");

/** Why a task cannot start for this project now, in words; null when it can. */
function blocked(store: Store, projectId: string): string | null {
  const project = store.project(projectId);
  if (!project) return "skipped: the project is gone";
  const status = statusOf(store, projectId)?.status;
  if (status === "archived" || status === "inactive") return `skipped: ${project.name} is ${status}`;
  if (store.openTask(projectId)) return `skipped: ${project.name} was busy`;
  return null;
}

export function scheduleRoutes(route: RouteFn, store: Store, deps: ScheduleDeps): { tick: (now?: Date) => number } {
  store.db.exec(SCHEMA);
  const clock = deps.clock ?? (() => new Date());
  const zone = () => deps.timeZone ?? systemZone();
  const stamp = () => clock().toISOString();

  /** Starts a task from the schedule, as POST /v1/projects/:id/tasks does; its queued event names the schedule. */
  const start = (r: Row) => {
    const spec: BriefSpec | null = r.spec ? JSON.parse(String(r.spec)) : null;
    const model = String(r.model) === "auto" ? undefined : String(r.model);
    return store.addTask({ projectId: String(r.project_id), brief: String(r.brief), spec, model, schedule: String(r.id) });
  };

  /**
   * Takes a due row for this tick: its next time and state are set only if it still holds the time it was found with,
   * so of two hubs sharing the file (a reload) only one gets it. True when this caller got it.
   */
  const claim = (r: Row, next: string | null, enabled: number, note: string | null, ranAt: string | null): boolean =>
    Number(
      store.db
        .prepare("UPDATE schedules SET next_run_at = ?, enabled = ?, last_note = ?, last_run_at = COALESCE(?, last_run_at), updated_at = ? WHERE id = ? AND next_run_at = ? AND enabled = 1 AND deleted_at IS NULL")
        .run(next, enabled, note, ranAt, new Date(clock().getTime()).toISOString(), String(r.id), String(r.next_run_at)).changes,
    ) === 1;

  /** Starts a task for every schedule that has come due and sets its next time. Returns how many it started. */
  const tick = (at?: Date): number => {
    const now = (at ?? clock()).getTime();
    const iso = new Date(now).toISOString();
    reconcile(now, false);
    const due = store.db.prepare("SELECT * FROM schedules WHERE enabled = 1 AND deleted_at IS NULL AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at").all(iso) as Row[];
    let started = 0;
    for (const r of due) {
      // One bad row never starves the rest: whatever goes wrong is a note, and the schedule moves on.
      try {
        if (fire(r, now, iso)) started++;
      } catch (e) {
        console.error("schedule", r.id, e);
      }
    }
    return started;
  };

  /** One due row: starts its task, or notes why not. Returns whether it started a task. */
  const fire = (r: Row, now: number, iso: string): boolean => {
    const once = r.repeat === "once";
    const late = now - Date.parse(String(r.next_run_at));
    let next: string | null = null;
    let enabled = once ? 0 : 1;
    if (!once) {
      try {
        next = nextRun(toSchedule(store, r), now, zone(), Date.parse(String(r.next_run_at)));
      } catch (e) {
        console.error("schedule", r.id, e);
        enabled = 0; // a timetable that can't be worked out would come due again on every tick
      }
    }
    // Why it can't start, in words; for a repeating schedule too long ago is a reason of its own.
    const lost = "skipped: missed while Hecate was not running";
    let why = late <= MISSED_WINDOW_MS ? blocked(store, String(r.project_id)) : once ? (blocked(store, String(r.project_id)) ?? lost) : lost;
    if (!why) {
      try {
        if (r.spec) deps.checkBrief(JSON.parse(String(r.spec)), String(r.project_id), null);
        // Claim the row and start its task in one go: if another hub took the row, nothing starts here.
        const taskId = store.tx(() => {
          if (!claim(r, next, enabled, null, iso)) return null;
          const task = start(r);
          store.db.prepare("UPDATE schedules SET last_task_id = ? WHERE id = ?").run(task.id, String(r.id));
          return task.id;
        });
        return taskId !== null;
      } catch (e) {
        // The database was busy (another hub holds the write lock): leave the row as it is for the next tick.
        if (isBusy(e)) return false;
        why = `skipped: ${e instanceof HttpError ? e.message : "something went wrong starting it"}`;
        if (!(e instanceof HttpError)) console.error("schedule", r.id, e);
      }
    }
    if (once) {
      if (late <= MISSED_WINDOW_MS) {
        // Still within its window: keep it on and try again at the next tick; the note is written once.
        if (r.last_note !== why) store.db.prepare("UPDATE schedules SET last_note = ?, updated_at = ? WHERE id = ? AND next_run_at = ?").run(why, iso, String(r.id), String(r.next_run_at));
        return false;
      }
      why = why === lost ? "missed: Hecate was not running" : `missed: ${why.replace(/^skipped: /, "")} until ${iso}`;
    }
    claim(r, next, enabled, why, null);
    return false;
  };

  /**
   * Makes the stored next times right again after a clock or time-zone change. A time far past the repeat period (and
   * a day) away is wrong and is worked out again; at hub start (`all`) every future time of a time-of-day schedule
   * is. A once schedule follows its onceAt. Times already due are left for the tick, which keeps the 12-hour rule.
   */
  const reconcile = (now: number, all: boolean): void => {
    const rows = store.db.prepare("SELECT * FROM schedules WHERE enabled = 1 AND deleted_at IS NULL").all() as Row[];
    for (const r of rows) {
      try {
        const s = toSchedule(store, r);
        const stored = r.next_run_at ? Date.parse(String(r.next_run_at)) : NaN;
        let fixed: string | null | undefined;
        if (s.repeat === "once") {
          if (s.onceAt && r.next_run_at !== s.onceAt) fixed = s.onceAt;
        } else if (!(stored <= now)) {
          const period = { daily: 1, weekdays: 3, weekly: 7, hours: (s.everyHours ?? 1) / 24 }[s.repeat] * 86_400_000;
          const timeOfDay = s.repeat !== "hours";
          if (Number.isNaN(stored) || stored > now + period + 86_400_000 || (all && timeOfDay)) {
            const fresh = nextRun(s, now, zone());
            if (fresh !== r.next_run_at) fixed = fresh;
          }
        }
        if (fixed !== undefined) store.db.prepare("UPDATE schedules SET next_run_at = ?, updated_at = ? WHERE id = ?").run(fixed, new Date(now).toISOString(), String(r.id));
      } catch (e) {
        console.error("schedule", r.id, e);
      }
    }
  };
  reconcile(clock().getTime(), true);

  /** The schedule's fields from a body laid over what it already was; every rule is checked on the result. */
  const fields = (b: any, was: Schedule | null) => {
    if (!b || typeof b !== "object") fail(400, "send a schedule as an object");
    const pick = (k: string, old: unknown) => (b[k] !== undefined ? b[k] : old);
    const projectId = pick("projectId", was?.projectId);
    if (typeof projectId !== "string" || !store.project(projectId)) return fail(404, "no such project");
    if ((!was || projectId !== was.projectId) && statusOf(store, projectId)?.status === "archived") fail(400, "that project is archived");
    // The brief: plain text or a fixed-form spec, checked as when a task is made.
    let brief: string;
    let spec: BriefSpec | null;
    if (b.spec !== undefined && b.spec !== null) {
      spec = deps.checkSpec(b.spec);
      brief = deps.briefText(spec);
    } else if (b.brief !== undefined) {
      if (typeof b.brief !== "string" || !b.brief.trim()) fail(400, "the brief needs some words");
      if (b.brief.trim().length > MAX_BRIEF) fail(400, `the brief is longer than ${MAX_BRIEF} characters`);
      spec = null;
      brief = b.brief.trim();
    } else if (was) {
      ({ brief, spec } = was);
    } else {
      return fail(400, "brief is required");
    }
    const modelIn = pick("model", was?.model ?? "auto");
    const model = modelIn === "auto" ? "auto" : (deps.given(modelIn) ?? "auto");
    const repeat = pick("repeat", was?.repeat);
    if (!SCHEDULE_REPEATS.includes(repeat)) fail(400, `repeat must be one of ${SCHEDULE_REPEATS.join(", ")}`);
    const t: Timing = { repeat, at: null, weekday: null, everyHours: null, onceAt: null };
    if (repeat === "daily" || repeat === "weekdays" || repeat === "weekly") {
      const at = pick("at", was?.at);
      if (typeof at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) fail(400, "at must be a time of day like 09:30");
      t.at = at;
    }
    if (repeat === "weekly") {
      const wd = pick("weekday", was?.weekday);
      if (!Number.isInteger(wd) || wd < 0 || wd > 6) fail(400, "weekday must be 0 (Sunday) to 6 (Saturday)");
      t.weekday = wd;
    }
    if (repeat === "hours") {
      const h = pick("everyHours", was?.everyHours);
      if (!Number.isInteger(h) || h < 1 || h > 168) fail(400, "everyHours must be a whole number from 1 to 168");
      t.everyHours = h;
    }
    if (repeat === "once") {
      const o = pick("onceAt", was?.onceAt);
      if (typeof o !== "string" || Number.isNaN(Date.parse(o))) fail(400, "onceAt must be a date and time");
      t.onceAt = new Date(o).toISOString();
    }
    // A once schedule switches itself off after it runs: making it a repeating one turns it back on unless he says not.
    const enabled = pick("enabled", was && was.repeat === "once" && repeat !== "once" ? true : (was?.enabled ?? true));
    if (typeof enabled !== "boolean") fail(400, "enabled must be true or false");
    if (repeat === "once" && enabled && Date.parse(t.onceAt!) <= clock().getTime()) fail(400, "onceAt must be in the future");
    const timingChanged = !was || enabled !== was.enabled || (["repeat", "at", "weekday", "everyHours", "onceAt"] as const).some((k) => t[k] !== was[k]);
    return { projectId, brief, spec, model, t, enabled, timingChanged };
  };

  const save = (id: string, f: ReturnType<typeof fields>, was: Schedule | null) => {
    const now = stamp();
    const next = !f.enabled ? null : f.timingChanged || !was?.nextRunAt ? nextRun(f.t, clock().getTime(), zone()) : was.nextRunAt;
    const v = [f.projectId, f.brief, f.spec ? JSON.stringify(f.spec) : null, f.model, f.t.repeat, f.t.at, f.t.weekday, f.t.everyHours, f.t.onceAt, f.enabled ? 1 : 0, next];
    if (was) {
      store.db.prepare(`UPDATE schedules SET project_id = ?, brief = ?, spec = ?, model = ?, "repeat" = ?, at = ?, weekday = ?, every_hours = ?, once_at = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?`).run(...(v as any[]), now, id);
    } else {
      store.db.prepare(`INSERT INTO schedules (project_id, brief, spec, model, "repeat", at, weekday, every_hours, once_at, enabled, next_run_at, created_at, updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...(v as any[]), now, now, id);
    }
    return toSchedule(store, live(store, id));
  };

  route("GET", "/v1/schedules", ["app", "runner"], () => ({ schedules: schedules(store) }));
  route("POST", "/v1/schedules", ["app"], (_r, b) => new Reply(201, save(randomUUID(), fields(b, null), null)));
  route("PUT", "/v1/schedules/:id", ["app"], (_r, b, p) => {
    const was = toSchedule(store, live(store, p.id));
    return save(p.id, fields(b, was), was);
  });
  // Run now: starts a task at once; the timetable is not moved.
  route("POST", "/v1/schedules/:id/run", ["app"], (_r, _b, p) => {
    const r = live(store, p.id);
    const why = blocked(store, String(r.project_id));
    if (why) fail(409, why.replace(/^skipped: /, "Not started: "));
    if (r.spec) deps.checkBrief(JSON.parse(String(r.spec)), String(r.project_id), null);
    const task = start(r);
    store.db.prepare("UPDATE schedules SET last_run_at = ?, last_task_id = ?, last_note = NULL, updated_at = ? WHERE id = ?").run(stamp(), task.id, stamp(), p.id);
    return new Reply(201, { task, schedule: toSchedule(store, live(store, p.id)) });
  });
  route("DELETE", "/v1/schedules/:id", ["app"], (_r, _b, p) => {
    live(store, p.id);
    store.db.prepare("UPDATE schedules SET deleted_at = ?, enabled = 0, next_run_at = NULL WHERE id = ?").run(stamp(), p.id);
    return { ok: true };
  });

  return { tick };
}
