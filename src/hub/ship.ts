// Ship it: after a task passes, Hecate runs the project's ship recipe (his own short list of shell commands: build,
// install, deploy, push) on his Ship button, or on its own when he turned auto-ship on (off by default). Recipes are
// data he reads and edits in the app; no worker can write one. The runner runs the steps (src/runner/ship.ts) and
// refuses a push to a public repo when the privacy check hits; this file keeps the record of each run.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { HttpError, folderKey, type Store } from "./db.ts";
import { isOwnRepo } from "../runner/selfrepo.ts";
import { SAFE_GIT } from "../runner/check.ts";
import { hitKey } from "../runner/ship-rules.ts";
import { plain } from "../runner/landwaits.ts";
import { gitMetaChanged, gitMetaSnapshot, passEnvRefused, recipeFiles, riskyChanges, gitLocation, scanCommit, scanLocalOutgoing, scrub, unreadableInclude, type RiskyFile } from "../runner/ship.ts";

export { recipeFiles };
import type { Role } from "./config.ts";
import type { Ship, ShipRecipe, ShipRun, ShipState, ShipStep } from "../shared/types.ts";

const run = promisify(execFile);

export const MAX_STEPS = 12;
export const MAX_COMMAND = 500;
const MAX_PASS_ENV = 20;
const MAX_ALLOW_EMAILS = 50;
/** Output kept per step: its last lines. */
export const TAIL_LINES = 30;
const MAX_TAIL = 8000;
const MAX_NOTE = 1500;

/** The first recipe for Hecate's own repo: bring the task's branch in, check everything, build the Mac app. */
export const OWN_RECIPE = [
  'git merge-base --is-ancestor "$HECATE_COMMIT" HEAD || git merge --ff-only "$HECATE_COMMIT"',
  "npm test",
  "app/scripts/check",
  "app/scripts/build-mac.sh",
];

type Row = Record<string, unknown>;

/** A reply with a status other than 200 (the server sends `body` with it). */
export class Reply {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    this.status = status;
    this.body = body;
  }
}

function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

const toShip = (r: Row): Ship => ({
  id: String(r.id),
  taskId: String(r.task_id),
  projectId: String(r.project_id),
  trigger: r.via as Ship["trigger"],
  state: r.state as ShipState,
  plan: JSON.parse(String(r.plan)),
  steps: JSON.parse(String(r.steps)),
  note: r.note == null ? null : String(r.note),
  createdAt: String(r.created_at),
  startedAt: r.started_at == null ? null : String(r.started_at),
  finishedAt: r.finished_at == null ? null : String(r.finished_at),
});

/**
 * Hecate's own repo gets its first recipe from here, once: only while the project has none (an emptied recipe is
 * still his, never refilled). `own` null skips it (tests).
 */
export function seedOwnRecipe(store: Store, own: string | null): string | null {
  if (!own) return null;
  for (const p of store.projects()) {
    if (!isOwnRepo(p.path, own)) continue;
    const made = store.db.prepare("INSERT INTO ship_recipes (project_id, steps) VALUES (?, ?) ON CONFLICT(project_id) DO NOTHING").run(p.id, JSON.stringify(OWN_RECIPE));
    return Number(made.changes) ? p.id : null;
  }
  return null;
}

export function recipe(store: Store, projectId: string): ShipRecipe {
  const r = store.db.prepare("SELECT * FROM ship_recipes WHERE project_id = ?").get(projectId) as Row | undefined;
  if (!r) return { steps: [], autoShip: false, privacyCheck: null, passEnv: [], allowEmails: [], updatedAt: null };
  return {
    steps: JSON.parse(String(r.steps)),
    autoShip: r.auto_ship === 1,
    privacyCheck: r.privacy_check == null ? null : String(r.privacy_check),
    passEnv: JSON.parse(String(r.pass_env ?? "[]")),
    allowEmails: JSON.parse(String(r.allow_emails ?? "[]")),
    updatedAt: String(r.updated_at),
  };
}

/** A command he typed: one line, not empty, not too long. */
const command = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v.trim()) fail(400, `${name} must be a command (text, not empty)`);
  if (v.length > MAX_COMMAND) fail(400, `${name} is longer than ${MAX_COMMAND} characters`);
  if (/[\0\n\r]/.test(v)) fail(400, `${name} must be one line`);
  return v.trim();
};

/** A list of short words he typed: each checked by `ok`, at most `max`. Left out (an older app): null, kept as is. */
const words = (v: unknown, name: string, max: number, ok: RegExp, what: string): string[] | null => {
  if (v === undefined) return null;
  if (!Array.isArray(v) || v.length > max) fail(400, `${name} must be a list of up to ${max} ${what}`);
  const out = [...new Set(v.map((x) => (typeof x === "string" ? x.trim() : x)))];
  for (const x of out) if (typeof x !== "string" || !ok.test(x)) fail(400, `${name}: ${JSON.stringify(x).slice(0, 80)} isn't ${what.replace(/s$/, "")}`);
  return out as string[];
};

export type RecipeInput = Omit<ShipRecipe, "updatedAt" | "passEnv" | "allowEmails"> & { passEnv: string[] | null; allowEmails: string[] | null };

