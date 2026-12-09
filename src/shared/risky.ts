// Which questions and approvals are "risky": the ones where no answer is the usual one, so the app shows no
// button as the likely choice and nothing answers on Return. The hub decides this, once, when the item is made.
//
// It fails closed. An approval is ordinary only when it is on a very short list: a read-only tool (Read, Grep, Glob), a file
// edit inside the project that touches no protected path, or a Bash command that is exactly one of a few literal strings.
// Everything else, and everything that can't be read with confidence, is risky: the last line of `isRisky` returns risky.
// The only file access is resolving paths (symlinks) at decision time.

import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { RISKY_RULES } from "./runfiles.ts";

export interface RiskInput {
  kind: "question" | "approval" | "harness";
  /** An approval's tool, as the agent called it ("Bash", "Write", "mcp__kiln__fire"); null when it has none. */
  tool?: string | null;
  /** The call's input (see `forRisk`); for Bash alone, `command` may stand in for it. */
  input?: Record<string, unknown> | null;
  command?: string | null;
  /** The call was cut short (a long string, an unchecked field): it can't be judged. */
  truncated?: boolean;
  /** The project's folder. Null when unknown: then every path is outside. */
  projectPath: string | null;
  /** The item is a ship, or asks to run landed files he hasn't seen. */
  ship?: boolean;
  unseenLanded?: boolean;
}

/** The longest string of a call the hub is shown whole. */
export const MAX_FIELD = 2000;
/** Fields of a file tool that carry content, not places: never checked, so never cut. */
const CONTENT_FIELDS = new Set(["content", "old_string", "new_string", "edits", "new_source"]);

// ---- Bash: every command is risky except these exact strings ----

/**
 * The only Bash commands that are ordinary: whole-string matches, bare, no arguments (surrounding whitespace is trimmed,
 * nothing else is normalised). Data, so it can grow on purpose; a command not here is risky, whatever it looks like.
 */
export const ORDINARY_BASH: readonly string[] = ["git status", "git diff", "git log"];

// ---- The runner's view of a call ----

/** A tool's input as the runner sends it for judging: long strings cut (and the call flagged), content fields dropped. */
export function forRisk(tool: string, input: Record<string, unknown>): { input: Record<string, unknown>; truncated: boolean } {
  let truncated = false;
  const out: Record<string, unknown> = {};
  const fileTool = EDIT_KEYS[tool.toLowerCase()] !== undefined;
  for (const [k, v] of Object.entries(input)) {
    if (fileTool && CONTENT_FIELDS.has(k)) {
      out[k] = null;
    } else if (typeof v === "string") {
      if (v.length > MAX_FIELD) truncated = true;
      out[k] = v.slice(0, MAX_FIELD);
    } else if (v === null || typeof v === "number" || typeof v === "boolean") {
      out[k] = v;
    } else {
      // An array or object we can't read here: kept as its text, cut.
      const text = JSON.stringify(v) ?? "";
      if (text.length > MAX_FIELD) truncated = true;
      out[k] = text.slice(0, MAX_FIELD);
    }
  }
  return { input: out, truncated };
}

// ---- Paths ----

/** Keys and secrets by name. */
const KEY_NAME = /\.(?:pem|key|p12|pfx|keystore)$|^id_|^service-account.*\.json$|^\.(?:netrc|npmrc|pypirc|pgpass)$|(?:^|\.)env(?:\.|$)|^\.env|^(?:claude|agents)\.md$|(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|passwd|api[_-]?keys?|private[_-]?keys?|keychains?)(?:[._-]|$)/;
const PROTECTED_DIRS = new Set([".git", ".claude", ".ssh", ".gnupg", ".aws", ".kube", ".docker"]);

/**
 * Every file that commands run, so editing one is never ordinary (an edit there is a command later). This is its own list
 * here, not the runner's `RUN_FILES` (src/runner/check.ts): that list is the check's narrower one (what the project's check
 * runs), lives in the runner with its sandbox imports, and lacks lockfiles, CI, hooks, shell scripts and build config.
 */
