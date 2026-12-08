// Where the owner's own credentials live in his home folder. No session shell, check, proof or git call may read or
// write them: ~/.claude.json holds MCP servers' env and headers (tokens), ~/.ssh and friends hold keys.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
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
  // Local Linux machine managers: their ssh keys and configs reach a machine that runs outside the sandbox.
  ".orbstack",
  ".colima",
  ".lima",
  // The agent-setup harness keeps the tokens its ship and merge use in this folder: no worker may read them.
  ".config/personal-agent-harness",
  // The rest of ~/.config: tools keep tokens and logins there under names no list can foresee, so a worker gets none of
  // it, git's settings and any folder named in the config's worker.configAllow aside (see configAllowPaths). The
  // named entries above stay, and are closed again after those allowances.
  ".config",
];

const CONFIG = ".config";
const lc = (s: string) => s.toLowerCase();

const realOf = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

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
 * an empty or padded name, a name that already has its own closed entry or is git's, and a name that reads as a
 * credential. Names compare in lower case (APFS ignores case). Returns the names, without repeats.
 */
export function validateConfigAllow(value: unknown, where = "worker.configAllow"): string[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be a list of folder names under ~/.config`);
  for (const n of value) {
    if (typeof n !== "string" || !n || n !== n.trim()) throw new Error(`${where}: each entry must be a plain folder name`);
    if (n === "." || n.includes("..") || n.includes("/") || n.includes("\\") || n.includes("\0") || n.startsWith("~")) throw new Error(`${where}: "${n}" must be a plain folder name under ~/.config, with no path in it`);
    if (lc(n) === "git" || NAMED_CONFIG.some((c) => lc(c) === lc(n))) throw new Error(`${where}: "${n}" is closed or open already and cannot be listed`);
    if (SECRETISH.test(n)) throw new Error(`${where}: "${n}" looks like a credential and cannot be allowed`);
  }
  const seen = new Set<string>();
  return (value as string[]).filter((n) => !seen.has(lc(n)) && !!seen.add(lc(n)));
}

/**
 * The folders under ~/.config workers may read: git's, plus each allowed name. One whose real path is not inside the
 * real ~/.config (a link out of it, or to it or above it) is left out: an allowance never opens anything but what lies in it.
 */
export function configAllowPaths(home: string = userHome(), names: string[] = extraAllowed): string[] {
  const dir = join(home, CONFIG);
  const realDir = realOf(dir);
  return ["git", ...names].map((n) => join(dir, n)).filter((p) => {
    // A link is never allowed back, even to a sibling: allowRead beats denyRead, so it would open what the sibling holds.
    if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    const r = realOf(p);
    return r === null || (realDir !== null && r.startsWith(realDir + "/"));
  });
}

/** Entries at any depth in the readable ~/.config folders whose names read as credentials, as given and by real path. */
export function allowedSecretish(home: string = userHome(), names: string[] = extraAllowed): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 8 || out.length > 5000) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (SECRETISH.test(e.name)) out.push(p, ...[realOf(p)].filter((r): r is string => !!r));
      else if (e.isDirectory()) walk(p, depth + 1);
    }
  };
  for (const d of configAllowPaths(home, names)) walk(d, 0);
  return [...new Set(out)];
}

/**
 * Every entry of ~/.config except the readable ones, by name from a directory listing (nothing is opened), as given
 * and by real path (Seatbelt matches the resolved path, so a link to somewhere else is closed there too), plus the
 * credential-named entries inside the readable ones.
 */
export function configEntriesDenied(home: string = userHome(), names: string[] = extraAllowed): string[] {
  const dir = join(home, CONFIG);
  const open = new Set(configAllowPaths(home, names).map((p) => lc(p.slice(dir.length + 1))));
  let entries: string[] = [];
  try {
    entries = readdirSync(dir).filter((n) => !open.has(lc(n)));
  } catch {
    // no ~/.config: nothing in it
  }
  const real = realOf(dir) ?? dir;
  // Where a link leads is closed too. A link to ~/.config itself or a folder above it is left out: Seatbelt resolves a
  // rule's path, so denying it would shut the home folder; what is read through such a link meets its target's own rules.
  const above = (n: string) => {
    const r = realOf(join(dir, n));
    return r !== null && (r === real || real.startsWith(r + "/"));
  };
  return [...new Set([...entries.filter((n) => !above(n)).flatMap((n) => [join(dir, n), join(real, n), ...[realOf(join(dir, n))].filter((r): r is string => !!r)]), ...allowedSecretish(home, names)])];
}

/**
 * How a worker session's sandbox is given ~/.config: the whole folder denied (read and write, so nothing new can be
 * made in it and anything new is closed), the readable folders allowed back for reading, and the credential-named
 * files in them (and git's credentials file) denied as credential files.
 */
export function configConfinement(home: string = userHome(), names: string[] = extraAllowed) {
  const dir = join(home, CONFIG);
  const allowRead = [...new Set(configAllowPaths(home, names).flatMap((p) => [p, ...[realOf(p)].filter((r): r is string => !!r)]))];
  const denyFiles = [...new Set([join(dir, "git", "credentials"), ...allowedSecretish(home, names)])];
  // An entry that is a link out of ~/.config is closed where it leads (the sandbox matches the resolved path).
  const realDir = realOf(dir);
  const linked = configEntriesDenied(home, names).filter((p) => {
    const r = realOf(p);
    return r !== null && (realDir === null || !r.startsWith(realDir + "/")) && r !== realDir;
  }).map((p) => realOf(p)!);
  return { dirs: [...new Set([dir, ...(realDir ? [realDir] : []), ...linked])], allowRead, denyFiles };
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

/**
 * Folders closed to the check, acceptance, proof and git runs wherever they lie, as Seatbelt regexes (a folder name
 * that changes per install). OrbStack's group container, "<team id>.dev.orbstack", holds the Linux machine's disk
 * image with every container's data.
 */
export const SECRET_FOLDER_PATTERNS = ["/Library/Group Containers/[^/]+\\.dev\\.orbstack(/|$)"];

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