/** The recipe from his app, checked. Anything else is refused with what's wrong in words. */
export function checkRecipe(b: any): RecipeInput {
  if (!b || typeof b !== "object") fail(400, "send {steps, autoShip, privacyCheck}");
  const extra = Object.keys(b).filter((k) => !["steps", "autoShip", "privacyCheck", "passEnv", "allowEmails"].includes(k));
  if (extra.length) fail(400, `unknown field ${extra[0]}: a recipe has only steps, autoShip, privacyCheck, passEnv and allowEmails`);
  if (!Array.isArray(b.steps) || b.steps.length > MAX_STEPS) fail(400, `steps must be a list of up to ${MAX_STEPS} commands`);
  const steps = b.steps.map((s: unknown, i: number) => command(s, `step ${i + 1}`));
  if (typeof b.autoShip !== "boolean") fail(400, "autoShip must be true or false");
  const privacyCheck = b.privacyCheck === null || b.privacyCheck === undefined ? null : command(b.privacyCheck, "privacyCheck");
  const passEnv = words(b.passEnv, "passEnv", MAX_PASS_ENV, /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "environment variable names");
  for (const name of passEnv ?? []) {
    const why = passEnvRefused(name);
    if (why) fail(400, `passEnv: ${name} can't be passed to steps: ${why}`);
  }
  const allowEmails = words(b.allowEmails, "allowEmails", MAX_ALLOW_EMAILS, /^(?:[^\s@]{1,64})?@[^\s@]+\.[^\s@]+$/, "email addresses or @domains");
  return { steps, autoShip: b.autoShip, privacyCheck, passEnv, allowEmails };
}

/** Saves a recipe; a list left out (null) keeps what was there. */
export function setRecipe(store: Store, projectId: string, r: RecipeInput | Omit<ShipRecipe, "updatedAt">): void {
  const list = (v: string[] | null | undefined) => (v == null ? null : JSON.stringify(v));
  store.db
    .prepare(
      `INSERT INTO ship_recipes (project_id, steps, auto_ship, privacy_check, pass_env, allow_emails) VALUES (?, ?, ?, ?, COALESCE(?, '[]'), COALESCE(?, '[]'))
       ON CONFLICT(project_id) DO UPDATE SET steps = excluded.steps, auto_ship = excluded.auto_ship, privacy_check = excluded.privacy_check,
         pass_env = COALESCE(?, pass_env), allow_emails = COALESCE(?, allow_emails),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    )
    .run(projectId, JSON.stringify(r.steps), r.autoShip ? 1 : 0, r.privacyCheck, list(r.passEnv), list(r.allowEmails), list(r.passEnv), list(r.allowEmails));
}

export function ship(store: Store, id: string): Ship | null {
  const r = store.db.prepare("SELECT * FROM ships WHERE id = ?").get(id) as Row | undefined;
  return r ? toShip(r) : null;
}

/** Newest first. */
export function ships(store: Store, where: { projectId?: string; taskId?: string }, limit = 10): Ship[] {
  const [col, v] = where.taskId ? ["task_id", where.taskId] : ["project_id", where.projectId!];
  return (store.db.prepare(`SELECT * FROM ships WHERE ${col} = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(v, limit) as Row[]).map(toShip);
}

/** The task's task_done, when it finished with a pass (its last verdict a pass); null otherwise. */
function passedDone(store: Store, taskId: string): Record<string, unknown> | null {
  const last = (kind: string) => store.db.prepare("SELECT data FROM events WHERE task_id = ? AND kind = ? ORDER BY seq DESC LIMIT 1").get(taskId, kind) as Row | undefined;
  const done = last("task_done");
  const verdict = last("verdict");
  if (!done || !verdict || JSON.parse(String(verdict.data)).result !== "pass") return null;
  return JSON.parse(String(done.data));
}

/**
 * For a turn of a build chat with a folder of its own: its chat's landing in his folder (the merge commit, and every
 * file that merge brought in), or null when it hasn't landed. A ship of it ships that merge: the Ship warning and the
 * privacy scan read the whole merge, not the one turn's commit in the clone (which his folder may not even name).
 */
export function landedSubject(store: Store, taskId: string): { commit: string; files: string[] } | null {
  const r = store.db
    .prepare("SELECT l.merge_commit, l.files FROM landings l JOIN tasks t ON t.chat_id = l.chat_id JOIN chats c ON c.id = t.chat_id WHERE t.id = ? AND c.in_place = 0")
    .get(taskId) as Row | undefined;
  return r ? { commit: String(r.merge_commit), files: JSON.parse(String(r.files)) } : null;
}

/** What he is told when two projects share one folder (made before a folder could belong to only one project). */
export const sharedNote = (other: string) => `This folder is also used by project ${other}; move ${other}'s folder to one of its own (or this project's), then shipping and landing here go on.`;

/** Why the task can't be shipped now, in words; null when it can. */
export function cannotShip(store: Store, taskId: string): string | null {
  const task = store.task(taskId);
  if (!task) return "no such task";
  const project = store.place(task.projectId)!; // place(): project() does not find the free chats' home, which is exactly what this refuses
  if (project.kind === "home") return "Free chats have nothing to ship.";
  const twin = store.sharedFolder(task.projectId);
  if (twin) return sharedNote(twin.name);
  if (task.chat || !passedDone(store, taskId)) return "This task didn't finish with a pass, so there is nothing to ship.";
  // A chat with a folder of its own committed in its clone, not in his folder, which is where every ship runs and what
  // the Ship scan reads: its work ships only once it has landed there.
  // Once landed, it ships as its landing: the merge commit in his folder, and everything that merge brought in.
  const chat = task.chatId ? store.chat(task.chatId) : null;
  if (chat && !chat.inPlace && !landedSubject(store, taskId)) return "This task's work is in its chat's own copy of the project, not in your folder: it can be shipped once it lands there.";
  if (!recipe(store, project.id).steps.length) return `${project.name} has no ship recipe yet: add its steps first.`;
  if (store.db.prepare("SELECT 1 FROM ships WHERE project_id = ? AND state IN ('queued','running')").get(project.id)) {
    return `A ship is already queued or running for ${project.name}: wait for it to finish.`;
  }
  const lastShip = ships(store, { taskId }, 1)[0];
  if (lastShip && lastShip.state === "passed") return "This task was already shipped. It can be shipped again only after a ship of it fails or is refused.";
  return null;
}

