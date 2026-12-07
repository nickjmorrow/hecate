// Runs a ship: the project's recipe, his own commands, one after another with /bin/sh in the project folder, as him
// and outside the worker sandbox (he chose them; no agent wrote them). The first step that fails ends it. Steps get
// an allow-listed environment (no keys or tokens unless the recipe names a variable to pass through).
//
// The privacy gate: before every step, it works out whether any repo the project can push to is public (each of its
// remotes, and where a push step names). Anything it can't tell counts as public. A step can push without saying so
// (an npm script, make, an alias, a hook), and a step can bring commits in, so while anything is public the gate runs
// before each step: the project's own privacy check (a non-zero exit refuses), then a built-in scan (ship-rules.ts)
// of every commit any ref could push to each public remote (every ref under refs/: branches, tags, notes, the stash,
// remote-tracking refs): each commit's added lines, message, author and committer, and each annotated tag's tagger
// and message. A hit, or a scan that can't run or goes over its limits, refuses the ship before the step: the note
// names the commit, file and line and the rule, and never holds the value itself. The step then runs with a git-level
// guard (ship-guard.ts): a push it makes goes through only to a URL the gate checked, and only with commits the scan
// covered.
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { SAFE_GIT } from "./check.ts";
import { home } from "../hub/config.ts";
import { Guard, githubRepo, type GuardState } from "./ship-guard.ts";
import { RULES, emailAllowed, scanDiff, scanLine, scrub, type Hit, type ScanContext } from "./ship-rules.ts";
import type { HubClient } from "./hub-client.ts";
import type { Ship, ShipRun } from "../shared/types.ts";

export { RULES, emailAllowed, githubRepo, scanDiff, scanLine, scrub, type Hit };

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
  /** Where the ship's push guard is written (default: under Hecate's home, which no worker can write). */
  guardRoot?: string;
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
async function urlIsPublic(url: string, lookup: Lookup, cache: Map<string, Promise<Visibility>>, privateUrls?: Set<string>): Promise<string | null> {
  const gh = githubRepo(url);
  if (!gh) return "a repo that isn't on GitHub";
  const key = `${gh.owner}/${gh.repo}`.toLowerCase();
  if (!cache.has(key)) cache.set(key, lookup(gh.owner, gh.repo).catch(() => "unknown" as const));
  const v = await cache.get(key)!;
  if (v === "private") {
    privateUrls?.add(url);
    return null;
  }
  return `github.com/${gh.owner}/${gh.repo}${v === "unknown" ? ", whose visibility couldn't be checked" : ""}`;
}

/**
 * Every public place the project could push to before this step: each remote with any push URL that isn't a
 * GitHub repo GitHub calls private, and the place the step itself names. Empty when everything is private.
 */
export async function publicTargets(cwd: string, command: string, lookup: Lookup, cache = new Map<string, Promise<Visibility>>(), privateUrls?: Set<string>): Promise<PublicTarget[]> {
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
      const where = await urlIsPublic(url, lookup, cache, privateUrls);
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
      const where = await urlIsPublic(url, lookup, cache, privateUrls);
      if (where) out.push({ remote: null, urls: [url], where });
    } else if (/[/:]/.test(t.remote)) {
      const where = await urlIsPublic(t.remote, lookup, cache, privateUrls);
      if (where) out.push({ remote: null, urls: [t.remote], where });
    } else if (!remotes.includes(t.remote)) {
      out.push({ remote: null, urls: [], where: `remote ${t.remote}, whose address couldn't be read` });
    }
  }
  return out;
}

/**
 * git as the scan runs it. The scan reads a shadow of the repo (shadowRepo): a fresh bare repo that borrows the
 * project's objects and copies its refs, so nothing a worker can write into the repo's own config (log.showRoot,
 * i18n.logOutputEncoding, diff.relative, filters, textconv, core.bigFileThreshold, …), its replace refs, its grafts or
 * its commit-graph can change what is read. These settings are pinned on top for good measure, and system and
 * global config are ignored.
 */
