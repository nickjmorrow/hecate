// Where the owner's own credentials live in his home folder. No session shell, check, proof or git call may read or
// write them: ~/.claude.json holds MCP servers' env and headers (tokens), ~/.ssh and friends hold keys.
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
