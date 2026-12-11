// Each project's status: kept in the hub with who set it, which rule, why and when, and a history.
// He sets it by hand; rules here set it from what the project is doing; the orchestrator sets it through the same call.
// A status he (or the orchestrator) chose to set a project aside (paused, inactive, archived) is never changed by a rule:
// new activity on it raises a suggestion instead. Suggestions are only ever applied by him.
import { randomUUID } from "node:crypto";
import type { ProjectState } from "../shared/types.ts";
import { revokeScopedOrchestratorToken } from "./config.ts";
import { HttpError, type Store } from "./db.ts";
import { derive, runnerOnline } from "./board.ts";

export const STATUSES = ["working", "waiting", "checking", "done", "paused", "inactive", "archived"] as const;
export type Status = (typeof STATUSES)[number];
export type SetBy = "owner" | "orchestrator" | "rule";

/** Set aside by a person: a rule never moves a project out of these. */
const INTENT: Status[] = ["paused", "inactive", "archived"];
/** Resting: no new work from the orchestrator unless he asks, left out of its summaries, no notifications. */
export const RESTING: Status[] = ["inactive", "archived"];
const LIVE: Status[] = ["working", "waiting", "checking"];
/** What the board shows while a task is open. */
const BUSY: ProjectState[] = ["queued", "working", "waiting", "checking", "stuck"];
/** A chat this recent on first run suggests the project is being worked on. */
const RECENT_CHAT_MS = 2 * 86_400_000;
const DAY_MS = 86_400_000;

export interface ProjectStatus {
  status: Status;
  by: SetBy;
  rule: string | null;
  why: string | null;
  at: string;
}

export interface Suggestion {
  id: string;
  projectId: string;
  status: Status;
  kind: "first_run" | "inactive" | "reactivate";
  why: string;
  createdAt: string;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));

