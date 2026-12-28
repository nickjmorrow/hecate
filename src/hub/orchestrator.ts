// The hub's side of the orchestrator agent: its conversation with him, what wakes it, and the tools its token may
// call. Every tool is checked here, so the limits hold whatever the model asks for:
//   - a task needs a brief with an acceptance command and owned paths (plain paths in his folder, through no link);
//   - per project: one open task in Main (his folder), plus workers in clones of their own up to chatsPerProject; a
//     worker whose owned paths meet another open task's waits for it (checked when it starts, from the state then);
//   - at most MAX_OPEN tasks it started open at once; no new task while BACKLOG_LIMIT or more items wait for him;
//   - the caps are checked inside the one transaction that makes the task, so two calls at once can't both pass;
//   - the caps apply to every task it starts and to its own turns (they count against the monthly cap);
//   - only the global orchestrator hands a request on (delegate), and only his own words, copied by the hub;
//   - it cannot answer an inbox item, change a cap or a budget, or edit a project: no route lets its token.
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { HttpError, folderKey, waitingForWords, type Store } from "./db.ts";
import { board } from "./board.ts";
import { RESTING, STATUSES, isStatus, setStatuses, statusOf } from "./status.ts";
import { expand, type Config, type Role } from "./config.ts";
import type { RouteOpts } from "./server.ts";
import { QUICK_BUDGET_USD, QUICK_MAX_FILES, literalPath, protectedFiles, quickCheckFor } from "./quick.ts";
import { workspace } from "./workspace.ts";
import { addChatAttachments, checkAttachments, chooseChatFiles, chatAttachments, copyChatAttachments, type ChatAttachmentInfo } from "./attachments.ts";
import { roomForPictures, storePicture, withPictures } from "./pictures.ts";
import { AUTO, checkChoice } from "../shared/models.ts";
import { joinReasons } from "../shared/sentences.ts";
import { CHAT_ENDS, TASK_ENDS, type Budget, type BriefSpec, type Option, type Task, type WorkerPlace } from "../shared/types.ts";
import { ownsRefusedOnDisk } from "../shared/owns.ts";
import { onlyKeys, setPlan } from "./plans.ts";
import { startedCard } from "./nownext.ts";
import { linkIdea } from "./roles.ts";
import { SID_RE, replyText } from "../shared/live.ts";

/** Tasks it started that may be open at once. */
export const MAX_OPEN = 8;
/** Items waiting for him at which it may start nothing new. */
export const BACKLOG_LIMIT = 5;
/** Its own questions that may wait for him at once. */
export const MAX_QUESTIONS = 3;
/** The longest an orchestrator's question may wait before the hub goes ahead with its default. */
export const MAX_GO_AHEAD_HOURS = 72;
/** The longest message he can send it. */
const MAX_CHAT = 20_000;

export interface ChatMessage {
  id: string;
  at: string;
  /**
   * "step": something the orchestrator did with a tool (started an agent, read a project), with its detail.
   * "delegated": one of his messages from the main chat, copied word for word into a project's chat by the hub.
   * "suggestion": a Next card he started (src/hub/nownext.ts): the hub's words, quoting an agent's.
   */
  from: "owner" | "orchestrator" | "step" | "delegated" | "suggestion";
  text: string;
  detail?: string | null;
  /** Files he attached to this message (his messages only). */
  attachments?: ChatAttachmentInfo[];
}

/** How long a step's line and its detail may be. */
const STEP_TEXT = 160;
const STEP_DETAIL = 600;
/** The most steps one read of the conversation returns (the newest), whatever its window of messages. */
const MAX_STEPS_SHOWN = 2000;

type Row = Record<string, unknown>;
type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL, role: Role | null, scope: string | null) => unknown, opts?: RouteOpts) => void;

/**
 * What a route answers when it touches no one project and its handler narrows what a scoped token sees. A symbol, not a
 * string: a string can come from a request (a body's projectId, a URL), a symbol never can, so no input can equal it.
 */
export const ANY_PROJECT: unique symbol = Symbol("any project");
/** The most orchestrator turns that run at once: the global one, and one project's. */
export const MAX_TURNS_AT_ONCE = 2;

/** The orchestrator's key-value rows for one scope: '' (global) keeps the plain key, a project's is namespaced. */
const keyFor = (scope: string, key: string) => (scope ? `s:${scope}:${key}` : key);

/** How many orchestrator turns are running now, not counting `except` (a scope). */
export function runningTurns(store: Store, except: string | null = null): number {
  const rows = store.db.prepare("SELECT key FROM orchestrator WHERE value = '1' AND (key = 'running' OR key LIKE 's:%:running')").all() as Row[];
  const skip = except === null ? null : keyFor(except, "running");
  return rows.filter((r) => String(r.key) !== skip).length;
}

/**
 * A quick edit's result, put in the project's chat the moment the task ends well: shown inline, with no second
 * orchestrator turn. A failure is not posted here: it wakes the orchestrator, which decides what to tell him.
 */
