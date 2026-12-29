// The hub's HTTP API. Two kinds of caller, told apart by token:
//   app     - his Mac and iPhone: reads the board, answers inbox items, posts tasks.
//   runner  - the runner: posts events, inbox items and costs, claims tasks, waits for answers.
// Only an app token can answer an inbox item, so no agent session (which runs under the runner)
// can approve anything through the hub.
import { AUTO, LOCAL_MODEL, checkChoice, type ModelEntry } from "../shared/models.ts";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Store, HttpError, folderKey } from "./db.ts";
import { board, monthStart, runnerOnline } from "./board.ts";
import { authFor, expand, realThrough, type Auth, type Config, type Role } from "./config.ts";
import { workspace } from "./workspace.ts";
import { ANY_PROJECT, BACKLOG_LIMIT, detectCheck, idFor, orchestratorRoutes, postQuickResult, runningTurns, storeStoppedReply } from "./orchestrator.ts";
import { LiveHub, type LiveOptions } from "./live.ts";
import { replyText, wireJson } from "../shared/live.ts";
import { busyReason, chatInfo, claudeDir, listChats, newestChat, outsideLinesSince, readChat, resumeCommand, transcriptFile } from "./chats.ts";
import { STATUSES, applyRules, decide, history, isStatus, setStatuses, statusOf, sweep, type Status } from "./status.ts";
import { OWN_REPO, isOwnRepo } from "../runner/selfrepo.ts";
import { chatCopyFor, safeId } from "../runner/chatclone.ts";
import { autoReload, recordUpdate, setAutoReload } from "./updates.ts";
import { resultRoutes } from "./results.ts";
import { problemRoutes } from "./problems.ts";
import { planRoutes } from "./plans.ts";
import { nextRoutes, recordFollowUps } from "./nownext.ts";
import { pushRoutes, type PushOptions } from "./push.ts";
import { scheduleRoutes } from "./schedules.ts";
import { Reply, abandonRunning, autoShip, seedOwnRecipe, shipRoutes, trackAutoShip } from "./ship.ts";
import { afterTaskEvent, ensureRiskyLanding, landingAnswered, landingRoutes, type LandingOptions } from "./landing.ts";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { normaliseOwns, ownsRefusedOnDisk } from "../shared/owns.ts";
import { basename, join, resolve } from "node:path";
import { setupView } from "./setup.ts";
import { graphView } from "./graph.ts";
import { roomForPictures, storePicture, withPictures } from "./pictures.ts";
import { originOf, sidebarRoutes } from "./sidebar.ts";
import { isRisky } from "../shared/risky.ts";
import { appIconBytes } from "./appicon.ts";
import { addAttachments, attachmentBytes, attachmentRoutes, attachments, checkAttachments, copyAttachments } from "./attachments.ts";
import { ownerSetupView, toolRoutes } from "./tools.ts";
import { harnessRoutes, type HarnessOptions } from "./harness.ts";
import { ClaimWatch } from "./claimwatch.ts";
import { NightlyBackup } from "./backup.ts";
import { roleHeldUsd, roleRoutes } from "./roles.ts";
import { CHAT_ENDS, EVENT_KINDS, TASK_ENDS, type Budget, type BriefSpec, type EventKind, type Option, type Park, type Task, type TaskState, type CommitIdentity } from "../shared/types.ts";

/** The longest message he can type to an agent. */
const MAX_MESSAGE = 20_000;
/** The longest answer to a question in his own words. */
const MAX_TYPED_ANSWER = 1000;

export interface HubOptions {
  store: Store;
  config: Config;
  host?: string;
  /** Overrides token lookup (tests). */
  auth?: (token: string | undefined) => Role | Auth | null;
  /** Hecate's own checkout, whose project gets the first ship recipe once (default: OWN_REPO; null skips it). */
  shipSeedRepo?: string | null;
  /** Where phone push reaches APNs (tests only). */
  push?: PushOptions;
  /** The time schedules are judged by, and the zone their times of day are in (tests). */
  clock?: () => Date;
  timeZone?: string;
  /** How often the hub looks for the runner's heartbeat having timed out (default 1000 ms; 0 turns the look off). */
  onlineCheckMs?: number;
  /** The agent-setup review's connection (tests). */
  harness?: HarnessOptions;
  /** Landing's timing and his folder's busy signal (tests). */
  landing?: Partial<LandingOptions>;
  /** Failures in a row on a claim route before he is told (default 5; tests). */
  claimErrorsTold?: number;
  /** Live replies' bounds and timing (tests). */
  live?: Partial<LiveOptions>;
  /**
   * The database file the nightly backup copies (src/hub/main.ts passes the real one). The backup runs only when this is
   * given and `config.nightlyBackup` is true; otherwise the tick schedules nothing and writes nothing.
   */
  backupOf?: { dbFile: string; log?: (line: string) => void };
}

/** `scope`: the project a project orchestrator's token is limited to (null: an unscoped token). */
type Handler = (req: IncomingMessage, body: any, params: Record<string, string>, url: URL, role: Role | null, scope: string | null) => unknown | Promise<unknown>;
/**
 * What a route says about the project it touches. A scoped orchestrator token reaches a route only if it declares
 * `scopeOf` and that names the token's own project: any other answer, and a route that declares nothing, is a 404.
 */
export interface RouteOpts {
  scopeOf?: (params: Record<string, string>, body: any) => string | typeof ANY_PROJECT | null;
  /** A route that changes nothing the app reads (live ops): no status rules, no seed, no stream poke after it. */
  quiet?: boolean;
}interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  roles: Role[] | "public";
  handler: Handler;
  opts: RouteOpts;
  /** The path as written, with its :params (for the list the hub gives tests). */
  path: string;
}

/**
 * Spend held by tasks that are running now (kept in the store). A running task holds what it was allowed, less what
 * it has reported spending turn by turn, until its session ends; other tasks' budgets are worked out from what is
 * left.
 */
/** What the orchestrator may spend on its next turn: the monthly cap less spend and what running tasks hold. */
export function orchestratorBudget(store: Store, config: Config, otherTurns = 0): Budget {
  const held = store.holds().reduce((a, h) => a + h.usd, 0) + roleHeldUsd(store) + otherTurns * config.orchestratorTurnCapUsd;
  const left = Math.max(0, Math.round((config.monthlyCapUsd - store.spent({ since: monthStart() }) - held) * 10_000) / 10_000);
  const usd = Math.min(left, config.orchestratorTurnCapUsd);
  return { allowed: usd >= 0.001, remainingUsd: usd, reason: left <= config.orchestratorTurnCapUsd ? "the monthly cap" : "the orchestrator's limit per request" };
}

export function budgetFor(store: Store, config: Config, x: { projectId: string; taskId?: string | null; goalId?: string | null }): Budget {
  const project = store.project(x.projectId);
  const others = store.holds().filter((h) => h.taskId !== x.taskId);
  const held = (f: (h: { projectId: string; goalId: string | null }) => boolean) => others.filter(f).reduce((a, h) => a + h.usd, 0);
  // The monthly line also counts what open role runs hold (src/hub/roles.ts); the per-task, project and goal lines never do.
  const caps: [number, string][] = [[config.monthlyCapUsd - store.spent({ since: monthStart() }) - held(() => true) - roleHeldUsd(store), "the monthly cap"]];
  if (x.taskId) caps.push([config.perTaskCapUsd - store.spent({ taskId: x.taskId }), "the per-task cap"]);
  const briefBudget = x.taskId ? store.task(x.taskId)?.spec?.budgetUsd : null;
  if (x.taskId && briefBudget != null) caps.push([briefBudget - store.spent({ taskId: x.taskId }), "the brief's budget"]);
  if (project?.budgetUsd != null) caps.push([project.budgetUsd - store.spent({ projectId: x.projectId }) - held((h) => h.projectId === x.projectId), `${project.name}'s budget`]);
  const goal = x.goalId ? store.goal(x.goalId) : null;
  if (goal?.budgetUsd != null) caps.push([goal.budgetUsd - store.spent({ goalId: goal.id }) - held((h) => h.goalId === goal.id), `the goal "${goal.title}" budget`]);
  caps.sort((a, b) => a[0] - b[0]);
  const [remaining, reason] = caps[0];
  const rounded = Math.max(0, Math.round(remaining * 10_000) / 10_000);
  return { allowed: rounded >= 0.001, remainingUsd: rounded, reason };
}

const MAX_BRIEF = 20_000;
const MAX_LIST = 50;

/**
 * Owned paths, cleaned (src/shared/owns.ts): relative paths inside the project, no way up and out of it, never git's own
 * folder in any case, no invisible characters and not "everything". Anything else is a 400 naming why.
 */
export function cleanOwns(v: unknown, name: string): string[] {
  try {
    return normaliseOwns(v);
  } catch (e) {
    throw new HttpError(400, `${name} must be paths inside the project (not .git, not everything): ${(e as Error).message}`);
  }
}

/** Refuses (400) owned paths that pass through a link in his folder, or whose folders can't be read: fail closed. */
export function checkOwnsOnDisk(projectPath: string, owns: readonly string[]): void {
  const why = ownsRefusedOnDisk(projectPath, owns);
  if (why) throw new HttpError(400, `owns refused: ${why}`);
}

