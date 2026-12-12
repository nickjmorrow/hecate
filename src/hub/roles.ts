// Standing roles: the lead engineer and the product manager are one mechanism with two briefs. A role looks at one
// project at a time, read-only, at one commit, and files at most three ideas. An idea is only data: the hub checks every
// piece of its evidence itself, he alone approves or dismisses it, and an approved one becomes a Next card (src/hub/
// nownext.ts) whose Start text the hub writes from the idea's title. No route accepts instructions from an idea, and
// nothing here makes a task, an inbox item or a push by itself.
//
// The nightly due check (rides the 30 s tick, like src/hub/backup.ts) is OFF unless `roleRuns` is true in the config: with
// it off nothing is ever queued by the clock. A tap on "run now" always works. The runner part that picks a queued run up
// is not here.
//
// Money: a run holds ROLE_RUN_CAP_USD in role_runs.held_usd, apart from tasks' holds (db.holds). Task budgets (budgetFor,
// orchestratorBudget) subtract the open holds on the monthly line only (roleHeldUsd), so tasks and roles together never pass
// the month's cap; the per-task, project and goal lines never see them. The role's side checks that at least 40% of the
// month's cap is left, that its own week ($5 each, API spend only) is not used up, and that the project's own budget has
// room. A run open longer than RUN_OPEN_MS fails by itself and releases its hold.
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { HttpError, type Store } from "./db.ts";
import type { Config, Role } from "./config.ts";
import { monthStart } from "./board.ts";
import { onlyKeys, checkStepName } from "./plans.ts";
import { normalise } from "./nownext.ts";
import { RESTING, statusOf } from "./status.ts";
import { EVENT_KINDS, IDEA_SIZES, ROLE_NAMES, TASK_ENDS, type IdeaEvidence, type IdeaSize, type RoleName } from "../shared/types.ts";

type Row = Record<string, unknown>;
type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL, role: Role | null) => unknown) => void;

/** The most one run may spend (and holds while it is open). */
export const ROLE_RUN_CAP_USD = 1.5;
/** The most one role may spend in a week, API money only; each role has its own. */
export const ROLE_WEEKLY_CAP_USD = 5;
/** A run starts only while at least this share of the month's cap is left. */
export const ROLE_MONTH_FLOOR = 0.4;
/** The nightly window, local hours: from 01:00 up to (not including) 06:00. */
export const WINDOW_FROM = 1;
export const WINDOW_TO = 6;
/** Nothing is queued by the clock when Ideas has not been opened for this long. */
export const AWAY_DAYS = 14;
/** A project unchanged since its last look is looked at again only after this long. */
export const LOOKED_DAYS = 21;
/** At most this many ideas in one run, this many new ones in a week (all projects, both roles), and this many undecided in a project. */
export const IDEAS_PER_RUN = 3;
export const IDEAS_PER_WEEK = 5;
export const UNDECIDED_MAX = 3;
/** An idea he has not answered expires after this long, silently. */
export const IDEA_EXPIRES_DAYS = 21;
/** A run queued or running for longer than this fails by itself, and releases its hold. Longer than the runner's own
 * 30-minute limit on a run (ROLE_RUN_LIMIT_MS in src/runner/roles.ts), so the hub never fails a run that is still in time. */
export const RUN_OPEN_MS = 45 * 60_000;
/** A dismissed idea's code evidence also covers the lines this far either side of it. */
export const DISMISSED_LINES = 10;
/** A run the runner claimed and never finished is closed as failed after this long. */
export const ROLE_RUN_STALE_MS = 2 * 3_600_000;
/** Evidence per idea, and the largest file the hub reads to check a line. */
const EVIDENCE_MAX = 6;
const BLOB_MAX = 4_000_000;
const DAY = 86_400_000;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};
const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isRole = (v: unknown): v is RoleName => typeof v === "string" && (ROLE_NAMES as readonly string[]).includes(v);

// ---- git, read by the hub itself ----

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

/** A project's HEAD commit, read by the hub; null when it can't be read (never a guess). */
export function gitHead(path: string): string | null {
  try {
    const out = execFileSync("git", ["-C", path, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], env: GIT_ENV }).trim();
    return COMMIT.test(out) ? out : null;
  } catch {
    return null;
  }
}

/** The lines of a file as committed (`git cat-file blob <commit>:<file>`), or null: no such file there, a folder, binary, too big, or git failed. */
function blobLines(path: string, commit: string, file: string): number | null {
  try {
    const out = execFileSync("git", ["-C", path, "cat-file", "blob", `${commit}:${file}`], { encoding: "buffer", timeout: 10_000, maxBuffer: BLOB_MAX, stdio: ["ignore", "pipe", "ignore"], env: GIT_ENV });
    if (out.includes(0)) return null; // a binary file has no lines to cite
    const parts = out.toString("utf8").split("\n");
    return out.length && out[out.length - 1] === 0x0a ? parts.length - 1 : parts.length;
  } catch {
    return null;
  }
}