const RUN_DIRS = new Set(["scripts", "bin", ".github", ".gitlab", ".husky", ".githooks", ".circleci", ".buildkite"]);
const RUN_NAME = new RegExp(
  [
    // manifests and lockfiles
    "^(?:package\\.json|package-lock\\.json|npm-shrinkwrap\\.json|pnpm-lock\\.yaml|pnpm-workspace\\.yaml|yarn\\.lock|package\\.swift|package\\.resolved|cargo\\.toml|cargo\\.lock|pyproject\\.toml|poetry\\.lock|setup\\.cfg|setup\\.py|tox\\.ini|pytest\\.ini|gemfile|gemfile\\.lock|go\\.mod|go\\.sum|requirements.*\\.txt|build\\.gradle.*|pom\\.xml)$",
    // scripts and make
    "\\.(?:sh|bash|zsh|command|ps1|bat|cmd)$",
    "^(?:makefile|gnumakefile|justfile)$|\\.mk$",
    // build and tool config
    "^tsconfig.*\\.json$",
    "^(?:vite|vitest|webpack|rollup|babel|eslint|jest|karma|playwright|cypress|prettier|postcss|tailwind|next|svelte)\\.config\\.",
    "^vitest\\.workspace\\.|^karma\\.conf\\.|^conftest\\.py$",
    "^\\.(?:babelrc|eslintrc|mocharc|nycrc|prettierrc)",
    "\\.(?:xcodeproj|xcworkspace|xcconfig|pbxproj)$",
    "^(?:dockerfile.*|docker-compose.*\\.ya?ml|compose\\.ya?ml)$|\\.dockerfile$",
    // CI, git config
    "^\\.gitlab-ci\\.ya?ml$|^\\.travis\\.ya?ml$|^azure-pipelines\\.ya?ml$|^jenkinsfile$",
    "^\\.gitattributes$|^\\.gitmodules$",
  ].join("|"),
);

/** Whether a name or a path (lower-cased inside) is one of the protected ones, even inside the project. */
export function isProtected(path: string, dots = true): boolean {
  const segs = path.toLowerCase().split(/[\\/]/);
  // Any component that begins with "." (a dotfile or dot-directory anywhere in the path) is protected: no list of them.
  if (dots && segs.some((s) => s.startsWith(".") && s !== "." && s !== "..")) return true;
  // The hub's own list of files that run as him (shared with the ship code), then the names above.
  if (RISKY_RULES.some(([re]) => re.test(path.replaceAll("\\", "/")))) return true;
  return segs.some((seg) => PROTECTED_DIRS.has(seg) || RUN_DIRS.has(seg) || KEY_NAME.test(seg) || RUN_NAME.test(seg));
}

function within(path: string, folder: string): boolean {
  const f = folder.endsWith(sep) ? folder : folder + sep;
  return path === folder || path.startsWith(f);
}

/** The real place of a path: its nearest existing parent resolved through links, the rest put back as written. */
function realish(p: string): string {
  let cur = p;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(cur), ...[...rest].reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return p;
      rest.push(basename(cur));
      cur = parent;
    }
  }
}

