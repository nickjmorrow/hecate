// Hub and runner settings, kept in ~/.hecate (outside any repo). Tests point HECATE_HOME elsewhere.
import { chmodSync, existsSync, mkdirSync, readFileSync, linkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { LEGACY_REVIEW_NAME } from "../legacy.ts";
import { homePrivatePaths, userHome, validateConfigAllow } from "../runner/private-paths.ts";

export interface PushConfig {
  enabled: boolean;
  /** The APNs key (.p8), mode 600, outside any repo. */
  keyFile: string;
  keyId: string;
  teamId: string;
  /** The app's bundle id. */
  topic: string;
}

export const PUSH_DEFAULTS: PushConfig = { enabled: false, keyFile: "~/.hecate/apns-key.p8", keyId: "", teamId: "", topic: "" };

export interface HarnessConfig {
  /** Where the owner's agent-setup review service listens (http or https). Empty: the feature is off. Never put a real address in a repo. */
  reviewUrl: string;
  /** Minutes between the hub's own looks at the review service, which keep the inbox count and its push current. 0 turns the look off. */
  pollMinutes: number;
  /** Origin sources (by prefix) that are scheduled jobs rather than chats, so the app can label them. Empty by default. */
  jobSources: string[];
}

export const HARNESS_DEFAULTS: HarnessConfig = { reviewUrl: "", pollMinutes: 5, jobSources: [] };

/** The owner's local model server (llama.cpp speaking the Anthropic Messages API), offered as the "Local" model. */
export interface LocalModel {
  url: string;
  model: string;
}

export const LOCAL_DEFAULTS: LocalModel = { url: "http://127.0.0.1:8768", model: "qwen4-local" };

/** Only this Mac: http, the literal 127.0.0.1 or localhost and a port, nothing else (no user, path, query or other host). */
export function localUrlOk(text: string): boolean {
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost):([0-9]{1,5})\/?$/.exec(text);
  return !!m && Number(m[1]) >= 1 && Number(m[1]) <= 65535;
}

/** config.json's "localModel": absent means the default, null turns it off; anything else must be { url, model } on this Mac. */
function parseLocalModel(given: unknown, file: string): LocalModel | null {
  if (given === null) return null;
  if (given === undefined) return { ...LOCAL_DEFAULTS };
  const shape = `${file}: localModel must be null or { "url": "http://127.0.0.1:8768", "model": "…" }`;
  if (typeof given !== "object" || Array.isArray(given)) throw new Error(shape);
  const unknown = Object.keys(given).filter((k) => !(k in LOCAL_DEFAULTS));
  if (unknown.length) throw new Error(`${file}: localModel has no setting "${unknown[0]}" (known: ${Object.keys(LOCAL_DEFAULTS).join(", ")})`);
  const { url, model } = { ...LOCAL_DEFAULTS, ...(given as Partial<LocalModel>) };
  if (typeof url !== "string" || !localUrlOk(url)) throw new Error(`${file}: localModel.url must be http://127.0.0.1:<port> or http://localhost:<port> (this Mac only)`);
  if (typeof model !== "string" || !/^[a-z0-9][a-z0-9._:-]{0,80}$/i.test(model)) throw new Error(`${file}: localModel.model must be the model's id`);
  return { url: url.replace(/\/$/, ""), model };
}

/**
 * Whether the hub may talk to the review service at this address. https anywhere; plain http only where the traffic
 * stays on the machine or a private network: loopback, the private IPv4 ranges, the shared range tailnets use for their
 * addresses (100.x with a second number from 64 to 127) and a tailnet's own name suffix. No user name or password in it.
 */
const TAILNET_SUFFIX = ["", "ts", "net"].join(".");

