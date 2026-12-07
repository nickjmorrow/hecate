// Ship it: after a task passes, Hecate runs the project's ship recipe (his own short list of shell commands: build,
// install, deploy, push) on his Ship button, or on its own when he turned auto-ship on (off by default). Recipes are
// data he reads and edits in the app; no worker can write one. The runner runs the steps (src/runner/ship.ts) and
// refuses a push to a public repo when the privacy check hits; this file keeps the record of each run.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { HttpError, type Store } from "./db.ts";
import { isOwnRepo } from "../runner/selfrepo.ts";
import { SAFE_GIT } from "../runner/check.ts";
import { gitMetaChanged, gitMetaSnapshot, passEnvRefused, recipeFiles, riskyChanges, scrub, type RiskyFile } from "../runner/ship.ts";

export { recipeFiles };
import type { Role } from "./config.ts";
import type { Ship, ShipRecipe, ShipRun, ShipState, ShipStep } from "../shared/types.ts";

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
  'git merge-base --is-ancestor "$HECATE_COMMIT" HEAD || git merge --ff-only "$HECATE_BRANCH"',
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

/** Why the task can't be shipped now, in words; null when it can. */
export function cannotShip(store: Store, taskId: string): string | null {
  const task = store.task(taskId);
  if (!task) return "no such task";
  const project = store.project(task.projectId)!;
  if (task.chat || !passedDone(store, taskId)) return "This task didn't finish with a pass, so there is nothing to ship.";
  if (!recipe(store, project.id).steps.length) return `${project.name} has no ship recipe yet: add its steps first.`;
  if (store.db.prepare("SELECT 1 FROM ships WHERE project_id = ? AND state IN ('queued','running')").get(project.id)) {
    return `A ship is already queued or running for ${project.name}: wait for it to finish.`;
  }
  const lastShip = ships(store, { taskId }, 1)[0];
  if (lastShip && lastShip.state === "passed") return "This task was already shipped. It can be shipped again only after a ship of it fails or is refused.";
  return null;
}

/** Queues a ship of the task with the project's recipe as it is now. */
export function requestShip(store: Store, taskId: string, trigger: Ship["trigger"]): Ship {
  return store.tx(() => {
    const why = cannotShip(store, taskId);
    if (why) fail(why === "no such task" ? 404 : 409, why);
    const task = store.task(taskId)!;
    const id = randomUUID();
    store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, plan) VALUES (?, ?, ?, ?, ?)").run(id, taskId, task.projectId, trigger, JSON.stringify(recipe(store, task.projectId).steps));
    return ship(store, id)!;
  });
}

