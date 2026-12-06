// Hub and runner settings, kept in ~/.hecate (outside any repo). Tests point HECATE_HOME elsewhere.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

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
  /** The orchestrator's model until he picks one in the app ("auto" or a model id), and the most one of its wake-ups may spend (it counts against the monthly cap). */
  orchestratorModel: string;
  orchestratorTurnCapUsd: number;
  /**
   * Off (null) by default: a passed task is committed as the repo's own git identity, signed as the repo signs. Set
   * { name, email } to commit as a separate agent identity instead; those commits are unsigned.
   */
  agentCommitIdentity: { name: string; email: string } | null;
}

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
  orchestratorModel: "auto",
  orchestratorTurnCapUsd: 0.5,
  agentCommitIdentity: null,
};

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
  const config = { ...DEFAULTS, ...given };
  // A limit of 0, a negative one or a word would stop every task at once or never: refuse to start instead.
  for (const k of ["taskTimeLimitMin", "taskIdleLimitMin", "staleAfterHours", "maxRounds", "orchestratorTurnCapUsd"] as const) {
    if (typeof config[k] !== "number" || !(config[k] > 0)) throw new Error(`${file}: ${k} must be a number above 0`);
  }
  if (!Number.isInteger(config.maxRounds)) throw new Error(`${file}: maxRounds must be a whole number`);
  const agent = config.agentCommitIdentity;
  if (agent !== null && !(typeof agent?.name === "string" && agent.name.trim() && typeof agent?.email === "string" && agent.email.includes("@"))) {
    throw new Error(`${file}: agentCommitIdentity must be null or { "name": "…", "email": "…@…" }`);
  }
  return config;
}

// Tokens: one per device or process. The file holds only hashes; the token itself is shown once.

/** app: his devices. runner: the runner. orchestrator: the orchestrator agent's tools (no answering, no caps). */
export type Role = "app" | "runner" | "orchestrator";
interface TokenEntry {
  name: string;
  role: Role;
  sha256: string;
}

const hash = (t: string) => createHash("sha256").update(t).digest("hex");

function tokensFile(): string {
  return join(home(), "tokens.json");
}

function readTokens(): TokenEntry[] {
  const f = tokensFile();
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : [];
}

export function issueToken(name: string, role: Role): string {
  ensureHome();
  const token = randomBytes(24).toString("base64url");
  const rest = readTokens().filter((t) => t.name !== name);
  writeFileSync(tokensFile(), JSON.stringify([...rest, { name, role, sha256: hash(token) }], null, 2), { mode: 0o600 });
  return token;
}

export function roleFor(token: string | undefined): Role | null {
  if (!token) return null;
  const h = hash(token);
  return readTokens().find((t) => t.sha256 === h)?.role ?? null;
}

/** The runner's own token, kept in a mode-600 file only the runner reads. */
export function runnerToken(): string {
  return ownToken("runner", "runner-token");
}

/** The orchestrator's token, held by the runner and used only by the orchestrator's tools (in the runner itself). */
export function orchestratorToken(): string {
  return ownToken("orchestrator", "orchestrator-token");
}

function ownToken(role: "runner" | "orchestrator", file: string): string {
  const f = join(ensureHome(), file);
  if (existsSync(f)) {
    const t = readFileSync(f, "utf8").trim();
    if (roleFor(t) === role) return t; // still known to the hub; a reset token list gets a new one below
  }
  const t = issueToken(role, role);
  writeFileSync(f, t, { mode: 0o600 });
  return t;
}