export function harnessUrlOk(text: string): boolean {
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return false;
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(TAILNET_SUFFIX)) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export interface Config {
  port: number;
  /** Hard cap on the API key's estimated spend per calendar month (UTC), all projects together; plan use is not counted. */
  monthlyCapUsd: number;
  /** Hard cap per task, worker and verifier together. */
  perTaskCapUsd: number;
  /** Private file (mode 600) holding the Anthropic Console API key. Never in a repo. */
  apiKeyFile: string;
  /** Private file (mode 600) holding his Claude plan's token (`claude setup-token`): used first, the API key after. */
  planTokenFile: string;
  /** The reviewer's model: "auto" (the worker's family, Sonnet at least) or a model id. Tasks' own models are chosen in the app. */
  verifierModel: string;
  /** Hosts agent sessions' shell commands may reach. Everything else, the hub included, is refused by the sandbox. */
  allowedDomains: string[];
  /** His projects folder: each folder in it is listed with its Claude Code sessions. */
  projectsDir: string;
  /** Minutes of work a task may take in all (time waiting for him does not count). */
  taskTimeLimitMin: number;
  /** Minutes an agent may go without any output before it is stopped as stuck. */
  taskIdleLimitMin: number;
  /** Rounds of work a task gets (the first plus each send-back) before he is asked to rewrite the brief. */
  maxRounds: number;
  /** Hours after which a question or approval he has not answered is marked stale. */
  staleAfterHours: number;
  /** Days with nothing happening (no task, no Claude Code chat) after which a project is suggested inactive. */
  inactiveAfterDays: number;
  /** The orchestrator's model until he picks one in the app ("auto" or a model id), and the most one of its wake-ups may spend (it counts against the monthly cap). */
  orchestratorModel: string;
  orchestratorTurnCapUsd: number;
  /**
   * The orchestrator's memory. Its conversation is disposable: the hub keeps the record (tasks, questions, his
   * decisions, his requests). Between turns, once its context reaches orchestratorCompactAtTokens, Hecate compacts it
   * with orchestratorCompactInstructions, then re-orients it from the record; instead of the
   * orchestratorFreshStartAfter-th compaction since its last fresh start it starts afresh from a handoff note written from the record.
   * orchestratorAutoCompactWindow is Claude Code's own window (at least 100000), a backstop that should not fire.
   */
  orchestratorCompactAtTokens: number;
  orchestratorAutoCompactWindow: number;
  orchestratorFreshStartAfter: number;
  orchestratorCompactInstructions: string;
  /**
   * Off (null) by default: a passed task is committed as the repo's own git identity, signed as the repo signs. Set
   * { name, email } to commit as a separate agent identity instead; those commits are unsigned.
   */
  agentCommitIdentity: { name: string; email: string } | null;
  /** Workers and the reviewer load his Claude Code CLAUDE.md, rules and skills (copied into their own config folder). The app can override it. */
  ownerSetup: boolean;
  /**
   * The quick-edit switch (off by default). Off: the orchestrators are not offered quick_edit, the hub refuses the request, the
   * quick-path route always answers "not eligible", and any task flagged quick gets the full verifier. On: the quick path as documented.
   */
  quickEdit: boolean;
  /**
   * Several workers per project (on by default; missing means on). On: the orchestrator's start_task runs each task in a
   * clone of its own by default, beside Main and other workers. Off: every orchestrator task is a turn of Main, as before.
   */
  orchestratorClones: boolean;
  /**
   * The nightly backup of the hub's database (off by default; missing means off). On: the hub's schedule tick writes
   * `backups/hub-YYYY-MM-DD.sqlite` beside the database once a day from 3:00 and keeps the newest 14 (src/hub/backup.ts).
   * Off: nothing is scheduled and nothing is written.
   */
  nightlyBackup: boolean;
  /**
   * The standing roles' nightly runs (off by default; missing means off). On: between 01:00 and 06:00, on an idle hub,
   * the schedule tick queues one read-only look at one project for the lead engineer, then one for the product manager,
   * within their own money limits (src/hub/roles.ts). Off: the tick never starts anything; his "run now" still works.
   */
  roleRuns: boolean;
  /** Phone push (off by default): see README. */
  push: PushConfig;
  /** What workers get beyond the default. */
  worker: WorkerConfig;
  /**
   * Reasoning effort per role, as Claude Code's `effort` option takes it ("low", "medium", "high", "xhigh", "max"), or
   * null for the model's own default. A model without effort levels ignores it (Claude Code lowers it silently).
   */
  effort: EffortConfig;
  /** The local model server a task or project may choose for its worker (null: no such choice). */
  localModel: LocalModel | null;
  /** The agent-setup review (off until `harness.reviewUrl` is set in config.json). */
  harness: HarnessConfig;
  /**
   * Chats that may work at once. A chat in his own folder is always alone in its project; these limit chats with their
   * own copy of it: build chats per project, ask chats across all projects, and tasks running across all projects.
   */
  chatsPerProject: number;
  // askChats and maxConcurrent are held when the hub hands out a task (claimTask), never when a chat is made: by design.
  askChats: number;
  maxConcurrent: number;
  /**
   * Where build chats' clones of their projects live: outside every project (so none shows in his git status or as a
   * project) and outside Hecate's home (closed to workers). Its path may not name `.hecate`, which the guard refuses.
   */
  clonesDir: string;
}

