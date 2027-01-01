// The runner on this Mac: claims tasks from the hub, one session per project at a time, and keeps a heartbeat
// so the board can tell a live session from a dead one.
//   node src/runner/main.ts           real model: his Claude plan's token first, then the API key (files named in ~/.hecate/config.json)
//   node src/runner/main.ts --stub    the stand-in model, no key
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { DEFAULTS, EFFORT_DEFAULTS, expand, home, loadConfig, orchestratorToken, runnerToken, scopedOrchestratorToken, type Config, type EffortConfig, type LocalModel } from "../hub/config.ts";
import type { MemorySettings } from "./memory.ts";
import { REAL_PACE, paceFromEnv, startFakeModel } from "../stub/fake-model.ts";
import { HubClient } from "./hub-client.ts";
import { runTask, type RunnerSettings } from "./session.ts";
import { orchestratorHome, orchestratorTick, runProjectTurns } from "./orchestrator.ts";
import { listModels } from "./models.ts";
import { haikuClassifier } from "./classify.ts";
import { localEntry, RULES, type Classifier } from "../shared/models.ts";
import { Billing } from "./billing.ts";
import { runShip, type Lookup } from "./ship.ts";
import { roleTick, type RoleSettings } from "./roles.ts";
import { sweepClones } from "./chatclone.ts";
import { landingTick } from "./landfolder.ts";
import { OWN_REPO } from "./selfrepo.ts";
import { refreshOwnerSetup } from "./setup-sync.ts";
import { homePrivatePaths, homeSecretMatches, setConfigAllow, userHome } from "./private-paths.ts";
import type { Ship, ShipRun } from "../shared/types.ts";

const MODEL_LIST_TRIES = 5;
const MODEL_LIST_RETRY_MS = 60_000;
/** How long a drain waits for the orchestrator's look for work to end before it counts as a turn. */
const ORCH_LOOK_MS = 3000;
/** Ships run at once (each in a different project). */
const MAX_SHIPS = 2;
/** How often the chats' clones are looked after. */
const CLONE_SWEEP_MS = 60_000;

/** Failures of one kind in a row before a hub call's problem is said (and every so many after). */
export const HUB_FAILURES_TOLD = 5;
/** The longest a failing hub call waits before it is tried again. */
const HUB_BACKOFF_CAP_MS = 60_000;

/** What a call to the hub ran into: no hub listening (down), its token refused (auth), the hub failing (server), or else. */
export type HubProblemKind = "down" | "auth" | "server" | "other";

/** Tells a refused connection from an auth error and from a server error; anything not recognised is "other", never "down". */
export function hubProblem(e: unknown): { kind: HubProblemKind; text: string } {
  const err = e as { message?: unknown; code?: unknown; cause?: { code?: unknown; errors?: { code?: unknown }[] } } | null;
  const message = typeof err?.message === "string" ? err.message : String(e);
  // HubClient's error for an answer that isn't 2xx: "hub <METHOD> <path>: <status> <error>".
  const status = message.match(/^hub \S+ \S+: (\d{3})\b/);
  if (status) {
    const n = Number(status[1]);
    return { kind: n === 401 || n === 403 ? "auth" : n >= 500 ? "server" : "other", text: message.slice(0, 200) };
  }
  if (e instanceof SyntaxError) return { kind: "server", text: `an answer that isn't JSON (${message.slice(0, 120)})` };
  const code = [err?.cause?.code, err?.cause?.errors?.[0]?.code, err?.code].find((c) => typeof c === "string") as string | undefined;
  const DOWN = ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"];
  if (code && DOWN.includes(code)) return { kind: "down", text: code };
  return { kind: "other", text: message.slice(0, 200) };
}

