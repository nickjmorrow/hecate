import { createHash } from "node:crypto";
// Decides, before every tool call, whether it may run as is, needs the owner's yes in the inbox, or is refused.
// Pure apart from looking at the folders a path goes through (links, real folders), so it is easy to test. The hook
// that uses it lives in session.ts. Paths are compared case-insensitively: macOS folders don't tell case apart.
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { LEGACY_REVIEW_NAME as REVIEW_DIR } from "../legacy.ts";

export type GuardAction = "pass" | "approve" | "deny";
export interface GuardResult {
  action: GuardAction;
  reason: string;
}

export interface GuardContext {
  projectPath: string;
  hecateHome: string; // the hub's data and tokens
  hubPort: number;
  home: string;
  /** His MCP servers this project runs in "allow" mode; any other mcp__ tool asks him first. */
  allowedMcp?: string[];
  /** The session's config folder when his setup is copied there: its SETUP_READABLE folders may be read. */
  setupDir?: string | null;
}

/** The folders of his copied setup an agent may read (a skill's own reference files, say). */
export const SETUP_READABLE = ["skills", "imports", "rules"];

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** Tools that only read: the ones that may open his attachments in the project's .hecate folder. */
const READ_TOOLS = new Set(["Read", "Glob", "Grep"]);
const PATH_FIELDS = ["file_path", "path", "notebook_path"];

/**
 * `git` and any global options before its command (`git -C dir`, `-c a=b`, `--git-dir x`, `--work-tree=x`), so
 * `git -C . push` is read as a push.
 */
const GIT = String.raw`\bgit(?:\s+(?:-[cC]\s*\S+|--(?:git-dir|work-tree|namespace|exec-path|config-env)\s+\S+|-\S+))*\s+`;

const NO_HARNESS_MERGE = "Shipping or merging his agent-setup changes is his alone to do; no agent may";
/** The same refusal when no harness script is named outright: the command has a character or form that could hide one. */
const NO_HARNESS_MERGE_UNSURE =
  "Refused: this command has a character or form that could hide the name of his agent-setup ship or merge scripts " +
  "(`[`, `*`, `?` or `{` in a word, `$'…'`, a backslash at a line end, or chaining beside such a name), so Hecate can't be sure it isn't one, and no agent may run those. " +
  "If it is a Python or shell snippet, write it to a file in the project and run that file; for a glob, spell out the file names.";
/** The harness's ship and merge tools, on any connected server (`mcp__<server>__ship_it`), or called bare. */
const MERGE_TOOLS = /(^|__)(ship_it|merge_changes)$/i;
/**
 * Anything that names the harness's ship, merge or batch tools: the scripts, their modules, and the MCP tools. Naming one is
 * enough; the verb isn't matched, so quoting, flags and variants don't matter.
 */
const HARNESS_NAMES = new RegExp(`ship\\.py|changes\\.py|batch\\.py|ship_it|merge_changes|ops\\.ship|ops\\.changes|ops\\.${REVIEW_DIR}\\.batch`, "i");
/**
 * The programs allowed to read a harness script, and the only options each takes (an explicit list, not a list of bad ones):
 * single letters, which may be bundled (every letter must be listed; digits too where `digits` is set, for `-5` or `-n20`), and
 * whole long options. A word starting with `-` that isn't on the list is refused: bundles, abbreviations (`--open=`) and the rest.
 */
