// The hub's side of the orchestrator agent: its conversation with him, what wakes it, and the tools its token may
// call. Every tool is checked here, so the limits hold whatever the model asks for:
//   - a task needs a brief with an acceptance command;
//   - one open task per project, and at most MAX_OPEN tasks it started open at once;
//   - no new task while BACKLOG_LIMIT or more items wait for him;
//   - the caps apply to every task it starts and to its own turns (they count against the monthly cap);
//   - it cannot answer an inbox item, change a cap or a budget, or edit a project: no route lets its token.
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { HttpError, folderKey, type Store } from "./db.ts";
import { board } from "./board.ts";
import { RESTING, STATUSES, isStatus, setStatuses, statusOf } from "./status.ts";
import { expand, type Config, type Role } from "./config.ts";
import { workspace } from "./workspace.ts";
import { addChatAttachments, checkAttachments, chooseChatFiles, chatAttachments, copyChatAttachments, type ChatAttachmentInfo } from "./attachments.ts";
import { roomForPictures, storePicture, withPictures } from "./pictures.ts";
import { AUTO, checkChoice } from "../shared/models.ts";
import { joinReasons } from "../shared/sentences.ts";
import { TASK_ENDS, type Budget, type BriefSpec, type Option, type Task } from "../shared/types.ts";

/** Tasks it started that may be open at once. */
export const MAX_OPEN = 8;
/** Items waiting for him at which it may start nothing new. */
export const BACKLOG_LIMIT = 5;
/** Its own questions that may wait for him at once. */
export const MAX_QUESTIONS = 3;
/** The longest message he can send it. */
const MAX_CHAT = 20_000;

