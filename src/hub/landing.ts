// Landing, the hub's half: a build chat whose turn passed (its check and verifier, in its own clone) becomes ready,
// and the project's chats land one at a time in the order they became ready, each as one merge commit on his
// folder's branch. The runner does the git work (src/runner/landing.ts) and reports each step here; this file keeps
// the queue, the journal of a landing under way, the catch-up turns, the questions to him and the record of every
// landing, with its Undo. Landing never pushes, never touches a remote, never runs the ship recipe and never queues a
// ship: Ship (with its privacy scan) stays the only way out of his folder.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unrunDigest } from "../runner/check.ts";
import { validCheckFile } from "../runner/judged.ts";
import { CHAT_ENDS, TASK_ENDS, type HubEvent, type InboxItem, type Landing, type ProjectChat } from "../shared/types.ts";
import { HttpError, folderKey, type Store } from "./db.ts";
import type { Config, Role } from "./config.ts";
import { isOwnRepo } from "../runner/selfrepo.ts";
import { isRisky } from "../shared/risky.ts";
import { ownsCover, pathTextRefusal } from "../shared/owns.ts";
import { LAND_LEASE_MS, landingHeldSql, recipe, sharedNote } from "./ship.ts";

export { landingHeldSql };
import { alwaysWaitsText, fileAlwaysWaits, plain } from "../runner/landwaits.ts";

type Row = Record<string, unknown>;
type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

/** The model a catch-up turn runs on: resolving conflicts needs a capable model, never Haiku. */
export const CATCH_UP_MODEL = "sonnet";
/** Failed catch-ups in a row before the chat stops and asks him. */
export const MAX_CATCH_UPS = 2;
/**
 * Catch-ups a chat takes in all since the latest turn of his, passed or not: then it stops and asks him. A catch-up that
 * passes never starts the count again (a base that keeps moving would otherwise catch up for ever); only his own new turn does.
 */
export const MAX_CATCH_UPS_TOTAL = 3;
/** A chat waiting this long to land: he is told once, naming why (nothing to answer). */
export const LONG_WAIT_MS = 30 * 60_000;
/** Folder-busy checks that failed in a row before he is told (each failure is a wait, never a landing). */
export const BUSY_ERRORS_TOLD = 3;
/**
 * The first line of the turn Hecate starts when he answers "Redo it on top", for the agent. The hub tells that turn by
 * its git step (`{ op: "catch_up", redo: true }`), never by its words, and counts it as a turn of his.
 */
export const REDO_MARK = "This is a redo turn.";
/** His answers to a conflict, by position: redo on top of the other work (the default), an agent merges again, close. */
export const LAND_MERGE_AGAIN = "Let an agent try the merge again";
/** The command a conflict question carries, so his answer is read by position. */
// The same word as db.ts's LAND_CONFLICT (a literal: db.ts imports this module, so its values aren't ready at load).
const CONFLICT_ASKED = "land-conflict";
/** His answers to a landing that stopped. */
export const LAND_RETRY = "Try again";
export const LAND_CLOSE = "Close the chat";
export const LAND_LEAVE = "Leave it for now";
/** His OK for a chat held because it changes files that can change what runs as him. */
export const LAND_OK = "Land it";
/** Marks the turns Hecate starts for a landing (the agent and the verifier read them). */
export const CATCH_UP_MARK = "This is a catch-up turn.";
export const UNDO_MARK = "This is an undo turn.";

export interface LandingOptions {
  /** How long a chat waiting for his folder waits before its gates are tried again (default 15 s). */
  retryMs: number;
  /** Whether one of his Claude Code chats is active in the folder now: why, or null (default: chats.ts's busy signal). */
  folderBusy: (path: string) => Promise<string | null>;
}

/** What the runner is handed to land one chat. */
export interface LandJob {
  /** This hand-out of the job: every report on it carries it, and one carrying another is refused. */
  claim: string;
  chatId: string;
  projectId: string;
  projectPath: string;
  title: string;
  /** The commit message's subject: "Land: <chat title>". */
  subject: string;
  workDir: string;
  branch: string;
  baseBranch: string | null;
  baseCommit: string | null;
  readyCommit: string;
  taskId: string;
  /**
   * Set when a landing of this chat was under way when the runner stopped: his branch's tip before it, the merge commit
   * it made (before moving his branch), the branch, and the files it touches.
   */
  journal: { before: string; merge: string | null; branch: string | null; touched: string[] } | null;
  /** For an Undo's landing: the landing it undoes. */
  undoes: string | null;
  /**
   * Every commit Hecate made on the chat's branch (the only commits a landing brings in), each with what it changes
   * against its first parent as Hecate hashed the checked files ({path: "<mode> <blob>" or null}); null when unknown.
   */
  recorded: { commit: string; manifest: Record<string, string | null> | null }[];
  /** The project's ship recipe: the files its steps run are on the list that waits for his OK. */
  recipe: { steps: string[]; privacyCheck: string | null };
  /** The files on that list he has said may land, as "<path>:<mode>:<blob>". */
  landOk: string[];
  /** Why part of the check couldn't run when readyCommit was judged, or null when all of it did: such a commit lands only on his OK of it. */
  unrun: string | null;
  /** Whether he has OK'd exactly this commit as the turn that judged it left it (always false when `unrun` is null). Kept apart from landOk. */
  unrunOk: boolean;
  /** His setting "land automatically": risky files land without his OK when the check ran and passed (never with `unrun`, never the Swift markers). */
  riskyAuto: boolean;
  /** Whether, by the latest judgement of readyCommit, at least one check ran and every one that ran passed. Auto-landing needs it. */
  checked: boolean;
}

/** How files on Ship's risky list land: "auto" (his choice of 8 Dec 2026) or "wait" for his OK. */
export type RiskyLanding = "auto" | "wait";

/** The stored setting; anything but "auto" (nothing stored, unreadable, unknown) fails closed to "wait". */
export function riskyLanding(store: Store): RiskyLanding {
  return store.setting("riskyLanding") === "auto" ? "auto" : "wait";
}

export function setRiskyLanding(store: Store, v: RiskyLanding): void {
  store.setSetting("riskyLanding", v);
}

/**
 * On a hub's first start (nothing stored) writes his answered choice of 8 Dec 2026, "auto", explicitly, once, and says
 * so. From then on the stored value is the only truth: a stored "wait" (or anything unknown) is never touched.
 */
export function ensureRiskyLanding(store: Store, log: (line: string) => void = (l) => console.log(l)): void {
  if (store.setting("riskyLanding") !== null) return;
  setRiskyLanding(store, "auto");
  log('landing: stored "auto" for the setting "Land files that run on their own" (your choice of 8 Dec 2026); change it in Settings');
}

const NOTE_NAMES = 4;

/** Each file that landed on his setting, with why it is on the list, as the landing's note says it. Safe to show: names are escaped and cut. */
export function autoLandedNote(list: { file: string; why: string }[], checked = true): string | null {
  if (!list.length) return null;
  // The first few names fit a row of the Activity list; the full list is the landing's own `autoLanded` (GET /v1/landings/:id), which the apps show when the row is tapped.
  const shown = list.slice(0, NOTE_NAMES).map((f) => `${plain(f.file, 200)}: ${plain(f.why, 120)}`).join("; ");
  // Said plainly when nothing but the verifier read them: no check ran on this work (a project with none, or its check files were changed).
  // A file the ship recipe runs is never exercised by the project's check, so it is said of those files even when a check ran.
  const how = !checked
    ? " No check ran on this work; only the independent verifier read it."
    : list.some((f) => /ship recipe runs/.test(f.why))
      ? " The check doesn't test what the ship recipe does with these files. Only the independent verifier read them."
      : "";
  const note = `Landed without waiting for your OK, as your setting says.${how} ${shown}${list.length > NOTE_NAMES ? `; and ${list.length - NOTE_NAMES} more (tap the row to see all of them)` : ""}`;
  return note.length > 1500 ? `${note.slice(0, 1499)}…` : note;
}

/**
 * What a runner reports as landed automatically: a list of {file, why}, anything else dropped; with `touched`, only
 * files the landing touches (the runner's list is never taken on trust).
 */
function autoList(v: unknown, touched?: string[]): { file: string; why: string }[] {
  if (!Array.isArray(v)) return [];
  const among = touched ? new Set(touched) : null;
  return v
    .filter((x): x is { file: string; why: string } => typeof x?.file === "string" && typeof x?.why === "string" && x.file.length <= 4096 && (!among || among.has(x.file)))
    .slice(0, 5000)
    .map((x) => ({ file: x.file, why: x.why.slice(0, 200) }));
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

const SHA = /^[0-9a-f]{40,64}$/;
const now = () => new Date().toISOString();

function toLanding(r: Row): Landing {
  let auto: { file: string; why: string }[] = [];
  try {
    auto = r.auto_landed == null ? [] : autoList(JSON.parse(String(r.auto_landed)));
  } catch {
    auto = [];
  }
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    chatId: String(r.chat_id),
    taskId: String(r.task_id),
    title: String(r.title),
    mergeCommit: String(r.merge_commit),
    before: String(r.before),
    chatCommit: String(r.chat_commit),
    branch: String(r.branch),
    files: JSON.parse(String(r.files)),
    landedAt: String(r.landed_at),
    undoChatId: r.undo_chat_id == null ? null : String(r.undo_chat_id),
    undoneBy: r.undone_by == null ? null : String(r.undone_by),
    undoes: r.undoes == null ? null : String(r.undoes),
    autoLanded: auto,
    note: autoLandedNote(auto, r.auto_checked !== 0),
  };
}

export function landing(store: Store, id: string): Landing | null {
  const r = store.db.prepare("SELECT * FROM landings WHERE id = ?").get(id) as Row | undefined;
  return r ? toLanding(r) : null;
}

/** A project's landings, newest first. */
export function landings(store: Store, projectId: string, limit = 100): Landing[] {
  return (store.db.prepare("SELECT * FROM landings WHERE project_id = ? ORDER BY landed_at DESC, rowid DESC LIMIT ?").all(projectId, limit) as Row[]).map(toLanding);
}

/** The landing of a chat's work, if it has landed. */
export function landingOfChat(store: Store, chatId: string): Landing | null {
  const r = store.db.prepare("SELECT * FROM landings WHERE chat_id = ?").get(chatId) as Row | undefined;
  return r ? toLanding(r) : null;
}

/** A project's landing queue: chats ready, landing or catching up, in the order they became ready. */
export function landingQueue(store: Store, projectId: string): ProjectChat[] {
  const rows = store.db
    .prepare("SELECT id FROM chats WHERE project_id = ? AND in_place = 0 AND state IN ('ready','landing','catching_up') ORDER BY ready_at, rowid")
    .all(projectId) as Row[];
  return rows.map((r) => store.chat(String(r.id))!);
}

/** Whether, by the latest judgement of this commit, a check ran and everything that ran passed (recorded at the turn's end). */
function checkRan(store: Store, chatId: string, commit: unknown): boolean {
  return (store.db.prepare("SELECT check_ran FROM chat_commits WHERE chat_id = ? AND commit_id = ?").get(chatId, String(commit)) as Row | undefined)?.check_ran === 1;
}

