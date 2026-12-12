// Now and Next: what he is working on in a project, and, only if there are any, at most three next steps he could start.
//
// Both are worked out by the hub from its own records on every board build, the way plan ticks are; nothing here is
// stored but what takes a card away (next_dismissed, next_taken) and the verifier's follow-ups as the hub read them.
// No route accepts suggestion text. Words an agent wrote (a plan step's name, a verdict's line, a follow-up, a question,
// a landing's title) reach Now and Next only after passing checkStepName as it reads today, never trimmed or cleaned to
// fit; a name that fails gives no card and no Now text. Any read that throws gives no Next at all (never part of a list)
// and the state word for Now (docs/security-brief.md, rule 6).
//
// Start (his devices only, empty body) works the project's Next out again and refuses (409) a key that isn't offered
// now. It becomes a message in the project's chat from 'suggestion', whose text the hub writes; the runner frames the
// agent's words as data for the orchestrator (src/runner/orchestrator.ts, wakePrompt). It gives no rights: the same
// scoped token, caps and 5-waiting rule, never quick_edit, never an inbox answer.
//
// Never nag: no count, badge, inbox item or push for a card, anywhere. A dismissed card never returns for the same event,
// nor under the same words.
import { randomUUID } from "node:crypto";
import { HttpError, type Store } from "./db.ts";
import type { Role } from "./config.ts";
import { DONE_KINDS, checkStepName, currentSteps, stepOwner, type CurrentStep } from "./plans.ts";
import { RESTING, statusOf } from "./status.ts";
import { TASK_ENDS } from "../shared/types.ts";

type Row = Record<string, unknown>;
type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

/** The most Next cards a project shows. */
export const NEXT_MAX = 3;
/** A card goes this long after the event it came from. */
export const NEXT_DAYS = 14;
/** A landing he undid is suggested again only this long. */
export const UNDONE_DAYS = 7;
/** The longest Now line (his request's first line, a brief's), in characters. */
export const NOW_MAX = 80;
/** The most follow-ups the hub keeps from one verdict. */
export const FOLLOW_UPS_MAX = 3;

/** Where a card comes from, in the order they are offered. */
export const NEXT_KINDS = ["idea", "retry", "dropped", "left", "followUp", "defaulted", "undone"] as const;
export type NextKind = (typeof NEXT_KINDS)[number];

/** A card's key: its kind and the event it came from, in the characters the hub's ids use. Anything else is not offered. */
const KEY = /^(idea|retry|dropped|left|followUp|defaulted|undone):[A-Za-z0-9_:-]{1,200}$/;
/** An approved idea stays a card until he starts or dismisses it (the card is offered while nothing is live). */
const IDEA_CARD_DAYS = 3650;
const REF = /^[A-Za-z0-9_-]{1,100}$/;

/** One suggested next step, as the apps show it. `text` and `detail` are checked untrusted text; `source` is the hub's. */
export interface NextCard {
  key: string;
  kind: NextKind;
  text: string;
  source: string;
  detail: string | null;
  /** When its event happened. */
  at: string;
}

/**
 * What the project is on. kind: "now" (work is live), "last" (nothing live: what was done last), "none" ("No work
 * yet"), "state" (nothing could be shown: the state word, after a read error or a name that fails the check).
 */
export interface NowLine {
  kind: "now" | "last" | "none" | "state";
  text: string;
  /** Where the text came from: a plan step, his request, a brief's first line, the project's chat, or none of them. */
  from: "plan" | "request" | "brief" | "chat" | "none" | "state";
  at: string | null;
  /** The plan step's place ("step 2 of 4"), when the text is one. */
  step: { n: number; of: number } | null;
  /** The first open question or approval of the project (its title), when one waits for him. */
  waitingOn: string | null;
  /** The task and chat (Main or a worker) the line comes from, so the app can open it; never in the text. */
  taskId: string | null;
  chatId: string | null;
  /** For "last": how it ended when not well ("check failed", "stopped"...). */
  note: string | null;
  /** The only active worker has the same title: the sidebar leaves the Now line out (set by the board). */
  repeatsOnlyWorker: boolean;
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};
const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
const DAY = 86_400_000;
const NOT_OFFERED = "that suggestion isn't offered now";