export interface ChatMessage {
  id: string;
  at: string;
  /** "step": something the orchestrator did with a tool (started an agent, read a project), with its detail. */
  from: "owner" | "orchestrator" | "step";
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
type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

/** The server's own checks, shared so its rules and the orchestrator's are the same. */
export interface Shared {
  checkSpec: (b: unknown) => BriefSpec;
  briefText: (spec: BriefSpec) => string;
  budgetFor: (store: Store, config: Config, x: { projectId: string }) => Budget;
  checkOptions: (v: unknown) => Option[];
  stopTask: (task: Task) => void;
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
  const get = (key: string): string | null => {
    const r = db.prepare("SELECT value FROM orchestrator WHERE key = ?").get(key) as Row | undefined;
    return r ? String(r.value) : null;
  };
  const set = (key: string, value: string) => db.prepare("INSERT INTO orchestrator (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  /** A message of his with its files, when it has any. */
  const withFiles = (m: ChatMessage, files: Map<string, ChatAttachmentInfo[]>): ChatMessage => (files.has(m.id) ? { ...m, attachments: files.get(m.id) } : m);
  const chat = (limit: number): ChatMessage[] => {
    const rows = db.prepare("SELECT * FROM (SELECT rowid AS n, * FROM chat ORDER BY rowid DESC LIMIT ?) ORDER BY n").all(limit) as Row[];
    const files = chatAttachments(store, rows.map((r) => String(r.id)));
    return rows.map((r) => withFiles({ id: String(r.id), at: String(r.at), from: r.sender === "owner" ? "owner" : "orchestrator", text: String(r.text) }, files));
  };
  /** The conversation with the orchestrator's steps, each placed after the message it came after. */
  const chatWithSteps = (limit: number): ChatMessage[] => {
    const rows = db.prepare("SELECT * FROM (SELECT rowid AS n, * FROM chat ORDER BY rowid DESC LIMIT ?) ORDER BY n").all(limit) as Row[];
    const first = rows.length ? Number(rows[0].n) : 0;
    const steps = db.prepare("SELECT * FROM (SELECT * FROM steps WHERE after >= ? ORDER BY n DESC LIMIT ?) ORDER BY n").all(first, MAX_STEPS_SHOWN) as Row[];
    const files = chatAttachments(store, rows.map((r) => String(r.id)));
    const out: ChatMessage[] = [];
    const stepsAfter = (n: number) => {
      for (const s of steps) if (Number(s.after) === n)
        out.push({ id: `step-${s.n}`, at: String(s.at), from: "step", text: String(s.text), detail: s.detail == null ? null : String(s.detail) });
    };
    if (!rows.length) stepsAfter(0);
    for (const r of rows) {
      out.push(withFiles({ id: String(r.id), at: String(r.at), from: r.sender === "owner" ? "owner" : "orchestrator", text: String(r.text) }, files));
      stepsAfter(Number(r.n));
    }
    return out;
  };
  const latestChat = () => Number((db.prepare("SELECT COALESCE(MAX(rowid), 0) AS n FROM chat").get() as Row).n);
  /**
   * Notes a tool call that worked, after the last message the current turn had when it began (kept when the runner
   * reads what is pending), so a message he sends mid-turn doesn't pull the turn's steps under it.
   */
  const step = (text: string, detail: string | null = null) => {
    const after = Number(get("turnAnchor") ?? latestChat());
    const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
    db.prepare("INSERT INTO steps (after, text, detail) VALUES (?, ?, ?)").run(after, cut(text.replace(/\s+/g, " ").trim(), STEP_TEXT), detail ? cut(detail.trim(), STEP_DETAIL) : null);
  };
  const nameOf = (projectId: string) => store.project(projectId)?.name ?? projectId;
  /** A project the orchestrator may see: the hidden home of his free-standing chats is not one (404, as if it did not exist). */
  const known = (projectId: string) => {
    const p = store.project(projectId);
    // project() does not find the home; naming its id is a 404 and not a folder to register under that name.
    if (!p && store.place(projectId)?.kind === "home") fail(404, "no such project");
    return p;
  };
  const say = (from: "owner" | "orchestrator", text: string): ChatMessage => {
    db.prepare("INSERT INTO chat (id, sender, text, handled) VALUES (?, ?, ?, ?)").run(randomUUID(), from, text, from === "owner" ? 0 : 1);
    return chat(1)[0];
  };
  /** Marks a task as the orchestrator's, tied to the request it came from (for the graph). */
  const markStarted = (taskId: string, requestId: string | null) =>
    db.prepare("UPDATE tasks SET origin = 'orchestrator', request_id = ? WHERE id = ?").run(requestId, taskId);
  /** The message of his a turn says it is answering, if it is one of his: what a task it starts is for. */
  const requestFrom = (v: unknown) =>
    typeof v === "string" && db.prepare("SELECT 1 FROM chat WHERE id = ? AND sender = 'owner'").get(v) ? v : null;
  const openStarted = () =>
    Number(
      (db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE origin = 'orchestrator' AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))`).get() as Row).n,
    );
  const ownTask = (id: string) => {
    const task = store.task(id) ?? fail(404, "no such task");
    const origin = (db.prepare("SELECT origin FROM tasks WHERE id = ?").get(id) as Row).origin;
    if (origin !== "orchestrator") fail(403, "that task is the owner's: only he can stop, retry or message it");
    return task;
  };
  const checkBudget = (projectId: string, budgetUsd: number | null) => {
    if (budgetUsd === null) return;
    const most = Math.min(budgetFor(store, config, { projectId }).remainingUsd, config.perTaskCapUsd);
    if (budgetUsd > most) fail(400, `the brief asks for $${budgetUsd} but only $${most} is left`);
  };
  /** Whether his message the turn answers names the project. */
  const named = (projectId: string, requestId: string | null) => {
    const name = nameOf(projectId).toLowerCase();
    const text = requestId ? String((db.prepare("SELECT text FROM chat WHERE id = ? AND sender = 'owner'").get(requestId) as Row | undefined)?.text ?? "") : "";
    const word = (w: string) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`, "i").test(text);
    return word(name) || word(projectId);
  };
  /** A resting project (inactive, archived) takes new work only when his message the turn answers names it. */
  const wakeOnlyIfAsked = (projectId: string, requestId: string | null) => {
    const s = statusOf(store, projectId);
    if (!s || !RESTING.includes(s.status)) return;
    if (!named(projectId, requestId)) fail(409, `${nameOf(projectId)} is ${s.status}: start nothing there unless he asks for it by name (ask_owner if it seems needed)`);
  };
  const canStart = (projectId: string) => {
    if (store.openTask(projectId)) fail(409, "the project already has an open task: wait for it, message it, or stop it");
    if (openStarted() >= MAX_OPEN) fail(409, `${MAX_OPEN} tasks you started are still open: wait for one to end`);
    const waiting = store.waitingCount();
    if (waiting >= BACKLOG_LIMIT) fail(409, `${waiting} items are waiting for the owner: start nothing new until he has caught up`);
  };