/**
 * A task's last result lists the project's own check as run, and everything that ran passed. The acceptance command
 * alone doesn't count: the brief (written by an agent) names it, not the owner.
 */
function checksRan(store: Store, taskId: string): boolean {
  const r = store.db.prepare("SELECT data FROM events WHERE task_id = ? AND kind = 'task_result' ORDER BY seq DESC LIMIT 1").get(taskId) as Row | undefined;
  try {
    const checks = (JSON.parse(String(r?.data ?? "{}")) as { checks?: { name?: unknown; ok?: unknown }[] }).checks;
    return Array.isArray(checks) && checks.some((c) => c?.name === "project check") && checks.every((c) => c?.ok === true);
  } catch {
    return false;
  }
}

const chatRow = (store: Store, id: string) => store.db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as Row | undefined;

/**
 * What landing keeps about a chat beside its row in `chats` (kept here, not in db.ts's LANDING_COLUMNS, so this lane
 * changes no file of the store's): the conflict it last caught up for, catch-ups he granted past the cap, how long it has
 * been waiting and whether he was told, and the folder-busy checks that failed in a row.
 */
const tabled = new WeakSet<Store>();
function landingTable(store: Store): void {
  if (tabled.has(store)) return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS chat_landing (
    chat_id TEXT PRIMARY KEY,
    conflict TEXT,
    granted INTEGER NOT NULL DEFAULT 0,
    granted_mark INTEGER NOT NULL DEFAULT 0,
    waiting_since TEXT,
    waiting_told INTEGER NOT NULL DEFAULT 0,
    busy_errors INTEGER NOT NULL DEFAULT 0
  )`);
  tabled.add(store);
}

function extra(store: Store, chatId: string): Row {
  landingTable(store);
  store.db.prepare("INSERT OR IGNORE INTO chat_landing (chat_id) VALUES (?)").run(chatId);
  return store.db.prepare("SELECT * FROM chat_landing WHERE chat_id = ?").get(chatId) as Row;
}

function setExtra(store: Store, chatId: string, column: "conflict" | "granted" | "granted_mark" | "waiting_since" | "waiting_told" | "busy_errors", value: string | number | null): void {
  extra(store, chatId);
  store.db.prepare(`UPDATE chat_landing SET ${column} = ? WHERE chat_id = ?`).run(value, chatId);
}

/**
 * The latest turn of his in the chat (his message, or the redo he chose), as a task's rowid: catch-ups are counted from
 * it. A turn the orchestrator sent is not his, and a catch-up is not a turn.
 */
function turnMark(store: Store, chatId: string): number {
  const r = store.db
    .prepare(
      `SELECT MAX(rowid) AS n FROM tasks WHERE chat_id = ? AND origin = 'owner'
         AND (git_step IS NULL OR (json_extract(git_step, '$.op') = 'catch_up' AND json_extract(git_step, '$.redo') = 1))`,
    )
    .get(chatId) as Row | undefined;
  return Number(r?.n ?? 0);
}

/** Catch-up turns the chat has had since the latest turn of his, passed or failed. Read from the tasks themselves: nothing can set it back. */
export function catchupsTotal(store: Store, chatId: string): number {
  const r = store.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE chat_id = ? AND rowid > ? AND json_extract(git_step, '$.op') = 'catch_up'").get(chatId, turnMark(store, chatId)) as Row;
  return Number(r.n);
}

/** How many catch-ups the chat may have now: the cap, and one more for each time he said "Try again" since his latest turn. */
function catchupsAllowed(store: Store, chatId: string): number {
  const x = extra(store, chatId);
  return MAX_CATCH_UPS_TOTAL + (Number(x.granted_mark) === turnMark(store, chatId) ? Number(x.granted) : 0);
}

/** A conflict the runner found on the merge: the files, and the chats whose landings brought the other side. */
/** `mark`: his turn it came after (one automatic catch-up per turn of his); `task`: the catch-up queued for it. */
type Conflict = { paths: string[]; with: { chatId: string; title: string; merge: string | null }[]; mark: number; task?: string };

function conflictOf(store: Store, chatId: string): Conflict | null {
  try {
    const c = JSON.parse(String(extra(store, chatId).conflict ?? "null"));
    return c && Array.isArray(c.paths) && Array.isArray(c.with) && typeof c.mark === "number" ? (c as Conflict) : null;
  } catch {
    return null;
  }
}

/** The runner's report of a conflict, read as data: only text paths, and only chats of this project that have landed. */
function readConflict(store: Store, projectId: string, v: unknown): Omit<Conflict, "mark"> | null {
  const x = v as { paths?: unknown; by?: unknown } | null;
  if (!x || typeof x !== "object" || !Array.isArray(x.paths)) return null;
  const paths = [...new Set(x.paths.filter((p): p is string => typeof p === "string" && p.length > 0 && p.length <= 4096))].slice(0, 50);
  if (!paths.length) return null;
  const by: Conflict["with"] = [];
  for (const b of Array.isArray(x.by) ? x.by.slice(0, 20) : []) {
    const id = typeof (b as { chatId?: unknown })?.chatId === "string" ? (b as { chatId: string }).chatId : null;
    const other = id ? store.chat(id) : null;
    if (!other || other.projectId !== projectId || by.some((w) => w.chatId === other.id)) continue;
    const landed = landingOfChat(store, other.id);
    if (landed) by.push({ chatId: other.id, title: other.title, merge: landed.mergeCommit });
  }
  return { paths, with: by };
}

const fileList = (paths: string[]) => paths.slice(0, 3).map((p) => plain(p, 200)).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");
const others = (c: { with: Conflict["with"] }) => (c.with.length ? c.with.slice(0, 3).map((w) => plain(w.title, 80)).join(" and ") : "your own latest work");

/** The row while a chat catches up for a conflict: "Merging with <A>: both changed a.ts". */
export function conflictNote(c: { paths: string[]; with: Conflict["with"] }): string {
  return `Merging with ${others(c)}: both changed ${fileList(c.paths)}`;
}

/**
 * A conflict a catch-up couldn't settle (or a second one): the chat stops and he is asked, in plain words, "<B> and <A>
 * both changed a.ts". Redo B on top of A (the default), an agent merges again, or close B; its work stays on its branch.
 * The event says it as data for the project's orchestrator, which can't answer it (answers come from his devices only).
 */
function askConflict(store: Store, chatId: string, c: Omit<Conflict, "mark">, why: string): void {
  const chat = store.chat(chatId);
  if (!chat) return;
  const b = plain(chat.title, 80);
  const a = others(c);
  const files = fileList(c.paths);
  stopLanding(store, chatId, `${b} and ${a} both changed ${files}`, undefined, {
    title: `${b} and ${a} both changed ${files}`,
    detail: [
      `${why}`,
      "",
      `${b}'s work is kept on its branch (hecate/${chat.id}) in its own copy; nothing of it is in your folder.`,
      `Redo it on top: a new turn of ${b} with its brief, on top of your folder's latest work, with ${a}'s changes named. Or an agent tries the merge once more. Or close ${b}; its work stays on its branch.`,
    ].join("\n"),
    options: [
      { label: `Redo ${b} on top of ${plain(c.with[0]?.title ?? "your latest work", 80)}`, text: `A new turn of ${b}: its brief, on top of ${a}` },
      { label: LAND_MERGE_AGAIN, text: "One more catch-up turn that merges the two" },
      { label: `Close ${b}`, text: "Close the chat; its work stays on its branch" },
    ],
    command: CONFLICT_ASKED,
    // Each answer acts (a new turn, a merge, closing the chat): none is the usual one, so no default answers it.
    risky: true,
    data: { conflictWith: a, paths: files },
  });
}

/**
 * Puts an information item in his inbox. It is never on the critical path: a failed insert is logged and the landing goes
 * on (it must not break a landing, a claim or the loop that tells him of long waits). True when it was kept.
 */
function tellInformation(store: Store, item: Parameters<Store["addInbox"]>[0]): boolean {
  try {
    store.addInbox({ ...item, kind: "information" });
    return true;
  } catch (e) {
    console.error("landing: could not post an information item:", e instanceof Error ? e.message : e);
    return false;
  }
}

/** He has waited this long: once per wait, one item that names why (nothing to answer), on every chat that has. */
function tellLongWaits(store: Store): void {
  landingTable(store);
  // A wait is over once the chat left the queue (landed, stopped, closed, a new turn): the next wait starts afresh.
  store.db.prepare("UPDATE chat_landing SET waiting_since = NULL, waiting_told = 0 WHERE waiting_since IS NOT NULL AND chat_id NOT IN (SELECT id FROM chats WHERE state IN ('ready','landing'))").run();
  const since = new Date(Date.now() - LONG_WAIT_MS).toISOString();
  const rows = store.db
    .prepare(
      `SELECT c.id, c.project_id, c.title, c.land_note FROM chat_landing l JOIN chats c ON c.id = l.chat_id
         WHERE l.waiting_since IS NOT NULL AND l.waiting_since <= ? AND l.waiting_told = 0 AND c.state IN ('ready','landing')`,
    )
    .all(since) as Row[];
  for (const r of rows) {
    // Told only once the item is kept: a failed insert is tried again on the next pass.
    const kept = tellInformation(store, {
      projectId: String(r.project_id),
      taskId: null,
      group: `landwait:${r.id}`,
      kind: "information",
      title: `${plain(String(r.title), 80)} has waited more than ${Math.round(LONG_WAIT_MS / 60_000)} minutes to land`,
      detail: `${plain(String(r.land_note ?? "It is waiting for your folder"), 500)}.\n\nNothing to answer: it lands on its own once that clears.`,
      options: [
        { label: "OK", text: "Got it" },
        { label: "Dismiss", text: "Dismiss this" },
      ],
      defaultLabel: "OK",
    });
    if (kept) setExtra(store, String(r.id), "waiting_told", 1);
  }
}

/** The chat's wait is over (it landed, stopped or caught up): the next one is timed afresh, and an item about this one goes. */
function endWait(store: Store, chatId: string): void {
  landingTable(store);
  store.db.prepare("UPDATE chat_landing SET waiting_since = NULL, waiting_told = 0 WHERE chat_id = ?").run(chatId);
  store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp = ? AND status = 'open'").run(`landwait:${chatId}`);
}

/**
 * Tasks open in his own folder in a project (Main's, or one of his Claude Code chats'), as SQL: running, or parked for
 * his answer (claimed_at is let go while it waits, but its edits are uncommitted in his folder, and once it goes on it
 * would count a landing's files as its own). Queued and never started holds nothing: it has no edits yet.
 */
const folderTaskSql = (project: string) => {
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  return `EXISTS (SELECT 1 FROM tasks ft WHERE ft.project_id = ${project} AND (ft.claimed_at IS NOT NULL OR ft.state IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM chats fk WHERE fk.id = ft.chat_id AND fk.in_place = 0)
    AND NOT EXISTS (SELECT 1 FROM events fe WHERE fe.task_id = ft.id AND fe.kind IN (${ends})))`;
};

