// Which questions and approvals are "risky": the ones where no answer is the usual one, so the app shows no
// button as the likely choice and nothing answers on Return. The hub decides this, once, when the item is made.
//
// It fails closed. An approval is ordinary only when it is on a short list of known-safe calls (read-only tools, a file
// edit inside the project that touches no protected path, one allowlisted program or a plain pipeline of them with
// allowlisted flags); everything else, and everything that can't be read with confidence, is risky: the last line of
// `isRisky` returns risky. The only file access is resolving paths (symlinks) at decision time.

import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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

// ---- The allowlist: data, separate from the logic below ----

/** What a program may be given: its flags (letters of short ones, whole long ones) and subcommands. */
interface Spec {
  /** Letters that may be bundled after one dash (`-la`). */
  short?: string;
  /** Digits may stand as a flag (`-20`). */
  digits?: boolean;
  /** Whole flags, with or without `=value`. */
  long?: string[];
  /** Subcommands, each with its own spec: the first word must be one of them. */
  subs?: Record<string, Spec>;
  /** Takes no arguments at all. */
  bare?: boolean;
  /** May stand after a pipe (a filter that only reads its input). */
  filter?: boolean;
  /** Flags whose next word is text, not a place (a commit message). */
  textFlags?: string[];
  /** The only words it may be given (a script name). */
  positional?: string[];
  /** At most this many words besides flags. */
  maxWords?: number;
  /** A word may not be the project's own folder (`git add .` adds everything). */
  noRoot?: boolean;
}

export const ALLOWED: Record<string, Spec> = {
  pwd: { bare: true },
  ls: { short: "laAFhRSt1rd" },
  cat: { short: "nbs", filter: true },
  head: { short: "n", digits: true, filter: true },
  tail: { short: "n", digits: true, filter: true },
  wc: { short: "lwcm", filter: true },
  echo: { short: "n" },
  diff: { short: "uNqrw", long: ["--brief", "--unified"] },
  grep: {
    short: "ivnrRlcwEFHhosqeABC",
    digits: true,
    long: ["--include", "--exclude", "--exclude-dir", "--color", "--line-number", "--ignore-case", "--recursive", "--files-with-matches", "--count", "--word-regexp", "--fixed-strings", "--with-filename", "--no-filename"],
    filter: true,
  },
  rg: {
    short: "inlwFSsuvcHhoABCgt",
    long: ["--line-number", "--ignore-case", "--files-with-matches", "--word-regexp", "--fixed-strings", "--smart-case", "--case-sensitive", "--glob", "--type", "--hidden", "--count", "--files", "--no-heading", "--color"],
    filter: true,
  },
  // find's expressions: only these (no -delete, -exec, -ok, -fprint...).
  find: { long: ["-name", "-iname", "-type", "-maxdepth", "-mindepth", "-path", "-ipath", "-not", "-print", "-prune", "-o", "-a"] },
  git: {
    subs: {
      status: { short: "sb", long: ["--short", "--branch", "--porcelain"] },
      diff: { short: "", long: ["--stat", "--name-only", "--name-status", "--cached", "--staged", "--no-color"] },
      log: { short: "n", digits: true, long: ["--oneline", "--stat", "--name-only", "--graph", "--no-color"] },
      show: { long: ["--stat", "--name-only", "--no-color"] },
      // Only named files: no -A, --all or `.` (they add whatever is lying in the folder).
      add: { short: "", noRoot: true },
      // No -a either: it commits every tracked change, unread.
      commit: { short: "m", long: ["--message", "--amend"], textFlags: ["--message"] },
    },
  },
  // `npm test`, `npm run build|lint|typecheck|test`, `swift build|test` and `tsc` stay ordinary because they are the project's
  // own check, even though package.json (what they run) is editable. Any other script, `node <file>` and `make` are not listed.
  npm: { subs: { test: {}, t: {}, run: { positional: ["build", "lint", "typecheck", "test"], maxWords: 1 } } },
  pnpm: { subs: { test: {}, t: {}, run: { positional: ["build", "lint", "typecheck", "test"], maxWords: 1 } } },
  tsc: { short: "p", long: ["--noEmit", "--project", "--pretty"] },
  swift: { subs: { build: { long: ["--configuration", "--package-path"] }, test: { long: ["--filter", "--package-path", "--configuration", "--parallel"] } } },
};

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

