// Screenshots as proof, and comments that send a task back. A project may name a command that takes screenshots of
// the fixed screens; the runner runs it after the checks pass and the hub keeps the images it left (through the same
// picture checks as a question's). He reads the result, comments on the diff, a screenshot or the whole task, and the
// comments go back to the agent as the next task's brief.
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, sep } from "node:path";
import type { Role } from "./config.ts";
import { HttpError, type Store } from "./db.ts";
import { storePicture } from "./pictures.ts";
import { taskResult } from "./results.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;
type Row = Record<string, unknown>;

export const PROOF_COMMAND_MAX = 500;
export const SHOTS_MAX = 6;
/** The most files looked at in the shots folder, so a command that fills it cannot make the hub read forever. */
const SHOTS_LOOKED_AT = 200;
export const COMMENTS_MAX = 30;
export const COMMENT_TEXT_MAX = 2000;
/** The brief's own limit (server.ts), so a brief with comments added stays one the hub would accept. */
const BRIEF_MAX = 20_000;

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

const SCHEMA = `
-- The command that takes a project's screenshots (off when there is no row).
CREATE TABLE IF NOT EXISTS project_proof (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  command TEXT NOT NULL
);
-- What he wrote when he sent a task back; sent = 1 once they went into the next task's brief.
CREATE TABLE IF NOT EXISTS task_comments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  round INTEGER NOT NULL,
  on_kind TEXT NOT NULL CHECK (on_kind IN ('diff','screenshot','task')),
  file TEXT,
  line INTEGER,
  side TEXT CHECK (side IN ('old','new')),
  picture TEXT,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0,1))
);
CREATE INDEX IF NOT EXISTS task_comments_task ON task_comments(task_id, created_at);
`;

export interface Screenshot {
  picture: string;
  name: string;
}

export interface Comment {
  id: string;
  on: "diff" | "screenshot" | "task";
  file: string | null;
  line: number | null;
  side: "old" | "new" | null;
  picture: string | null;
  text: string;
  createdAt: string;
}

export function proofCommand(store: Store, projectId: string): string | null {
  const r = store.db.prepare("SELECT command FROM project_proof WHERE project_id = ?").get(projectId) as Row | undefined;
  return r ? String(r.command) : null;
}

/** A command as he typed it: one line, no NUL, not long. Empty means off. */
function readCommand(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string") return fail(400, "command must be text, or null to turn screenshots off");
  const c = v.trim();
  if (c.length > PROOF_COMMAND_MAX) fail(400, `command is longer than ${PROOF_COMMAND_MAX} characters`);
  if (/[\0\r\n]/.test(c)) fail(400, "command must be one line");
  return c || null;
}

/**
 * Keeps the images a proof command left in its shots folder: at most SHOTS_MAX, in name order. Anything that is a
 * link, not a file, too big or not an image is skipped, not an error: the proof never fails a task.
 */
export function storeShots(store: Store, dir: string): { screenshots: Screenshot[]; skipped: number } {
  // The runner's own temp folder for this run and nothing else, whoever asks.
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return fail(400, "no such shots folder");
  }
  const tmp = realpathSync(tmpdir());
  if (basename(real) !== "shots" || !basename(dirname(real)).startsWith("hecate-check-") || dirname(dirname(real)) !== tmp || !real.startsWith(tmp + sep)) fail(400, "not a shots folder of a check run");
  // Held open as a folder (never a link), so a swap of it for another folder while reading is noticed below.
  let fd: number;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    return fail(400, "not a shots folder of a check run");
  }
  try {
    const before = fstatSync(fd);
    // All or nothing: a folder that moved midway keeps none of the pictures stored for it.
    return store.tx(() => {
      // A symlink's entry is not a file here, so a link to something elsewhere is never opened.
      const names = readdirSync(real, { withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => e.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, SHOTS_LOOKED_AT);
      const screenshots: Screenshot[] = [];
      let skipped = 0;
      for (const n of names) {
        if (screenshots.length >= SHOTS_MAX) break;
        try {
          // The shots folder is the root: the realpath, O_NOFOLLOW, size and image checks are the question pictures'.
          screenshots.push({ picture: storePicture(store, real, n), name: n.slice(0, n.length - extname(n).length) || n });
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          skipped++;
        }
      }
      let moved = false;
      try {
        const now = statSync(real);
        moved = realpathSync(dir) !== real || now.ino !== before.ino || now.dev !== before.dev;
      } catch {
        moved = true;
      }
      if (moved) fail(400, "the shots folder changed while it was read");
      return { screenshots, skipped };
    });
  } finally {
    closeSync(fd);
  }
}