/**
 * The landing lock is landingHeldSql (one rule, kept in ship.ts beside the lease it reads, re-exported here): a landing
 * of the project is under way or claimed within its lease. Main edits, ships and landings take turns on it; work in a
 * clone doesn't. Whether it is held now: */
export function landingHeld(store: Store, projectId: string): boolean {
  return Number((store.db.prepare(`SELECT ${landingHeldSql("?")} AS held`).get(projectId) as Row).held) === 1;
}

/**
 * Whether a path the landing touches lies inside what the chat owns: that file, or a folder entry ("src/") above it.
 * There are no patterns. Anything not understood covers nothing (fail closed). One normaliser for owned paths:
 * src/shared/owns.ts.
 */
export function withinOwns(path: string, owns: string[]): boolean {
  return ownsCover(path, owns);
}

/** Another task of the chat is queued, running or waiting for him. */
function otherOpenTask(store: Store, chatId: string, taskId: string): boolean {
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  return !!store.db.prepare(`SELECT 1 FROM tasks t WHERE chat_id = ? AND id != ? AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))`).get(chatId, taskId);
}

/** Says why the chat waits, on the chat and (when it changed) in its conversation. */
function setWaiting(store: Store, chat: ProjectChat, note: string, taskId: string | null): void {
  store.db.prepare("UPDATE chats SET land_note = ?, land_checked_at = ? WHERE id = ?").run(note, now(), chat.id);
  // When this wait began: past LONG_WAIT_MS he is told once (tellLongWaits).
  if (extra(store, chat.id).waiting_since == null) setExtra(store, chat.id, "waiting_since", now());
  if (chat.landNote !== note) store.addEvent({ projectId: chat.projectId, taskId, kind: "land_waiting", data: { chatId: chat.id, title: chat.title, reason: note } });
}

/**
 * The chat stops: it leaves the queue (its branch and clone are kept, nothing of it lands) and he is asked what to do.
 * His answer: try again, close the chat, or leave it (a new turn of the chat, once it passes, makes it ready again).
 */