/** Queues a ship of the task with the project's recipe as it is now. */
export function requestShip(store: Store, taskId: string, trigger: Ship["trigger"], confirmed: string[] = [], digests: Record<string, string[]> = {}, landings: string[] = []): Ship {
  return store.tx(() => {
    const why = cannotShip(store, taskId);
    if (why) fail(why === "no such task" ? 404 : 409, why);
    const task = store.task(taskId)!;
    // The last look, in the transaction that queues it: anything auto-landed (or landing now) that this ship's confirmation
    // does not cover arrived after the warning was read.
    if (unseenLandings(store, task.projectId).some((l) => !landings.includes(l.id))) fail(409, "Something new landed since the Ship sheet was opened, so nothing was shipped: look again at what landed.");
    const id = randomUUID();
    store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, plan, confirmed) VALUES (?, ?, ?, ?, ?, ?)").run(id, taskId, task.projectId, trigger, JSON.stringify(recipe(store, task.projectId).steps), JSON.stringify({ files: confirmed, digests, landings }));
    return ship(store, id)!;
  });
}

/** What a commit holds of some files: each one's git mode (100644, 100755, 120000) and blob name; null when it can't be read. */
interface Tree {
  mode: (file: string) => string | null;
  /** The blob name of a file in the commit, "gone" when the commit doesn't have it, null when the tree wasn't read. */
  blob: (file: string) => string | null;
}

async function modes(path: string, commit: string, files: string[]): Promise<Tree> {
  const none: Tree = { mode: () => null, blob: () => null };
  if (!/^[0-9a-f]{7,64}$/.test(commit) || !files.length) return none;
  let out = "";
  try {
    out = (
      await run("git", [...SAFE_GIT, "ls-tree", "-z", commit, "--", ...files.slice(0, 500)], {
        cwd: path,
        encoding: "utf8",
        timeout: 3000,
        maxBuffer: 4 << 20,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      })
    ).stdout;
  } catch {
    return none;
  }
  const map = new Map<string, [string, string]>();
  for (const e of out.split("\0")) {
    const m = e.match(/^(\d{6}) \w+ ([0-9a-f]+)\t(.+)$/s);
    if (m) map.set(m[3], [m[1], m[2]]);
  }
  const listed = new Set(files.slice(0, 500));
  return { mode: (f) => map.get(f)?.[0] ?? null, blob: (f) => map.get(f)?.[1] ?? (listed.has(f) ? "gone" : null) };
}

/** What a scan found that only warns, by what the scan covered: it changes only with the refs, the commit and the allowed addresses. */
const scanCache = new Map<string, RiskyFile[]>();

/** Auto-ships in flight (they run after the reply that started them); tests wait on them. */
const autoShips = new Set<Promise<unknown>>();

/** Runs an auto-ship after the reply that started it: errors (a button ship that got there first is a 409) are not the reply's. */
export function trackAutoShip(p: Promise<unknown>): void {
  const t: Promise<unknown> = p
    .catch((e) => {
      if (!(e instanceof HttpError)) console.error("auto-ship failed:", e instanceof Error ? e.message : e);
    })
    .finally(() => autoShips.delete(t));
  autoShips.add(t);
}

/** Resolves when every auto-ship started so far has finished (tests). */
export async function settleAutoShips(): Promise<void> {
  while (autoShips.size) await Promise.all([...autoShips]);
}

const scanMs = () => Number(process.env.HECATE_SHIP_SCAN_MS) || undefined;

/**
 * What only warns in what a push could send, for the Ship warning: found by the scan (off the hub's thread, with a
 * timeout) of the commits and ref names the project's remote-tracking refs say aren't pushed (the runner asks the
 * remotes themselves). When git can't safely be run in the project (a file under .git that isn't a regular file) it is
 * the task's commit alone, read without running git there. Anything the scan can't finish is a warning too: nothing
 * fails open.
 */
async function outgoingWarning(path: string, commit: string, allowEmails: string[], blocked: boolean): Promise<RiskyFile[]> {
  if (!/^[0-9a-f]{7,64}$/.test(commit)) return [];
  const loc = gitLocation(path);
  if (loc === null) return [];
  const couldnt = (why: string): RiskyFile[] => [{ file: ".git", why: `the task's commit and what would be pushed couldn't be scanned (${why.split("\n")[0].slice(0, 100)})` }];
  if (loc === "unreadable") return couldnt("a file under .git isn't a regular file");
  let key = `${path}\n${commit}\n${allowEmails.join(",")}\n${blocked ? "commit" : ""}`;
  if (!blocked) {
    try {
      const refs = (await run("git", [...SAFE_GIT, "for-each-ref", "--format=%(objectname) %(refname)"], { cwd: path, encoding: "utf8", timeout: 3000, maxBuffer: 16 << 20, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } })).stdout;
      key += `\n${refs}`;
    } catch (e) {
      return couldnt(`git didn't answer: ${e instanceof Error ? e.message : e}`);
    }
  }
  const cached = scanCache.get(key);
  if (cached) return cached;
  let found;
  try {
    found = blocked ? await scanCommit(path, commit, undefined, { allowEmails }, scanMs()) : await scanLocalOutgoing(path, commit, undefined, { allowEmails }, scanMs());
  } catch (e) {
    return couldnt(e instanceof Error ? e.message : String(e));
  }
  const byFile = new Map<string, { rules: Set<string>; keys: Set<string> }>();
  for (const h of found.warnings) {
    const e = byFile.get(h.file ?? "(commit)") ?? { rules: new Set<string>(), keys: new Set<string>() };
    e.rules.add(h.rule);
    e.keys.add(hitKey(h));
    byFile.set(h.file ?? "(commit)", e);
  }
  const out = [...byFile].map(([file, e]) => ({ file, why: `may be private: ${[...e.rules].join(", ")}`, digests: [...e.keys] }));
  if (scanCache.size > 200) scanCache.clear();
  scanCache.set(key, out);
  return out;
}

type GitMeta = [string, string][] | null;