export function isStatus(v: unknown): v is Status {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

export function statusOf(store: Store, projectId: string): ProjectStatus | null {
  const r = store.db.prepare("SELECT * FROM project_status WHERE project_id = ?").get(projectId) as Row | undefined;
  return r ? { status: r.status as Status, by: r.set_by as SetBy, rule: str(r.rule), why: str(r.why), at: String(r.at) } : null;
}

export function isResting(store: Store, projectId: string): boolean {
  const s = statusOf(store, projectId);
  return s !== null && RESTING.includes(s.status);
}

/** A rule may change it: no status yet, one a rule set, or one a person set that isn't setting it aside. */
function ruleMayChange(s: ProjectStatus | null): boolean {
  return s === null || s.by === "rule" || !INTENT.includes(s.status);
}

/**
 * Sets one or more projects' statuses (null clears one, for undo back to none). Each change is kept in the history;
 * a person's change settles that project's open suggestions. Returns what each was before, for Undo.
 */
export function setStatuses(
  store: Store,
  changes: { projectId: string; status: Status | null; rule?: string | null }[],
  by: SetBy,
  why: string | null,
  rule: string | null = null,
): { projectId: string; prev: ProjectStatus | null }[] {
  for (const c of changes) {
    if (!store.project(c.projectId)) throw new HttpError(404, `no such project: ${c.projectId}`);
    if (c.status !== null && !isStatus(c.status)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
  }
  const done = store.tx(() =>
    changes.map((c) => {
      const prev = statusOf(store, c.projectId);
      // Undo of a status a rule had set puts it back as the rule's, so the rules keep it up to date.
      const who: SetBy = c.rule ? "rule" : by;
      const which = c.rule ?? rule;
      if (c.status === null) store.db.prepare("DELETE FROM project_status WHERE project_id = ?").run(c.projectId);
      else
        store.db
          .prepare(
            `INSERT INTO project_status (project_id, status, set_by, rule, why, at) VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT(project_id) DO UPDATE SET status = excluded.status, set_by = excluded.set_by, rule = excluded.rule, why = excluded.why, at = excluded.at`,
          )
          .run(c.projectId, c.status, who, which, why);
      store.db
        .prepare("INSERT INTO status_history (project_id, status, prev, set_by, rule, why) VALUES (?, ?, ?, ?, ?, ?)")
        .run(c.projectId, c.status, prev?.status ?? null, who, which, why);
      // A person's change settles the project's open suggestions; so does a rule finding it busy (a quiet or
      // first-run proposal no longer fits).
      if (who !== "rule" || (c.status !== null && LIVE.includes(c.status))) store.db.prepare("UPDATE status_suggestions SET state = 'dismissed', decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE project_id = ? AND state = 'open'").run(c.projectId);
      return { projectId: c.projectId, prev };
    }),
  );
  // An archived project's orchestrator token is revoked (a fresh one is issued if it is unarchived).
  for (const c of changes) if (c.status === "archived") revokeScopedOrchestratorToken(c.projectId);
  return done;
}

export function history(store: Store, projectId: string, limit = 50) {
  return (store.db.prepare("SELECT * FROM status_history WHERE project_id = ? ORDER BY id DESC LIMIT ?").all(projectId, limit) as Row[]).map((r) => ({
    status: str(r.status),
    prev: str(r.prev),
    by: String(r.set_by),
    rule: str(r.rule),
    why: str(r.why),
    at: String(r.at),
  }));
}

/** The status a rule gives what the board worked out, and the rule's name; null leaves it as it is. */
export function ruleFor(state: ProjectState): { status: Status; rule: string } | null {
  switch (state) {
    case "queued":
    case "working":
    case "stuck":
      return { status: "working", rule: "a task is running" };
    case "waiting":
      return { status: "waiting", rule: "a question or approval is open" };
    case "checking":
      return { status: "checking", rule: "Hecate's check is running" };
    case "done":
      return { status: "done", rule: "its last task finished" };
    case "failed":
      return { status: "waiting", rule: "its last task failed: retry it or leave it" };
    case "stopped":
      return { status: "paused", rule: "you stopped its last task" };
    case "paused":
      return { status: "paused", rule: "a spend cap stopped its task" };
    case "capped":
      return { status: "waiting", rule: "its last task hit a limit: retry it or leave it" };
    default:
      return null;
  }
}

function openSuggestion(store: Store, projectId: string): Suggestion | null {
  const r = store.db.prepare("SELECT * FROM status_suggestions WHERE project_id = ? AND state = 'open' ORDER BY created_at DESC LIMIT 1").get(projectId) as Row | undefined;
  return r ? toSuggestion(r) : null;
}

function toSuggestion(r: Row): Suggestion {
  return { id: String(r.id), projectId: String(r.project_id), status: r.status as Status, kind: r.kind as Suggestion["kind"], why: String(r.why), createdAt: String(r.created_at) };
}

/** A suggestion, unless one is open for the project or he skipped the same kind since `since`. */
function suggest(store: Store, projectId: string, status: Status, kind: Suggestion["kind"], why: string, since: string | null): boolean {
  if (openSuggestion(store, projectId)) return false;
  if (since) {
    const skipped = store.db
      .prepare("SELECT 1 FROM status_suggestions WHERE project_id = ? AND kind = ? AND state = 'dismissed' AND decided_at > ?")
      .get(projectId, kind, since);
    if (skipped) return false;
  }
  store.db.prepare("INSERT INTO status_suggestions (id, project_id, status, kind, why) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), projectId, status, kind, why);
  return true;
}

export function suggestions(store: Store): Suggestion[] {
  return (store.db.prepare("SELECT * FROM status_suggestions WHERE state = 'open' ORDER BY created_at, rowid").all() as Row[]).map(toSuggestion);
}

/** He accepts (as his own change) or skips suggestions. Returns the changes made, for Undo. */
export function decide(store: Store, ids: string[], accept: boolean) {
  return store.tx(() => {
    const rows = [...new Set(ids)].map((id) => {
      const r = store.db.prepare("SELECT * FROM status_suggestions WHERE id = ? AND state = 'open'").get(id) as Row | undefined;
      return r ? toSuggestion(r) : null;
    });
    const found = rows.filter((s): s is Suggestion => s !== null && store.project(s.projectId) !== null);
    const changed = accept ? found.flatMap((s) => setStatuses(store, [{ projectId: s.projectId, status: s.status }], "owner", s.why)) : [];
    for (const s of found) {
      store.db.prepare("UPDATE status_suggestions SET state = ?, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(accept ? "accepted" : "dismissed", s.id);
    }
    return { decided: found.length, changed };
  });
}

/**
 * Runs the rules for every project with events since the last run. A project set aside by a person keeps its status;
 * new work on it raises a suggestion to bring it back.
 */
export function applyRules(store: Store, now = Date.now()): void {
  const from = Number(store.setting("statusSeq") ?? 0);
  const last = store.lastSeq();
  if (last <= from) return;
  const projects = (store.db.prepare("SELECT DISTINCT project_id FROM events WHERE seq > ?").all(from) as Row[]).map((r) => String(r.project_id));
  const online = runnerOnline(store, now);
  store.tx(() => {
    for (const id of projects) {
      // Events of the free chats' home are not a project's: it has no status (project() does not find it).
      if (!store.project(id)) continue;
      const d = derive(store.stateEvents(id), store.openCount(id), online);
      const next = ruleFor(d.state);
      if (!next) continue;
      const cur = statusOf(store, id);
      if (!ruleMayChange(cur)) {
        if (LIVE.includes(next.status) && cur && d.stateAt && d.stateAt >= cur.at) {
          const name = store.project(id)?.name ?? id;
          // Skipped after this activity: not asked again until something newer happens.
          suggest(store, id, "working", "reactivate", `${name} is ${cur.status} but has new work: reactivate?`, d.stateAt);
        }
        continue;
      }
      if (cur?.status === next.status) continue;
      setStatuses(store, [{ projectId: id, status: next.status }], "rule", null, next.rule);
    }
    store.setSetting("statusSeq", String(last));
  });
}

/**
 * When a project last had anything happen: its last event or its newest Claude Code chat. Being added to Hecate isn't
 * activity (folders are adopted in bulk), so when it was added counts only for a project with neither.
 */
function lastActivity(store: Store, projectId: string, chatAt: string | null): string {
  const e = store.db.prepare("SELECT MAX(at) AS at FROM events WHERE project_id = ?").get(projectId) as Row;
  const seen = [str(e.at), chatAt].filter((x): x is string => !!x).sort().at(-1);
  if (seen) return seen;
  return String((store.db.prepare("SELECT created_at FROM projects WHERE id = ?").get(projectId) as Row).created_at);
}

const ago = (iso: string, now: number) => {
  const days = Math.floor((now - Date.parse(iso)) / DAY_MS);
  return days < 1 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
};

/**
 * Proposes statuses: on the first run one for every project, from what it has been doing; afterwards "inactive" for
 * a project quiet for inactiveAfterDays, and "reactivate" for a project set aside that has a new Claude Code chat.
 * Never applies anything. chatAt gives a project's newest chat time (or null).
 */
export async function sweep(store: Store, inactiveAfterDays: number, chatAt: (projectId: string) => Promise<string | null>, now = Date.now()): Promise<number> {
  const firstRun = store.setting("statusFirstRun");
  const first = firstRun === null;
  const proposedBefore = store.db.prepare("SELECT 1 FROM status_suggestions WHERE project_id = ? LIMIT 1");
  const created = store.db.prepare("SELECT created_at FROM projects WHERE id = ?");
  const online = runnerOnline(store, now);
  let made = 0;
  const found: { id: string; name: string; chat: string | null }[] = [];
  for (const p of store.projects()) found.push({ id: p.id, name: p.name, chat: await chatAt(p.id).catch(() => null) });
  store.tx(() => {
    for (const p of found) {
      const cur = statusOf(store, p.id);
      const d = derive(store.stateEvents(p.id), store.openCount(p.id), online);
      const rule = ruleFor(d.state);
      const live = BUSY.includes(d.state);
      const last = lastActivity(store, p.id, p.chat);
      const quiet = now - Date.parse(last) > inactiveAfterDays * DAY_MS;
      // The first run proposes for every project; afterwards, for each project added since that has had none.
      const added = !first && String((created.get(p.id) as Row).created_at) > firstRun! && !proposedBefore.get(p.id);
      if ((first || added) && !cur) {
        const [status, why]: [Status, string] = live
          ? [rule!.status, rule!.rule]
          : p.chat && now - Date.parse(p.chat) < RECENT_CHAT_MS
            ? ["working", `a Claude Code chat ${ago(p.chat, now)}`]
            : quiet
              ? ["inactive", `nothing for ${ago(last, now).replace(" ago", "")}`]
              : ["done", `last activity ${ago(last, now)}, nothing running`];
        if (suggest(store, p.id, status, "first_run", why, null)) made++;
        continue;
      }
      if (cur && cur.by !== "rule" && RESTING.includes(cur.status)) {
        if (p.chat && p.chat > cur.at && suggest(store, p.id, "working", "reactivate", `${p.name} is ${cur.status} but has a new chat: reactivate?`, p.chat)) made++;
        continue;
      }
      if (cur && INTENT.includes(cur.status) && cur.by !== "rule") continue; // paused by him: his call
      if (!live && quiet && cur?.status !== "inactive") {
        if (suggest(store, p.id, "inactive", "inactive", `nothing for ${ago(last, now).replace(" ago", "")}`, last)) made++;
      }
    }
    if (first && found.length) store.setSetting("statusFirstRun", new Date(now).toISOString());
  });
  return made;
}