/** The limits the hub's claim applies (Config's chat settings). */
export type ChatLimits = Pick<Config, "chatsPerProject" | "askChats" | "maxConcurrent">;

export interface WorkerConfig {
  /**
   * Folder names (plain names, no path) under ~/.config that worker sessions, checks and git calls may read besides
   * git's settings. Everything else in ~/.config is closed. Names that read as credentials are refused.
   */
  configAllow: string[];
}

export const WORKER_DEFAULTS: WorkerConfig = { configAllow: [] };

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];
export interface EffortConfig {
  worker: EffortLevel | null;
  verifier: EffortLevel | null;
  orchestrator: EffortLevel | null;
}

/**
 * Worker: high, for long multi-step changes where thinking pays, inside its 60 minutes. Verifier: high, the last
 * judgement before his folder, read-only and short. Orchestrator: medium, for short routing turns under a $0.50 cap
 * (work that needs planning is put on Opus by Automatic anyway).
 */
export const EFFORT_DEFAULTS: EffortConfig = { worker: "high", verifier: "high", orchestrator: "medium" };

export const DEFAULTS: Config = {
  port: 8803,
  monthlyCapUsd: 25,
  perTaskCapUsd: 2,
  apiKeyFile: "~/.hecate/anthropic-api-key",
  planTokenFile: "~/.hecate/claude-oauth-token",
  verifierModel: "auto",
  allowedDomains: ["registry.npmjs.org"],
  projectsDir: "~/Projects",
  taskTimeLimitMin: 60,
  taskIdleLimitMin: 20,
  maxRounds: 3,
  staleAfterHours: 72,
  inactiveAfterDays: 14,
  orchestratorModel: "auto",
  orchestratorTurnCapUsd: 0.5,
  orchestratorCompactAtTokens: 200_000,
  orchestratorAutoCompactWindow: 250_000,
  orchestratorFreshStartAfter: 3,
  orchestratorCompactInstructions: [
    "Write the summary that replaces this conversation for Hecate's orchestrator, who carries on from it alone.",
    "Hecate's hub holds the record (tasks, questions, his decisions and requests) and is re-read straight after this summary, so keep what the record cannot say and anything owed. Keep, word for word where they are ids:",
    "1. Every open commitment: what you told the owner you would do, or are waiting on, and for whom.",
    "2. Every task you started that has not ended: its task id, project id and what it was asked to do.",
    "3. Every question you asked the owner that he has not answered: its item id and what hangs on it.",
    "4. Decisions he made or you made, with the reason, one line each.",
    "5. The owner's standing preferences stated in this conversation.",
    "6. The next step you meant to take.",
    "Drop status chatter, tool output already in the hub, retries and anything the board shows. Mark anything you are unsure of UNVERIFIED.",
  ].join("\n"),
  agentCommitIdentity: null,
  // Off until he turns it on: what is copied is readable by every worker.
  ownerSetup: false,
  quickEdit: false,
  orchestratorClones: true,
  // Off until he turns it on: a scheduled job that writes files needs his yes.
  nightlyBackup: false,
  // Off until he turns it on: a nightly job that spends money and reads his projects needs his yes.
  roleRuns: false,
  push: PUSH_DEFAULTS,
  worker: WORKER_DEFAULTS,
  effort: EFFORT_DEFAULTS,
  localModel: LOCAL_DEFAULTS,
  harness: HARNESS_DEFAULTS,
  chatsPerProject: 5,
  askChats: 3,
  maxConcurrent: 8,
  // Beside the demo project (cli.ts).
  clonesDir: "~/Library/Application Support/Hecate/clones",
};