/** A fixed-form brief from the body, checked; the hub refuses one the runner could not hold the agent to. */
export function checkSpec(b: any): BriefSpec {
  if (!b || typeof b !== "object") throw new HttpError(400, "spec must be an object");
  const text = (v: unknown, name: string, max: number) => {
    if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `spec.${name} is required`);
    if (v.length > max) throw new HttpError(400, `spec.${name} is too long`);
    return v.trim();
  };
  const list = (v: unknown, name: string) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_LIST || v.some((x) => typeof x !== "string" || !x.trim())) throw new HttpError(400, `spec.${name} must be a list of up to ${MAX_LIST} strings`);
    return v.map((x: string) => x.trim());
  };
  // Owned paths as written, never trimmed: " src/a.ts" is refused, not read as src/a.ts (src/shared/owns.ts).
  if (b.owns !== undefined && (!Array.isArray(b.owns) || b.owns.length > MAX_LIST)) throw new HttpError(400, `spec.owns must be a list of up to ${MAX_LIST} strings`);
  const owns = cleanOwns(b.owns ?? [], "spec.owns");
  if (!owns.length) throw new HttpError(400, "spec.owns must name what the agent may change");
  const budget = b.budgetUsd ?? null;
  if (budget !== null && (typeof budget !== "number" || !(budget > 0))) throw new HttpError(400, "spec.budgetUsd must be a positive number");
  return { objective: text(b.objective, "objective", MAX_BRIEF), acceptance: text(b.acceptance, "acceptance", 2_000), owns, outOfScope: list(b.outOfScope, "outOfScope"), budgetUsd: budget };
}

/** The brief as the agent reads it. */
export function briefText(spec: BriefSpec): string {
  return [
    spec.objective,
    "",
    `Done means this command passes in the project: ${spec.acceptance}`,
    `You may change only: ${spec.owns.join(", ")}`,
    ...(spec.outOfScope.length ? [`Out of scope: ${spec.outOfScope.join("; ")}`] : []),
    ...(spec.budgetUsd !== null ? [`Budget: $${spec.budgetUsd.toFixed(2)}`] : []),
  ].join("\n");
}

const pairs = (v: unknown, name: string): [string, string][] => {
  if (!Array.isArray(v) || !v.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === "string" && typeof x[1] === "string")) {
    throw new HttpError(400, `state.${name} must be a list of [path, text] pairs`);
  }
  return v as [string, string][];
};

/** The repo's git identity a task started with: kept only when it is well formed, else none (nothing is committed). */
function checkIdentity(w: any): CommitIdentity | null {
  const text = (v: unknown, max = 200) => (typeof v === "string" && v.length <= max && !/[\n\r\0]/.test(v) ? v : null);
  if (!w || typeof w !== "object") return null;
  const g = w.signing;
  if (g != null && !(typeof g === "object" && text(g.format))) return null; // signing it can't read: never commit unsigned
  const signing = g ? { format: text(g.format)!, key: text(g.key, 4000), program: text(g.program, 1000) } : null;
  return { name: text(w.name), email: text(w.email), signing };
}

/** The runner's task state, checked for shape. */
export function checkState(b: any): TaskState {
  if (!b || typeof b !== "object") throw new HttpError(400, "state must be an object");
  const start = b.start;
  if (!start || typeof start !== "object" || !(start.commit === null || typeof start.commit === "string")) throw new HttpError(400, "state.start needs a commit");
  const files = b.checkFiles === null ? null : { run: pairs(b.checkFiles?.run, "checkFiles.run"), tests: pairs(b.checkFiles?.tests, "checkFiles.tests") };
  if (!Number.isInteger(b.round) || b.round < 0) throw new HttpError(400, "state.round must be a whole number");
  let park: Park | null = null;
  if (b.park != null) {
    const k = b.park;
    if (k.kind !== "question" && k.kind !== "approval") throw new HttpError(400, "state.park.kind must be question or approval");
    if (!Array.isArray(k.itemIds) || !k.itemIds.length || !k.itemIds.every((x: unknown) => typeof x === "string")) throw new HttpError(400, "state.park.itemIds must list items");
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    park = { kind: k.kind, itemIds: k.itemIds, tool: str(k.tool), command: str(k.command), title: str(k.title), inputHash: str(k.inputHash) };
  }
  const interrupts = Number.isInteger(b.interrupts) && b.interrupts >= 0 ? b.interrupts : 0;
  if (b.activeMs !== undefined && !(typeof b.activeMs === "number" && b.activeMs >= 0)) throw new HttpError(400, "state.activeMs must be a number >= 0");
  const activeMs = b.activeMs ?? 0;
  if (b.failures !== undefined && (!Array.isArray(b.failures) || b.failures.length > MAX_LIST || !b.failures.every((f: any) => typeof f?.hash === "string" && typeof f?.text === "string"))) {
    throw new HttpError(400, "state.failures must be a list of {hash, text}");
  }
  const failures = (b.failures ?? []).map((f: any) => ({ hash: f.hash.slice(0, 64), text: f.text.slice(0, 500) }));
  // A git step's outcome (a catch-up or an Undo in a chat's clone): kept so a resumed run doesn't take the step twice.
  const g = b.gitPrep;
  if (g != null && !(typeof g.base === "string" && /^[0-9a-f]{40,64}$/.test(g.base) && Array.isArray(g.conflicts) && g.conflicts.length <= 5000 && g.conflicts.every((f: unknown) => typeof f === "string" && f.length <= 4096))) {
    throw new HttpError(400, "state.gitPrep must be {base, conflicts}");
  }
  const gitPrep = g == null ? undefined : { base: g.base as string, conflicts: g.conflicts as string[] };
  return { start: { commit: start.commit, dirty: pairs(start.dirty, "start.dirty"), who: checkIdentity(start.who) }, checkFiles: files, round: b.round, park, interrupted: b.interrupted === true, interrupts, activeMs, failures, ...(gitPrep ? { gitPrep } : {}) };
}

export function checkOptions(options: unknown): (Option & { picture?: unknown })[] {
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) throw new HttpError(400, "options must be 2 to 4 items");
  return options.map((o) => {
    if (!o || typeof o.label !== "string" || !o.label) throw new HttpError(400, "each option needs a label");
    // `picture`: a path in the project's folder, turned into a kept picture by withPictures.
    return { label: o.label, text: typeof o.text === "string" ? o.text : "", ...(o.picture != null ? { picture: o.picture } : {}) };
  });
}

