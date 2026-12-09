// Which questions and approvals are "risky": the ones where no answer is the usual one, so the app shows no
// button as the likely choice and nothing answers on Return. The hub decides this (the app only shows it), once, when
// the item is made. Pure: no files, no environment. When it can't tell, it says risky.

import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";

export interface RiskInput {
  kind: "question" | "approval" | "harness";
  /** An approval's tool, as the agent called it ("Bash", "Write", "mcp__kiln__fire"); null when it has none. */
  tool?: string | null;
  /** An approval's exact call: the command for Bash, "<Tool> <path>" for a file tool, "<Tool> {json}" otherwise. */
  command?: string | null;
  /** The project's folder: a path outside it is risky. Null when unknown (every path is then outside). */
  projectPath: string | null;
  /** His home folder, for `~`. */
  home?: string;
  /** The item is a ship, or asks to run landed files he hasn't seen. */
  ship?: boolean;
  unseenLanded?: boolean;
}

const SECRETS = [
  /(^|[\s/"'=_.-])\.env(\.[\w-]+)?(?=$|[\s/"'])/i, // .env, .env.local
  /(^|[\s/"'=~])\.ssh(?=$|[\s/"'])/i,
  /\.(?:pem|p12|pfx|keystore|netrc|npmrc|pypirc|gnupg)(?=$|[\s/"'])/i,
  /\bid_(?:rsa|ed25519|ecdsa|dsa)\b/i,
  /\.aws\/|\.kube\/|\.docker\/config/i,
  /(^|[\s/"'=_.-])(?:tokens?|secrets?|credentials?|passwords?|passwd|api[_-]?keys?|private[_-]?keys?|keychains?)(?=$|[\s/"'_.=-])/i,
  /\bsecurity\s+(?:find|add|delete|dump|export|import|set)-\w+/i, // the macOS keychain command
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{8,}/, // a key written in the call
];
const SUDO = /(^|[\s;&|(])sudo(?=\s|$)/;
const LAUNCH = /\blaunch(?:ctl|d)\b|LaunchAgents|LaunchDaemons/i;
const SYSTEM = /\b(?:systemsetup|scutil|networksetup|pmset|csrutil|spctl|dscl|nvram|softwareupdate|tmutil|diskutil|defaults\s+(?:write|delete|import)|sysctl)\b|System Settings|System Preferences|com\.apple\.\S*prefs/i;
/** `git` and the global options before its command (`-C dir`, `-c a=b`, `--git-dir x`, `--no-pager`). */
const GIT = String.raw`\bgit\s+(?:(?:-[cC]\s*\S+|--(?:git-dir|work-tree|namespace)\s+\S+|--[\w-]+(?:=\S+)?|-\S+)\s+)*`;
const DELETES = new RegExp(
  String.raw`(^|[\s;&|(])(?:rm|rmdir|unlink|shred|trash)(?=\s|$)|${GIT}(?:rm|clean)\b|${GIT}reset\s+(?:[^;&|]*\s)?--hard\b|\bfind\b[^;&|]*\s-delete\b`,
);
const FORCE_PUSH = new RegExp(String.raw`${GIT}push\b[^;&|]*(?:\s(?:--force(?:-with-lease)?(?:=\S+)?|-[a-zA-Z]*f[a-zA-Z]*)(?=\s|$)|\s\+\S)`);
/** A push or a publish sends work out of his hands: a ship in all but name. */
const SHIPS = new RegExp(String.raw`${GIT}push\b|\b(?:npm|yarn|pnpm|cargo|gem|twine)\s+publish\b|\bgh\s+release\s+create\b|\bhecate\s+ship\b`);
const AGENT_SETUP = /(^|[\s/"'=~])\.claude(?=$|[\s/"'])|(^|[\s/"'])(?:CLAUDE|AGENTS)\.md\b|\bsettings(?:\.local)?\.json\b|\.mcp\.json|\.cursorrules|(^|[\s/"'])(?:rules|skills|hooks)\/|\bpersonal-agent-harness\b|mac-setup\//i;
const AGENT_SETUP_TOOLS = /(^|__)(?:rule_edit|ship_it|merge_changes|memory_save|memory_update|skill_\w+|drop_change)$/i;

/** The words that follow a path-looking start: a bare `/`, `~`, or `..` at a word boundary (a URL's slashes aren't). */
const PATH_WORD = /(?:^|[\s"'=(:])((?:~|\.\.|\/)[^\s"'|;&)<>`]*)/g;

function within(path: string, folder: string): boolean {
  const f = folder.endsWith(sep) ? folder : folder + sep;
  return path === folder || path.startsWith(f);
}

/** Whether the call names a path that is not inside the project's folder. */
function outsideProject(text: string, projectPath: string | null, home: string): boolean {
  const withoutUrls = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, " ");
  for (const m of withoutUrls.matchAll(PATH_WORD)) {
    const word = m[1];
    if (word === "/dev/null" || word === "/dev/stdout" || word === "/dev/stderr") continue;
    if (word === "/" || word === "~" || word === "~/") return true;
    if (!projectPath) return true;
    if (word.startsWith("~") && !word.startsWith("~/")) return true; // ~someone
    const expanded = word.startsWith("~/") ? resolve(home, word.slice(2)) : word;
    const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(projectPath, expanded);
    if (!within(abs, resolve(projectPath))) return true;
  }
  return false;
}

export function isRisky(x: RiskInput): boolean {
  // Agent-setup items (his agent's rules and skills) are always his call.
  if (x.kind === "harness") return true;
  if (x.ship || x.unseenLanded) return true;
  if (x.kind === "question") return false;

  // An approval that names no tool or call can't be read: it is risky.
  const tool = x.tool ?? "";
  const command = x.command ?? "";
  if (!tool || !command) return true;
  if (AGENT_SETUP_TOOLS.test(tool)) return true;

  const home = x.home ?? homedir();
  return (
    SECRETS.some((r) => r.test(command)) ||
    SUDO.test(command) ||
    LAUNCH.test(command) ||
    SYSTEM.test(command) ||
    DELETES.test(command) ||
    FORCE_PUSH.test(command) ||
    SHIPS.test(command) ||
    AGENT_SETUP.test(command) ||
    outsideProject(command, x.projectPath, home)
  );
}