// ---- time ----

const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The local calendar day and hour of an instant, in a zone. */
function localDay(now: Date, timeZone: string): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit" }).formatToParts(now);
  const v = (t: string) => parts.find((p) => p.type === t)!.value;
  return { day: `${v("year")}-${v("month")}-${v("day")}`, hour: Number(v("hour")) };
}

const weekAgo = (now: Date) => new Date(now.getTime() - 7 * DAY).toISOString();

// ---- rotation, idle, money ----

/** A project the roles may look at: not paused, inactive or archived. */
function active(store: Store, projectId: string): boolean {
  const s = statusOf(store, projectId)?.status;
  return s === undefined || !(s === "paused" || RESTING.includes(s));
}

/**
 * The project this role should look at next, or null. Active projects only; one with a queued or running run of this
 * role is left out. A project whose HEAD moved since the role's last finished look comes first, then the oldest look.
 * One whose HEAD has not moved and was looked at in the last LOOKED_DAYS is skipped. A project the hub cannot read the
 * HEAD of is skipped (never guessed).
 */
export function pickProject(store: Store, role: RoleName, now: Date, allowed: (projectId: string) => boolean = () => true): { projectId: string; commit: string } | null {
  const found: { projectId: string; commit: string; moved: boolean; at: number }[] = [];
  for (const p of store.projects()) {
    if (!active(store, p.id) || !allowed(p.id)) continue;
    if (store.db.prepare("SELECT 1 FROM role_runs WHERE project_id = ? AND role = ? AND status IN ('queued','running')").get(p.id, role)) continue;
    const head = gitHead(p.path);
    if (!head) continue;
    const last = store.db.prepare("SELECT commit_sha, COALESCE(ended_at, created_at) AS at FROM role_runs WHERE project_id = ? AND role = ? AND status = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(p.id, role) as Row | undefined;
    const at = last ? Date.parse(String(last.at)) : 0;
    const moved = !last || last.commit_sha !== head;
    if (!moved && Number.isFinite(at) && now.getTime() - at < LOOKED_DAYS * DAY) continue;
    found.push({ projectId: p.id, commit: head, moved, at: Number.isFinite(at) ? at : 0 });
  }
  found.sort((a, b) => Number(b.moved) - Number(a.moved) || a.at - b.at);
  return found[0] ? { projectId: found[0].projectId, commit: found[0].commit } : null;
}

/** Why the hub is not idle (in words), or null when it is: a held task, an orchestrator in a turn, or a ship under way. */
function busy(store: Store): string | null {
  if (store.db.prepare(`SELECT 1 FROM tasks t WHERE t.claimed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends})) LIMIT 1`).get()) return "a task is running";
  if (store.orchestratorRunning() || store.db.prepare("SELECT 1 FROM orchestrator WHERE key LIKE 's:%:running' AND value = '1' LIMIT 1").get()) return "an orchestrator is in a turn";
  if (store.db.prepare("SELECT 1 FROM ships WHERE state IN ('queued','running') LIMIT 1").get()) return "a ship is under way";
  return null;
}

/** What open role runs hold now: tasks' monthly line subtracts it (src/hub/server.ts), no other line does. */
export function roleHeldUsd(store: Store): number {
  return Number((store.db.prepare("SELECT COALESCE(SUM(held_usd), 0) AS n FROM role_runs WHERE status IN ('queued','running')").get() as Row).n);
}

/** Why the project's own budget has no room for a run's hold, or null (no budget set: no limit). */
function projectWhy(store: Store, projectId: string): string | null {
  const budget = store.project(projectId)?.budgetUsd;
  if (budget == null) return null;
  const taskHeld = store.holds().filter((h) => h.projectId === projectId).reduce((a, h) => a + h.usd, 0);
  const roleHeld = Number((store.db.prepare("SELECT COALESCE(SUM(held_usd), 0) AS n FROM role_runs WHERE project_id = ? AND status IN ('queued','running')").get(projectId) as Row).n);
  return budget - store.spent({ projectId }) - taskHeld - roleHeld < ROLE_RUN_CAP_USD - 1e-9 ? "the project's own budget has no room for it" : null;
}

/** Why a run of this role may not start for money's sake, or null. */
function moneyWhy(store: Store, config: Config, role: RoleName, now: Date): string | null {
  const taskHeld = store.holds().reduce((a, h) => a + h.usd, 0);
  const roleHeld = roleHeldUsd(store);
  const left = config.monthlyCapUsd - store.spent({ since: monthStart(now) }) - taskHeld - roleHeld;
  if (left < config.monthlyCapUsd * ROLE_MONTH_FLOOR) return "less than 40% of this month's cap is left";
  const week = store.db
    .prepare("SELECT COALESCE(SUM(CASE WHEN paid_by = 'api' THEN spent_usd ELSE 0 END), 0) + COALESCE(SUM(held_usd), 0) AS n FROM role_runs WHERE role = ? AND created_at >= ?")
    .get(role, weekAgo(now)) as Row;
  if (Number(week.n) + ROLE_RUN_CAP_USD > ROLE_WEEKLY_CAP_USD + 1e-9) return `the ${role === "pm" ? "product manager" : "engineer"}'s week is used up`;
  return null;
}

/** Ideas has not been opened for AWAY_DAYS (counted from the first time the switch was seen on, if never). */
function away(store: Store, now: Date): boolean {
  const since = Date.parse(store.setting("rolesSince") ?? "");
  if (!Number.isFinite(since)) return false;
  const opened = Date.parse(store.setting("ideasOpenedAt") ?? "");
  const base = Math.max(since, Number.isFinite(opened) ? opened : 0);
  return now.getTime() - base > AWAY_DAYS * DAY;
}

// ---- ideas: checking what a run files ----

// Control, format (zero-width, bidi, byte-order mark) and line or paragraph separator characters; a newline and a tab are plain.
const BAD_CHAR = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const hasBadChar = (v: string): boolean => BAD_CHAR.test(v.replace(/[\n\t]/g, ""));

/** A longer piece of text (an idea's why, a run's note): plain, no control or invisible characters, within a length. */
function plainText(v: unknown, what: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) return fail(400, `${what} must be text`);
  if ([...v].length > max) fail(400, `${what} is at most ${max} characters`);
  if (hasBadChar(v) || v.normalize("NFC") !== v) fail(400, `${what} is plain text: nothing invisible or control`);
  return v;
}

