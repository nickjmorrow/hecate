// Runs a ship: the project's recipe, his own commands, one after another with /bin/sh in the project folder, as him
// and outside the worker sandbox (he chose them; no agent wrote them). The first step that fails ends it.
//
// The privacy gate: before every step, it works out whether any repo the project can push to is public (each of its
// remotes, and where a push step names). Anything it can't tell counts as public. A step can push without saying so
// (an npm script, make, an alias, a hook), and a step can bring commits in, so while anything is public the gate runs
// before each step: the project's own privacy check (a non-zero exit refuses), then a built-in scan of every commit
// that could be pushed to each public remote (its added lines and its message, tags included) for things that must
// never be public: home folder paths, tailnet hosts and addresses, Gmail addresses, Anthropic keys, GitHub tokens,
// private keys. A hit, or a scan that can't run or goes over its limits, refuses the ship before the step: the note
// names the commit, file and line and the rule, and never holds the value itself.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { SAFE_GIT } from "./check.ts";
import type { HubClient } from "./hub-client.ts";
import type { Ship, ShipRun } from "../shared/types.ts";

const run = promisify(execFile);

/** Each step may take this long before it is stopped (and the ship fails). */
export const STEP_TIMEOUT_MS = 15 * 60_000;
/** Output kept per step: its last lines. */
export const TAIL_LINES = 30;
/** How long the question "is this repo private?" may take before it counts as unknown (so public). */
const LOOKUP_MS = 10_000;
/** The most of a step's output held in memory; only the tail is kept. */
const KEEP = 64 * 1024;
/** The newest output left unmasked until more arrives (a secret may be cut across two reads). */
const HOLD = 4096;
/** Hits named in a note; more are counted. */
const NOTE_HITS = 5;
/** What one scan of a remote's outgoing history may take; over either refuses. */
export const SCAN_LIMITS = { ms: 120_000, bytes: 512 << 20 };
/** Reports to the hub are retried with this longest wait between tries. */
const RETRY_MAX_MS = 30_000;

export type Visibility = "public" | "private" | "unknown";
/** Whether a GitHub repo is private. Injectable for tests. */
export type Lookup = (owner: string, repo: string) => Promise<Visibility>;

export interface ShipOptions {
  lookup?: Lookup;
  stepTimeoutMs?: number;
  signal?: AbortSignal;
  scanLimits?: { ms: number; bytes: number };
  /** How a remote is asked what it has (tests). */
  lsRemote?: LsRemote;
  /** First wait between report retries (tests). */
  retryMs?: number;
}

/** Whether a step pushes somewhere by its own words: a git push anywhere in it, or the gh commands that publish. */
export function pushes(command: string): boolean {
  return /\bgit\b[^;&|\n]*\bpush\b/.test(command) || /\bgh\s+repo\s+sync\b/.test(command) || /\bgh\s+release\s+create\b/.test(command);
}

