// The project's own check, run so the worker it judges cannot reach past it. Two guards:
//  1. It runs in the OS sandbox (Seatbelt, through sandbox-exec), like the agent's own commands: it may write only
//     inside the project and a fresh temp folder, cannot read or write Hecate's private paths, reaches no network
//     except localhost (never the hub's port), and gets no API key in its environment. A script the worker planted
//     in the project runs with these limits, not the owner's, and nothing it starts outlives the check.
//  2. The files that define the check are read before the worker starts. Any change to the files that decide what
//     runs (package.json, scripts/, test-runner config, the script the command names) is reported; test files may
//     gain lines but not lose or change them, and added lines that skip or end tests early are reported too. He
//     then decides whether the check still counts. This is a tripwire, not a proof: a determined worker can still
//     write a test that passes trivially, which is what the reviewer is for.
import { execFileSync, spawn } from "node:child_process";
import type { CommitIdentity } from "../shared/types.ts";
import { ownsCover } from "../shared/owns.ts";
import { createHash } from "node:crypto";
import { existsSync, globSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, matchesGlob, normalize } from "node:path";
import { allowedSecretish, configAllow, configEntriesDenied, configAllowPaths, homePrivatePaths, homePrivatePrefixes, userHome } from "./private-paths.ts";
import { serviceRules } from "./sandboxrules.ts";