/** A path inside the repository, written as git writes it: never a way up, an absolute path, a flag or a pattern. */
export function repoPath(v: unknown): string {
  if (typeof v !== "string" || !v || v.length > 300) return fail(400, "evidence names a file in the project");
  if (v.normalize("NFC") !== v || hasBadChar(v) || v.includes("\\") || v.startsWith("/") || v.startsWith("-") || v.endsWith("/")) fail(400, "evidence names a file in the project, as git writes its path");
  if (v.split("/").some((s) => s === "" || s === "." || s === "..")) fail(400, "evidence names a file in the project, as git writes its path");
  return v;
}

/** One piece of evidence, checked against the run's commit and the project's history. Anything that cannot be checked is refused. */
function checkEvidence(store: Store, run: { projectId: string; commit: string; path: string }, v: unknown): IdeaEvidence {
  if (!plainObject(v)) return fail(400, "each piece of evidence is an object");
  if (v.kind === "code") {
    onlyKeys(v, ["kind", "file", "line"], "code evidence");
    const file = repoPath(v.file);
    if (!Number.isSafeInteger(v.line) || (v.line as number) < 1) return fail(400, "code evidence names a line, counted from 1");
    const lines = blobLines(run.path, run.commit, file);
    if (lines === null) return fail(400, `evidence names ${file}, which is not a text file at the run's commit`);
    if ((v.line as number) > lines) return fail(400, `evidence names ${file} line ${v.line}, but the file has ${lines} lines at the run's commit`);
    return { kind: "code", file, line: v.line as number };
  }
  if (v.kind === "history") {
    onlyKeys(v, ["kind", "seq", "eventKind"], "history evidence");
    if (!Number.isSafeInteger(v.seq) || (v.seq as number) < 1) return fail(400, "history evidence names an event by its number");
    if (typeof v.eventKind !== "string" || !(EVENT_KINDS as readonly string[]).includes(v.eventKind)) return fail(400, "history evidence names the kind of the event");
    if (!store.db.prepare("SELECT 1 FROM events WHERE seq = ? AND project_id = ? AND kind = ?").get(v.seq as number, run.projectId, v.eventKind)) return fail(400, "history evidence names an event that is not in this project's history");
    return { kind: "history", seq: v.seq as number, eventKind: v.eventKind };
  }
  if (v.kind === "web") {
    onlyKeys(v, ["kind", "url"], "web evidence");
    if (typeof v.url !== "string" || v.url.length > 500 || hasBadChar(v.url)) return fail(400, "web evidence names an address");
    let u: URL;
    try {
      u = new URL(v.url);
    } catch {
      return fail(400, "web evidence names an address");
    }
    if (u.protocol !== "https:" || u.username || u.password || !u.hostname.includes(".")) return fail(400, "web evidence names an https address, without a login in it");
    return { kind: "web", url: u.href };
  }
  return fail(400, "evidence is code, history or web");
}