/**
 * One hub call that keeps being made (claiming work, a ship, a landing, the runner's start): after a failure it waits,
 * twice as long each time up to a minute, and after HUB_FAILURES_TOLD failures of one kind in a row it says which
 * (and again every 20). There is no route for the runner to put a project-less item on the Board (POST /v1/inbox needs a
 * project, and a refused token reaches none), so it is said in the runner's log, which the supervisor keeps.
 */
export class HubBackoff {
  private kind: HubProblemKind | null = null;
  private count = 0;
  private streak = 0;
  private until = 0;
  private readonly what: string;
  private readonly baseMs: number;
  private readonly log: (line: string) => void;
  constructor(what: string, baseMs: number, log: (line: string) => void) {
    this.what = what;
    this.baseMs = baseMs;
    this.log = log;
  }

  /** Whether the call may be made now. */
  due(now = Date.now()): boolean {
    return now >= this.until;
  }

  ok(): void {
    if (this.count >= HUB_FAILURES_TOLD) this.log(`${this.what}: the hub answers again`);
    this.kind = null;
    this.count = this.streak = this.until = 0;
  }

  fail(e: unknown, now = Date.now()): void {
    const p = hubProblem(e);
    if (p.kind !== this.kind) [this.kind, this.count] = [p.kind, 0];
    this.count++;
    this.streak++;
    const wait = Math.min(HUB_BACKOFF_CAP_MS, Math.max(1, this.baseMs) * 2 ** Math.min(this.streak - 1, 20));
    this.until = now + wait;
    if (this.count !== HUB_FAILURES_TOLD && this.count % 20 !== 0) return;
    const again = `still trying, every ${Math.round(wait / 1000) || 1} s at most`;
    const said = {
      auth: `the hub refused the runner's token (${p.text}) ${this.count} times in a row. Nothing runs until the runner's token is put right; ${again}.`,
      server: `the hub failed (${p.text}) ${this.count} times in a row; ${again}. Its log says why.`,
      down: `the hub can't be reached (${p.text}) ${this.count} times in a row; ${again}.`,
      other: `the hub turned it down (${p.text}) ${this.count} times in a row; ${again}.`,
    }[p.kind];
    this.log(`${this.what}: ${said}`);
  }
}

