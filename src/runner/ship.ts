// Runs a ship: the project's recipe, his own commands, one after another with /bin/sh in the project folder, as him
// and outside the worker sandbox (he chose them; no agent wrote them). The first step that fails ends it.
//
// The privacy gate: before a step that pushes (git push, gh repo sync, gh release create), it works out whether the
// repo it goes to is public. Anything it can't tell counts as public. For a public repo the project's own privacy
// check runs (a non-zero exit refuses), then a built-in scan of what would be pushed (the added lines and the
// outgoing commit messages) for things that must never be public: home folder paths, tailnet hosts and addresses,
// Gmail addresses, Anthropic keys, GitHub tokens, private keys. A hit, or a scan that can't run, refuses the ship
// before the push: the note names the file and line and the rule, and never holds the value itself.
import { execFile, spawn } from "node:child_process";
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
/** Hits named in a note; more are counted. */
const NOTE_HITS = 5;

export type Visibility = "public" | "private" | "unknown";
/** Whether a GitHub repo is private. Injectable for tests. */
export type Lookup = (owner: string, repo: string) => Promise<Visibility>;

export interface ShipOptions {
  lookup?: Lookup;
  stepTimeoutMs?: number;
  signal?: AbortSignal;
}

/** Whether a step pushes somewhere: a git push anywhere in it, or the gh commands that publish. */
export function pushes(command: string): boolean {
  return /\bgit\b[^;&|\n]*\bpush\b/.test(command) || /\bgh\s+repo\s+sync\b/.test(command) || /\bgh\s+release\s+create\b/.test(command);
}