/** The task his latest send back started, or null (nothing sent, or sent before the hub kept the link). */
export function sentBackTo(store: Store, taskId: string): string | null {
  const r = store.db.prepare("SELECT sent_task_id FROM task_comments WHERE task_id = ? AND sent_task_id IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(taskId) as Row | undefined;
  return r?.sent_task_id == null ? null : String(r.sent_task_id);
}

export function listComments(store: Store, taskId: string): Comment[] {
  const rows = store.db.prepare("SELECT * FROM task_comments WHERE task_id = ? ORDER BY created_at, rowid").all(taskId) as Row[];
  return rows.map((r) => ({
    id: String(r.id),
    on: r.on_kind as Comment["on"],
    file: r.file == null ? null : String(r.file),
    line: r.line == null ? null : Number(r.line),
    side: r.side == null ? null : (r.side as "old" | "new"),
    picture: r.picture == null ? null : String(r.picture),
    text: String(r.text),
    createdAt: String(r.created_at),
  }));
}

type Asked = { on: Comment["on"]; file: string | null; line: number | null; side: "old" | "new" | null; picture: string | null; text: string };

/** His comments, checked against what the task's result page shows (the files it changed, its screenshots). */
function readComments(b: any, files: Set<string>, pictures: Map<string, string>): Asked[] {
  if (!b || !Array.isArray(b.comments) || b.comments.length < 1 || b.comments.length > COMMENTS_MAX) fail(400, `comments must be a list of 1 to ${COMMENTS_MAX}`);
  return b.comments.map((c: any, i: number): Asked => {
    const at = `comment ${i + 1}`;
    if (!c || typeof c !== "object") return fail(400, `${at} must be an object`);
    if (typeof c.text !== "string" || !c.text.trim() || c.text.length > COMMENT_TEXT_MAX) fail(400, `${at}: text must be 1 to ${COMMENT_TEXT_MAX} characters`);
    const text = c.text.trim();
    if (c.on === "task") return { on: "task", file: null, line: null, side: null, picture: null, text };
    if (c.on === "screenshot") {
      if (typeof c.picture !== "string" || !pictures.has(c.picture)) fail(400, `${at}: that picture is not one of this task's screenshots`);
      return { on: "screenshot", file: null, line: null, side: null, picture: c.picture, text };
    }
    if (c.on === "diff") {
      if (typeof c.file !== "string" || !files.has(c.file)) fail(400, `${at}: that file is not one this task changed`);
      if (!Number.isInteger(c.line) || c.line < 1) fail(400, `${at}: line must be a whole number from 1`);
      if (c.side !== "old" && c.side !== "new") fail(400, `${at}: side must be "old" or "new"`);
      return { on: "diff", file: c.file, line: c.line, side: c.side, picture: null, text };
    }
    return fail(400, `${at}: on must be "diff", "screenshot" or "task"`);
  });
}

/** The brief's section for his comments, one line each (a comment's own line and paragraph breaks become spaces). */
export function commentsBrief(comments: Asked[], names: Map<string, string>): string {
  const one = (t: string) => t.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, " ");
  // A file's name is the worker's (the diff lists it): control characters and line separators in it are written as
  // \uXXXX escapes, so it can never add a line to the brief.
  const name = (t: string) => t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const lines = comments.map((c) =>
    c.on === "diff" ? `- ${name(c.file!)}:${c.line} (${c.side}): ${one(c.text)}` : c.on === "screenshot" ? `- screenshot ${name(JSON.stringify(names.get(c.picture!) ?? ""))}: ${one(c.text)}` : `- ${one(c.text)}`,
  );
  return `He sent it back with these comments:\n${lines.join("\n")}`;
}

export function proofRoutes(route: RouteFn, store: Store): void {
  store.db.exec(SCHEMA);
  // The task a send back started, kept on each comment of that send (older rows have none).
  const cols = store.db.prepare("PRAGMA table_info(task_comments)").all() as Row[];
  if (!cols.some((c) => c.name === "sent_task_id")) store.db.exec("ALTER TABLE task_comments ADD COLUMN sent_task_id TEXT");

  route("GET", "/v1/projects/:id/proof", ["app", "runner"], (_r, _b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    return { command: proofCommand(store, p.id) };
  });

  route("PUT", "/v1/projects/:id/proof", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    if (!b || typeof b !== "object" || !("command" in b)) fail(400, "body must be {command: text or null}");
    const command = readCommand(b.command);
    if (command === null) store.db.prepare("DELETE FROM project_proof WHERE project_id = ?").run(p.id);
    else store.db.prepare("INSERT INTO project_proof (project_id, command) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET command = excluded.command").run(p.id, command);
    return { command };
  });

  // The runner has the images of one check run kept; it gets back their ids.
  route("POST", "/v1/tasks/:id/shots", ["runner"], (_r, b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    if (!b || typeof b.dir !== "string" || !b.dir) fail(400, "dir must be the shots folder's path");
    return storeShots(store, b.dir);
  });

  /**
   * He sends a finished task back with comments. The task has ended, so, as with a retry, the next round is a new task
   * (the old one's result stays as it was): the same brief, spec and model, and the comments added to the brief.
   */
  route("POST", "/v1/tasks/:id/sendback", ["app"], (_r, b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (!store.taskEnded(task.id)) fail(409, "the task is still running");
    if (!store.latestResult(task.id)) fail(409, "the task has no finished round to comment on");
    if (store.openTask(task.projectId)) fail(409, "another task is open for this project: stop it first");
    const page = taskResult(store, task.id)!;
    const names = new Map(page.screenshots.map((s) => [s.picture, s.name]));
    const asked = readComments(b, new Set(page.files.map((f) => f.path)), names);
    const brief = `${task.brief}\n\n${commentsBrief(asked, names)}`;
    if (brief.length > BRIEF_MAX) fail(400, `the brief with these comments is over ${BRIEF_MAX} characters`);
    const round = Number((store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND kind = 'task_result'").get(task.id) as Row).n);
    return store.tx(() => {
      // The same as a retry: the task's own model, and an orchestrator task stays its own and with its request.
      const again = store.addTask({ projectId: task.projectId, goalId: task.goalId, brief, spec: task.spec, model: task.model, chatId: store.chatStillOpen(task.chatId) });
      const ins = store.db.prepare("INSERT INTO task_comments (id, task_id, round, on_kind, file, line, side, picture, text, sent, sent_task_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)");
      for (const c of asked) ins.run(randomUUID(), task.id, round, c.on, c.file, c.line, c.side, c.picture, c.text, again.id);
      store.db.prepare("UPDATE tasks SET origin = (SELECT origin FROM tasks WHERE id = ?), request_id = (SELECT request_id FROM tasks WHERE id = ?) WHERE id = ?").run(task.id, task.id, again.id);
      return { taskId: again.id, comments: asked.length };
    });
  });
}