/** A push step that runs somewhere other than the project folder (git -C, --git-dir, --work-tree, cd, pushd). */
export function pushesElsewhere(command: string): boolean {
  if (!pushes(command)) return false;
  return (
    /\bgit\b[^;&|\n]*\s(?:-C\b|--git-dir\b|--work-tree\b)[^;&|\n]*\bpush\b/.test(command) ||
    // GIT_DIR=, GIT_WORK_TREE= (alone, after env, or exported) and core.worktree set on the command line.
    /\bGIT_(?:DIR|WORK_TREE|COMMON_DIR)=/.test(command) ||
    /\bcore\.worktree\s*=/i.test(command) ||
    /\benv\b[^;&|\n]*\s(?:-C\b|--chdir\b)/.test(command) ||
    // cd or pushd at the start of any command, also after a quote or a paren (sh -c '…', $(…)).
    /(?:^|[;&|(`'"{]\s*)(?:cd|pushd)(?:\s|$)/.test(command.trim())
  );
}

const unquote = (t: string) => t.replace(/^["']|["']$/g, "");

/** Where a push step goes: a GitHub repo named with -R/--repo (gh), or a git remote (a name, a URL or a path). */
export function pushTarget(command: string): { repo: string } | { remote: string } {
  const gh = command.match(/\bgh\s+(?:repo\s+sync|release\s+create)\b.*?(?:-R|--repo)(?:=|\s+)["']?([\w.-]+\/[\w.-]+)/);
  if (gh) return { repo: gh[1] };
  const at = command.search(/\bpush\b/);
  if (at >= 0 && /\bgit\b/.test(command.slice(0, at))) {
    const tokens = command.slice(at + 4).split(/[;&|\n]/)[0].trim().split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.startsWith("--repo=")) return { remote: unquote(t.slice(7)) };
      if (t === "--repo") return { remote: unquote(tokens[i + 1] ?? "origin") };
      if (["-o", "--push-option", "--receive-pack", "--exec"].includes(t)) i++;
      else if (!t.startsWith("-")) return { remote: unquote(t) };
    }
  }
  return { remote: "origin" };
}

/** owner/repo from a GitHub URL (https, ssh or scp form), or null for anything else. */
export function githubRepo(url: string): { owner: string; repo: string } | null {
  const m = url.trim().match(/^(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/(?:[^@/\s]+@)?|[^@/\s]+@)?github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** Asks GitHub (through gh, as him) whether a repo is private. Anything but a clear answer is unknown. */
export const ghLookup: Lookup = async (owner, repo) => {
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return "unknown";
  try {
    const { stdout } = await run("gh", ["api", `repos/${owner}/${repo}`, "--jq", ".private"], { timeout: LOOKUP_MS, encoding: "utf8" });
    return stdout.trim() === "true" ? "private" : stdout.trim() === "false" ? "public" : "unknown";
  } catch {
    return "unknown";
  }
};

const git = async (cwd: string, args: string[]) => (await run("git", args, { cwd, encoding: "utf8", maxBuffer: 16 << 20, timeout: 60_000 })).stdout;
const gitOr = async (cwd: string, args: string[]) => {
  try {
    return (await git(cwd, args)).trim() || null;
  } catch {
    return null;
  }
};

/** A public place the project can push to: a remote by name (scanned against its own refs), or a URL (all history). */
export interface PublicTarget {
  remote: string | null;
  /** The URLs a push goes to; the scan asks each what it already has. Empty: everything is scanned. */
  urls: string[];
  /** In words, never a URL that isn't GitHub's (it may name a private host). */
  where: string;
}

/** Visibility of one URL, asked once per ship. */
async function urlIsPublic(url: string, lookup: Lookup, cache: Map<string, Promise<Visibility>>): Promise<string | null> {
  const gh = githubRepo(url);
  if (!gh) return "a repo that isn't on GitHub";
  const key = `${gh.owner}/${gh.repo}`.toLowerCase();
  if (!cache.has(key)) cache.set(key, lookup(gh.owner, gh.repo).catch(() => "unknown" as const));
  const v = await cache.get(key)!;
  if (v === "private") return null;
  return `github.com/${gh.owner}/${gh.repo}${v === "unknown" ? ", whose visibility couldn't be checked" : ""}`;
}

/**
 * Every public place the project could push to before this step: each remote with any push URL that isn't a
 * GitHub repo GitHub calls private, and the place the step itself names. Empty when everything is private.
 */
export async function publicTargets(cwd: string, command: string, lookup: Lookup, cache = new Map<string, Promise<Visibility>>()): Promise<PublicTarget[]> {
  const out: PublicTarget[] = [];
  const isRepo = (await gitOr(cwd, ["rev-parse", "--git-dir"])) !== null;
  let remotes: string[] = [];
  if (isRepo) {
    const listed = await run("git", ["remote"], { cwd, encoding: "utf8", timeout: 60_000 }).then(
      (r) => r.stdout.split("\n").filter(Boolean),
      () => null,
    );
    if (listed === null) return [{ remote: null, urls: [], where: "remotes that couldn't be read" }];
    remotes = listed;
  }
  for (const remote of remotes) {
    const urls = ((await gitOr(cwd, ["remote", "get-url", "--push", "--all", remote])) ?? "").split("\n").filter(Boolean);
    if (!urls.length) {
      out.push({ remote, urls: [], where: `remote ${remote}, whose address couldn't be read` });
      continue;
    }
    for (const url of urls) {
      const where = await urlIsPublic(url, lookup, cache);
      if (where) {
        out.push({ remote, urls, where: `remote ${remote} (${where})` });
        break;
      }
    }
  }
  if (pushes(command)) {
    const t = pushTarget(command);
    if ("repo" in t) {
      const url = `https://github.com/${t.repo}`;
      const where = await urlIsPublic(url, lookup, cache);
      if (where) out.push({ remote: null, urls: [url], where });
    } else if (/[/:]/.test(t.remote)) {
      const where = await urlIsPublic(t.remote, lookup, cache);
      if (where) out.push({ remote: null, urls: [t.remote], where });
    } else if (!remotes.includes(t.remote)) {
      out.push({ remote: null, urls: [], where: `remote ${t.remote}, whose address couldn't be read` });
    }
  }
  return out;
}

interface Rule {
  name: string;
  re: RegExp;
  /** What of a match may be shown: its well-known shape, never the part that identifies or unlocks anything. */
  show: (v: string) => string;
}

/** Folder names used as stand-ins in examples and tests, not anyone's own. */
const PLACEHOLDER_HOMES = new Set(["me", "you", "user", "username", "name", "example", "shared"]);

export const RULES: Rule[] = [
  { name: "a home folder path", re: /\/Users\/([A-Za-z0-9._-]+)\//g, show: () => "/Users/…/" },
  { name: "a tailnet host name", re: /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b/gi, show: () => "….ts" + ".net" },
  { name: "a tailnet address", re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, show: () => "100.…" },
  { name: "a Gmail address", re: /[A-Za-z0-9._%+-]+@gmail\.com\b/gi, show: () => "…@gmail" + ".com" },
  { name: "an Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, show: () => "sk-" + "ant-…" },
  { name: "a GitHub token", re: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, show: (v) => (v.startsWith("ghp") ? "ghp" + "_…" : "github" + "_pat_…") },
  { name: "a private key", re: /-{5}BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-{5}/g, show: () => "a BEGIN … PRIVATE KEY line" },
];

const placeholder = (r: Rule, m: RegExpMatchArray) => r.name === "a home folder path" && PLACEHOLDER_HOMES.has(m[1].toLowerCase());
const masked = (r: Rule, v: string) => `${r.show(v)} (${v.length} characters)`;

export interface Hit {
  /** commit, file:line, or the commit whose message it is in. */
  where: string;
  rule: string;
  /** The match with what identifies it taken out, and its length. */
  masked: string;
}

/** The rules' hits in one line of text. */
export function scanLine(text: string, where: string): Hit[] {
  const hits: Hit[] = [];
  for (const r of RULES) {
    for (const m of text.matchAll(r.re)) if (!placeholder(r, m)) hits.push({ where, rule: r.name, masked: masked(r, m[0]) });
  }
  return hits;
}

/** Text with every match masked the way a note shows it (a step's output is kept like this). */
export function scrub(text: string): string {
  let out = text;
  for (const r of RULES) out = out.replace(r.re, (...a) => (placeholder(r, a as unknown as RegExpMatchArray) ? a[0] : `[${masked(r, a[0])}]`));
  return out;
}

/**
 * The hits in the added lines of a diff (unified, or combined for a merge), each with its file and line in the new
 * version. `at` names the commit.
 */
export function scanDiff(diff: string, at = ""): Hit[] {
  const hits: Hit[] = [];
  const prefix = at ? `${at} ` : "";
  let file = "";
  let line = 0;
  let header = false;
  /** Prefix columns: 1 for a plain diff, one per parent for a merge's. */
  let cols = 1;
  const hunk = (l: string) => l.match(/^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? @{2,}/);
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ") || l.startsWith("diff --cc ") || l.startsWith("diff --combined ")) {
      header = true;
      continue;
    }
    if (header) {
      if (l.startsWith("+++ ")) file = unquote(l.slice(4)).replace(/^b\//, "");
      const h = hunk(l);
      if (h) {
        header = false;
        cols = h[1].length - 1;
        line = Number(h[2]);
      }
      continue;
    }
    const h = hunk(l);
    if (h) {
      cols = h[1].length - 1;
      line = Number(h[2]);
      continue;
    }
    const mark = l.slice(0, cols);
    if (mark.length < cols || /[^ +-]/.test(mark) || mark.includes("-")) continue;
    if (mark.includes("+")) hits.push(...scanLine(l.slice(cols), `${prefix}${file}:${line}`));
    line++;
  }
  return hits;
}

/** `-c` settings that turn off every filter driver the repo's config names. */
async function blankFilters(cwd: string): Promise<string[]> {
  const out = (await gitOr(cwd, ["config", "--get-regexp", "^filter\\."])) ?? "";
  const names = out
    .split("\n")
    .map((l) => l.split(/\s/)[0].match(/^filter\.(.+)\.[^.]+$/)?.[1])
    .filter((n): n is string => !!n);
  return [...new Set(names)].flatMap((n) => ["-c", `filter.${n}.clean=`, "-c", `filter.${n}.smudge=`, "-c", `filter.${n}.process=`]);
}

const COMMIT = "\x1eHECATE-COMMIT\x1f";

/** What a remote URL has now (the shas of its branches and tags), or null when it can't be asked. Injectable. */
export type LsRemote = (cwd: string, url: string) => Promise<string[] | null>;

/** How long asking a remote what it has may take. */
const LS_REMOTE_MS = 20_000;
/** More shas than this to leave out and the scan covers everything instead (the command line has a limit). */
const MAX_BASE = 10_000;

/** `git ls-remote --heads --tags`, never asking for a password (a prompt would hang the ship). */
export const gitLsRemote: LsRemote = async (cwd, url) => {
  try {
    const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    if (!env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
    // Asked from outside the repo, so nothing a worker wrote into its .git/config (a proxy command, an ssh command,
    // http settings) runs here, as him; a relative local path is made absolute first.
    const local = !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^[^/]+@[^/]+:|^[^/:]+:[^/]/.test(url);
    const target = local && !isAbsolute(url) ? resolve(cwd, url) : url;
    const { stdout } = await run("git", [...SAFE_GIT, "ls-remote", "--heads", "--tags", "--", target], { cwd: tmpdir(), encoding: "utf8", timeout: LS_REMOTE_MS, maxBuffer: 64 << 20, env });
    return stdout
      .split("\n")
      .map((l) => l.split("\t")[0])
      .filter((s) => /^[0-9a-f]{40,64}$/.test(s));
  } catch {
    return null;
  }
};

/**
 * The commits every push URL already has, asked of the remotes themselves (refs/remotes/ in .git is the worker's to
 * write, so it is never trusted), and kept only when they exist here. Null when any URL can't say: then everything
 * reachable is scanned.
 */
async function remoteHas(cwd: string, urls: string[], lsRemote: LsRemote): Promise<string[] | null> {
  if (!urls.length) return null;
  let common: Set<string> | null = null;
  for (const url of urls) {
    const shas = await lsRemote(cwd, url);
    if (!shas) return null;
    common = common === null ? new Set(shas) : new Set(shas.filter((s) => common!.has(s)));
  }
  const want = [...(common ?? [])];
  if (!want.length || want.length > MAX_BASE) return null;
  // Only commits that exist here can be left out of the scan.
  const present = await existing(cwd, want);
  return present.length ? present : null;
}

/** Which of these shas name a commit (or a tag of one) in this repo, asked in one `git cat-file --batch-check`. */
async function existing(cwd: string, shas: string[]): Promise<string[]> {
  const child = spawn("git", [...SAFE_GIT, "cat-file", "--batch-check=%(objectname) %(objecttype)"], { cwd, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (c: Buffer) => (out += c.toString()));
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
  child.stdin.end(shas.map((s) => `${s}^{commit}`).join("\n") + "\n");
  const code = await new Promise<number | null>((res) => (child.on("error", () => res(null)), child.on("close", res)));
  clearTimeout(timer);
  if (code !== 0) return [];
  // Each answer is "<sha> commit" for one that is here, or "<input> missing".
  return out
    .split("\n")
    .map((l, i) => (/^[0-9a-f]{40,64} commit$/.test(l) ? shas[i] : null))
    .filter((s): s is string => s !== null);
}

/**
 * Scans every commit that could be pushed to a remote: everything reachable from the local branches, tags and HEAD
 * that the remote's own refs don't already hold (all of it when it has none, or for a URL). Each commit's added lines
 * (a merge's too) and its message. Throws when git can't say or it goes over its limits (the caller refuses).
 */
export async function scanOutgoing(cwd: string, urls: string[], limits = SCAN_LIMITS, lsRemote: LsRemote = gitLsRemote): Promise<{ hits: Hit[]; commits: number; whole: boolean }> {
  const have = await remoteHas(cwd, urls, lsRemote);
  // Textconv, external diff, filters, hooks and the pager are off, so the repo's own config can't change what is
  // scanned; only the repo's own config is read.
  const args = [...SAFE_GIT, ...(await blankFilters(cwd)), "-c", "core.quotePath=false", "log", "-p", "--cc", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "-U0", "--src-prefix=a/", "--dst-prefix=b/", `--format=${COMMIT}%h%x1f%B%x1f`, "--branches", "--tags", "HEAD"];
  if (have) args.push("--not", ...have);
  let out: string;
  try {
    out = (await run("git", args, { cwd, encoding: "utf8", maxBuffer: limits.bytes, timeout: limits.ms, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } })).stdout;
  } catch (e) {
    const x = e as { killed?: boolean; code?: string; signal?: string };
    if (x.killed || x.signal || x.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new Error(`there is too much to scan (over ${Math.round(limits.ms / 1000)} seconds or ${Math.round(limits.bytes / (1 << 20))} MB)`);
    }
    throw e;
  }
  const hits: Hit[] = [];
  let commits = 0;
  for (const c of out.split(COMMIT).slice(1)) {
    const [sha, body, diff] = c.split("\x1f");
    commits++;
    for (const l of (body ?? "").split("\n")) hits.push(...scanLine(l, `the message of commit ${sha}`));
    hits.push(...scanDiff(diff ?? "", `commit ${sha}`));
  }
  return { hits, commits, whole: !have };
}

/** One command, with /bin/sh in the project, as him; its exit (null when stopped) and the last lines of its output. */
export async function runStep(command: string, cwd: string, env: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<{ exit: number | null; tail: string; ms: number; timedOut: boolean }> {
  const t0 = Date.now();
  let out = "";
  let timedOut = false;
  const child = spawn("/bin/sh", ["-c", command], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const take = (c: Buffer) => {
    out += c.toString();
    // Masked before it is cut, so the cut never splits a secret into an unmasked part. The newest few KB wait:
    // a secret still arriving there is masked once it is whole.
    // The line between the two is a space or line break, so a secret (which has neither) is never split by it.
    if (out.length > KEEP * 2) {
      let cut = out.length - HOLD;
      const space = out.slice(0, cut).search(/\s\S*$/);
      if (space > 0) cut = space;
      out = (scrub(out.slice(0, cut)) + out.slice(cut)).slice(-KEEP);
    }
  };
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  // Stopping it stops everything it started (its own process group).
  const kill = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // already gone
    }
  };
  const timer = setTimeout(() => ((timedOut = true), kill()), timeoutMs);
  signal?.addEventListener("abort", kill, { once: true });
  if (signal?.aborted) kill();
  try {
    const exit = await new Promise<number | null>((resolve) => {
      child.on("error", (e) => ((out += `\n${e.message}`), resolve(127)));
      child.on("exit", (code) => resolve(code));
    });
    // Something it left running in the background may hold the pipes open: what is read so far is the output.
    child.stdout.destroy();
    child.stderr.destroy();
    const tail = scrub(out.replace(/\s+$/, "")).split("\n").slice(-TAIL_LINES).join("\n");
    return { exit: timedOut || signal?.aborted ? null : exit, tail, ms: Date.now() - t0, timedOut };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
  }
}

/** Paths in the project a command names (words that are existing files or folders in it, not the folder itself). */
export function namedPaths(projectPath: string, command: string): string[] {
  const out = new Set<string>();
  for (const w of command.split(/\s+|&&|\|\||[;|&()<>]/)) {
    const t = unquote(w.trim());
    if (!t || t.startsWith("-") || t.includes("$")) continue;
    const rel = relative(projectPath, resolve(projectPath, t));
    if (!rel || rel.startsWith("..") || rel.startsWith("/")) continue;
    if (existsSync(resolve(projectPath, rel))) out.add(rel);
  }
  return [...out];
}

/**
 * The files a recipe runs: every word of a step that is a path in the project, plus package.json for a step that
 * starts with npm, npx or node, and the Makefile for one that starts with make.
 */
export function recipeFiles(projectPath: string, steps: string[]): string[] {
  const out = new Set<string>();
  for (const step of steps) {
    for (const p of namedPaths(projectPath, step)) out.add(p);
    for (const part of step.split(/&&|\|\||[;|&()]/)) {
      const first = part.trim().split(/\s+/)[0];
      if (["npm", "npx", "node"].includes(first)) out.add("package.json");
      if (first === "make") out.add("Makefile");
    }
  }
  return [...out];
}

/** A changed file that is one of these paths, or inside one. */
export function changedAmong(changed: string[], paths: string[]): string | null {
  for (const p of paths) {
    const hit = changed.find((f) => f === p || f.startsWith(p + "/"));
    if (hit) return hit;
  }
  return null;
}

/** Before a step: null to go ahead, or why it is refused (with nothing secret in it). */
export async function privacyGate(
  command: string,
  r: ShipRun,
  o: { lookup: Lookup; stepTimeoutMs: number; signal?: AbortSignal; scanLimits?: { ms: number; bytes: number }; cache?: Map<string, Promise<Visibility>>; lsRemote?: LsRemote },
): Promise<string | null> {
  if (pushesElsewhere(command)) return "pushes from another folder aren't checked; put that in that project's own recipe";
  const targets = await publicTargets(r.path, command, o.lookup, o.cache);
  if (!targets.length) return null;
  const why = `it can push to ${targets.map((t) => t.where).join("; ")}, which counts as public`;
  if (r.privacyCheck) {
    // The worker can't weaken the check by rewriting it.
    const touched = changedAmong(r.changed ?? [], recipeFiles(r.path, [r.privacyCheck]));
    if (touched) return `${why}, and the task changed the privacy check (${touched}). Read the change, then fix the check or ship by hand.`;
    // Its output isn't kept: it may quote what it found.
    const c = await runStep(r.privacyCheck, r.path, r.env, o.stepTimeoutMs, o.signal);
    if (c.exit !== 0) return `${why}, and the project's privacy check (${r.privacyCheck}) ${c.exit === null ? "didn't finish" : `exited ${c.exit}`}. Run it yourself to see what it found.`;
  }
  const hits: Hit[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    const key = t.urls.join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      hits.push(...(await scanOutgoing(r.path, t.urls, o.scanLimits, o.lsRemote)).hits);
    } catch (e) {
      const first = String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200);
      return `${why}, and the privacy scan couldn't run (${first}), so nothing more was run.`;
    }
  }
  if (!hits.length) return null;
  const unique = [...new Map(hits.map((h) => [`${h.where}|${h.rule}|${h.masked}`, h])).values()];
  const named = unique.slice(0, NOTE_HITS).map((h) => `${h.where}: ${h.rule}, ${h.masked}`);
  const more = unique.length > NOTE_HITS ? `; and ${unique.length - NOTE_HITS} more` : "";
  return `${why}, and the privacy scan of the commits that could be pushed found: ${named.join("; ")}${more}.`;
}

/** Runs a claimed ship to the end and tells the hub each step and how it ended. */
export async function runShip(hub: HubClient, ship: Ship, r: ShipRun, o: ShipOptions = {}): Promise<"passed" | "failed" | "refused"> {
  const lookup = o.lookup ?? ghLookup;
  const stepTimeoutMs = o.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const cache = new Map<string, Promise<Visibility>>();
  // While the runner is alive a report is retried until the hub takes it; once it stops, a few more tries.
  const post = (path: string, body: unknown) => retry(() => hub.call("POST", `/v1/ships/${ship.id}/${path}`, body), () => !o.signal?.aborted, o.retryMs);
  const finish = async (state: "passed" | "failed" | "refused", step: number | null, note: string | null) => {
    await post("finish", { state, step, note });
    return state;
  };
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  for (const [i, command] of r.steps.entries()) {
    const label = `Step ${i + 1} (${command})`;
    if (o.signal?.aborted) return finish("failed", i, `The runner stopped before ${lower(label)}.`);
    let refused: string | null;
    try {
      refused = await privacyGate(command, r, { lookup, stepTimeoutMs, signal: o.signal, scanLimits: o.scanLimits, cache, lsRemote: o.lsRemote });
    } catch (e) {
      refused = `the privacy gate couldn't decide (${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200)})`;
    }
    if (refused) return finish("refused", i, `Refused before ${lower(label)}: ${refused}`);
    const s = await runStep(command, r.path, r.env, stepTimeoutMs, o.signal);
    await post("steps", { run: command, exit: s.exit, tail: s.tail, ms: s.ms });
    if (s.exit !== 0) {
      const how = s.timedOut ? `took longer than ${Math.round(stepTimeoutMs / 60_000) || "a few"} minutes and was stopped` : s.exit === null ? "was stopped (the runner stopped)" : `failed with exit ${s.exit}`;
      return finish("failed", i, `${label} ${how}; nothing after it ran.`);
    }
  }
  return finish("passed", null, null);
}

/**
 * Retries a report while `alive` (backing off to 30 seconds), so a ship isn't left "running" by a hub restart; after
 * the runner stops, three tries (the next runner's start fails a ship left running). A refusal (4xx) is final.
 */
export async function retry<T>(fn: () => Promise<T>, alive: () => boolean, firstMs = 1000): Promise<T> {
  let wait = firstMs;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (/: 4\d\d /.test(String(e)) || (!alive() && i >= 3)) throw e;
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    }
  }
}
