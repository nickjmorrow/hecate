// Progress plans: how far an orchestrator or a worker has got with the work it took on, as done/total.
//
// A plan is a list of at most PLAN_MAX_STEPS steps, each a name he'd recognise and the one event that marks it done,
// an event the hub records itself (a task verified, a task landed, his answer to a question, a landing he has seen, a
// worker's landing). It is written only through set_plan, each writer its own plan: the main orchestrator the global
// one, a project's orchestrator its project's (by its scoped token), a worker its own task's (the runner's tool names
// the task, never the agent). No route marks a step done: the hub reads it from its records on every read, so a step
// whose event reappears in a new version stays done, and a landing he undoes unticks. A re-plan is a new version; old
// versions are kept as written. The number never lies: a plan can't list as work an event that has already happened
// (unless the version before had it), and a re-plan that drops unfinished steps names them.
//
// The rules of docs/security-brief.md hold: an exact list of event kinds and keys (anything else is a 400), names
// checked against an allowlist of characters, and any check that errors refuses the plan.
import { HttpError, type Store } from "./db.ts";
import type { Role } from "./config.ts";
import { PLAN_DONE_KINDS, PLAN_MAX_STEPS as MAX_STEPS, type PlanDoneKind, type PlanProgress } from "../shared/types.ts";

type Row = Record<string, unknown>;
type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

export const PLAN_MAX_STEPS = MAX_STEPS;
export const STEP_NAME_MAX = 120;
/** The events a step may wait on: each one the hub records itself (one list, in src/shared/types.ts). */
export const DONE_KINDS = PLAN_DONE_KINDS;
export type DoneKind = PlanDoneKind;

export interface PlanStep {
  name: string;
  doneWhen: { kind: DoneKind; ref: string };
}

/** Whose plan: the main orchestrator's, a project orchestrator's, or one task's worker's. */
export type PlanScope = { kind: "global" } | { kind: "project"; projectId: string } | { kind: "task"; taskId: string };

/** What the apps show: done/total, the steps with ticks, and when the plan last changed (null for a first version). */
export type PlanView = PlanProgress;

export const scopeKey = (s: PlanScope): string => (s.kind === "global" ? "global" : s.kind === "project" ? `project:${s.projectId}` : `task:${s.taskId}`);

/** Letters, digits, punctuation, symbols and the plain space: nothing else (no control, format, bidi, odd space or mark). */
const NAME_CHARS = /^[\p{L}\p{N}\p{P}\p{S} ]+$/u;
/**
 * Characters that pass as letters or symbols yet print as nothing: the Hangul fillers (choseong, jungseong, compatibility,
 * halfwidth), the blank Braille cell, the object replacement mark, and the Default_Ignorable letters (Hangul fillers are
 * among them; the property catches the rest of the kind).
 */
const BLANK_LOOKING = /[ᅟᅠㅤﾠ⠀￼�\p{Default_Ignorable_Code_Point}]/u;
/** An id as the hub makes them (UUIDs and short names): nothing that could be read two ways. */
const REF = /^[A-Za-z0-9_-]{1,100}$/;

/** A step's name: plain text, as he would read it. Never trimmed or cleaned to fit: a bad name is refused. */
export function checkStepName(v: unknown): string {
  if (typeof v !== "string" || !v) return fail(400, "each step needs a name");
  if ([...v].length > STEP_NAME_MAX) fail(400, `a step's name is at most ${STEP_NAME_MAX} characters`);
  if (!NAME_CHARS.test(v) || v.normalize("NFC") !== v) fail(400, "a step's name is plain text: letters, digits, punctuation and single spaces, nothing invisible");
  if (BLANK_LOOKING.test(v)) fail(400, "a step's name has no blank-looking filler characters");
  if (v.startsWith(" ") || v.endsWith(" ")) fail(400, "a step's name has no space at either end");
  if (v.includes("  ")) fail(400, "a step's name uses single spaces");
  return v;
}

const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Refuses any key not on the list: a writer can't name a version, a time, or a step as done. */
export function onlyKeys(v: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(v).filter((k) => !allowed.includes(k));
  if (extra.length) fail(400, `${what} takes only ${allowed.join(" and ")}, not ${extra.join(", ")}`);
}