/** The project's .git as he last approved it; undefined when nothing was ever recorded. */
function gitBaseline(store: Store, projectId: string): GitMeta | undefined {
  const row = store.db.prepare("SELECT meta FROM ship_git_baseline WHERE project_id = ?").get(projectId) as { meta: string } | undefined;
  return row ? (JSON.parse(row.meta) as GitMeta) : undefined;
}

/** Records the project's .git as approved: his first recipe (only if none was recorded) or a Ship he confirmed. */
export function approveGitMeta(store: Store, projectId: string, meta: GitMeta, onlyIfNone = false): void {
  const sql = onlyIfNone
    ? "INSERT INTO ship_git_baseline (project_id, meta) VALUES (?, ?) ON CONFLICT(project_id) DO NOTHING"
    : "INSERT INTO ship_git_baseline (project_id, meta) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET meta = excluded.meta, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  store.db.prepare(sql).run(projectId, JSON.stringify(meta));
}

/**
 * The landings in the project with files that landed on his setting "land automatically" (no OK of his) that no ship he
 * pressed by hand has confirmed, oldest first (database only, so it can be read inside a transaction). A landing he undid no
 * longer counts. What a ship marks as seen is the landings he confirmed (their ids, kept with the ship), never "everything
 * before the ship's time".
 */
export function unseenLandings(store: Store, projectId: string): { id: string; merge: string; files: { file: string; why: string }[] }[] {
  // What landed in this folder counts for whoever ships from it, whichever project it was recorded under: a project may have
  // moved away since (or been given the folder of another), and its landings' files are still in this folder.
  const mine = store.project(projectId);
  const folder = mine ? folderKey(mine.path) : null;
  const seenIds = new Set<string>();
  // (Landing ids are unique, so a confirmation of one by any project's Ship marks it seen.)
  for (const r of store.db.prepare("SELECT confirmed FROM ships WHERE via = 'button' AND confirmed != '{}'").all() as { confirmed: string }[]) {
    try {
      const v = JSON.parse(r.confirmed);
      for (const id of Array.isArray(v?.landings) ? v.landings : []) if (typeof id === "string") seenIds.add(id);
    } catch {
      continue;
    }
  }
  // A row counts for its project and for whoever is in its recorded folder. Folders are compared as darwin's volumes do (see
  // sameFolder), so a case-only rename of the folder or a parent still matches.
  const here = (r: { folder: string | null; project_id: string }) => r.project_id === projectId || (r.folder !== null && folder !== null && sameFolder(r.folder, folder));
  const rows = (
    store.db
      .prepare(
        `SELECT l.id, l.merge_commit, l.auto_landed, l.undone_by, u.files AS undo_files, l.folder, l.project_id
         FROM landings l LEFT JOIN landings u ON u.id = l.undone_by
         WHERE l.auto_landed IS NOT NULL ORDER BY l.landed_at, l.rowid`,
      )
      .all() as { id: string; merge_commit: string; auto_landed: string; undone_by: string | null; undo_files: string | null; folder: string | null; project_id: string }[]
  ).filter(here);
  const out: { id: string; merge: string; files: { file: string; why: string }[] }[] = [];
  for (const r of rows) {
    if (seenIds.has(r.id)) continue;
    // An Undo lifts only the files it actually restored; what else the undone landing brought is still in his folder.
    let restored = new Set<string>();
    if (r.undone_by !== null) {
      try {
        const v = JSON.parse(r.undo_files ?? "[]");
        restored = new Set(Array.isArray(v) ? v.filter((f): f is string => typeof f === "string") : []);
      } catch {
        restored = new Set();
      }
    }
    let list: unknown;
    try {
      list = JSON.parse(r.auto_landed);
    } catch {
      continue;
    }
    const files = (Array.isArray(list) ? list : []).filter((x) => typeof x?.file === "string" && !restored.has(String(x.file))).map((x) => ({ file: String(x.file), why: String(x.why ?? "") }));
    if (files.length) out.push({ id: r.id, merge: r.merge_commit, files });
  }
  // A landing that was journaled and stopped without a verified put-back (landing_stops): its files may be in his folder, and
  // nothing else records them. It has an id of its own, so Ship can show it and his confirmation marks it seen.
  for (const st of (store.db.prepare("SELECT id, merge_commit, auto_landed, folder, project_id FROM landing_stops ORDER BY stopped_at, rowid").all() as { id: string; merge_commit: string; auto_landed: string; folder: string | null; project_id: string }[]).filter(here)) {
    const id = `stopped:${st.id}`;
    if (seenIds.has(id)) continue;
    try {
      const list = JSON.parse(st.auto_landed) as unknown;
      const files = (Array.isArray(list) ? list : []).filter((x) => typeof x?.file === "string").map((x) => ({ file: String(x.file), why: String(x.why ?? "") }));
      if (files.length) out.push({ id, merge: st.merge_commit, files });
    } catch {
      continue;
    }
  }
  // A landing under way (its journal is written, the landing is not recorded yet) counts as unseen too: its files are
  // about to be in his folder, and a ship that ran now could run them. It has no landing id yet, so it can't be confirmed.
  for (const c of (store.db.prepare("SELECT c.id, c.land_before, c.project_id, p.path FROM chats c JOIN projects p ON p.id = c.project_id WHERE c.land_before IS NOT NULL ORDER BY c.rowid").all() as { id: string; land_before: string; project_id: string; path: string }[]).filter((c) => c.project_id === projectId || (folder !== null && sameFolder(folderKey(c.path), folder)))) {
    try {
      const j = JSON.parse(c.land_before) as { merge?: unknown; autoLanded?: unknown };
      const files = (Array.isArray(j.autoLanded) ? j.autoLanded : []).filter((x) => typeof x?.file === "string").map((x) => ({ file: String(x.file), why: String(x.why ?? "") }));
      if (files.length) out.push({ id: `${PENDING}${c.id}`, merge: typeof j.merge === "string" ? j.merge : "", files });
    } catch {
      continue;
    }
  }
  return out;
}