export function stopLanding(
  store: Store,
  chatId: string,
  reason: string,
  asked?: { files: string[]; digests: string[]; unrun?: string; owns?: string },
  question?: { title: string; detail: string; options: { label: string; text: string }[]; command: string; data: Record<string, string>; risky?: boolean },
): void {
  store.tx(() => {
    const chat = store.chat(chatId);
    if (!chat) return;
    endWait(store, chatId);
    const row = chatRow(store, chatId);
    // A landing under way (journaled) is settled by the runner first; its journal is never dropped for a hold.
    if (asked?.unrun && row?.land_before != null) return;
    // A journaled landing that stops here was not cleanly put back (a clean put-back reports "waiting" or "nothing", never
    // "stopped"): its files may be in his folder. The files it landed on his setting stay counted as unseen, in a record that
    // outlives the journal, until he confirms them in Ship or the chat's landing is recorded.
    if (row?.land_before != null) {
      try {
        const j = JSON.parse(String(row.land_before)) as { merge?: unknown; autoLanded?: unknown };
        const list = autoList(j.autoLanded);
        if (list.length && typeof j.merge === "string" && SHA.test(j.merge)) {
          // An earlier stop of this chat keeps its own row (its files stay unseen); a second stop of this same merge joins the
          // row it has (the two lists are merged, never one replaced by the other).
          const same = store.db.prepare("SELECT auto_landed FROM landing_stops WHERE chat_id = ? AND merge_commit = ?").get(chatId, j.merge) as { auto_landed: string } | undefined;
          if (same) {
            try {
              const have = new Set(list.map((x) => x.file));
              for (const x of autoList(JSON.parse(same.auto_landed))) if (!have.has(x.file)) list.push(x);
            } catch {
              // an unreadable old list is replaced by this one
            }
          }
          store.db.prepare("DELETE FROM landing_stops WHERE chat_id = ? AND merge_commit = ?").run(chatId, j.merge);
          store.db
            .prepare("INSERT INTO landing_stops (id, project_id, chat_id, merge_commit, auto_landed, folder) VALUES (?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), chat.projectId, chatId, j.merge, JSON.stringify(list), folderKey(String(store.project(chat.projectId)?.path ?? "")));
        }
      } catch {
        // a journal that can't be read names no files
      }
    }
    const taskId = (row?.ready_task as string | null) ?? null;
    // Held because part of the check couldn't run here (no risky files named), not because of what it changes.
    const unrun = !!asked?.unrun;
    // Held because it changes files outside what the orchestrator gave it: his OK covers exactly this commit.
    const owns = !unrun && !!asked?.owns;
    if (asked) {
      // Held for his OK: it keeps its place in the queue's order and its commit; only his OK (or a new turn) moves it.
      const ok = landOk(row ?? {});
      const note = unrun ? `Ready to land, check cannot run here yet: ${reason}` : owns ? `Ready to land, waiting for your OK: it changes files outside what it was given: ${reason}` : `Ready to land, waiting for your OK: ${reason}`;
      store.db
        .prepare("UPDATE chats SET state = 'open', land_note = ?, land_before = NULL, land_checked_at = NULL, land_ok = ? WHERE id = ?")
        .run(note, JSON.stringify({ ...ok, asked: asked.digests, unrunAsked: asked.unrun ?? null, ownsAsked: owns ? asked.owns : null }), chatId);
    } else {
      store.db
        .prepare("UPDATE chats SET state = 'open', ready_at = NULL, land_note = ?, land_before = NULL, land_checked_at = NULL, land_ok = ? WHERE id = ?")
        .run(`Stopped: ${reason}`, JSON.stringify({ ...landOk(row ?? {}), asked: [], unrunAsked: null, ownsAsked: null }), chatId);
    }
    store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp = ? AND status = 'open'").run(`land:${chatId}`);
    store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp LIKE ? AND status = 'open'").run(`landheld:${chatId}:%`);
    const given = chat.owns.length ? chat.owns.slice(0, 6).map((o) => plain(String(o), 200)).join(", ") : "nothing";
    store.addInbox({
      projectId: chat.projectId,
      taskId: null,
      group: `land:${chatId}`,
      kind: "question",
      title: question && !asked ? question.title : unrun ? `${chat.title} is ready to land: its check can't run here yet` : owns ? `${chat.title} changes files outside what it was given` : asked ? `${chat.title} is ready to land: waiting for your OK` : `${chat.title} can't land on its own`,
      detail: question && !asked
        ? question.detail
        : unrun
        ? `${reason}.\n\nThe verifier read its diff against the brief. Read the diff and run the check yourself if you want it. Its work is kept on its branch (hecate/${chat.id}) in its own copy; nothing of it is in your folder until you say it may land, and your OK covers exactly the commit you were shown: a new turn needs a new OK.`
        : owns
        ? `It was given ${given}, and it also changes: ${reason}.\n\nRead them in its diff. Its work is kept on its branch (hecate/${chat.id}) in its own copy; nothing of it is in your folder until you say it may land. Your OK covers exactly the commit you were shown: a new turn needs a new OK.`
        : asked
        ? `It changes files that can change what runs as you: ${reason}.\n\nRead them in its diff. Its work is kept on its branch (hecate/${chat.id}) in its own copy; nothing of it is in your folder until you say it may land. It then lands through the same queue and gates as any work.`
        : `${reason}\n\nIts work is kept on its branch (hecate/${chat.id}) in its own copy; nothing of it is in your folder. Try again, close the chat (its copy is kept while it holds work), or leave it: a new message to the chat starts a turn, and once that passes it lands as usual.`,
      options:
        question && !asked
          ? question.options
          : [
              asked ? { label: LAND_OK, text: "I've read the changes: land it" } : { label: LAND_RETRY, text: "Try to land it again now" },
              { label: LAND_CLOSE, text: "Close the chat; its work stays on its branch" },
              { label: LAND_LEAVE, text: "Leave it as it is" },
            ],
      defaultLabel: question && !asked ? question.options[0].label : LAND_LEAVE,
      // The commit the question was asked for: his answer lands exactly it, and only if the chat is still ready with it.
      command: question && !asked ? question.command : unrun ? asked!.unrun : owns ? `owns:${asked!.owns}` : null,
      // Landing files that can change what runs as him, which he has not seen: no answer is the usual one.
      risky: (!!question && !asked && question.risky === true) || isRisky({ kind: "question", projectPath: null, unseenLanded: !!asked }),
    });
    store.addEvent({
      projectId: chat.projectId,
      taskId,
      kind: "land_stopped",
      data: { chatId, title: chat.title, reason, ...(asked ? { needsOk: asked.files, ...(unrun ? { checkNotRun: true } : {}), ...(owns ? { outsideOwns: true } : {}) } : {}), ...(question && !asked ? question.data : {}) },
    });
  });
}

/**
 * What a chat was last held for and what he has OK'd. The files that wait for him (risky ones, and the Swift markers
 * that decide how a check is classified) are each "<path>:<mode>:<blob>". A commit whose check couldn't fully run
 * has fields of its own, `unrunAsked` and `unrunOk` ("<commit>:<turn>" tokens): never in the same lists, so a file's
 * name can't pass for one.
 */
function landOk(r: Row): { asked: string[]; ok: string[]; unrunAsked: string | null; unrunOk: string | null; ownsAsked: string | null; ownsOk: string | null } {
  try {
    const j = JSON.parse(String(r.land_ok ?? "null"));
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const one = (v: unknown) => (typeof v === "string" && v ? v : null);
    // ownsAsked / ownsOk: the commit held, and the commit he OK'd, for changing files outside what an orchestrator's chat was given.
    return { asked: list(j?.asked), ok: list(j?.ok), unrunAsked: one(j?.unrunAsked), unrunOk: one(j?.unrunOk), ownsAsked: one(j?.ownsAsked), ownsOk: one(j?.ownsOk) };
  } catch {
    return { asked: [], ok: [], unrunAsked: null, unrunOk: null, ownsAsked: null, ownsOk: null };
  }
}

/** Why part of the check couldn't run when this commit of the chat was judged, or null when all of it did. */
function unrunInfo(store: Store, chatId: string, commit: unknown): { reason: string; task: string; digest: string } | null {
  if (typeof commit !== "string") return null;
  const r = store.db.prepare("SELECT unrun, unrun_task FROM chat_commits WHERE chat_id = ? AND commit_id = ?").get(chatId, commit) as Row | undefined;
  if (r?.unrun == null) return null;
  const task = String(r.unrun_task ?? "");
  return { reason: String(r.unrun), task, digest: unrunDigest(commit, task) };
}

/** The chat's ready commit when its check couldn't fully run and he hasn't OK'd it as the turn that last judged it left it. */
function unOkd(store: Store, row: Row): { reason: string; task: string; digest: string } | null {
  const info = unrunInfo(store, String(row.id), row.ready_commit);
  return info && landOk(row).unrunOk !== info.digest ? info : null;
}

/** A turn of the chat ended: any OK he gave for a commit whose check couldn't run is void (a new turn needs a new OK). */
function voidUnrunOk(store: Store, chatId: string): void {
  const row = chatRow(store, chatId);
  if (!row) return;
  const held = landOk(row);
  if (held.unrunOk === null) return;
  store.db.prepare("UPDATE chats SET land_ok = ? WHERE id = ?").run(JSON.stringify({ ...held, unrunOk: null }), chatId);
}

/**
 * A chat that has just become ready whose commit's check couldn't fully run here is held at once, unless he has OK'd
 * exactly this commit: it never waits in the queue for the runner to notice.
 */
function holdUnchecked(store: Store, chatId: string): void {
  const row = chatRow(store, chatId);
  const info = row && unOkd(store, row);
  if (info) stopLanding(store, chatId, info.reason, { files: [], digests: [], unrun: info.digest });
}

/**
 * His OK for a chat held because it changes files on Ship's risky list: exactly those files, with the content he was
 * shown, may land. It goes back into the queue (its old place) and lands through every other gate as usual. A chat held
 * because part of its check couldn't run needs the commit he was shown (`commit`) and the turn that judged it (`task`):
 * his OK is for that hold only, and is refused when the chat's work has moved on or a new turn has judged it again.
 */
export function okLanding(store: Store, chatId: string, commit?: string, task?: string): ProjectChat {
  return store.tx(() => {
    const chat = store.chat(chatId) ?? fail(404, "no such chat");
    const row = chatRow(store, chatId)!;
    const held = landOk(row);
    if (chat.state !== "open" || (!held.asked.length && !held.unrunAsked && !held.ownsAsked) || row.ready_commit == null) fail(409, "the chat isn't waiting for your OK to land");
    const changed = () => fail(409, "the chat's work has changed since you looked: read it again");
    if (commit !== undefined && commit !== row.ready_commit) changed();
    // A hold for files outside what it was given: his OK is for the commit he was shown, and only while it is still the one that lands.
    let ownsOk = held.ownsOk;
    if (held.ownsAsked) {
      if (held.ownsAsked !== row.ready_commit) changed();
      ownsOk = held.ownsAsked;
    }
    // A hold for a check that couldn't run: his OK names the commit and the turn that judged it, and only that hold.
    let unrunOk = held.unrunOk;
    if (held.unrunAsked) {
      if (commit === undefined || task === undefined) fail(409, "name the commit and the turn you were shown");
      if (held.unrunAsked !== unrunDigest(commit!, task!)) changed();
      unrunOk = held.unrunAsked;
    }
    store.db
      .prepare("UPDATE chats SET state = 'ready', ready_at = COALESCE(ready_at, ?), land_ok = ?, land_note = NULL, land_checked_at = NULL WHERE id = ?")
      .run(now(), JSON.stringify({ asked: [], ok: [...new Set([...held.ok, ...held.asked])], unrunAsked: null, unrunOk, ownsAsked: null, ownsOk }), chatId);
    store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp = ? AND status = 'open'").run(`land:${chatId}`);
    store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp LIKE ? AND status = 'open'").run(`landheld:${chatId}:%`);
    return store.chat(chatId)!;
  });
}

/**
 * After an event the runner posted: a passed turn of a build chat in its own clone makes it ready to land; a catch-up
 * turn's end puts it back in the queue, or (unresolved, or the second failure in a row) stops it and asks him.
 */
export function afterTaskEvent(store: Store, e: HubEvent, chatManifest?: unknown): void {
  if (!e.taskId || !TASK_ENDS.includes(e.kind)) return;
  const task = store.task(e.taskId);
  const chat = task?.chatId ? store.chat(task.chatId) : null;
  if (!task || !chat || chat.inPlace || chat.kind !== "build" || CHAT_ENDS.includes(chat.state)) return;
  const d = e.data;
  // Any turn's end voids his OK for a commit whose check couldn't run: a new turn, done or failed, needs a new OK.
  voidUnrunOk(store, chat.id);
  // A turn that didn't pass leaves an open chat as it is, with no question to him: the commit of an earlier turn is
  // never put up again by it. Only a chat that was queued (ready) is held again, its OK being void.
  if (e.kind !== "task_done" && chat.state === "ready") holdUnchecked(store, chat.id);
  const head = typeof d.chatHead === "string" && SHA.test(d.chatHead) ? d.chatHead : null;
  // The runner's chatHead is the commit Hecate made (or the one the turn started from): recorded, and where the
  // chat's next turn starts. A commit the agent made itself is never recorded, so it can never land.
  if (e.kind === "task_done" && head && !d.commitProblem) {
    // With what it changes, as Hecate hashed the checked files (a commit carried over from an earlier turn keeps its
    // own). A turn ends done only once the check and verifier passed a fresh checkout of exactly this commit (the
    // runner freezes it before judging): so it is recorded as passed, and only passed commits land.
    const manifest = validManifest(chatManifest);
    store.db
      .prepare("INSERT OR IGNORE INTO chat_commits (chat_id, commit_id, task_id, manifest, passed) VALUES (?, ?, ?, ?, 1)")
      .run(chat.id, head, task.id, manifest ? JSON.stringify(manifest) : null);
    // Whether all of the check ran on this commit, by this turn's judgement (a commit carried over from an earlier
    // turn is judged again, by the project's check as it is now), and which turn judged it: his OK is for that turn's hold.
    // Sticky: once a part of the check couldn't run on a commit, a later turn that changed nothing can't clear it. It
    // clears only when the project's check command itself has changed since and that check fully ran.
    store.db.prepare("UPDATE chat_commits SET unrun_task = ? WHERE chat_id = ? AND commit_id = ?").run(task.id, chat.id, head);
    // Whether a check actually ran and passed: the turn's last task_result (the one the verdict was made on) lists each
    // check that ran, and none ran when the project has no check and no acceptance command.
    store.db.prepare("UPDATE chat_commits SET check_ran = ? WHERE chat_id = ? AND commit_id = ?").run(checksRan(store, task.id) && !(Array.isArray(d.checkFilesAccepted) && d.checkFilesAccepted.length) ? 1 : 0, chat.id, head);
    const was = store.db.prepare("SELECT unrun, check_cmd FROM chat_commits WHERE chat_id = ? AND commit_id = ?").get(chat.id, head) as Row | undefined;
    const cmd = store.project(chat.projectId)?.checkCommand ?? null;
    if (typeof d.checkNotRun === "string" && d.checkNotRun) {
      store.db.prepare("UPDATE chat_commits SET unrun = ?, check_cmd = ? WHERE chat_id = ? AND commit_id = ?").run(d.checkNotRun.length > 2000 ? d.checkNotRun.slice(0, 1999) + "…" : d.checkNotRun, cmd, chat.id, head);
    } else if (was?.unrun != null && (was.check_cmd ?? null) !== cmd) {
      store.db.prepare("UPDATE chat_commits SET unrun = NULL, check_cmd = NULL WHERE chat_id = ? AND commit_id = ?").run(chat.id, head);
    }
    store.db.prepare("UPDATE chats SET head_commit = ? WHERE id = ?").run(head, chat.id);
  }
  if (task.gitStep?.op === "catch_up") {
    if (chat.state !== "catching_up") return; // he started a turn of his own meanwhile: that one decides
    if (e.kind === "task_done" && head && !d.commitProblem && typeof d.gitBase === "string" && SHA.test(d.gitBase)) {
      store.db
        .prepare("UPDATE chats SET state = 'ready', base_commit = ?, ready_commit = ?, catchups_failed = 0, land_note = NULL, land_checked_at = NULL WHERE id = ?")
        .run(d.gitBase, head, chat.id);
      holdUnchecked(store, chat.id);
      return;
    }
    const failed = Number(chatRow(store, chat.id)?.catchups_failed ?? 0) + 1;
    const why = typeof d.reason === "string" ? d.reason : typeof d.commitProblem === "string" ? d.commitProblem : "the catch-up turn didn't finish";
    // A catch-up for a conflict (its one automatic try, or one he asked for) that fails or leaves markers: he is asked,
    // "<B> and <A> both changed a.ts". Never tried again on its own.
    const conflict = conflictOf(store, chat.id);
    if (conflict && conflict.mark === turnMark(store, chat.id) && conflict.task === task.id) {
      store.db.prepare("UPDATE chats SET catchups_failed = ? WHERE id = ?").run(failed, chat.id);
      const left = Array.isArray(d.conflicted) ? d.conflicted.filter((p): p is string => typeof p === "string").slice(0, 50) : [];
      askConflict(store, chat.id, { paths: left.length ? left : conflict.paths, with: conflict.with }, `Merging them didn't work: ${plain(why, 500)}`);
      return;
    }
    if (d.unresolved === true || failed >= MAX_CATCH_UPS || e.kind !== "task_failed") {
      store.db.prepare("UPDATE chats SET catchups_failed = ? WHERE id = ?").run(failed, chat.id);
      stopLanding(store, chat.id, d.unresolved === true ? why : failed >= MAX_CATCH_UPS ? `Catching up with your folder's latest work failed ${failed} times in a row; last: ${why}` : why);
      return;
    }
    store.db.prepare("UPDATE chats SET state = 'ready', catchups_failed = ?, land_note = ?, land_checked_at = NULL WHERE id = ?").run(failed, `A catch-up failed (${why}); trying once more`, chat.id);
    return;
  }
  if (e.kind !== "task_done" || otherOpenTask(store, chat.id, task.id)) return;
  if (!head || d.commitProblem) {
    store.db.prepare("UPDATE chats SET land_note = ? WHERE id = ?").run(`Its work isn't committed in its copy, so it can't land${typeof d.commitProblem === "string" ? `: ${d.commitProblem}` : ""}`, chat.id);
    return;
  }
  if (head === chat.baseCommit) {
    store.db.prepare("UPDATE chats SET land_note = ? WHERE id = ?").run("Nothing to land: its turns changed nothing", chat.id);
    return;
  }
  store.db
    .prepare(
      `UPDATE chats SET state = 'ready', ready_at = COALESCE(ready_at, ?), ready_commit = ?, ready_task = ?, builder_model = COALESCE(?, builder_model),
         land_note = NULL, land_checked_at = NULL, catchups_failed = 0 WHERE id = ?`,
    )
    .run(now(), head, task.id, typeof d.builderModel === "string" ? d.builderModel : null, chat.id);
  holdUnchecked(store, chat.id);
}

/** A commit's manifest as the runner sent it ({path: "<mode> <blob>" or null}), or null when it isn't one. */
function validManifest(v: unknown): Record<string, string | null> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Record<string, string | null> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!k || k.length > 4096) return null;
    if (x !== null && (typeof x !== "string" || !/^(100644|100755|120000) [0-9a-f]{40,64}$/.test(x))) return null;
    out[k] = x;
  }
  return out;
}

/** What a landing waiting for his folder says: a running task is working in it; a parked one waits for his answer. */
function folderWaitNote(store: Store, projectId: string): string {
  const open = folderTaskOpen(store, projectId);
  return open?.parked
    ? `Ready to land · waiting for your answer to "${plain(open.brief, 80)}" (its changes are in your folder)`
    : "Ready to land · waiting for your folder (a task of Hecate's is working in it)";
}