/** Pure: the steps of a set_plan call, checked. Each is {name, doneWhen: {<one kind>: <id>}}; no event twice. */
export function stepsOf(v: unknown): PlanStep[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > PLAN_MAX_STEPS) return fail(400, `steps must be a list of 1 to ${PLAN_MAX_STEPS} steps`);
  const seen = new Set<string>();
  return v.map((s) => {
    if (!plainObject(s)) return fail(400, "each step is {name, doneWhen}");
    onlyKeys(s, ["name", "doneWhen"], "a step");
    const name = checkStepName(s.name);
    const dw = s.doneWhen;
    if (!plainObject(dw)) return fail(400, `"${name}": doneWhen must name one event Hecate sees: ${DONE_KINDS.join(", ")}`);
    const keys = Object.keys(dw);
    if (keys.length !== 1 || !(DONE_KINDS as readonly string[]).includes(keys[0])) return fail(400, `"${name}": doneWhen must name exactly one of ${DONE_KINDS.join(", ")}`);
    const kind = keys[0] as DoneKind;
    const ref = dw[kind];
    if (typeof ref !== "string" || !REF.test(ref)) return fail(400, `"${name}": ${kind} must be an id`);
    const key = `${kind}:${ref}`;
    if (seen.has(key)) fail(400, `"${name}": two steps wait on the same event`);
    seen.add(key);
    return { name, doneWhen: { kind, ref } };
  });
}

/** Where a step's event belongs: its project, and the task and chat when it has them. Null: no such record. */
export function stepOwner(store: Store, kind: DoneKind, ref: string) {
  return owner(store, kind, ref);
}

function owner(store: Store, kind: DoneKind, ref: string): { projectId: string; taskId: string | null; chatId: string | null } | null {
  switch (kind) {
    case "taskVerified":
    case "taskLanded": {
      const t = store.task(ref);
      return t ? { projectId: t.projectId, taskId: t.id, chatId: t.chatId ?? null } : null;
    }
    case "questionAnswered": {
      const r = store.db.prepare("SELECT project_id, task_id FROM inbox WHERE id = ? AND kind = 'question'").get(ref) as Row | undefined;
      return r && typeof r.project_id === "string" ? { projectId: r.project_id, taskId: r.task_id == null ? null : String(r.task_id), chatId: null } : null;
    }
    case "landingSeen": {
      const r = store.db.prepare("SELECT project_id, chat_id, task_id FROM landings WHERE id = ?").get(ref) as Row | undefined;
      return r ? { projectId: String(r.project_id), taskId: String(r.task_id), chatId: String(r.chat_id) } : null;
    }
    case "workerLanded": {
      const c = store.chat(ref);
      // A worker: a build chat in a clone of its own.
      return c && c.kind === "build" && !c.inPlace ? { projectId: c.projectId, taskId: null, chatId: c.id } : null;
    }
  }
}

/** Whether a step's event is inside the writer's scope (default deny). */
function inScope(store: Store, scope: PlanScope, kind: DoneKind, o: { projectId: string; taskId: string | null; chatId: string | null }): boolean {
  if (scope.kind === "global") return store.project(o.projectId) !== null; // a real project: never the home of his one-off chats
  if (scope.kind === "project") return o.projectId === scope.projectId && store.project(o.projectId) !== null;
  const task = store.task(scope.taskId);
  if (!task || o.projectId !== task.projectId) return false;
  if (kind === "taskVerified" || kind === "taskLanded" || kind === "questionAnswered") return o.taskId === task.id;
  // Its own chat's landing.
  return !!task.chatId && o.chatId === task.chatId;
}

