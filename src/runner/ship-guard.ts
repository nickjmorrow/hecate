// The git-level push guard for ship steps. The privacy gate (ship.ts) scans before each step; this makes the step's
// own pushes answer to that scan, whatever wrote them (a script, an npm script, a Makefile, a hook). Each step runs
// with:
//  - core.hooksPath set through the environment (GIT_CONFIG_COUNT) to a folder Hecate writes for the ship, outside
//    anything a worker can write. Its pre-push hook (the `main` below) lets a push through only when its URL is one
//    the gate checked: private on GitHub, or public and scanned, with every commit (and annotated tag) it would send
//    in the set that scan covered. Everything else is denied. The project's own hooks are chained in after it.
//  - a `git` first on PATH that refuses a push that would skip the hook (--no-verify, core.hooksPath on the command
//    line or in GIT_CONFIG_PARAMETERS, an alias that pushes) and puts Hecate's hooks setting back if a step dropped it.
// What still gets past (said in the README and on the recipe screen): a step calling git by its full path with its
// own -c core.hooksPath or --no-verify; tools that push without the git command (libgit2, JGit, isomorphic-git);
// anything that talks to GitHub's API (gh, curl). A step's own scripts are trusted code.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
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
const BUILTINS = new Set("add am apply archive bisect blame branch bundle cat-file check-ignore checkout cherry cherry-pick clean clone commit config count-objects describe diff diff-files diff-index diff-tree fetch for-each-ref format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree merge merge-base mv notes pull rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var version worktree write-tree".split(" "));

/** The `git` put first on PATH for a step. POSIX sh, so the many git calls a build makes stay cheap. */
function wrapper(git: string, hooks: string): string {
  return `#!/bin/sh
# Hecate's ship guard: in front of git for a ship step. A push must go through Hecate's pre-push check.
real=${sq(git)}
hooks=${sq(hooks)}
deny() { echo "hecate: $1" >&2; exit 1; }
cmd=""; next=""; bad=""
for a in "$@"; do
  if [ -n "$next" ]; then
    case "$a" in *[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]*) bad=1 ;; esac
    next=""; continue
  fi
  if [ -z "$cmd" ]; then
    case "$a" in
      -c|-C|--git-dir|--work-tree|--namespace|--exec-path|--config-env|--super-prefix|--attr-source) next=1 ;;
      -c*|--config-env=*) case "$a" in *[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]*) bad=1 ;; esac ;;
      -*) ;;
      *) cmd="$a" ;;
    esac
  elif [ "$a" = "--no-verify" ]; then
    bad=1
  fi
done
push=""
case "$cmd" in
  push|send-pack) push=1 ;;
  ""|${[...BUILTINS].join("|")}) ;;
  *) case "$("$real" config --get "alias.$cmd" 2>/dev/null)" in *push*) deny "an alias that pushes ($cmd) isn't allowed in a ship step: write git push" ;; esac ;;
esac
if [ -n "$push" ]; then
  [ -n "$bad" ] && deny "a push in a ship step must run Hecate's pre-push check (no --no-verify, no core.hooksPath of its own)"
  case "\${GIT_CONFIG_PARAMETERS:-}" in *[Hh][Oo][Oo][Kk][Ss][Pp][Aa][Tt][Hh]*) deny "a push in a ship step must run Hecate's pre-push check (core.hooksPath is set in GIT_CONFIG_PARAMETERS)" ;; esac
fi
# Hecate's hooks setting, put back last (the last setting wins) if the step dropped or covered it.
n="\${GIT_CONFIG_COUNT:-0}"
case "$n" in ""|*[!0-9]*) n=0 ;; esac
lk=""; lv=""
if [ "$n" -gt 0 ]; then eval "lk=\\"\\\${GIT_CONFIG_KEY_$((n - 1)):-}\\"; lv=\\"\\\${GIT_CONFIG_VALUE_$((n - 1)):-}\\""; fi
if [ "$lk" != "core.hooksPath" ] || [ "$lv" != "$hooks" ]; then
  eval "export GIT_CONFIG_KEY_$n=core.hooksPath GIT_CONFIG_VALUE_$n=\\"\\$hooks\\""
  export GIT_CONFIG_COUNT=$((n + 1))
fi
exec "$real" "$@"
`;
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
  }

  /** The environment a step adds on top of its allow-list: the wrapper first on PATH, the hooks folder, the state. */
  env(path: string | undefined): Record<string, string> {
    return {
      PATH: [this.bin, ...(path ?? "").split(delimiter).filter((d) => d && resolve(d) !== resolve(this.bin))].join(delimiter),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.hooksPath",
      GIT_CONFIG_VALUE_0: this.hooks,
      HECATE_SHIP_GUARD: this.stateFile,
    };
  }

  /** Before a step: what the hook allows, the wrapper, and the project's own hooks chained in. */
  write(state: Omit<GuardState, "git" | "ownHooks">, projectPath: string, path: string | undefined): void {
    this.git = realGit(path, this.bin);
    const ownHooks = projectHooks(this.git, projectPath);
    const full: GuardState = { ...state, git: this.git, ownHooks };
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
      if (name === "pre-push") body = `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(hook)} pre-push "$@"\n`;
      else if (ownRuns) body = `#!/bin/sh\nexec ${sq(own!)} "$@"\n`;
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

/** Runs as the pre-push hook: Hecate's decision, then the project's own pre-push hook with the same input. */
async function main(argv: string[]): Promise<number> {
  const [, url = ""] = argv;
  const input = await new Promise<string>((res) => {
    let s = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => res(s));
    process.stdin.on("error", () => res(s));
  });
  let state: GuardState;
  try {
    state = JSON.parse(readFileSync(process.env.HECATE_SHIP_GUARD ?? "", "utf8"));
  } catch {
    process.stderr.write("hecate: push refused: the ship's privacy guard state can't be read.\n");
    return 1;
  }
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "--no-pager"];
  const git = (args: string[], stdin?: string) => {
    const r = spawnSync(state.git, [...safe, ...args], { input: stdin, encoding: "utf8", maxBuffer: 256 << 20, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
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
    const child = spawn(own, argv, { stdio: ["pipe", "inherit", "inherit"] });
    child.on("error", () => res(1));
    child.on("close", (code) => res(code ?? 1));
    child.stdin.end(input);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "pre-push") {
  main(process.argv.slice(3)).then((code) => process.exit(code), () => process.exit(1));
}

// For a test's eye only: the hooks a guard wrote.
export const hookNames = (g: Guard) => (existsSync(g.hooks) ? readdirSync(g.hooks) : []);
