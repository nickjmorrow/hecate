// The git-level push guard for ship steps. The privacy gate (ship.ts) scans before each step; this makes the step's
// own pushes answer to that scan, whatever wrote them (a script, an npm script, a Makefile, a hook). Each step runs
// with:
//  - core.hooksPath set through the environment (GIT_CONFIG_COUNT) to a folder Hecate writes for the ship, outside
//    anything a worker can write (the step itself runs as him and could, which is why this is a guard against
//    ordinary pushes and not a fence). Its pre-push hook (the `main` below) lets a push through only when its URL is one
//    the gate checked: private on GitHub, or public and scanned, with every commit (and annotated tag) it would send
//    in the set that scan covered. Everything else is denied. The project's own hooks are chained in after it.
//  - a `git` first on PATH (ship-git-wrapper.sh) that refuses the cheap ways past the hook: --no-verify and its
//    abbreviations, a hooks path, alias or include set with -c, GIT_CONFIG_PARAMETERS or GIT_CONFIG_COUNT, an alias
//    that pushes (quotes taken out before it is read), an argument that pushes past the hook (rebase --exec,
//    submodule foreach), send-pack, receive-pack and http-push; it puts Hecate's hooks setting back if a step dropped
//    it. The project's own hooks run with it first on PATH too.
// What still gets past (said in the README and on the recipe screen): git by its full path or found through git's own
// exec-path (a shell alias, a hook, rebase --exec) with --no-verify; a cleared environment (env -i, a subprocess with
// its own env, PATH reset with GIT_CONFIG_COUNT unset); a script that rewrites the guard's files; tools that push
// without git (libgit2, JGit, isomorphic-git); anything that talks to GitHub's API (gh, curl). A step's own scripts
// and any task code a step runs are trusted code.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** owner/repo from a GitHub URL (https, ssh or scp form), or null for anything else. */
export function githubRepo(url: string): { owner: string; repo: string } | null {
  const m = url.trim().match(/^(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/(?:[^@/\s]+@)?|[^@/\s]+@)?github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** What the pre-push hook allows, written before each step. */
export interface GuardState {
  /** The git the wrapper and the hook run. */
  git: string;
  /** Push URLs GitHub says are private: anything may go there. */
  private: string[];
  /** Public push URLs that were scanned: what each already has, and the commits and tags the scan covered. */
  public: { urls: string[]; have: string[]; covered: string[] }[];
  /** The project's own hooks folder, chained in after Hecate's checks. */
  ownHooks: string | null;
  /** The wrapper's folder, put first on PATH for the project's own hooks. */
  bin?: string;
}

const HOOKS = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg",
  "commit-msg", "post-commit", "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-receive", "update",
  "proc-receive", "post-receive", "post-update", "reference-transaction", "push-to-checkout", "pre-auto-gc",
  "post-rewrite", "sendemail-validate", "fsmonitor-watchman", "p4-changelist", "p4-prepare-changelist",
  "p4-post-changelist", "p4-pre-submit", "post-index-change",
]; // prettier-ignore

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The real git: the first on PATH that isn't the wrapper. */
export function realGit(path: string | undefined, skip: string): string {
  for (const dir of (path ?? "").split(delimiter)) {
    if (!dir || resolve(dir) === resolve(skip)) continue;
    const g = join(dir, "git");
    try {
      if (statSync(g).isFile()) return g;
    } catch {
      // not here
    }
  }
  return "/usr/bin/git";
}

/** Git commands that are built in (an alias can't take their name), so the wrapper needn't look for an alias. */
/** What a step could set to run its own code inside the pre-push hook's node; the hook runs without them. */
export const NODE_UNSET = ["NODE_OPTIONS", "NODE_PATH", "NODE_REPL_EXTERNAL_MODULE", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "DYLD_FRAMEWORK_PATH", "LD_PRELOAD", "LD_LIBRARY_PATH"];

const BUILTINS = new Set("add am apply archive bisect blame branch bundle cat-file check-ignore checkout cherry cherry-pick clean clone commit config count-objects describe diff diff-files diff-index diff-tree fetch for-each-ref format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree merge merge-base mv notes pull rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var version worktree write-tree".split(" "));

/** The `git` put first on PATH for a step: ship-git-wrapper.sh filled in. POSIX sh, so a build's many git calls stay cheap. */
function wrapper(git: string, hooks: string): string {
  return readFileSync(new URL("./ship-git-wrapper.sh", import.meta.url), "utf8")
    .replaceAll("@REAL@", sq(git))
    .replaceAll("@HOOKS@", sq(hooks))
    .replaceAll("@BUILTINS@", [...BUILTINS].join("|"));
}

/** A Hecate-owned folder for one ship: bin/git (the wrapper), hooks/ and the state the pre-push hook reads. */
export class Guard {
  readonly dir: string;
  readonly bin: string;
  readonly hooks: string;
  readonly stateFile: string;
  git = "/usr/bin/git";

  constructor(dir: string) {
    this.dir = dir;
    this.bin = join(dir, "bin");
    this.hooks = join(dir, "hooks");
    this.stateFile = join(dir, "state.json");
    mkdirSync(this.bin, { recursive: true, mode: 0o700 });
    mkdirSync(this.hooks, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }

  /** The environment a step adds on top of its allow-list: the wrapper first on PATH, the hooks folder, the state. */
  env(path: string | undefined): Record<string, string> {
    return {
      PATH: [this.bin, ...(path ?? "").split(delimiter).filter((d) => d && resolve(d) !== resolve(this.bin))].join(delimiter),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: this.hooks,
    };
  }

  /** Before a step: what the hook allows, the wrapper, and the project's own hooks chained in. */
  write(state: Omit<GuardState, "git" | "ownHooks">, projectPath: string, path: string | undefined): void {
    this.git = realGit(path, this.bin);
    const ownHooks = projectHooks(this.git, projectPath);
    const full: GuardState = { ...state, git: this.git, ownHooks, bin: this.bin };
    writeFileSync(this.stateFile, JSON.stringify(full), { mode: 0o600 });
    const gitPath = join(this.bin, "git");
    writeFileSync(gitPath, wrapper(this.git, this.hooks), { mode: 0o700 });
    chmodSync(gitPath, 0o700);
    rmSync(this.hooks, { recursive: true, force: true });
    mkdirSync(this.hooks, { recursive: true, mode: 0o700 });
    const hook = fileURLToPath(import.meta.url);
    for (const name of HOOKS) {
      const own = ownHooks ? join(ownHooks, name) : null;
      const ownRuns = !!own && isExecutable(own);
      let body: string | null = null;
      // The state's path is written into the hook, never taken from the environment a step controls.
      // Node by its full path, without the settings a step could use to load its own code into it.
      if (name === "pre-push") body = `#!/bin/sh\nexec /usr/bin/env ${NODE_UNSET.map((v) => `-u ${v}`).join(" ")} ${sq(process.execPath)} ${sq(hook)} pre-push ${sq(this.stateFile)} "$@"\n`;
      // The project's own hooks run with the wrapper first on PATH (git puts its exec-path first for hooks).
      else if (ownRuns) body = `#!/bin/sh\nPATH=${sq(this.bin)}:"$PATH"; export PATH\nexec ${sq(own!)} "$@"\n`;
      if (body) writeFileSync(join(this.hooks, name), body, { mode: 0o700 });
    }
  }

  remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

function isExecutable(p: string): boolean {
  try {
    const s = statSync(p);
    return s.isFile() && (s.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** The hooks folder git would use in the project without Hecate (its core.hooksPath, or .git/hooks). */
function projectHooks(git: string, projectPath: string): string | null {
  const r = spawnSync(git, ["-c", "core.fsmonitor=false", "rev-parse", "--git-path", "hooks"], { cwd: projectPath, encoding: "utf8", timeout: 10_000 });
  const out = r.status === 0 ? r.stdout.trim() : "";
  return out ? resolve(projectPath, out) : null;
}

const ZERO = /^0+$/;

/** Whether a push URL is one of these (exactly, or the same GitHub repo in another form). */
export function sameUrl(a: string, list: string[]): boolean {
  const ga = githubRepo(a);
  return list.some((b) => {
    if (a === b) return true;
    const gb = githubRepo(b);
    return !!ga && !!gb && `${ga.owner}/${ga.repo}`.toLowerCase() === `${gb.owner}/${gb.repo}`.toLowerCase();
  });
}

/**
 * The pre-push decision: null to let the push go, or why not. `lines` are git's pre-push input
 * (`<local ref> <local sha> <remote ref> <remote sha>`); `git` runs git in the repo being pushed.
 */
export function decide(state: GuardState, url: string, lines: string[], git: (args: string[], input?: string) => { ok: boolean; out: string }): string | null {
  if (sameUrl(url, state.private)) return null;
  const target = state.public.find((t) => sameUrl(url, t.urls));
  if (!target) return "this push goes somewhere Hecate didn't check before the step (only the project's own remotes, and where the step names, are checked)";
  const covered = new Set(target.covered);
  for (const line of lines) {
    const [localRef, localSha] = line.trim().split(/\s+/);
    if (!localSha || ZERO.test(localSha)) continue; // a delete sends nothing
    const type = git(["cat-file", "-t", localSha]);
    if (!type.ok) return `${localRef} can't be read`;
    if (type.out === "tag" && !covered.has(localSha)) return `the tag ${localRef} wasn't in the privacy scan (made during this step?)`;
    if (type.out !== "tag" && type.out !== "commit") return `${localRef} isn't a commit or a tag of one`;
    const peeled = git(["rev-parse", "--verify", "--quiet", `${localSha}^{commit}`]);
    if (!peeled.ok) return `${localRef} isn't a commit or a tag of one`;
    // Every commit this would send that the remote doesn't have must be one the scan read.
    const sent = git(["rev-list", "--stdin"], [peeled.out, ...target.have.map((h) => `^${h}`)].join("\n") + "\n");
    if (!sent.ok) return `what ${localRef} would send couldn't be listed`;
    const missing = sent.out.split("\n").filter(Boolean).find((c) => !covered.has(c));
    if (missing) return `commit ${missing.slice(0, 12)} on ${localRef} wasn't in the privacy scan before this step (a commit made during the step is pushed from a later step)`;
  }
  return null;
}

/**
 * The state file a hook was written with, if it is one Hecate wrote: a plain file in a ship-guard folder, owned by
 * this user and readable by no one else. Null otherwise.
 */
export function trustedState(path: string): GuardState | null {
  try {
    const st = lstatSync(path);
    const dir = lstatSync(dirname(path));
    if (!st.isFile() || basename(path) !== "state.json") return null;
    if (typeof process.getuid === "function" && (st.uid !== process.getuid() || dir.uid !== process.getuid())) return null;
    if ((st.mode & 0o077) !== 0 || (dir.mode & 0o077) !== 0) return null;
    if (basename(dirname(dirname(path))) !== "ship-guard") return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Runs as the pre-push hook: Hecate's decision, then the project's own pre-push hook with the same input. */
async function main(statePath: string, argv: string[]): Promise<number> {
  const [, url = ""] = argv;
  const input = await new Promise<string>((res) => {
    let s = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => res(s));
    process.stdin.on("error", () => res(s));
  });
  const state = trustedState(statePath);
  if (!state) {
    process.stderr.write("hecate: push refused: the ship's privacy guard state can't be read.\n");
    return 1;
  }
  // As the scan reads: no replace refs, grafts or commit-graph, no system or global config.
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.commitGraph=false", "--no-pager"];
  const git = (args: string[], stdin?: string) => {
    const r = spawnSync(state.git, [...safe, ...args], {
      input: stdin,
      encoding: "utf8",
      maxBuffer: 256 << 20,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: "/dev/null" },
    });
    return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
  };
  const why = decide(state, url, input.split("\n").filter((l) => l.trim()), git);
  if (why) {
    process.stderr.write(`hecate: push refused: ${why}.\n`);
    return 1;
  }
  const own = state.ownHooks ? join(state.ownHooks, "pre-push") : null;
  if (!own || !existsSync(own) || !isExecutable(own)) return 0;
  return await new Promise<number>((res) => {
    const env = { ...process.env, PATH: state.bin ? `${state.bin}${delimiter}${process.env.PATH ?? ""}` : process.env.PATH };
    const child = spawn(own, argv, { stdio: ["pipe", "inherit", "inherit"], env });
    child.on("error", () => res(1));
    child.on("close", (code) => res(code ?? 1));
    child.stdin.end(input);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "pre-push") {
  main(process.argv[3] ?? "", process.argv.slice(4)).then((code) => process.exit(code), () => process.exit(1));
}

// For a test's eye only: the hooks a guard wrote.
export const hookNames = (g: Guard) => (existsSync(g.hooks) ? readdirSync(g.hooks) : []);