/** The landings he confirmed in a Ship (what "seen" means for a landing, as ship.ts records it). */
function seenLanding(store: Store, id: string): boolean {
  for (const r of store.db.prepare("SELECT confirmed FROM ships WHERE via = 'button' AND confirmed != '{}' AND confirmed LIKE ?").all(`%${id}%`) as Row[]) {
    try {
      const v = JSON.parse(String(r.confirmed));
      if (Array.isArray(v?.landings) && v.landings.includes(id)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

/** Whether the task finished with a pass: a task_done, and its last verdict a pass. */
function verified(store: Store, taskId: string): boolean {
  const last = (kind: string) => store.db.prepare("SELECT data FROM events WHERE task_id = ? AND kind = ? ORDER BY seq DESC LIMIT 1").get(taskId, kind) as Row | undefined;
  const verdict = last("verdict");
  return !!last("task_done") && !!verdict && JSON.parse(String(verdict.data)).result === "pass";
}

/** A landing of this chat that is still in: not an undo itself, and not undone since. */
const LANDED = "SELECT 1 FROM landings WHERE chat_id = ? AND undoes IS NULL AND undone_by IS NULL";

/**
 * Whether the hub has recorded a step's event, read fresh each time, so a step is done whichever version names it.
 * A landing he undoes unticks its step. A read that errors counts as not done.
 */
export function stepDone(store: Store, kind: DoneKind, ref: string): boolean {
  try {
    return happened(store, kind, ref);
  } catch {
    return false;
  }
}

/** The same read, letting an error through: where an error must refuse (set_plan), not read as "not yet". */
function happened(store: Store, kind: DoneKind, ref: string): boolean {
  switch (kind) {
    case "taskVerified":
      return verified(store, ref);
    case "taskLanded": {
      const t = store.task(ref);
      if (!t) return false;
      const chat = t.chatId ? store.chat(t.chatId) : null;
      // A worker's turn lands with its chat; a turn of Main is in his folder once it is verified.
      if (chat && !chat.inPlace) return store.db.prepare(LANDED).get(chat.id) !== undefined;
      return verified(store, ref);
    }
    case "questionAnswered":
      // His answer: a question the hub went ahead on (nobody answered) doesn't tick it.
      return store.db.prepare("SELECT 1 FROM inbox WHERE id = ? AND status = 'answered' AND went_ahead = 0").get(ref) !== undefined;
    case "landingSeen":
      return seenLanding(store, ref);
    case "workerLanded":
      return store.db.prepare(LANDED).get(ref) !== undefined;
  }
}

function parseSteps(text: string): PlanStep[] {
  return (JSON.parse(text) as { name: string; doneWhen: Record<string, string> }[]).map((s) => {
    const [kind, ref] = Object.entries(s.doneWhen)[0] as [DoneKind, string];
    return { name: s.name, doneWhen: { kind, ref } };
  });
}

const eventKey = (s: PlanStep) => `${s.doneWhen.kind}:${s.doneWhen.ref}`;

/**
 * One version as the apps show it. `dropped` names the steps of the version before that this one left out while they
 * were still not done: a re-plan that only drops unfinished work would otherwise read as more done (1/2 to 1/1), so
 * the row carries a quiet "changed" mark and the tap view names them.
 */
function viewOf(store: Store, r: Row, prev: Row | undefined): PlanView {
  const mine = parseSteps(String(r.steps));
  const steps = mine.map((s) => ({ name: s.name, done: stepDone(store, s.doneWhen.kind, s.doneWhen.ref) }));
  const kept = new Set(mine.map(eventKey));
  const dropped = prev ? parseSteps(String(prev.steps)).filter((s) => !kept.has(eventKey(s)) && !stepDone(store, s.doneWhen.kind, s.doneWhen.ref)).map((s) => s.name) : [];
  return { version: Number(r.version), done: steps.filter((s) => s.done).length, total: steps.length, steps, at: String(r.created_at), changedAt: prev ? String(r.created_at) : null, dropped };
}

/** The current plan of a scope, as the apps show it, or null when there is none (the row then shows nothing). */
export function planView(store: Store, scope: PlanScope): PlanView | null {
  try {
    const [r, prev] = store.db.prepare("SELECT * FROM plans WHERE scope = ? ORDER BY version DESC LIMIT 2").all(scopeKey(scope)) as Row[];
    return r ? viewOf(store, r, prev) : null;
  } catch {
    return null;
  }
}

/** One step of the current plan as Now and Next read it: its name as stored, its event, and whether that has happened. */
export interface CurrentStep {
  name: string;
  kind: DoneKind;
  ref: string;
  done: boolean;
}

/**
 * The current version of a scope's plan for Now and Next (src/hub/nownext.ts): its steps with their events, and the
 * steps of the version before that it left out unfinished. Null when there is none. Unlike planView, an error is let
 * through: the caller fails closed (no Now text, no Next), never shows part of a plan.
 */
export function currentSteps(store: Store, scope: PlanScope): { version: number; at: string; steps: CurrentStep[]; dropped: CurrentStep[] } | null {
  const [r, prev] = store.db.prepare("SELECT * FROM plans WHERE scope = ? ORDER BY version DESC LIMIT 2").all(scopeKey(scope)) as Row[];
  if (!r) return null;
  const read = (s: PlanStep): CurrentStep => ({ name: s.name, kind: s.doneWhen.kind, ref: s.doneWhen.ref, done: happened(store, s.doneWhen.kind, s.doneWhen.ref) });
  const mine = parseSteps(String(r.steps));
  const kept = new Set(mine.map(eventKey));
  const dropped = prev ? parseSteps(String(prev.steps)).filter((s) => !kept.has(eventKey(s))).map(read).filter((s) => !s.done) : [];
  return { version: Number(r.version), at: String(r.created_at), steps: mine.map(read), dropped };
}

/** Every version of a scope's plan, oldest first, each with its steps as they read now. */
export function planHistory(store: Store, scope: PlanScope): PlanView[] {
  const rows = store.db.prepare("SELECT * FROM plans WHERE scope = ? ORDER BY version").all(scopeKey(scope)) as Row[];
  return rows.map((r, i) => viewOf(store, r, rows[i - 1]));
}

/** A worker row's plan: the newest plan of any turn of that chat. */
export function chatPlan(store: Store, chatId: string): PlanView | null {
  const r = store.db
    .prepare("SELECT t.id FROM plans p JOIN tasks t ON p.scope = 'task:' || t.id WHERE t.chat_id = ? ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1")
    .get(chatId) as Row | undefined;
  return r ? planView(store, { kind: "task", taskId: String(r.id) }) : null;
}

/**
 * Writes the next version of a scope's plan: steps checked, every event found and inside the writer's scope. Any
 * check that errors refuses the plan (400), and nothing is written.
 */
export function setPlan(store: Store, scope: PlanScope, raw: unknown, writtenBy: string): PlanView {
  const steps = stepsOf(raw);
  for (const s of steps) {
    let ok = false;
    try {
      const o = owner(store, s.doneWhen.kind, s.doneWhen.ref);
      ok = o !== null && inScope(store, scope, s.doneWhen.kind, o);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      fail(400, `"${s.name}": its event couldn't be checked, so the plan was not kept`);
    }
    if (!ok) fail(400, `"${s.name}": ${s.doneWhen.kind} ${s.doneWhen.ref} is not one Hecate knows in your scope`);
  }
  const key = scopeKey(scope);
  store.tx(() => {
    // The number never lies: a step whose event has already happened would open the plan part done, so it is refused,
    // unless the version before had that same event (a step already done stays done when a re-plan keeps it).
    const prev = store.db.prepare("SELECT steps FROM plans WHERE scope = ? ORDER BY version DESC LIMIT 1").get(key) as Row | undefined;
    const before = new Set(prev ? parseSteps(String(prev.steps)).map(eventKey) : []);
    for (const s of steps) {
      let done: boolean;
      try {
        done = happened(store, s.doneWhen.kind, s.doneWhen.ref);
      } catch {
        return fail(400, `"${s.name}": its event couldn't be checked, so the plan was not kept`); // fail closed
      }
      if (done && !before.has(eventKey(s))) fail(400, `"${s.name}": ${s.doneWhen.kind} ${s.doneWhen.ref} has already happened, so it isn't work still to do`);
    }
    const next = Number((store.db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS n FROM plans WHERE scope = ?").get(key) as Row).n);
    const stored = steps.map((s) => ({ name: s.name, doneWhen: { [s.doneWhen.kind]: s.doneWhen.ref } }));
    store.db.prepare("INSERT INTO plans (scope, version, steps, written_by) VALUES (?, ?, ?, ?)").run(key, next, JSON.stringify(stored), writtenBy);
  });
  return planView(store, scope) ?? fail(500, "the plan was not kept");
}

/** How many times a scope's orchestrator started afresh in the last day: the one limit compaction can't help with. */
export function freshStarts(store: Store, orchestratorScope: string, now = Date.now()): number {
  const since = new Date(now - 86_400_000).toISOString();
  return Number(
    (store.db.prepare("SELECT COUNT(*) AS n FROM steps WHERE scope = ? AND text = 'Started afresh from a handoff note' AND at >= ?").get(orchestratorScope, since) as Row).n,
  );
}

/** The quiet hint beside an orchestrator's row: only after a third fresh start in a day; else null. */
export function strainHint(store: Store, orchestratorScope: string, now = Date.now()): string | null {
  try {
    const n = freshStarts(store, orchestratorScope, now);
    return n >= 3 ? `Started afresh ${n} times today: the work may be too big for one conversation` : null;
  } catch {
    return null;
  }
}

export function planRoutes(route: RouteFn, store: Store): void {
  // A worker's plan for its own task: the runner's set_plan tool names the task and the session, never the agent.
  route("PUT", "/v1/tasks/:id/plan", ["runner"], (_r, b, p) => {
    if (!plainObject(b)) fail(400, "the body is {sessionId, steps}");
    onlyKeys(b, ["sessionId", "steps"], "set_plan");
    const task = store.task(p.id) ?? fail(404, "no such task");
    const session = (typeof b.sessionId === "string" ? store.db.prepare("SELECT task_id, role FROM sessions WHERE id = ?").get(b.sessionId) : undefined) as Row | undefined;
    if (!session || session.task_id !== task.id || session.role !== "worker") fail(400, "sessionId must be this task's worker session");
    if (store.taskEnded(task.id)) fail(409, "that task has already ended");
    return setPlan(store, { kind: "task", taskId: task.id }, b.steps, "worker");
  });

  // His devices: a plan and its history. ?scope=global, project:<id> or task:<id>.
  route("GET", "/v1/plans", ["app"], (_r, _b, _p, url) => {
    const s = url.searchParams.get("scope") ?? "";
    let scope: PlanScope;
    if (s === "global") scope = { kind: "global" };
    else if (s.startsWith("project:") && store.project(s.slice(8))) scope = { kind: "project", projectId: s.slice(8) };
    else if (s.startsWith("task:") && store.task(s.slice(5))) scope = { kind: "task", taskId: s.slice(5) };
    else return fail(404, "no such plan scope");
    return { current: planView(store, scope), history: planHistory(store, scope) };
  });
}