/** A place that is inside the project once normalised and resolved through links, uses no variable or `~`, and is not protected. */
function pathOk(p: string, project: string | null): boolean {
  if (!project || p === "" || /[$`\0]/.test(p) || p.startsWith("~")) return false;
  const root = resolve(project);
  const abs = isAbsolute(p) ? resolve(p) : resolve(root, p);
  const realRoot = realish(root);
  const real = realish(abs);
  if (!within(abs, root) || !within(real, realRoot)) return false;
  return !isProtected(relative(root, abs)) && !isProtected(relative(realRoot, real));
}

// ---- Tools with a known shape ----

const READ_KEYS: Record<string, string[]> = {
  read: ["file_path", "offset", "limit", "pages"],
  grep: ["pattern", "path", "glob", "type", "output_mode", "head_limit", "offset", "multiline", "-i", "-n", "-a", "-b", "-c", "context"],
  glob: ["pattern", "path"],
};
const EDIT_KEYS: Record<string, string[]> = {
  edit: ["file_path", "old_string", "new_string", "replace_all"],
  write: ["file_path", "content"],
  multiedit: ["file_path", "edits"],
  notebookedit: ["notebook_path", "new_source", "cell_id", "cell_type", "edit_mode"],
};
const PLACE_FIELDS = ["file_path", "notebook_path", "path", "glob"];

function keysKnown(input: Record<string, unknown>, known: string[]): boolean {
  return Object.keys(input).every((k) => known.includes(k.toLowerCase()));
}

/** A field of the input by name, whatever the case of its key (the same way `keysKnown` reads them). */
function field(input: Record<string, unknown>, name: string): unknown {
  const key = Object.keys(input).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : input[key];
}

/**
 * A glob the hub can judge: no `..`, no protected name (a `*` read as nothing or as a letter: `*.env` is `.env`), and a
 * wildcard only as `**` or `*.ext` (so no wildcard can stand for a folder that is really a link out of the project, or for
 * a hidden or protected name). `linkdi?/*` and `.e*` are not.
 */
function globOk(g: string, project: string | null): boolean {
  if (g === "" || g.split("/").includes("..")) return false;
  if (isProtected(g) || isProtected(g.replaceAll("*", ""), false) || isProtected(g.replaceAll("*", "x"))) return false;
  const simple = g.split("/").every((seg) => !/[*?[\]{}]/.test(seg) || seg === "**" || /^\*\.[A-Za-z0-9]+$/.test(seg));
  return simple && pathOk(g.replaceAll("*", "x"), project);
}

function readOk(tool: string, input: Record<string, unknown>, project: string | null): boolean {
  if (!keysKnown(input, READ_KEYS[tool])) return false;
  for (const f of PLACE_FIELDS) {
    const v = field(input, f);
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") return false;
    if (!(f === "glob" ? globOk(v, project) : pathOk(v, project))) return false;
  }
  // A Glob's pattern is a place with wildcards in it.
  const pattern = field(input, "pattern");
  if (tool === "glob" && (typeof pattern !== "string" || !globOk(pattern, project))) return false;
  if (tool === "read" && typeof field(input, "file_path") !== "string") return false;
  return true;
}

function editOk(tool: string, input: Record<string, unknown>, project: string | null): boolean {
  if (!keysKnown(input, EDIT_KEYS[tool])) return false;
  const place = field(input, tool === "notebookedit" ? "notebook_path" : "file_path");
  return typeof place === "string" && pathOk(place, project);
}

// ---- The decision ----

export function isRisky(x: RiskInput): boolean {
  // Agent-setup items (his agent's rules and skills) are always his call.
  if (x.kind === "harness") return true;
  if (x.ship || x.unseenLanded) return true;
  if (x.kind === "question") return false;

  const tool = (x.tool ?? "").toLowerCase();
  const input = x.input ?? (tool === "bash" && typeof x.command === "string" ? { command: x.command } : null);
  if (tool && input && !x.truncated) {
    if (Object.hasOwn(READ_KEYS, tool) && readOk(tool, input, x.projectPath)) return false;
    if (Object.hasOwn(EDIT_KEYS, tool) && editOk(tool, input, x.projectPath)) return false;
    // Bash: the key `command` (and an optional text `description`, nothing else: not timeout, not run_in_background), the
    // whole string one of the literals.
    if (tool === "bash" && Object.keys(input).every((k) => k === "command" || (k === "description" && (input[k] === null || typeof input[k] === "string"))) && typeof input.command === "string" && ORDINARY_BASH.includes(input.command.trim())) return false;
  }
  // Anything else: another tool (every connected one), a call that can't be read, a miss. Risky is the default.
  return true;
}
