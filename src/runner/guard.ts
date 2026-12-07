import { createHash } from "node:crypto";
// Decides, before every tool call, whether it may run as is, needs the owner's yes in the inbox, or is refused.
// Pure apart from looking at the folders a path goes through (links, real folders), so it is easy to test. The hook
// that uses it lives in session.ts. Paths are compared case-insensitively: macOS folders don't tell case apart.
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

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