/** Whether two folder keys name one folder: equal, and on macOS (whose volumes ignore case) equal without case. */
export function sameFolder(a: string, b: string): boolean {
  return a === b || (process.platform === "darwin" && a.toLowerCase() === b.toLowerCase());
}

/** The id prefix of a landing still being merged (see unseenLandings). */
const PENDING = "pending:";

/** Test seam: runs after a ship's warning is read and before the transaction that queues it (the race the checks inside the transaction close). */
export const shipHooks: { afterRead?: () => void } = {};
/** Runs the seam above, and only when the test preload set HECATE_TEST_HOOKS: in a real hub it does nothing. */
const afterRead = () => {
  if (process.env.HECATE_TEST_HOOKS === "1") shipHooks.afterRead?.();
};

/**
 * The unseen auto-landed files as Ship warnings: one entry for each file of each landing, with the landing's id and the
 * file's blob in that landing's merge commit. Auto-ship refuses on any (a worker could otherwise write what the ship runs
 * and have it run unseen); Ship lists them, and what he confirms is exactly this set (see `unconfirmed`).
 */
export async function autoLandedUnseen(store: Store, projectId: string): Promise<RiskyFile[]> {
  const path = store.project(projectId)?.path ?? "";
  const out: RiskyFile[] = [];
  for (const l of unseenLandings(store, projectId)) {
    const tree = await modes(path, l.merge, l.files.map((f) => f.file));
    for (const f of l.files) {
      const blob = tree.blob(f.file);
      out.push({
        file: f.file,
        why: `landed without your OK on your setting (${plain(f.why, 80)}); confirm it in Ship to see it`,
        autoLanded: { landing: l.id, digest: blob === null ? "file:unverified" : `file:${blob}` },
      });
    }
  }
  return out;
}

/**
 * The files the task changed that can change what its ship runs as him (riskyChanges), and any change to the
 * project's .git settings and hooks since he last approved them: auto-ship refuses on any; the Ship button shows them
 * before he runs it. `now` is a snapshot already taken, so a caller can approve exactly what was checked.
 */
export async function shipWarning(store: Store, taskId: string, now?: GitMeta): Promise<RiskyFile[]> {
  const task = store.task(taskId);
  if (!task) return [];
  const project = store.place(task.projectId)!; // a free chat's task reads here too (no recipe, nothing to warn about)
  const r = recipe(store, project.id);
  const landed = landedSubject(store, taskId);
  const changed = landed?.files ?? store.latestResult(taskId)?.filesChanged ?? [];
  const done = passedDone(store, taskId) ?? {};
  const commit = landed?.commit ?? (typeof done.commit === "string" ? done.commit : "");
  // A config that includes a file git would wait on for ever: nothing in the folder is read with git (the hub keeps
  // answering), and the ship warns.
  const blocked = unreadableInclude(project.path);
  // What the commit holds (its blob names): a confirmation is of what was reviewed in the diff, not of whatever is in the folder now.
  const tree = changed.length && !blocked ? await modes(project.path, commit, changed) : { mode: () => null, blob: () => null };
  const out: RiskyFile[] = changed.length
    ? riskyChanges(project.path, r.steps, r.privacyCheck, changed, tree.mode).map((w) => {
        const b = tree.blob(w.file);
        return { ...w, digests: [b === null ? "file:unverified" : `file:${b}`] };
      })
    : [];
  out.push(...(await outgoingWarning(project.path, commit, r.allowEmails, blocked !== null)));
  out.push(...(await autoLandedUnseen(store, project.id)));
  // git's own settings and hooks never show in a diff, and a hook planted by one task would run in a later task's
  // ship: compared with the project's baseline, the state he last approved, not with the task's start. Read fresh
  // each time, off the hub's thread, and never kept: a list he confirmed must match what the POST reads.
  const before = gitBaseline(store, project.id);
  if (before === undefined) {
    out.push({ file: ".git", why: "its settings and hooks haven't been approved yet, so a change there can't be ruled out" });
  } else {
    let current: GitMeta;
    try {
      current = now === undefined ? await gitMetaSnapshot(project.path) : now;
    } catch (e) {
      out.push({ file: ".git", why: `its settings and hooks couldn't be read (${String(e instanceof Error ? e.message : e).slice(0, 100)})` });
      return out;
    }
    for (const f of gitMetaChanged(before, current)) out.push({ file: f, why: "git settings or hooks, changed since you last approved them" });
  }
  return out;
}

/**
 * Why a button ship can't go yet: warnings he hasn't confirmed (each file must be in `confirmed`), or null. With it,
 * what each confirmed file held right now (hashed), kept with the ship so the runner can tell a file changed since.
 */