/** The oldest open task in his folder (as folderTask), with its brief and whether it is parked for his answer. */
function folderTaskOpen(store: Store, projectId: string): { brief: string; parked: boolean } | null {
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  const r = store.db
    .prepare(
      `SELECT t.brief, t.claimed_at FROM tasks t WHERE t.project_id = ? AND (t.claimed_at IS NOT NULL OR t.state IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM chats k WHERE k.id = t.chat_id AND k.in_place = 0)
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))
         ORDER BY t.claimed_at IS NOT NULL DESC, t.created_at LIMIT 1`,
    )
    .get(projectId) as Row | undefined;
  return r ? { brief: String(r.brief).split("\n")[0], parked: r.claimed_at == null } : null;
}

/** Open tasks in his own folder in this project (running, or parked for his answer: see folderTaskSql), not ended. */
function folderTask(store: Store, projectId: string): boolean {
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  return !!store.db
    .prepare(
      `SELECT 1 FROM tasks t WHERE t.project_id = ? AND (t.claimed_at IS NOT NULL OR t.state IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM chats k WHERE k.id = t.chat_id AND k.in_place = 0)
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))`,
    )
    .get(projectId);
}

/** Whether a ship of the project is queued or running. */
function shipPending(store: Store, projectId: string): boolean {
  return !!store.db.prepare("SELECT 1 FROM ships WHERE project_id = ? AND state IN ('queued','running')").get(projectId);
}

/** Anything running anywhere: a claimed task or a ship (Hecate's own repo lands only then, as the supervisor reloads). */
function anythingRunning(store: Store): boolean {
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  const task = store.db.prepare(`SELECT 1 FROM tasks t WHERE t.claimed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))`).get();
  const ship = store.db.prepare("SELECT 1 FROM ships WHERE state = 'running'").get();
  return !!task || !!ship;
}

/**
 * The next landing for the runner, one project at a time, each project's queue in the order its chats became ready.
 * A landing the runner left under way comes first (it is finished or undone). A chat at the head of its queue that is
 * catching up holds the queue; one whose gates were tried a moment ago waits for retryMs. The hub's own gates: no task
 * of Hecate's working in his folder, none of his Claude Code chats active there, and for Hecate's own repo nothing
 * running at all. The runner checks the rest (his folder's git state, the merge) and reports.
 */
export async function claimLanding(store: Store, opts: LandingOptions, ownRepo: string | null): Promise<LandJob | null> {
  tellLongWaits(store);
  const rows = store.db
    .prepare(
      `SELECT c.*, p.path AS project_path FROM chats c JOIN projects p ON p.id = c.project_id
         WHERE c.in_place = 0 AND c.state IN ('ready','landing','catching_up')
         ORDER BY CASE c.state WHEN 'landing' THEN 0 ELSE 1 END, c.ready_at, c.rowid`,
    )
    .all() as Row[];
  const seen = new Set<string>();
  for (const r of rows) {
    const projectId = String(r.project_id);
    if (seen.has(projectId)) continue;
    seen.add(projectId);
    const chat = store.chat(String(r.id))!;
    if (chat.state === "catching_up") continue;
    // Being landed right now (its claim is live): nobody else takes it, and it holds its project's queue.
    // A claim that never began (no journal) and is older than its lease (LAND_LEASE_MS) is a runner that went away before it
    // wrote anything: it is cleared here. A journaled claim is never aged out (a merge may be live however long it takes, a
    // laptop asleep): only a runner start (/v1/runner/started) clears it. A claim with no time (made before the lease existed)
    // counts as live.
    if (chat.state === "landing" && r.land_claim != null) {
      const at = r.land_claim_at == null ? Date.now() : Date.parse(String(r.land_claim_at));
      if (r.land_before != null || !(Date.now() - at >= LAND_LEASE_MS)) continue;
      store.db.prepare("UPDATE chats SET land_claim = NULL, land_claim_at = NULL WHERE id = ? AND land_claim = ?").run(chat.id, String(r.land_claim));
      r.land_claim = null;
    }
    const path = String(r.project_path);
    // A landing claimed and never begun (the runner stopped before its journal) goes through every gate again.
    const fresh = chat.state === "ready" || r.land_before == null;
    // A journaled landing whose settling failed a moment ago waits too (it still holds its project's queue).
    if (!fresh && r.land_checked_at != null && Date.now() - Date.parse(String(r.land_checked_at)) < opts.retryMs) continue;
    // Settling a journaled landing writes his folder too: it waits for a ship of the project like any other claim.
    if (!fresh && shipPending(store, projectId)) continue;
    if (!fresh) {
      // A journaled landing in a folder two projects share is held with the journal kept while one of the projects is busy,
      // and he is told (once, naming the busy project): it settles when that project's ship or landing finishes.
      // Settling a journal only finishes or puts back what the interrupted landing began, so it goes on in a shared folder when
      // no ship of either project is queued or running (two old journals could otherwise never be moved or settled).
      // Every project in the folder counts: none may have a ship pending or a landing being settled right now.
      const twins = store.sharedFolders(projectId);
      const busyTwin = twins.find((t) => shipPending(store, t.id) || store.db.prepare("SELECT 1 FROM chats WHERE project_id = ? AND state = 'landing' AND land_claim IS NOT NULL").get(t.id));
      if (twins.length && !busyTwin) {
        // settles below, like any journaled landing
      } else if (busyTwin) {
        const twin = busyTwin;
        const note = `Landing interrupted · ${sharedNote(twin.name)}`;
        setWaiting(store, chat, note, r.ready_task == null ? null : String(r.ready_task));
        // Asked once per hold (per twin): any item in the group, open or answered, means he was asked. Not "land:", which is
        // the answer path of a landing question.
        const group = `landheld:${chat.id}:${twin.id}`;
        if (!store.db.prepare("SELECT 1 FROM inbox WHERE grp = ? AND status != 'cancelled'").get(group)) {
          tellInformation(store, {
            projectId,
            taskId: null,
            group,
            kind: "information",
            title: `${chat.title}: a landing is held, its folder is shared`,
            detail: `${sharedNote(twin.name)}\n\nThe landing was interrupted part way and is kept as it is; it waits until ${twin.name}'s ship or landing finishes, then finishes.`,
            options: [
              { label: "OK", text: "Got it" },
              { label: "Dismiss", text: "Dismiss this" },
            ],
            defaultLabel: "OK",
          });
        }
        continue;
      }
    }
    if (fresh) {
      const checked = r.land_checked_at == null ? 0 : Date.parse(String(r.land_checked_at));
      if (chat.state === "ready" && Date.now() - checked < opts.retryMs) continue;
      if (otherOpenTask(store, chat.id, "")) continue;
      const taskId = r.ready_task == null ? null : String(r.ready_task);
      const wait = (note: string) => {
        store.db.prepare("UPDATE chats SET state = 'ready' WHERE id = ?").run(chat.id);
        setWaiting(store, chat, note, taskId);
      };
      const twin = store.sharedFolder(projectId);
      if (twin) {
        wait(`Ready to land · ${sharedNote(twin.name)}`);
        continue;
      }
      if (folderTask(store, projectId)) {
        wait(folderWaitNote(store, projectId));
        continue;
      }
      // A ship of the project (queued or running) goes first, in every project: its steps run from the folder, and a
      // landing that merged files between two of its steps would have them run unseen. It is tried again when the ship ends.
      if (shipPending(store, projectId)) {
        wait("Ready to land · waiting for the project's ship to finish");
        continue;
      }
      // Whether one of his Claude Code chats is active there. Only an explicit "no" (null) is a pass: a check that throws
      // or answers anything else is a wait, tried again, and after BUSY_ERRORS_TOLD in a row he is told.
      let busy: string | null | undefined;
      let error = "it gave no answer";
      try {
        const said: unknown = await opts.folderBusy(path);
        busy = said === null ? null : typeof said === "string" && said ? said : undefined;
      } catch (e) {
        busy = undefined;
        error = plain(e instanceof Error ? e.message : String(e), 200);
      }
      if (busy === undefined) {
        const errors = Number(extra(store, chat.id).busy_errors) + 1;
        setExtra(store, chat.id, "busy_errors", errors);
        wait(`Ready to land · waiting: Hecate couldn't tell whether one of your Claude Code chats is working in your folder (${error}); it is tried again`);
        if (errors === BUSY_ERRORS_TOLD) {
          tellInformation(store, {
            projectId,
            taskId: null,
            group: `landbusy:${chat.id}`,
            kind: "information",
            title: `${plain(chat.title, 80)} can't land: Hecate can't tell whether your folder is in use`,
            detail: `Looking for your Claude Code chats in ${plain(path, 300)} failed ${errors} times in a row (${error}). Nothing lands while it can't tell; it keeps trying.\n\nNothing to answer.`,
            options: [
              { label: "OK", text: "Got it" },
              { label: "Dismiss", text: "Dismiss this" },
            ],
            defaultLabel: "OK",
          });
        }
        continue;
      }
      if (Number(extra(store, chat.id).busy_errors)) {
        setExtra(store, chat.id, "busy_errors", 0);
        store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp = ? AND status = 'open'").run(`landbusy:${chat.id}`);
      }
      if (busy) {
        wait(`Ready to land · waiting for your folder (${busy})`);
        continue;
      }
      if (ownRepo && isOwnRepo(path, ownRepo) && anythingRunning(store)) {
        wait("Ready to land · waiting until nothing is running (Hecate's own repo reloads after a landing)");
        continue;
      }
      // Checked again after the await: a turn he started meanwhile, or a close, wins.
      const still = store.chat(chat.id);
      if (!still || (still.state !== "ready" && still.state !== "landing") || otherOpenTask(store, chat.id, "")) continue;
      if (chatRow(store, chat.id)?.land_claim != null) continue; // claimed meanwhile
      // His folder's gates again, after the await: a Main edit or a ship that started meanwhile goes first.
      if (folderTask(store, projectId)) {
        wait(folderWaitNote(store, projectId));
        continue;
      }
      if (shipPending(store, projectId) || store.sharedFolder(projectId)) continue;
    }
    if (!chat.workDir || !chat.branch || !r.ready_commit || !r.ready_task) {
      stopLanding(store, chat.id, "Hecate lost track of its copy or the commit it lands");
      continue;
    }
    // A commit whose check couldn't fully run is never handed out without his OK of exactly it, whatever put it here.
    // A landing journaled and cut short is handed out regardless: the runner settles it (finishes it or puts it back)
    // first, and its journal is never dropped for a hold; a commit put back goes through this gate on its next turn round.
    const unheld = r.land_before == null ? unOkd(store, r) : null;
    if (unheld) {
      stopLanding(store, chat.id, unheld.reason, { files: [], digests: [], unrun: unheld.digest });
      continue;
    }
    // Claimed: the chat is "landing" from now (no turn of it starts, it can't be closed) until the runner reports, and
    // only reports carrying this claim are taken. Checked and set at once, so two claims never take the same job.
    // The landing lock is taken in the same statement: no other landing of the project is claimed or under way, and no
    // task is working in his folder (a Main edit); otherwise nothing is handed out.
    const claim = randomUUID();
    const auto = riskyLanding(store) === "auto";
    const took = store.db
      .prepare(
        `UPDATE chats SET state = 'landing', land_checked_at = ?, land_claim = ?, land_claim_at = ?, land_auto = ? WHERE id = ? AND land_claim IS NULL AND state IN ('ready','landing')
           AND NOT ${landingHeldSql("chats.project_id", "chats.id")}
           AND (land_before IS NOT NULL OR NOT ${folderTaskSql("chats.project_id")})`,
      )
      .run(now(), claim, now(), auto ? 1 : 0, chat.id);
    if (Number(took.changes) !== 1) continue;
    let journal: LandJob["journal"] = null;
    if (r.land_before != null) {
      try {
        const j = JSON.parse(String(r.land_before));
        if (typeof j.before === "string" && Array.isArray(j.touched)) {
          journal = {
            before: j.before,
            merge: typeof j.merge === "string" && SHA.test(j.merge) ? j.merge : null,
            branch: typeof j.branch === "string" ? j.branch : null,
            touched: j.touched.filter((f: unknown) => typeof f === "string"),
          };
        }
      } catch {
        journal = null;
      }
    }
    const shipRecipe = recipe(store, projectId);
    const recorded = (store.db.prepare("SELECT commit_id, manifest FROM chat_commits WHERE chat_id = ? AND passed = 1").all(chat.id) as Row[]).map((x) => {
      let manifest: Record<string, string | null> | null = null;
      try {
        manifest = x.manifest == null ? null : validManifest(JSON.parse(String(x.manifest)));
      } catch {
        manifest = null;
      }
      return { commit: String(x.commit_id), manifest };
    });
    return {
      claim,
      chatId: chat.id,
      projectId,
      projectPath: path,
      title: chat.title,
      subject: `Land: ${chat.title}`.replace(/[\r\n]+/g, " ").slice(0, 200),
      workDir: chat.workDir,
      branch: chat.branch,
      baseBranch: chat.baseBranch,
      baseCommit: chat.baseCommit,
      readyCommit: String(r.ready_commit),
      taskId: String(r.ready_task),
      journal,
      undoes: chat.undoOf,
      recorded,
      recipe: { steps: shipRecipe.steps, privacyCheck: shipRecipe.privacyCheck },
      landOk: landOk(r).ok,
      unrun: unrunInfo(store, chat.id, r.ready_commit)?.reason ?? null,
      unrunOk: unrunInfo(store, chat.id, r.ready_commit)?.digest === landOk(r).unrunOk,
      riskyAuto: auto,
      checked: checkRan(store, chat.id, r.ready_commit),
    };
  }
  return null;
}

