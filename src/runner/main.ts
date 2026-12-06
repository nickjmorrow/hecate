// The runner on this Mac: claims tasks from the hub, one session per project at a time, and keeps a heartbeat
// so the board can tell a live session from a dead one.
//   node src/runner/main.ts           real model: needs the API key file named in ~/.hecate/config.json
//   node src/runner/main.ts --stub    the stand-in model, no key
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { expand, home, loadConfig, orchestratorToken, runnerToken } from "../hub/config.ts";
import { startFakeModel } from "../stub/fake-model.ts";
import { HubClient } from "./hub-client.ts";
import { runTask, type RunnerSettings } from "./session.ts";
import { orchestratorHome, orchestratorTick } from "./orchestrator.ts";
import { listModels } from "./models.ts";
import { haikuClassifier } from "./classify.ts";
import { RULES, type Classifier } from "../shared/models.ts";

const MODEL_LIST_TRIES = 5;
const MODEL_LIST_RETRY_MS = 60_000;

/** An empty folder the model list and the classifier run in (they read and write nothing there). */
function modelsDir(): string {
  const dir = join(home(), "models");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export interface StartRunner {
  hubUrl: string;
  token: string;
  env: Record<string, string>;
  /** The reviewer's model choice ("auto" or an id); the workers' and the orchestrator's are chosen in the app. */
  verifierModel: string;
  hubPort: number;
  /** Hosts sessions' shell commands may reach (default: the npm registry only). */
  allowedDomains?: string[];
  /** Extra paths sessions may not touch, beside Hecate's home (e.g. the API key file). */
  privatePaths?: string[];
  maxParallel?: number;
  pollMs?: number;
  /** Work time a task may take in all, and how long an agent may go silent (defaults: 60 and 20 minutes). */
  runLimitMs?: number;
  idleLimitMs?: number;
  /** Rounds of work before he is asked to rewrite the brief (default 3). */
  maxRounds?: number;
  /** Commit passed tasks as this identity instead of the repo's own (default: the repo's own). */
  agentCommitIdentity?: { name: string; email: string } | null;
  /** What Automatic asks, in order (default: the rules, then Haiku). The stand-in model uses the rules only. */
  classifiers?: Classifier[];
  /** The orchestrator agent: its token (for its tools only). Left out, it does not run. */
  orchestrator?: { token: string };
  log?: (s: string) => void;
}

/** The session environment: a short allow-list from this process plus Hecate's own values. Never the shell's API key or a claude.ai login. */
export function sessionEnv(x: { apiKey: string; baseUrl?: string; configDir: string }): Record<string, string> {
  const pick = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR"];
  const env: Record<string, string> = {};
  for (const k of pick) if (process.env[k]) env[k] = process.env[k]!;
  env.HOME ??= homedir();
  env.USER ??= userInfo().username;
  env.ANTHROPIC_API_KEY = x.apiKey;
  env.CLAUDE_CONFIG_DIR = x.configDir;
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  env.DISABLE_AUTOUPDATER = "1";
  env.HECATE_SESSION = "1"; // tells Hecate's own CLI it is inside an agent session
  if (x.baseUrl) env.ANTHROPIC_BASE_URL = x.baseUrl;
  return env;
}

export function startRunner(o: StartRunner): { stop: () => Promise<void> } {
  const log = o.log ?? ((s: string) => console.log(s));
  const hub = new HubClient(o.hubUrl, o.token);
  const classifiers = o.classifiers ?? [RULES, haikuClassifier({ env: o.env, cwd: modelsDir() })];
  const settings: RunnerSettings = {
    hub,
    classifiers,
    verifierModel: o.verifierModel,
    env: o.env,
    settingSources: ["project"],
    hecateHome: home(),
    hubPort: o.hubPort,
    home: homedir(),
    allowedDomains: o.allowedDomains ?? ["registry.npmjs.org"],
    privatePaths: [home(), join(homedir(), ".hecate"), ...(o.privatePaths ?? [])],
    maxSendBacks: (o.maxRounds ?? 3) - 1,
    agentCommitIdentity: o.agentCommitIdentity ?? null,
    runLimitMs: o.runLimitMs ?? 60 * 60_000,
    idleLimitMs: o.idleLimitMs ?? 20 * 60_000,
    controlMs: o.pollMs ?? 1000,
    log,
  };
  const running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  let stopped = false;

  let ready = false;
  const beat = () => hub.heartbeat().catch(() => {});
  beat();
  const heartbeat = setInterval(beat, 10_000);

  const tick = async () => {
    if (stopped || running.size >= (o.maxParallel ?? 2)) return;
    if (!ready) {
      try {
        const { released } = await hub.started();
        if (released) log(`released ${released} task(s) left half-done by the last run`);
        ready = true;
        // The pickers' list, from Claude Code itself; without it his choices are not checked against a list.
        void reportModels();
      } catch {
        return; // hub not up yet
      }
    }
    let task;
    try {
      task = (await hub.claim()).task;
    } catch {
      return; // hub not up yet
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
  const poll = setInterval(tick, o.pollMs ?? 1000);

  /** Tells the hub the models Claude Code offers; tried again a few times if Claude Code or the hub isn't ready. */
  const reportModels = async (tries = MODEL_LIST_TRIES) => {
    try {
      await hub.putModels(await listModels(o.env, modelsDir()));
    } catch (e) {
      log(`could not list the models: ${e instanceof Error ? e.message : e}`);
      if (tries > 1 && !stopped) setTimeout(() => void reportModels(tries - 1), MODEL_LIST_RETRY_MS).unref();
    }
  };

  // The orchestrator: one turn at a time, when he writes or something it started ends.
  const orchestrator = o.orchestrator;
  const orchAbort = new AbortController();
  let orchBusy: Promise<unknown> | null = null;
  const orchPoll = orchestrator
    ? setInterval(() => {
        if (stopped || orchBusy || !ready) return;
        orchBusy = orchestratorTick({ hub, tools: new HubClient(o.hubUrl, orchestrator.token), classifiers, env: o.env, home: orchestratorHome(home()), log }, orchAbort)
          .catch((e) => log(`orchestrator: ${e instanceof Error ? e.message : e}`))
          .finally(() => (orchBusy = null));
      }, o.pollMs ?? 1000)
    : null;

  return {
    async stop() {
      stopped = true;
      clearInterval(poll);
      clearInterval(heartbeat);
      if (orchPoll) clearInterval(orchPoll);
      orchAbort.abort();
      for (const r of running.values()) r.abort.abort();
      await Promise.all([...running.values()].map((r) => r.done));
      await orchBusy;
    },
  };
}

if (import.meta.main) {
  const config = loadConfig();
  const stub = process.argv.includes("--stub");
  const configDir = join(home(), "claude");
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  let env: Record<string, string>;
  if (stub) {
    const fake = await startFakeModel();
    console.log(`stand-in model on ${fake.url}`);
    env = sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir });
  } else {
    const keyFile = expand(config.apiKeyFile);
    if (!existsSync(keyFile)) {
      console.error(`No API key at ${keyFile}. Run with --stub, or save a Console key there (mode 600).`);
      process.exit(2);
    }
    if ((statSync(keyFile).mode & 0o077) !== 0) {
      console.error(`${keyFile} must be readable only by you (chmod 600).`);
      process.exit(2);
    }
    env = sessionEnv({ apiKey: readFileSync(keyFile, "utf8").trim(), configDir });
  }
  const r = startRunner({
    hubUrl: `http://127.0.0.1:${config.port}`,
    token: runnerToken(),
    env,
    verifierModel: config.verifierModel,
    hubPort: config.port,
    allowedDomains: config.allowedDomains,
    privatePaths: [expand(config.apiKeyFile)],
    runLimitMs: config.taskTimeLimitMin * 60_000,
    idleLimitMs: config.taskIdleLimitMin * 60_000,
    maxRounds: config.maxRounds,
    agentCommitIdentity: config.agentCommitIdentity,
    orchestrator: { token: orchestratorToken() },
    // The stand-in model plays scripted sessions: a classifier call would take one of their turns.
    classifiers: stub ? [RULES] : undefined,
  });
  console.log(`runner up (${stub ? "stand-in model" : "models picked per task"}), hub http://127.0.0.1:${config.port}`);
  const stop = async () => {
    await r.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