const KEY_NAME = /\.(?:pem|key|p12|pfx|keystore)$|^id_|^service-account.*\.json$|^\.(?:netrc|npmrc|pypirc|pgpass)$|^\.env|^(?:claude|agents)\.md$|(?:^|[._-])(?:secrets?|credentials?|tokens?|passwords?|passwd|api[_-]?keys?|private[_-]?keys?|keychains?)(?:[._-]|$)/;
const PROTECTED_DIRS = new Set([".git", ".claude", ".ssh", ".gnupg", ".aws", ".kube", ".docker"]);

/** Whether a name or a path (lower-cased inside) is one of the protected ones, even inside the project. */
function isProtected(path: string): boolean {
  return path
    .toLowerCase()
    .split(/[\\/]/)
    .some((seg) => PROTECTED_DIRS.has(seg) || KEY_NAME.test(seg));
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

/** A word of a command: checked as a place when it looks like one, and for protected names always. */
function wordOk(w: string, project: string | null): boolean {
  if (w === "-") return true;
  if (/[\\/]/.test(w) || w.includes("..") || w.startsWith(".") || w.startsWith("~")) return pathOk(w, project);
  return !isProtected(w);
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
 * A glob the hub can judge: no `..`, no protected name, and a wildcard only as `**` or `*.ext` (so no wildcard can stand for a
 * folder that is really a link out of the project, or for a hidden or protected name). `linkdi?/*` and `.e*` are not.
 */
function globOk(g: string, project: string | null): boolean {
  if (g === "" || g.split("/").includes("..") || isProtected(g)) return false;
  const simple = g.split("/").every((seg) => !/[*?[\]{}]/.test(seg) || seg === "**" || /^\*\.[A-Za-z0-9]+$/.test(seg));
  return simple && pathOk(g, project);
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

// ---- Bash ----

type Tok = { op: boolean; text: string };

/**
 * Words and operators of a shell line, or null for anything it can't read with confidence: a backtick, `$`, a backslash,
 * brackets, braces, `!`, a comment, a word starting with `~`, `<`, a lone `&`, an unclosed quote.
 */
function tokenize(s: string): Tok[] | null {
  const out: Tok[] = [];
  let cur = "";
  let has = false;
  let quoted = false;
  const push = () => {
    if (has) out.push({ op: false, text: cur });
    cur = "";
    has = false;
    quoted = false;
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return null;
      cur += s.slice(i + 1, j);
      has = quoted = true;
      i = j + 1;
    } else if (c === '"') {
      let j = i + 1;
      let body = "";
      while (j < s.length && s[j] !== '"') {
        if (/[`$\\]/.test(s[j])) return null;
        body += s[j++];
      }
      if (j >= s.length) return null;
      cur += body;
      has = quoted = true;
      i = j + 1;
    } else if (c === "\n" || c === ";") {
      push();
      out.push({ op: true, text: ";" });
      i++;
    } else if (/\s/.test(c)) {
      push();
      i++;
    } else if (c === "|") {
      push();
      const two = s[i + 1] === "|";
      out.push({ op: true, text: two ? "||" : "|" });
      i += two ? 2 : 1;
    } else if (c === "&") {
      if (s[i + 1] !== "&") return null;
      push();
      out.push({ op: true, text: "&&" });
      i += 2;
    } else if (c === ">") {
      // A leading 1 or 2 is the file number (`2>`), not a word.
      if (has && !quoted && /^[12]$/.test(cur)) {
        cur = "";
        has = false;
      } else push();
      const op = s[i + 1] === ">" ? ">>" : ">";
      i += op.length;
      if (s[i] === "&") {
        const m = /^&[12](?![\w])/.exec(s.slice(i));
        if (!m) return null;
        out.push({ op: true, text: "dup" });
        i += m[0].length;
      } else out.push({ op: true, text: op });
    } else if (/[`$\\(){}!<*?[\]~]/.test(c) || (c === "#" && !has)) {
      // Unquoted, the shell rewrites these (globs, braces, tilde, variables, history) before the program sees them: the
      // hub reads only literals it can resolve itself, so any of them makes the call unreadable, hence risky.
      return null;
    } else {
      cur += c;
      has = true;
      i++;
    }
  }
  push();
  return out;
}

/** The arguments against a spec: flags only from its table, words that are places inside the project. */
function argsOk(args: string[], spec: Spec, project: string | null): boolean {
  const known = spec.long ?? [];
  let words = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-" || !a.startsWith("-")) {
      if (!wordOk(a, project)) return false;
      if (spec.positional && !spec.positional.includes(a)) return false;
      if (spec.noRoot && project && resolve(project, a) === resolve(project)) return false; // `git add .`
      if (spec.maxWords !== undefined && ++words > spec.maxWords) return false;
      continue;
    }
    if (a.startsWith("--") || (known.includes(a) && a.length > 2)) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a : a.slice(0, eq);
      if (!known.includes(name)) return false;
      // A commit message is data, not a place (`--message=see ../x`); any other value must be a place inside.
      const text = spec.textFlags?.includes(name) === true;
      if (eq > 0 && !text && !wordOk(a.slice(eq + 1), project)) return false;
      if (eq < 0 && text) i++; // the next word is the message
      continue;
    }
    // Short flags, bundled: every letter listed (digits too where allowed).
    const letters = a.slice(1);
    if (!letters || ![...letters].every((l) => (spec.short ?? "").includes(l) || (spec.digits && /\d/.test(l)))) {
      // find's single-dash expressions are whole words in `long`.
      if (!known.includes(a)) return false;
      continue;
    }
    // A bundle ending in m takes a message (`-am "text"`).
    if (spec.textFlags && letters.endsWith("m")) i++;
  }
  return true;
}

function commandOk(argv: string[], project: string | null, afterPipe: boolean): boolean {
  const [name, ...args] = argv;
  // Own property only: "constructor" and the like are not programs.
  let spec: Spec | undefined = Object.hasOwn(ALLOWED, name) ? ALLOWED[name] : undefined;
  if (!spec || (afterPipe && !spec.filter)) return false; // `RM` is not `rm`, and neither is listed
  if (spec.bare) return args.length === 0;
  if (spec.subs) {
    const [sub, ...rest] = args;
    spec = sub !== undefined && Object.hasOwn(spec.subs, sub) ? spec.subs[sub] : undefined;
    return !!spec && argsOk(rest, spec, project);
  }
  return argsOk(args, spec, project);
}

/** One program, or a plain pipeline of them (filters after the first); nothing chained, nothing substituted. */
function bashOk(input: Record<string, unknown>, project: string | null): boolean {
  if (!keysKnown(input, ["command", "description", "timeout", "run_in_background"])) return false;
  const cmd = input.command;
  if (typeof cmd !== "string" || cmd.trim() === "" || cmd.length > MAX_FIELD) return false;
  const toks = tokenize(cmd);
  if (!toks) return false;
  let argv: string[] = [];
  let stage = 0;
  const finish = (): boolean => {
    if (argv.length === 0) return false;
    const ok = commandOk(argv, project, stage > 0);
    argv = [];
    stage++;
    return ok;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!t.op) {
      argv.push(t.text);
    } else if (t.text === ">" || t.text === ">>") {
      const target = toks[++i];
      if (!target || target.op) return false;
      if (target.text !== "/dev/null" && !pathOk(target.text, project)) return false;
    } else if (t.text === "dup") {
      // 2>&1
    } else if (t.text === "|") {
      if (!finish()) return false;
    } else {
      return false; // ;  &&  ||  (a chain is more than one call)
    }
  }
  return finish();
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
    if (tool === "bash" && bashOk(input, x.projectPath)) return false;
  }
  // Anything else: another tool (every connected one), a call that can't be read, a miss. Risky is the default.
  return true;
}