export async function unconfirmed(store: Store, taskId: string, confirmed: unknown, now?: GitMeta, seen?: unknown): Promise<{ why: string | null; digests: Record<string, string[]>; landings: string[]; changed?: true }> {
  const warning = await shipWarning(store, taskId, now);
  const ok = new Set(Array.isArray(confirmed) ? confirmed.filter((f): f is string => typeof f === "string") : []);
  const open = warning.filter((w) => !ok.has(w.file));
  const digests: Record<string, string[]> = {};
  // A file can be listed twice (it changes what runs, and a scan warned about it): what he confirmed is both.
  for (const w of warning) if (ok.has(w.file) && w.digests) digests[w.file] = [...new Set([...(digests[w.file] ?? []), ...w.digests])];
  // The auto-landed files he was shown, as (path, landing, digest): what he sends back must be exactly what the hub lists now,
  // or a landing that arrived since (another on the same path too) was never shown to him, and nothing is shipped.
  const key = (file: unknown, landing: unknown, digest: unknown) => JSON.stringify([file, landing, digest]);
  const shown = new Set(warning.filter((w) => w.autoLanded).map((w) => key(w.file, w.autoLanded!.landing, w.autoLanded!.digest)));
  const sent = new Set(
    (Array.isArray(seen) ? seen : []).filter((x) => x && typeof x === "object").map((x: { file?: unknown; landing?: unknown; digest?: unknown }) => key(x.file, x.landing, x.digest)),
  );
  if (shown.size !== sent.size || [...shown].some((k) => !sent.has(k))) {
    return { why: "Something new landed since the Ship sheet was opened, so nothing was shipped: look again at what landed.", digests, landings: [], changed: true };
  }
  if (warning.some((w) => w.autoLanded?.landing.startsWith(PENDING))) {
    return { why: "A landing is still being merged, so nothing was shipped: try again when it has finished.", digests, landings: [], changed: true };
  }
  // Only the landings he was shown and confirmed are marked as seen.
  const landings = [...new Set(warning.filter((w) => w.autoLanded && ok.has(w.file)).map((w) => w.autoLanded!.landing))];
  if (!open.length) return { why: null, digests, landings };
  return { why: `This task changed files that can change what the ship runs as you: ${warningWords(open)}. Read them in the diff, then confirm to ship.`, digests, landings };
}

/** "a.sh (executable), package.json (npm scripts and dependencies)" with the rest counted. */
export function warningWords(w: RiskyFile[], max = 6): string {
  const named = w.slice(0, max).map((x) => `${plain(x.file, 200)} (${plain(x.why, 300)})`);
  return named.join(", ") + (w.length > max ? ` and ${w.length - max} more` : "");
}

/**
 * After a task_done: a passed task in a project with auto-ship on (and steps) is queued to ship. One that changed a
 * file that can change what runs (shipWarning) is not: a worker could otherwise write what runs as him, outside the
 * sandbox. That is kept as a refused ship with the reason; his Ship button still works once he has read the diff.
 */
export async function autoShip(store: Store, taskId: string): Promise<Ship | null> {
  const task = store.task(taskId);
  if (!task || !recipe(store, task.projectId).autoShip || cannotShip(store, taskId)) return null;
  try {
    return await autoShipChecked(store, taskId, task.projectId);
  } catch (e) {
    // A 409 from a ship that got there first is nothing to record; any other failure is kept as a refused ship, so it
    // is seen on the board and not only in a log.
    if (e instanceof HttpError) throw e;
    const note = `Auto-ship failed before it could start: ${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200)}; press Ship after reading the diff.`;
    console.error("auto-ship failed:", e instanceof Error ? e.message : e);
    try {
      return refusedShip(store, taskId, task.projectId, [], note);
    } catch (e2) {
      console.error("auto-ship couldn't record its failure:", e2 instanceof Error ? e2.message : e2);
      return null;
    }
  }
}

/** A refused auto-ship, kept with its reason; none when a ship of the project queued or ran meanwhile, or the task shipped. */
function refusedShip(store: Store, taskId: string, projectId: string, steps: string[], note: string): Ship | null {
  return store.tx(() => {
    // The warning was read off the thread: a ship (his button's) may have been queued since.
    if (cannotShip(store, taskId)) return null;
    const id = randomUUID();
    store.db
      .prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, note, finished_at) VALUES (?, ?, ?, 'auto', 'refused', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
      .run(id, taskId, projectId, JSON.stringify(steps), note);
    store.addEvent({ projectId, taskId, kind: "ship_refused", data: { shipId: id, trigger: "auto", note } });
    return ship(store, id)!;
  });
}

async function autoShipChecked(store: Store, taskId: string, projectId: string): Promise<Ship | null> {
  const steps = recipe(store, projectId).steps;
  // A task a schedule started never ships on its own: nobody was there to ask for it.
  const scheduled = store.db.prepare("SELECT 1 FROM events WHERE task_id = ? AND kind = 'task_queued' AND json_extract(data, '$.schedule') IS NOT NULL").get(taskId) !== undefined;
  const warning = scheduled ? [] : (await shipWarning(store, taskId)).filter((w) => !w.warnOnly);
  afterRead();
  // The queueing and the last look at what landed on the setting are one transaction (the git reads above can't be inside
  // it): a landing reported meanwhile refuses this ship too.
  return store.tx(() => {
    const landed = scheduled ? [] : unseenLandings(store, projectId).flatMap((l) => l.files.map((f) => ({ file: f.file, why: "landed without your OK on your setting" })));
    if (!scheduled && !warning.length && !landed.length) return requestShip(store, taskId, "auto");
    const all = warning.length ? warning : landed;
    const note = scheduled
      ? "Auto-ship skipped: started by a schedule; press Ship after reading the diff."
      : `Auto-ship skipped: the task changed ${warningWords(all)}, which can change what the recipe runs; press Ship after reading the diff.`;
    return refusedShip(store, taskId, projectId, steps, note);
  });
}

const KINDS: Record<"passed" | "failed" | "refused", "ship_done" | "ship_failed" | "ship_refused"> = { passed: "ship_done", failed: "ship_failed", refused: "ship_refused" };

/**
 * How long a landing's claim stays live (30 minutes: its longest steps, each git call and the merge, take a few minutes at
 * most). The lease covers only a claim that has not begun (no journal): older than this, the runner is taken to have gone
 * before writing anything, ships stop waiting for it and claimLanding clears it. A journaled claim (a merge may be live,
 * however long a sleeping laptop or slow git takes) holds ships whatever its age; only a runner start clears it. A claim
 * with no time (made before the lease existed) counts as live. (A heartbeat would need a new runner call and a refusal at
 * `begin`; honouring every journaled claim needs neither, and a dead runner is cleared by its restart.)
 */
export const LAND_LEASE_MS = 30 * 60_000;

/**
 * The landing lock, the one rule every claim reads (a ship's here, a landing's and a Main edit's in src/hub/landing.ts),
 * as SQL for the claim's own statement: a landing of the project is under way (journaled) or claimed within its lease.
 * `project` is an SQL expression naming the project's id; `except` one naming a chat that doesn't count (the claimant).
 */
