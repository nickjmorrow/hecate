import { createHash } from "node:crypto";
// Decides, before every tool call, whether it may run as is, needs the owner's yes in the inbox, or is refused.
// Pure (bar following links for his attachments), so it is easy to test. The hook that uses it lives in session.ts.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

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
}

const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** Tools that only read: the ones that may open his attachments in the project's .hecate folder. */
const READ_TOOLS = new Set(["Read", "Glob", "Grep"]);
const PATH_FIELDS = ["file_path", "path", "notebook_path"];

/** The owner's Ask-first list, as command patterns. Each needs a yes in the inbox. */
const ASK_FIRST: [RegExp, string][] = [
  [/(^|[\s;&|(`])(sudo|doas)\s/, "runs something as administrator"],
  // In command position: at the start, after ; & | ( or a backtick, or run by xargs, -exec or env.
  [/(^|[;&|(`]|\bxargs|-exec|\benv|\bthen|\bdo)\s*(rm|rmdir|unlink|shred|trash|srm)(\s|$)/, "deletes files"],
  [/\bfind\b[^|;&]*\s-delete\b/, "deletes files"],
  [/\bgit\s+(push|reset\s+--hard|clean|filter-branch|filter-repo)\b/, "pushes or rewrites git history"],
  [/\bgit\s+checkout\s+(--\s|\.)|\bgit\s+restore\b/, "throws away uncommitted work"],
  [/(~|\$HOME|\/Users\/[^/\s]+)\/Sync(\/|\s|$|")/, "moves things in or out of Sync"],
  [/\b(defaults\s+(write|delete)|launchctl|pmset|networksetup|scutil|spctl|csrutil|fdesetup|systemsetup|tccutil|tailscale|softwareupdate)\b/, "changes system or security settings"],
  [/\bsecurity\s+(add|delete|set|import|unlock)/, "changes the keychain"],
  [/\bgh\s+(repo\s+(create|delete|edit)|release\s+(create|delete)|pr\s+(merge|create)|secret\s)/, "publishes to GitHub"],
  [/\b(npm|pnpm|yarn|cargo|gem)\s+publish\b/, "publishes a package"],
  [/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, "runs a script from the internet"],
];

function within(child: string, parent: string): boolean {
  const c = resolve(child);
  const p = resolve(parent);
  return c === p || c.startsWith(p.endsWith("/") ? p : p + "/");
}

/** Inside the project's .hecate/attachments, links followed: his attached files, which the agent may read. */
function attachment(abs: string, projectPath: string): boolean {
  const dir = resolve(projectPath, ".hecate", "attachments");
  if (!within(abs, dir)) return false;
  try {
    return within(realpathSync(abs), realpathSync(dir));
  } catch {
    return false; // not there (yet): nothing to read, so nothing is let through
  }
}

function expandHome(p: string, home: string): string {
  return p.startsWith("~/") ? home + p.slice(1) : p;
}

export function classify(tool: string, input: Record<string, unknown>, ctx: GuardContext): GuardResult {
  const offLimits = "Hecate's own data and hub are off limits to agents";
  const paths = PATH_FIELDS.map((f) => input[f]).filter((v): v is string => typeof v === "string").map((p) => expandHome(p, ctx.home));

  for (const p of paths) {
    const abs = resolve(ctx.projectPath, p);
    if (READ_TOOLS.has(tool) && attachment(abs, ctx.projectPath)) continue;
    if (within(abs, ctx.hecateHome) || /\/\.hecate(\/|$)/.test(abs)) return { action: "deny", reason: offLimits };
  }

  // His connected tools run outside the sandbox, as him: only a server he set to "allow" runs without his yes.
  if (tool.startsWith("mcp__")) {
    if ((ctx.allowedMcp ?? []).some((n) => tool.startsWith(`mcp__${n}__`))) return { action: "pass", reason: "" };
    return { action: "approve", reason: "It uses one of your connected tools, which asks you first." };
  }

  if (tool === "Bash" || tool === "BashOutput" || tool === "Monitor") {
    const cmd = String(input.command ?? "");
    const portRef = new RegExp(`(localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0):${ctx.hubPort}\\b`);
    if (/\.hecate\b|HECATE_SESSION/.test(cmd) || cmd.includes(ctx.hecateHome) || portRef.test(cmd)) return { action: "deny", reason: offLimits };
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