const files = (v: unknown): string[] => (Array.isArray(v) ? v.filter((f): f is string => typeof f === "string" && f.length <= 4096).slice(0, 5000) : fail(400, "touched must be a list of paths"));

/** The most paths, and the longest path, a landing's list is judged with. */
const MAX_TOUCHED = 5000;
const MAX_PATH = 4096;

/**
 * A landing's whole list of paths, or why it can't be judged whole (over MAX_TOUCHED, a path over MAX_PATH, or an entry
 * that isn't text). Never cut short: a check that reads part of the list would pass what it never saw.
 */
function wholeList(v: unknown): { list: string[] } | { why: string } {
  if (!Array.isArray(v)) return { why: "the runner's list of the files it changes isn't a list" };
  if (v.length > MAX_TOUCHED) return { why: `it changes ${v.length} files, more than the ${MAX_TOUCHED} Hecate checks at once` };
  if (v.some((f) => typeof f !== "string" || !f)) return { why: "the runner's list of the files it changes has an entry that isn't a path" };
  const long = (v as string[]).find((f) => f.length > MAX_PATH);
  if (long) return { why: `it changes a file whose path is longer than ${MAX_PATH} characters (${plain(long, 120)})` };
  // A path is never loosened to fit ("src/a.ts " is not src/a.ts): one with a space at an end, a control, an invisible
  // or an odd space can't be judged, so it holds the landing and he is asked.
  for (const f of v as string[]) {
    const odd = pathTextRefusal(f);
    // Escaped for showing (plain), in quotes so a space at an end shows.
    if (odd) return { why: `it changes a file whose path ${odd} ("${plain(f, 120)}")` };
  }
  return { list: v as string[] };
}

/** The brief of a chat's turn that made it ready: what a catch-up keeps and the verifier judges. */
const readyBrief = (store: Store, chatId: string) => {
  const t = chatRow(store, chatId)?.ready_task;
  return t ? (store.task(String(t))?.brief ?? "") : "";
};

/** What a catch-up's brief says of a conflict: which landing brought the other side, and how to read its changes. */
function conflictLines(c: { paths: string[]; with: Conflict["with"] }): string[] {
  return [
    `It conflicts with ${others(c)}, which changed ${fileList(c.paths)} too.`,
    ...c.with.filter((w) => w.merge && SHA.test(w.merge)).map((w) => `${plain(w.title, 80)} landed as ${w.merge}; its changes: git diff ${w.merge}^1 ${w.merge}`),
  ];
}

/**
 * Queues a catch-up turn of the chat (Sonnet, never Haiku): his branch's latest work merged into the chat's, conflicts
 * resolved by the agent, then the check and verifier again. `redo`: his answer "Redo it on top", a turn of his.
 */
function queueCatchUp(store: Store, chatId: string, conflict: { paths: string[]; with: Conflict["with"] } | null, note: string, redo = false): string {
  const chat = store.chat(chatId)!;
  const row = chatRow(store, chatId)!;
  const builder = row.builder_model == null ? null : String(row.builder_model);
  const brief = (
    redo
      ? [
          REDO_MARK,
          `Redo this chat's work on top of what landed in your folder meanwhile. Hecate first merges your folder's latest work into this chat's branch; where the two conflict, keep the other work's version and make this chat's change again on top of it.`,
          ...(conflict ? conflictLines(conflict) : []),
        ]
      : [
          CATCH_UP_MARK,
          `Your folder's branch has moved on since this chat's work was checked. Bring its latest work into this chat's branch, keeping both that work and this chat's own, then check that what the chat was asked to do still holds.`,
          ...(conflict ? conflictLines(conflict) : []),
        ]
  )
    .concat(["", "The chat's work, as it was asked:", readyBrief(store, chatId) || chat.title])
    .join("\n");
  const t = store.addTask({ projectId: chat.projectId, brief, model: CATCH_UP_MODEL, chatId, gitStep: { op: "catch_up", builder, ...(redo ? { redo: true as const } : {}) } });
  store.db.prepare("UPDATE chats SET state = 'catching_up', ready_at = COALESCE(ready_at, ?), land_before = NULL, land_note = ? WHERE id = ?").run(now(), note, chatId);
  endWait(store, chatId);
  // A conflict is said in the conversation too (and read by the project's orchestrator as data).
  if (conflict) store.addEvent({ projectId: chat.projectId, taskId: t.id, kind: "land_waiting", data: { chatId, title: chat.title, reason: note } });
  return t.id;
}

/**
 * The runner's report on a landing. begin: it is about to merge (the journal: his branch's tip, the files it touches);
 * landed: done, with the merge commit; waiting: a gate holds it (his folder), tried again later; catch_up: his branch
 * moved on, so the chat gets a catch-up turn; stopped: it can't land without him; nothing: the chat has nothing to land;
 * release: the runner failed partway (a landing never begun goes back to the queue; one journaled is settled next).
 */