export const SCAN_GIT = [
  ...SAFE_GIT,
  "-c", "core.commitGraph=false",
  "-c", "log.showRoot=true",
  "-c", "i18n.logOutputEncoding=UTF-8",
  "-c", "core.quotePath=false",
  "-c", "diff.relative=false",
  "-c", "diff.noprefix=false",
  "-c", "log.mailmap=false",
  "-c", "core.bigFileThreshold=2047m",
]; // prettier-ignore

/** The environment every git the scan and the pre-push hook run gets. */
export function scanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_REPLACE_REF_BASE"]) delete env[k];
  return env;
}

/** git with input on stdin; its output, or a throw. */
function gitIn(cwd: string, args: string[], input: string, timeoutMs = 60_000): Promise<string> {
  return new Promise((res, rej) => {
    const child = spawn("git", args, { cwd, env: scanEnv(), stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString()));
    child.stderr.on("data", (c: Buffer) => (err += c.toString()));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (e) => (clearTimeout(timer), rej(e)));
    child.on("close", (code) => (clearTimeout(timer), code === 0 ? res(out) : rej(new Error(err.trim().split("\n")[0] || `git ${args[0]} exited ${code}`))));
    child.stdin.end(input);
  });
}

/** A fresh bare repo that reads the project's objects and holds a copy of its refs (no replace refs) and HEAD. */
export interface Shadow {
  dir: string;
  /** The ref standing for the project's HEAD, or null when it has none. */
  head: string | null;
  remove: () => void;
}