/** The hub's own fingerprint of an idea: its project and evidence, never its wording or which role found it. */
export function fingerprintOf(projectId: string, evidence: IdeaEvidence[]): string {
  const keys = [...new Set(evidence.map((e) => (e.kind === "code" ? `code:${e.file}:${e.line}` : e.kind === "history" ? `history:${e.seq}` : `web:${e.url}`)))].sort();
  return createHash("sha256").update(JSON.stringify([projectId, keys])).digest("hex");
}

/**
 * Where the work on an approved idea stands, from the tasks tied to it (tasks.idea_id): "done" when one of them ended
 * done, "in_work" when one is still going (queued, running or waiting), otherwise "none" (never started, or every task
 * it had ended without finishing, so it may be started again).
 */
function workOf(store: Store, ideaId: string): "none" | "in_work" | "done" {
  const rows = store.db.prepare("SELECT id FROM tasks WHERE idea_id = ?").all(ideaId) as Row[];
  let going = false;
  for (const t of rows) {
    const ended = store.db.prepare(`SELECT kind FROM events WHERE task_id = ? AND kind IN (${ends}) ORDER BY seq DESC LIMIT 1`).get(String(t.id)) as Row | undefined;
    if (!ended) going = true;
    else if (ended.kind === "task_done") return "done";
  }
  return going ? "in_work" : "none";
}

/** An idea's stored form, for the apps. */
function ideaView(store: Store, r: Row) {
  return {
    id: String(r.id),
    role: r.role as RoleName,
    projectId: String(r.project_id),
    project: store.project(String(r.project_id))?.name ?? null,
    runId: String(r.run_id),
    title: String(r.title),
    why: String(r.why),
    evidence: JSON.parse(String(r.evidence)) as IdeaEvidence[],
    size: r.size as IdeaSize,
    state: r.state,
    work: r.state === "approved" ? workOf(store, String(r.id)) : "none",
    createdAt: String(r.created_at),
    decidedAt: r.decided_at == null ? null : String(r.decided_at),
  };
}

/**
 * When a task is made for a request that is an approved idea he started (a Next card of kind idea), ties the task to the
 * idea. Only the hub's own start message names an idea, only one that is still approved and in the task's own project
 * counts, and anything that errors links nothing.
 */
export function linkIdea(store: Store, taskId: string, requestId: unknown): void {
  try {
    if (typeof requestId !== "string") return;
    const m = store.db.prepare("SELECT suggestion FROM chat WHERE id = ? AND sender = 'suggestion'").get(requestId) as Row | undefined;
    if (!m) return;
    const card = JSON.parse(String(m.suggestion)) as { kind?: unknown; ideaId?: unknown };
    if (card.kind !== "idea" || typeof card.ideaId !== "string" || !ID.test(card.ideaId)) return;
    store.db
      .prepare("UPDATE tasks SET idea_id = ? WHERE id = ? AND idea_id IS NULL AND EXISTS (SELECT 1 FROM ideas i WHERE i.id = ? AND i.state = 'approved' AND i.project_id = tasks.project_id)")
      .run(card.ideaId, taskId, card.ideaId);
  } catch {
    // Fail closed: not linked.
  }
}

/**
 * Whether an idea is one he already dismissed in this project: the same fingerprint or title, or any shared evidence
 * with a dismissed idea: code in the same file within DISMISSED_LINES lines, the same event, the same address. Matching
 * on shared evidence (not on all of it) means new wording, a line that moved, or one more piece of evidence does not
 * make a dismissed idea new; matching on the title catches the same words about evidence elsewhere.
 */
function dismissedBefore(store: Store, projectId: string, i: { fingerprint: string; norm: string; evidence: IdeaEvidence[] }): boolean {
  if (store.db.prepare("SELECT 1 FROM idea_dismissed WHERE project_id = ? AND (fingerprint = ? OR norm = ?)").get(projectId, i.fingerprint, i.norm)) return true;
  const rows = store.db.prepare("SELECT evidence FROM ideas WHERE project_id = ? AND state = 'dismissed'").all(projectId) as Row[];
  return rows.some((r) => {
    let old: IdeaEvidence[];
    try {
      old = JSON.parse(String(r.evidence)) as IdeaEvidence[];
    } catch {
      return true; // can't read what was dismissed: treat it as matching, never as new
    }
    return old.some((o) =>
      i.evidence.some((n) =>
        o.kind === "code" ? n.kind === "code" && n.file === o.file && Math.abs(n.line - o.line) <= DISMISSED_LINES : o.kind === "history" ? n.kind === "history" && n.seq === o.seq : n.kind === "web" && n.url === o.url,
      ),
    );
  });
}