/** An empty folder the model list and the classifier run in (they read and write nothing there). */
function modelsDir(): string {
  const dir = join(home(), "models");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export interface StartRunner {
  hubUrl: string;
  token: string;
  /** The session environment, with the API key in it if there is one (sessionEnv). */
  env: Record<string, string>;
  /** His Claude plan's token file (`claude setup-token`): read for each session, used before the API key. */
  planTokenFile?: string | null;
  /** The reviewer's model choice ("auto" or an id); the workers' and the orchestrator's are chosen in the app. */
  verifierModel: string;
  /** The local model server a worker may be put on (the config's localModel); unset or null: no such choice. */
  local?: LocalModel | null;
  hubPort: number;
  /** Hosts sessions' shell commands may reach (default: the npm registry only). */
  allowedDomains?: string[];
  /** Extra paths sessions may not touch, beside Hecate's home (e.g. the API key file). */
  privatePaths?: string[];
  /** Folder names under ~/.config workers may read besides git's (the config's worker.configAllow). */
  configAllow?: string[];
  /** Tasks run at once across all projects (the config's maxConcurrent; default 8). */
  maxParallel?: number;
  pollMs?: number;
  /** Work time a task may take in all, and how long an agent may go silent (defaults: 60 and 20 minutes). */
  runLimitMs?: number;
  idleLimitMs?: number;
  /** The clock work time is measured by (default Date.now; tests move it ahead). */
  workClock?: () => number;
  /** Rounds of work before he is asked to rewrite the brief (default 3). */
  maxRounds?: number;
  /** Commit passed tasks as this identity instead of the repo's own (default: the repo's own). */
  agentCommitIdentity?: { name: string; email: string } | null;
  /** What Automatic asks, in order (default: the rules, then Haiku). The stand-in model uses the rules only. */
  classifiers?: Classifier[];
  /** Hecate's own checkout, whose tasks work in a clone (default: the one this runs from). */
  ownRepo?: string | null;
  /** Where build chats' clones live (the config's clonesDir; default its default). */
  clonesDir?: string;
  /** The orchestrator agent: its token (for its tools only). Left out, it does not run. */
  orchestrator?: {
    token: string;
    /** A project chat's orchestrator token (limited by the hub to that project). Left out: project chats' orchestrators do not run. */
    scopedToken?: (projectId: string) => string;
  };
  /** When the orchestrator's conversation is summarised or started afresh (default: the config's defaults). */
  orchestratorMemory?: MemorySettings;
  /** Reasoning effort per role (default: the config's defaults). */
  effort?: EffortConfig;
  /** The caps the orchestrator's prompt states (the hub enforces them; default: the config's defaults). */
  perTaskCapUsd?: number;
  orchestratorTurnCapUsd?: number;
  log?: (s: string) => void;
  /** Called once the hub has taken this runner's start (the supervisor's sign that it came up). */
  onReady?: () => void;
  /** The API key's file: read again for each session, so a changed key is used without a restart. */
  apiKeyFile?: string | null;
  /** How a ship asks whether a GitHub repo is private (default: gh, as him). For tests. */
  shipLookup?: Lookup;
  /** The harness's engineering-standards skill text as a file: the standing engineer's brief (a short built-in one when unset). */
  standardsFile?: string | null;
}

/**
 * The session environment: a short allow-list from this process plus Hecate's own values. Never the shell's API key
 * or a claude.ai login; the credential is the API key given here, or his plan's token (Billing), never both.
 */
export function sessionEnv(x: { apiKey: string | null; baseUrl?: string; configDir: string }): Record<string, string> {
  const pick = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR"];
  const env: Record<string, string> = {};
  for (const k of pick) if (process.env[k]) env[k] = process.env[k]!;
  env.HOME ??= homedir();
  env.USER ??= userInfo().username;
  if (x.apiKey) env.ANTHROPIC_API_KEY = x.apiKey;
  env.CLAUDE_CONFIG_DIR = x.configDir;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  env.DISABLE_AUTOUPDATER = "1";
  env.HECATE_SESSION = "1"; // tells Hecate's own CLI it is inside an agent session
  if (x.baseUrl) env.ANTHROPIC_BASE_URL = x.baseUrl;
  return env;
}

export function startRunner(o: StartRunner): { stop: () => Promise<void>; drain: (on: boolean) => Promise<number> } {
  setConfigAllow(o.configAllow ?? []);
  const log = o.log ?? ((s: string) => console.log(s));
  const hub = new HubClient(o.hubUrl, o.token);
  const billing = new Billing({
    base: o.env,
    apiKey: o.env.ANTHROPIC_API_KEY ?? null,
    apiKeyFile: o.apiKeyFile ?? null,
    tokenFile: o.planTokenFile ?? null,
    log,
    // What the app shows: which credential pays now, and until when the plan is used up.
    onState: (b) => void hub.putBilling(b).catch(() => {}),
    // How full the plan's 5-hour and 7-day windows are, for the app's usage line.
    onUsage: (u) => void hub.putPlanUsage(u).catch(() => {}),
  });
  const classifiers = o.classifiers ?? [RULES, haikuClassifier({ billing, cwd: modelsDir() })];
  const settings: RunnerSettings = {
    hub,
    classifiers,
    verifierModel: o.verifierModel,
    local: o.local ?? null,
    billing,
    settingSources: ["project"],
    hecateHome: home(),
    hubPort: o.hubPort,
    home: userHome(),
    allowedDomains: o.allowedDomains ?? ["registry.npmjs.org"],
    privatePaths: [home(), join(userHome(), ".hecate"), ...homePrivatePaths().filter((p) => p !== join(userHome(), ".config")), ...homeSecretMatches(), ...(o.privatePaths ?? [])],
    maxSendBacks: (o.maxRounds ?? 3) - 1,
    agentCommitIdentity: o.agentCommitIdentity ?? null,
    ownRepo: o.ownRepo,
    clonesDir: o.clonesDir ?? expand(DEFAULTS.clonesDir),
    runLimitMs: o.runLimitMs ?? 60 * 60_000,
    workClock: o.workClock,
    idleLimitMs: o.idleLimitMs ?? 20 * 60_000,
    effort: o.effort ?? EFFORT_DEFAULTS,
    controlMs: o.pollMs ?? 1000,
    log,
  };
  const running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  let stopped = false;
  /** Set while the supervisor waits to reload: nothing new is claimed and the orchestrator takes no new turn. */
  let draining = false;
  const ticking = new Set<Promise<void>>();

  let ready = false;
  // Chats' clones: a closed chat's goes once nothing in it can land; open chats' stay for their next turn, across
  // restarts. Looked at when the runner comes up and every minute after.
  const keptClones = new Set<string>();
  let sweeping: Promise<unknown> | null = null;
  const sweep = () => {
    if (sweeping || stopped) return;
    sweeping = sweepClones(hub, settings, keptClones)
      .catch((e) => log(`could not look after the chats' copies: ${e instanceof Error ? e.message : e}`))
      .finally(() => (sweeping = null));
  };
  const sweepTimer = setInterval(() => ready && sweep(), CLONE_SWEEP_MS);
  const beat = () => hub.heartbeat().catch(() => {});
  beat();
  const heartbeat = setInterval(beat, 10_000);

  // Each call that keeps being made backs off on its own when the hub fails it, and says why (never "not up yet" for all).
  const pollEvery = o.pollMs ?? 1000;
  const starting = new HubBackoff("starting up (telling the hub the runner started)", pollEvery, log);
  const claiming = new HubBackoff("claiming work", pollEvery, log);
  const shipClaims = new HubBackoff("claiming a ship", pollEvery, log);
  const landClaims = new HubBackoff("claiming a landing", pollEvery, log);

  const tick = async () => {
    if (stopped || draining || running.size >= (o.maxParallel ?? DEFAULTS.maxConcurrent)) return;
    if (!ready) {
      if (!starting.due()) return;
      try {
        const { released } = await hub.started();
        if (released) log(`released ${released} task(s) left half-done by the last run`);
        ready = true;
        o.onReady?.();
        // The app learns which credential pays even before the first session.
        void hub.putBilling(billing.state()).catch(() => {});
        // The pickers' list, from Claude Code itself; without it his choices are not checked against a list.
        void reportModels();
        // His rules and skills, copied now so the app can show them before the first task (and again before each session).
        if (o.env.CLAUDE_CONFIG_DIR) void refreshOwnerSetup(hub, o.env.CLAUDE_CONFIG_DIR).catch((e) => log(`could not copy his rules and skills: ${e instanceof Error ? e.message : e}`));
        sweep();
        starting.ok();
      } catch (e) {
        starting.fail(e); // the hub not up yet, or a refused token or a failing hub: each said after a few
        return;
      }
    }
    if (!claiming.due()) return;
    let task;
    try {
      task = (await hub.claim()).task;
      claiming.ok();
    } catch (e) {
      claiming.fail(e);
      return;
    }
    if (!task) return;
    log(`[${task.projectId}] claimed task ${task.id.slice(0, 8)}: ${task.brief.split("\n")[0].slice(0, 80)}`);
    const abort = new AbortController();
    const done = runTask(task, settings, abort)
      .catch(async (e) => {
        log(`[${task.projectId}] task failed: ${e instanceof Error ? e.stack : e}`);
        await hub.event({ projectId: task.projectId, taskId: task.id, kind: "task_failed", data: { reason: String(e instanceof Error ? e.message : e).slice(0, 300) } }).catch(() => {});
      })
      .finally(() => running.delete(task.id));
    running.set(task.id, { abort, done });
  };
  // Ships: his recipes, run after a task passes (src/runner/ship.ts). One at a time per project (the hub hands out
  // one per project); they count as busy for a reload, so a reload never cuts one.
  const shipping = new Map<string, { abort: AbortController; done: Promise<unknown> }>();
  const shipTick = async () => {
    if (stopped || draining || !ready || shipping.size >= MAX_SHIPS || !shipClaims.due()) return;
    let claimed: { ship: Ship | null; run: ShipRun | null };
    try {
      claimed = await hub.call("POST", "/v1/ships/claim", {});
      shipClaims.ok();
    } catch (e) {
      shipClaims.fail(e);
      return;
    }
    const { ship, run } = claimed;
    if (!ship || !run) return;
    log(`[${ship.projectId}] shipping task ${ship.taskId.slice(0, 8)} (${run.steps.length} step${run.steps.length === 1 ? "" : "s"})`);
    const abort = new AbortController();
    const done = runShip(hub, ship, run, { lookup: o.shipLookup, signal: abort.signal, setupDir: o.env.CLAUDE_CONFIG_DIR })
      .then((how) => log(`[${ship.projectId}] ship ${ship.id.slice(0, 8)} ${how}`))
      .catch((e) => log(`[${ship.projectId}] ship ${ship.id.slice(0, 8)} could not report: ${e instanceof Error ? e.message : e}`))
      .finally(() => shipping.delete(ship.id));
    shipping.set(ship.id, { abort, done });
  };

  // Landings: build chats' passed work into his folder, one at a time (src/runner/landing.ts; the hub keeps the
  // queue). Busy for a reload too, so a reload never cuts one; one cut short anyway is finished or undone next time.
  let landingNow: Promise<unknown> | null = null;
  const ownRepo = o.ownRepo === undefined ? OWN_REPO : o.ownRepo;
  const landTick = async () => {
    if (stopped || draining || !ready || landingNow || !landClaims.due()) return;
    // landingTick settles a landing's own failures itself; what reaches here is the hub failing the claim.
    landingNow = landingTick(hub, settings, ownRepo)
      .then((r) => (landClaims.ok(), r))
      .catch((e) => (landClaims.fail(e), null))
      .finally(() => (landingNow = null));
    await landingNow;
  };

  // Standing roles: a queued run (his Run now, or the nightly clock when roleRuns is on) is picked up here, one at a time.
  // It is busy for a reload like a ship is; the hub closes a run the runner never finished (src/hub/roles.ts).
  let roleNow: Promise<unknown> | null = null;
  const roleAbort = new AbortController();
  const roleClaims = new HubBackoff("claiming a role run", pollEvery, log);
  const roleSettings: RoleSettings = { hub, billing, verifierModel: o.verifierModel, privatePaths: settings.privatePaths, allowedDomains: settings.allowedDomains, standardsFile: o.standardsFile ?? null, log };
  const roleLook = async () => {
    if (stopped || draining || !ready || roleNow || !roleClaims.due()) return;
    roleNow = roleTick(roleSettings, roleAbort)
      .then(() => roleClaims.ok())
      .catch((e) => roleClaims.fail(e))
      .finally(() => (roleNow = null));
    await roleNow;
  };

  const poll = setInterval(() => {
    for (const t of [tick(), shipTick(), landTick(), roleLook()]) {
      ticking.add(t);
      void t.finally(() => ticking.delete(t));
    }
  }, o.pollMs ?? 1000);

  /** Tells the hub the models Claude Code offers; tried again a few times if Claude Code or the hub isn't ready. */
  const reportModels = async (tries = MODEL_LIST_TRIES) => {
    try {
      const models = await listModels(billing.pick().env, modelsDir());
      await hub.putModels(o.local ? [...models, localEntry(o.local)] : models);
    } catch (e) {
      log(`could not list the models: ${e instanceof Error ? e.message : e}`);
      if (tries > 1 && !stopped) setTimeout(() => void reportModels(tries - 1), MODEL_LIST_RETRY_MS).unref();
    }
  };

  // The orchestrator: one turn at a time, when he writes or something it started ends.
  const orchestrator = o.orchestrator;
  // The limits its prompt states, as this runner applies them.
  const orchLimits = {
    turnCapUsd: o.orchestratorTurnCapUsd ?? DEFAULTS.orchestratorTurnCapUsd,
    taskCapUsd: o.perTaskCapUsd ?? DEFAULTS.perTaskCapUsd,
    taskMinutes: Math.round(settings.runLimitMs / 60_000),
    maxRounds: o.maxRounds ?? DEFAULTS.maxRounds,
  };
  const orchAbort = new AbortController();
  let orchBusy: Promise<unknown> | null = null;
  // At most two orchestrator turns run at once: the global one, and one project's (they take turns, oldest message first).
  let projBusy: Promise<unknown> | null = null;
  const orchCommon = { classifiers, billing, memory: o.orchestratorMemory ?? memorySettings(DEFAULTS), effort: (o.effort ?? EFFORT_DEFAULTS).orchestrator, limits: orchLimits, log };
  const projectTurn = async (scopedToken: (projectId: string) => string) => {
    // Every project with something waiting, oldest first, until one runs a turn: one whose token can't be made, or whose turn
    // can't start now, is skipped and never holds up the rest.
    await runProjectTurns((await hub.orchestratorScopes()).scopes, async (id) => {
      const project = await hub.project(id);
      return orchestratorTick({ ...orchCommon, hub: hub.scoped(id), tools: new HubClient(o.hubUrl, scopedToken(id)), home: orchestratorHome(home(), id), project: { id, name: project.name } }, orchAbort);
    }, log);
  };
  const orchPoll = orchestrator
    ? setInterval(() => {
        if (stopped || draining || !ready) return;
        if (!orchBusy) {
          orchBusy = orchestratorTick({ ...orchCommon, hub, tools: new HubClient(o.hubUrl, orchestrator.token), home: orchestratorHome(home()) }, orchAbort)
            .catch((e) => log(`orchestrator: ${e instanceof Error ? e.message : e}`))
            .finally(() => (orchBusy = null));
        }
        if (!projBusy && orchestrator.scopedToken) {
          projBusy = projectTurn(orchestrator.scopedToken)
            .catch((e) => log(`project orchestrator: ${e instanceof Error ? e.message : e}`))
            .finally(() => (projBusy = null));
        }
      }, o.pollMs ?? 1000)
    : null;

  return {
    /** Holds new work (on) or lets it go again (off); with on, says how many sessions are still mid-turn. */
    async drain(on: boolean) {
      draining = on;
      if (!on) return 0;
      await Promise.all(ticking); // a claim already asked for lands in `running` before the count
      // The orchestrator's poll looks for work every second; a look ends at once, a turn doesn't.
      if (orchBusy || projBusy) await Promise.race([Promise.all([orchBusy, projBusy]), new Promise((r) => setTimeout(r, ORCH_LOOK_MS))]);
      return running.size + shipping.size + (orchBusy ? 1 : 0) + (projBusy ? 1 : 0) + (landingNow ? 1 : 0) + (roleNow ? 1 : 0);
    },
    async stop() {
      stopped = true;
      clearInterval(poll);
      clearInterval(heartbeat);
      clearInterval(sweepTimer);
      if (orchPoll) clearInterval(orchPoll);
      orchAbort.abort();
      roleAbort.abort();
      for (const r of [...running.values(), ...shipping.values()]) r.abort.abort();
      await Promise.all([...running.values(), ...shipping.values()].map((r) => r.done));
      await orchBusy;
      await projBusy;
      await sweeping;
      await landingNow;
      await roleNow;
    },
  };
}

if (import.meta.main) {
  const config = loadConfig();
  const stub = process.argv.includes("--stub");
  const configDir = join(home(), "claude");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  let env: Record<string, string>;
  let planTokenFile: string | null = expand(config.planTokenFile);
  if (stub) {
    // HECATE_STUB_PLAN=limited: a stand-in plan token too, which the stand-in model answers with the plan's limit.
    const plan = process.env.HECATE_STUB_PLAN;
    // Paced like a real model (STUB_TTFT_MS, STUB_TOK_PER_S change it), so live replies stream as they would.
    const fake = await startFakeModel(0, { planLimited: plan === "limited", pace: paceFromEnv(process.env, REAL_PACE) });
    console.log(`stand-in model on ${fake.url}${plan ? ` (plan: ${plan})` : ""}`);
    env = sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir });
    planTokenFile = plan ? join(home(), "stub-plan-token") : null;
    if (planTokenFile) writeFileSync(planTokenFile, "stub-plan-token\n", { mode: 0o600 });
  } else {
    const keyFile = expand(config.apiKeyFile);
    const hasKey = existsSync(keyFile);
    if (!hasKey && !existsSync(planTokenFile)) {
      console.error(`No API key at ${keyFile} and no Claude plan token at ${planTokenFile}. Run with --stub, or save one of them (mode 600).`);
      process.exit(2);
    }
    if (hasKey && (statSync(keyFile).mode & 0o077) !== 0) {
      console.error(`${keyFile} must be readable only by you (chmod 600).`);
      process.exit(2);
    }
    env = sessionEnv({ apiKey: hasKey ? readFileSync(keyFile, "utf8").trim() : null, configDir });
  }
  const r = startRunner({
    hubUrl: `http://127.0.0.1:${config.port}`,
    token: runnerToken(),
    env,
    apiKeyFile: stub ? null : expand(config.apiKeyFile),
    planTokenFile,
    verifierModel: config.verifierModel,
    local: config.localModel,
    hubPort: config.port,
    allowedDomains: config.allowedDomains,
    configAllow: config.worker.configAllow,
    privatePaths: [expand(config.apiKeyFile), expand(config.planTokenFile)],
    runLimitMs: config.taskTimeLimitMin * 60_000,
    idleLimitMs: config.taskIdleLimitMin * 60_000,
    maxRounds: config.maxRounds,
    maxParallel: config.maxConcurrent,
    agentCommitIdentity: config.agentCommitIdentity,
    clonesDir: expand(config.clonesDir),
    orchestrator: { token: orchestratorToken(), scopedToken: scopedOrchestratorToken },
    orchestratorMemory: memorySettings(config),
    effort: config.effort,
    perTaskCapUsd: config.perTaskCapUsd,
    orchestratorTurnCapUsd: config.orchestratorTurnCapUsd,
    // The stand-in model plays scripted sessions: a classifier call would take one of their turns.
    classifiers: stub ? [RULES] : undefined,
    onReady: () => process.send?.({ ready: true }),
  });
  // The supervisor (src/supervisor.ts) asks over IPC before it reloads: hold new work, and how many are mid-turn?
  if (process.send) {
    process.on("message", (m: { drain?: boolean }) => {
      if (typeof m?.drain !== "boolean") return;
      void r.drain(m.drain).then((busy) => process.send?.({ busy }));
    });
  }
  console.log(`runner up (${stub ? "stand-in model" : "models picked per task"}), hub http://127.0.0.1:${config.port}`);
  const stop = async () => {
    await r.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

/** The orchestrator's memory settings, from the config. */
export function memorySettings(c: Config): MemorySettings {
  return { compactAtTokens: c.orchestratorCompactAtTokens, autoCompactWindow: c.orchestratorAutoCompactWindow, freshStartAfter: c.orchestratorFreshStartAfter, instructions: c.orchestratorCompactInstructions };
}