export function landingHeldSql(project: string, except?: string): string {
  const lease = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${Math.round(LAND_LEASE_MS / 1000)} seconds')`;
  return `EXISTS (SELECT 1 FROM chats lk WHERE lk.project_id = ${project} AND lk.state = 'landing'${except ? ` AND lk.id != ${except}` : ""}
    AND (lk.land_before IS NOT NULL OR (lk.land_claim IS NOT NULL AND (lk.land_claim_at IS NULL OR lk.land_claim_at > ${lease}))))`;
}

/**
 * Hands the oldest queued ship to the runner, with what it needs to run it; one at a time per project. A project with a
 * landing claimed (its chat is "landing" and the claim is live: handed out less than LAND_LEASE_MS ago, not yet reported)
 * is passed over: the ship stays queued and is taken once the landing is recorded, when the unseen check below looks at
 * what it brought. Order, so nothing waits in a circle: a ship waits only for a landing already claimed; a landing,
 * a first claim or the re-claim of one left journaled alike, is claimed only while the project has no ship queued or
 * running (claimLanding), and a landing that finds a ship running at `begin` steps back.
 */
export function claimShip(store: Store): { ship: Ship; run: ShipRun } | null {
  return store.tx(() => {
    // A backstop for a row that already exists: nothing in the hidden home of free chats is ever run.
    store.db
      .prepare(
        `UPDATE ships SET state = 'refused', note = 'Free chats have nothing to ship.', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE state = 'queued' AND project_id IN (SELECT id FROM projects WHERE kind = 'home')`,
      )
      .run();
    const r = store.db
      .prepare(
        `SELECT * FROM ships s WHERE state = 'queued'
           AND NOT EXISTS (SELECT 1 FROM ships o WHERE o.project_id = s.project_id AND o.state = 'running')
           AND NOT ${landingHeldSql("s.project_id")}
         ORDER BY created_at, rowid LIMIT 1`,
      )
      .get() as Row | undefined;
    if (!r) return null;
    const s = toShip(r);
    const twin = store.sharedFolder(s.projectId);
    if (twin) {
      const note = sharedNote(twin.name);
      store.db.prepare("UPDATE ships SET state = 'refused', note = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(note, s.id);
      store.addEvent({ projectId: s.projectId, taskId: s.taskId, kind: "ship_refused", data: { shipId: s.id, trigger: s.trigger, note } });
      return null;
    }
    // Seen is checked when the ship runs, not only when it was queued: a ship that waited behind another may run a file
    // that landed (or is landing) after he confirmed. unseenLandings leaves out the landings this ship's confirmation
    // covers; anything else means it must not run, and he looks again (Ship asks him afresh).
    const stale = unseenLandings(store, s.projectId);
    if (stale.length) {
      const note = `Not run: ${warningWords(stale.flatMap((l) => l.files.map((f) => ({ file: f.file, why: "landed without your OK on your setting" }))))} landed after this ship was queued; open Ship to see it and confirm again.`;
      store.db.prepare("UPDATE ships SET state = 'refused', note = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(note, s.id);
      store.addEvent({ projectId: s.projectId, taskId: s.taskId, kind: "ship_refused", data: { shipId: s.id, trigger: s.trigger, note } });
      return null;
    }
    const project = store.place(s.projectId)!; // (a home's ship was refused above)
    const done = passedDone(store, s.taskId) ?? {};
    const rec = recipe(store, s.projectId);
    const baseline = gitBaseline(store, s.projectId);
    // Only well-formed values reach his shell's environment. A landed chat's turn ships as its landing's merge commit.
    const landed = landedSubject(store, s.taskId);
    const raw = landed?.commit ?? done.commit;
    const commit = typeof raw === "string" && /^[0-9a-f]{7,64}$/.test(raw) ? raw : "";
    const branch = typeof done.branch === "string" && /^hecate\/[0-9a-f-]{1,36}$/.test(done.branch) ? done.branch : "";
    store.db.prepare("UPDATE ships SET state = 'running', started_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(s.id);
    store.addEvent({ projectId: s.projectId, taskId: s.taskId, kind: "ship_started", data: { shipId: s.id, trigger: s.trigger } });
    return {
      ship: ship(store, s.id)!,
      run: {
        path: project.path,
        steps: s.plan,
        privacyCheck: rec.privacyCheck,
        env: { HECATE_TASK: s.taskId, HECATE_COMMIT: commit, HECATE_BRANCH: branch, HECATE_PROJECT: s.projectId },
        changed: landed?.files ?? store.latestResult(s.taskId)?.filesChanged ?? [],
        passEnv: rec.passEnv,
        allowEmails: rec.allowEmails,
        // Read again by the runner before the first step: what changed since he approved it refuses the ship.
        gitBaseline: baseline === undefined ? false : baseline,
        // The files of the Ship warning he confirmed: the runner refuses a push holding a warning in any other file.
        ...confirmation(r.confirmed),
      },
    };
  });
}

/** What a ship row kept of his confirmation: the files, and what each held (older rows: a list of names). */
function confirmation(raw: unknown): { confirmed: string[]; confirmedDigests?: Record<string, string[]> } {
  const v = JSON.parse(String(raw ?? "[]")) as string[] | { files?: string[]; digests?: Record<string, string[]> };
  if (Array.isArray(v)) return { confirmed: v };
  return { confirmed: v.files ?? [], confirmedDigests: v.digests ?? {} };
}

const running = (store: Store, id: string): Ship => {
  const s = ship(store, id) ?? fail(404, "no such ship");
  if (s.state !== "running") fail(409, `the ship is ${s.state}, not running`);
  return s;
};

/** One step's result, from the runner. */
export function checkStep(b: any): ShipStep {
  if (!b || typeof b.run !== "string" || !b.run) fail(400, "run must be the step's command");
  if (!(b.exit === null || Number.isInteger(b.exit))) fail(400, "exit must be a whole number or null");
  if (typeof b.tail !== "string") fail(400, "tail must be text");
  if (typeof b.ms !== "number" || !(b.ms >= 0)) fail(400, "ms must be a number >= 0");
  // Masked here too, whatever the runner sent: a step's output may print a secret.
  const tail = scrub(b.tail).split("\n").slice(-TAIL_LINES).join("\n").slice(-MAX_TAIL);
  return { run: b.run.slice(0, MAX_COMMAND), exit: b.exit, tail, ms: Math.round(b.ms) };
}

export function addStep(store: Store, id: string, step: ShipStep): Ship {
  return store.tx(() => {
    const s = running(store, id);
    store.db.prepare("UPDATE ships SET steps = ? WHERE id = ?").run(JSON.stringify([...s.steps, step]), id);
    return ship(store, id)!;
  });
}

/** Ends a running ship: passed, failed (a step's exit) or refused (the privacy gate), with an event on the task. */
export function finishShip(store: Store, id: string, x: { state: "passed" | "failed" | "refused"; note?: string | null; step?: number | null }): Ship {
  return store.tx(() => {
    const s = running(store, id);
    const note = x.note?.trim() ? x.note.trim().slice(0, MAX_NOTE) : null;
    store.db.prepare("UPDATE ships SET state = ?, note = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(x.state, note, id);
    const data: Record<string, unknown> = { shipId: id, trigger: s.trigger };
    if (x.step != null) data.step = x.step;
    if (note) data.note = note;
    store.addEvent({ projectId: s.projectId, taskId: s.taskId, kind: KINDS[x.state], data });
    return ship(store, id)!;
  });
}

/** After a runner restart: ships it was running are failed, never run again (a half-run deploy is his to look at). */
export function abandonRunning(store: Store): number {
  const rows = store.db.prepare("SELECT id FROM ships WHERE state = 'running'").all() as Row[];
  for (const r of rows) finishShip(store, String(r.id), { state: "failed", note: "The runner stopped in the middle of this ship, so it was not finished. Look at what ran before shipping it again." });
  return rows.length;
}

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL, role: Role | null) => unknown) => void;

export function shipRoutes(route: RouteFn, store: Store): void {
  // The hidden home of free chats is not a project that ships: project() does not find it, so it is a 404 here.
  const project = (id: string) => {
    const p = store.project(id) ?? fail(404, "no such project");
    if (p.kind === "home") fail(404, "no such project"); // kept as an assert
    return p;
  };
  const view = (id: string) => ({ ...recipe(store, id), ships: ships(store, { projectId: id }, 10) });

  route("GET", "/v1/projects/:id/ship", ["app", "runner"], (_r, _b, p) => view(project(p.id).id));
  // Only his app writes a recipe: a worker's session runs under the runner, whose token can't.
  route("PUT", "/v1/projects/:id/ship", ["app"], async (_r, b, p) => {
    const id = project(p.id).id;
    const r = checkRecipe(b);
    // Read before the write (off the hub's thread); one that can't be read approves nothing.
    const meta = await gitMetaSnapshot(project(id).path).then((m) => ({ m }), () => null);
    store.tx(() => {
      setRecipe(store, id, r);
      // His first recipe approves .git as it is now; after that only a Ship he confirms moves it.
      if (meta) approveGitMeta(store, id, meta.m, true);
    });
    return view(id);
  });
  // A ship of a task whose changes can change what runs needs his confirmation of those files, from the app.
  route("POST", "/v1/tasks/:id/ship", ["app"], async (_r, b, p) => {
    const task = store.task(p.id);
    if (task && !cannotShip(store, p.id)) {
      // One fresh snapshot (never the one shown) both checked against what he confirmed and recorded as approved;
      // one that can't be read refuses.
      const now = await gitMetaSnapshot(project(task.projectId).path).catch((e) => fail(409, `The project's .git couldn't be read (${String(e instanceof Error ? e.message : e).slice(0, 100)}), so nothing was shipped.`));
      const { why, digests, landings } = await unconfirmed(store, p.id, b?.confirmed, now, b?.seen);
      if (why) fail(409, why);
      afterRead();
      return store.tx(() => {
        const s = requestShip(store, p.id, "button", Array.isArray(b?.confirmed) ? b.confirmed.filter((f: unknown): f is string => typeof f === "string") : [], digests, landings);
        approveGitMeta(store, task.projectId, now);
        return new Reply(201, { ship: s });
      });
    }
    return new Reply(201, { ship: requestShip(store, p.id, "button") });
  });
  route("GET", "/v1/tasks/:id/ships", ["app", "runner"], async (_r, _b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    // What the Ship button shows before he runs it: changed files that can change what the recipe runs.
    // (The content hashes stay in the hub.)
    return { ships: ships(store, { taskId: p.id }, 50), warning: (await shipWarning(store, p.id)).map(({ digests: _d, ...w }) => w) };
  });

  // The runner's side: take the next ship, report each step, end it.
  route("POST", "/v1/ships/claim", ["runner"], () => claimShip(store) ?? { ship: null, run: null });
  route("POST", "/v1/ships/:id/steps", ["runner"], (_r, b, p) => ({ ship: addStep(store, p.id, checkStep(b)) }));
  route("POST", "/v1/ships/:id/finish", ["runner"], (_r, b, p) => {
    if (!["passed", "failed", "refused"].includes(b.state)) fail(400, "state must be passed, failed or refused");
    if (b.note != null && typeof b.note !== "string") fail(400, "note must be text");
    if (b.step != null && !(Number.isInteger(b.step) && b.step >= 0)) fail(400, "step must be a step's index");
    return { ship: finishShip(store, p.id, { state: b.state, note: b.note ?? null, step: b.step ?? null }) };
  });
}