export async function shadowRepo(cwd: string): Promise<Shadow> {
  const g = async (args: string[]) => (await run("git", [...SCAN_GIT, ...args], { cwd, encoding: "utf8", env: scanEnv(), maxBuffer: 256 << 20, timeout: 60_000 })).stdout;
  const common = resolve(cwd, (await g(["rev-parse", "--git-common-dir"])).trim());
  const refs = (await g(["for-each-ref", "--format=%(objectname) %(refname)"]))
    .split("\n")
    .map((l) => l.split(" "))
    .filter(([sha, ref]) => sha && ref && !ref.startsWith("refs/replace/"));
  const head = (await g(["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  const dir = mkdtempSync(join(tmpdir(), "hecate-scan-"));
  const remove = () => rmSync(dir, { recursive: true, force: true });
  try {
    await run("git", ["init", "-q", "--bare", "--template=", dir], { env: scanEnv(), timeout: 60_000 });
    mkdirSync(join(dir, "objects", "info"), { recursive: true });
    writeFileSync(join(dir, "objects", "info", "alternates"), join(common, "objects") + "\n");
    // A shallow repo's boundary is kept: past it there is nothing to read (and nothing a push could send).
    if (existsSync(join(common, "shallow"))) writeFileSync(join(dir, "shallow"), readFileSync(join(common, "shallow")));
    const headRef = /^[0-9a-f]{40,64}$/.test(head) ? "refs/hecate-scan/HEAD" : null;
    const lines = [...refs.map(([sha, ref]) => `create ${ref} ${sha}`), ...(headRef ? [`create ${headRef} ${head}`] : [])];
    if (lines.length) await gitIn(dir, [...SCAN_GIT, "update-ref", "--stdin"], lines.join("\n") + "\n");
    return { dir, head: headRef, remove };
  } catch (e) {
    remove();
    throw e;
  }
}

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
async function remoteHas(cwd: string, urls: string[], lsRemote: LsRemote, shadow: string): Promise<string[] | null> {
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
  const present = await existing(shadow, want);
  return present.length ? present : null;
}

/** Which of these shas name a commit (or a tag of one) in this repo, asked in one `git cat-file --batch-check`. */
async function existing(cwd: string, shas: string[]): Promise<string[]> {
  const child = spawn("git", [...SCAN_GIT, "cat-file", "--batch-check=%(objectname) %(objecttype)"], { cwd, env: scanEnv(), stdio: ["pipe", "pipe", "ignore"] });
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

export interface ScanResult {
  hits: Hit[];
  commits: number;
  whole: boolean;
  /** What the remote already has (left out of the scan), and every commit and annotated tag the scan read. */
  have: string[];
  covered: string[];
}

/**
 * Scans everything a push to a remote could send: every commit reachable from any ref under refs/ (branches, tags,
 * notes, the stash, remote-tracking refs) and HEAD that the remote's own refs don't already hold (all of it when it
 * has none, or for a URL). Each commit's added lines (a merge's too), its message, its author and committer; and each
 * annotated tag's tagger and message. Throws when git can't say or it goes over its limits (the caller refuses).
 */
export async function scanOutgoing(cwd: string, urls: string[], limits = SCAN_LIMITS, lsRemote: LsRemote = gitLsRemote, ctx: ScanContext = {}): Promise<ScanResult> {
  const shadow = await shadowRepo(cwd);
  try {
    const have = await remoteHas(cwd, urls, lsRemote, shadow.dir);
    return await scanShadow(shadow, ["--all"], have ?? [], limits, ctx);
  } finally {
    shadow.remove();
  }
}

/**
 * The scan itself over `revs` (minus `have`). Fields are cut with a separator made fresh for each scan, so nothing in
 * a commit (its message, a file's bytes) can forge a boundary and hide what follows it.
 */
export async function scanLog(cwd: string, revs: string[], have: string[], limits = SCAN_LIMITS, ctx: ScanContext = {}): Promise<ScanResult> {
  const shadow = await shadowRepo(cwd);
  try {
    return await scanShadow(shadow, revs, have, limits, ctx);
  } finally {
    shadow.remove();
  }
}

async function scanShadow(shadow: Shadow, revs: string[], have: string[], limits: { ms: number; bytes: number }, ctx: ScanContext): Promise<ScanResult> {
  const cwd = shadow.dir;
  const head = shadow.head;
  const nonce = randomBytes(12).toString("hex");
  const COMMIT = `\x1e${nonce}C\x1e`;
  const SEP = `\x1f${nonce}\x1f`;
  // In the shadow, with textconv, external diff, hooks and the pager off: the repo's own config isn't read at all.
  const fmt = ["%H", "%h", "%an", "%ae", "%cn", "%ce", "%B"].join(SEP.replace(/\x1f/g, "%x1f"));
  const revList = [...revs.map((r) => (head ? r.replace(/\bHEAD\b/g, head) : r)), ...(head ? [head] : [])];
  const args = [...SCAN_GIT, "log", "-p", "--cc", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "--encoding=UTF-8", "-U0", "--src-prefix=a/", "--dst-prefix=b/", `--format=${COMMIT.replace(/\x1e/g, "%x1e")}${fmt}${SEP.replace(/\x1f/g, "%x1f")}`, ...revList];
  if (have.length) args.push("--not", ...have);
  const env = scanEnv();
  let out: string;
  try {
    out = (await run("git", args, { cwd, encoding: "utf8", maxBuffer: limits.bytes, timeout: limits.ms, env })).stdout;
  } catch (e) {
    const x = e as { killed?: boolean; code?: string; signal?: string };
    if (x.killed || x.signal || x.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw new Error(`there is too much to scan (over ${Math.round(limits.ms / 1000)} seconds or ${Math.round(limits.bytes / (1 << 20))} MB)`);
    }
    throw e;
  }
  const hits: Hit[] = [];
  const covered: string[] = [];
  let commits = 0;
  const identity = (who: string, name: string, email: string, where: string) => {
    hits.push(...scanLine(name, where, ctx));
    if (!emailAllowed(email, ctx.allowEmails)) hits.push({ where, rule: `${who} email that isn't a GitHub noreply address or one allowed in the recipe`, masked: `…@… (${email.length} characters)` });
  };
  for (const c of out.split(COMMIT).slice(1)) {
    const parts = c.split(SEP);
    const [full, sha, an, ae, cn, ce, body] = parts;
    const diff = parts.slice(7).join(SEP);
    commits++;
    covered.push(full);
    identity("an author", an ?? "", ae ?? "", `the author of commit ${sha}`);
    identity("a committer", cn ?? "", ce ?? "", `the committer of commit ${sha}`);
    for (const l of (body ?? "").split("\n")) hits.push(...scanLine(l, `the message of commit ${sha}`, ctx));
    hits.push(...scanDiff(diff ?? "", `commit ${sha}`, ctx));
  }
  // Annotated tags: their own tagger and message go with them.
  const haveSet = new Set(have);
  const tagFmt = ["%(objectname)", "%(objecttype)", "%(refname:short)", "%(taggername)", "%(taggeremail:trim)", "%(contents)"].join(SEP.replace(/\x1f/g, "%1f"));
  const tagsOut = await run("git", [...SCAN_GIT, "for-each-ref", `--format=${COMMIT.replace(/\x1e/g, "%1e")}${tagFmt}`, "refs/"], { cwd, encoding: "utf8", maxBuffer: 64 << 20, timeout: limits.ms, env }).then((r) => r.stdout);
  for (const t of tagsOut.split(COMMIT).slice(1)) {
    const [obj, type, name, tn, te, ...rest] = t.split(SEP);
    if (type !== "tag" || haveSet.has(obj)) continue;
    covered.push(obj);
    identity("a tagger", tn ?? "", te ?? "", `the tagger of tag ${name}`);
    for (const l of rest.join(SEP).split("\n")) hits.push(...scanLine(l, `the message of tag ${name}`, ctx));
  }
  return { hits, commits, whole: have.length === 0, have, covered };
}

/** The step environment's base: what a worker session gets from this process, and the ssh agent (for git over ssh). */
export const STEP_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR", "SSH_AUTH_SOCK"];

/**
 * Why a variable may not be passed through to steps, or null when it may: none that steer Hecate, git, node or the
 * dynamic loader, none of Hecate's or Claude's credentials, and none the allow-list already sets.
 */
export function passEnvRefused(name: string): string | null {
  if (STEP_ENV.includes(name)) return "it is always passed";
  if (/^(?:HECATE_|GIT_|ANTHROPIC_|CLAUDE_|NODE_|NPM_CONFIG_|DYLD_|LD_)/i.test(name)) return "it steers Hecate, git, node or the loader, or holds Hecate's or Claude's credentials";
  if (["IFS", "PS4", "BASH_ENV", "ENV", "ZDOTDIR", "PROMPT_COMMAND", "SHELLOPTS", "BASHOPTS", "PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "PERL5LIB", "PERL5OPT", "PERLLIB", "RUBYOPT", "RUBYLIB", "SSH_ASKPASS"].includes(name.toUpperCase())) {
    return "it changes what a shell or interpreter runs";
  }
  return null;
}

/** A step's environment: the allow-list, then the variables the recipe names to pass through, then Hecate's own. */
export function stepEnv(extra: Record<string, string>, passEnv: readonly string[] = []): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of [...STEP_ENV, ...passEnv.filter((n) => !passEnvRefused(n))]) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  return { ...env, ...extra };
}

/**
 * One command, with /bin/sh in the project, as him; its exit (null when stopped) and the last lines of its output.
 * Its environment is the allow-list plus `env` (never the runner's whole environment).
 */
export async function runStep(command: string, cwd: string, env: Record<string, string>, timeoutMs: number, signal?: AbortSignal, passEnv: readonly string[] = []): Promise<{ exit: number | null; tail: string; ms: number; timedOut: boolean }> {
  const t0 = Date.now();
  let out = "";
  let timedOut = false;
  const child = spawn("/bin/sh", ["-c", command], { cwd, env: stepEnv(env, passEnv), detached: true, stdio: ["ignore", "pipe", "pipe"] });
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

/** package.json's scripts in the project folder, or none. */
function npmScripts(projectPath: string): Record<string, string> {
  try {
    const s = JSON.parse(readFileSync(join(projectPath, "package.json"), "utf8")).scripts;
    return s && typeof s === "object" ? Object.fromEntries(Object.entries(s).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  } catch {
    return {};
  }
}

/** The npm script a command part runs (npm test, npm run x, yarn x, pnpm run x), with npm's own lifecycle names. */
function scriptNames(words: string[]): string[] {
  const [tool, sub, name] = words;
  if (!["npm", "yarn", "pnpm", "bun"].includes(tool)) return [];
  if (["run", "run-script", "rum", "urn"].includes(sub ?? "")) return name && !name.startsWith("-") ? [name] : [];
  if (["test", "t", "tst", "start", "stop", "restart"].includes(sub ?? "")) return [{ t: "test", tst: "test" }[sub as "t"] ?? sub!];
  if (["install", "i", "ci", "add"].includes(sub ?? "") || (tool !== "npm" && !sub)) return ["preinstall", "install", "postinstall", "prepare"];
  if (tool !== "npm" && sub && !sub.startsWith("-")) return [sub];
  return [];
}

/** A file small enough to read for the paths it names (a shell script a step runs). */
function scriptText(projectPath: string, rel: string): string | null {
  try {
    const p = join(projectPath, rel);
    const st = statSync(p);
    if (!st.isFile() || st.size > 64 * 1024) return null;
    const text = readFileSync(p, "utf8");
    return /^#!/.test(text) || /\.(?:sh|bash|zsh|command)$/.test(rel) ? text : null;
  } catch {
    return null;
  }
}

/**
 * The files a recipe runs, as far as can be followed: every word of a step that is a path in the project (and the
 * paths a shell script so named names in turn, two levels), package.json and .npmrc for a step that runs npm, npx,
 * node, yarn, pnpm or bun, the npm scripts it names (with their pre and post scripts, followed through `npm run`
 * inside them, and the files they name), and the Makefile for make.
 */
export function recipeFiles(projectPath: string, steps: string[]): string[] {
  const out = new Set<string>();
  const scripts = npmScripts(projectPath);
  const seenScripts = new Set<string>();
  const follow = (command: string, depth: number) => {
    for (const p of namedPaths(projectPath, command)) {
      if (out.has(p)) continue;
      out.add(p);
      const text = depth < 2 ? scriptText(projectPath, p) : null;
      if (text) follow(text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n"), depth + 1);
    }
    for (const part of command.split(/&&|\|\||[;|&()\n]/)) {
      const words = part.trim().split(/\s+/).filter((w) => !/^\w+=/.test(w));
      const first = words[0];
      if (["npm", "npx", "node", "yarn", "pnpm", "bun"].includes(first)) {
        out.add("package.json");
        if (existsSync(join(projectPath, ".npmrc"))) out.add(".npmrc");
      }
      if (first === "make" || first === "gmake") for (const m of ["Makefile", "makefile", "GNUmakefile"]) if (existsSync(join(projectPath, m))) out.add(m);
      for (const name of scriptNames(words)) {
        for (const n of [`pre${name}`, name, `post${name}`]) {
          if (seenScripts.has(n) || !(n in scripts) || depth > 4) continue;
          seenScripts.add(n);
          follow(scripts[n], depth + 1);
        }
      }
    }
  };
  for (const step of steps) follow(step, 0);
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

/**
 * What git itself would run or obey in the project, outside the tracked files a task's diff shows: the repo's config
 * (and a worktree's), everything under .git/hooks and .git/info, the folder core.hooksPath points at, and that
 * setting itself. Each entry is a name (relative to the project when inside it) and a hash of the content, with
 * ":x" for an executable. The hub compares it with the project's approved baseline; any difference is a warning.
 * Null when the folder isn't a git repo. Read every 2 s while a result page is open, so a file is hashed again only
 * when its inode, size, change or modification time (in nanoseconds) moved.
 */
const metaHashes = new Map<string, { stat: string; hash: string }>();
const META_BUDGET = 2000;
/** The entry a snapshot gets when .git held more than it reads: it differs every time, so a ship always warns. */
export const META_TRUNCATED = `.git (more than ${META_BUDGET} files; not all read)`;

export function gitMetaSnapshot(projectPath: string): [string, string][] | null {
  const g = (args: string[]) => {
    const r = spawnSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: projectPath,
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    return r.status === 0 ? r.stdout : null;
  };
  const gitDir = g(["rev-parse", "--absolute-git-dir"])?.trim();
  if (!gitDir) return null;
  const common = resolve(projectPath, g(["rev-parse", "--git-common-dir"])?.trim() || gitDir);
  const hooks = resolve(projectPath, g(["rev-parse", "--git-path", "hooks"])?.trim() || join(common, "hooks"));
  const out = new Map<string, string>();
  const name = (p: string) => {
    const rel = relative(projectPath, p);
    return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : p;
  };
  let budget = META_BUDGET;
  let truncated = false;
  const seenDirs = new Set<string>();
  // Links are followed (a linked hooks folder or file is read where it points), each folder once.
  const add = (p: string, depth = 0) => {
    if (budget-- <= 0) {
      truncated = true;
      return;
    }
    let st;
    try {
      st = lstatSync(p, { bigint: true });
      if (st.isSymbolicLink()) {
        out.set(`${name(p)} (link)`, readlinkSync(p));
        st = statSync(p, { bigint: true });
      }
    } catch {
      return;
    }
    if (st.isDirectory()) {
      let real: string;
      try {
        real = realpathSync(p);
      } catch {
        return;
      }
      if (depth > 4 || seenDirs.has(real)) return;
      seenDirs.add(real);
      for (const e of readdirSync(p).sort()) add(join(p, e), depth + 1);
    } else if (st.isFile()) {
      const stat = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
      let hash = metaHashes.get(p)?.stat === stat ? metaHashes.get(p)!.hash : null;
      if (hash === null) {
        hash = st.size > 4n << 20n ? `size:${st.size}:${st.mtimeNs}:${st.ctimeNs}` : createHash("sha256").update(readFileSync(p)).digest("hex");
        if (metaHashes.size > 20_000) metaHashes.clear();
        metaHashes.set(p, { stat, hash });
      }
      out.set(name(p), `${hash}${st.mode & 0o111n ? ":x" : ""}`);
    }
  };
  // What decides what runs first (config, the files it includes, hooks, submodules' own), info/ last, so filling
  // info/ can't use up the budget before the hooks are read.
  add(join(common, "config"));
  add(join(common, "config.worktree"));
  add(join(gitDir, "config.worktree"));
  // Files the repo's config includes (include.path, includeIf.*.path), named even before they exist.
  const listed = (g(["config", "--includes", "--list", "--show-origin", "-z"]) ?? "").split("\0");
  for (let i = 0; i + 1 < listed.length; i += 2) {
    const origin = listed[i].startsWith("file:") ? resolve(projectPath, listed[i].slice(5)) : null;
    if (origin && origin !== join(common, "config")) add(origin);
    const [key, ...rest] = listed[i + 1].split("\n");
    const value = rest.join("\n");
    if (origin && /^include(?:if\..*)?\.path$/i.test(key) && value && !value.startsWith("~")) add(resolve(dirname(origin), value));
  }
  add(join(common, "hooks"));
  if (hooks !== join(common, "hooks")) add(hooks);
  // Submodules keep their own config and hooks under .git/modules/<name>/ (and nested ones under its modules/).
  const modules = (dir: string, depth: number) => {
    if (depth > 3) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const m of names) {
      add(join(dir, m, "config"));
      add(join(dir, m, "hooks"));
      modules(join(dir, m, "modules"), depth + 1);
    }
  };
  modules(join(common, "modules"), 0);
  add(join(common, "info"));
  out.set("core.hooksPath", name(hooks));
  // Too many files to read them all: never the same twice, so it always warns and auto-ship holds.
  if (truncated) out.set(META_TRUNCATED, `unread:${randomUUID()}`);
  return [...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The entries of two snapshots that differ (added, removed or changed). */
export function gitMetaChanged(before: [string, string][] | null, now: [string, string][] | null): string[] {
  const a = new Map(before ?? []);
  const b = new Map(now ?? []);
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
}

/** Files that decide what runs as him, whatever the recipe says: build scripts, hooks, CI. */
const ALWAYS_RISKY: [RegExp, string][] = [
  [/(?:^|\/)package\.json$/, "npm scripts and dependencies"],
  [/(?:^|\/)\.npmrc$/, "npm settings"],
  [/(?:^|\/)(?:GNUmakefile|[Mm]akefile)$|\.mk$/, "make"],
  [/(?:^|\/)\.(?:githooks|husky)\//, "git hooks"],
  [/^\.git\/hooks\//, "git hooks"],
  [/(?:^|\/)(?:\.pre-commit-config\.ya?ml|lefthook(?:-local)?\.ya?ml|\.lefthook(?:-local)?\.ya?ml|\.simple-git-hooks(?:\.c?js|\.json)?)$/, "git hooks"],
  [/^\.github\/(?:workflows|actions)\//, "CI"],
  [/^(?:\.gitlab-ci\.ya?ml|\.travis\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|Jenkinsfile|\.drone\.ya?ml|appveyor\.ya?ml|codemagic\.ya?ml)$/, "CI"],
  [/^\.(?:circleci|buildkite)\//, "CI"],
  [/(?:^|\/)(?:tsconfig[^/]*\.json|jsconfig\.json|(?:vite|vitest|webpack|rollup|esbuild|babel|jest|playwright|eslint|postcss|tailwind|next|nuxt|svelte|astro|metro)\.config\.[cm]?[jt]s|\.babelrc(?:\.[a-z]+)?|\.eslintrc(?:\.[a-z]+)?)$/, "build settings"],
  [/(?:^|\/)(?:Package\.swift|project\.yml|[^/]+\.xcconfig|build\.rs|Cargo\.toml|setup\.py|setup\.cfg|pyproject\.toml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|CMakeLists\.txt|Rakefile|Gemfile|\.envrc|\.gitmodules|\.gitattributes)$/, "build settings"],
  [/(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Package\.resolved)$/, "dependencies (their install scripts run)"],
];

/** Tests the recipe's test step runs as him: warned about, not a reason to hold auto-ship (they are the task's code by design). */
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|Tests)\/|\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py|rb|[cm]?[jt]s)$/;

export interface RiskyFile {
  file: string;
  why: string;
  /** Shown before Ship runs, but no reason for auto-ship to hold back (a test file). */
  warnOnly?: true;
}

/**
 * The files a task changed that can change what a ship runs as him: anything executable (or a symlink), npm's
 * package.json and .npmrc, Makefiles, git hook folders and hook managers' settings, CI settings, and the files the
 * recipe's steps and privacy check resolve to (recipeFiles). `mode` gives a file's git mode in the task's commit
 * (100755, 120000), when known; otherwise the file in the folder is looked at.
 */
export function riskyChanges(projectPath: string, steps: string[], privacyCheck: string | null, changed: string[], mode?: (file: string) => string | null): RiskyFile[] {
  const out = new Map<string, string>();
  const runs = recipeFiles(projectPath, privacyCheck ? [...steps, privacyCheck] : steps);
  for (const f of changed) {
    const named = runs.find((p) => f === p || f.startsWith(p + "/"));
    if (named) {
      out.set(f, "the recipe runs it");
      continue;
    }
    const rule = ALWAYS_RISKY.find(([re]) => re.test(f));
    if (rule) {
      out.set(f, rule[1]);
      continue;
    }
    const m = mode?.(f) ?? null;
    if (m === "100755") out.set(f, "executable");
    else if (m === "120000") out.set(f, "a symlink");
    else if (m === null) {
      try {
        const st = statSync(join(projectPath, f), { throwIfNoEntry: false });
        if (st?.isFile() && st.mode & 0o111) out.set(f, "executable");
      } catch {
        // gone
      }
    }
    if (!out.has(f) && TEST_FILE.test(f)) out.set(f, "a test (the test step runs it as you)");
  }
  return [...out].map(([file, why]) => (why.startsWith("a test") ? { file, why, warnOnly: true as const } : { file, why }));
}

/** Before a step: null to go ahead, or why it is refused (with nothing secret in it). */
export async function privacyGate(
  command: string,
  r: ShipRun,
  o: { lookup: Lookup; stepTimeoutMs: number; signal?: AbortSignal; scanLimits?: { ms: number; bytes: number }; cache?: Map<string, Promise<Visibility>>; lsRemote?: LsRemote; guard?: Guard; auto?: boolean },
): Promise<string | null> {
  if (pushesElsewhere(command)) return "pushes from another folder aren't checked; put that in that project's own recipe";
  const privateUrls = new Set<string>();
  const targets = await publicTargets(r.path, command, o.lookup, o.cache, privateUrls);
  const state: Omit<GuardState, "git" | "ownHooks"> = { private: [...privateUrls], public: [] };
  // Until a scan passes, the guard lets a push go only to the private remotes.
  o.guard?.write(state, r.path, process.env.PATH);
  if (!targets.length) return null;
  const why = `it can push to ${targets.map((t) => t.where).join("; ")}, which counts as public`;
  // A step's scripts and the task code it runs can push past any check, so nothing reaches a public repo unless he
  // pressed Ship himself.
  if (o.auto) return `${why}, and auto-ship never ships where something public can be pushed to. Press Ship to run it yourself.`;
  if (r.privacyCheck) {
    // The worker can't weaken the check by rewriting it.
    const touched = changedAmong(r.changed ?? [], recipeFiles(r.path, [r.privacyCheck]));
    if (touched) return `${why}, and the task changed the privacy check (${touched}). Read the change, then fix the check or ship by hand.`;
    // Its output isn't kept: it may quote what it found.
    const c = await runStep(r.privacyCheck, r.path, { ...r.env, ...(o.guard?.env(process.env.PATH) ?? {}) }, o.stepTimeoutMs, o.signal, r.passEnv ?? []);
    if (c.exit !== 0) return `${why}, and the project's privacy check (${r.privacyCheck}) ${c.exit === null ? "didn't finish" : `exited ${c.exit}`}. Run it yourself to see what it found.`;
  }
  const hits: Hit[] = [];
  const seen = new Set<string>();
  const ctx: ScanContext = { allowEmails: r.allowEmails ?? [] };
  for (const t of targets) {
    const key = t.urls.join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const s = await scanOutgoing(r.path, t.urls, o.scanLimits, o.lsRemote, ctx);
      hits.push(...s.hits);
      if (t.urls.length) state.public.push({ urls: t.urls, have: s.have, covered: s.covered });
    } catch (e) {
      const first = String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200);
      return `${why}, and the privacy scan couldn't run (${first}), so nothing more was run.`;
    }
  }
  if (!hits.length) {
    o.guard?.write(state, r.path, process.env.PATH);
    return null;
  }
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
  // A folder only Hecate writes (under its home, which the worker sandbox can't reach): the git wrapper, the hooks,
  // and what the pre-push hook allows.
  const guard = new Guard(join(o.guardRoot ?? join(home(), "ship-guard"), `${ship.id.replace(/[^\w-]/g, "")}-${randomUUID().slice(0, 8)}`));
  // While the runner is alive a report is retried until the hub takes it; once it stops, a few more tries.
  const post = (path: string, body: unknown) => retry(() => hub.call("POST", `/v1/ships/${ship.id}/${path}`, body), () => !o.signal?.aborted, o.retryMs);
  const finish = async (state: "passed" | "failed" | "refused", step: number | null, note: string | null) => {
    await post("finish", { state, step, note });
    return state;
  };
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
  try {
    for (const [i, command] of r.steps.entries()) {
      const label = `Step ${i + 1} (${command})`;
      if (o.signal?.aborted) return await finish("failed", i, `The runner stopped before ${lower(label)}.`);
      let refused: string | null;
      try {
        refused = await privacyGate(command, r, { lookup, stepTimeoutMs, signal: o.signal, scanLimits: o.scanLimits, cache, lsRemote: o.lsRemote, guard, auto: ship.trigger === "auto" });
      } catch (e) {
        refused = `the privacy gate couldn't decide (${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200)})`;
      }
      if (refused) return await finish("refused", i, `Refused before ${lower(label)}: ${refused}`);
      const s = await runStep(command, r.path, { ...r.env, ...guard.env(process.env.PATH) }, stepTimeoutMs, o.signal, r.passEnv ?? []);
      await post("steps", { run: command, exit: s.exit, tail: s.tail, ms: s.ms });
      if (s.exit !== 0) {
        const how = s.timedOut ? `took longer than ${Math.round(stepTimeoutMs / 60_000) || "a few"} minutes and was stopped` : s.exit === null ? "was stopped (the runner stopped)" : `failed with exit ${s.exit}`;
        return await finish("failed", i, `${label} ${how}; nothing after it ran.`);
      }
    }
    return await finish("passed", null, null);
  } finally {
    guard.remove();
  }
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