  // His side: the conversation.
  route("GET", "/v1/chat", ["app"], (_r, _b, _p, url) => {
    const n = Number(url.searchParams.get("limit") ?? 100);
    return chatWithSteps(Number.isInteger(n) && n > 0 && n <= 500 ? n : 100);
  });
  route("POST", "/v1/chat", ["app"], (_r, b) => {
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) fail(400, "text is required");
    if (text.length > MAX_CHAT) fail(400, `text is longer than ${MAX_CHAT} characters`);
    // His files are checked before anything is kept, like a task's, and stored with the message.
    const files = checkAttachments(b.attachments);
    return store.tx(() => {
      const m = say("owner", text);
      addChatAttachments(store, m.id, files);
      return withFiles(m, chatAttachments(store, [m.id]));
    });
  });

  // Stopping its run. The runner says when a turn starts and ends (a turn is not the same as a message waiting: it starts
  // when the runner picks the message up); he asks it to stop only while one runs; the runner sees the request on its
  // next look and cuts the turn off, which ends with a "Stopped." reply.
  route("GET", "/v1/orchestrator/run", ["app", "runner"], () => ({ running: get("running") === "1", stopRequested: get("stop_requested") === "1" }));
  route("PUT", "/v1/orchestrator/run", ["runner"], (_r, b) => {
    if (typeof b.running !== "boolean") fail(400, "running must be true or false");
    set("running", b.running ? "1" : "0");
    set("stop_requested", "0");
    return { running: b.running };
  });
  route("POST", "/v1/orchestrator/stop", ["app"], () => {
    if (get("running") !== "1") fail(409, "the orchestrator is not running a turn");
    set("stop_requested", "1");
    return { ok: true };
  });

  // The runner's side: what wakes it, and its reply.
  route("GET", "/v1/orchestrator/pending", ["runner"], () => {
    set("turnAnchor", String(latestChat()));
    const cursor = Number(get("cursor") ?? 0);
    const unread = db.prepare("SELECT id, text, at FROM chat WHERE sender = 'owner' AND handled = 0 ORDER BY rowid").all() as Row[];
    const files = chatAttachments(store, unread.map((r) => String(r.id)));
    const messages = unread.map((r) => ({
      id: String(r.id),
      text: String(r.text),
      at: String(r.at),
      attachments: files.get(String(r.id)) ?? [],
    }));
    const rows = db
      .prepare(
        `SELECT e.seq, e.kind, e.data, t.id AS task_id, t.project_id, p.name FROM events e JOIN tasks t ON t.id = e.task_id JOIN projects p ON p.id = t.project_id
         WHERE t.origin = 'orchestrator' AND e.kind IN (${ends}) AND e.seq > ? ORDER BY e.seq`,
      )
      .all(cursor) as Row[];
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
    const answers = (db.prepare("SELECT * FROM inbox WHERE asked_by = 'orchestrator' AND status = 'answered' AND seen = 0 ORDER BY answered_at").all() as Row[]).map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      answer: String(r.answer),
      usedDefault: Number(r.used_default) === 1,
    }));
    const model = get("orchestratorModel") ?? config.orchestratorModel;
    // A fresh start waits on a handoff note: no session to resume, the note goes first in its prompt.
    const handoff = get("handoff");
    return {
      messages,
      finished,
      answers,
      cursor: rows.reduce((a, r) => Math.max(a, Number(r.seq)), cursor),
      sdkSessionId: handoff ? null : get("sdk_session_id"),
      model,
      handoff,
      compactions: Number(get("compactions") ?? 0),
    };
  });
  /**
   * The record its conversation is checked against: what it started and asked that is still open, his last requests
   * and the decisions he made on its questions. Read after each compaction and for a handoff note; short by design.
   */
  route("GET", "/v1/orchestrator/state", ["runner"], () => ({
    openTasks: (db.prepare("SELECT id, project_id, brief, claimed_at FROM tasks WHERE origin = 'orchestrator' ORDER BY created_at DESC, rowid DESC LIMIT 200").all() as Row[])
      .filter((r) => !store.taskEnded(String(r.id)))
      .slice(0, 20)
      .map((r) => ({ id: String(r.id), projectId: String(r.project_id), project: nameOf(String(r.project_id)), what: String(r.brief).split("\n")[0].slice(0, 200), running: r.claimed_at != null })),
    openQuestions: (db.prepare("SELECT id, project_id, title FROM inbox WHERE asked_by = 'orchestrator' AND status = 'open' ORDER BY rowid LIMIT 20").all() as Row[]).map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      question: String(r.title).slice(0, 300),
    })),
    decisions: (db.prepare("SELECT id, project_id, title, answer FROM inbox WHERE asked_by = 'orchestrator' AND status = 'answered' ORDER BY answered_at DESC LIMIT 10").all() as Row[]).map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      question: String(r.title).slice(0, 200),
      answer: String(r.answer).slice(0, 200),
    })),
    requests: (db.prepare("SELECT id, text, at FROM chat WHERE sender = 'owner' ORDER BY rowid DESC LIMIT 5").all() as Row[]).map((r) => ({ id: String(r.id), text: String(r.text).slice(0, 300), at: String(r.at) })),
    compactions: Number(get("compactions") ?? 0),
  }));
  /**
   * What the runner did to its memory. compacted: one more compaction since the last fresh start; the record was given
   * back to it straight after (as data), with what the summary had dropped. restarted: the session is let go and the
   * next wake-up starts from the note.
   */
  route("POST", "/v1/orchestrator/memory", ["runner"], (_r, b) => {
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    if (b.event === "compacted") {
      const dropped = b.dropped === undefined ? [] : Array.isArray(b.dropped) ? b.dropped.filter((x: unknown) => typeof x === "string").slice(0, 50) : fail(400, "dropped must be a list");
      set("compactions", String(Number(get("compactions") ?? 0) + 1));
      const detail = [text(b.detail, 400), dropped.length ? `The summary had dropped: ${dropped.join("; ")}` : ""].filter(Boolean).join("\n").slice(0, 1500);
      step(dropped.length ? `Summarised its conversation and gave it the record (the summary had dropped ${dropped.length})` : "Summarised its conversation and gave it the record", detail || null);
    } else if (b.event === "restarted") {
      const note = text(b.handoff, 20_000) || fail(400, "handoff is required");
      set("handoff", note);
      set("compactions", "0");
      step("Started afresh from a handoff note", note.slice(0, 1500));
    } else fail(400, "event must be compacted or restarted");
    return { ok: true };
  });
  route("POST", "/v1/orchestrator/turn", ["runner"], (_r, b) => {
    const ids = (v: unknown): string[] => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : fail(400, "ids must be a list of strings"));
    if (!Number.isInteger(b.cursor) || b.cursor < 0) fail(400, "cursor must be a whole number");
    const messages = ids(b.messages);
    const answers = ids(b.answers);
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const id of messages) db.prepare("UPDATE chat SET handled = 1 WHERE id = ? AND sender = 'owner'").run(id);
      for (const id of answers) db.prepare("UPDATE inbox SET seen = 1 WHERE id = ? AND asked_by = 'orchestrator'").run(id);
      if (b.cursor > Number(get("cursor") ?? 0)) set("cursor", String(b.cursor));
      if (typeof b.sdkSessionId === "string" && b.sdkSessionId) {
        // A new session after a handoff: the note has been read.
        if (get("handoff") && b.sdkSessionId !== get("sdk_session_id")) db.prepare("DELETE FROM orchestrator WHERE key = 'handoff'").run();
        set("sdk_session_id", b.sdkSessionId);
      }
      if (typeof b.reply === "string" && b.reply.trim()) say("orchestrator", b.reply.trim().slice(0, MAX_CHAT));
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { ok: true };
  });

  // Its tools.
  route("GET", "/v1/orchestrator/board", ["orchestrator"], async (_r, _b, _p, url) => {
    const b = board(store, config.monthlyCapUsd, Date.now(), config.staleAfterHours);
    const ws = await workspace(expand(config.projectsDir), store.projects());
    const all = url.searchParams.get("all") === "1";
    const shown = all ? b.projects : b.projects.filter((p) => !(p.status && RESTING.includes(p.status.status)));
    const busy = shown.filter((p) => ["queued", "working", "waiting", "checking"].includes(p.state)).length;
    const resting = b.projects.length - b.projects.filter((p) => !(p.status && RESTING.includes(p.status.status))).length;
    step("Looked over your projects", `${shown.length} projects${all ? "" : ` (${resting} resting left out)`}, ${busy} busy, ${store.waitingCount()} waiting for you`);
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
      // Folders he has not made projects yet; start_task with a folder's name registers it.
      folders: ws.projects.filter((f) => !f.hecateId).map((f) => f.name),
    };
  });
  route("GET", "/v1/orchestrator/projects/:id", ["orchestrator"], (_r, _b, p) => {
    const project = known(p.id) ?? fail(404, "no such project");
    const open = store.openTask(project.id);
    const last = db.prepare("SELECT id FROM tasks WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(project.id) as Row | undefined;
    const lastId = open?.id ?? (last ? String(last.id) : null);
    const ended = lastId ? store.taskEnded(lastId) : false;
    step(`Read ${project.name}'s progress`,
      open ? `${open.state?.park ? "waiting for you" : open.claimedAt ? "working" : "queued"}: ${open.brief.split("\n")[0]}`
        : lastId ? (ended ? "its last task has ended" : "no open task") : "no tasks yet");
    return {
      id: project.id,
      name: project.name,
      checkCommand: project.checkCommand,
      openTask: open
        ? { id: open.id, brief: open.brief, running: !!open.claimedAt, state: open.state ? { round: open.state.round, waitingForOwner: !!open.state.park, interrupts: open.state.interrupts } : null }
        : null,
      lastTask: lastId ? { id: lastId, ended: store.taskEnded(lastId), result: store.latestResult(lastId) } : null,
      // Kinds and short facts only: never a transcript.
      recent: store.latestEvents(project.id, 30).map((e) => ({ at: e.at, kind: e.kind, taskId: e.taskId, ...short(e.data) })),
    };
  });
  route("POST", "/v1/orchestrator/tasks", ["orchestrator"], (_r, b) => {
    const spec = checkSpec({ objective: b.objective, acceptance: b.acceptance, owns: b.owns, outOfScope: b.outOfScope, budgetUsd: b.budgetUsd ?? null });
    const given = typeof b.projectId === "string" && b.projectId ? b.projectId : fail(400, "projectId is required");
    // A folder is checked first and registered only once every other check has passed.
    const folder = known(given) ? null : checkFolder(given);
    const projectId = folder ? folder.id : given;
    if (!folder) wakeOnlyIfAsked(projectId, requestFrom(b.requestId));
    canStart(projectId);
    checkBudget(projectId, spec.budgetUsd);
    // His files from the message this is for go with the task (all of them, or the names given).
    const request = requestFrom(b.requestId);
    const files = chooseChatFiles(store, request, b.attachments);
    if (folder) store.upsertProject({ id: folder.id, name: given, path: folder.path, checkCommand: detectCheck(folder.path) });
    let model: string = AUTO;
    try {
      model = checkChoice(b.model, store.modelCatalog());
    } catch (e) {
      fail(400, (e as Error).message);
    }
    // One transaction: a failure while copying the files leaves no task without its Started step.
    const task = store.tx(() => {
      const t = store.addTask({ projectId, goalId: null, brief: briefText(spec), spec, model: model === AUTO ? undefined : model });
      markStarted(t.id, request);
      copyChatAttachments(store, request, t.id, files);
      return t;
    });
    step(`Started agent in ${nameOf(projectId)}`, `${spec.objective}\ndone when: ${spec.acceptance}${files.length ? `\nfiles: ${files.join(", ")}` : ""}`);
    return { taskId: task.id, projectId };
  });
  route("POST", "/v1/orchestrator/projects/:id/status", ["orchestrator"], (_r, b, p) => {
    if (!known(p.id)) fail(404, "no such project");
    if (!isStatus(b.status)) fail(400, `status must be one of ${STATUSES.join(", ")}`);
    const why = typeof b.why === "string" && b.why.trim() ? b.why.trim().slice(0, 300) : fail(400, "why is required");
    // Setting a project aside is his call: only when his message names it.
    if (RESTING.includes(b.status) && !named(p.id, requestFrom(b.requestId))) fail(409, `only he sets a project ${b.status}: do it when his message names ${nameOf(p.id)}, or ask him`);
    setStatuses(store, [{ projectId: p.id, status: b.status }], "orchestrator", why);
    step(`Marked ${nameOf(p.id)} ${b.status}`, why);
    return { ok: true };
  });
  route("POST", "/v1/orchestrator/projects/:id/messages", ["orchestrator"], (_r, b, p) => {
    if (!known(p.id)) fail(404, "no such project");
    const open = store.openTask(p.id) ?? fail(409, "the project has no open task");
    ownTask(open.id);
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text || text.length > MAX_CHAT) fail(400, `text is required, up to ${MAX_CHAT} characters`);
    store.addMessage(open, `(From the orchestrator) ${text}`);
    step(`Wrote to the agent in ${nameOf(p.id)}`, text);
    return { taskId: open.id };
  });
  route("POST", "/v1/orchestrator/tasks/:id/stop", ["orchestrator"], (_r, _b, p) => {
    const task = ownTask(p.id);
    if (store.taskEnded(task.id)) fail(409, "the task has already ended");
    stopTask(task);
    step(`Stopped the task in ${nameOf(task.projectId)}`, task.brief.split("\n")[0]);
    return { ok: true };
  });
  route("POST", "/v1/orchestrator/tasks/:id/retry", ["orchestrator"], (_r, _b, p) => {
    const task = ownTask(p.id);
    if (!store.taskEnded(task.id)) fail(409, "the task is still open");
    const asked = (db.prepare("SELECT request_id FROM tasks WHERE id = ?").get(task.id) as Row).request_id;
    wakeOnlyIfAsked(task.projectId, typeof asked === "string" ? asked : null);
    canStart(task.projectId);
    checkBudget(task.projectId, task.spec?.budgetUsd ?? null);
    const again = store.addTask({ projectId: task.projectId, goalId: task.goalId, brief: task.brief, spec: task.spec, model: task.model, chatId: store.chatStillOpen(task.chatId) });
    // A retry belongs to the same request as the task it repeats.
    const was = (db.prepare("SELECT request_id FROM tasks WHERE id = ?").get(task.id) as Row).request_id;
    markStarted(again.id, typeof was === "string" ? was : null);
    step(`Started ${nameOf(task.projectId)}'s task again`, task.brief.split("\n")[0]);
    return { taskId: again.id };
  });
  route("POST", "/v1/orchestrator/ask", ["orchestrator"], (_r, b) => {
    if (!known(String(b.projectId))) fail(404, "no such project");
    const title = typeof b.question === "string" ? b.question.trim() : "";
    if (!title || title.length > 500) fail(400, "question is required, up to 500 characters");
    const choices = checkOptions(b.options);
    const def = typeof b.default === "string" ? b.default : fail(400, "default is required");
    if (!choices.some((o) => o.label === def)) fail(400, "default must be one of the options");
    const asked = Number((db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE asked_by = 'orchestrator' AND status = 'open'").get() as Row).n);
    if (asked >= MAX_QUESTIONS) fail(409, `${asked} of your questions are still waiting for him: wait for his answers`);
    const waiting = store.waitingCount();
    if (waiting >= BACKLOG_LIMIT) fail(409, `${waiting} items are waiting for the owner: ask nothing more until he has caught up`);
    const path = known(String(b.projectId))!.path;
    return store.tx(() => {
      if (b.picture != null || choices.some((o) => (o as { picture?: unknown }).picture != null)) roomForPictures(store, String(b.projectId));
      const options = withPictures(store, path, choices);
      const image = b.picture == null ? null : storePicture(store, path, b.picture);
      const item = store.addInbox({ projectId: String(b.projectId), kind: "question", title, options, defaultLabel: def, group: "orchestrator", image });
      db.prepare("UPDATE inbox SET asked_by = 'orchestrator' WHERE id = ?").run(item.id);
      step(`Asked you about ${nameOf(String(b.projectId))}`, `${title}\n${options.map((o) => (o.label === def ? `${o.label} (suggested)` : o.label)).join(" · ")}`);
      return { itemId: item.id };
    });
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