export function reportLanding(store: Store, chatId: string, b: any): { ok: true; landing?: Landing; taskId?: string } {
  return store.tx(() => {
    const chat = store.chat(chatId) ?? fail(404, "no such chat");
    if (chat.state !== "landing") fail(409, `the chat is ${chat.state}, not landing`);
    const row = chatRow(store, chatId)!;
    const taskId = row.ready_task == null ? null : String(row.ready_task);
    const note = typeof b.note === "string" ? b.note.slice(0, 1000) : "";
    // Only the hand-out the runner is working on may report: a stale or second claim is refused.
    if (row.land_claim == null || b.claim !== row.land_claim) fail(409, "this landing isn't claimed by that report's job");
    // Nothing begins or lands for a commit whose check couldn't fully run unless he OK'd exactly it.
    // (A landing already journaled has begun with his OK: its record is never refused, whatever happened since.)
    if ((b.outcome === "begin" || (b.outcome === "landed" && row.land_before == null)) && unOkd(store, row)) {
      fail(409, "the chat's commit has no OK: its check couldn't run here");
    }
    // Every outcome but begin ends this hand-out; a landing journaled and cut short is handed out again and settled.
    if (b.outcome !== "begin") store.db.prepare("UPDATE chats SET land_claim = NULL WHERE id = ?").run(chatId);
    if (b.outcome === "release") {
      if (row.land_before == null) store.db.prepare("UPDATE chats SET state = 'ready' WHERE id = ?").run(chatId);
      if (note) setWaiting(store, chat, note, taskId);
      return { ok: true };
    }
    switch (b.outcome) {
      case "begin": {
        if (typeof b.before !== "string" || !SHA.test(b.before) || typeof b.merge !== "string" || !SHA.test(b.merge)) fail(400, "before and merge must be commits");
        if (typeof b.branch !== "string" || !b.branch) fail(400, "branch must be named");
        // The whole list or nothing begun: the owns check, the risky files and the journal (what a put-back restores) all
        // read it. One that can't be judged whole holds the landing and he is asked (never a 400, which the runner retries).
        const whole = wholeList(b.touched);
        if ("why" in whole) {
          store.db.prepare("UPDATE chats SET land_claim = NULL WHERE id = ?").run(chatId);
          stopLanding(store, chatId, `Hecate can't check this landing whole: ${whole.why}. Nothing of it is in your folder.`);
          return { ok: true, held: true } as any;
        }
        const touched = whole.list;
        // A ship of the project claimed since this landing was (a ship runs its steps from the folder): nothing is begun, the
        // chat goes back in the queue and is claimed again once the ship has ended. (claimShip leaves a project with a live
        // claim alone, so this is only the window between the two hub calls.)
        if (store.db.prepare("SELECT 1 FROM ships WHERE project_id = ? AND state = 'running'").get(chat.projectId)) {
          store.db.prepare("UPDATE chats SET state = 'ready', land_claim = NULL, land_before = NULL WHERE id = ?").run(chatId);
          setWaiting(store, { ...chat, state: "ready" }, "Ready to land · waiting for the project's ship (it started as this landing began)", taskId);
          return { ok: true, wait: true } as any;
        }
        // A Main edit (or one of his Claude Code chats' turns) started in his folder since the claim (a claim of tasks that
        // doesn't read the landing lock): nothing is begun, the chat goes back in the queue and waits for it.
        if (folderTask(store, chat.projectId)) {
          store.db.prepare("UPDATE chats SET state = 'ready', land_claim = NULL, land_before = NULL WHERE id = ?").run(chatId);
          setWaiting(store, { ...chat, state: "ready" }, "Ready to land · waiting for your folder (a task of Hecate's started in it as this landing began)", taskId);
          return { ok: true, wait: true } as any;
        }
        // A chat lands only what it was given (its owns): files outside them hold it for his OK of exactly this commit.
        // Nothing begun. A chat the orchestrator started always has owns (none: everything is outside); his own chat
        // only when he gave it some (one he made with no owns is his to steer, as Main is).
        if (chat.startedBy === "orchestrator" || chat.owns.length) {
          const outside = touched.filter((f) => !withinOwns(f, chat.owns));
          if (outside.length && landOk(row).ownsOk !== String(row.ready_commit)) {
            store.db.prepare("UPDATE chats SET land_claim = NULL WHERE id = ?").run(chatId);
            const named = outside.slice(0, 6).map((f) => plain(f, 200)).join(", ") + (outside.length > 6 ? ` and ${outside.length - 6} more` : "");
            stopLanding(store, chatId, named, { files: outside, digests: [], owns: String(row.ready_commit) });
            return { ok: true, held: true } as any;
          }
        }
        // Files the runner says land on his setting: the hub looks again, as it journals, at the setting, at the claim's
        // own record and at what it knows of the commit. Anything not covered is held for his OK instead, nothing begun.
        const said: { file: string; raw?: unknown; digest?: unknown }[] = (Array.isArray(b.autoLanded) ? b.autoLanded : []).filter((x: any) => typeof x?.file === "string" && touched.includes(x.file));
        const allowed = row.land_auto === 1 && riskyLanding(store) === "auto" && unrunInfo(store, chatId, row.ready_commit) === null;
        const modeOf = (d: unknown) => (typeof d === "string" ? d.split(":").slice(-2, -1)[0] ?? null : null);
        const refused = said.filter((x) => !allowed || fileAlwaysWaits({ file: x.file, why: typeof x.raw === "string" ? x.raw : "", mode: modeOf(x.digest) }));
        if (refused.length) {
          const digests = refused.map((x) => (typeof x.digest === "string" ? x.digest : fail(400, "a file landed on the setting names its digest")));
          store.db.prepare("UPDATE chats SET land_claim = NULL WHERE id = ?").run(chatId);
          stopLanding(store, chatId, refused.slice(0, 6).map((x) => plain(x.file, 200)).join(", "), { files: refused.map((x) => x.file), digests });
          return { ok: true, held: true } as any;
        }
        store.db
          .prepare("UPDATE chats SET state = 'landing', land_before = ? WHERE id = ?")
          .run(JSON.stringify({ before: b.before, merge: b.merge, branch: String(b.branch).slice(0, 200), touched, autoLanded: autoList(said, touched) }), chatId);
        return { ok: true };
      }
      case "held": {
        // A commit whose check couldn't run is held by what the hub itself holds for it, never by a digest the runner names.
        if (b.unrun === true) {
          const info = unrunInfo(store, chatId, row.ready_commit) ?? fail(400, "no part of this commit's check was left out");
          stopLanding(store, chatId, info.reason, { files: [], digests: [], unrun: info.digest });
          return { ok: true };
        }
        // A hold names every file, or he is asked plainly: an OK for a list cut short would read as an OK for all of it.
        const wholeHeld = wholeList(b.files);
        const wholeDigests = wholeList(b.digests);
        if ("why" in wholeHeld || "why" in wholeDigests) {
          stopLanding(store, chatId, `Hecate can't list everything it would need your OK for: ${"why" in wholeHeld ? wholeHeld.why : (wholeDigests as { why: string }).why}. Nothing of it is in your folder.`);
          return { ok: true };
        }
        const held = wholeHeld.list;
        const digests = wholeDigests.list;
        if (!held.length || !digests.length) fail(400, "a hold names its files");
        stopLanding(store, chatId, plain(note || held.slice(0, 6).join(", "), 1000), { files: held, digests });
        return { ok: true };
      }
      case "landed": {
        if (typeof b.mergeCommit !== "string" || !SHA.test(b.mergeCommit) || typeof b.before !== "string" || !SHA.test(b.before)) fail(400, "mergeCommit and before must be commits");
        const id = randomUUID();
        const branch = typeof b.branch === "string" ? b.branch.slice(0, 200) : (chat.baseBranch ?? "");
        // Files that landed on his setting, not his OK: as the runner says now, else as the journal of this landing says.
        // Only files this landing touched, and none at all when the claim wasn't handed out on "auto".
        // It has landed: the record is kept whatever the list. The whole list when it is whole; else the journal's (whole
        // by begin); never one cut short silently as if it were all of it.
        const sent = wholeList(b.touched);
        let journaled: string[] | null = null;
        try {
          const j = row.land_before == null ? null : JSON.parse(String(row.land_before));
          journaled = Array.isArray(j?.touched) ? j.touched.filter((f: unknown): f is string => typeof f === "string") : null;
        } catch {
          journaled = null;
        }
        const touchedNow = "list" in sent ? sent.list : (journaled ?? files(b.touched));
        // The hub's own journal from begin (validated there) is the record; the runner's list only when there is no journal
        // (a landing that never journaled), and then only on a claim handed out on auto.
        let auto: { file: string; why: string }[] = [];
        let keepStop = false;
        if (row.land_before != null) {
          try {
            auto = autoList(JSON.parse(String(row.land_before)).autoLanded, touchedNow);
          } catch {
            auto = [];
          }
        } else if (row.land_auto === 1) auto = autoList(b.autoLanded, touchedNow);
        // A stop of this chat's journaled landing kept its list: this record carries all of it, never filtered by what it
        // touched (those files may already be in his branch from the stopped landing and are still unseen).
        for (const kept of store.db.prepare("SELECT auto_landed FROM landing_stops WHERE chat_id = ?").all(chatId) as { auto_landed: string }[]) {
          try {
            const have = new Set(auto.map((x) => x.file));
            for (const x of autoList(JSON.parse(kept.auto_landed))) if (!have.has(x.file)) auto.push(x);
          } catch {
            // an unreadable list keeps the rows: they stay unseen
            keepStop = true;
          }
        }
        store.db
          .prepare("INSERT INTO landings (id, project_id, chat_id, task_id, title, merge_commit, before, chat_commit, branch, files, undoes, auto_landed, auto_checked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, chat.projectId, chatId, taskId, chat.title, b.mergeCommit, b.before, String(row.ready_commit), branch, JSON.stringify(touchedNow), chat.undoOf, auto.length ? JSON.stringify(auto) : null, auto.length ? (checkRan(store, chatId, row.ready_commit) ? 1 : 0) : null);
        store.db.prepare("UPDATE landings SET folder = ? WHERE id = ?").run(folderKey(String(store.project(chat.projectId)?.path ?? "")), id);
        if (chat.undoOf) store.db.prepare("UPDATE landings SET undone_by = ? WHERE id = ? AND undone_by IS NULL").run(id, chat.undoOf);
        // The landing is recorded now (with its own auto_landed list): what an earlier stop of it kept is replaced by it.
        if (!keepStop) store.db.prepare("DELETE FROM landing_stops WHERE chat_id = ?").run(chatId);
        store.db.prepare("UPDATE chats SET state = 'landed', land_before = NULL, land_note = NULL WHERE id = ?").run(chatId);
        endWait(store, chatId);
        store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp = ? AND status = 'open'").run(`land:${chatId}`);
        store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE grp LIKE ? AND status = 'open'").run(`landheld:${chatId}:%`);
        const made = landing(store, id)!;
        store.addEvent({
          projectId: chat.projectId,
          taskId,
          kind: "landed",
          data: { chatId, title: chat.title, landingId: id, mergeCommit: made.mergeCommit, branch, files: made.files.length, ...(made.autoLanded.length ? { autoLanded: made.autoLanded, note: made.note } : {}), ...(chat.undoOf ? { undoes: chat.undoOf } : {}) },
        });
        return { ok: true, landing: made };
      }
      case "waiting": {
        store.db.prepare("UPDATE chats SET state = 'ready', land_before = NULL WHERE id = ?").run(chatId);
        setWaiting(store, { ...chat, state: "ready" }, note || "Ready to land · waiting for your folder", taskId);
        return { ok: true };
      }
      case "catch_up": {
        const mark = turnMark(store, chatId);
        const conflict = readConflict(store, chat.projectId, b.conflict);
        const before = conflictOf(store, chatId);
        // A conflict again after the one automatic catch-up since his latest turn: he is asked, never a second try on its own.
        if (conflict && before && before.mark === mark) {
          askConflict(store, chatId, conflict, `It conflicts with your folder's latest work again after catching up once.`);
          return { ok: true };
        }
        // The cap: MAX_CATCH_UPS_TOTAL catch-ups since his latest turn, passed or not; then a plain question.
        const total = catchupsTotal(store, chatId);
        if (total >= catchupsAllowed(store, chatId)) {
          if (conflict) askConflict(store, chatId, conflict, `It has caught up with your folder ${total} times since your last message and still can't land.`);
          else stopLanding(store, chatId, `It has caught up with your folder's latest work ${total} times since your last message and still hasn't landed: your folder keeps moving under it`);
          return { ok: true };
        }
        const queued = queueCatchUp(store, chatId, conflict, conflict ? conflictNote(conflict) : note || "Catching up with your folder's latest work");
        if (conflict) setExtra(store, chatId, "conflict", JSON.stringify({ ...conflict, mark, task: queued }));
        return { ok: true, taskId: queued };
      }
      case "stopped": {
        stopLanding(store, chatId, note || "it can't land without you");
        return { ok: true };
      }
      case "nothing": {
        store.db.prepare("UPDATE chats SET state = 'open', ready_at = NULL, land_before = NULL, land_note = ? WHERE id = ?").run(note || "Nothing to land", chatId);
        endWait(store, chatId);
        return { ok: true };
      }
      default:
        return fail(400, "outcome must be begin, landed, waiting, catch_up, held, stopped, nothing or release");
    }
  });
}

/**
 * Undo: a new build chat whose first turn reverts the landing's merge commit (`git revert -m 1`) in its own clone of
 * his folder, then is checked and verified, and lands through the same queue and gates as any work. A revert that
 * conflicts with later landings is resolved by the agent in that turn. History is never reset.
 */
export function undoLanding(store: Store, config: Config, landingId: string): { chat: ProjectChat; taskId: string } {
  return store.tx(() => {
    const l = landing(store, landingId) ?? fail(404, "no such landing");
    if (l.undoneBy) fail(409, "this landing has already been undone");
    if (l.undoChatId) {
      const was = store.chat(l.undoChatId);
      if (was && was.state !== "closed") fail(409, `it is already being undone (${was.title})`);
    }
    const original = chatRow(store, l.chatId);
    const builder = original?.builder_model == null ? null : String(original.builder_model);
    const chat = store.addChat({ projectId: l.projectId, kind: "build", title: `Undo: ${l.title}`.slice(0, 120), inPlace: false, startedBy: "owner", undoOf: l.id }, config);
    const asked = store.task(l.taskId)?.brief ?? l.title;
    const brief = [
      UNDO_MARK,
      `Undo the landing "Land: ${l.title}" (merge commit ${l.mergeCommit}) in your folder: Hecate reverts it (git revert -m 1) in this chat's copy. Keep everything that landed after it.`,
      "",
      "The work being undone, as it was asked:",
      asked,
    ].join("\n");
    const t = store.addTask({ projectId: l.projectId, brief, model: CATCH_UP_MODEL, chatId: chat.id, gitStep: { op: "undo", commit: l.mergeCommit, landingId: l.id, builder } });
    store.db.prepare("UPDATE landings SET undo_chat_id = ? WHERE id = ?").run(chat.id, l.id);
    return { chat: store.chat(chat.id)!, taskId: t.id };
  });
}

/** His answer to a landing that stopped. */
export function landingAnswered(store: Store, item: InboxItem): void {
  if (!item.group?.startsWith("land:") || item.status !== "answered") return;
  const chatId = item.group.slice("land:".length);
  const chat = store.chat(chatId);
  if (!chat || CHAT_ENDS.includes(chat.state)) return;
  // A conflict question ("<B> and <A> both changed a.ts"): read by the position of his answer among its options.
  if (item.command === CONFLICT_ASKED) {
    const at = item.options.findIndex((o) => o.label === item.answer);
    const conflict = conflictOf(store, chatId);
    const ready = chat.state === "open" && chatRow(store, chatId)?.ready_commit != null;
    store.tx(() => {
      if ((at === 0 || at === 1) && ready && conflict) {
        // Redo: a turn of his (it starts the catch-up count again), with its brief and the other work named. Merge again:
        // one more catch-up. Either way, if it fails he is asked again, never retried on its own.
        const queued = queueCatchUp(store, chatId, conflict, at === 0 ? `Redoing on top of ${others(conflict)}` : conflictNote(conflict), at === 0);
        setExtra(store, chatId, "conflict", JSON.stringify({ ...conflict, mark: turnMark(store, chatId), task: queued }));
      } else if (at === 2) {
        try {
          store.closeChat(chatId);
        } catch {
          // a turn of it is open: it stays as it is
        }
      }
    });
    return;
  }
  if (item.answer === LAND_OK) {
    try {
      // A question about a commit whose check couldn't run names that commit: it is the one his OK covers, and
      // okLanding refuses it when the chat has moved on. One about files outside its owns names its commit too.
      const row = chatRow(store, chatId);
      const held = row && landOk(row).unrunAsked !== null;
      const named = item.command?.match(/^unrun:([0-9a-f]{40,64}):(.*)$/);
      if (!!held !== !!named) return; // a question about a hold other than the one the chat is held for
      const owned = item.command?.match(/^owns:([0-9a-f]{40,64})$/);
      if (!!(row && landOk(row).ownsAsked !== null) !== !!owned) return;
      okLanding(store, chatId, named?.[1] ?? owned?.[1], named?.[2]);
    } catch {
      // no longer held (a new turn made it ready again): nothing to do
    }
  } else if (item.answer === LAND_RETRY && chat.state === "open" && chatRow(store, chatId)?.ready_commit != null) {
    store.db.prepare("UPDATE chats SET state = 'ready', ready_at = ?, catchups_failed = 0, land_note = NULL, land_checked_at = NULL WHERE id = ?").run(now(), chatId);
    // Past the cap, his "Try again" allows exactly one more catch-up (until his next turn).
    const mark = turnMark(store, chatId);
    const x = extra(store, chatId);
    if (catchupsTotal(store, chatId) >= catchupsAllowed(store, chatId)) {
      setExtra(store, chatId, "granted", (Number(x.granted_mark) === mark ? Number(x.granted) : 0) + 1);
      setExtra(store, chatId, "granted_mark", mark);
    }
    holdUnchecked(store, chatId);
  } else if (item.answer === LAND_CLOSE) {
    try {
      store.closeChat(chatId);
    } catch {
      // a turn of it is open: it stays as it is
    }
  }
}

/** The most of a held file shown as text. */
const HELD_MAX = 1 << 20;

/**
 * The files a chat is held for, as his OK would land them: each digest's blob read from his own folder's store (where
 * the landing's merge wrote it), never from the chat's clone. Text when it is under HELD_MAX and not binary.
 */
export function heldFiles(store: Store, chatId: string): { file: string; mode: string; blob: string | null; text: string | null; note: string | null }[] {
  const chat = store.chat(chatId) ?? fail(404, "no such chat");
  const project = store.project(chat.projectId) ?? fail(404, "no such project");
  const git = (args: string[], maxBuffer: number) =>
    execFileSync("/usr/bin/git", ["-C", project.path, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "--no-replace-objects", "--no-pager", ...args], {
      maxBuffer,
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1" },
    });
  return landOk(chatRow(store, chatId)!).asked.map((d) => {
    // "<path>:<mode>:<blob>", the path itself possibly holding colons.
    const m = d.match(/^([\s\S]+):([^:]*):([^:]*)$/);
    const file = m?.[1] ?? d;
    const mode = m?.[2] ?? "";
    const blob = m && SHA.test(m[3]) ? m[3] : null;
    if (!blob) return { file, mode, blob: null, text: null, note: "This change removes the file." };
    try {
      const size = Number(git(["cat-file", "-s", blob], 1 << 10).toString().trim());
      if (git(["cat-file", "-t", blob], 1 << 10).toString().trim() !== "blob") return { file, mode, blob, text: null, note: "Not a file's content." };
      if (size > HELD_MAX) return { file, mode, blob, text: null, note: `Too long to show here (${size} bytes).` };
      const body = git(["cat-file", "blob", blob], HELD_MAX + 1024);
      if (body.includes(0)) return { file, mode, blob, text: null, note: "A binary file." };
      return { file, mode, blob, text: body.toString("utf8"), note: mode === "120000" ? "A link; its text is where it points." : null };
    } catch {
      return { file, mode, blob, text: null, note: "Your folder's git couldn't read this content." };
    }
  });
}

/** What a project's chats are judged with besides the commit: his ignored files to copy in, and its install command. */
export interface Judging {
  checkFiles: string[];
  installCommand: string | null;
}

export function judging(store: Store, projectId: string): Judging {
  const r = store.db.prepare("SELECT check_files, install_command FROM project_judging WHERE project_id = ?").get(projectId) as Row | undefined;
  let files: unknown = [];
  try {
    files = JSON.parse(String(r?.check_files ?? "[]"));
  } catch {
    files = [];
  }
  return { checkFiles: Array.isArray(files) ? files.filter(validCheckFile) : [], installCommand: r?.install_command == null ? null : String(r.install_command) };
}

function readJudging(b: any): Judging {
  if (!b || typeof b !== "object") fail(400, "body must be {checkFiles: [paths], installCommand: text or null}");
  const files: unknown = b.checkFiles ?? [];
  if (!Array.isArray(files) || files.length > 100) fail(400, "checkFiles must be a list of at most 100 paths");
  for (const f of files as unknown[])
    if (!validCheckFile(f)) fail(400, `checkFiles: ${JSON.stringify(f)} isn't allowed: give a path inside the project (no leading /, no .., nothing in .git)`);
  const c: unknown = b.installCommand ?? null;
  if (c !== null && typeof c !== "string") fail(400, "installCommand must be text, or null for the usual one");
  const command = typeof c === "string" ? c.trim() : "";
  if (command.length > 1000 || /[\0\r\n]/.test(command)) fail(400, "installCommand must be one line of at most 1000 characters");
  return { checkFiles: [...new Set(files as string[])], installCommand: command || null };
}

export function landingRoutes(route: RouteFn, store: Store, config: Config, opts: LandingOptions): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS project_judging (
    project_id TEXT PRIMARY KEY REFERENCES projects(id),
    check_files TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(check_files)),
    install_command TEXT
  )`);
  /**
   * How his chats are judged: checkFiles (ignored files of his folder copied into each judged checkout, so the
   * sandboxed check can read them) and installCommand (what installs changed dependencies there; by lockfile if null).
   */
  route("GET", "/v1/projects/:id/judging", ["app", "runner"], (_r, _b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    return judging(store, p.id);
  });
  route("PUT", "/v1/projects/:id/judging", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    const j = readJudging(b);
    store.db
      .prepare("INSERT INTO project_judging (project_id, check_files, install_command) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET check_files = excluded.check_files, install_command = excluded.install_command")
      .run(p.id, JSON.stringify(j.checkFiles), j.installCommand);
    return j;
  });
  /** What a chat held for his OK would land: each file's content from his folder's store, by the blob he would OK. */
  route("GET", "/v1/chats/:id/held", ["app"], (_r, _b, p) => {
    const row = chatRow(store, p.id);
    // A chat held because part of its check couldn't run: the commit his OK would cover, and why.
    const commit = row?.ready_commit == null ? null : String(row.ready_commit);
    const info = row && commit ? unrunInfo(store, p.id, commit) : null;
    const asked = !!info && landOk(row!).unrunAsked === info.digest;
    return { files: heldFiles(store, p.id), unrun: asked && info ? { commit, task: info.task, reason: info.reason } : null };
  });
  /** A project's landings (newest first, each with its Undo state) and its landing queue. */
  route("GET", "/v1/projects/:id/landings", ["app"], (_r, _b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    return { landings: landings(store, p.id), queue: landingQueue(store, p.id) };
  });
  /** How files on Ship's risky list land: "auto" (the default) or "wait" for his OK. His devices only. */
  // `alwaysWaits` is the one list (src/runner/landwaits.ts) of what waits for his OK whatever the setting says; the apps show it.
  route("GET", "/v1/landing/settings", ["app"], () => ({ riskyLanding: riskyLanding(store), alwaysWaits: alwaysWaitsText() }));
  route("PUT", "/v1/landing/settings", ["app"], (_r, b) => {
    if (b?.riskyLanding !== "auto" && b?.riskyLanding !== "wait") fail(400, 'riskyLanding must be "auto" or "wait"');
    setRiskyLanding(store, b.riskyLanding);
    return { riskyLanding: riskyLanding(store), alwaysWaits: alwaysWaitsText() };
  });
  route("GET", "/v1/landings/:id", ["app"], (_r, _b, p) => landing(store, p.id) ?? fail(404, "no such landing"));
  /** Undo, from his devices only: a revert of the landing, landed through the same queue and gates. */
  route("POST", "/v1/landings/:id/undo", ["app"], (_r, _b, p) => undoLanding(store, config, p.id));
  /** His OK, from his devices only, for a chat held because it changes files that can change what runs as him. */
  route("POST", "/v1/chats/:id/land-ok", ["app"], (_r, b, p) => okLanding(store, p.id, typeof b?.commit === "string" ? b.commit : undefined, typeof b?.task === "string" ? b.task : undefined));
  /** The runner asks for the next landing (ownRepo: Hecate's own checkout, which lands only when nothing runs). */
  route("POST", "/v1/landings/claim", ["runner"], async (_r, b) => ({ job: await claimLanding(store, opts, typeof b.ownRepo === "string" ? b.ownRepo : null) }));
  route("POST", "/v1/chats/:id/landing", ["runner"], (_r, b, p) => reportLanding(store, p.id, b));
}
