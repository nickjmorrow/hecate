// Where the owner's own credentials live in his home folder. No session shell, check, proof or git call may read or
// write them: ~/.claude.json holds MCP servers' env and headers (tokens), ~/.ssh and friends hold keys.
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
];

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