/** The real path, through the deepest part of it that exists (a folder not made yet compares by its parent's). */
export function realThrough(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const up = resolve(abs, "..");
    return up === abs ? abs : join(realThrough(up), basename(abs));
  }
}

export function home(): string {
  return process.env.HECATE_HOME ?? join(homedir(), ".hecate");
}

export function expand(p: string): string {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

export function ensureHome(): string {
  const dir = home();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

export function loadConfig(): Config {
  const file = join(home(), "config.json");
  const given = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if ("push" in given) {
    const g = given.push;
    if (typeof g !== "object" || g === null || Array.isArray(g)) throw new Error(`${file}: push must be an object like { "enabled": false, "keyId": "…", "teamId": "…", "topic": "…" }`);
    const unknown = Object.keys(g).filter((k) => !(k in PUSH_DEFAULTS));
    if (unknown.length) throw new Error(`${file}: push has no setting "${unknown[0]}" (known: ${Object.keys(PUSH_DEFAULTS).join(", ")})`);
  }
  if ("worker" in given) {
    const g = given.worker;
    if (typeof g !== "object" || g === null || Array.isArray(g)) throw new Error(`${file}: worker must be an object like { "configAllow": ["folder-name"] }`);
    const unknown = Object.keys(g).filter((k) => !(k in WORKER_DEFAULTS));
    if (unknown.length) throw new Error(`${file}: worker has no setting "${unknown[0]}" (known: ${Object.keys(WORKER_DEFAULTS).join(", ")})`);
  }
  if ("effort" in given) {
    const g = given.effort;
    if (typeof g !== "object" || g === null || Array.isArray(g)) throw new Error(`${file}: effort must be an object like { "worker": "high", "verifier": "high", "orchestrator": "medium" }`);
    const unknown = Object.keys(g).filter((k) => !(k in EFFORT_DEFAULTS));
    if (unknown.length) throw new Error(`${file}: effort has no setting "${unknown[0]}" (known: ${Object.keys(EFFORT_DEFAULTS).join(", ")})`);
  }
  const config = { ...DEFAULTS, ...given, push: { ...PUSH_DEFAULTS, ...(given.push ?? {}) }, worker: { ...WORKER_DEFAULTS, ...(given.worker ?? {}) }, effort: { ...EFFORT_DEFAULTS, ...(given.effort ?? {}) } };
  config.localModel = parseLocalModel(given.localModel, file);
  config.worker = { configAllow: validateConfigAllow(config.worker.configAllow, `${file}: worker.configAllow`) };
  for (const [role, level] of Object.entries(config.effort)) {
    if (level !== null && !(EFFORT_LEVELS as readonly unknown[]).includes(level)) throw new Error(`${file}: effort.${role} must be null or one of ${EFFORT_LEVELS.join(", ")}`);
  }
  if ("harness" in given) {
    const g = given.harness;
    if (typeof g !== "object" || g === null || Array.isArray(g)) throw new Error(`${file}: harness must be an object like { "reviewUrl": "http://…" }`);
    // A config written before the rename holds the old key: read it as reviewUrl, unless reviewUrl is set (that one wins).
    const legacyKey = `${LEGACY_REVIEW_NAME}Url`;
    if (legacyKey in g) {
      const rest = { ...g };
      delete rest[legacyKey];
      given.harness = "reviewUrl" in g ? rest : { ...rest, reviewUrl: g[legacyKey] };
    }
    const unknown = Object.keys(given.harness).filter((k) => !(k in HARNESS_DEFAULTS));
    if (unknown.length) throw new Error(`${file}: harness has no setting "${unknown[0]}" (known: ${Object.keys(HARNESS_DEFAULTS).join(", ")})`);
  }
  config.harness = { ...HARNESS_DEFAULTS, ...(given.harness ?? {}) };
  if (typeof config.harness.reviewUrl !== "string" || (config.harness.reviewUrl !== "" && !harnessUrlOk(config.harness.reviewUrl))) {
    throw new Error(`${file}: harness.reviewUrl must be empty or an https address (http only for this Mac, a private network or a tailnet), with no user name or password`);
  }
  if (!Array.isArray(config.harness.jobSources) || config.harness.jobSources.some((x: unknown) => typeof x !== "string" || !x)) throw new Error(`${file}: harness.jobSources must be a list of non-empty text`);
  if (!Number.isInteger(config.harness.pollMinutes) || config.harness.pollMinutes < 0) throw new Error(`${file}: harness.pollMinutes must be a whole number, 0 or more`);
  // A limit of 0, a negative one or a word would stop every task at once or never: refuse to start instead.
  for (const k of ["taskTimeLimitMin", "taskIdleLimitMin", "staleAfterHours", "inactiveAfterDays", "maxRounds", "orchestratorTurnCapUsd"] as const) {
    if (typeof config[k] !== "number" || !(config[k] > 0)) throw new Error(`${file}: ${k} must be a number above 0`);
  }
  if (!Number.isInteger(config.maxRounds)) throw new Error(`${file}: maxRounds must be a whole number`);
  for (const k of ["chatsPerProject", "askChats", "maxConcurrent"] as const) {
    if (!(Number.isInteger(config[k]) && config[k] >= 1)) throw new Error(`${file}: ${k} must be a whole number, 1 or more`);
  }
  if (!(Number.isInteger(config.orchestratorCompactAtTokens) && config.orchestratorCompactAtTokens > 0)) throw new Error(`${file}: orchestratorCompactAtTokens must be a whole number above 0`);
  if (!(Number.isInteger(config.orchestratorAutoCompactWindow) && config.orchestratorAutoCompactWindow >= 100_000)) throw new Error(`${file}: orchestratorAutoCompactWindow must be a whole number of 100000 or more`);
  if (config.orchestratorCompactAtTokens >= config.orchestratorAutoCompactWindow) throw new Error(`${file}: orchestratorCompactAtTokens must be below orchestratorAutoCompactWindow, or Claude Code's backstop summarises first`);
  if (!(Number.isInteger(config.orchestratorFreshStartAfter) && config.orchestratorFreshStartAfter >= 1)) throw new Error(`${file}: orchestratorFreshStartAfter must be a whole number, 1 or more`);
  if (typeof config.orchestratorCompactInstructions !== "string" || !config.orchestratorCompactInstructions.trim()) throw new Error(`${file}: orchestratorCompactInstructions must be text`);
  const agent = config.agentCommitIdentity;
  if (agent !== null && !(typeof agent?.name === "string" && agent.name.trim() && typeof agent?.email === "string" && agent.email.includes("@"))) {
    throw new Error(`${file}: agentCommitIdentity must be null or { "name": "…", "email": "…@…" }`);
  }
  if (typeof config.ownerSetup !== "boolean") throw new Error(`${file}: ownerSetup must be true or false`);
  if (typeof config.quickEdit !== "boolean") throw new Error(`${file}: quickEdit must be true or false`);
  if (typeof config.orchestratorClones !== "boolean") throw new Error(`${file}: orchestratorClones must be true or false`);
  if (typeof config.nightlyBackup !== "boolean") throw new Error(`${file}: nightlyBackup must be true or false`);
  if (typeof config.roleRuns !== "boolean") throw new Error(`${file}: roleRuns must be true or false`);
  // By real path: a link can't bring the clones folder (whose subfolders the runner removes, and which workers write)
  // into his home folder's top, a private folder, a project or Hecate's home. Neither may hold the other.
  const clones = typeof config.clonesDir === "string" && expand(config.clonesDir).startsWith("/") ? realThrough(expand(config.clonesDir)) : "";
  const overlaps = (p: string, dir: string) => p === dir || p.startsWith(dir + "/") || dir.startsWith(p + "/");
  const homes = [...new Set([homedir(), userHome()].map(realThrough))];
  const closed = [
    realThrough(home()),
    realThrough(expand(config.projectsDir)),
    ...[homedir(), userHome()].flatMap((h) => [join(h, ".hecate"), ...homePrivatePaths(h)]).map(realThrough),
  ];
  if (!clones.startsWith("/") || clones === "/" || clones.toLowerCase().includes(".hecate") || homes.some((h) => h.startsWith(clones + "/") || h === clones) || closed.some((c) => overlaps(clones, c))) {
    throw new Error(`${file}: clonesDir must be a folder of its own outside Hecate's home, the projects folder and the private folders, not the home folder or above it, with no .hecate in its path`);
  }
  const push = config.push;
  if (typeof push.enabled !== "boolean" || ["keyFile", "keyId", "teamId", "topic"].some((k) => typeof (push as any)[k] !== "string")) {
    throw new Error(`${file}: push must be { "enabled": true|false, "keyFile": "…", "keyId": "…", "teamId": "…", "topic": "…" }`);
  }
  return config;
}

// Tokens: one per device or process. The file holds only hashes; the token itself is shown once.

/** app: his devices. runner: the runner. orchestrator: the orchestrator agent's tools (no answering, no caps). */
export type Role = "app" | "runner" | "orchestrator";
export interface TokenEntry {
  name: string;
  role: Role;
  sha256: string;
  /** An orchestrator token for one project's chat: the project id. Absent: the global orchestrator (or any other role). */
  scope?: string;
}

/** Who a token is: its role, and for a project orchestrator the one project it is limited to (null: no limit). */
export interface Auth {
  role: Role;
  scope: string | null;
}

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

function tokensFile(): string {
  return join(home(), "tokens.json");
}

/** The lock file of the token list (exported for the attack tests). */
export function tokensLockFile(): string {
  return `${tokensFile()}.lock`;
}

/** Writes a file whole: to a temp file beside it (the given mode), then renamed over it, so a reader never sees half of it. */
export function writeFileAtomic(file: string, text: string, mode = 0o600): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, { mode });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * Changes the token list as one step, by one writer at a time (the hub and the runner are two processes):
 * - the lock is a file made with O_EXCL (flag "wx": only one process can create it) that holds its owner's name;
 * - a lock older than 10 s is taken over only by an atomic rename (the owner read before is checked again on what was renamed,
 *   and a lock that turns out to be someone's fresh one is put back);
 * - the lock is released only if it still holds our name, so a lock another process now owns is never removed;
 * - the new list goes to a temp file renamed over the old one, so a reader sees all of the old list or all of the new one.
 * A lock that can't be taken is an error, never a write without it.
 */
export function changeTokens(change: (all: TokenEntry[]) => TokenEntry[]): void {
  const lock = tokensLockFile();
  const owner = `${process.pid}:${randomBytes(8).toString("hex")}`;
  let taken = false;
  for (let i = 0; i < 300 && !taken; i++) {
    try {
      writeFileSync(lock, owner, { flag: "wx", mode: 0o600 });
      taken = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        const seen = readFileSync(lock, "utf8");
        if (Date.now() - statSync(lock).mtimeMs > 10_000) {
          const stale = `${lock}.stale.${randomBytes(6).toString("hex")}`;
          renameSync(lock, stale);
          if (readFileSync(stale, "utf8") === seen) rmSync(stale, { force: true });
          else {
            // What was renamed is not what was checked (a new owner took it meanwhile): give it back if the name is free.
            try {
              linkSync(stale, lock);
            } catch {
              // another lock exists now; the renamed one's owner will find its lock gone and its release does nothing
            }
            rmSync(stale, { force: true });
          }
        }
      } catch {
        // gone meanwhile: try again
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  if (!taken) throw new Error("the token list is locked by another process");
  try {
    writeFileAtomic(tokensFile(), JSON.stringify(change(readTokens()), null, 2));
  } finally {
    try {
      if (readFileSync(lock, "utf8") === owner) rmSync(lock, { force: true });
    } catch {
      // already gone
    }
  }
}

function readTokens(): TokenEntry[] {
  const f = tokensFile();
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [];
}

/** A project id as a token scope and file name: lower case letters, digits and dashes only. */
const SCOPE = /^[a-z0-9][a-z0-9-]{0,254}$/;
/** The token file of a project: its id, or for a long one a hash of it (a file name is at most 255 bytes). */
const scopeFile = (projectId: string) => (projectId.length <= 64 ? projectId : `h-${hash(projectId).slice(0, 48)}`);

export function issueToken(name: string, role: Role, scope?: string): string {
  ensureHome();
  if (scope !== undefined && (role !== "orchestrator" || !SCOPE.test(scope))) throw new Error("a scope is a project id, and only an orchestrator token has one");
  const token = randomBytes(24).toString("base64url");
  changeTokens((all) => [...all.filter((t) => t.name !== name), { name, role, sha256: hash(token), ...(scope ? { scope } : {}) }]);
  return token;
}

export function authFor(token: string | undefined): Auth | null {
  if (!token) return null;
  const h = hash(token);
  const t = readTokens().find((x) => x.sha256 === h);
  return t ? { role: t.role, scope: t.scope ?? null } : null;
}

export function roleFor(token: string | undefined): Role | null {
  return authFor(token)?.role ?? null;
}

/** The runner's own token, kept in a mode-600 file only the runner reads. */
export function runnerToken(): string {
  return ownToken("runner", "runner-token");
}

/** The orchestrator's token, held by the runner and used only by the orchestrator's tools (in the runner itself). */
export function orchestratorToken(): string {
  return ownToken("orchestrator", "orchestrator-token");
}

/**
 * One project's orchestrator token (a project chat talks to its own orchestrator): limited by the hub to that project,
 * kept in a mode-600 file of its own under orchestrator-tokens/.
 */
export function scopedOrchestratorToken(projectId: string, archived = false): string {
  if (!SCOPE.test(projectId)) throw new Error("not a project id");
  if (archived) throw new Error(`${projectId} is archived: no orchestrator token is issued for it`);
  const dir = join(ensureHome(), "orchestrator-tokens");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = join(dir, scopeFile(projectId));
  if (existsSync(f)) {
    const a = authFor(readFileSync(f, "utf8").trim());
    if (a?.role === "orchestrator" && a.scope === projectId) return readFileSync(f, "utf8").trim();
  }
  const t = issueToken(`orchestrator:${projectId}`, "orchestrator", projectId);
  writeFileAtomic(f, t);
  return t;
}

/** Revokes a project's orchestrator token (the project was archived): the hub forgets it and its file is removed. A later call to scopedOrchestratorToken issues a fresh one. */
export function revokeScopedOrchestratorToken(projectId: string): void {
  if (!SCOPE.test(projectId)) return;
  const f = tokensFile();
  if (existsSync(f)) changeTokens((all) => all.filter((t) => t.name !== `orchestrator:${projectId}`));
  rmSync(join(home(), "orchestrator-tokens", scopeFile(projectId)), { force: true });
}

function ownToken(role: "runner" | "orchestrator", file: string): string {
  const f = join(ensureHome(), file);
  if (existsSync(f)) {
    const t = readFileSync(f, "utf8").trim();
    const a = authFor(t);
    if (a?.role === role && a.scope === null) return t; // still known to the hub; a reset token list gets a new one below
  }
  const t = issueToken(role, role);
  writeFileAtomic(f, t);
  return t;
}