export function postQuickResult(store: Store, taskId: string, data: Record<string, unknown>): void {
  const task = store.task(taskId);
  if (!task?.spec?.quick) return;
  const row = store.db.prepare("SELECT origin, orch_scope FROM tasks WHERE id = ?").get(taskId) as Row;
  const scope = String(row.orch_scope);
  // The main orchestrator's quick edit is posted too (in its own conversation, scope ''): pendingFor never wakes it for this task_done.
  if (row.origin !== "orchestrator") return;
  const files = store.latestResult(taskId)?.filesChanged ?? [];
  const cost = store.spent({ taskId });
  const said = String(data.summary ?? "Done.").replace(/\s+/g, " ").trim().slice(0, 300);
  // The worker's own words, in quotes and labelled as its report: the orchestrator did not say this and has not checked it.
  const text = `Quick edit finished. The worker reports: "${said}" ${files.length ? `(${files.slice(0, 3).join(", ")}${files.length > 3 ? ", …" : ""}; ` : "("}$${cost.toFixed(2)}${data.commit ? `, commit ${String(data.commit)}` : ""})`;
  store.db.prepare("INSERT INTO chat (id, sender, text, handled, scope) VALUES (?, 'orchestrator', ?, 1, ?)").run(randomUUID(), text, scope);
  store.phase(taskId, "posted");
}

/** The server's own checks, shared so its rules and the orchestrator's are the same. */
export interface Shared {
  checkSpec: (b: unknown) => BriefSpec;
  briefText: (spec: BriefSpec) => string;
  budgetFor: (store: Store, config: Config, x: { projectId: string }) => Budget;
  checkOptions: (v: unknown) => Option[];
  stopTask: (task: Task) => void;
  /** Live replies: his Stop of a turn cuts its streams; a turn's posted reply takes their place. */
  live?: { stopScope(scope: string): void; turnDone(scope: string, sid: string | null): void };
}

/**
 * Stores an orchestrator's reply in its conversation, cut by the same function as every reply (replyText). A reply
 * that was streamed is stored with its stream's id as its row id, so the app swaps the live row for it, and the same
 * reply is never stored twice (his Stop stores the reply so far; the runner's later post of it is then left out).
 */
export function storeReply(store: Store, scope: string, text: string, id: string | null = null): void {
  const t = replyText(text.trim()).text.trim();
  if (!t) return;
  store.db.prepare("INSERT INTO chat (id, sender, text, handled, scope) VALUES (?, 'orchestrator', ?, 1, ?) ON CONFLICT(id) DO NOTHING").run(id ?? randomUUID(), t, scope);
}

/**
 * His Stop of a turn that was streaming: the reply so far is stored now, and marked as this turn's reply, so the
 * runner's own post of the turn (under whichever stream it names) stores nothing more. A new turn clears the mark.
 */
export function storeStoppedReply(store: Store, scope: string, text: string, id: string): void {
  storeReply(store, scope, text, id);
  store.db.prepare("INSERT INTO orchestrator (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(keyFor(scope, "stopped_reply"), id);
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

/**
 * The check command for a folder with none set: `scripts/check`, then the usual test commands. Null when nothing
 * fits; the brief then has to say how to prove the work.
 */
export function detectCheck(path: string): string | null {
  const has = (f: string) => existsSync(join(path, f));
  if (has("scripts/check")) return "scripts/check";
  if (has("package.json")) {
    try {
      const pkg = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
      const t = pkg?.scripts?.test;
      if (typeof t === "string" && t.trim() && !/no test specified/.test(t)) return "npm test";
    } catch {}
  }
  if (has("Cargo.toml")) return "cargo test";
  if (has("go.mod")) return "go test ./...";
  if (has("pyproject.toml") || has("pytest.ini")) return "python3 -m pytest -q";
  if (has("Package.swift")) return "swift test";
  if (has("Makefile") && /^test:/m.test(readFileSync(join(path, "Makefile"), "utf8"))) return "make test";
  return null;
}

/** A project id from a folder name: lower case letters, digits and dashes. */
export function idFor(name: string): string {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (/^[a-z0-9]/.test(id) ? id : `p-${id}`).slice(0, 40).replace(/-+$/, "");
}

export function orchestratorRoutes(route: RouteFn, store: Store, config: Config, shared: Shared): void {
  const { checkSpec, briefText, budgetFor, checkOptions, stopTask } = shared;
  const db = store.db;
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  // Every conversation is one scope: '' is the global orchestrator, a project id is that project's chat. Its rows, its
  // session and its cursor are its own; the caps and the tasks are everyone's.
  const get = (key: string, scope = ""): string | null => {
    const r = db.prepare("SELECT value FROM orchestrator WHERE key = ?").get(keyFor(scope, key)) as Row | undefined;
    return r ? String(r.value) : null;
  };
  const set = (key: string, value: string, scope = "") =>
    db.prepare("INSERT INTO orchestrator (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(keyFor(scope, key), value);
  /** The scope a runner or app route is asked about (?scope=): '' or a real project, else 404 (a free chat is none). */
  const scopeParam = (url: URL): string => {
    const s = url.searchParams.get("scope") ?? "";
    if (s && !store.project(s)) fail(404, "no such project");
    return s;
  };
  /** A message of his with its files, when it has any. */
  const withFiles = (m: ChatMessage, files: Map<string, ChatAttachmentInfo[]>): ChatMessage => (files.has(m.id) ? { ...m, attachments: files.get(m.id) } : m);
  const fromOf = (sender: unknown): ChatMessage["from"] => (sender === "owner" ? "owner" : sender === "delegated" ? "delegated" : sender === "suggestion" ? "suggestion" : "orchestrator");
  const chat = (limit: number, scope = ""): ChatMessage[] => {
    const rows = db.prepare("SELECT * FROM (SELECT rowid AS n, * FROM chat WHERE scope = ? ORDER BY rowid DESC LIMIT ?) ORDER BY n").all(scope, limit) as Row[];
    const files = chatAttachments(store, rows.map((r) => String(r.id)));
    return rows.map((r) => withFiles({ id: String(r.id), at: String(r.at), from: fromOf(r.sender), text: String(r.text) }, files));
  };
  /** The conversation with the orchestrator's steps, each placed after the message it came after. */
  const chatWithSteps = (limit: number, scope = ""): ChatMessage[] => {
    const rows = db.prepare("SELECT * FROM (SELECT rowid AS n, * FROM chat WHERE scope = ? ORDER BY rowid DESC LIMIT ?) ORDER BY n").all(scope, limit) as Row[];
    const first = rows.length ? Number(rows[0].n) : 0;
    const steps = db.prepare("SELECT * FROM (SELECT * FROM steps WHERE scope = ? AND after >= ? ORDER BY n DESC LIMIT ?) ORDER BY n").all(scope, first, MAX_STEPS_SHOWN) as Row[];
    const files = chatAttachments(store, rows.map((r) => String(r.id)));
    const out: ChatMessage[] = [];
    const stepsAfter = (n: number) => {
      for (const s of steps) if (Number(s.after) === n)
        out.push({ id: `step-${s.n}`, at: String(s.at), from: "step", text: String(s.text), detail: s.detail == null ? null : String(s.detail) });
    };
    if (!rows.length) stepsAfter(0);
    for (const r of rows) {
      out.push(withFiles({ id: String(r.id), at: String(r.at), from: fromOf(r.sender), text: String(r.text) }, files));
      stepsAfter(Number(r.n));
    }
    return out;
  };
  const latestChat = (scope = "") => Number((db.prepare("SELECT COALESCE(MAX(rowid), 0) AS n FROM chat WHERE scope = ?").get(scope) as Row).n);
  /**
   * Notes a tool call that worked, after the last message the current turn had when it began (kept when the runner
   * reads what is pending), so a message he sends mid-turn doesn't pull the turn's steps under it.
   */
  const step = (text: string, detail: string | null = null, scope = "") => {
    const after = Number(get("turnAnchor", scope) ?? latestChat(scope));
    const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
    db.prepare("INSERT INTO steps (after, text, detail, scope) VALUES (?, ?, ?, ?)").run(after, cut(text.replace(/\s+/g, " ").trim(), STEP_TEXT), detail ? cut(detail.trim(), STEP_DETAIL) : null, scope);
  };
  const nameOf = (projectId: string) => store.project(projectId)?.name ?? projectId;
  /** A project the orchestrator may see: the hidden home of his free-standing chats is not one (404, as if it did not exist). */
  const known = (projectId: string) => {
    const p = store.project(projectId);
    // project() does not find the home; naming its id is a 404 and not a folder to register under that name.
    if (!p && store.place(projectId)?.kind === "home") fail(404, "no such project");
    return p;
  };
  const say = (from: "owner" | "orchestrator", text: string, scope = ""): ChatMessage => {
    db.prepare("INSERT INTO chat (id, sender, text, handled, scope) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), from, text, from === "owner" ? 0 : 1, scope);
    return chat(1, scope)[0];
  };
  /** Marks a task as the orchestrator's (the scope that started it steers it), tied to the request it came from (for the graph). */
  const markStarted = (taskId: string, requestId: string | null, scope = "") => {
    db.prepare("UPDATE tasks SET origin = 'orchestrator', request_id = ?, orch_scope = ? WHERE id = ?").run(requestId, scope, taskId);
    linkIdea(store, taskId, requestId); // a task for an approved idea he started carries its id
  };
  /**
   * The message of his (in this conversation) a turn says it is answering: what a task it starts is for. In a project's
   * chat that includes one of his messages the main orchestrator handed on (copied by the hub, so still his words), and
   * a Next card he started (the task is tied to it; it names no project, so it never wakes a resting one: see named()).
   */
  const requestFrom = (v: unknown, scope = "") =>
    typeof v === "string" && db.prepare("SELECT 1 FROM chat WHERE id = ? AND sender IN ('owner','delegated','suggestion') AND scope = ?").get(v, scope) ? v : null;
  /**
   * Whether a scope's current turn answers a Next card he started: the request it names is one, or any message the
   * turn holds (not yet marked read by a turn) is one, whatever he sent after it ("thanks" names his message, not the card).
   */
  const answersSuggestion = (requestId: unknown, scope: string) => {
    if (typeof requestId === "string" && db.prepare("SELECT 1 FROM chat WHERE id = ? AND sender = 'suggestion'").get(requestId)) return true;
    return db.prepare("SELECT 1 FROM chat WHERE scope = ? AND sender = 'suggestion' AND handled = 0 LIMIT 1").get(scope) !== undefined;
  };
  const openStarted = () =>
    Number(
      (db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE origin = 'orchestrator' AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))`).get() as Row).n,
    );
  /**
   * A task this token may steer: the orchestrator that started it steers it (message, retry, stop). The global one may
   * also stop any task an orchestrator started. A task of the owner's is his alone, and he overrides both.
   */
  const ownTask = (id: string, scope: string, how: "steer" | "stop") => {
    const task = store.task(id) ?? fail(404, "no such task");
    const row = db.prepare("SELECT origin, orch_scope FROM tasks WHERE id = ?").get(id) as Row;
    if (row.origin !== "orchestrator") fail(403, "that task is the owner's: only he can stop, retry or message it");
    if (scope && task.projectId !== scope) fail(404, "no such task");
    if (String(row.orch_scope) !== scope && !(how === "stop" && !scope)) fail(403, "another orchestrator started that task, so only it (or he) can steer it");
    return task;
  };
  const checkBudget = (projectId: string, budgetUsd: number | null) => {
    if (budgetUsd === null) return;
    const most = Math.min(budgetFor(store, config, { projectId }).remainingUsd, config.perTaskCapUsd);
    if (budgetUsd > most) fail(400, `the brief asks for $${budgetUsd} but only $${most} is left`);
  };
  /** Whether his message the turn answers names the project. */
  const named = (projectId: string, requestId: string | null, scope = "") => {
    const row = requestId ? (db.prepare("SELECT sender, text FROM chat WHERE id = ? AND sender IN ('owner','delegated')").get(requestId) as Row | undefined) : undefined;
    // Writing in a project's own chat names it. A message handed on from the main chat names it only if his words do.
    if (scope && row?.sender === "owner") return true;
    const name = nameOf(projectId).toLowerCase();
    const text = String(row?.text ?? "");
    const word = (w: string) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`, "i").test(text);
    return word(name) || word(projectId);
  };
  /** A resting project (inactive, archived) takes new work only when his message the turn answers names it. */
  const wakeOnlyIfAsked = (projectId: string, requestId: string | null, scope = "") => {
    const s = statusOf(store, projectId);
    if (!s || !RESTING.includes(s.status)) return;
    if (!named(projectId, requestId, scope)) fail(409, `${nameOf(projectId)} is ${s.status}: start nothing there unless he asks for it by name (ask_owner if it seems needed)`);
  };
  /**
   * The caps, checked INSIDE the transaction that makes the task (BEGIN IMMEDIATE, and handlers are synchronous), so two
   * calls at once can't both pass. Global: MAX_OPEN tasks started, BACKLOG_LIMIT items waiting. Per project: one open
   * task in Main; a new worker while fewer than chatsPerProject are open; a turn of an existing worker while it has none.
   * Overlapping owned paths are not refused here: the task waits (claimTask checks them when it would start).
   */
  const canStart = (projectId: string, where: WorkerPlace | { chatId: string }) => {
    if (openStarted() >= MAX_OPEN) fail(409, `${MAX_OPEN} tasks you started are still open: wait for one to end`);
    const waiting = store.waitingCount();
    if (waiting >= BACKLOG_LIMIT) fail(409, `${waiting} items are waiting for the owner: start nothing new until he has caught up`);
    if (where === "main") {
      if (store.mainOpenTask(projectId)) fail(409, "the project's Main already has an open task: wait for it, message it, stop it, or start a worker in a clone (where: clone)");
    } else if (where === "clone") {
      if (store.openCloneChats(projectId) >= config.chatsPerProject) fail(409, `${config.chatsPerProject} workers are open in this project: wait for one to land or close`);
    } else if (store.chatOpenTask(where.chatId)) fail(409, "that worker already has an open task: wait for it, message it, or stop it");
  };
  /**
   * Where a task of the orchestrator runs: in a clone of its own (the default), or as a turn of Main. Main when the
   * switch is off, when it is asked for, or (asked for nothing) when the folder isn't a git repository with a real .git
   * folder (a clone needs one); asked for a clone there, it is refused.
   */
  const placeFor = (v: unknown, path: string): WorkerPlace => {
    if (v !== undefined && v !== null && v !== "clone" && v !== "main") fail(400, "where must be clone or main");
    if (v === "main" || config.orchestratorClones === false) return "main";
    let git = false;
    try {
      git = lstatSync(join(path, ".git"), { throwIfNoEntry: false })?.isDirectory() === true;
    } catch {
      git = false;
    }
    if (git) return "clone";
    if (v === "clone") fail(409, `${basename(path)} isn't a git repository with its own .git folder, so a worker can't have a clone of it: use where "main"`);
    return "main";
  };
  /** Refuses owned paths that pass through a link in his folder, or that can't be checked: fail closed. */
  const ownsOnDisk = (path: string, owns: readonly string[]) => {
    const why = ownsRefusedOnDisk(path, owns);
    if (why) fail(400, `owns refused: ${why}`);
  };
  /** What a task held back by owned paths shows, read from the state now; null when it may start. */
  const waitingFor = (taskId: string) => {
    const b = store.ownsBlocker(taskId);
    return b ? waitingForWords(b.title, b.paths) : null;
  };
  const chatTitle = (objective: string) => objective.split("\n")[0].trim().slice(0, 120) || "Worker";

  // His side: the conversation.
  // `?scope=<project id>` reads or writes that project's chat (its own orchestrator); none is the global one.
  route("GET", "/v1/chat", ["app"], (_r, _b, _p, url) => {
    const n = Number(url.searchParams.get("limit") ?? 100);
    return chatWithSteps(Number.isInteger(n) && n > 0 && n <= 500 ? n : 100, scopeParam(url));
  });
  route("POST", "/v1/chat", ["app"], (_r, b, _p, url) => {
    const scope = scopeParam(url);
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) fail(400, "text is required");
    if (text.length > MAX_CHAT) fail(400, `text is longer than ${MAX_CHAT} characters`);
    // His files are checked before anything is kept, like a task's, and stored with the message.
    const files = checkAttachments(b.attachments);
    return store.tx(() => {
      const m = say("owner", text, scope);
      addChatAttachments(store, m.id, files);
      store.phase(m.id, "message");
      return withFiles(m, chatAttachments(store, [m.id]));
    });
  });

  // Stopping its run. The runner says when a turn starts and ends (a turn is not the same as a message waiting: it starts
  // when the runner picks the message up); he asks it to stop only while one runs; the runner sees the request on its
  // next look and cuts the turn off, which ends with a "Stopped." reply. At most MAX_TURNS_AT_ONCE turns run at once.
  route("GET", "/v1/orchestrator/run", ["app", "runner"], (_r, _b, _p, url) => {
    const scope = scopeParam(url);
    return { running: get("running", scope) === "1", stopRequested: get("stop_requested", scope) === "1" };
  });
  route("PUT", "/v1/orchestrator/run", ["runner"], (_r, b, _p, url) => {
    const scope = scopeParam(url);
    if (typeof b.running !== "boolean") fail(400, "running must be true or false");
    if (b.running && runningTurns(store, scope) >= MAX_TURNS_AT_ONCE) fail(409, `${MAX_TURNS_AT_ONCE} orchestrator turns are already running: wait for one to end`);
    set("running", b.running ? "1" : "0", scope);
    set("stop_requested", "0", scope);
    // A new turn: a Stop's stored reply from an earlier one (whose post never came) doesn't swallow this one's.
    if (b.running) db.prepare("DELETE FROM orchestrator WHERE key = ?").run(keyFor(scope, "stopped_reply"));
    return { running: b.running };
  });
  route("POST", "/v1/orchestrator/stop", ["app"], (_r, _b, _p, url) => {
    const scope = scopeParam(url);
    if (get("running", scope) !== "1") fail(409, "the orchestrator is not running a turn");
    set("stop_requested", "1", scope);
    // Its live reply stops where it stands, and is kept as its reply so far.
    shared.live?.stopScope(scope);
    return { ok: true };
  });

  /** What wakes one orchestrator: his unread messages, tasks it started that ended, and answers to its questions. */
  const pendingFor = (scope: string) => {
    const cursor = Number(get("cursor", scope) ?? 0);
    const unread = db.prepare("SELECT id, text, at, sender, note, suggestion FROM chat WHERE sender IN ('owner','delegated','suggestion') AND handled = 0 AND scope = ? ORDER BY rowid").all(scope) as Row[];
    const files = chatAttachments(store, unread.map((r) => String(r.id)));
    const messages = unread.map((r) => ({
      id: String(r.id),
      // A started card's agent words travel only in `suggestion`, never as message text a runner could read as his.
      text: r.sender === "suggestion" ? "He started one of Hecate's suggestions." : String(r.text),
      at: String(r.at),
      attachments: files.get(String(r.id)) ?? [],
      // His words handed on from the main chat, with the main orchestrator's note kept apart from them.
      ...(r.sender === "delegated" ? { delegated: true, note: r.note == null ? null : String(r.note) } : {}),
      // A Next card he started: its kind and the agent's words it names, checked again; the runner frames them as data.
      ...(r.sender === "suggestion" ? { suggestion: startedCard(r.suggestion) } : {}),
    }));
    // A quick edit that passed has already been shown in the project's chat (postQuickResult): it wakes nothing.
    const rows = db
      .prepare(
        `SELECT e.seq, e.kind, e.data, t.id AS task_id, t.project_id, p.name FROM events e JOIN tasks t ON t.id = e.task_id JOIN projects p ON p.id = t.project_id
         WHERE t.origin = 'orchestrator' AND t.orch_scope = ? AND e.kind IN (${ends}) AND e.seq > ?
         AND NOT (e.kind = 'task_done' AND COALESCE(json_extract(t.spec, '$.quick'), 0) = 1) ORDER BY e.seq`,
      )
      .all(scope, cursor) as Row[];
    return { cursor, messages, rows };
  };
  // The runner's side: what wakes it, and its reply.
  route("GET", "/v1/orchestrator/pending", ["runner"], (_r, _b, _p, url) => {
    const scope = scopeParam(url);
    set("turnAnchor", String(latestChat(scope)), scope);
    const { cursor, messages, rows } = pendingFor(scope);
    const finished = rows.map((r) => {
      const data = JSON.parse(String(r.data));
      const result = store.latestResult(String(r.task_id));
      const checks = result?.checks.map((c) => `${c.name} ${c.ok ? "passed" : "failed"}`).join(", ");
      const verdict = result?.verdict ? `verdict ${result.verdict.pass ? "pass" : "fail"}: ${joinReasons(result.verdict.reasons)}` : "";
      const said = String(data.summary ?? data.reason ?? "").slice(0, 500);
      return {
        taskId: String(r.task_id),
        projectId: String(r.project_id),
        projectName: String(r.name),
        kind: String(r.kind),
        text: [said, checks, verdict, data.commit ? `commit ${data.commit}` : ""].filter(Boolean).join("; ").slice(0, 1500),
        costUsd: store.spent({ taskId: String(r.task_id) }),
      };
    });
    const answers = (db.prepare("SELECT * FROM inbox WHERE asked_by = 'orchestrator' AND asked_scope = ? AND status = 'answered' AND seen = 0 ORDER BY answered_at").all(scope) as Row[]).map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      answer: String(r.answer),
      usedDefault: Number(r.used_default) === 1,
      wentAhead: Number(r.went_ahead) === 1,
    }));
    const model = store.setting("orchestratorModel") ?? config.orchestratorModel;
    // A fresh start waits on a handoff note: no session to resume, the note goes first in its prompt.
    const handoff = get("handoff", scope);
    // The wake-up, for timing a request from his message on (once per message).
    for (const m of messages) if (!db.prepare("SELECT 1 FROM phases WHERE subject = ? AND name = 'wake'").get(m.id)) store.phase(m.id, "wake");
    return {
      messages,
      finished,
      answers,
      cursor: rows.reduce((a, r) => Math.max(a, Number(r.seq)), cursor),
      sdkSessionId: handoff ? null : get("sdk_session_id", scope),
      model,
      handoff,
      compactions: Number(get("compactions", scope) ?? 0),
      // The quick-edit switch, read by the hub: the runner offers quick_edit to the model only while this is true.
      quickEdit: config.quickEdit === true,
      // Several workers per project: whether start_task runs in clones, and how many per project. Its prompt says so.
      clones: config.orchestratorClones !== false,
      workersPerProject: config.chatsPerProject,
      // The folders it may read (read_file, list_files, search_files): a project's own orchestrator its project's
      // folder; the main one his projects folder and every project's folder. The runner adds Hecate's own code and
      // keeps his credentials out of all of them.
      readRoots: scope ? [store.project(scope)!.path] : [...new Set([expand(config.projectsDir), ...store.projects().map((p) => p.path)])],
    };
  });
  /**
   * Which project chats have something waiting for their orchestrator (the runner takes them one at a time, the oldest
   * message first), so it only starts a project's turn when there is one to run. Ids only.
   */
  route("GET", "/v1/orchestrator/scopes", ["runner"], () => {
    const candidates = (db.prepare("SELECT scope AS s, MIN(rowid) AS n FROM chat WHERE scope != '' AND sender IN ('owner','delegated','suggestion') AND handled = 0 GROUP BY scope ORDER BY n").all() as Row[]).map((r) => String(r.s));
    const others = (
      db.prepare("SELECT orch_scope AS s FROM tasks WHERE orch_scope != '' AND origin = 'orchestrator' UNION SELECT asked_scope AS s FROM inbox WHERE asked_scope != '' AND asked_by = 'orchestrator'").all() as Row[]
    ).map((r) => String(r.s));
    const scopes = [...new Set([...candidates, ...others])].filter((s) => store.project(s) && statusOf(store, s)?.status !== "archived");
    return {
      scopes: scopes.filter((s) => {
        const p = pendingFor(s);
        const answered = db.prepare("SELECT 1 FROM inbox WHERE asked_by = 'orchestrator' AND asked_scope = ? AND status = 'answered' AND seen = 0 LIMIT 1").get(s);
        return p.messages.length > 0 || p.rows.length > 0 || !!answered;
      }),
    };
  });
  /**
   * The record its conversation is checked against: what it started and asked that is still open, his last requests
   * and the decisions he made on its questions. Read after each compaction and for a handoff note; short by design.
   */
  route("GET", "/v1/orchestrator/state", ["runner"], (_r, _b, _p, url) => {
    const scope = scopeParam(url);
    return {
      openTasks: (db.prepare("SELECT id, project_id, brief, claimed_at FROM tasks WHERE origin = 'orchestrator' AND orch_scope = ? ORDER BY created_at DESC, rowid DESC LIMIT 200").all(scope) as Row[])
        .filter((r) => !store.taskEnded(String(r.id)))
        .slice(0, 20)
        .map((r) => ({ id: String(r.id), projectId: String(r.project_id), project: nameOf(String(r.project_id)), what: String(r.brief).split("\n")[0].slice(0, 200), running: r.claimed_at != null })),
      openQuestions: (db.prepare("SELECT id, project_id, title FROM inbox WHERE asked_by = 'orchestrator' AND asked_scope = ? AND status = 'open' ORDER BY rowid LIMIT 20").all(scope) as Row[]).map((r) => ({
        id: String(r.id),
        projectId: String(r.project_id),
        question: String(r.title).slice(0, 300),
      })),
      decisions: (db.prepare("SELECT id, project_id, title, answer, went_ahead FROM inbox WHERE asked_by = 'orchestrator' AND asked_scope = ? AND status = 'answered' ORDER BY answered_at DESC LIMIT 10").all(scope) as Row[]).map((r) => ({
        id: String(r.id),
        projectId: String(r.project_id),
        question: String(r.title).slice(0, 200),
        answer: String(r.answer).slice(0, 200),
        ...(Number(r.went_ahead) === 1 ? { by: "nobody answered: went ahead with the default" } : {}),
      })),
      requests: (db.prepare("SELECT id, text, at FROM chat WHERE sender IN ('owner','delegated') AND scope = ? ORDER BY rowid DESC LIMIT 5").all(scope) as Row[]).map((r) => ({ id: String(r.id), text: String(r.text).slice(0, 300), at: String(r.at) })),
      compactions: Number(get("compactions", scope) ?? 0),
    };
  });
  /**
   * What the runner did to its memory. compacted: one more compaction since the last fresh start; the record was given
   * back to it straight after (as data), with what the summary had dropped. restarted: the session is let go and the
   * next wake-up starts from the note.
   */
  route("POST", "/v1/orchestrator/memory", ["runner"], (_r, b, _p, url) => {
    const scope = scopeParam(url);
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    if (b.event === "compacted") {
      const dropped = b.dropped === undefined ? [] : Array.isArray(b.dropped) ? b.dropped.filter((x: unknown) => typeof x === "string").slice(0, 50) : fail(400, "dropped must be a list");
      set("compactions", String(Number(get("compactions", scope) ?? 0) + 1), scope);
      const detail = [text(b.detail, 400), dropped.length ? `The summary had dropped: ${dropped.join("; ")}` : ""].filter(Boolean).join("\n").slice(0, 1500);
      step(dropped.length ? `Summarised its conversation and gave it the record (the summary had dropped ${dropped.length})` : "Summarised its conversation and gave it the record", detail || null, scope);
    } else if (b.event === "restarted") {
      const note = text(b.handoff, 20_000) || fail(400, "handoff is required");
      set("handoff", note, scope);
      set("compactions", "0", scope);
      step("Started afresh from a handoff note", note.slice(0, 1500), scope);
    } else fail(400, "event must be compacted or restarted");
    return { ok: true };
  });
  route("POST", "/v1/orchestrator/turn", ["runner"], (_r, b, _p, url) => {
    const scope = scopeParam(url);
    const ids = (v: unknown): string[] => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : fail(400, "ids must be a list of strings"));
    if (!Number.isInteger(b.cursor) || b.cursor < 0) fail(400, "cursor must be a whole number");
    const messages = ids(b.messages);
    const answers = ids(b.answers);
    // The reply's stream, when it was streamed: only one of this scope's own.
    const sid = b.sid === undefined || b.sid === null ? null : typeof b.sid === "string" && SID_RE.test(b.sid) && b.sid.startsWith(`orch:${scope}/`) ? b.sid : fail(400, "sid must be one of this orchestrator's streams");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const id of messages) db.prepare("UPDATE chat SET handled = 1 WHERE id = ? AND sender IN ('owner','delegated','suggestion') AND scope = ?").run(id, scope);
      for (const id of answers) db.prepare("UPDATE inbox SET seen = 1 WHERE id = ? AND asked_by = 'orchestrator' AND asked_scope = ?").run(id, scope);
      if (b.cursor > Number(get("cursor", scope) ?? 0)) set("cursor", String(b.cursor), scope);
      if (typeof b.sdkSessionId === "string" && b.sdkSessionId) {
        // A new session after a handoff: the note has been read.
        if (get("handoff", scope) && b.sdkSessionId !== get("sdk_session_id", scope)) db.prepare("DELETE FROM orchestrator WHERE key = ?").run(keyFor(scope, "handoff"));
        set("sdk_session_id", b.sdkSessionId, scope);
      }
      // Stopped while streaming: the hub stored the reply so far at his Stop, once; the runner's copy adds nothing.
      const kept = get("stopped_reply", scope);
      if (kept) db.prepare("DELETE FROM orchestrator WHERE key = ?").run(keyFor(scope, "stopped_reply"));
      else if (typeof b.reply === "string" && b.reply.trim()) storeReply(store, scope, b.reply, sid);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    // The turn is over: its live rows give way to the reply just stored (or go, if it streamed none).
    shared.live?.turnDone(scope, sid);
    return { ok: true };
  });

  // Its tools.
  // Each route says which project it touches (scopeOf): a project's own orchestrator reaches only its own project, by
  // construction (the dispatcher answers 404 for anything else, and for any route that declares nothing).
  const ofId = { scopeOf: (p: Record<string, string>) => p.id ?? null };
  const ofBody = { scopeOf: (_p: Record<string, string>, b: any) => (typeof b?.projectId === "string" ? b.projectId : null) };
  /** The project a task is in, for a route named by the task. */
  const ofTask = { scopeOf: (p: Record<string, string>) => store.task(p.id ?? "")?.projectId ?? null };
  route("GET", "/v1/orchestrator/board", ["orchestrator"], async (_r, _b, _p, url, _role, token) => {
    const scope = token ?? "";
    const b = board(store, config.monthlyCapUsd, Date.now(), config.staleAfterHours);
    // A project's orchestrator sees its own project and the spend totals, no other project and no folders.
    const mine = scope ? b.projects.filter((p) => p.id === scope) : b.projects;
    const ws = scope ? null : await workspace(expand(config.projectsDir), store.projects());
    const all = url.searchParams.get("all") === "1";
    const shown = all || scope ? mine : mine.filter((p) => !(p.status && RESTING.includes(p.status.status)));
    const busy = shown.filter((p) => ["queued", "working", "waiting", "checking"].includes(p.state)).length;
    const resting = scope ? 0 : b.projects.length - b.projects.filter((p) => !(p.status && RESTING.includes(p.status.status))).length;
    step("Looked over your projects", `${shown.length} projects${all ? "" : ` (${resting} resting left out)`}, ${busy} busy, ${store.waitingCount()} waiting for you`, scope);
    return {
      spend: { monthUsd: b.spend.monthUsd, monthCapUsd: b.spend.monthCapUsd, perTaskCapUsd: config.perTaskCapUsd },
      waitingForOwner: store.waitingCount(),
      restingLeftOut: all ? 0 : resting,
      projects: shown.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status?.status ?? null,
        state: p.state,
        doing: p.doing,
        lastDone: p.lastDone,
        endReason: p.endReason,
        openItems: p.openItems,
        costUsd: p.costUsd,
        budgetUsd: p.budgetUsd,
        checkCommand: store.project(p.id)?.checkCommand ?? null,
      })),
      // Folders he has not made projects yet; start_task with a folder's name registers it (the global orchestrator only).
      folders: ws ? ws.projects.filter((f) => !f.hecateId).map((f) => f.name) : [],
    };
  }, { scopeOf: () => ANY_PROJECT });
  route("GET", "/v1/orchestrator/projects/:id", ["orchestrator"], (_r, _b, p, _u, _role, token) => {
    const scope = token ?? "";
    const project = known(p.id) ?? fail(404, "no such project");
    // Main's open task (his folder); each worker in its own clone is listed apart, with its own.
    const open = store.mainOpenTask(project.id);
    const workers = store
      .projectChats(project.id)
      .filter((c) => !c.inPlace && c.kind === "build" && !CHAT_ENDS.includes(c.state))
      .map((c) => ({ chatId: c.id, title: c.title, state: c.state, owns: c.owns, note: c.landNote, startedBy: c.startedBy, task: c.openTask ? { id: c.openTask.id, brief: c.openTask.brief, running: c.openTask.running, waitingForOwner: c.openTask.waitingForOwner, waitingFor: c.openTask.running ? null : waitingFor(c.openTask.id) } : null }));
    const last = db.prepare("SELECT id FROM tasks WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(project.id) as Row | undefined;
    const lastId = open?.id ?? (last ? String(last.id) : null);
    const ended = lastId ? store.taskEnded(lastId) : false;
    step(`Read ${project.name}'s progress`,
      open ? `${open.state?.park ? "waiting for you" : open.claimedAt ? "working" : "queued"}: ${open.brief.split("\n")[0]}`
        : lastId ? (ended ? "its last task has ended" : "no open task") : "no tasks yet", scope);
    return {
      id: project.id,
      name: project.name,
      checkCommand: project.checkCommand,
      openTask: open
        ? { id: open.id, brief: open.brief, running: !!open.claimedAt, state: open.state ? { round: open.state.round, waitingForOwner: !!open.state.park, interrupts: open.state.interrupts } : null, waitingFor: open.claimedAt ? null : waitingFor(open.id) }
        : null,
      workers,
      lastTask: lastId ? { id: lastId, ended: store.taskEnded(lastId), result: store.latestResult(lastId) } : null,
      // Kinds and short facts only: never a transcript.
      recent: store.latestEvents(project.id, 30).map((e) => ({ at: e.at, kind: e.kind, taskId: e.taskId, ...short(e.data) })),
    };
  }, ofId);
  /**
   * What a project's orchestrator needs to know about its project: its open tasks (and who started each), its open
   * questions and decisions, and its last 10 landings. Read-only; the global orchestrator may read it too.
   */
  route("GET", "/v1/orchestrator/projects/:id/record", ["orchestrator"], (_r, _b, p, _u, _role, token) => {
    const project = known(p.id) ?? fail(404, "no such project");
    const rows = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Row[];
    const record = {
      id: project.id,
      name: project.name,
      openTasks: rows("SELECT id, brief, claimed_at, origin, orch_scope FROM tasks WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100", project.id)
        .filter((r) => !store.taskEnded(String(r.id)))
        .slice(0, 20)
        .map((r) => ({ id: String(r.id), what: String(r.brief).split("\n")[0].slice(0, 200), running: r.claimed_at != null, startedBy: r.origin === "orchestrator" ? (String(r.orch_scope) ? "project orchestrator" : "main orchestrator") : "owner" })),
      questions: rows("SELECT id, title FROM inbox WHERE project_id = ? AND asked_by = 'orchestrator' AND status = 'open' ORDER BY rowid LIMIT 20", project.id).map((r) => ({ id: String(r.id), question: String(r.title).slice(0, 300) })),
      decisions: rows("SELECT id, title, answer, went_ahead FROM inbox WHERE project_id = ? AND asked_by = 'orchestrator' AND status = 'answered' ORDER BY answered_at DESC LIMIT 10", project.id).map((r) => ({
        id: String(r.id),
        question: String(r.title).slice(0, 200),
        answer: String(r.answer).slice(0, 200),
        ...(Number(r.went_ahead) === 1 ? { by: "nobody answered: went ahead with the default" } : {}),
      })),
      landings: rows("SELECT id, title, landed_at, undone_by FROM landings WHERE project_id = ? ORDER BY rowid DESC LIMIT 10", project.id).map((r) => ({ id: String(r.id), title: String(r.title).slice(0, 200), at: String(r.landed_at), undone: r.undone_by != null })),
    };
    step(`Read ${project.name}'s record`, `${record.openTasks.length} open tasks, ${record.questions.length} questions, ${record.landings.length} landings`, token ?? "");
    return record;
  }, ofId);
  route("POST", "/v1/orchestrator/tasks", ["orchestrator"], (_r, b, _p, _u, _role, token) => {
    const scope = token ?? "";
    const spec = checkSpec({ objective: b.objective, acceptance: b.acceptance, owns: b.owns, outOfScope: b.outOfScope, budgetUsd: b.budgetUsd ?? null });
    const given = typeof b.projectId === "string" && b.projectId ? b.projectId : fail(400, "projectId is required");
    // A folder is checked first and registered only once every other check has passed. A project's orchestrator never
    // registers a folder: its project is the only one it may start work in.
    if (scope && !known(given)) fail(404, "no such project");
    const folder = known(given) ? null : checkFolder(given);
    const projectId = folder ? folder.id : given;
    const path = folder ? folder.path : known(projectId)!.path;
    const request = requestFrom(b.requestId, scope);
    if (!folder) wakeOnlyIfAsked(projectId, request, scope);
    const where = placeFor(b.where, path);
    ownsOnDisk(path, spec.owns);
    checkBudget(projectId, spec.budgetUsd);
    // His files from the message this is for go with the task (all of them, or the names given).
    const files = chooseChatFiles(store, request, b.attachments);
    let model: string = AUTO;
    try {
      model = checkChoice(b.model, store.modelCatalog());
    } catch (e) {
      fail(400, (e as Error).message);
    }
    // One transaction: the caps, the folder made a project, a worker's chat, the task and its Started step stand or fall
    // together, and no other start can come between the check and the insert.
    const task = store.tx(() => {
      if (folder) store.upsertProject({ id: folder.id, name: given, path: folder.path, checkCommand: detectCheck(folder.path) });
      canStart(projectId, where);
      const chatId = where === "clone" ? store.addChat({ projectId, kind: "build", title: chatTitle(spec.objective), inPlace: false, startedBy: "orchestrator", owns: spec.owns }, config).id : null;
      const t = store.addTask({ projectId, goalId: null, brief: briefText(spec), spec, model: model === AUTO ? undefined : model, chatId });
      markStarted(t.id, request, scope);
      copyChatAttachments(store, request, t.id, files);
      store.phase(t.id, "task_created");
      return t;
    });
    const waiting = waitingFor(task.id);
    step(
      `Started agent in ${nameOf(projectId)}`,
      `${spec.objective}\ndone when: ${spec.acceptance}${files.length ? `\nfiles: ${files.join(", ")}` : ""}${where === "clone" ? "\nin a clone of its own" : ""}${waiting ? `\n${waiting}` : ""}`,
      scope,
    );
    return { taskId: task.id, projectId, where, chatId: task.chatId, waitingFor: waiting };
  }, ofBody);
  /**
   * The quick path for a small edit: one or two named files, a small budget, a Haiku worker with no model-picking call
   * and a light check. Same caps as any task. Whether the light check really applies is decided later, by the hub, from
   * the files the diff touched (POST /v1/tasks/:id/quick-path), never from this request.
   */
  route("POST", "/v1/orchestrator/quick", ["orchestrator"], (_r, b, _p, _u, _role, token) => {
    if (config.quickEdit !== true) fail(403, "quick edit is switched off: start a task with a full brief");
    const scope = token ?? "";
    // A suggestion he started is never the quick path: its work gets a full brief and the full verifier.
    if (answersSuggestion(b.requestId, scope)) fail(403, "a suggestion he started is never a quick edit: start a task with a full brief");
    const projectId = typeof b.projectId === "string" && b.projectId ? b.projectId : fail(400, "projectId is required");
    const project = known(projectId) ?? fail(404, "no such project");
    const change =typeof b.change === "string" && b.change.trim() ? b.change.trim() : fail(400, "change is required: what to change, in a sentence or two");
    if (change.length > 2000) fail(400, "change is longer than 2000 characters");
    const files: string[] = Array.isArray(b.files) && b.files.length >= 1 && b.files.length <= QUICK_MAX_FILES && b.files.every((f: unknown) => typeof f === "string")
      ? [...new Set<string>(b.files.map((f: string) => f.trim()))]
      : fail(400, `files must name one or two files (at most ${QUICK_MAX_FILES}): for more, start a task`);
    for (const f of files) if (!literalPath(f)) fail(400, `"${f}" is not a plain file path in the project (no globs, folders, .. or absolute paths): for that, start a task`);
    const guarded = protectedFiles(store, project.id, files);
    if (guarded.length) fail(400, `${guarded[0].file} is ${guarded[0].why}: it can't be a quick edit, start a task for it`);
    const acceptance =
      typeof b.acceptance === "string" && b.acceptance.trim() ? b.acceptance.trim() : project.checkCommand ?? detectCheck(project.path) ?? fail(400, "no acceptance command: the project has no check command, so give one");
    wakeOnlyIfAsked(project.id, requestFrom(b.requestId, scope), scope);
    checkBudget(project.id, QUICK_BUDGET_USD);
    const spec: BriefSpec = { ...checkSpec({ objective: change, acceptance, owns: files, outOfScope: [], budgetUsd: QUICK_BUDGET_USD }), quick: true };
    ownsOnDisk(project.path, spec.owns);
    const request = requestFrom(b.requestId, scope);
    const task = store.tx(() => {
      // A quick edit is always a turn of Main, in place. The caps are checked in this transaction.
      canStart(project.id, "main");
      // Haiku named outright: the model-picking call is skipped.
      const t = store.addTask({ projectId: project.id, goalId: null, brief: briefText(spec), spec, model: "haiku" });
      markStarted(t.id, request, scope);
      store.phase(t.id, "task_created");
      return t;
    });
    step(`Started a quick edit in ${project.name}`, `${change}\nfiles: ${files.join(", ")}\ndone when: ${acceptance}`, scope);
    return { taskId: task.id, projectId: project.id, quick: true };
  }, ofBody);
  route("POST", "/v1/orchestrator/projects/:id/status", ["orchestrator"], (_r, b, p, _u, _role, token) => {
    const scope = token ?? "";
    if (!known(p.id)) fail(404, "no such project");
    if (!isStatus(b.status)) fail(400, `status must be one of ${STATUSES.join(", ")}`);
    const why = typeof b.why === "string" && b.why.trim() ? b.why.trim().slice(0, 300) : fail(400, "why is required");
    // A project's own orchestrator never sets its project aside (it can't make itself inactive or archived): only the main one, or he.
    if (scope && RESTING.includes(b.status)) fail(403, `only the main orchestrator or he sets a project ${b.status}`);
    // Setting a project aside is his call: only when his message names it.
    if (RESTING.includes(b.status) && !named(p.id, requestFrom(b.requestId, scope), scope)) fail(409, `only he sets a project ${b.status}: do it when his message names ${nameOf(p.id)}, or ask him`);
    setStatuses(store, [{ projectId: p.id, status: b.status }], "orchestrator", why);
    step(`Marked ${nameOf(p.id)} ${b.status}`, why, scope);
    return { ok: true };
  }, ofId);
  // A message to one task, named by its id: with several workers in a project, "the project's task" names none.
  route("POST", "/v1/orchestrator/projects/:id/messages", ["orchestrator"], (_r, b, p, _u, _role, token) => {
    const scope = token ?? "";
    if (!known(p.id)) fail(404, "no such project");
    const taskId = typeof b.taskId === "string" && b.taskId ? b.taskId : fail(400, "taskId is required: name the task to write to (read_project lists Main's task and each worker's)");
    const open = ownTask(taskId, scope, "steer");
    if (open.projectId !== p.id) fail(404, "no such task in this project");
    if (store.taskEnded(open.id)) fail(409, "that task has ended");
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text || text.length > MAX_CHAT) fail(400, `text is required, up to ${MAX_CHAT} characters`);
    store.addMessage(open, `(From the orchestrator) ${text}`, [], scope);
    step(`Wrote to the agent in ${nameOf(p.id)}`, text, scope);
    return { taskId: open.id };
  }, ofId);
  /**
   * The global orchestrator hands one of his requests to a project's own orchestrator: the hub copies HIS message, by
   * id, word for word into that project's chat (sender 'delegated', his files with it) and so wakes it. The global one
   * adds at most a one-line note, kept apart from his words; it can't write the request. Only his messages in the main
   * chat can be handed on, each to a project once, and a resting project only when his words name it.
   */
  route("POST", "/v1/orchestrator/delegate", ["orchestrator"], (_r, b, _p, _u, _role, token) => {
    if (token) fail(403, "only the main orchestrator hands a request on: start the workers yourself");
    const projectId = typeof b.projectId === "string" && b.projectId ? b.projectId : fail(400, "projectId is required");
    const project = known(projectId) ?? fail(404, "no such project");
    const requestId = typeof b.requestId === "string" && b.requestId ? b.requestId : fail(400, "requestId is required: the id of his message you are handing on");
    const his = (db.prepare("SELECT id, text FROM chat WHERE id = ? AND sender = 'owner' AND scope = ''").get(requestId) as Row | undefined) ??
      fail(404, "requestId is not one of his messages in the main chat: only his own words can be handed on");
    wakeOnlyIfAsked(project.id, requestId, "");
    const note = b.note == null ? null : typeof b.note === "string" ? b.note.replace(/\s+/g, " ").trim().slice(0, 300) || null : fail(400, "note must be one line of text");
    return store.tx(() => {
      if (db.prepare("SELECT 1 FROM chat WHERE scope = ? AND from_request = ?").get(project.id, requestId)) fail(409, `that request was already handed to ${project.name}`);
      const id = randomUUID();
      db.prepare("INSERT INTO chat (id, sender, text, handled, scope, from_request, note) VALUES (?, 'delegated', ?, 0, ?, ?, ?)").run(id, String(his.text), project.id, requestId, note);
      db.prepare("INSERT INTO chat_attachments (id, message_id, name, type, size, data) SELECT lower(hex(randomblob(16))), ?, name, type, size, data FROM chat_attachments WHERE message_id = ? ORDER BY created_at, rowid").run(id, requestId);
      store.phase(id, "message");
      step(`Handed your request to ${project.name}'s orchestrator`, note, "");
      return { messageId: id, projectId: project.id };
    });
  }, ofBody);
  route("POST", "/v1/orchestrator/tasks/:id/stop", ["orchestrator"], (_r, _b, p, _u, _role, token) => {
    const scope = token ?? "";
    const task = ownTask(p.id, scope, "stop");
    if (store.taskEnded(task.id)) fail(409, "the task has already ended");
    stopTask(task);
    step(`Stopped the task in ${nameOf(task.projectId)}`, task.brief.split("\n")[0], scope);
    // The main orchestrator stopping a project orchestrator's task is written in that project's chat too.
    const by = String((db.prepare("SELECT orch_scope FROM tasks WHERE id = ?").get(task.id) as Row).orch_scope);
    if (by !== scope) step(`The main orchestrator stopped the task in ${nameOf(task.projectId)}`, task.brief.split("\n")[0], by);
    return { ok: true };
  }, ofTask);
  /**
   * Closes a worker it started that has nothing running and no checked work waiting to land (a stale one whose task
   * failed, was stopped or capped), so a retry or a new worker isn't held behind it. His own chats, Main, a chat with a
   * task still open (stop it first) and one whose work waits to land are refused: those are his to decide.
   */
  route("POST", "/v1/orchestrator/chats/:id/close", ["orchestrator"], (_r, _b, p, _u, _role, token) => {
    const scope = token ?? "";
    const c = store.chat(p.id) ?? fail(404, "no such worker");
    if (scope && c.projectId !== scope) fail(404, "no such worker");
    if (c.startedBy !== "orchestrator") fail(403, "that chat is the owner's: only he can close it");
    const by = db.prepare("SELECT orch_scope FROM tasks WHERE chat_id = ? AND origin = 'orchestrator' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(c.id) as Row | undefined;
    if (by && String(by.orch_scope) !== scope && scope) fail(403, "another orchestrator started that worker, so only it (or he) can close it");
    if (["ready", "catching_up"].includes(c.state)) fail(409, "its work is checked and waiting to land: closing it would drop that, so ask him");
    const closed = store.closeChat(c.id);
    step(`Closed a stale worker in ${nameOf(c.projectId)}`, c.title, scope);
    return { chatId: closed.id, state: closed.state };
  }, { scopeOf: (p: Record<string, string>) => store.chat(p.id ?? "")?.projectId ?? null });
  route("POST", "/v1/orchestrator/tasks/:id/retry", ["orchestrator"], (_r, _b, p, _u, _role, token) => {
    const scope = token ?? "";
    const task = ownTask(p.id, scope, "steer");
    if (!store.taskEnded(task.id)) fail(409, "the task is still open");
    const asked = (db.prepare("SELECT request_id FROM tasks WHERE id = ?").get(task.id) as Row).request_id;
    wakeOnlyIfAsked(task.projectId, typeof asked === "string" ? asked : null, scope);
    const path = known(task.projectId)?.path ?? fail(404, "no such project");
    // Its owned paths are checked again: a link may have appeared since. Whether they meet another task's is checked
    // when it would start (claimTask), from the state then, as for any task.
    if (task.spec) ownsOnDisk(path, task.spec.owns);
    const was = task.chatId ? store.chat(task.chatId) : null;
    // One transaction: the check and the insert can't be interleaved with another start.
    const again = store.tx(() => {
      // Per chat: a worker's task again in its clone while that is open, else in a new clone (if it may have one); Main's in Main.
      const open = store.chatStillOpen(task.chatId);
      let chatId: string | null = null;
      if (was && !was.inPlace && open) {
        canStart(task.projectId, { chatId: open });
        chatId = open;
      } else {
        const where = was && !was.inPlace ? placeFor(undefined, path) : "main";
        canStart(task.projectId, where);
        if (where === "clone") chatId = store.addChat({ projectId: task.projectId, kind: "build", title: chatTitle(task.spec?.objective ?? task.brief), inPlace: false, startedBy: "orchestrator", owns: task.spec?.owns ?? [] }, config).id;
      }
      checkBudget(task.projectId, task.spec?.budgetUsd ?? null);
      const t = store.addTask({ projectId: task.projectId, goalId: task.goalId, brief: task.brief, spec: task.spec, model: task.model, chatId });
      // A retry belongs to the same request as the task it repeats.
      markStarted(t.id, typeof asked === "string" ? asked : null, scope);
      return t;
    });
    const waiting = waitingFor(again.id);
    step(`Started ${nameOf(task.projectId)}'s task again`, `${task.brief.split("\n")[0]}${waiting ? `\n${waiting}` : ""}`, scope);
    return { taskId: again.id, chatId: again.chatId, waitingFor: waiting };
  }, ofTask);
  /**
   * Its plan (set_plan): the main orchestrator writes the global plan, a project's orchestrator its own project's (its
   * token names it, and the dispatcher refuses any other). Steps only: the hub numbers the version and marks steps done.
   */
  route("POST", "/v1/orchestrator/plan", ["orchestrator"], (_r, b, _p, _u, _role, token) => {
    const scope = token ?? "";
    if (typeof b !== "object" || b === null || Array.isArray(b)) fail(400, "the body is {steps}");
    onlyKeys(b, ["steps", "projectId"], "set_plan");
    if (!scope && b.projectId !== undefined) fail(403, "the main orchestrator writes its own plan only: a project's plan is its own orchestrator's");
    if (scope && b.projectId !== scope) fail(404, "not found");
    const view = setPlan(store, scope ? { kind: "project", projectId: scope } : { kind: "global" }, b.steps, scope ? `orchestrator:${scope}` : "orchestrator");
    step(view.version === 1 ? "Set its plan" : "Changed its plan", `${view.done} of ${view.total} done: ${(b.steps as { name: string }[]).map((s) => s.name).join(" · ")}`, scope);
    return view;
  }, { scopeOf: (_p, b) => (typeof b?.projectId === "string" ? b.projectId : null) });
  route("POST", "/v1/orchestrator/ask", ["orchestrator"], (_r, b, _p, _u, _role, token) => {
    const scope = token ?? "";
    if (!known(String(b.projectId))) fail(404, "no such project");
    const title = typeof b.question === "string" ? b.question.trim() : "";
    if (!title || title.length > 500) fail(400, "question is required, up to 500 characters");
    const choices = checkOptions(b.options);
    const def = typeof b.default === "string" ? b.default : fail(400, "default is required");
    if (!choices.some((o) => o.label === def)) fail(400, "default must be one of the options");
    // Going ahead on the default when he hasn't answered: whole hours, 1 to 72. The hub can't judge a question's words, so
    // "only for what is easy to undo" is the prompt's rule; what a default it went ahead with lets the orchestrator do is
    // bounded by its tools (no answering approvals, no pushes, no deletes outside a worker's box). It is never told he agreed.
    const goAhead = b.goAheadAfterHours == null ? null : typeof b.goAheadAfterHours === "number" ? b.goAheadAfterHours : NaN;
    if (goAhead !== null && !(Number.isInteger(goAhead) && goAhead >= 1 && goAhead <= MAX_GO_AHEAD_HOURS)) fail(400, `goAheadAfterHours must be a whole number of hours from 1 to ${MAX_GO_AHEAD_HOURS}`);
    // The caps count every orchestrator's questions and everything waiting for him, whoever asked.
    const asked = Number((db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE asked_by = 'orchestrator' AND status = 'open'").get() as Row).n);
    if (asked >= MAX_QUESTIONS) fail(409, `${asked} of your questions are still waiting for him: wait for his answers`);
    const waiting = store.waitingCount();
    if (waiting >= BACKLOG_LIMIT) fail(409, `${waiting} items are waiting for the owner: ask nothing more until he has caught up`);
    const path = known(String(b.projectId))!.path;
    return store.tx(() => {
      if (b.picture != null || choices.some((o) => (o as { picture?: unknown }).picture != null)) roomForPictures(store, String(b.projectId));
      const options = withPictures(store, path, choices);
      const image = b.picture == null ? null : storePicture(store, path, b.picture);
      const notice = goAhead === null ? null : `If you haven't answered within ${goAhead} ${goAhead === 1 ? "hour" : "hours"}, it goes ahead with "${def}".`;
      const item = store.addInbox({ projectId: String(b.projectId), kind: "question", title, detail: notice, options, defaultLabel: def, group: "orchestrator", image });
      const at = goAhead === null ? null : new Date(Date.now() + goAhead * 3_600_000).toISOString();
      db.prepare("UPDATE inbox SET asked_by = 'orchestrator', asked_scope = ?, go_ahead_at = ? WHERE id = ?").run(scope, at, item.id);
      step(`Asked you about ${nameOf(String(b.projectId))}`, `${title}\n${options.map((o) => (o.label === def ? `${o.label} (suggested)` : o.label)).join(" · ")}${notice ? `\n${notice}` : ""}`, scope);
      return { itemId: item.id, goAheadAt: at };
    });
  }, ofBody);

  // Timing of a request, from his message to the result shown: the stages noted for the task and for the message it
  // came from, in order, with the time since the one before. (His devices and the runner read it; nothing decides on it.)
  route("GET", "/v1/tasks/:id/timing", ["app", "runner"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    const request = (db.prepare("SELECT request_id FROM tasks WHERE id = ?").get(task.id) as Row).request_id;
    const rows = store.phases(typeof request === "string" ? [task.id, request] : [task.id]);
    let prev = rows[0]?.atMs ?? 0;
    return {
      taskId: task.id,
      phases: rows.map((r) => {
        const out = { name: r.name, atMs: r.atMs, sinceMs: r.atMs - prev };
        prev = r.atMs;
        return out;
      }),
      totalMs: rows.length ? rows[rows.length - 1].atMs - rows[0].atMs : 0,
    };
  });
  // The runner notes the stages only it sees (a worker starting, a check ending).
  route("POST", "/v1/tasks/:id/phase", ["runner"], (_r, b, p) => {
    store.task(p.id) ?? fail(404, "no such task");
    if (typeof b.name !== "string" || !/^[a-z_]{1,40}$/.test(b.name)) fail(400, "name must be lower case letters and underscores");
    store.phase(p.id, b.name);
    return { ok: true };
  });
  // A quick edit's worker has finished and the checks passed: may the light check judge it? Decided here, from the
  // files the diff touched as the runner read them from git, never from what the orchestrator asked for.
  route("POST", "/v1/tasks/:id/quick-path", ["runner"], (_r, b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    const files = Array.isArray(b.files) && b.files.every((f: unknown) => typeof f === "string") ? (b.files as string[]) : fail(400, "files must be a list of paths");
    const lines = Number.isInteger(b.changedLines) && b.changedLines >= 0 ? (b.changedLines as number) : null;
    // Unknown (missing or not a list of paths) is the full verifier, never the light one.
    const unseen = Array.isArray(b.unseen) && b.unseen.every((f: unknown) => typeof f === "string") ? (b.unseen as string[]) : null;
    const answer = quickCheckFor(store, task, files, lines, unseen, config.quickEdit === true);
    store.phase(task.id, answer.light ? "quick_light" : "quick_full");
    return answer;
  });

  /**
   * A folder that can be made a project (any project, no setup): a real folder directly in his projects folder, as
   * the workspace lists them. Not hidden, and not a link (which could lead anywhere).
   */
  function checkFolder(name: string): { id: string; path: string } {
    const missing = () => fail(404, `no project or folder named "${name}"`);
    if (name.startsWith(".") || basename(name) !== name) missing();
    const root = resolve(expand(config.projectsDir));
    const path = resolve(root, name);
    if (!existsSync(path) || !lstatSync(path).isDirectory()) missing(); // lstat: a link is not a folder
    if (resolve(realpathSync(path), "..") !== realpathSync(root)) missing();
    const id = idFor(name);
    if (!id || store.place(id)) fail(409, `can't make "${name}" a project: the id ${id || "(empty)"} is taken or empty`);
    // One folder, one project (a landing and a ship wait for each other per project).
    const key = folderKey(path);
    const same = store.projects().find((p) => folderKey(p.path) === key);
    if (same) fail(409, `can't make "${name}" a project: ${same.name} is already the project in this folder`);
    return { id, path };
  }
}

/** An event's data cut to its facts: short strings, numbers and flags. */
function short(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === "string") out[k] = v.length > 200 ? v.slice(0, 199) + "…" : v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  return out;
}