export function createHub(opts: HubOptions): { server: Server; notify: () => void; routes: { method: string; path: string; roles: Role[] | "public"; scoped: boolean }[]; sweep: () => Promise<number>; tick: (now?: Date) => number; close: () => Promise<void>; liveHeld: () => ReturnType<LiveHub["held"]> } {
  const { store, config } = opts;
  const authOf = (token: string | undefined): Auth | null => {
    const a = (opts.auth ?? authFor)(token);
    return a === null || typeof a === "object" ? a : { role: a, scope: null };
  };
  const streams = new Set<ServerResponse>();
  const waiters = new Map<string, Set<() => void>>();
  // Live replies: in memory only, sent as `event: live` to his devices' clients that ask with ?live=.
  const live = new LiveHub(store, opts.live, (scope, text, id) => storeStoppedReply(store, scope, text, id));

  const notify = () => {
    const line = `data: ${JSON.stringify({ seq: store.lastSeq() })}\n\n`;
    for (const res of streams) res.write(line);
  };
  // The hub's id: made once and kept with the database, so a database started over has a new one. The app reads
  // everything again when it sees the id change, even if the event seq happens to have come back above its saved one.
  if (store.setting("hubEpoch") === null) store.setSetting("hubEpoch", randomUUID());
  // His answered choice of 8 Dec 2026 for files that run on their own, stored once on a hub's first start.
  ensureRiskyLanding(store);
  // Whether the runner counted as online at the last look. A heartbeat timing out is a change with no request behind it,
  // so a timer looks for it and tells the stream.
  let lastOnline = runnerOnline(store);
  const onlineFlipped = (): boolean => {
    const now = runnerOnline(store);
    const flipped = now !== lastOnline;
    lastOnline = now;
    return flipped;
  };
  const onlineCheck =
    opts.onlineCheckMs === 0
      ? null
      : setInterval(() => {
          if (!onlineFlipped()) return;
          // The runner went away: its live streams end where they stand.
          if (!lastOnline) live.closeAll();
          notify();
        }, opts.onlineCheckMs ?? 1_000);
  onlineCheck?.unref();
  const wake = (itemId: string) => {
    for (const fn of waiters.get(itemId) ?? []) fn();
    waiters.delete(itemId);
  };

  // Statuses follow events from now on; history before the first run is proposed as suggestions, never replayed.
  if (store.setting("statusSeq") === null) store.setSetting("statusSeq", String(store.lastSeq()));
  // Hecate's own repo gets its first ship recipe once its project exists (it may be made after the hub starts).
  const seedRepo = opts.shipSeedRepo === undefined ? OWN_REPO : opts.shipSeedRepo;
  let seedDone = seedRepo === null;
  const seed = () => {
    if (seedDone) return;
    seedOwnRecipe(store, seedRepo);
    seedDone = store.projects().some((p) => isOwnRepo(p.path, seedRepo!));
  };
  seed();
  const chatAt = (projectId: string) => {
    const p = store.project(projectId);
    return p ? newestChat(p.path) : Promise.resolve(null);
  };

  const routes: Route[] = [];
  const route = (method: string, path: string, roles: Route["roles"], handler: Handler, opts: RouteOpts = {}) => {
    const keys: string[] = [];
    const pattern = new RegExp("^" + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    routes.push({ method, pattern, keys, roles, handler, path, opts });
  };

  route("GET", "/v1/health", "public", () => ({ ok: true }));

  route("GET", "/v1/board", ["app", "runner"], () => board(store, config.monthlyCapUsd, Date.now(), config.staleAfterHours));

  route("GET", "/v1/workspace", ["app"], () => workspace(expand(config.projectsDir), store.projects()));
  /**
   * Makes folders in his projects folder Hecate projects: the ones named, or with `active` days, every folder with a
   * Claude Code chat in that many days. A folder already a project, hidden, a link or outside the folder is skipped.
   */
  route("POST", "/v1/projects/adopt", ["app"], async (_r, b) => {
    const root = resolve(expand(config.projectsDir));
    let names: string[];
    if (Array.isArray(b.folders)) names = b.folders.filter((n: unknown): n is string => typeof n === "string");
    else if (Number.isInteger(b.active) && b.active > 0 && b.active <= 365) {
      const since = new Date(Date.now() - b.active * 86_400_000).toISOString();
      const ws = await workspace(root, store.projects());
      names = ws.projects.filter((f) => !f.hecateId && f.lastActivity && f.lastActivity >= since && resolve(f.path, "..") === root).map((f) => f.name);
    } else return fail(400, "give folders (a list of folder names) or active (days, 1 to 365)");
    const added: { id: string; name: string }[] = [];
    const skipped: { name: string; why: string }[] = [];
    const taken = new Set(store.projects().map((p) => folderKey(p.path)));
    for (const name of names) {
      const path = resolve(root, name);
      const why =
        name.startsWith(".") || basename(name) !== name ? "not a folder name"
        : !existsSync(path) || !lstatSync(path).isDirectory() ? "no such folder (or a link)"
        : resolve(realpathSync(path), "..") !== realpathSync(root) ? "outside the projects folder"
        : taken.has(folderKey(path)) ? "already a project"
        : !idFor(name) || store.place(idFor(name)) ? "its id is taken" // place(): the private id of the free chats' home is taken too
        : null;
      if (why) {
        skipped.push({ name, why });
        continue;
      }
      store.upsertProject({ id: idFor(name), name, path, checkCommand: detectCheck(path) });
      taken.add(folderKey(path));
      added.push({ id: idFor(name), name });
    }
    return { added, skipped };
  });

  // His Claude Code chats in a project (chats.ts): listed, read, and continued one writer at a time.
  const projectOr404 = (id: string) => store.project(id) ?? fail(404, "no such project");
  const chatOr404 = async (path: string, sid: string) => {
    if (!/^[0-9a-f-]{36}$/.test(sid)) fail(400, "not a session id");
    return (await chatInfo(path, sid)) ?? fail(404, "no such chat in this project");
  };
  /** Hecate is the writer: a turn of this chat is queued or running here. */
  const hecateHas = (projectId: string, sid: string) => store.mainOpenTask(projectId)?.chat === sid;
  route("GET", "/v1/projects/:id/chats", ["app"], async (_r, _b, p) => {
    const project = projectOr404(p.id);
    const open = store.mainOpenTask(project.id);
    const chats = await listChats(project.path, (sid) => store.chatSeen(sid));
    // chats: his Claude Code chats in the folder, as the app has always read them. projectChats: the project's own
    // chats in Hecate (Main and, later, the ones in their own folders), each with its open task.
    return {
      chats: chats.map((c) => (open?.chat === c.id ? { ...c, busy: null, hecate: true } : { ...c, hecate: false })),
      projectChats: store.projectChats(project.id),
    };
  });
  /**
   * A new build chat with a folder of its own (a clone of the project, made by the runner on its first turn), so its
   * work runs beside the project's other chats. His devices only: the orchestrator gets no way to this yet. Tasks join
   * it with chatId.
   */
  route("POST", "/v1/projects/:id/chats", ["app"], (_r, b, p) => {
    const project = projectOr404(p.id);
    if (b.kind !== "build") fail(400, "kind must be build (the only kind of chat made here yet)");
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (!title || title.length > 120) fail(400, "title is required, at most 120 characters");
    // Its clone is taken from the project's committed HEAD: a folder that isn't a git repository has none.
    if (!existsSync(join(project.path, ".git"))) fail(409, `${project.name} isn't a git repository, so a chat can't have a copy of its own`);
    // What it will change, if he says: compared with the live build chats before it starts. On an overlap it either
    // queues behind the first such chat (the default: its turns wait until that one lands or closes) or, with
    // onOverlap "add", is not made at all: the answer is that chat, for the request to join.
    let owns: string[] = [];
    if (b.owns !== undefined) {
      if (!Array.isArray(b.owns) || b.owns.length > MAX_LIST) fail(400, "owns must be a list of paths inside the project");
      owns = cleanOwns(b.owns, "owns");
      checkOwnsOnDisk(project.path, owns);
    }
    if (b.onOverlap !== undefined && b.onOverlap !== "queue" && b.onOverlap !== "add") fail(400, "onOverlap must be queue or add");
    return store.tx(() => {
      const first = store.overlapping(project.id, owns, null)[0];
      const overlap = first ? { chatId: first.chat.id, title: first.chat.title, paths: first.paths } : null;
      if (first && b.onOverlap === "add") return { ...first.chat, overlap, addedTo: true };
      return { ...store.addChat({ projectId: project.id, kind: "build", title, inPlace: false, startedBy: "owner", owns }, config), overlap };
    });
  });
  /** A chat, for the app and for the runner as it starts the chat's turn (where it works). */
  route("GET", "/v1/chats/:id", ["app", "runner"], (_r, _b, p) => store.chat(p.id) ?? fail(404, "no such chat"));
  /** The runner records the clone it made for a chat (or, with null, that it removed it). */
  route("PUT", "/v1/chats/:id/clone", ["runner"], (_r, b, p) => {
    if (b.workDir !== null && typeof b.workDir !== "string") fail(400, "workDir must be a path or null");
    if (b.branch != null && (typeof b.branch !== "string" || !/^hecate\/[0-9a-z-]{1,64}$/.test(b.branch))) fail(400, "branch must be hecate/<chat id>");
    // Where the clone was taken from: his branch (null when his folder was on no branch) and its commit.
    let base: { branch: string | null; commit: string } | null = null;
    if (b.base != null) {
      const okBranch = b.base.branch === null || (typeof b.base.branch === "string" && /^[^\0\n\r ~^:?*[\\]{1,200}$/.test(b.base.branch));
      if (!okBranch || typeof b.base.commit !== "string" || !/^[0-9a-f]{40,64}$/.test(b.base.commit)) fail(400, "base must be {branch, commit}");
      base = { branch: b.base.branch, commit: b.base.commit };
    }
    return store.setChatClone(p.id, b.workDir, b.branch ?? null, (projectId, chatId) => chatCopyFor(expand(config.clonesDir), projectId, chatId), base);
  });
  /** He closes a chat with a folder of its own; the runner removes its clone once nothing in it can land. */
  route("POST", "/v1/chats/:id/close", ["app"], (_r, _b, p) => store.closeChat(p.id));
  /** What the runner looks after in the clones folder. */
  route("GET", "/v1/clones", ["runner"], () => ({ chats: store.cloneChats() }));
  route("GET", "/v1/projects/:id/chats/:sid", ["app"], async (_r, _b, p) => {
    const project = projectOr404(p.id);
    const info = await chatOr404(project.path, p.sid);
    const seen = store.chatSeen(p.sid);
    const chat = await readChat(project.path, p.sid);
    const hecate = hecateHas(project.id, p.sid);
    // New since Hecate last saw it: everything after the count it saw, when the transcript changed since.
    const changed = seen !== null && seen.size !== (info.fileSize ?? 0);
    const newFrom = changed ? Math.max(0, seen!.messages - chat.shownFrom) : null;
    if (!hecate) store.markChatSeen(p.sid, info.fileSize ?? 0, chat.count);
    return {
      id: p.sid,
      title: info.customTitle ?? info.summary,
      lines: chat.lines,
      count: chat.count,
      newFrom,
      busy: hecate ? null : busyReason(info, seen),
      hecate,
      command: resumeCommand(project.path, p.sid),
    };
  });
  route("POST", "/v1/projects/:id/chats/:sid/messages", ["app"], async (_r, b, p) => {
    const project = projectOr404(p.id);
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) fail(400, "text is required");
    if (text.length > MAX_MESSAGE) fail(400, `text is longer than ${MAX_MESSAGE} characters`);
    if (isOwnRepo(project.path, OWN_REPO)) fail(409, "Chats in Hecate's own repo are continued in Claude Code, never here: Hecate runs from that checkout");
    const info = await chatOr404(project.path, p.sid);
    const open = store.mainOpenTask(project.id);
    if (open?.chat === p.sid) {
      store.addMessage(open, text);
      return { taskId: open.id, started: false };
    }
    if (open) fail(409, "Hecate is already working in this project: wait for it, or stop it, first");
    const busy = busyReason(info, store.chatSeen(p.sid));
    if (busy) fail(409, busy);
    return { taskId: store.addTask({ projectId: project.id, goalId: null, brief: text, model: given(b.model), chat: p.sid }).id, started: true };
  });
  /** The runner, right before it resumes a chat: where his chats live, and whether someone else has it now. */
  route("GET", "/v1/tasks/:id/chat", ["runner"], async (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (!task.chat) fail(400, "not a chat task");
    const project = projectOr404(task.projectId);
    const info = await chatInfo(project.path, task.chat);
    if (!info) return { sessionId: task.chat, configDir: claudeDir(), size: 0, busy: "The chat is no longer in Claude Code (deleted, or moved)" };
    return { sessionId: task.chat, configDir: claudeDir(), size: info.fileSize ?? 0, busy: busyReason(info, store.chatSeen(task.chat)) };
  });
  /**
   * The runner, after a chat's turn (fromSize: the transcript's size when the turn began). What the turn left is
   * Hecate's own write. Lines someone else wrote meanwhile are counted and stay new to him.
   */
  route("POST", "/v1/tasks/:id/chat/seen", ["runner"], async (_r, b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (!task.chat) fail(400, "not a chat task");
    if (!Number.isInteger(b.fromSize) || b.fromSize < 0) fail(400, "fromSize must be a byte count");
    const project = projectOr404(task.projectId);
    const info = await chatInfo(project.path, task.chat);
    const file = transcriptFile(task.chat);
    if (!info || !file) return { outside: 0 };
    const outside = outsideLinesSince(file, task.chat, b.fromSize);
    const was = store.chatSeen(task.chat);
    store.markChatWritten(task.chat, info.fileSize ?? 0);
    // He had seen all of it when the turn began, and only Hecate wrote since: Hecate's reply isn't news to him.
    if (!outside && was && was.size === b.fromSize) store.markChatSeen(task.chat, info.fileSize ?? 0, (await readChat(project.path, task.chat)).count);
    return { outside };
  });

  // Status, by hand: one or several projects at once ({projectIds, status}), or each its own ({changes}, which Undo
  // sends back with what each was before; null clears it). Nothing in a project's folder is touched.
  route("POST", "/v1/projects/status", ["app"], (_r, b) => {
    const why = typeof b.why === "string" && b.why.trim() ? b.why.trim().slice(0, 300) : null;
    let changes: { projectId: string; status: Status | null; rule?: string | null }[];
    if (Array.isArray(b.changes)) {
      // Undo sends each project's status back; rule names a rule's status being put back as the rule's.
      changes = b.changes.map((c: any) => {
        if (typeof c?.projectId !== "string" || !(c.status === null || isStatus(c.status))) fail(400, `each change needs a projectId and a status (${STATUSES.join(", ")} or null)`);
        if (c.rule != null && (typeof c.rule !== "string" || !c.rule.trim() || c.rule.length > 200 || c.status === null)) fail(400, "rule must be a rule's name, with a status");
        return { projectId: c.projectId, status: c.status, rule: c.rule ?? null };
      });
    } else {
      if (!Array.isArray(b.projectIds) || !b.projectIds.length || !b.projectIds.every((x: unknown) => typeof x === "string")) fail(400, "projectIds must list projects");
      if (!isStatus(b.status)) fail(400, `status must be one of ${STATUSES.join(", ")}`);
      changes = b.projectIds.map((id: string) => ({ projectId: id, status: b.status }));
    }
    if (!changes.length || changes.length > 500) fail(400, "between 1 and 500 changes");
    return { changed: setStatuses(store, changes, "owner", why) };
  });
  route("GET", "/v1/projects/:id/status", ["app"], (_r, _b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    return { status: statusOf(store, p.id), history: history(store, p.id) };
  });
  route("POST", "/v1/projects/suggestions", ["app"], (_r, b) => {
    if (!Array.isArray(b.ids) || !b.ids.every((x: unknown) => typeof x === "string")) fail(400, "ids must be a list");
    if (typeof b.accept !== "boolean") fail(400, "accept must be true or false");
    return decide(store, b.ids, b.accept);
  });
  route("POST", "/v1/projects/suggestions/refresh", ["app"], async () => ({ made: await sweep(store, config.inactiveAfterDays, chatAt) }));

  route("GET", "/v1/projects/:id", ["app"], (_r, _b, p) => store.project(p.id) ?? fail(404, "no such project"));
  // The runner's way to the row a task works in: a project, or the private home of free chats (never offered to the apps).
  route("GET", "/v1/places/:id", ["runner"], (_r, _b, p) => store.place(p.id) ?? fail(404, "no such place"));
  route("PUT", "/v1/projects/:id", ["app"], (_r, b, p) => {
    // An id names folders (a chat's clone lives under it): lower-case letters, digits and dashes only, never `..`.
    if (!safeId(p.id) || !/^[a-z0-9][a-z0-9-]*$/.test(p.id)) fail(400, "a project's id is lower-case letters, digits and dashes");
    // The private home of free chats is not a project: its id is not found here (an upsert would rewrite it), and no project may share its folder.
    const home = store.homeProject();
    if (home && home.id === p.id) fail(404, "no such project");
    if (typeof b.path === "string" && b.path) {
      const same = (a: string, c: string) => resolve(a) === resolve(c) || realThrough(a) === realThrough(c);
      if ((home && same(b.path, home.path)) || same(b.path, join(expand(config.projectsDir), ".chats"))) fail(409, "that folder belongs to Hecate's own chats");
    }
    return store.upsertProject({ ...b, id: p.id });
  });
  route("GET", "/v1/projects/:id/events", ["app", "runner"], (_r, _b, p, url) => {
    if (!store.project(p.id)) fail(404, "no such project");
    const latest = url.searchParams.get("latest");
    if (latest === null) return store.events(p.id, Number(url.searchParams.get("after") ?? 0));
    const n = Number(latest);
    if (!Number.isInteger(n) || n < 1 || n > 1000) fail(400, "latest must be 1 to 1000");
    return store.latestEvents(p.id, n);
  });
  /** A model he picked for a task, checked; undefined when he picked none (the project's default applies). */
  const given = (v: unknown): string | undefined => {
    if (v === undefined || v === null) return undefined;
    try {
      return checkChoice(v, store.modelCatalog());
    } catch (e) {
      return fail(400, (e as Error).message);
    }
  };
  /** Refuses (400) a spec whose budget is more than the caps leave; shared by new tasks and schedules. */
  function checkBrief(spec: BriefSpec, projectId: string, goalId: string | null): void {
    if (spec.budgetUsd === null) return;
    const left = budgetFor(store, config, { projectId, goalId });
    if (config.perTaskCapUsd < left.remainingUsd) Object.assign(left, { remainingUsd: config.perTaskCapUsd, reason: "the per-task cap" });
    if (spec.budgetUsd > left.remainingUsd) fail(400, `the brief asks for $${spec.budgetUsd} but ${left.reason} leaves $${left.remainingUsd}`);
  }
  route("POST", "/v1/projects/:id/tasks", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    // Files he attached: checked before anything is made, kept with the task in one go.
    const files = checkAttachments(b.attachments);
    const withFiles = (t: Task) => (addAttachments(store, t.id, null, files), t);
    // The chat it is a turn of; with none, the project's Main.
    if (b.chatId != null && typeof b.chatId !== "string") fail(400, "chatId must be a chat's id");
    const chatId: string | null = b.chatId ?? null;
    if (b.spec !== undefined) {
      const spec = checkSpec(b.spec);
      checkOwnsOnDisk(store.project(p.id)!.path, spec.owns);
      checkBrief(spec, p.id, b.goalId ?? null);
      return store.tx(() => withFiles(store.addTask({ projectId: p.id, goalId: b.goalId ?? null, brief: briefText(spec), spec, model: given(b.model), chatId })));
    }
    if (typeof b.brief !== "string" || !b.brief.trim()) fail(400, "brief is required");
    return store.tx(() => withFiles(store.addTask({ projectId: p.id, goalId: b.goalId ?? null, brief: b.brief.trim(), model: given(b.model), chatId })));
  });

  /**
   * He types to a project's agent. A task that is queued or running gets the message (the runner hands it to the
   * session); with none open, the text starts a new task. Approvals are untouched: a message is only text to the agent.
   * The project's agent is Main's: a worker in a clone of its own gets his message only when he names its chat (chatId).
   */
  route("POST", "/v1/projects/:id/messages", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) fail(400, "text is required");
    if (text.length > MAX_MESSAGE) fail(400, `text is longer than ${MAX_MESSAGE} characters`);
    if (b.chatId != null && typeof b.chatId !== "string") fail(400, "chatId must be a chat's id");
    const chat = b.chatId ? (store.chat(b.chatId) ?? fail(404, "no such chat")) : null;
    if (chat && chat.projectId !== p.id) fail(404, "no such chat in this project");
    if (chat && CHAT_ENDS.includes(chat.state)) fail(409, `the chat is ${chat.state}`);
    const worker = chat && !chat.inPlace ? chat : null;
    const open = worker ? store.chatOpenTask(worker.id) : store.mainOpenTask(p.id);
    if (open) {
      // Names unique within the task, beside the files it already has.
      const files = checkAttachments(b.attachments, attachments(store, open.id).map((a) => a.name));
      store.tx(() => addAttachments(store, open.id, store.addMessage(open, text, files.map((f) => f.name)), files));
      return { taskId: open.id, started: false };
    }
    // A new task runs on the model he picked in the box, else the project's default.
    const files = checkAttachments(b.attachments);
    const task = store.tx(() => {
      const t = store.addTask({ projectId: p.id, goalId: null, brief: text, model: given(b.model), chatId: worker?.id ?? null });
      addAttachments(store, t.id, null, files);
      return t;
    });
    return { taskId: task.id, started: true };
  });

  route("POST", "/v1/tasks/:id/stop", ["app"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (store.taskEnded(task.id)) fail(409, "the task has already ended");
    stopTask(task);
    return { ok: true };
  });

  /** Asks the runner to stop a task; one with no live run (queued, waiting for him, runner gone) is ended here. */
  function stopTask(task: Task): void {
    store.requestStop(task.id);
    // Its live replies stop where they stand, and what arrived is stored once (the runner's next batch hears "stop").
    live.stopTask(task.id);
    // Not running (not started yet, or waiting for his answer), or its runner is gone (the board shows it stuck):
    // nothing would stop it, so the hub ends it here. Otherwise the runner stops the session on its next check.
    const reason = !task.claimedAt
      ? task.state?.park
        ? "Stopped while it waited for you."
        : task.state
          ? "Stopped before it picked up again."
          : "Stopped before it started."
      : !runnerOnline(store)
        ? "Stopped while the runner was not running."
        : null;
    if (reason) {
      store.releaseHold(task.id);
      store.cancelOpenForTask(task.id);
      store.addEvent({ projectId: task.projectId, taskId: task.id, kind: "task_stopped", data: { reason } });
      store.settleMessages(task.id);
    }
  }

  route("POST", "/v1/tasks/:id/retry", ["app"], (_r, b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (!store.taskEnded(task.id)) fail(409, "the task is still open");
    // Per chat: the retry is a turn of the same chat while it is open (Main's, or a worker's clone). A worker's whose
    // chat has closed is a worker again, in a new clone with the same owns (as the orchestrator's retry), never a turn
    // of Main in his folder; Main's is Main's. Its owned paths are checked again on disk now, and against other tasks'
    // when it starts, from the state then (claimTask), like any task's.
    const was = task.chatId ? store.chat(task.chatId) : null;
    const worker = !!was && !was.inPlace;
    const path = projectOr404(task.projectId).path;
    const owns = task.spec?.owns ?? (worker ? was!.owns : []);
    if (owns.length) checkOwnsOnDisk(path, owns);
    const again = store.tx(() => {
      let chatId = store.chatStillOpen(task.chatId);
      const busy = chatId && worker ? store.chatOpenTask(chatId) : !chatId && worker ? null : store.mainOpenTask(task.projectId);
      if (busy) fail(409, "another task is open in that chat: stop it first");
      if (!chatId && worker) {
        if (!lstatSync(join(path, ".git"), { throwIfNoEntry: false })?.isDirectory()) fail(409, "the project isn't a git repository with its own .git folder any more, so the worker can't have a new clone: start it again in Main");
        chatId = store.addChat({ projectId: task.projectId, kind: "build", title: was!.title, inPlace: false, startedBy: was!.startedBy, owns }, config).id;
      }
      // A retry keeps the task's model unless he picks another.
      return store.addTask({ projectId: task.projectId, goalId: task.goalId, brief: task.brief, spec: task.spec, model: given(b.model) ?? task.model, chatId });
    });
    // A retry of the orchestrator's task stays its own (it is told when it ends) and stays with the same request.
    store.db.prepare("UPDATE tasks SET origin = (SELECT origin FROM tasks WHERE id = ?), request_id = (SELECT request_id FROM tasks WHERE id = ?) WHERE id = ?").run(task.id, task.id, again.id);
    copyAttachments(store, task.id, again.id);
    return again;
  });

  /** A task with its brief and the result of its latest round, worked out by the runner. */
  route("GET", "/v1/tasks/:id", ["app", "runner"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    return { ...task, ended: store.taskEnded(task.id), result: store.latestResult(task.id), attachments: attachments(store, task.id) };
  });
  /** A file he attached, for his devices only. */
  route("GET", "/v1/attachments/:id", ["app"], (_r, _b, p) => {
    const a = attachmentBytes(store, p.id);
    return new RawBody(a.type, a.data);
  });

  route("POST", "/v1/tasks/:id/messages/return", ["runner"], (_r, b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    if (!Array.isArray(b.ids) || !b.ids.every((x: unknown) => typeof x === "string")) fail(400, "ids must be a list of message ids");
    store.returnMessages(p.id, b.ids);
    store.settleMessages(p.id); // already ended: settle them now, as the end event would have
    return { ok: true };
  });

  route("GET", "/v1/tasks/:id/control", ["runner"], (_r, _b, p, url) => store.control(p.id, url.searchParams.get("messages") === "1"));

  /** What the runner keeps between runs of the task (where it started, which round, what it waits on). */
  route("PUT", "/v1/tasks/:id/state", ["runner"], (_r, b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (store.taskEnded(task.id)) fail(409, "the task has already ended");
    const next = checkState(b);
    // Where the task started is fixed once written: a later run cannot move it to hide work from the check.
    if (task.state && JSON.stringify(task.state.start) !== JSON.stringify(next.start)) fail(409, "the task's start point cannot change");
    // A park is set only by a release, where it is checked against its items.
    if (next.park && JSON.stringify(next.park) !== JSON.stringify(task.state?.park ?? null)) fail(409, "a park is set by releasing the task");
    // The interruption count is the hub's: the runner may only reset it (a run reached its check), never raise it.
    store.setTaskState(task.id, { ...next, interrupts: Math.min(next.interrupts, task.state?.interrupts ?? 0) });
    return { ok: true };
  });

  /**
   * The runner ends a run without ending the task: it is waiting for his answer, or the runner is stopping. The task
   * gives up its runner place and held spend, and is handed out again (to resume) once he answers or the runner is
   * back.
   */
  route("POST", "/v1/tasks/:id/release", ["runner"], (_r, b, p) => {
    if (b.how !== "waiting" && b.how !== "interrupted") fail(400, "how must be waiting or interrupted");
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (!task.claimedAt) fail(409, "the task is not running");
    const state = b.state === undefined ? null : checkState(b.state);
    if (state && task.state && JSON.stringify(task.state.start) !== JSON.stringify(state.start)) fail(409, "the task's start point cannot change");
    if (b.how === "waiting") {
      const park = state?.park;
      if (!park?.itemIds.length) fail(400, "a waiting task needs the items it waits on");
      // What it waits on must be this task's own open items of that kind; an approval's command is the item's.
      const items = park.itemIds.map((id) => store.item(id));
      // (He may already have answered: the task is then handed out again at once.)
      // Each item is waited on once, so an old Allow cannot be waited on again to grant a new call.
      if (items.some((i) => !i || i.taskId !== task.id || i.kind !== park.kind || i.status === "cancelled" || store.itemCall(i.id)!.waitedOn)) {
        fail(400, "a task can wait only on its own items, each once");
      }
      if (park.kind === "approval") {
        const call = store.itemCall(items[0]!.id)!;
        if (items.length !== 1 || !call.hash || call.hash !== park.inputHash || call.tool !== park.tool) fail(400, "an approval waits on one item, for the call it was opened for");
        park.command = items[0]!.command;
        park.title = items[0]!.title;
      }
    }
    if (state) state.interrupts = task.state?.interrupts ?? 0;
    const reason = b.how === "waiting" ? "Waiting for your answer." : "The runner stopped in the middle of this task.";
    return { outcome: store.releaseTask(task.id, b.how, state, reason) };
  });

  route("PUT", "/v1/goals/:id", ["app"], (_r, b, p) => {
    store.upsertGoal({ id: p.id, title: b.title, budgetUsd: b.budgetUsd ?? null, projectIds: b.projectIds ?? [] });
    return { ok: true };
  });

  route("GET", "/v1/inbox", ["app", "runner"], (_r, _b, _p, url, role) => {
    const status = url.searchParams.get("status") ?? "open";
    if (!["open", "answered", "all"].includes(status)) fail(400, "bad status");
    // `limit` caps the list (newest first for answered); without it the store's default of 200, as before.
    const limitText = url.searchParams.get("limit");
    const limit = limitText === null ? null : Number(limitText);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 1000)) fail(400, "limit must be a whole number from 1 to 1000");
    // An item open longer than staleAfterHours is marked, so the app can raise it; it never answers itself.
    const before = Date.now() - config.staleAfterHours * 3_600_000;
    // The agent-setup row goes only to an app that says it knows it (?harness=1): older builds can't read its kind.
    // A snoozed question is left out of his list until its time; the runner still sees it.
    const now = new Date().toISOString();
    const hidden = (i: { status: string; snoozedUntil: string | null }) => role === "app" && i.status === "open" && i.snoozedUntil !== null && i.snoozedUntil > now;
    // An information item goes the same way (?information=1): an app that doesn't say so never meets the kind. Only open
    // ones are listed (a dismissed one is not an answer he gave), with no options on the wire: there is nothing to
    // answer, and the app dismisses it (POST /v1/inbox/:id/dismiss).
    return store
      .inbox(status as "open" | "answered" | "all", limit ?? undefined, role === "app" && url.searchParams.get("harness") === "1", role === "app" && url.searchParams.get("information") === "1" && status !== "answered")
      .filter((i) => !hidden(i))
      .map((i) => ({ ...i, ...(i.kind === "information" ? { options: [] } : {}), ...(role === "app" ? originOf(store, i) : {}), stale: i.status === "open" && Date.parse(i.createdAt) < before }));
  });

  /** "Got it": an information item goes. Anything else has an answer to give, and is refused. */
  route("POST", "/v1/inbox/:id/dismiss", ["app"], (_r, _b, p) => {
    const out = store.dismiss(p.id);
    return { ...out, options: [], ...originOf(store, out) };
  });

  /** A task's own answered questions, newest first, however many other answers there are (the worker's record). */
  route("GET", "/v1/tasks/:id/answers", ["runner"], (_r, _b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    return store.answeredForTask(p.id);
  });

  /** "Snooze 1h": a question waits an hour (or `minutes`, up to a day) before it shows again. */
  route("POST", "/v1/inbox/:id/snooze", ["app"], (_r, b, p) => {
    const minutes = b.minutes === undefined ? 60 : Number(b.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) fail(400, "minutes must be a whole number from 1 to 1440");
    return store.snooze(p.id, new Date(Date.now() + minutes * 60_000).toISOString());
  });

  route("POST", "/v1/inbox", ["runner"], (_r, b) => {
    if (b.kind !== "question" && b.kind !== "approval") fail(400, "kind must be question or approval");
    const project = store.place(String(b.projectId)) ?? fail(404, "no such project"); // the runner asks for a turn of a free chat too
    const asked = checkOptions(b.options);
    const def = typeof b.defaultLabel === "string" ? b.defaultLabel : asked[0].label;
    if (!asked.some((o) => o.label === def)) fail(400, "default must be one of the options");
    // The pictures and the question are kept together or not at all.
    return store.tx(() => {
      if (b.picture != null || asked.some((o) => (o as { picture?: unknown }).picture != null)) roomForPictures(store, project.id);
      const options = withPictures(store, project.path, asked);
      const image = b.picture == null ? null : storePicture(store, project.path, b.picture);
      // Whether it is risky is the hub's call alone: a `risky` in the body is ignored.
      const risky = isRisky({
        kind: b.kind,
        tool: typeof b.callTool === "string" ? b.callTool : null,
        command: typeof b.command === "string" ? b.command : null,
        input: b.callInput !== null && typeof b.callInput === "object" && !Array.isArray(b.callInput) ? (b.callInput as Record<string, unknown>) : null,
        truncated: b.callTruncated === true,
        projectPath: project.path,
      });
      return store.addInbox({ ...b, options, defaultLabel: def, image, risky });
    });
  });

  /** A picture in a question, for his devices only. */
  route("GET", "/v1/pictures/:id", ["app"], (_r, _b, p) => {
    const pic = store.picture(p.id) ?? fail(404, "no such picture");
    return new RawBody(pic.type, pic.data);
  });

  route("POST", "/v1/inbox/:id/answer", ["app"], (_r, b, p) => {
    const item = store.item(p.id) ?? fail(404, "no such item");
    const usedDefault = b.useDefault === true;
    // A default is only ever a question's suggestion: it never answers an approval.
    if (usedDefault && item.kind !== "question") fail(409, "only a question can be answered with its suggestion");
    if (usedDefault && item.risky) fail(409, "a risky question has no suggestion");
    // His own words (`text`), for a question an agent or the orchestrator reads as text. An approval, a risky question and
    // a landing question are read by which option he picked, so they take only one of their answers.
    if (b.text !== undefined) {
      if (item.kind !== "question" || item.risky || item.group?.startsWith("land:")) fail(400, "this one takes one of its answers, not words of your own");
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!text || text.length > MAX_TYPED_ANSWER) fail(400, `an answer in your own words is 1 to ${MAX_TYPED_ANSWER} characters`);
      const out = store.answer(p.id, text, false, true);
      wake(p.id);
      return { ...out, ...originOf(store, out) };
    }
    const answer = usedDefault ? item.defaultLabel : b.answer;
    if (typeof answer !== "string") fail(400, "answer is required");
    const out = store.answer(p.id, answer, usedDefault);
    wake(p.id);
    landingAnswered(store, out);
    return { ...out, ...originOf(store, out) };
  });

  /** "Use all defaults": questions only. An approval is never granted by default. */
  route("POST", "/v1/inbox/defaults", ["app"], (_r, b) => {
    const now = new Date().toISOString();
    const open = store.inbox("open").filter((i) => i.kind === "question" && !i.risky && (!b.projectId || i.projectId === b.projectId) && !(i.snoozedUntil && i.snoozedUntil > now));
    for (const i of open) {
      const out = store.answer(i.id, i.defaultLabel, true);
      wake(i.id);
      // A landing question's answer acts as it does one at a time (a risky one, the conflict question, is never here).
      landingAnswered(store, out);
    }
    return { answered: open.length };
  });

  route("GET", "/v1/inbox/:id/wait", ["runner"], async (req, _b, p, url) => {
    const timeout = Math.min(Number(url.searchParams.get("timeout") ?? 25), 60) * 1000;
    const item = store.item(p.id) ?? fail(404, "no such item");
    if (item.status !== "open") return item;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeout);
      const done = () => (clearTimeout(timer), resolve());
      const set = waiters.get(p.id) ?? new Set();
      set.add(done);
      waiters.set(p.id, set);
      req.on("close", done);
    });
    return store.item(p.id);
  });

  route("POST", "/v1/sessions/:id/cancel-open", ["runner"], (_r, _b, p) => {
    store.cancelOpenForSession(p.id);
    return { ok: true };
  });

  route("POST", "/v1/events", ["runner"], (_r, b) => {
    if (!EVENT_KINDS.includes(b.kind)) fail(400, "unknown event kind");
    // A reported problem goes through its own route, which caps them per task.
    if (b.kind === "agent_problem") fail(400, "report a problem with POST /v1/tasks/:id/problems");
    if (!store.place(b.projectId)) fail(404, "no such project"); // the runner reports a free chat's turns too
    const ends = TASK_ENDS.includes(b.kind) && typeof b.taskId === "string";
    // A task ends once: a second end event (a replay) changes nothing, least of all a chat's landing state.
    if (ends && store.db.prepare(`SELECT 1 FROM events WHERE task_id = ? AND kind IN (${TASK_ENDS.map((k) => `'${k}'`).join(",")})`).get(b.taskId)) fail(409, "that task has already ended");
    if (ends) store.releaseHold(b.taskId);
    // What a chat's commit changes (its manifest) is kept with the commit's record, not in the event.
    const { chatManifest, ...data } = (b.data ?? {}) as Record<string, unknown>;
    // A streamed reply or tool call names its stream. Text is cut by the one function every reply passes through, and a
    // reply his Stop already stored (the late full message of a cut stream) is not stored again.
    const sid = typeof data.sid === "string" ? data.sid : null;
    if (sid !== null && (typeof b.taskId !== "string" || !sid.startsWith(`task:${b.taskId}/`))) fail(400, "sid must be one of this task's streams");
    if (b.kind === "assistant_text" && typeof data.text === "string") {
      const r = replyText(data.text);
      data.text = r.text;
      if (r.cut) data.cut = true;
      if (sid !== null && live.storedBefore(b.taskId, sid)) {
        live.stored(sid);
        return { skipped: true };
      }
    }
    const event = store.addEvent({ projectId: b.projectId, taskId: b.taskId, sessionId: b.sessionId, kind: b.kind as EventKind, data });
    // Next steps the verifier named in a passing verdict: kept for Now and Next as untrusted text, checked (nownext.ts).
    if (b.kind === "task_result") recordFollowUps(store, b.projectId, b.taskId, data);
    if (sid !== null && (b.kind === "assistant_text" || b.kind === "tool_use")) live.stored(sid);
    // A task that ended takes its live streams with it.
    if (ends) live.taskEnded(b.taskId);
    // Messages that never reached the session: the next task, or back to him after a stop. Never dropped.
    if (ends) store.settleMessages(b.taskId);
    // A build chat's turn ended: ready to land, back in the queue after a catch-up, or stopped to ask him.
    if (ends) store.tx(() => afterTaskEvent(store, event, chatManifest));
    // A passed task in a project with auto-ship on is queued to ship.
    // After the reply: reading the task's commit takes a moment, and nothing waits on it (a failure or a concurrent
    // button ship is the next press's to handle).
    if (b.kind === "task_done" && typeof b.taskId === "string") trackAutoShip(autoShip(store, b.taskId));
    // A quick edit that passed is shown in its project's chat at once, with no orchestrator turn to report it.
    if (b.kind === "task_done" && typeof b.taskId === "string") postQuickResult(store, b.taskId, data);
    return event;
  });

  // Live replies. The runner's ops for a task it has claimed (or an orchestrator turn that is running); never stored,
  // never a poke: they become `event: live` frames for his devices' clients that read that chat (src/hub/live.ts).
  route("POST", "/v1/live", ["runner"], (_r, b) => live.post(b), { quiet: true });
  // One stream as it stands, for a client that saw a gap. His devices only.
  route("GET", "/v1/live", ["app"], (_r, _b, _p, url) => live.snapshot(url.searchParams.get("sid") ?? "") ?? fail(404, "no such live reply"));

  route("POST", "/v1/sessions", ["runner"],(_r, b) => ({ id: store.addSession({ projectId: b.projectId, taskId: b.taskId ?? null, role: b.role }) }));
  route("PUT", "/v1/sessions/:id/sdk", ["runner"], (_r, b, p) => (store.setSdkSession(p.id, b.sdkSessionId, b.costTotal), { ok: true }));
  route("GET", "/v1/tasks/:id/resume", ["runner"], (_r, _b, p) => store.lastWorkerSdkSession(p.id));
  route("GET", "/v1/tasks/:id/handoff", ["runner"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    return { text: store.handoff(task.projectId, task.id) };
  });

  route("POST", "/v1/tasks/claim", ["runner"], () => {
    const task = store.claimTask(config);
    if (task) store.phase(task.id, "claimed");
    return { task };
  });
  route("GET", "/v1/budget", ["runner", "app"], (_r, _b, _p, url, role) => {
    // The orchestrator's own turns: what the monthly cap leaves after held spend, and after what the other orchestrator
    // turn running now may still spend (two turns at once never share one turn's cap).
    if (url.searchParams.get("for") === "orchestrator") return orchestratorBudget(store, config, runningTurns(store, url.searchParams.get("scope") ?? ""));
    const x = {
      projectId: url.searchParams.get("projectId") ?? fail(400, "projectId is required"),
      taskId: url.searchParams.get("taskId"),
      goalId: url.searchParams.get("goalId"),
    };
    const b = budgetFor(store, config, x);
    // The runner asks right before it starts a session: that session holds its budget until its session ends.
    if (role === "runner" && x.taskId && b.allowed) store.setHold(x.taskId, { usd: b.remainingUsd, projectId: x.projectId, goalId: x.goalId });
    return b;
  });
  route("POST", "/v1/runner/started", ["runner"], () => {
    // The old runner's live streams are over: they end where they stand.
    live.closeAll();
    store.clearHolds();
    // A turn the old runner was in the middle of is over.
    store.db.prepare("INSERT INTO orchestrator (key, value) VALUES ('running', '0'), ('stop_requested', '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
    store.db.prepare("UPDATE orchestrator SET value = '0' WHERE key LIKE 's:%:running' OR key LIKE 's:%:stop_requested'").run();
    abandonRunning(store);
    // A landing the old runner had claimed is no longer its: the next claim settles it (from its journal) or retries it.
    store.db.prepare("UPDATE chats SET land_claim = NULL WHERE land_claim IS NOT NULL").run();
    // A landing left journaled says so, until the runner settles it.
    store.db.prepare("UPDATE chats SET land_note = 'A landing was interrupted; it finishes when the runner settles it' WHERE state = 'landing' AND land_before IS NOT NULL").run();
    return { released: store.releaseOrphans() };
  });

  route("POST", "/v1/costs", ["runner"], (_r, b) => {
    if (typeof b.usd !== "number" || !(b.usd >= 0)) fail(400, "usd must be a number >= 0");
    if (b.paidBy !== undefined && b.paidBy !== "api" && b.paidBy !== "plan" && b.paidBy !== "local") fail(400, "paidBy must be api, plan or local");
    if (b.paidBy === "local" && b.usd !== 0) fail(400, "a local model costs nothing");
    if (b.role === "orchestrator") b = { ...b, projectId: null, taskId: null, goalId: null };
    else if (typeof b.projectId !== "string") fail(400, "projectId is required");
    store.addCost(b);
    // A cost posted as a turn ends (final: false) is spent from the hold; the session's last one releases it.
    // Plan use spends none of the API money the hold keeps back.
    if (typeof b.taskId === "string") {
      if (b.final !== false) store.releaseHold(b.taskId);
      else if (b.paidBy !== "plan" && b.paidBy !== "local") store.reduceHold(b.taskId, b.usd);
    }
    return { ok: true };
  });

  route("GET", "/v1/costs", ["app", "runner"], () => {
    const b = board(store, config.monthlyCapUsd);
    return {
      spend: b.spend,
      projects: b.projects.map((p) => ({ id: p.id, name: p.name, costUsd: p.costUsd, monthCostUsd: p.monthCostUsd, budgetUsd: p.budgetUsd })),
      goals: b.goals.map((g) => ({ id: g.id, title: g.title, costUsd: g.costUsd, budgetUsd: g.budgetUsd })),
    };
  });

  // New versions: whether Hecate reloads on its own when nothing is running, and the notes about each reload or
  // rollback. The supervisor (runner role) and the Mac app report them; the hub writes the words (updates.ts).
  route("GET", "/v1/updates", ["app", "runner"], (_r, _b, _p, url) => {
    const n = Number(url.searchParams.get("limit") ?? 10);
    if (!Number.isInteger(n) || n < 1 || n > 50) fail(400, "limit must be 1 to 50");
    return { autoReload: autoReload(store), notes: store.updates(n) };
  });
  route("PUT", "/v1/updates/settings", ["app"], (_r, b) => {
    if (typeof b.autoReload !== "boolean") fail(400, "autoReload must be true or false");
    setAutoReload(store, b.autoReload);
    return { autoReload: autoReload(store) };
  });
  route("POST", "/v1/updates", ["app", "runner"], (_r, b, _p, _u, role) => {
    const part = role === "runner" ? "hub" : "app";
    const sha = (v: unknown) => typeof v === "string" && /^[0-9a-f]{7,40}$/.test(v);
    if (!sha(b.to)) fail(400, "to must be a commit sha");
    if (b.from !== undefined && b.from !== null && !sha(b.from)) fail(400, "from must be a commit sha or null");
    if (!["updated", "rolled_back", "needs_restart"].includes(b.outcome)) fail(400, "outcome must be updated, rolled_back or needs_restart");
    if (b.reason !== undefined && b.reason !== null && typeof b.reason !== "string") fail(400, "reason must be text");
    return recordUpdate(store, OWN_REPO, { part, from: b.from ?? null, to: b.to, outcome: b.outcome, reason: b.reason ?? null });
  });
  route("POST", "/v1/updates/seen", ["app"], (_r, b) => {
    if (!Array.isArray(b.ids) || !b.ids.every((i: unknown) => typeof i === "string")) fail(400, "ids must be a list of note ids");
    return { seen: store.markUpdatesSeen(b.ids) };
  });

  route("POST", "/v1/runner/heartbeat", ["runner"], () => (store.runnerSeen(), { ok: true }));

  // Which credential pays: the runner says when his plan token is saved and when the plan reports its limit.
  route("PUT", "/v1/runner/billing", ["runner"], (_r, b) => {
    if (!["none", "ready", "limited"].includes(b.plan)) fail(400, "plan must be none, ready or limited");
    const until = typeof b.until === "string" && !Number.isNaN(Date.parse(b.until)) ? new Date(b.until).toISOString() : null;
    const problem = typeof b.problem === "string" ? b.problem.slice(0, 160) : null;
    store.setSetting("billing", JSON.stringify({ plan: b.plan, until, problem }));
    return { ok: true };
  });

  // How full the plan's windows are: percentages and reset times, as plan-paid sessions showed them.
  route("PUT", "/v1/runner/plan-usage", ["runner"], (_r, b) => {
    if (!b || typeof b !== "object" || Array.isArray(b)) fail(400, "plan usage must be an object");
    const pctOf = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : null);
    // A reset time more than a day past or 60 days ahead is dropped (a date the app could not read).
    const isoOf = (v: unknown) => store.planResetIso(v);
    const fiveHourPct = pctOf(b.fiveHourPct);
    const sevenDayPct = pctOf(b.sevenDayPct);
    if (fiveHourPct === null && sevenDayPct === null) fail(400, "plan usage needs fiveHourPct or sevenDayPct");
    store.setSetting("planUsage", JSON.stringify({ fiveHourPct, sevenDayPct, fiveHourResetsAt: isoOf(b.fiveHourResetsAt), sevenDayResetsAt: isoOf(b.sevenDayResetsAt), at: new Date().toISOString() }));
    return { ok: true };
  });

  // Models: the list the Agent SDK offers (the runner reports it), and his choices, each "auto" or a model id.
  const choice = (v: unknown) => given(v) ?? AUTO;
  route("PUT", "/v1/runner/models", ["runner"], (_r, b) => {
    if (!Array.isArray(b.models)) fail(400, "models must be a list");
    const cut = (v: unknown, n: number) => String(v ?? "").slice(0, n);
    const models: ModelEntry[] = b.models
      // "default" is Claude Code's own default, which Automatic stands in for here.
      .filter((m: any) => typeof m?.value === "string" && m.value && m.value !== "default" && typeof m?.displayName === "string")
      .slice(0, 40)
      .map((m: any) => ({
        value: cut(m.value, 80),
        displayName: cut(m.displayName, 80),
        description: cut(m.description, 300),
        ...(typeof m.resolvedModel === "string" ? { resolvedModel: cut(m.resolvedModel, 80) } : {}),
      }));
    store.setSetting("models", JSON.stringify(models));
    return { ok: true, models: models.length };
  });
  route("GET", "/v1/models", ["app"], () => ({
    models: store.modelCatalog(),
    orchestrator: store.setting("orchestratorModel") ?? config.orchestratorModel,
    /** Its latest wake-up's pick, with why and which engine decided it. */
    orchestratorPicked: JSON.parse(store.setting("orchestratorPicked") ?? "null"),
    orchestratorUsed: (store.db.prepare("SELECT model FROM costs WHERE role = 'orchestrator' AND model IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { model?: string } | undefined)?.model ?? null,
  }));
  route("PUT", "/v1/orchestrator/picked", ["runner"], (_r, b) => {
    const s = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : null);
    store.setSetting("orchestratorPicked", JSON.stringify({ model: s(b.model, 80), why: s(b.why, 160), engine: s(b.engine, 40) }));
    return { ok: true };
  });
  route("PUT", "/v1/orchestrator/model", ["app"], (_r, b) => {
    const model = choice(b.model);
    if (model === LOCAL_MODEL) fail(400, "the orchestrator runs on Claude: the local model is for tasks and projects");
    store.setSetting("orchestratorModel", model);
    return { model };
  });
  route("PUT", "/v1/projects/:id/model", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    const model = choice(b.model);
    store.setProjectModel(p.id, model);
    return { model };
  });

  resultRoutes(route, store);
  problemRoutes(route, store);
  planRoutes(route, store);
  nextRoutes(route, store, { backlogLimit: BACKLOG_LIMIT });
  orchestratorRoutes(route, store, config, { checkSpec, briefText, budgetFor, checkOptions, stopTask, live });
  shipRoutes(route, store);
  landingRoutes(route, store, config, {
    retryMs: opts.landing?.retryMs ?? 15_000,
    // One of his Claude Code chats active in the folder (chats.ts's busy signal): landing waits for it.
    folderBusy:
      opts.landing?.folderBusy ??
      (async (path) => {
        const busy = (await listChats(path, (sid) => store.chatSeen(sid))).find((c) => c.busy);
        return busy ? `your Claude Code chat "${busy.title.slice(0, 60)}" is active there` : null;
      }),
  });
  pushRoutes(route, store, config, opts.push);
  // The nightly backup: off unless he turned nightlyBackup on (and main.ts named the database file).
  const nightly = config.nightlyBackup === true && opts.backupOf ? new NightlyBackup(store, { dbFile: opts.backupOf.dbFile, timeZone: opts.timeZone, log: opts.backupOf.log }) : null;
  const timetable = scheduleRoutes(route, store, { checkSpec, briefText, given, checkBrief, clock: opts.clock, timeZone: opts.timeZone });
  // Standing roles: the Ideas routes, and a due check that rides the same tick (never starts anything unless roleRuns is on).
  const roles = roleRoutes(route, store, config, { clock: opts.clock, timeZone: opts.timeZone });
  // How it works, and what of his own setup workers load (the runner reads whether that is on).
  route("GET", "/v1/setup", ["app", "runner"], () => ({ ...setupView(config, store.setting("orchestratorModel") ?? config.orchestratorModel), ...ownerSetupView(store, config) }));
  toolRoutes(route, store, config);
  attachmentRoutes(route, store);
  sidebarRoutes(route, store, config);
  route("GET", "/v1/projects/:id/icon.png", ["app"], async (_r, _b, p) => new RawBody("image/png", await appIconBytes(store, p.id))); // his devices only
  route("GET", "/v1/graph", ["app"], () => graphView(store));
  // The agent-setup review (off until harness.reviewUrl is set): app role only, nothing of a card kept.
  const harness = harnessRoutes(route, store, config, opts.harness);
  const claims = new ClaimWatch(store, opts.claimErrorsTold);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://hub");
    try {
      const header = req.headers.authorization;
      const who = authOf(header?.startsWith("Bearer ") ? header.slice(7) : undefined);
      const role = who?.role ?? null;
      const scope = who?.scope ?? null;

      if (req.method === "GET" && url.pathname === "/v1/stream") {
        if (role !== "app" && role !== "runner") return send(res, 401, { error: "unauthorized" });
        // ?live=: his devices' clients ask for live replies of the conversations they show. Anyone else, and an old
        // client that doesn't ask, gets exactly the stream it always had.
        const filter = live.filterFor(url.searchParams.get("live"), role);
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        // The hello holds every live stream it reads, and the client is added in the same tick: no frame falls between.
        res.write(`data: ${wireJson({ seq: store.lastSeq(), epoch: store.setting("hubEpoch"), ...(filter ? { live: live.hello(filter) } : {}) })}\n\n`);
        streams.add(res);
        if (filter) live.add(res, filter);
        const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
        req.on("close", () => (clearInterval(ping), streams.delete(res), live.remove(res)));
        return;
      }

      const r = routes.find((x) => x.method === req.method && x.pattern.test(url.pathname));
      if (!r) return send(res, 404, { error: "not found" });
      if (r.roles !== "public" && (!role || !r.roles.includes(role))) return send(res, role ? 403 : 401, { error: role ? "forbidden" : "unauthorized" });
      const m = url.pathname.match(r.pattern)!;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const body = req.method === "GET" ? {} : await readJson(req);
      // A project orchestrator's token reaches only routes that name its own project (default deny; 404, so ids don't leak).
      if (scope !== null) {
        // An archived project's orchestrator is revoked (its token file is also removed when the project is archived).
        if (statusOf(store, scope)?.status === "archived") return send(res, 401, { error: "unauthorized" });
        const touches = r.opts.scopeOf?.(params, body) ?? null;
        if (touches !== ANY_PROJECT && touches !== scope) return send(res, 404, { error: "not found" });
      }
      // What a write request can change, read before and after: the event seq, rows written (the runner's heartbeat
      // rows aside), and whether the runner counts as online. Only a change reaches the stream.
      const before = req.method === "GET" ? null : { seq: store.lastSeq(), rows: store.changeCount(), online: runnerOnline(store) };
      const out = await r.handler(req, body, params, url, role, scope);
      if (r.opts.quiet) {
        send(res, 200, out);
        // Only a stream his Stop cut and stored (a row) is news for the old poke.
        if (before && store.lastSeq() !== before.seq) notify();
        return;
      }
      if (role === "runner" && ClaimWatch.watches(req.method, url.pathname)) claims.note(url.pathname, 200); // it answered: a streak of failures is over
      if (req.method !== "GET") {
        try {
          applyRules(store);
        } catch (e) {
          console.error("status rules:", e); // the request itself has done its work
        }
        try {
          seed();
        } catch (e) {
          console.error("ship recipe seed:", e);
        }
      }
      if (out instanceof Reply) send(res, out.status, out.body);
      else send(res, 200, out);
      const flipped = onlineFlipped(); // keeps the timer's last look current, so it doesn't tell the stream again
      if (flipped || (before && (store.lastSeq() !== before.seq || store.changeCount() !== before.rows || runnerOnline(store) !== before.online))) notify();
    } catch (e) {
      const status = e instanceof HttpError ? e.status : /constraint|ABORT|default must/i.test(String(e)) ? 400 : 500;
      if (status === 500) console.error(e);
      // The hub's own failure on a claim route counts (hub-side, in memory): after a few in a row he is told once.
      // Only a failure counts here; a request that never got to the handler is not the claim route failing.
      if (status >= 500 && ClaimWatch.watches(req.method, url.pathname)) claims.note(url.pathname, status, e instanceof Error ? e.message : String(e));
      if (!res.headersSent) send(res, status, { error: e instanceof Error ? e.message : String(e) });
    }
  });

  return {
    server,
    notify,
    /** Every route (method, path with its :params, roles), so a test can walk them all. */
    routes: routes.map((r) => ({ method: r.method, path: r.path, roles: r.roles, scoped: !!r.opts.scopeOf })),
    /** What the hub holds in memory for live replies (for tests). */
    liveHeld: () => live.held(),
    /** Starts the tasks schedules have come due for; returns how many. */
    tick: (now?: Date) => {
      // The nightly backup rides the same tick; it runs on its own promise and never holds the schedules up.
      nightly?.tick(now ?? opts.clock?.() ?? new Date())?.catch((e) => console.error("backup:", e));
      const n = timetable.tick(now);
      try {
        // Questions he left past their go-ahead time are answered with the default; each wakes what waits on it.
        const went = store.goAheadDue(now ?? opts.clock?.() ?? new Date());
        for (const i of went) wake(i.id);
        if (went.length) notify();
      } catch (e) {
        console.error("go-ahead:", e);
      }
      try {
        if (roles.tick(now)) notify();
      } catch (e) {
        console.error("roles:", e); // a role's trouble never holds the schedules up
      }
      if (n) {
        applyRules(store);
        notify();
      }
      return n;
    },
    /** Proposes statuses (first run, quiet projects, ones set aside that came back to life). */
    sweep: async () => {
      const made = await sweep(store, config.inactiveAfterDays, chatAt);
      if (made) notify();
      return made;
    },
    close: () =>
      new Promise((resolve) => {
        if (onlineCheck) clearInterval(onlineCheck);
        harness.close();
        live.close();
        for (const r of streams) r.end();
        // A backup under way finishes before the caller closes the database.
        const settled = nightly ? nightly.settle().catch(() => {}) : Promise.resolve();
        server.close(() => void settled.then(() => resolve()));
        server.closeAllConnections();
      }),
  };
}