const READ_OPTIONS: Record<string, { letters: string; long: string[]; digits?: boolean }> = {
  cat: { letters: "nbs", long: [] },
  head: { letters: "n", long: [], digits: true },
  tail: { letters: "n", long: [], digits: true },
  grep: { letters: "nirRlwvHhFEsocABC", long: ["--line-number", "--ignore-case", "--recursive", "--files-with-matches", "--word-regexp", "--fixed-strings", "--with-filename", "--no-filename", "--count", "--only-matching"], digits: true },
  rg: { letters: "nilwvFsS", long: ["--line-number", "--ignore-case", "--files-with-matches", "--word-regexp", "--fixed-strings", "--smart-case", "--case-sensitive"] },
  ls: { letters: "lahR1tr", long: [] },
  wc: { letters: "lwcm", long: [] },
  file: { letters: "b", long: [] },
  stat: { letters: "", long: [] },
  diff: { letters: "uqrwb", long: ["--brief", "--unified"] },
};
/** git: only these subcommands, straight after `git` (no option before them, such as -c or --exec-path), and these options. */
const GIT_SUBCOMMANDS = new Set(["log", "diff", "show", "blame", "status"]);
const GIT_OPTIONS = { letters: "pn", long: ["--oneline", "--stat", "--shortstat", "--numstat", "--follow", "--patch", "--no-patch", "--no-color", "--name-only", "--name-status", "--abbrev-commit", "--graph", "--decorate", "--short", "--branch", "--grep"], digits: true };
/** The names a path part (or a module) may have, and the full paths, that a glob in a word could expand to. */
const HARNESS_PARTS = ["ops", REVIEW_DIR, "ship.py", "changes.py", "batch.py", "ops.ship", "ops.changes", `ops.${REVIEW_DIR}.batch`, `${REVIEW_DIR}.batch`];
const HARNESS_PATHS = ["ops/ship.py", "ops/changes.py", `ops/${REVIEW_DIR}/batch.py`, `${REVIEW_DIR}/batch.py`];
/** The only characters a word may hold once a harness name is in the command (and, as a file argument, glob characters). */
const PLAIN_WORD = /^[A-Za-z0-9._/:@^=,+-]+$/;
const GLOB_WORD = /^[A-Za-z0-9._/:@^=,+*?[\]{}!-]+$/;
const GLOB_CHARS = /[*?[\]{}]/;
/** A glob, as a regular expression: `*` and `?` stay inside a path part, `[…]` is a class, `{a,b}` alternatives. */
function globRegex(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else if (c === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) out += "\\{";
      else {
        out += `(?:${glob.slice(i + 1, end).split(",").map((a) => a.replace(/[.+^$()|\\[\]{}*?]/g, "\\$&")).join("|")})`;
        i = end;
      }
    } else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) out += "\\[";
      else {
        const body = glob.slice(i + 1, end).replace(/^!/, "^").replace(/[\\[\]]/g, "\\$&");
        out += `[${body}]`;
        i = end;
      }
    } else out += c.replace(/[.+^$()|\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}
/**
 * Whether a word with a glob in it could expand to a harness script: one of its path parts (with a letter or dot of its own, so
 * a bare `*` doesn't count) matches a harness name read as a glob, or the whole word matches a harness path. A pattern too odd
 * to read counts as naming one.
 */
function globCouldNameHarness(word: string): boolean {
  if (!GLOB_CHARS.test(word)) return false;
  try {
    for (const part of word.split("/")) {
      if (!/[A-Za-z.]/.test(part)) continue; // only wildcards: matches anything, so says nothing
      const re = globRegex(part);
      if (HARNESS_PARTS.some((n) => re.test(n))) return true;
    }
    const whole = globRegex(word);
    return HARNESS_PATHS.some((p) => whole.test(p));
  } catch {
    return true;
  }
}
/** Anything that can run or chain a command: substitution, backticks, process substitution, pipes, lists, redirects, line breaks. */
const CHAINING = /\$\(|`|<\(|>\(|[|;&<>\n\r]/;
/** Whether every option among `args` is on the list. Everything after `--` is an operand. */
function optionsListed(args: string[], allowed: { letters: string; long: string[]; digits?: boolean }): boolean {
  for (const a of args) {
    if (a === "--") return true;
    if (!a.startsWith("-")) continue;
    if (a.startsWith("--")) {
      if (!allowed.long.includes(a)) return false;
    } else if (a.length < 2 || ![...a.slice(1)].every((c) => allowed.letters.includes(c) || (allowed.digits === true && /\d/.test(c)))) {
      return false;
    }
  }
  return true;
}
/**
 * Whether a command line names a harness ship, merge or batch tool and isn't a plain read of one: default-deny. The one
 * exception is a single call of a short read-only program (or git log, diff, show, blame or status) with no chaining, no
 * quotes and only options from that program's explicit list. A harmless read that doesn't fit (`grep -e x ops/ship.py`,
 * `cat a | head`, `git grep`) is refused too; that is accepted.
 */
export function runsHarnessMerge(cmd: string): boolean {
  // Syntax first, for every command, before any name is looked for: bash joins a backslash-newline (`ops/sh\<newline>ip.py`)
  // and reads `$'…'` and `$"…"` (ANSI-C escapes and all) as text with no `$`, so a name can hide in either.
  // (Only where part of a harness name is in the text, joined as bash would: other commands use both everyday.)
  const joined = cmd.replace(/\\\r?\n|\\\r/g, "");
  if (new RegExp(`ops|${REVIEW_DIR}|ship|changes|batch`, "i").test(joined)) {
    if (/\\[\r\n]/.test(cmd)) return true;
    if (/\$['"]/.test(cmd)) return true;
  }
  // The name is looked for with quotes and backslashes taken out (`sh''ip.py`, `ship\.py` still say ship.py), or in a word whose
  // glob could expand to one (`[o]ps/[s]hip.py`, `o?s/?hip.py`, `{s,}hip.py`).
  const line = cmd;
  const bare = line.replace(/['"\\]/g, "");
  if (!HARNESS_NAMES.test(bare) && !bare.split(/\s+/).some(globCouldNameHarness)) return false;
  if (CHAINING.test(line)) return true;
  // Every word is plain characters only: no quote, backslash, `$`, brace, glob, `~`, backtick, or leading `+`. The one
  // exception is a file argument of a read program that has a glob in it and starts with a plain character (`batch*`,
  // `docs/*.md`): not the program word, not an option, and not a leading wildcard, which could match a file named like an option.
  const words = line.trim().split(/\s+/);
  const wordOk = (w: string, i: number) =>
    !w.startsWith("+") && (PLAIN_WORD.test(w) || (i > 0 && GLOB_CHARS.test(w) && GLOB_WORD.test(w) && !GLOB_CHARS.test(w[0]!) && !w.startsWith("-") && !w.startsWith("!")));
  if (!words.every(wordOk)) return true;
  const program = words[0] ?? "";
  if (program === "git") return !(GIT_SUBCOMMANDS.has(words[1] ?? "") && optionsListed(words.slice(2), GIT_OPTIONS));
  const allowed = Object.hasOwn(READ_OPTIONS, program) ? READ_OPTIONS[program] : undefined;
  return !(allowed && optionsListed(words.slice(1), allowed));
}
// This is defence in depth, best effort: a text match can't see through variables or a script that builds the name. The
// security boundary is the device-signed decision, checked by the review service's hub and the GitHub check; see the README.

/** The owner's Ask-first list, as command patterns. Each needs a yes in the inbox. */
const ASK_FIRST: [RegExp, string][] = [
  [/(^|[\s;&|(`])(sudo|doas)\s/, "runs something as administrator"],
  // In command position: at the start, after ; & | ( or a backtick, or run by xargs, -exec or env.
  [/(^|[;&|(`]|\bxargs|-exec|\benv|\bthen|\bdo)\s*(rm|rmdir|unlink|shred|trash|srm)(\s|$)/, "deletes files"],
  [/\bfind\b[^|;&]*\s-delete\b/, "deletes files"],
  [new RegExp(`${GIT}(push|reset\\s+--hard|clean|filter-branch|filter-repo)\\b`), "pushes or rewrites git history"],
  [new RegExp(`${GIT}checkout\\s+(--\\s|\\.)|${GIT}restore\\b`), "throws away uncommitted work"],
  [/(~|\$HOME|\/Users\/[^/\s]+)\/Sync(\/|\s|$|")/, "moves things in or out of Sync"],
  [/\b(defaults\s+(write|delete)|launchctl|pmset|networksetup|scutil|spctl|csrutil|fdesetup|systemsetup|tccutil|tailscale|softwareupdate)\b/, "changes system or security settings"],
  [/\bsecurity\s+(add|delete|set|import|unlock)/, "changes the keychain"],
  [/\bgh\s+(repo\s+(create|delete|edit)|release\s+(create|delete)|pr\s+(merge|create)|secret\s)/, "publishes to GitHub"],
  [/\b(npm|pnpm|yarn|cargo|gem)\s+publish\b/, "publishes a package"],
  [/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, "runs a script from the internet"],
];

export function within(child: string, parent: string): boolean {
  const c = resolve(child).toLowerCase();
  const p = resolve(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith("/") ? p : p + "/");
}

/** The path with every link followed, as far as it exists (a file not yet made: its folder's real path). */
function realish(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const up = dirname(p);
    return up === p ? p : join(realish(up), basename(p));
  }
}

/**
 * True when `abs` is inside `parent`/`sub…`, where `parent` is a folder the agent can't change (the project root, or
 * Hecate's config folder) and each folder in `sub` is a real folder, not a link: a folder swapped for a link to
 * somewhere else is refused. The file itself may be a link only if it stays inside.
 */
export function insideReal(abs: string, parent: string, sub: string[]): boolean {
  if (!within(abs, join(parent, ...sub))) return false;
  try {
    let dir = realpathSync(parent);
    for (const part of sub) {
      dir = join(dir, part);
      if (!lstatSync(dir).isDirectory()) return false; // a link (or a file) in a folder's place
    }
    return within(realpathSync(abs), dir);
  } catch {
    return false; // not there (yet): nothing to read, so nothing is let through
  }
}

/** A path naming Hecate's own folder, in any case. */
const HECATE_DIR = /\/\.hecate(\/|$)/i;

/**
 * Whether a command plainly names a `.hecate` folder: quotes and backslashes taken out, any case, and globs or
 * variables (`.h*cate`, `.he${x}cate`) that could expand to it. A first line only: text can always be built another
 * way (`d=.he; ${d}cate`, `$'\x2e…'`), so the sandbox, which can't write there, is the boundary.
 */
export function namesHecate(cmd: string): boolean {
  const plain = cmd.replace(/["'\\`]/g, "").toLowerCase();
  if (plain.includes(".hecate")) return true;
  for (const word of plain.split(/[\s;&|()<>=:]+/)) {
    for (const part of word.split("/")) {
      // A pattern with no letter of the name in it (`.*`, `.??*`) is everyday use, not aimed at Hecate's folder; the
      // folder holds only his attachments, and the file tools check those folders are real.
      if (!part.startsWith(".") || !/[*?[{$]/.test(part) || !/[hecat]/.test(part.replace(/\$\{[^}]*\}|\$\w+/g, ""))) continue;
      const re = part
        .replace(/\$\{[^}]*\}|\$\w+|\$/g, "\u0000")
        .replace(/[.+^()|\\]/g, "\\$&")
        .replace(/\{([^}]*)\}/g, (_, alts: string) => `(${alts.split(",").join("|")})`)
        .replace(/\*|\u0000/g, ".*")
        .replace(/\?/g, ".");
      try {
        if (new RegExp(`^${re}$`).test(".hecate")) return true;
      } catch {
        return true; // a pattern too odd to read: treated as naming it
      }
    }
  }
  return false;
}

/**
 * The command (quotes and backslashes out, lower case) with paths into his copied skills, imports and rules taken out,
 * so a skill's own script or reference file can be named from Bash. A path that climbs (`..`), or holds a variable,
 * substitution or glob (`.?` expands to `..`) stays, and is refused as before; the sandbox only lets them be read.
 */
function withoutSetupPaths(cmd: string, setupDir: string | null | undefined): string {
  let plain = cmd.replace(/["'\\]/g, "").toLowerCase();
  if (!setupDir) return plain;
  const dirs = SETUP_READABLE.flatMap((d) => [join(setupDir, d), join(realish(setupDir), d)]);
  for (const d of new Set(dirs.map((x) => x.toLowerCase()))) {
    const re = new RegExp(`${d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[/\\s;&|()<>]|$)(?![^\\s;&|()<>]*(\\.\\.|[$\`?*[{]))`, "g");
    plain = plain.replace(re, "<setup>");
  }
  return plain;
}

function expandHome(p: string, home: string): string {
  return p.startsWith("~/") ? home + p.slice(1) : p;
}

export function classify(tool: string, input: Record<string, unknown>, ctx: GuardContext): GuardResult {
  const offLimits = "Hecate's own data and hub are off limits to agents";
  const paths = PATH_FIELDS.map((f) => input[f]).filter((v): v is string => typeof v === "string").map((p) => expandHome(p, ctx.home));

  for (const p of paths) {
    const abs = resolve(ctx.projectPath, p);
    // A Glob or Grep pattern that climbs out (`../../*`) gets no exception.
    const climbs = [input.pattern, input.glob].some((g) => typeof g === "string" && /(^|\/)\.\.(\/|$)/.test(g));
    if (READ_TOOLS.has(tool) && !climbs) {
      // His attached files in the project, and his copied skills, imports and rules: read-only, real folders only.
      if (insideReal(abs, ctx.projectPath, [".hecate", "attachments"])) continue;
      if (ctx.setupDir && SETUP_READABLE.some((d) => insideReal(abs, ctx.setupDir!, [d]))) continue;
    }
    const real = realish(abs);
    if (within(abs, ctx.hecateHome) || within(real, ctx.hecateHome) || within(real, realish(ctx.hecateHome)) || HECATE_DIR.test(abs) || HECATE_DIR.test(real)) {
      return { action: "deny", reason: offLimits };
    }
  }

  // His connected tools run outside the sandbox, as him: only a server he set to "allow" runs without his yes. The
  // server is read exactly from the name (server names never hold "__" or start or end with "_", so the split is
  // the only one; a tool part starting with "_" could be a server "a_"'s, and asks).
  // Nothing an agent runs may ship or merge his harness changes: those two tools are refused on any server, however it is
  // named and whatever he allowed, as are the commands that do the same (the harness's own hook asks him instead).
  if (MERGE_TOOLS.test(tool)) return { action: "deny", reason: NO_HARNESS_MERGE };

  if (tool.startsWith("mcp__")) {
    const server = tool.slice("mcp__".length).split("__")[0];
    const rest = tool.slice(`mcp__${server}__`.length);
    if ((ctx.allowedMcp ?? []).includes(server) && rest && !rest.startsWith("_")) return { action: "pass", reason: "" };
    return { action: "approve", reason: "It uses one of your connected tools, which asks you first." };
  }

  if (tool === "Bash" || tool === "BashOutput" || tool === "Monitor") {
    const cmd = String(input.command ?? "");
    const portRef = new RegExp(`(localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0):${ctx.hubPort}\\b`);
    // `git clean -e .hecate` (what a worker is told to use) names it only to leave it alone: taken out of that
    // command alone, never from another command on the line.
    const rest = withoutSetupPaths(cmd, ctx.setupDir)
      .split(/(\|\||&&|[;&|\n])/)
      .map((seg) => (new RegExp(`^\\s*${GIT}clean\\b`).test(seg) ? seg.replace(/(\s-e\s*|\s--exclude[= ])\/?\.hecate\/?(?=\s|$)/g, " ") : seg))
      .join("");
    if (namesHecate(rest) || /HECATE_SESSION/i.test(cmd) || rest.includes(ctx.hecateHome.toLowerCase()) || portRef.test(cmd)) return { action: "deny", reason: offLimits };
    if (runsHarnessMerge(cmd)) return { action: "deny", reason: HARNESS_NAMES.test(cmd.replace(/['"\\]/g, "")) ? NO_HARNESS_MERGE : NO_HARNESS_MERGE_UNSURE };
    for (const [re, why] of ASK_FIRST) if (re.test(cmd)) return { action: "approve", reason: `This command ${why}.` };
    return { action: "pass", reason: "" };
  }

  if (EDIT_TOOLS.has(tool)) {
    for (const p of paths) {
      const abs = resolve(ctx.projectPath, p);
      if (!within(abs, ctx.projectPath)) return { action: "approve", reason: "It writes outside this project's folder." };
      if (/(^|\/)Sync(\/|$)/.test(abs) && within(abs, ctx.home + "/Sync")) return { action: "approve", reason: "It writes into Sync." };
    }
  }
  return { action: "pass", reason: "" };
}

/**
 * The identity of one exact call, for a grant: the tool and its whole input (sorted keys), less the free-text
 * description a model rewords from one try to the next.
 */
export function callHash(tool: string, input: Record<string, unknown>): string {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as any)[k])])) : v;
  const { description: _ignored, ...rest } = input;
  return createHash("sha256").update(JSON.stringify([tool, canonical(rest)])).digest("hex");
}

/** A one-line title and the exact call, for an approval card. */
export function describeCall(tool: string, input: Record<string, unknown>): { title: string; command: string } {
  if (tool === "Bash") {
    const d = typeof input.description === "string" && input.description ? input.description : "Run a command";
    return { title: d, command: String(input.command ?? "") };
  }
  const p = PATH_FIELDS.map((f) => input[f]).find((v) => typeof v === "string");
  if (p) return { title: `${tool} ${p}`, command: `${tool} ${p}` };
  return { title: `Use ${tool}`, command: `${tool} ${JSON.stringify(input).slice(0, 400)}` };
}

export const APPROVAL_OPTIONS = [
  { label: "Allow", text: "Let this one call run." },
  { label: "Deny", text: "Refuse it; the agent carries on without it." },
];
/** An approval is never granted by default. */
export const APPROVAL_DEFAULT = "Deny";