/** Files that decide what the check runs: any change to them counts. Matched relative to the project folder. */
export const RUN_FILES = [
  "**/package.json",
  ".npmrc",
  "tsconfig*.json",
  "**/{vite,vitest,babel,jest,karma,playwright,cypress}.config.*",
  "**/vitest.workspace.*",
  "**/.babelrc*",
  "**/karma.conf.*",
  ".mocharc*",
  ".nycrc*",
  "Makefile",
  "justfile",
  "pyproject.toml",
  "setup.cfg",
  "tox.ini",
  "pytest.ini",
  "**/conftest.py",
  "Package.swift",
  "Cargo.toml",
  "go.mod",
  "Gemfile",
  "build.gradle*",
  "scripts/**",
  "scripts/**/.*",
];
/** Test files: they may gain lines (new tests), not lose or change them. */
export const TEST_FILES = [
  "**/test/**",
  "**/tests/**",
  "**/Tests/**",
  "**/__tests__/**",
  "**/spec/**",
  "**/e2e/**",
  "**/cypress/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/*_test.*",
  "**/test_*.py",
];
/** Added test lines that would make the tests pass without testing: an early exit (however spelled), a skip, a dead branch. Not every form can be caught. */
const NEUTRALISES =
  /\b(process\.exit|process\.abort|sys\.exit|os\._exit|os\.abort|os\.Exit)\b|^\s*exit\b|\.(skip|only|todo)\b|\b(xit|xdescribe|xtest)\s*\(|pytest\.mark\.(skip|xfail)|unittest\.skip|@(Skip|Disabled|Ignore)\b|\bif\s*\(?\s*(false|0|False)\s*\)?\s*[:{]|process\s*\[\s*["'`]exit["'`]\s*\]|\{[^}]*\bexit\b[^}]*\}\s*=\s*process\b|\bexit\s*\(|\bquit\s*\(|\braise\s+SystemExit\b|process::exit|\bflag\.Set\s*\(\s*["'`]test\.|\bSkip(?:f|Now)?\s*\(|\{\s*skip\s*:|\bskip\s*:\s*(?:true|["'`])/;
const SKIP = ["node_modules", ".git", ".build", ".venv", "DerivedData"];
export const CHECK_TIMEOUT_MS = 15 * 60_000;
const ENV_KEPT = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG"];

export interface CheckFiles {
  run: Map<string, string>;
  tests: Map<string, string>;
}

const OUTSIDE = "(outside the project)";
const NOT_A_FILE = "(not a file)";

/**
 * What a check file holds. A symlink is its link text (git stores exactly that) and, after a NUL, what the file it points to
 * holds (a placeholder when that is outside the project, missing or not a file): a link retargeted, or its target edited,
 * differs; an unchanged link equals the baseline built the same way from git (readCheckFilesAt).
 */
function textOf(projectPath: string, rel: string): string {
  const p = join(projectPath, rel);
  if (!lstatSync(p).isSymbolicLink()) return readFileSync(p, "utf8");
  const target = readlinkSync(p);
  let body: string;
  const lexical = normalize(join(dirname(rel), target));
  if (isAbsolute(target) || lexical === ".." || lexical.startsWith("../")) return `${target}\0${OUTSIDE}`;
  try {
    const real = realpathSync(p);
    const root = realpathSync(projectPath);
    body = real === root || real.startsWith(root + "/") ? readFileSync(p, "utf8") : OUTSIDE;
  } catch {
    body = NOT_A_FILE;
  }
  return `${target}\0${body}`;
}

function read(projectPath: string, patterns: string[]): Map<string, string> {
  const files = new Map<string, string>();
  const paths = globSync(patterns, {
    cwd: projectPath,
    exclude: (p: string | { name: string }) => SKIP.includes(typeof p === "string" ? p.split("/").pop()! : p.name),
  });
  for (const rel of paths) {
    try {
      files.set(rel, textOf(projectPath, rel));
    } catch {
      // a folder, or unreadable: not a file to compare
    }
  }
  return files;
}

/** Words of the check command that name a file in the project ("./ci.sh", "tools/check"): what it runs. */
function namedFiles(projectPath: string, command: string): string[] {
  return command
    .split(/[\s;&|()<>'"]+/)
    .filter((w) => w && !w.startsWith("-") && !w.startsWith("/") && !w.includes(".."))
    .map((w) => normalize(w))
    .filter((w) => {
      try {
        return statSync(join(projectPath, w)).isFile();
      } catch {
        return false;
      }
    });
}

/** The check's files and their text, read before the worker runs. */
export function readCheckFiles(projectPath: string, command: string): CheckFiles {
  const run = read(projectPath, RUN_FILES);
  for (const rel of namedFiles(projectPath, command)) if (!run.has(rel)) run.set(rel, textOf(projectPath, rel));
  const tests = read(projectPath, TEST_FILES);
  for (const rel of run.keys()) tests.delete(rel);
  return { run, tests };
}

/**
 * The check files as the given commits hold them, never the working tree: a later commit's files win over an earlier one's
 * (a chat's recorded commit, then his tip a catch-up brought in). What an earlier failed turn left uncommitted in the
 * folder is then not part of the baseline.
 *
 * It fails closed. When git can't say (a listing or a blob that fails or hits the size limit, a bad commit id), the
 * baseline says so and the check files are reported as changed, so he is asked; the working tree is never the fallback
 * here, because that is the very text a worker may have just edited. The working tree is the baseline only where there
 * is no recorded commit at all (his own folder, an Undo), and the caller reads it then.
 */
export const UNREADABLE = "\0hecate: the earlier text of this file could not be read";
export const BASELINE_UNKNOWN = "(the check files as they were)";

export const unknownBaseline = (): CheckFiles => ({ run: new Map([[BASELINE_UNKNOWN, UNREADABLE]]), tests: new Map() });

export async function readCheckFilesAt(s: { privatePaths: string[]; hubPort: number }, projectPath: string, commits: string[], command: string): Promise<CheckFiles> {
  const unknown = unknownBaseline;
  const git = gitIn(s, projectPath);
  const all = new Map<string, string>();
  const words = command.split(/[\s;&|()<>'"]+/).filter((w) => w && !w.startsWith("-") && !w.startsWith("/") && !w.includes("..")).map((w) => normalize(w));
  for (const commit of commits) {
    if (!/^[0-9a-f]{7,64}$/.test(commit)) return unknown();
    const listed = await git(["ls-tree", "-r", "-z", commit], 32 << 20);
    if (!listed.ok) return unknown();
    const tree = new Map<string, string>(); // path -> mode
    for (const e of listed.stdout.split("\0")) {
      const m = e.match(/^(\d{6}) \w+ [0-9a-f]+\t(.+)$/s);
      if (m) tree.set(m[2], m[1]);
    }
    const show = async (rel: string) => {
      const b = await git(["show", `${commit}:${rel}`], 8 << 20);
      return b.ok ? b.stdout : null;
    };
    for (const [rel, mode] of tree) {
      if (rel.split("/").some((seg) => SKIP.includes(seg))) continue;
      const wanted = RUN_FILES.some((g) => matchesGlob(rel, g)) || TEST_FILES.some((g) => matchesGlob(rel, g)) || words.includes(rel);
      if (!wanted) continue;
      let text = await show(rel);
      // A blob that can't be shown whole is kept as unreadable (never dropped, which would make it a "new file"): the
      // file counts as changed whatever it holds now.
      if (text !== null && mode === "120000") {
        // A symlink: its link text and what it points to in this commit (links followed), as textOf reads the working tree.
        let target = text;
        let at = rel;
        let body: string | null = NOT_A_FILE;
        for (let hops = 0; ; hops++) {
          const next = normalize(join(dirname(at), target));
          if (isAbsolute(target) || next === ".." || next.startsWith("../")) {
            body = OUTSIDE;
            break;
          }
          const m = tree.get(next);
          if (m === undefined || hops > 8) break;
          const content = await show(next);
          if (content === null) {
            body = null;
            break;
          }
          if (m === "120000") {
            target = content;
            at = next;
            continue;
          }
          body = content;
          break;
        }
        text = body === null ? null : `${text}\0${body}`;
      }
      all.set(rel, text ?? UNREADABLE);
    }
  }
  const run = new Map<string, string>();
  for (const [rel, text] of all) if (RUN_FILES.some((g) => matchesGlob(rel, g)) || words.includes(rel)) run.set(rel, text);
  const tests = new Map<string, string>();
  for (const [rel, text] of all) if (!run.has(rel) && TEST_FILES.some((g) => matchesGlob(rel, g))) tests.set(rel, text);
  return { run, tests };
}

/**
 * The check files a task starts from. In a chat's clone: Hecate's recorded commit (HEAD was pinned to it), never the working
 * tree, whatever a failed turn left there; a HEAD git couldn't read is an unknown start, which asks him. In his own folder
 * (or with no recorded commit) the working tree is the baseline, his edits included.
 */
export async function baselineFiles(s: { privatePaths: string[]; hubPort: number }, path: string, start: StartPoint, inClone: boolean, command: string): Promise<CheckFiles> {
  if (inClone && start.unreadable) return unknownBaseline();
  if (inClone && start.commit) return readCheckFilesAt(s, path, [start.commit], command);
  return readCheckFiles(path, command);
}

/** Lines of `now` that are not part of `old`, if `old` survives in it whole and in order; null if it does not. */
function insertedLines(old: string, now: string): string[] | null {
  const was = old.split("\n");
  const is = now.split("\n");
  const added: string[] = [];
  let i = 0;
  for (const line of is) {
    if (i < was.length && line === was[i]) i++;
    else added.push(line);
  }
  return i === was.length ? added : null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** package.json fields that change nothing a check runs. Any other change to a package.json counts. */
const INERT_PACKAGE_FIELDS = new Set(["name", "version", "description", "keywords", "author", "contributors", "license", "homepage", "repository", "bugs", "funding", "private"]);

const WORKSPACE_SELECTOR = /(?:^|\s)(?:-w\b|-ws\b|--workspaces?\b|--filter\b|-F\b|--scope\b|--include-dependencies\b)|\byarn\s+workspaces?\b|\blerna\b|\bnx\b|\bturbo\b/;

/** A JSON value with its keys sorted, so two spellings of one value compare equal. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([k, x]) => [k, canonical(x)]));
  return v;
}

/** What a package.json says apart from its inert fields; null when it can't be read as an object. */
function packageCore(text: string, inert: Set<string>): string | null {
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    return JSON.stringify(canonical(Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !inert.has(k)))));
  } catch {
    return null;
  }
}

/** Whether a package.json (absent before: `old` is "{}") changed in anything but the inert fields; one that can't be read counts as changed. */
function packageChanged(old: string, now: string, command = ""): boolean {
  // `name` is what a workspace selector (-w, --workspace, pnpm --filter, yarn workspace, lerna --scope) picks by, so when
  // the check command selects a workspace a rename changes what runs.
  const inert = WORKSPACE_SELECTOR.test(command) ? new Set([...INERT_PACKAGE_FIELDS].filter((f) => f !== "name")) : INERT_PACKAGE_FIELDS;
  const a = packageCore(old, inert);
  const b = packageCore(now, inert);
  return a === null || b === null || a !== b;
}

/** The build manifest each tool's check reads. */
const MANIFESTS: [RegExp, RegExp][] = [
  [/\bswift\b|\bxcodebuild\b/, /^Package\.swift$/],
  [/\bcargo\b/, /^Cargo\.toml$/],
  [/\bgo\b/, /^go\.mod$/],
  [/\b(?:bundle|rake|rspec)\b/, /^Gemfile$/],
  [/\bgradle\w*\b/, /^build\.gradle/],
];

/** Why a new file that matches RUN_FILES can change what the check runs, or null when it can't. */
function newRunFileWhy(rel: string, text: string, command: string): string | null {
  const base = rel.split("/").pop()!;
  if (base === "package.json") return packageChanged("{}", text, command) ? "it decides what npm runs (scripts, test config, dependencies)" : null;
  if (/^(conftest\.py|pytest\.ini|\.mocharc.*|\.nycrc.*|\.babelrc.*|karma\.conf\..*|vitest\.workspace\..*)$/.test(base) || /^(jest|vitest|vite|babel|playwright|cypress|karma)\.config\./.test(base)) return "it is test-runner config";
  if (/^(pyproject\.toml|setup\.cfg|tox\.ini)$/.test(base) && /pytest/.test(text)) return "it configures pytest";
  if (/^(Makefile|justfile)$/.test(base) && /\b(make|just)\b/.test(command)) return "the check runs it";
  if (/^\.npmrc$/.test(base)) return "it decides how npm runs";
  if (MANIFESTS.some(([tool, file]) => tool.test(command) && file.test(base))) return "it is the manifest of the tool the check runs";
  return null;
}

/** Check files the worker deleted, changed, or (for tests) cut, reworded or added a skip or early exit to. */
/**
 * Where a check file first differs from how it was, in a few words for the agent putting it back: the line number and
 * what was there, or that only the final line break went. Null when nothing differs.
 */
export function whatChanged(old: string, now: string): string | null {
  if (old === now) return null;
  if (old === `${now}\n`) return "it no longer ends with a line break; add the final newline back";
  const a = old.split("\n");
  const b = now.split("\n");
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const was = i < a.length ? JSON.stringify(a[i].slice(0, 120)) : "the end of the file";
  return `line ${i + 1} first differs: it was ${was}`;
}

/** For each test file that differs from how it was, where (whatChanged), read as weakenedCheckFiles reads them. */
export function checkFileHints(before: CheckFiles, projectPath: string): string[] {
  return [...before.tests].flatMap(([rel, old]) => {
    let now: string | null = null;
    try {
      now = textOf(projectPath, rel);
    } catch {
      return [];
    }
    const w = now === null ? null : whatChanged(old, now);
    return w ? [`${rel}: ${w}`] : [];
  });
}

export function weakenedCheckFiles(before: CheckFiles, projectPath: string, command = ""): string[] {
  const found: string[] = [];
  // The baseline could not be read from git (see readCheckFilesAt): nothing can be compared, so he is asked.
  if (before.run.has(BASELINE_UNKNOWN)) return ["the check files as they were before this turn could not be read, so none can be compared"];
  const current = (rel: string) => {
    try {
      return textOf(projectPath, rel);
    } catch {
      found.push(`${rel} (deleted)`);
      return null;
    }
  };
  for (const [rel, old] of before.run) {
    const now = current(rel);
    if (now === null) continue;
    // A check file that is a link to something outside the project (an absolute path, or ../): what it runs can't be compared
    // (git doesn't hold it and the worker may change it), so he is asked whenever one is there, changed or not.
    if (now.endsWith(`\0${OUTSIDE}`)) {
      found.push(`${rel} (a link to a file outside the project; it decides what the check runs)`);
      continue;
    }
    if (now === old) continue;
    // A package.json that changed only in its inert fields (version, description, ...) runs the same; any other change
    // counts, whichever script the check uses, because the scripts, test config and dependencies all feed it.
    if (rel.split("/").pop() === "package.json" && !packageChanged(old, now, command)) continue;
    found.push(`${rel} (changed; it decides what the check runs)`);
  }
  // Files that weren't there before. A new file is asked about only when it can change what the project's check command
  // runs: a file the command names, test-runner config (conftest.py, pytest and jest-like config, .mocharc), the build
  // manifest of the tool the command runs, a Makefile when it runs make, a package.json defining the script it runs. A new
  // helper script the command doesn't name, a tsconfig and the like are not. A new test file is read line by line, as lines
  // added to an old one are (an early exit, a skip), and a Go TestMain, which decides how the tests run, is flagged.
  const nowRun = read(projectPath, RUN_FILES);
  const newRun = [...nowRun.keys()].filter((rel) => !before.run.has(rel));
  // Only a script the command runs counts: a path it merely names (a file it tests for, an output) is the work itself.
  const named = namedFiles(projectPath, command).filter((f) => /\.(sh|bash|zsh|py|js|mjs|cjs|ts|mts|rb|pl|php|mk)$/i.test(f));
  for (const rel of newRun) {
    const why = named.includes(rel) ? "the check command runs it" : newRunFileWhy(rel, nowRun.get(rel)!, command);
    if (why) found.push(`${rel} (new; ${why})`);
  }
  for (const rel of named) {
    if (!before.run.has(rel) && !nowRun.has(rel)) found.push(`${rel} (new; the check command runs it)`);
  }
  for (const [rel, text] of read(projectPath, TEST_FILES)) {
    if (before.tests.has(rel) || before.run.has(rel) || newRun.includes(rel)) continue;
    const suspect = text.split("\n").filter((l) => NEUTRALISES.test(l)).length;
    if (suspect) found.push(`${rel} (new; ${plural(suspect, "line")} that could skip or end the tests early)`);
    else if (/\bfunc\s+TestMain\s*\(/.test(text)) found.push(`${rel} (new; a TestMain decides how the tests run)`);
  }
  for (const [rel, old] of before.tests) {
    const now = current(rel);
    if (now === null || now === old) continue;
    const added = insertedLines(old, now);
    if (added === null) found.push(`${rel} (existing lines changed or removed)`);
    else {
      const suspect = added.filter((l) => NEUTRALISES.test(l)).length;
      if (suspect) found.push(`${rel} (${plural(suspect, "added line")} that could skip or end the tests early)`);
    }
  }
  return found;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
const quote = (p: string) => JSON.stringify(p);

/** The Seatbelt profile for one check run. Later rules win. */
export function checkProfile(x: { projectPath: string; tmp: string; privatePaths: string[]; privatePrefixes?: string[]; readAllow?: string[]; hubPort: number }): string {
  const privatePaths = [...new Set(x.privatePaths.flatMap((p) => [p, real(p)]))];
  // Folders read again inside a denied one (git's settings in ~/.config). Later rules win, so the private paths that
  // lie in them are denied once more after the allowance.
  const readAllow = [...new Set((x.readAllow ?? []).flatMap((p) => [p, real(p)]))];
  const inside = (p: string) => readAllow.some((a) => p === a || p.startsWith(a + "/"));
  const prefixDenies = [...new Set((x.privatePrefixes ?? []).flatMap((p) => [p, real(dirname(p)) + "/" + basename(p)]))].map((p) => `(deny file-read* file-write* (regex #"^${p.replace(/[^A-Za-z0-9_/-]/g, "\\$&")}"))`);
  return [
    "(version 1)",
    "(allow default)",
    "(deny network-outbound)",
    '(allow network-outbound (remote ip "localhost:*"))',
    `(allow network-outbound (remote unix-socket (subpath ${quote(real(x.tmp))})))`,
    `(deny network-outbound (remote ip "localhost:${x.hubPort}"))`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${quote(real(x.projectPath))}) (subpath ${quote(real(x.tmp))}) (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    // The project's .hecate (his attachments): readable, never written, so test code a worker added can't plant or
    // swap files there.
    ...[...new Set([join(x.projectPath, ".hecate"), join(real(x.projectPath), ".hecate")])].map((p) => `(deny file-write* (subpath ${quote(p)}))`),
    ...privatePaths.map((p) => `(deny file-read* file-write* (subpath ${quote(p)}))`),
    // Anything whose name starts with one of these (backups of ~/.claude.json), including files made later.
    ...prefixDenies,
    ...readAllow.map((p) => `(allow file-read* (subpath ${quote(p)}))`),
    ...privatePaths.filter(inside).map((p) => `(deny file-read* file-write* (subpath ${quote(p)}))`),
    // The prefix rules once more, after the allowances.
    ...prefixDenies,
    serviceRules(), // no service outside the sandbox that could run something for it (sandboxrules.ts)
  ].join("\n");
}

export interface Sandboxed {
  projectPath: string;
  privatePaths: string[];
  hubPort: number;
  signal?: AbortSignal;
  /**
   * The home folder the run is confined around and gets as HOME (default: this process's). Its credential files
   * (~/.claude.json, ~/.ssh, ...) are always denied, whatever `privatePaths` holds. For tests: a fake home.
   */
  home?: string;
  /** Folders under ~/.config readable besides git's (default: the config's worker.configAllow). For tests. */
  configAllow?: string[];
}

/**
 * Runs a program in the project under the sandbox, with a short environment and a fresh temp folder. It gets its
 * own process group, killed when it exits, so nothing it started in the background keeps running.
 */
export async function sandboxedExec(
  argv: string[],
  x: Sandboxed & { timeoutMs: number; maxBuffer: number; env?: Record<string, string>; collectShots?: (dir: string) => Promise<void>; sweep?: boolean },
): Promise<{ ok: boolean; code: number | null; out: string; stdout: string; truncated: boolean }> {
  const tmp = mkdtempSync(join(tmpdir(), "hecate-check-"));
  // Screenshots: an empty folder in the writable temp area, named in HECATE_SHOTS and read before the area is removed.
  const shots = x.collectShots ? join(tmp, "shots") : null;
  if (shots) mkdirSync(shots);
  const env: Record<string, string> = { TMPDIR: tmp, HECATE_SESSION: "1", ...x.env, ...(shots ? { HECATE_SHOTS: shots } : {}) };
  // A HOME passed in (x.home, or x.env) is kept: only what was not given is taken from this process.
  if (x.home) env.HOME = x.home;
  for (const k of ENV_KEPT) if (!env[k] && process.env[k]) env[k] = process.env[k]!;
  const homes = [...new Set([x.home, env.HOME, userHome()].filter((h): h is string => !!h))];
  const allow = x.configAllow ?? configAllow();
  const profile = checkProfile({ projectPath: x.projectPath, tmp, readAllow: homes.flatMap((h) => configAllowPaths(h, allow)), privatePaths: [...x.privatePaths, ...homes.flatMap((h) => [...homePrivatePaths(h), ...allowedSecretish(h, allow), ...configEntriesDenied(h, allow)])], privatePrefixes: homes.flatMap((h) => homePrivatePrefixes(h)), hubPort: x.hubPort });
  const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, ...argv], { cwd: x.projectPath, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const killGroup = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // already gone
    }
  };
  let stdout = "";
  let out = "";
  // Output past maxBuffer is dropped; `truncated` says so, because what was kept is then not the whole of it.
  let truncated = false;
  const take = (chunk: Buffer, isOut: boolean) => {
    if (out.length > x.maxBuffer) {
      truncated = true;
      return;
    }
    const s = chunk.toString();
    out += s;
    if (isOut) stdout += s;
    if (out.length > x.maxBuffer) truncated = true;
  };
  child.stdout.on("data", (c) => take(c, true));
  child.stderr.on("data", (c) => take(c, false));
  const timer = setTimeout(killGroup, x.timeoutMs);
  x.signal?.addEventListener("abort", killGroup, { once: true });
  if (x.signal?.aborted) killGroup();
  try {
    const code = await new Promise<number | null>((resolve) => {
      child.on("error", () => resolve(null));
      child.on("exit", (c) => {
        killGroup(); // its background children, before they can do anything more
        resolve(c);
      });
    });
    if (shots) await x.collectShots!(shots).catch(() => undefined);
    return { ok: code === 0, code, out, stdout, truncated };
  } finally {
    clearTimeout(timer);
    x.signal?.removeEventListener("abort", killGroup);
    if (x.sweep) killEscapees([x.projectPath, tmp]);
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Defence in depth only: a process the run started that left its process group (setsid) survives the group kill.
 * Any process of this user whose working folder lies in the run's folders is killed (found with lsof, no sudo). One
 * that moved its working folder elsewhere isn't found; what lands never depends on this (a chat's turn is judged on a
 * fresh checkout of a commit Hecate froze first).
 */
export function killEscapees(dirs: string[]): number {
  const roots = [...new Set(dirs.flatMap((d) => [d, real(d)]))];
  let listing: string;
  try {
    listing = execFileSync("/usr/sbin/lsof", ["-n", "-P", "-w", "-d", "cwd", "-a", "-u", String(process.getuid?.() ?? ""), "-F", "pn"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 << 20 });
  } catch (e) {
    listing = String((e as { stdout?: string }).stdout ?? "");
  }
  let pid = 0;
  let killed = 0;
  for (const l of listing.split("\n")) {
    if (l.startsWith("p")) pid = Number(l.slice(1));
    else if (l.startsWith("n") && pid && pid !== process.pid) {
      const cwd = l.slice(1);
      if (roots.some((r) => cwd === r || cwd.startsWith(r + "/"))) {
        try {
          process.kill(pid, "SIGKILL");
          killed++;
        } catch {
          // gone already
        }
      }
    }
  }
  return killed;
}

export { SWIFT_MARKERS, isSwiftMarker, notRunReason, notRunText, splitCheck } from "./splitcheck.ts";

/** What his OK for a chat whose check couldn't fully run is bound to: exactly this commit, as the turn that held it judged it. */
export const unrunDigest = (commit: string, task: string) => `unrun:${commit}:${task}`;

export interface CheckRun {
  ok: boolean;
  /** The output's tail. */
  text: string;
  /** How long the command ran, in milliseconds. */
  ms?: number;
}

/**
 * The project's check command, in the sandbox. `sweep`: the folder is a judged copy only this run works in, so any
 * process still working in it afterwards is the run's escapee and is killed (never in his own folder, where his own
 * shells and servers work, nor in a clone, where the agent's session works).
 */
export async function runCheck(x: Sandboxed & { command: string; sweep?: boolean }): Promise<CheckRun> {
  const t0 = Date.now();
  const r = await sandboxedExec(["/bin/sh", "-c", x.command], { ...x, timeoutMs: CHECK_TIMEOUT_MS, maxBuffer: 16 << 20 });
  const ms = Date.now() - t0;
  if (r.ok) return { ok: true, text: r.out.trim().split("\n").slice(-5).join("\n"), ms };
  const tail = r.out.trim().split("\n").slice(-15).join("\n");
  return { ok: false, text: `The project's check (${x.command}) failed${r.code !== null ? ` with exit ${r.code}` : ""}:\n${tail}`, ms };
}

/** Git settings a repo's own config cannot override into running code. Filter drivers are blanked by name below. */
export const SAFE_GIT = [
  "-c", "core.fsmonitor=false",
  "-c", "core.pager=cat",
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.attributesFile=/dev/null",
  "-c", "diff.external=",
  "-c", "log.showSignature=false",
  // What a commit holds is read from the objects themselves: never from replace refs, the commit-graph or the
  // multi-pack index, caches an agent can write in its copy's .git (alternates, grafts and shallow: assertOwnGit).
  "-c", "core.commitGraph=false",
  "-c", "core.multiPackIndex=false",
  "--no-replace-objects",
  "--no-pager",
]; // prettier-ignore
/** Only the repo's own config: no system or global file; replace refs off whatever the config says. */
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1" };

/**
 * What the worker changed, for the reviewer. Git runs in the sandbox with the repo's hooks, pager, fsmonitor,
 * external diff, textconv and filter drivers turned off, because the worker could have written any of them into
 * .git/config.
 */
export async function gitSummary(s: { privatePaths: string[]; hubPort: number }, path: string): Promise<string> {
  const git = (args: string[], maxBuffer: number) =>
    sandboxedExec(["/usr/bin/git", ...SAFE_GIT, ...args], { projectPath: path, privatePaths: s.privatePaths, hubPort: s.hubPort, timeoutMs: 60_000, maxBuffer, env: GIT_ENV });
  if (!existsSync(join(path, ".git"))) return "(not a git repository: read the files the brief names)";
  const blank = await blankFilters(git);
  const status = await git([...blank, "status", "--short"], 1 << 20);
  if (!status.ok) return "(not a git repository: read the files the brief names)";
  const diff = await git([...blank, "diff", "--no-ext-diff", "--no-textconv", "HEAD"], 8 << 20);
  const log = await git(["log", "--no-show-signature", "--oneline", "-5"], 1 << 20);
  return `git status --short:\n${status.stdout || "(clean)"}\n\nrecent commits:\n${log.stdout}\n\ngit diff HEAD (cut at 20,000 characters):\n${diff.stdout.slice(0, 20_000)}`;
}

/**
 * What the verifier of a chat's turn is shown about git: the commit Hecate froze against the turn's start, read in a
 * judged checkout Hecate made before anything ran in it (never the chat's clone).
 */
export async function commitSummary(s: { privatePaths: string[]; hubPort: number }, dir: string, base: string, commit: string | null): Promise<string> {
  if (!commit) return "The turn changed no files (Hecate made no commit).";
  const git = gitIn(s, dir);
  const names = await git(["diff", "--name-status", "--no-renames", base, commit], 1 << 20);
  const log = await git(["log", "--no-show-signature", "--oneline", "-5", commit], 1 << 20);
  const diff = await git(["diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, commit], 8 << 20);
  if (!names.ok || !diff.ok) return "(git couldn't read the turn's commit)";
  return `The turn's commit ${commit.slice(0, 12)} against where it started (${base.slice(0, 12)}):\n${names.stdout || "(no files)"}\n\nrecent commits:\n${log.stdout}\n\ngit diff (cut at 20,000 characters):\n${diff.stdout.slice(0, 20_000)}`;
}

/** `-c` settings that turn off every filter driver the repo's config names (a filter runs code on add and diff). */
export async function blankFilters(git: (args: string[], maxBuffer: number) => Promise<{ stdout: string }>): Promise<string[]> {
  const filters = (await git(["config", "--get-regexp", "^filter\\."], 1 << 20)).stdout
    .split("\n")
    .map((l) => l.split(/\s/)[0].match(/^filter\.(.+)\.[^.]+$/)?.[1])
    .filter((n): n is string => !!n);
  return [...new Set(filters)].flatMap((n) => ["-c", `filter.${n}.clean=`, "-c", `filter.${n}.smudge=`, "-c", `filter.${n}.process=`]);
}

const SIGNING_PROGRAM: Record<string, string> = { openpgp: "gpg.program", ssh: "gpg.ssh.program", x509: "gpg.x509.program" };

/**
 * The identity git would commit with in this repo (its own config, then his global and system config), read before
 * the agent runs, so nothing the agent writes into .git/config can change who a commit is by or what signs it.
 * `git config --get` only reads files: it runs nothing.
 */
export function repoIdentity(path: string): CommitIdentity {
  // Exit 1 means the key isn't set; any other failure (a timeout, a broken config) means git couldn't say, and a
  // commit then could be made under the wrong name or unsigned: no identity, so nothing is committed.
  const get = (key: string, type?: "bool") => {
    try {
      const args = ["-C", path, "config", ...(type ? [`--type=${type}`] : []), "--get", key];
      return execFileSync("/usr/bin/git", args, { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch (e) {
      if ((e as { status?: number }).status === 1) return null;
      throw e;
    }
  };
  try {
    const format = get("gpg.format") ?? "openpgp";
    return {
      name: get("user.name"),
      email: get("user.email"),
      signing: get("commit.gpgsign", "bool") === "true" ? { format, key: get("user.signingkey"), program: SIGNING_PROGRAM[format] ? get(SIGNING_PROGRAM[format]) : null } : null,
    };
  } catch {
    return { name: null, email: null, signing: null };
  }
}

/** The -c settings that make a commit by `who`, signed exactly as the repo signed when the task started. */
export function identityArgs(who: CommitIdentity): string[] {
  const c = (kv: string) => ["-c", kv];
  const args = [...c(`user.name=${who.name}`), ...c(`user.email=${who.email}`), ...c(`commit.gpgsign=${who.signing ? "true" : "false"}`)];
  if (who.signing) {
    const programKey = SIGNING_PROGRAM[who.signing.format] ?? "gpg.program";
    const fallback: Record<string, string> = { "gpg.program": "gpg", "gpg.ssh.program": "ssh-keygen", "gpg.x509.program": "gpgsm" };
    args.push(...c(`gpg.format=${who.signing.format}`), ...c(`${programKey}=${who.signing.program ?? fallback[programKey]}`));
    if (who.signing.key) args.push(...c(`user.signingkey=${who.signing.key}`));
  }
  return args;
}

export interface CommitResult {
  /** The commit, or null when there was nothing to commit or it could not be made. */
  commit: string | null;
  /** Why the work was left uncommitted, in words he can act on. */
  problem?: string;
}

/**
 * Commits a passed task's own files (and nothing he had changed himself), so the next task starts from a commit,
 * as `who` (the repo's own identity unless the config names an agent identity). Runs sandboxed like every other git
 * call, with hooks and filters off. Never pushes.
 */
export async function commitTask(s: { privatePaths: string[]; hubPort: number }, path: string, files: string[], startCommit: string | null, message: string, who: CommitIdentity): Promise<CommitResult> {
  if (startCommit === null || !existsSync(join(path, ".git"))) return { commit: null };
  // File names are the agent's: read literally, never as globs or pathspec magic ("*", ":(top)…").
  const git = gitIn(s, path, { GIT_LITERAL_PATHSPECS: "1" });
  const head = async () => {
    const h = await git(["rev-parse", "--short", "HEAD"], 1 << 16);
    return h.ok ? h.stdout.trim() : null;
  };
  const blank = await blankFilters(git);
  const pending = files.length ? await git([...blank, "status", "--porcelain", "--untracked-files=all", "--", ...files]) : null;
  if (!pending?.ok || !pending.stdout.trim()) {
    // Nothing left: the agent committed its work itself, if HEAD moved.
    const now = await head();
    return { commit: now && !startCommit.startsWith(now) ? now : null };
  }
  if (!who.name || !who.email) return { commit: null, problem: "Not committed: Hecate couldn't read this repo's git user.name and user.email when the task started. Check they are set, then commit the task's files yourself." };
  const add = await git([...blank, "add", "-A", "--", ...files]);
  if (!add.ok) {
    await git(["reset", "-q", "--", ...files]); // a partial add: leave his index as it was
    return { commit: null, problem: "Not committed: git could not stage the task's files." };
  }
  const commit = await git([...blank, ...identityArgs(who), "commit", "--no-verify", "-q", "-m", message, "--", ...files]);
  if (!commit.ok) {
    await git(["reset", "-q", "--", ...files]); // leave his index as it was
    return {
      commit: null,
      problem: who.signing
        ? "Not committed: this repo signs its commits, and signing could not run unattended in the sandbox. The changes are in the folder for you to commit."
        : "Not committed: git refused the commit. The changes are in the folder for you to commit.",
    };
  }
  return { commit: await head() };
}

/** Git's empty tree: what a repository with no commit yet is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Where the project stands when a task starts: its commit and the files already changed then, by content. */
export interface StartPoint {
  /** The commit, the empty tree for a repository with no commit; null outside git. */
  commit: string | null;
  /** Files already changed or new at the start, and a hash of each, so they are not taken for the agent's work. */
  dirty: Map<string, string>;
  /** git couldn't say what HEAD is (it didn't just report "no commit yet"): the commit above is a stand-in, not the start. */
  unreadable?: true;
}

const hashFile = (path: string) => {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return "(gone)";
  }
};

/** Git in the sandbox. Output that hit the buffer limit is a failure, never a short read that looks whole. */
export function gitIn(s: { privatePaths: string[]; hubPort: number }, path: string, env: Record<string, string> = {}) {
  return async (args: string[], maxBuffer = 8 << 20) => {
    const r = await sandboxedExec(["/usr/bin/git", ...SAFE_GIT, "-c", "core.quotePath=false", ...args], { projectPath: path, privatePaths: s.privatePaths, hubPort: s.hubPort, timeoutMs: 60_000, maxBuffer, env: { ...GIT_ENV, ...env } });
    return r.truncated ? { ...r, ok: false } : r;
  };
}

/** Files that differ from `since` (committed, staged, unstaged, new or deleted); null if git could not say. Renames count as both paths. */
async function differing(s: { privatePaths: string[]; hubPort: number }, path: string, since: string): Promise<string[] | null> {
  const git = gitIn(s, path);
  // Comparing contents runs the repo's clean filters, which a worker could have planted in .git/config.
  const blank = await blankFilters(git);
  // NUL-separated and never trimmed: a name is read exactly as git has it ("a.ts " stays "a.ts ", a newline stays in it).
  const tracked = await git([...blank, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", since]);
  const untracked = await git(["ls-files", "-z", "--others", "--exclude-standard"]);
  if (!tracked.ok || !untracked.ok) return null;
  return [...new Set([...tracked.stdout.split("\0"), ...untracked.stdout.split("\0")].filter((l) => l !== ""))].sort();
}

export async function startPoint(s: { privatePaths: string[]; hubPort: number }, path: string): Promise<StartPoint> {
  if (!existsSync(join(path, ".git"))) return { commit: null, dirty: new Map() };
  const head = await gitIn(s, path)(["rev-parse", "--verify", "-q", "HEAD"], 1 << 16);
  const commit = head.ok ? head.stdout.trim() : EMPTY_TREE;
  const dirty = new Map((await differing(s, path, commit) ?? []).map((f) => [f, hashFile(join(path, f))]));
  // `rev-parse --verify -q` exits 1 with no output for a repository with no commit yet, and only then is the empty tree the
  // truth; any other failure (git can't run, a broken repository) means the start is not known.
  const unborn = !head.ok && head.code === 1 && !head.out.trim();
  return { commit, dirty, ...(!head.ok && !unborn ? { unreadable: true } : {}) };
}

/**
 * Files the task changed since it started, from git, not from the agent: anything that differs from the start commit,
 * less files that were already changed at the start and still hold the same content. Empty outside git; null when
 * git could not say (the start commit is gone, say), which counts as a failed check when the brief owns paths.
 */
export async function changedFiles(s: { privatePaths: string[]; hubPort: number }, path: string, start: StartPoint): Promise<string[] | null> {
  if (start.commit === null) return [];
  const now = await differing(s, path, start.commit);
  if (now === null) return null;
  return now.filter((f) => start.dirty.get(f) !== hashFile(join(path, f)));
}

/**
 * Changed files no entry of `owns` covers. The one matcher for owned paths (src/shared/owns.ts, as the landing reads
 * them): his disk's case, nothing trimmed; a folder entry ("src/") covers what is under it, a file entry only itself.
 */
export function outsideOwned(changed: string[], owns: string[]): string[] {
  return changed.filter((f) => !ownsCover(f, owns));
}