function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

/** A reply that isn't JSON: a picture. */
class RawBody {
  readonly type: string;
  readonly data: Buffer;
  constructor(type: string, data: Buffer) {
    this.type = type;
    this.data = data;
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  if (body instanceof RawBody) {
    res.writeHead(status, { "content-type": body.type, "content-length": body.data.length, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" });
    res.end(body.data);
    return;
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? null));
}

async function readJson(req: IncomingMessage): Promise<any> {
  // A task's diff can be larger than anything else the runner posts; a task or message (to a project or to the orchestrator) with files (base64) larger still.
  const withFiles = /^\/v1\/(projects\/[^/]+\/(tasks|messages)|chat)(\?|$)/.test(req.url ?? "");
  // A chat turn's end carries what its commit changes, a line per file (a catch-up can bring in many).
  // A task's state holds the text of every check file as it was at the start (the check compares the tests line by
  // line, so a hash won't do): a project with a few MB of tests must still fit, on a save and on a release.
  const withState = /^\/v1\/tasks\/[^/]+\/(state|release)(\?|$)/.test(req.url ?? "");
  const limit = withFiles ? 21_000_000 : withState ? 32_000_000 : req.url?.endsWith("/diff") ? 4_000_000 : req.url === "/v1/events" ? 16_000_000 : 1_000_000;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, "body too large");
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body is not JSON");
  }
}