/** The git mode (100644, 100755, 120000) of each file in a commit, read once; null when it can't be read. */
function modes(path: string, commit: string, files: string[]): (file: string) => string | null {
  if (!/^[0-9a-f]{7,64}$/.test(commit) || !files.length) return () => null;
  let out = "";
  try {
    out = execFileSync("git", [...SAFE_GIT, "ls-tree", "-z", commit, "--", ...files.slice(0, 500)], {
      cwd: path,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 4 << 20,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
  } catch {
    return () => null;
  }
  const map = new Map<string, string>();
  for (const e of out.split("\0")) {
    const m = e.match(/^(\d{6}) \w+ [0-9a-f]+\t(.+)$/s);
    if (m) map.set(m[2], m[1]);
  }
  return (f) => map.get(f) ?? null;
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
 * The files the task changed that can change what its ship runs as him (riskyChanges), and any change to the
 * project's .git settings and hooks since he last approved them: auto-ship refuses on any; the Ship button shows them
 * before he runs it. `now` is a snapshot already taken, so a caller can approve exactly what was checked.
 */
export function shipWarning(store: Store, taskId: string, now?: GitMeta): RiskyFile[] {
  const task = store.task(taskId);
  if (!task) return [];
  const project = store.project(task.projectId)!;
  const r = recipe(store, project.id);
  const changed = store.latestResult(taskId)?.filesChanged ?? [];
  const done = passedDone(store, taskId) ?? {};
  const commit = typeof done.commit === "string" ? done.commit : "";
  const out = changed.length ? riskyChanges(project.path, r.steps, r.privacyCheck, changed, modes(project.path, commit, changed)) : [];
  // git's own settings and hooks never show in a diff, and a hook planted by one task would run in a later task's
  // ship: compared with the project's baseline, the state he last approved, not with the task's start.
  const before = gitBaseline(store, project.id);
  if (before === undefined) {
    out.push({ file: ".git", why: "its settings and hooks haven't been approved yet, so a change there can't be ruled out" });
  } else {
    for (const f of gitMetaChanged(before, now === undefined ? gitMetaSnapshot(project.path) : now)) out.push({ file: f, why: "git settings or hooks, changed since you last approved them" });
  }
  return out;
}

/** Why a button ship can't go yet: warnings he hasn't confirmed (each file must be in `confirmed`), or null. */
export function unconfirmed(store: Store, taskId: string, confirmed: unknown, now?: GitMeta): string | null {
  const warning = shipWarning(store, taskId, now);
  const ok = new Set(Array.isArray(confirmed) ? confirmed.filter((f): f is string => typeof f === "string") : []);
  const open = warning.filter((w) => !ok.has(w.file));
  if (!open.length) return null;
  return `This task changed files that can change what the ship runs as you: ${warningWords(open)}. Read them in the diff, then confirm to ship.`;
}

/** "a.sh (executable), package.json (npm scripts and dependencies)" with the rest counted. */
export function warningWords(w: RiskyFile[], max = 6): string {
  const named = w.slice(0, max).map((x) => `${x.file} (${x.why})`);
  return named.join(", ") + (w.length > max ? ` and ${w.length - max} more` : "");
}

/**
 * After a task_done: a passed task in a project with auto-ship on (and steps) is queued to ship. One that changed a
 * file that can change what runs (shipWarning) is not: a worker could otherwise write what runs as him, outside the
 * sandbox. That is kept as a refused ship with the reason; his Ship button still works once he has read the diff.
 */
export function autoShip(store: Store, taskId: string): Ship | null {
  const task = store.task(taskId);
  if (!task || !recipe(store, task.projectId).autoShip || cannotShip(store, taskId)) return null;
  const project = store.project(task.projectId)!;
  const steps = recipe(store, project.id).steps;
  // A task a schedule started never ships on its own: nobody was there to ask for it.
  const scheduled = store.db.prepare("SELECT 1 FROM events WHERE task_id = ? AND kind = 'task_queued' AND json_extract(data, '$.schedule') IS NOT NULL").get(taskId) !== undefined;
  const warning = scheduled ? [] : shipWarning(store, taskId).filter((w) => !w.warnOnly);
  if (!scheduled && !warning.length) return requestShip(store, taskId, "auto");
  return store.tx(() => {
    const id = randomUUID();
    const note = scheduled
      ? "Auto-ship skipped: started by a schedule; press Ship after reading the diff."
      : `Auto-ship skipped: the task changed ${warningWords(warning)}, which can change what the recipe runs; press Ship after reading the diff.`;
    store.db
      .prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, note, finished_at) VALUES (?, ?, ?, 'auto', 'refused', ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
      .run(id, taskId, project.id, JSON.stringify(steps), note);
    store.addEvent({ projectId: project.id, taskId, kind: "ship_refused", data: { shipId: id, trigger: "auto", note } });
    return ship(store, id)!;
  });
}

const KINDS: Record<"passed" | "failed" | "refused", "ship_done" | "ship_failed" | "ship_refused"> = { passed: "ship_done", failed: "ship_failed", refused: "ship_refused" };

/** Hands the oldest queued ship to the runner, with what it needs to run it; one at a time per project. */
export function claimShip(store: Store): { ship: Ship; run: ShipRun } | null {
  return store.tx(() => {
    const r = store.db
      .prepare(
        `SELECT * FROM ships s WHERE state = 'queued'
           AND NOT EXISTS (SELECT 1 FROM ships o WHERE o.project_id = s.project_id AND o.state = 'running')
         ORDER BY created_at, rowid LIMIT 1`,
      )
      .get() as Row | undefined;
    if (!r) return null;
    const s = toShip(r);
    const project = store.project(s.projectId)!;
    const done = passedDone(store, s.taskId) ?? {};
    const rec = recipe(store, s.projectId);
    // Only well-formed values reach his shell's environment.
    const commit = typeof done.commit === "string" && /^[0-9a-f]{7,64}$/.test(done.commit) ? done.commit : "";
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
        changed: store.latestResult(s.taskId)?.filesChanged ?? [],
        passEnv: rec.passEnv,
        allowEmails: rec.allowEmails,
      },
    };
  });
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
  const project = (id: string) => store.project(id) ?? fail(404, "no such project");
  const view = (id: string) => ({ ...recipe(store, id), ships: ships(store, { projectId: id }, 10) });

  route("GET", "/v1/projects/:id/ship", ["app", "runner"], (_r, _b, p) => view(project(p.id).id));
  // Only his app writes a recipe: a worker's session runs under the runner, whose token can't.
  route("PUT", "/v1/projects/:id/ship", ["app"], (_r, b, p) => {
    const id = project(p.id).id;
    const r = checkRecipe(b);
    store.tx(() => {
      setRecipe(store, id, r);
      // His first recipe approves .git as it is now; after that only a Ship he confirms moves it.
      approveGitMeta(store, id, gitMetaSnapshot(project(id).path), true);
    });
    return view(id);
  });
  // A ship of a task whose changes can change what runs needs his confirmation of those files, from the app.
  route("POST", "/v1/tasks/:id/ship", ["app"], (_r, b, p) => {
    const task = store.task(p.id);
    if (task && !cannotShip(store, p.id)) {
      // One snapshot both checked against what he confirmed and recorded as approved.
      const now = gitMetaSnapshot(project(task.projectId).path);
      const why = unconfirmed(store, p.id, b?.confirmed, now);
      if (why) fail(409, why);
      return store.tx(() => {
        const s = requestShip(store, p.id, "button");
        approveGitMeta(store, task.projectId, now);
        return new Reply(201, { ship: s });
      });
    }
    return new Reply(201, { ship: requestShip(store, p.id, "button") });
  });
  route("GET", "/v1/tasks/:id/ships", ["app", "runner"], (_r, _b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    // What the Ship button shows before he runs it: changed files that can change what the recipe runs.
    return { ships: ships(store, { taskId: p.id }, 50), warning: shipWarning(store, p.id) };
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