/** A stored name, checked as set_plan checks one today: null when it fails. Never trimmed or cleaned to fit. */
export function shownName(v: unknown): string | null {
  try {
    return checkStepName(v);
  } catch {
    return null;
  }
}

/**
 * The first line of a longer text (his message, a brief, a verdict, a question), its runs of spaces made one and cut to
 * `max` characters, then checked as a step's name is. Null when nothing passes.
 */
export function firstLine(v: unknown, max = NOW_MAX): string | null {
  if (typeof v !== "string") return null;
  const line = v.split(/\r?\n/).map((l) => l.replace(/[ \t]+/g, " ").trim()).find((l) => l) ?? "";
  if (!line) return null;
  const chars = [...line];
  return shownName(chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : line);
}

/** Words compared as he would read them: case, width and spacing aside. */
export function normalise(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

const word = (state: string) => (state ? state[0].toUpperCase() + state.slice(1) : "Idle");
const validStep = (s: CurrentStep) => (DONE_KINDS as readonly string[]).includes(s.kind) && REF.test(s.ref);

/** The project's tasks that have not ended (queued or running), newest first. */
function openTasks(store: Store, projectId: string): Row[] {
  return store.db.prepare(`SELECT id, request_id, brief, chat_id, created_at FROM tasks t WHERE project_id = ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends})) ORDER BY created_at DESC, rowid DESC`).all(projectId) as Row[];
}

/** Its project chat's orchestrator is in a turn, or has a message waiting for one. */
function chatBusy(store: Store, projectId: string): boolean {
  const r = store.db.prepare("SELECT value FROM orchestrator WHERE key = ?").get(`s:${projectId}:running`) as Row | undefined;
  if (r?.value === "1") return true;
  return store.db.prepare("SELECT 1 FROM chat WHERE scope = ? AND sender IN ('owner','delegated','suggestion') AND handled = 0 LIMIT 1").get(projectId) !== undefined;
}

/** A started card's name, as stored with its message, checked again. */
function suggestionName(json: unknown): string | null {
  try {
    return shownName((JSON.parse(String(json)) as { name?: unknown }).name);
  } catch {
    return null;
  }
}

/** A chat message's first line: his words, or a started card's name. */
function messageLine(r: Row): string | null {
  return r.sender === "suggestion" ? suggestionName(r.suggestion) : firstLine(r.text);
}

/**
 * What a task is for: his message that started it (his request), else its brief's first line. When the request exists
 * and can't be shown, nothing is: the brief never stands in for his words.
 */
function whatOf(store: Store, t: Row): { text: string | null; from: "request" | "brief" } {
  if (typeof t.request_id === "string") {
    const r = store.db.prepare("SELECT sender, text, suggestion FROM chat WHERE id = ? AND sender IN ('owner','delegated','suggestion')").get(t.request_id) as Row | undefined;
    if (r) return { text: messageLine(r), from: "request" };
  }
  return { text: firstLine(t.brief), from: "brief" };
}

/**
 * The project's plan steps: its own orchestrator's, then the main orchestrator's whose event is in this project. A step
 * whose kind, id or event is not one of this project's is left out (default deny). Null when neither plan has any.
 */
type Steps = { steps: CurrentStep[]; dropped: CurrentStep[]; at: string } | null;
type Plan = ReturnType<typeof currentSteps>;

/** A read done once and then reused; a read that throws is not kept, so it throws again for the next caller. */
const once = <T>(f: () => T): (() => T) => {
  let has = false;
  let v: T;
  return () => {
    if (!has) {
      v = f();
      has = true;
    }
    return v;
  };
};

/** The main orchestrator's plan, read once for a whole board build (every project reads it). */
export const globalPlan = (store: Store) => once(() => currentSteps(store, { kind: "global" }));

/** What Now and Next both read for one project, read once per board build. */
export interface Reads {
  open: () => Row[];
  busy: () => boolean;
  steps: () => Steps;
}

export function readsFor(store: Store, projectId: string, global: () => Plan = globalPlan(store)): Reads {
  return { open: once(() => openTasks(store, projectId)), busy: once(() => chatBusy(store, projectId)), steps: once(() => projectSteps(store, projectId, global())) };
}

function projectSteps(store: Store, projectId: string, global: Plan): Steps {
  const own = currentSteps(store, { kind: "project", projectId });
  const mine = (s: CurrentStep) => validStep(s) && stepOwner(store, s.kind, s.ref)?.projectId === projectId;
  const seen = new Set<string>();
  const pick = (list: CurrentStep[]) =>
    list.filter((s) => {
      const k = `${s.kind}:${s.ref}`;
      if (seen.has(k) || !mine(s)) return false;
      seen.add(k);
      return true;
    });
  const steps = [...pick(own?.steps ?? []), ...pick(global?.steps ?? [])];
  const dropped = [...pick(own?.dropped ?? []), ...pick(global?.dropped ?? [])];
  if (!steps.length && !dropped.length) return null;
  return { steps, dropped, at: own?.at ?? global?.at ?? "" };
}

/** The first open item waiting for him in the project (its title), or a plain word when its title can't be shown. */
function waitingOn(store: Store, projectId: string): string | null {
  const r = store.db
    .prepare("SELECT kind, title FROM inbox WHERE project_id = ? AND status = 'open' AND kind NOT IN ('information','harness') AND (snoozed_until IS NULL OR snoozed_until <= ?) ORDER BY created_at, rowid LIMIT 1")
    .get(projectId, new Date().toISOString()) as Row | undefined;
  if (!r) return null;
  return firstLine(r.title, 120) ?? (r.kind === "approval" ? "an approval" : "a question");
}

/** How a task ended, when not well. */
function endNote(store: Store, taskId: string, kind: string): string | null {
  const v = store.db.prepare("SELECT data FROM events WHERE task_id = ? AND kind = 'verdict' ORDER BY seq DESC LIMIT 1").get(taskId) as Row | undefined;
  if (v && (JSON.parse(String(v.data)) as { result?: unknown }).result === "fail") return "check failed";
  return kind === "task_failed" ? "failed" : kind === "task_stopped" ? "stopped" : kind === "task_capped" ? "hit a limit" : kind === "budget_blocked" ? "paused at the spend cap" : null;
}

/** What the project is on, for the board. Any read that throws gives the state word ("Working", "Done"). */
export function nowLine(store: Store, projectId: string, state: string, reads?: Reads): NowLine {
  const stateLine: NowLine = { kind: "state", text: word(state), from: "state", at: null, step: null, waitingOn: null, taskId: null, chatId: null, note: null, repeatsOnlyWorker: false };
  try {
    return computeNow(store, projectId, stateLine, reads ?? readsFor(store, projectId));
  } catch {
    return stateLine;
  }
}

function computeNow(store: Store, projectId: string, stateLine: NowLine, reads: Reads): NowLine {
  const base = { ...stateLine, waitingOn: waitingOn(store, projectId) };
  const failed = base; // a name that fails the check: the state word, never part of the line
  const live = reads.open();
  if (live.length) {
    const plan = reads.steps();
    const undone = plan?.steps.filter((s) => !s.done) ?? [];
    if (plan && undone.length) {
      // The step a live task is on, else the first one still to do.
      const liveTasks = new Set(live.map((t) => String(t.id)));
      const liveChats = new Set(live.map((t) => t.chat_id).filter((c): c is string => typeof c === "string"));
      const owners = undone.map((s) => ({ s, o: stepOwner(store, s.kind, s.ref) }));
      const pick = owners.find(({ o }) => o && ((o.taskId && liveTasks.has(o.taskId)) || (o.chatId && liveChats.has(o.chatId)))) ?? owners[0];
      const text = shownName(pick.s.name);
      if (!text) return failed;
      return { ...base, kind: "now", text, from: "plan", at: plan.at || null, step: { n: plan.steps.indexOf(pick.s) + 1, of: plan.steps.length }, taskId: pick.o?.taskId ?? null, chatId: pick.o?.chatId ?? null };
    }
    const t = live[0];
    const w = whatOf(store, t);
    if (!w.text) return failed;
    return { ...base, kind: "now", text: w.text, from: w.from, at: String(t.created_at), taskId: String(t.id), chatId: typeof t.chat_id === "string" ? t.chat_id : null };
  }
  if (reads.busy()) {
    const m = store.db.prepare("SELECT sender, text, suggestion, at FROM chat WHERE scope = ? AND sender IN ('owner','delegated','suggestion') ORDER BY rowid DESC LIMIT 1").get(projectId) as Row | undefined;
    const text = m ? messageLine(m) : null;
    if (!m || !text) return failed;
    return { ...base, kind: "now", text, from: "chat", at: String(m.at) };
  }
  const last = store.db
    .prepare(`SELECT t.id, t.request_id, t.brief, t.chat_id, e.kind, e.at FROM events e JOIN tasks t ON t.id = e.task_id WHERE e.project_id = ? AND t.project_id = e.project_id AND e.kind IN (${ends}) ORDER BY e.seq DESC LIMIT 1`)
    .get(projectId) as Row | undefined;
  const done = reads.steps()?.steps.filter((s) => s.done) ?? [];
  if (done.length) {
    const text = shownName(done[done.length - 1].name);
    if (!text) return failed;
    return { ...base, kind: "last", text, from: "plan", at: last ? String(last.at) : null };
  }
  if (last) {
    const w = whatOf(store, last);
    if (!w.text) return failed;
    return { ...base, kind: "last", text: w.text, from: w.from, at: String(last.at), taskId: String(last.id), chatId: typeof last.chat_id === "string" ? last.chat_id : null, note: endNote(store, String(last.id), String(last.kind)) };
  }
  if (!store.db.prepare("SELECT 1 FROM tasks WHERE project_id = ? LIMIT 1").get(projectId)) return { ...base, kind: "none", text: "No work yet", from: "none" };
  return failed;
}

/** At most NEXT_MAX next steps for the project, or none. Any read that throws gives none: never part of a list. */
export function nextCards(store: Store, projectId: string, now = Date.now(), reads?: Reads): NextCard[] {
  try {
    return computeNext(store, projectId, now, reads ?? readsFor(store, projectId));
  } catch {
    return [];
  }
}

function computeNext(store: Store, projectId: string, now: number, reads: Reads): NextCard[] {
  if (!store.project(projectId)) return [];
  const status = statusOf(store, projectId);
  if (status && RESTING.includes(status.status)) return [];
  // Only when nothing is live and nothing waits on him: while work runs, its plan is the next.
  if (reads.open().length || reads.busy()) return [];
  if (store.db.prepare("SELECT 1 FROM inbox WHERE project_id = ? AND status = 'open' AND kind NOT IN ('information','harness') LIMIT 1").get(projectId)) return [];

  const found: NextCard[] = [];
  const add = (key: string, kind: NextKind, text: string | null, source: string, detail: string | null, at: string, days = NEXT_DAYS) => {
    const t = Date.parse(at);
    if (text && KEY.test(key) && Number.isFinite(t) && t >= now - days * DAY) found.push({ key, kind, text, source, detail, at });
  };

  // idea: one he approved on the Ideas page (src/hub/roles.ts), first, since he asked for it. Its words are the role's:
  // they pass the same name check as any agent's, and the Start text is the hub's, from the title alone.
  const approved = store.db.prepare("SELECT id, role, title, why, decided_at FROM ideas WHERE project_id = ? AND state = 'approved' ORDER BY decided_at DESC, rowid DESC LIMIT 10").all(projectId) as Row[];
  for (const i of approved) add(`idea:${i.id}`, "idea", shownName(i.title), `Approved idea · ${i.role === "pm" ? "Product" : "Engineer"}`, firstLine(i.why, 120), String(i.decided_at), IDEA_CARD_DAYS);

  // retry: the newest task ended failed, capped or stopped, and nothing has started since.
  const newest = store.db.prepare("SELECT id, request_id, brief, chat_id FROM tasks WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(projectId) as Row | undefined;
  if (newest) {
    const end = store.db.prepare(`SELECT kind, at FROM events WHERE task_id = ? AND kind IN (${ends}) ORDER BY seq DESC LIMIT 1`).get(String(newest.id)) as Row | undefined;
    if (end && ["task_failed", "task_capped", "task_stopped"].includes(String(end.kind))) {
      const v = store.db.prepare("SELECT data FROM events WHERE task_id = ? AND kind = 'verdict' ORDER BY seq DESC LIMIT 1").get(String(newest.id)) as Row | undefined;
      const verdict = v ? (JSON.parse(String(v.data)) as { result?: unknown; text?: unknown }) : null;
      const checkFailed = verdict?.result === "fail";
      const source = checkFailed ? "The check failed" : end.kind === "task_capped" ? "It hit a limit" : end.kind === "task_stopped" ? "It was stopped" : "It failed";
      add(`retry:${newest.id}`, "retry", whatOf(store, newest).text, source, checkFailed ? firstLine(verdict?.text, 120) : null, String(end.at));
    }
  }

  // dropped and left: the plan's steps not done, those a re-plan dropped first.
  const plan = reads.steps();
  if (plan) {
    for (const s of plan.dropped) add(`dropped:${s.kind}:${s.ref}`, "dropped", shownName(s.name), "Dropped from the plan, not done", null, plan.at);
    for (const s of plan.steps) if (!s.done) add(`left:${s.kind}:${s.ref}`, "left", shownName(s.name), "Still to do in the plan", null, plan.at);
  }

  // followUp: next steps the verifier named in a passing verdict of a task of this project that then ended done (one
  // whose commit failed, or that was stopped after the verdict, shows only its retry card).
  const ups = store.db
    .prepare(
      `SELECT f.task_id, f.n, f.text, f.at FROM next_followups f JOIN tasks t ON t.id = f.task_id
       WHERE f.project_id = ? AND t.project_id = f.project_id
         AND (SELECT e.kind FROM events e WHERE e.task_id = f.task_id AND e.kind IN (${ends}) ORDER BY e.seq LIMIT 1) = 'task_done'
       ORDER BY f.at DESC, f.task_id, f.n LIMIT 30`,
    )
    .all(projectId) as Row[];
  for (const f of ups) add(`followUp:${f.task_id}:${f.n}`, "followUp", shownName(f.text), "Named by the verifier", null, String(f.at));

  // defaulted: a question where Hecate took the default answer.
  const defaults = store.db
    .prepare("SELECT id, title, answer, answered_at FROM inbox WHERE project_id = ? AND kind = 'question' AND status = 'answered' AND used_default = 1 ORDER BY answered_at DESC LIMIT 10")
    .all(projectId) as Row[];
  for (const q of defaults) add(`defaulted:${q.id}`, "defaulted", firstLine(q.title, 120), "Hecate took your default answer", firstLine(q.answer), String(q.answered_at));

  // undone: a landing he undid lately that nothing has landed again since (by its title).
  const undone = store.db
    .prepare(
      `SELECT l.id, l.title, u.landed_at AS undone_at FROM landings l JOIN landings u ON u.id = l.undone_by
       WHERE l.project_id = ? AND l.undoes IS NULL
         AND NOT EXISTS (SELECT 1 FROM landings r WHERE r.project_id = l.project_id AND r.rowid > u.rowid AND r.undoes IS NULL AND r.title = l.title)
       ORDER BY u.rowid DESC LIMIT 10`,
    )
    .all(projectId) as Row[];
  for (const l of undone) add(`undone:${l.id}`, "undone", shownName(l.title), "You undid this landing", null, String(l.undone_at), UNDONE_DAYS);

  // His taps take a card away: a dismissal by its key or its words, a Start by its key.
  const dismissed = store.db.prepare("SELECT key, norm FROM next_dismissed WHERE project_id = ?").all(projectId) as Row[];
  const goneKeys = new Set([...dismissed.map((r) => String(r.key)), ...(store.db.prepare("SELECT key FROM next_taken WHERE project_id = ?").all(projectId) as Row[]).map((r) => String(r.key))]);
  const goneWords = new Set(dismissed.map((r) => String(r.norm)));
  const words = new Set<string>();
  const out: NextCard[] = [];
  for (const c of found) {
    const n = normalise(c.text);
    if (goneKeys.has(c.key) || goneWords.has(n) || words.has(n)) continue;
    words.add(n);
    out.push(c);
    if (out.length === NEXT_MAX) break;
  }
  return out;
}

/** Who wrote a card's words, for the orchestrator's frame. One fixed phrase per kind: never the card's own text. */
export const NEXT_ORIGINS: Record<NextKind, string> = {
  idea: "an idea he approved",
  retry: "a task that ended without finishing",
  dropped: "a step dropped from the project's plan",
  left: "a step still to do in the project's plan",
  followUp: "a next step the verifier named",
  defaulted: "a question where Hecate took the default answer",
  undone: "a landing he undid",
};

/** The message a Start puts in the project's chat: written by the hub, the card's words quoted. */
export const suggestionText = (c: NextCard) => `Pick up "${c.text}" (${NEXT_ORIGINS[c.kind]})`;

/** A started card, as pendingFor hands it to the runner: its kind and its name checked again (null if it fails now). */
export function startedCard(json: unknown): { kind: NextKind | null; name: string | null } {
  try {
    const v = JSON.parse(String(json)) as { kind?: unknown; name?: unknown };
    return { kind: (NEXT_KINDS as readonly unknown[]).includes(v.kind) ? (v.kind as NextKind) : null, name: shownName(v.name) };
  } catch {
    return { kind: null, name: null };
  }
}

/**
 * The verifier's follow-ups, read from a passing verdict when the runner posts the task's result: at most
 * FOLLOW_UPS_MAX, each one that passes checkStepName (the rest dropped, never cleaned), only for the task's own project.
 * Anything that errors records nothing.
 */
export function recordFollowUps(store: Store, projectId: unknown, taskId: unknown, data: Record<string, unknown>): void {
  try {
    if (typeof taskId !== "string") return;
    const task = store.task(taskId);
    if (!task || task.projectId !== projectId || !store.project(task.projectId)) return;
    const v = data.verdict as { pass?: unknown; followUps?: unknown } | null | undefined;
    if (!v || v.pass !== true || !Array.isArray(v.followUps)) return;
    const names = v.followUps.slice(0, FOLLOW_UPS_MAX).map(shownName).filter((x): x is string => x !== null);
    store.tx(() => {
      store.db.prepare("DELETE FROM next_followups WHERE task_id = ?").run(task.id);
      // One time for the whole verdict: rows written a millisecond apart would otherwise sort newest first and reverse its order.
      const at = new Date().toISOString();
      names.forEach((text, n) =>
        store.db.prepare("INSERT INTO next_followups (task_id, project_id, n, text, at) VALUES (?, ?, ?, ?, ?)").run(task.id, task.projectId, n, text, at),
      );
    });
  } catch {
    // Fail closed: none recorded.
  }
}

const plainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Start and dismiss: his devices only, an empty body, and only a card the hub offers now. */
export function nextRoutes(route: RouteFn, store: Store, opts: { backlogLimit: number }): void {
  const empty = (b: unknown) => {
    if (!plainObject(b) || Object.keys(b).length) fail(400, "this takes no body: Hecate works the suggestion out itself");
  };
  const offered = (projectId: string, key: string): NextCard => {
    if (!KEY.test(key)) return fail(409, NOT_OFFERED);
    return nextCards(store, projectId).find((c) => c.key === key) ?? fail(409, NOT_OFFERED);
  };

  route("POST", "/v1/projects/:id/next/:key/start", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    empty(b);
    // Like any new request: nothing while five items wait for him.
    const waiting = store.waitingCount();
    if (waiting >= opts.backlogLimit) fail(409, `${waiting} items are waiting for you: answer some before starting more`);
    return store.tx(() => {
      const card = offered(p.id, p.key);
      if (store.db.prepare("SELECT 1 FROM next_taken WHERE key = ?").get(card.key)) fail(409, NOT_OFFERED);
      const id = randomUUID();
      store.db
        .prepare("INSERT INTO chat (id, sender, text, handled, scope, suggestion) VALUES (?, 'suggestion', ?, 0, ?, ?)")
        .run(id, suggestionText(card), p.id, JSON.stringify({ key: card.key, kind: card.kind, name: card.text, ...(card.kind === "idea" ? { ideaId: card.key.slice("idea:".length) } : {}) }));
      try {
        store.db.prepare("INSERT INTO next_taken (key, project_id, message_id) VALUES (?, ?, ?)").run(card.key, p.id, id);
      } catch {
        fail(409, NOT_OFFERED); // the unique key: two taps make one request
      }
      store.phase(id, "message");
      return { messageId: id, key: card.key };
    });
  });

  route("POST", "/v1/projects/:id/next/:key/dismiss", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    empty(b);
    return store.tx(() => {
      const card = offered(p.id, p.key);
      store.db.prepare("INSERT INTO next_dismissed (project_id, key, norm) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(p.id, card.key, normalise(card.text));
      return { ok: true };
    });
  });
}