const unquote = (t: string) => t.replace(/^["']|["']$/g, "");

/** Where a push step goes: a GitHub repo named with -R/--repo (gh), or a git remote (a name, a URL or a path). */
export function pushTarget(command: string): { repo: string } | { remote: string } {
  const gh = command.match(/\bgh\s+(?:repo\s+sync|release\s+create)\b.*?(?:-R|--repo)(?:=|\s+)["']?([\w.-]+\/[\w.-]+)/);
  if (gh) return { repo: gh[1] };
  const at = command.search(/\bpush\b/);
  if (/\bgit\b/.test(command.slice(0, at)) && at >= 0) {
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

const git = async (cwd: string, args: string[], maxBuffer = 16 << 20) => (await run("git", args, { cwd, encoding: "utf8", maxBuffer, timeout: 120_000 })).stdout;
const gitOr = async (cwd: string, args: string[]) => {
  try {
    return (await git(cwd, args)).trim() || null;
  } catch {
    return null;
  }
};

/**
 * Whether the push goes to a public repo, and how to say where. Private only when every URL it pushes to is a
 * GitHub repo that GitHub says is private.
 */
export async function pushIsPublic(cwd: string, command: string, lookup: Lookup): Promise<{ isPublic: boolean; where: string; remote: string | null }> {
  const target = pushTarget(command);
  let urls: string[];
  let remote: string | null = null;
  if ("repo" in target) urls = [`https://github.com/${target.repo}`];
  else if (/[/:]/.test(target.remote)) urls = [target.remote];
  else {
    remote = target.remote;
    // The push URLs (pushurl and pushInsteadOf applied), all of them.
    urls = ((await gitOr(cwd, ["remote", "get-url", "--push", "--all", remote])) ?? "").split("\n").filter(Boolean);
  }
  if (!urls.length) return { isPublic: true, where: `remote ${remote}, whose address couldn't be read`, remote };
  for (const url of urls) {
    const gh = githubRepo(url);
    // A URL is never quoted in the note: it may name a private host.
    if (!gh) return { isPublic: true, where: "a repo that isn't on GitHub, whose visibility can't be checked", remote };
    const v = await lookup(gh.owner, gh.repo);
    if (v !== "private") return { isPublic: true, where: `github.com/${gh.owner}/${gh.repo}${v === "unknown" ? ", whose visibility couldn't be checked" : ""}`, remote };
  }
  return { isPublic: false, where: urls.map((u) => `github.com/${githubRepo(u)!.owner}/${githubRepo(u)!.repo}`).join(", "), remote };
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

export interface Hit {
  /** file:line, or the commit whose message it is in. */
  where: string;
  rule: string;
  /** The match with what identifies it taken out, and its length. */
  masked: string;
}

/** The rules' hits in one line of text. */
export function scanLine(text: string, where: string): Hit[] {
  const hits: Hit[] = [];
  for (const r of RULES) {
    for (const m of text.matchAll(r.re)) {
      if (r.name === "a home folder path" && PLACEHOLDER_HOMES.has(m[1].toLowerCase())) continue;
      hits.push({ where, rule: r.name, masked: `${r.show(m[0])} (${m[0].length} characters)` });
    }
  }
  return hits;
}

/** The hits in the added lines of a unified diff, each with its file and line in the new version. */
export function scanDiff(diff: string): Hit[] {
  const hits: Hit[] = [];
  let file = "";
  let line = 0;
  let header = false;
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ")) {
      header = true;
      continue;
    }
    if (header) {
      if (l.startsWith("+++ ")) file = unquote(l.slice(4)).replace(/^b\//, "");
      const hunk = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        header = false;
        line = Number(hunk[1]);
      }
      continue;
    }
    const hunk = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) line = Number(hunk[1]);
    else if (l.startsWith("+")) hits.push(...scanLine(l.slice(1), `${file}:${line++}`));
    else if (l.startsWith(" ")) line++;
  }
  return hits;
}

/**
 * What would be pushed, from where it would start: the branch's upstream, else <remote>/<branch>, else where it
 * left the remote's default branch. With none of those, everything (the whole tracked tree and all its history).
 */
async function pushBase(cwd: string, remote: string): Promise<string | null> {
  const upstream = await gitOr(cwd, ["rev-parse", "--verify", "--quiet", "@{upstream}"]);
  if (upstream) return upstream;
  const branch = await gitOr(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  if (branch) {
    const same = await gitOr(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${branch}`]);
    if (same) return same;
  }
  const head = (await gitOr(cwd, ["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`])) ?? null;
  for (const ref of [head, `refs/remotes/${remote}/main`, `refs/remotes/${remote}/master`]) {
    if (!ref || !(await gitOr(cwd, ["rev-parse", "--verify", "--quiet", ref]))) continue;
    const base = await gitOr(cwd, ["merge-base", "HEAD", ref]);
    if (base) return base;
  }
  return null;
}

/** Scans what a push from this repo's HEAD would send. Throws when git can't say (the caller refuses). */
export async function scanOutgoing(cwd: string, remote: string): Promise<{ hits: Hit[]; whole: boolean }> {
  const base = await pushBase(cwd, remote);
  // Textconv, external diff and the pager are off, so the repo's own config can't change what is scanned.
  const safe = [...SAFE_GIT, "-c", "core.quotePath=false"];
  const from = base ?? (await git(cwd, ["hash-object", "-t", "tree", "/dev/null"])).trim();
  const diff = await git(cwd, [...safe, "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "-U0", "--src-prefix=a/", "--dst-prefix=b/", from, "HEAD"], 512 << 20);
  const hits = scanDiff(diff);
  const log = await git(cwd, [...safe, "log", "--no-color", "--format=%h%x1f%B%x1e", base ? `${base}..HEAD` : "HEAD"], 256 << 20);
  for (const c of log.split("\x1e")) {
    const [sha, body] = c.replace(/^\n/, "").split("\x1f");
    if (!sha || body === undefined) continue;
    for (const l of body.split("\n")) hits.push(...scanLine(l, `the message of commit ${sha}`));
  }
  return { hits, whole: base === null };
}

/** One command, with /bin/sh in the project, as him; its exit (null when stopped) and the last lines of its output. */
export async function runStep(command: string, cwd: string, env: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<{ exit: number | null; tail: string; ms: number; timedOut: boolean }> {
  const t0 = Date.now();
  let out = "";
  let timedOut = false;
  const child = spawn("/bin/sh", ["-c", command], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const take = (c: Buffer) => {
    out += c.toString();
    if (out.length > KEEP * 2) out = out.slice(-KEEP);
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
    return { exit: timedOut || signal?.aborted ? null : exit, tail: out.replace(/\s+$/, "").split("\n").slice(-TAIL_LINES).join("\n"), ms: Date.now() - t0, timedOut };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
  }
}

/** Before a push step: null to go ahead, or why it is refused (with nothing secret in it). */
export async function privacyGate(command: string, r: ShipRun, o: { lookup: Lookup; stepTimeoutMs: number; signal?: AbortSignal }): Promise<string | null> {
  const target = await pushIsPublic(r.path, command, o.lookup);
  if (!target.isPublic) return null;
  const why = `it pushes to ${target.where}, which counts as public`;
  if (r.privacyCheck) {
    // Its output isn't kept: it may quote what it found.
    const c = await runStep(r.privacyCheck, r.path, r.env, o.stepTimeoutMs, o.signal);
    if (c.exit !== 0) return `${why}, and the project's privacy check (${r.privacyCheck}) ${c.exit === null ? "didn't finish" : `exited ${c.exit}`}. Run it yourself to see what it found.`;
  }
  let scan: { hits: Hit[]; whole: boolean };
  try {
    scan = await scanOutgoing(r.path, target.remote ?? "origin");
  } catch (e) {
    const first = String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200);
    return `${why}, and the privacy scan couldn't run (${first}), so nothing was pushed.`;
  }
  if (!scan.hits.length) return null;
  const named = scan.hits.slice(0, NOTE_HITS).map((h) => `${h.where}: ${h.rule}, ${h.masked}`);
  const more = scan.hits.length > NOTE_HITS ? `; and ${scan.hits.length - NOTE_HITS} more` : "";
  return `${why}, and the privacy scan of ${scan.whole ? "the whole repo (no base to compare with was found)" : "what it would push"} found: ${named.join("; ")}${more}.`;
}

/** Runs a claimed ship to the end and tells the hub each step and how it ended. */
export async function runShip(hub: HubClient, ship: Ship, r: ShipRun, o: ShipOptions = {}): Promise<"passed" | "failed" | "refused"> {
  const lookup = o.lookup ?? ghLookup;
  const stepTimeoutMs = o.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const post = (path: string, body: unknown) => retry(() => hub.call("POST", `/v1/ships/${ship.id}/${path}`, body));
  const finish = async (state: "passed" | "failed" | "refused", step: number | null, note: string | null) => {
    await post("finish", { state, step, note });
    return state;
  };
  for (const [i, command] of r.steps.entries()) {
    const label = `Step ${i + 1} (${command})`;
    if (o.signal?.aborted) return finish("failed", i, `The runner stopped before ${label.charAt(0).toLowerCase() + label.slice(1)}.`);
    if (pushes(command)) {
      let refused: string | null;
      try {
        refused = await privacyGate(command, r, { lookup, stepTimeoutMs, signal: o.signal });
      } catch (e) {
        refused = `the privacy gate couldn't decide (${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200)})`;
      }
      if (refused) return finish("refused", i, `Refused before ${label.charAt(0).toLowerCase() + label.slice(1)}: ${refused}`);
    }
    const s = await runStep(command, r.path, r.env, stepTimeoutMs, o.signal);
    await post("steps", { run: command, exit: s.exit, tail: s.tail, ms: s.ms });
    if (s.exit !== 0) {
      const how = s.timedOut ? `took longer than ${Math.round(stepTimeoutMs / 60_000) || "a few"} minutes and was stopped` : s.exit === null ? "was stopped (the runner stopped)" : `failed with exit ${s.exit}`;
      return finish("failed", i, `${label} ${how}; nothing after it ran.`);
    }
  }
  return finish("passed", null, null);
}

/** The hub may be restarting: a report is tried for about a minute before it gives up. */
async function retry<T>(fn: () => Promise<T>, tries = 12): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || /: 4\d\d /.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
