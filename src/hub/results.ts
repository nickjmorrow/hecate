// A task's result page: its verdict, checks, changed files and diff, in one read for the app.
// The diff comes from the runner (src/runner/diff.ts), which posts it when the round reaches its review.
import type { HubEvent } from "../shared/types.ts";
import { derive, runnerOnline } from "./board.ts";
import { HttpError, type Store } from "./db.ts";
import type { Role } from "./config.ts";
import { listComments, proofRoutes, sentBackTo, type Screenshot } from "./proof.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;
type Row = Record<string, unknown>;

/** The most diff text kept, in characters (the runner cuts to this too). */
export const MAX_DIFF_CHARS = 400_000;
const MAX_FILES = 1000;

export interface DiffFile {
  path: string;
  added: number | null;
  removed: number | null;
  outsideOwned: boolean;
  /** He had already changed it when the task started, so its counts and hunks are left out (null). */
  hadOwnerEdits: boolean;
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

const count = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Checks the runner's body and keeps only the fields the table holds. */
function readDiff(b: any): { base: string; text: string; truncated: boolean; files: DiffFile[] } {
  if (!b || typeof b !== "object") fail(400, "body must be an object");
  if (typeof b.base !== "string" || !b.base || b.base.length > 100) fail(400, "base must be a commit id");
  if (typeof b.text !== "string") fail(400, "text must be a string");
  if (b.text.length > MAX_DIFF_CHARS) fail(400, `text is over ${MAX_DIFF_CHARS} characters`);
  if (typeof b.truncated !== "boolean") fail(400, "truncated must be true or false");
  if (!Array.isArray(b.files) || b.files.length > MAX_FILES) fail(400, `files must be a list of at most ${MAX_FILES}`);
  const files = b.files.map((f: any): DiffFile => {
    const owner = f?.hadOwnerEdits === true;
    const counted = owner ? (v: unknown) => v === null : count;
    if (!f || typeof f.path !== "string" || !f.path || !counted(f.added) || !counted(f.removed) || typeof f.outsideOwned !== "boolean" || (f.hadOwnerEdits !== undefined && typeof f.hadOwnerEdits !== "boolean")) fail(400, "each file needs path, added, removed (null when hadOwnerEdits) and outsideOwned");
    return { path: f.path, added: f.added, removed: f.removed, outsideOwned: f.outsideOwned, hadOwnerEdits: owner };
  });
  return { base: b.base, text: b.text, truncated: b.truncated, files };
}

/** The task's events that move its state, oldest first (what the board reads, for one task). */
function taskEvents(store: Store, taskId: string): HubEvent[] {
  const rows = store.db
    .prepare("SELECT * FROM events WHERE task_id = ? AND kind NOT IN ('assistant_text','tool_use','tool_result','user_message','message_unsent') ORDER BY seq")
    .all(taskId) as Row[];
  return rows.map((r) => ({ seq: Number(r.seq), at: String(r.at), projectId: String(r.project_id), taskId: r.task_id ? String(r.task_id) : null, sessionId: r.session_id ? String(r.session_id) : null, kind: r.kind as HubEvent["kind"], data: JSON.parse(String(r.data)) }));
}

/** Everything the result page shows. Null for an unknown task. */
export function taskResult(store: Store, taskId: string) {
  const task = store.task(taskId);
  if (!task) return null;
  const events = taskEvents(store, taskId);
  const open = (store.db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE task_id = ? AND status = 'open'").get(taskId) as Row).n as number;
  // The board's own rule, on this task's events alone.
  const d = derive(events, open, runnerOnline(store));
  const state = d.state === "done" ? "passed" : d.state === "working" || d.state === "checking" ? "running" : d.state;
  const end = [...events].reverse().find((e) => e.kind === "task_done" || e.kind === "task_failed" || e.kind === "task_stopped" || e.kind === "budget_blocked" || e.kind === "task_capped");
  const done = events.find((e) => e.kind === "task_done");
  const result = store.latestResult(taskId);
  const lastVerdict = [...events].reverse().find((e) => e.kind === "verdict");
  const verdict = result?.verdict
    ? { pass: result.verdict.pass, reasons: result.verdict.reasons, checked: result.verdict.checked }
    : lastVerdict
      ? { pass: lastVerdict.data.result === "pass", reasons: lastVerdict.data.text ? [String(lastVerdict.data.text)] : [], checked: [] as string[] }
      : null;
  const stored = store.db.prepare("SELECT base, text, truncated, files FROM task_diffs WHERE task_id = ?").get(taskId) as Row | undefined;
  const files: DiffFile[] = stored
    ? (JSON.parse(String(stored.files)) as DiffFile[]).map((f) => ({ ...f, hadOwnerEdits: f.hadOwnerEdits ?? false }))
    : (result?.filesChanged ?? []).map((path) => ({ path, added: 0, removed: 0, outsideOwned: result!.outsideOwned.includes(path), hadOwnerEdits: false }));
  return {
    task: {
      id: task.id,
      projectId: task.projectId,
      projectName: store.project(task.projectId)?.name ?? task.projectId,
      brief: task.brief,
      state,
      finishedAt: end?.at ?? null,
      commit: done?.data.commit ? String(done.data.commit) : null,
      branch: done?.data.branch ? String(done.data.branch) : null,
      merged: typeof done?.data.merged === "boolean" ? done.data.merged : null,
    },
    verdict,
    checks: (result?.checks ?? []).map((c) => ({ name: c.name, command: c.command, passed: c.ok, tail: c.output, ...(typeof c.ms === "number" ? { ms: c.ms } : {}) })),
    files,
    diff: stored ? { base: String(stored.base), text: String(stored.text), truncated: Number(stored.truncated) === 1 } : null,
    // The proof command's images (ids for GET /v1/pictures/:id) and why there are none, if it failed.
    screenshots: (result?.screenshots ?? []) as Screenshot[],
    screenshotNote: result?.screenshotNote ?? null,
    comments: listComments(store, taskId),
    // The new task his latest send back started (for "Open it"); null when none, or sent before the hub kept the link.
    sentBackTo: sentBackTo(store, taskId),
  };
}

export function resultRoutes(route: RouteFn, store: Store): void {
  proofRoutes(route, store);
  // App only: the runner posts the diff and never reads the result page back.
  route("GET", "/v1/tasks/:id/result", ["app"], (_r, _b, p) => taskResult(store, p.id) ?? fail(404, "no such task"));

  // The runner replaces the task's diff each round it reaches its review.
  route("POST", "/v1/tasks/:id/diff", ["runner"], (_r, b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    const d = readDiff(b);
    store.db
      .prepare(
        `INSERT INTO task_diffs (task_id, base, text, truncated, files) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET base = excluded.base, text = excluded.text, truncated = excluded.truncated, files = excluded.files,
           created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .run(p.id, d.base, d.text, d.truncated ? 1 : 0, JSON.stringify(d.files));
    return { ok: true };
  });
}
