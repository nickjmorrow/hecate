// Hub and runner settings, kept in ~/.hecate (outside any repo). Tests point HECATE_HOME elsewhere.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Config {
  port: number;
  /** Hard cap on estimated spend per calendar month (UTC), all projects together. */
  monthlyCapUsd: number;
  /** Hard cap per task, worker and verifier together. */
  perTaskCapUsd: number;
  /** Private file (mode 600) holding the Anthropic Console API key. Never in a repo. */
  apiKeyFile: string;
  model: string;
  verifierModel: string;
  /** Hosts agent sessions' shell commands may reach. Everything else, the hub included, is refused by the sandbox. */
  allowedDomains: string[];
  /** His projects folder: each folder in it is listed with its Claude Code sessions. */
  projectsDir: string;
}

export const DEFAULTS: Config = {
  port: 8803,
  monthlyCapUsd: 25,
  perTaskCapUsd: 2,
  apiKeyFile: "~/.hecate/anthropic-api-key",
  model: "claude-sonnet-5-5",
  verifierModel: "claude-sonnet-5-5",
  allowedDomains: ["registry.npmjs.org"],
  projectsDir: "~/Projects",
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
  return { ...DEFAULTS, ...given };
}

// Tokens: one per device or process. The file holds only hashes; the token itself is shown once.

export type Role = "app" | "runner";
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
  const f = join(ensureHome(), "runner-token");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  const t = issueToken("runner", "runner");
  writeFileSync(f, t, { mode: 0o600 });
  return t;
}