export interface RoleDeps {
  clock?: () => Date;
  /** IANA zone for the nightly window; default is the process's. */
  timeZone?: string;
}

export function roleRoutes(route: RouteFn, store: Store, config: Config, deps: RoleDeps = {}): { tick: (now?: Date) => number; expire: (now?: Date) => number } {
  const clock = deps.clock ?? (() => new Date());
  const zone = () => deps.timeZone ?? systemZone();
  const empty = (b: unknown) => {
    if (!plainObject(b) || Object.keys(b).length) fail(400, "this takes no body: Hecate works it out itself");
  };

  /** New ideas he has not answered for IDEA_EXPIRES_DAYS become expired, silently. */
  const expire = (at?: Date): number => {
    const now = at ?? clock();
    const cut = new Date(now.getTime() - IDEA_EXPIRES_DAYS * DAY).toISOString();
    return Number(store.db.prepare("UPDATE ideas SET state = 'expired', decided_at = ? WHERE state = 'new' AND created_at <= ?").run(now.toISOString(), cut).changes);
  };

  /** A run open (queued since, or running since) longer than RUN_OPEN_MS fails by itself and releases its hold. */
  const failStale = (at?: Date): number => {
    const now = at ?? clock();
    const cut = new Date(now.getTime() - RUN_OPEN_MS).toISOString();
    return Number(
      store.db
        .prepare("UPDATE role_runs SET status = 'failed', held_usd = 0, ended_at = ?, note = 'timed out: no findings in 45 minutes' WHERE status IN ('queued','running') AND COALESCE(started_at, created_at) <= ?")
        .run(now.toISOString(), cut).changes,
    );
  };

  /** Closes an open run as failed with what the runner said it spent, and records that spend as a role cost. */
  const closeFailed = (runId: string, projectId: string, spent: number, paidBy: "api" | "plan", why: string, now: Date) => {
    store.tx(() => {
      const r = store.db
        .prepare("UPDATE role_runs SET status = 'failed', ended_at = ?, held_usd = 0, spent_usd = ?, paid_by = ?, note = ? WHERE id = ? AND status IN ('queued','running')")
        .run(now.toISOString(), spent, paidBy, `refused: ${why}`.slice(0, 2000), runId);
      if (Number(r.changes) === 1 && spent > 0) store.addCost({ projectId, role: "role", usd: spent, paidBy });
    });
  };

  /** Queues a run: the hub read the project's HEAD itself and holds the run's money. Throws 409 when one is already open. */
  const queue = (role: RoleName, projectId: string, via: "nightly" | "manual", now: Date, commit: string): string => {
    const id = randomUUID();
    try {
      store.db
        .prepare("INSERT INTO role_runs (id, role, project_id, commit_sha, status, via, created_at, held_usd) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)")
        .run(id, role, projectId, commit, via, now.toISOString(), ROLE_RUN_CAP_USD);
    } catch (e) {
      if (/UNIQUE/i.test(String((e as Error)?.message))) return fail(409, "that role already has a run waiting or running there");
      throw e;
    }
    return id;
  };

  const tick = (at?: Date): number => {
    const now = at ?? clock();
    expire(now);
    failStale(now);
    // Off unless he turned roleRuns on: with it off the clock never queues anything, and does not even start counting.
    if (config.roleRuns !== true) return 0;
    if (!store.setting("rolesSince")) store.setSetting("rolesSince", now.toISOString());
    const { day, hour } = localDay(now, zone());
    if (hour < WINDOW_FROM || hour >= WINDOW_TO) return 0;
    if (busy(store) || away(store, now)) return 0;
    // One run at a time, and each role at most once a night.
    if (store.db.prepare("SELECT 1 FROM role_runs WHERE status IN ('queued','running') LIMIT 1").get()) return 0;
    for (const role of ROLE_NAMES) {
      const last = store.db.prepare("SELECT created_at FROM role_runs WHERE role = ? AND via = 'nightly' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(role) as Row | undefined;
      if (last && localDay(new Date(String(last.created_at)), zone()).day === day) continue;
      if (moneyWhy(store, config, role, now)) continue;
      const pick = pickProject(store, role, now, (id) => projectWhy(store, id) === null);
      if (!pick) continue;
      store.tx(() => queue(role, pick.projectId, "nightly", now, pick.commit));
      return 1;
    }
    return 0;
  };

  route("GET", "/v1/ideas", ["app"], () => {
    const now = clock();
    expire(now);
    failStale(now);
    store.setSetting("ideasOpenedAt", now.toISOString());
    const rows = store.db.prepare("SELECT * FROM ideas WHERE state IN ('new','approved') OR created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 200").all(new Date(now.getTime() - 60 * DAY).toISOString()) as Row[];
    return { ideas: rows.map((r) => ideaView(store, r)), paused: away(store, now) };
  });

  route("POST", "/v1/ideas/:id/approve", ["app"], (_r, b, p) => {
    empty(b);
    const now = clock();
    expire(now);
    if (!ID.test(p.id)) fail(409, "that idea isn't waiting for an answer");
    return store.tx(() => {
      const r = store.db.prepare("UPDATE ideas SET state = 'approved', decided_at = ? WHERE id = ? AND state = 'new'").run(now.toISOString(), p.id);
      if (Number(r.changes) !== 1) fail(409, "that idea isn't waiting for an answer");
      return { ok: true, key: `idea:${p.id}` };
    });
  });

  route("POST", "/v1/ideas/:id/dismiss", ["app"], (_r, b, p) => {
    empty(b);
    const now = clock();
    expire(now);
    if (!ID.test(p.id)) fail(409, "that idea isn't waiting for an answer");
    return store.tx(() => {
      const idea = store.db.prepare("SELECT project_id, fingerprint, norm FROM ideas WHERE id = ? AND state = 'new'").get(p.id) as Row | undefined;
      if (!idea) return fail(409, "that idea isn't waiting for an answer");
      store.db.prepare("UPDATE ideas SET state = 'dismissed', decided_at = ? WHERE id = ? AND state = 'new'").run(now.toISOString(), p.id);
      store.db.prepare("INSERT INTO idea_dismissed (project_id, fingerprint, norm, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(String(idea.project_id), String(idea.fingerprint), String(idea.norm), now.toISOString());
      return { ok: true };
    });
  });

  route("POST", "/v1/projects/:id/roles/:role/run-now", ["app"], (_r, b, p) => {
    const project = store.project(p.id);
    if (!project) return fail(404, "no such project");
    empty(b);
    if (!isRole(p.role)) return fail(400, `the role is one of ${ROLE_NAMES.join(", ")}`);
    const role: RoleName = p.role;
    const now = clock();
    failStale(now);
    const status = statusOf(store, p.id)?.status;
    if (status && RESTING.includes(status)) fail(409, "that project is set aside");
    const why = moneyWhy(store, config, role, now) ?? projectWhy(store, p.id);
    if (why) fail(409, `not now: ${why}`);
    const commit = gitHead(project.path);
    if (!commit) return fail(409, "the project's git history can't be read");
    return store.tx(() => ({ runId: queue(role, p.id, "manual", now, commit), status: "queued" }));
  });

  // The runner picks up a queued run (oldest first), as it claims a task: the run becomes 'running' and keeps its hold, and
  // the answer is only what it needs to look (the hub read the commit itself). A run still 'running' after
  // ROLE_RUN_STALE_MS is the runner's that went away: it is closed as failed here, so it can't block its project for ever.
  route("POST", "/v1/roles/runs/claim", ["runner"], (_r, b) => {
    empty(b);
    const now = clock();
    return store.tx(() => {
      store.db
        .prepare("UPDATE role_runs SET status = 'failed', ended_at = ?, held_usd = 0, note = 'the runner went away before it finished' WHERE status = 'running' AND started_at <= ?")
        .run(now.toISOString(), new Date(now.getTime() - ROLE_RUN_STALE_MS).toISOString());
      const r = store.db.prepare("SELECT id, role, project_id, commit_sha, held_usd FROM role_runs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1").get() as Row | undefined;
      if (!r || typeof r.commit_sha !== "string") return { run: null };
      if (Number(store.db.prepare("UPDATE role_runs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").run(now.toISOString(), String(r.id)).changes) !== 1) return { run: null };
      // The ideas still open in the project (titles and the lines they point at), so the session is told what not to repeat.
      const open = (store.db.prepare("SELECT title, evidence FROM ideas WHERE project_id = ? AND state IN ('new','approved') ORDER BY created_at DESC, rowid DESC LIMIT 10").all(String(r.project_id)) as Row[]).map((i) => {
        let at: string[] = [];
        try {
          at = (JSON.parse(String(i.evidence)) as IdeaEvidence[]).flatMap((e) => (e.kind === "code" ? [`${e.file}:${e.line}`] : []));
        } catch {
          // titles alone
        }
        return { title: String(i.title), at };
      });
      return { run: { id: String(r.id), role: r.role as RoleName, projectId: String(r.project_id), commit: r.commit_sha, capUsd: Number(r.held_usd), openIdeas: open } };
    });
  });

  // The runner could not finish a run (the session gave nothing usable, the filing was refused, it ran out its cap): closed as
  // failed, its hold let go, what it spent recorded. Nothing is filed.
  route("POST", "/v1/roles/runs/:id/fail", ["runner"], (_r, b, p) => {
    if (!ID.test(p.id)) return fail(409, "no such run is open");
    if (!plainObject(b)) return fail(400, "this takes an object");
    onlyKeys(b, ["note", "spentUsd", "paidBy"], "a failed run");
    const note = plainText(b.note, "the note", 2000);
    if (b.spentUsd !== undefined && !(typeof b.spentUsd === "number" && Number.isFinite(b.spentUsd) && b.spentUsd >= 0 && b.spentUsd <= 1000)) fail(400, "spentUsd is a number of dollars, 0 or more");
    if (b.paidBy !== undefined && b.paidBy !== "api" && b.paidBy !== "plan") fail(400, "paidBy is api or plan");
    return store.tx(() => {
      const run = store.db.prepare("SELECT project_id, status, note, spent_usd FROM role_runs WHERE id = ?").get(p.id) as Row | undefined;
      const spent = typeof b.spentUsd === "number" ? b.spentUsd : 0;
      const paidBy = b.paidBy === "plan" ? "plan" : "api";
      // A run the hub's own sweep already failed (it timed out) still takes the spend the runner reports, once, and nothing else.
      if (run && run.status === "failed" && String(run.note ?? "").startsWith("timed out:") && Number(run.spent_usd) === 0 && spent > 0) {
        store.db.prepare("UPDATE role_runs SET spent_usd = ?, paid_by = ? WHERE id = ?").run(spent, paidBy, p.id);
        store.addCost({ projectId: String(run.project_id), role: "role", usd: spent, paidBy });
        return { ok: true };
      }
      if (!run || (run.status !== "queued" && run.status !== "running")) return fail(409, "no such run is open");
      store.db.prepare("UPDATE role_runs SET status = 'failed', ended_at = ?, held_usd = 0, spent_usd = ?, paid_by = ?, note = ? WHERE id = ?").run(clock().toISOString(), spent, paidBy, note, p.id);
      if (spent > 0) store.addCost({ projectId: String(run.project_id), role: "role", usd: spent, paidBy });
      return { ok: true };
    });
  });

  route("POST", "/v1/roles/runs/:id/findings", ["runner"], (_r, b, p) => {
    if (!ID.test(p.id)) return fail(409, "no such run is open");
    const run = store.db.prepare("SELECT * FROM role_runs WHERE id = ? AND status IN ('queued','running')").get(p.id) as Row | undefined;
    if (!run) return fail(409, "no such run is open");
    // A refused filing still closes the run: what the runner says it spent is recorded, the run fails and its hold is
    // released, so one bad filing can't leave a run open that blocks every later one.
    const said = plainObject(b) ? b : {};
    const spentSaid = typeof said.spentUsd === "number" && Number.isFinite(said.spentUsd) && said.spentUsd >= 0 && said.spentUsd <= 1000 ? said.spentUsd : 0;
    try {
      return fileFindings(run, b, p.id);
    } catch (e) {
      if (e instanceof HttpError) closeFailed(p.id, String(run.project_id), spentSaid, said.paidBy === "plan" ? "plan" : "api", e.message, clock());
      throw e;
    }
  });

  const fileFindings = (run: Row, b: any, runId: string) => {
    const p = { id: runId };
    if (!plainObject(b)) return fail(400, "findings are an object");
    onlyKeys(b, ["projectId", "commit", "ideas", "spentUsd", "paidBy", "note"], "findings");
    const projectId = String(run.project_id);
    const role = run.role as RoleName;
    if (typeof b.projectId !== "string" || b.projectId !== projectId) fail(409, "those findings are for another project than the run's");
    if (typeof b.commit !== "string" || !COMMIT.test(b.commit)) fail(400, "the commit is a full commit id");
    if (b.commit !== run.commit_sha) fail(409, "those findings are for another commit than the run's");
    if (b.spentUsd !== undefined && !(typeof b.spentUsd === "number" && Number.isFinite(b.spentUsd) && b.spentUsd >= 0 && b.spentUsd <= 1000)) fail(400, "spentUsd is a number of dollars, 0 or more");
    if (b.paidBy !== undefined && b.paidBy !== "api" && b.paidBy !== "plan") fail(400, "paidBy is api or plan");
    const note = b.note === undefined ? null : plainText(b.note, "the note", 2000);
    if (!Array.isArray(b.ideas) || b.ideas.length > IDEAS_PER_RUN) return fail(400, `a run files at most ${IDEAS_PER_RUN} ideas`);
    const project = store.project(projectId);
    if (!project) return fail(409, "the run's project is gone");

    // Every idea is checked, evidence and all, before anything is written; one failure refuses the whole filing.
    const where = { projectId, commit: String(run.commit_sha), path: project.path };
    const seen = new Set<string>();
    let ideas = b.ideas.map((raw: unknown) => {
      if (!plainObject(raw)) return fail(400, "each idea is an object");
      onlyKeys(raw, ["title", "why", "evidence", "size"], "an idea");
      const title = checkStepName(raw.title);
      const why = plainText(raw.why, "why", 2000);
      if (typeof raw.size !== "string" || !(IDEA_SIZES as readonly string[]).includes(raw.size)) fail(400, `size is one of ${IDEA_SIZES.join(", ")}`);
      if (!Array.isArray(raw.evidence) || raw.evidence.length < 1 || raw.evidence.length > EVIDENCE_MAX) return fail(400, `an idea carries 1 to ${EVIDENCE_MAX} pieces of evidence`);
      const evidence = raw.evidence.map((e: unknown) => checkEvidence(store, where, e));
      if (raw.size === "L" && evidence.every((e) => e.kind === "web")) fail(400, "web evidence alone can't carry a large idea");
      const fingerprint = fingerprintOf(projectId, evidence);
      const norm = normalise(title);
      if (seen.has(fingerprint) || seen.has(norm)) fail(400, "two ideas in one run say the same thing");
      seen.add(fingerprint);
      seen.add(norm);
      return { title, why, size: raw.size as IdeaSize, evidence, fingerprint, norm };
    });

    return store.tx(() => {
      const now = clock();
      // An idea that repeats one he dismissed, or one still open here, is left out alone: the rest of the filing stands and the
      // run's note names what was skipped. (Anything else wrong with a filing still refuses all of it.)
      const skipped: string[] = [];
      const all = ideas;
      ideas = all.filter((i) => {
        if (dismissedBefore(store, projectId, i)) skipped.push(`"${i.title}" (dismissed before)`);
        else if (store.db.prepare("SELECT 1 FROM ideas WHERE project_id = ? AND state IN ('new','approved') AND (fingerprint = ? OR norm = ?)").get(projectId, i.fingerprint, i.norm)) skipped.push(`"${i.title}" (already an idea here)`);
        else return true;
        return false;
      });
      const skippedNote = skipped.length ? `Skipped, a repeat: ${skipped.join("; ")}.` : null;
      const fullNote = [note, skippedNote].filter(Boolean).join(" ").slice(0, 2000) || null;
      const undecided = Number((store.db.prepare("SELECT COUNT(*) AS n FROM ideas WHERE project_id = ? AND state = 'new'").get(projectId) as Row).n);
      if (undecided + ideas.length > UNDECIDED_MAX) fail(409, `${project.name} already has ${undecided} ideas waiting for an answer`);
      const thisWeek = Number((store.db.prepare("SELECT COUNT(*) AS n FROM ideas WHERE created_at >= ?").get(weekAgo(now)) as Row).n);
      if (thisWeek + ideas.length > IDEAS_PER_WEEK) fail(409, `at most ${IDEAS_PER_WEEK} new ideas a week`);
      const made = ideas.map((i) => {
        const id = randomUUID();
        store.db
          .prepare("INSERT INTO ideas (id, role, project_id, run_id, title, why, evidence, size, fingerprint, norm, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)")
          .run(id, role, projectId, p.id, i.title, i.why, JSON.stringify(i.evidence), i.size, i.fingerprint, i.norm, now.toISOString());
        return { id, title: i.title };
      });
      const spent = typeof b.spentUsd === "number" ? b.spentUsd : 0;
      const paidBy = b.paidBy === "plan" ? "plan" : "api";
      store.db
        .prepare("UPDATE role_runs SET status = 'done', ended_at = ?, held_usd = 0, spent_usd = ?, paid_by = ?, note = ? WHERE id = ?")
        .run(now.toISOString(), spent, paidBy, fullNote, p.id);
      if (spent > 0) store.addCost({ projectId, role: "role", usd: spent, paidBy });
      return { runId: p.id, ideas: made };
    });
  };

  return { tick, expire };
}
