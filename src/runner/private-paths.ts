// Where the owner's own credentials live in his home folder. No session shell, check, proof or git call may read or
// write them: ~/.claude.json holds MCP servers' env and headers (tokens), ~/.ssh and friends hold keys.
import { readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SECRETISH } from "./setup-sync.ts";

/** Paths under the home folder that hold logins, keys or tokens, as names relative to it. */
export const HOME_SECRETS = [
  ".claude.json",
  ".claude",
  ".ssh",
  ".aws",
  ".config/gh",
  ".netrc",
  ".gnupg",
  "Library/Keychains",
  ".zshrc.local",
  ".npmrc",
  ".pypirc",
  ".docker/config.json",
  // Shell startup files (they export tokens), git, cloud and package credentials, cookies and browser profiles.
  ".zshrc",
  ".zprofile",
  ".zshenv",
  ".git-credentials",
  ".config/git/credentials",
  ".kube",
  ".config/gcloud",
  ".azure",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".gem/credentials",
  "Library/Cookies",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Firefox",
  "Library/Safari",
  "Library/Application Support/Arc",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Microsoft Edge",
  // More shell startup files (bash, login, direnv): they export tokens too.
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".zlogin",
  ".envrc",
  // The agent-setup harness keeps the tokens its ship and merge use in this folder: no worker may read them.
  ".config/personal-agent-harness",
  // The rest of ~/.config: tools keep tokens and logins there under names no list can foresee, so a worker gets none of
  // it, git's settings and any folder named in the config's worker.configAllow aside (see configAllowPaths). The
  // named entries above stay, and are closed again after those allowances.
  ".config",
];

const CONFIG = ".config";

/** The folder names under ~/.config that workers may read (git's settings, plus worker.configAllow); see setConfigAllow. */
let extraAllowed: string[] = [];

/** Sets the folders under ~/.config (plain names, already validated) that workers may read besides git's. */
export function setConfigAllow(names: string[]): void {
  extraAllowed = [...new Set(names)];
}

export const configAllow = (): string[] => extraAllowed;

/** The names under ~/.config that are always closed, even if listed: the named entries of HOME_SECRETS. */
const NAMED_CONFIG = HOME_SECRETS.filter((p) => p.startsWith(`${CONFIG}/`)).map((p) => p.split("/")[1]);

/**
 * Checks worker.configAllow: plain folder names under ~/.config. Refuses a path (`/`, `\`, `..`, an absolute path), `.`,
 * an empty or padded name, a name that already has its own closed entry, and a name that reads as a credential.
 * Returns the names, without repeats.
 */
export function validateConfigAllow(value: unknown, where = "worker.configAllow"): string[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be a list of folder names under ~/.config`);
  for (const n of value) {
    if (typeof n !== "string" || !n || n !== n.trim()) throw new Error(`${where}: each entry must be a plain folder name`);
    if (n === "." || n.includes("..") || n.includes("/") || n.includes("\\") || n.includes("\0") || n.startsWith("~")) throw new Error(`${where}: "${n}" must be a plain folder name under ~/.config, with no path in it`);
    if (n === "git" || NAMED_CONFIG.includes(n)) throw new Error(`${where}: "${n}" is closed or open already and cannot be listed`);
    if (SECRETISH.test(n)) throw new Error(`${where}: "${n}" looks like a credential and cannot be allowed`);
  }
  return [...new Set(value as string[])];
}

/** The folders under ~/.config workers may read: git's, plus each allowed name. */
export function configAllowPaths(home: string = userHome(), names: string[] = extraAllowed): string[] {
  return [join(home, CONFIG, "git"), ...names.map((n) => join(home, CONFIG, n))];
}

/** Entries (one level down) of the readable ~/.config folders whose names read as credentials: closed even in them. */
export function allowedSecretish(home: string = userHome(), names: string[] = extraAllowed): string[] {
  return configAllowPaths(home, names).flatMap((d) => {
    try {
      return readdirSync(d).filter((n) => SECRETISH.test(n)).map((n) => join(d, n));
    } catch {
      return [];
    }
  });
}

/**
 * For a sandbox that cannot allow a subfolder back inside a denied folder: every entry of ~/.config except the
 * readable ones, by name from a directory listing (nothing is opened), as given and by real path, plus the
 * credential-named entries inside the readable ones. Read again at each session start, so a tool installed since the
 * runner started is closed too.
 */
export function configEntriesDenied(home: string = userHome(), names: string[] = extraAllowed): string[] {
  const dir = join(home, CONFIG);
  const open = new Set(configAllowPaths(home, names).map((p) => p.slice(dir.length + 1)));
  let entries: string[] = [];
  try {
    entries = readdirSync(dir).filter((n) => !open.has(n));
  } catch {
    // no ~/.config: nothing in it
  }
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // as given
  }
  return [...new Set([...entries.flatMap((n) => [join(dir, n), join(real, n)]), ...allowedSecretish(home, names)])];
}

/**
 * The home folder sessions and checks are confined around. HECATE_USER_HOME replaces it, so a test can point every
 * home-relative rule at a stand-in folder and never touch the real one.
 */
export function userHome(): string {
  return process.env.HECATE_USER_HOME || homedir();
}

/** The private paths under `home` (default: the user home), in the order of HOME_SECRETS. */
export function homePrivatePaths(home: string = userHome()): string[] {
  return HOME_SECRETS.map((p) => join(home, p));
}

/**
 * Names that start with this are closed too, whatever follows: ~/.claude.json.backup, .claude.json.bak-<date>,
 * .claude.json~ and the like hold the same MCP tokens as the file itself.
 */
export const HOME_SECRET_PREFIXES = [".claude.json"];

/** The prefix rules for `home`, as absolute path prefixes (for a Seatbelt regex). */
export function homePrivatePrefixes(home: string = userHome()): string[] {
  return HOME_SECRET_PREFIXES.map((p) => join(home, p));
}

/** The files in `home` that exist now and match a prefix rule, other than the fixed paths (for a sandbox with no patterns). */
export function homeSecretMatches(home: string = userHome()): string[] {
  const fixed = new Set(homePrivatePaths(home));
  try {
    return readdirSync(home)
      .filter((n) => HOME_SECRET_PREFIXES.some((p) => n.startsWith(p)))
      .map((n) => join(home, n))
      .filter((p) => !fixed.has(p));
  } catch {
    return [];
  }
}
