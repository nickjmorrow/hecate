// Work on Hecate's own code. The hub and runner run from this checkout, so a task here must never edit it in place:
// it gets its own clone under .worktrees/ (ignored by git), works and is checked there like any task, and its
// commit comes back to this repo as a branch, fast-forwarded only when this checkout is clean. Nothing here restarts
// the hub or runner, builds or installs; the sandbox keeps the agent from signalling them or writing outside its
// clone. A clone and not a git worktree: everything git writes for the task stays inside the clone, and the clone's
// .git (which the agent can write) is never read by git running outside the sandbox.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { HECATE_EXCLUDE } from "./attachments.ts";
import { SAFE_GIT, sandboxedExec } from "./check.ts";

/**
 * This checkout: the one the running hub and runner were started from. The supervisor runs them from a copy of one
 * commit (src/supervisor.ts) and names the checkout in HECATE_REPO.
 */
export const OWN_REPO = process.env.HECATE_REPO ? resolve(process.env.HECATE_REPO) : resolve(import.meta.dirname, "..", "..");

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

export function isOwnRepo(path: string, own: string): boolean {
  return real(path) === real(own);
}

/** The task's branch name, here and in its clone. */
export const branchFor = (taskId: string) => `hecate/${taskId.slice(0, 8)}`;

/** Where the task's clone lives. */
export const copyFor = (own: string, taskId: string) => join(own, ".worktrees", taskId.slice(0, 8));

/** git in this (trusted) repo, with its own config and hooks. */
const gitHere = (own: string, args: string[]) => execFileSync("/usr/bin/git", ["-C", own, ...args], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * The task's clone, made from this repo's HEAD the first time (a resumed task keeps its own). The commit identity
 * and signing settings are copied into it, as they come from his global config, which tasks' git doesn't read.
 */
export function workCopy(own: string, taskId: string): string {
  mkdirSync(join(own, ".worktrees"), { recursive: true });
  return cloneRepo(own, copyFor(real(own), taskId), branchFor(taskId), (copy) => {
    // Its packages are this checkout's (read-only to the agent: the sandbox writes only inside the clone). The link
    // is never committed: excluded here, and a branch holding node_modules is never merged.
    if (existsSync(join(own, "node_modules")) && !existsSync(join(copy, "node_modules"))) {
      symlinkSync(join(own, "node_modules"), join(copy, "node_modules"));
      appendFileSync(join(copy, ".git", "info", "exclude"), "\nnode_modules\n");
    }
  });
}

/**
 * A clone of `source`'s committed HEAD at `dest`, on `branch`, with his commit identity and signing settings copied in
 * (they come from his global config, which tasks' git doesn't read). `source` is only read: nothing is checked out,
 * stashed or written there. The clone is made under a temporary name beside `dest` and renamed into place only when
 * whole, `prepare` (a setup step) included, so a runner killed mid-clone never leaves a half clone under `dest`; a
 * temporary copy left by a runner that is gone is removed before the next try. A clone already at `dest` is kept as it
 * is (a resumed task, a chat's next turn).
 */
export function cloneRepo(source: string, dest: string, branch: string, prepare?: (copy: string) => void): string {
  if (existsSync(join(dest, ".git"))) {
    reusedExclude(dest);
    return dest;
  }
  removeCopy(dest); // not a clone: something half made by an older version
  mkdirSync(dirname(dest), { recursive: true });
  removeDeadTemps(dest);
  const temp = `${dest}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  try {
    // No hardlinks: the agent may write anything in its clone, and a shared object file would reach the source.
    execFileSync("/usr/bin/git", [...SAFE_GIT, "clone", "--quiet", "--no-hardlinks", "--no-local", source, temp], { timeout: 120_000, stdio: "ignore" });
    const g = (args: string[]) => execFileSync("/usr/bin/git", ["-C", temp, ...args], { timeout: 60_000, stdio: "ignore" });
    g(["checkout", "--quiet", "-B", branch]);
    // His attachments' folder is left out of git here, once, while the clone is still only the runner's: once an agent
    // runs in it, its .git is the agent's to rewrite, so the runner never writes under it again (see writeAttachments).
    appendFileSync(join(temp, ".git", "info", "exclude"), `\n${HECATE_EXCLUDE}`);
    for (const key of ["user.name", "user.email", "commit.gpgsign", "gpg.format", "user.signingkey", "gpg.ssh.program", "gpg.program"]) {
      let value = "";
      try {
        value = gitHere(source, ["config", "--get", key]);
      } catch {
        continue; // not set
      }
      if (value) g(["config", key, value]);
    }
    prepare?.(temp);
    renameSync(temp, dest);
  } finally {
    removeCopy(temp); // gone after the rename; what a failed try left otherwise
  }
  return dest;
}

/**
 * Refuses (throws) unless a clone's git folder is its own: `.git` a real folder (not a link, not a `.git` file naming
 * another repository's folder) that lies inside the clone, with no `commondir` or `info` leading elsewhere. The agent
 * may write anything in its clone, `.git` included, so this is checked at the start of a turn, before the runner
 * writes his files into the clone or reads the commit identity from it: a swapped `.git` would otherwise point git at
 * his own repository or another clone. A check can't hold while a worker is live, so the runner never writes under a
 * clone's `.git` after making it (writeAttachments' `copy`).
 */
export function assertOwnGit(copy: string): void {
  const top = real(copy);
  const git = join(copy, ".git");
  const st = lstatSync(git, { throwIfNoEntry: false });
  if (!st?.isDirectory() || st.isSymbolicLink()) throw new Error("the copy's .git is not a folder of its own (replaced by a file or a link)");
  const inside = (p: string) => {
    const r = real(p);
    return r.startsWith(top + "/");
  };
  if (!inside(git)) throw new Error("the copy's .git leads outside it");
  if (lstatSync(join(git, "commondir"), { throwIfNoEntry: false })) throw new Error("the copy's .git names another git folder (commondir)");
  const info = join(git, "info");
  const ist = lstatSync(info, { throwIfNoEntry: false });
  if (ist && (!ist.isDirectory() || !inside(info))) throw new Error("the copy's .git/info leads outside it");
  const exclude = join(info, "exclude");
  const est = lstatSync(exclude, { throwIfNoEntry: false });
  if (est && !est.isFile()) throw new Error("the copy's .git/info/exclude is not a plain file");
  const config = lstatSync(join(git, "config"), { throwIfNoEntry: false });
  if (config && !config.isFile()) throw new Error("the copy's .git/config is not a plain file");
  // Files git trusts to say what a commit holds, beyond the objects themselves: another object store (alternates),
  // made-up parents (grafts, shallow). Hecate's copies never have them; an agent that adds one is refused. (Replace
  // refs, the commit-graph and the multi-pack index are switched off in every git call on a copy: see SAFE_GIT.)
  for (const p of ["objects/info/alternates", "objects/info/http-alternates", "info/grafts", "shallow"]) {
    if (lstatSync(join(git, p), { throwIfNoEntry: false })) throw new Error(`the copy's .git has ${p}, which could make git misread its commits`);
  }
}

/** Reused clones whose exclude line has been seen to this run (each is looked at once). */
const excludeSeen = new Set<string>();

/**
 * A reused clone (one made by an older version, before every clone got its exclude line when made) gets the line that
 * leaves his attachments out of git, when it is missing. Only here: at a task's start, before any agent of it runs,
 * once per clone in a run, and only after its .git is checked to be its own; the file is opened without following a
 * link. A clone whose .git isn't its own is left alone here (the turn's own check stops it with the reason).
 */
function reusedExclude(dest: string): void {
  if (excludeSeen.has(dest)) return;
  try {
    assertOwnGit(dest);
  } catch {
    return;
  }
  excludeSeen.add(dest);
  const info = join(dest, ".git", "info");
  const st = lstatSync(info, { throwIfNoEntry: false });
  if (!st) mkdirSync(info);
  else if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("the copy's .git/info isn't a folder of its own");
  // O_NOFOLLOW: an exclude file that is a link is refused (ELOOP), never written through.
  const file = join(info, "exclude");
  const fd = openSync(file, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
  try {
    const text = readFileSync(fd, "utf8");
    if (text.split("\n").some((l) => /^\/?\.hecate(\/\*?)?\s*$/i.test(l.trim()))) return;
    writeSync(fd, `${text && !text.endsWith("\n") ? "\n" : ""}${HECATE_EXCLUDE}`);
  } finally {
    closeSync(fd);
  }
}

/** Temporary clones beside `dest` whose maker has exited (a runner killed mid-clone): removed, never one still being made. */
function removeDeadTemps(dest: string): void {
  const prefix = `${basename(dest)}.tmp-`;
  let names: string[] = [];
  try {
    names = readdirSync(dirname(dest));
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    try {
      process.kill(pid, 0);
      continue; // still running
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") continue;
    }
    removeCopy(join(dirname(dest), name));
  }
}

export interface Landed {
  branch: string;
  /** Fast-forwarded into this checkout. */
  merged: boolean;
  /** What he needs to know, in words. */
  note: string;
}

/**
 * Brings a passed task's commits back from its clone as branch hecate/<id>. git in the clone runs in the sandbox
 * (as every git call on an agent's folder does) and only writes a bundle; this repo reads that file, so nothing in
 * the clone's config ever runs out here. This checkout is fast-forwarded only when it is on that branch's base,
 * with nothing uncommitted; otherwise the branch waits for him. The clone is removed once the branch is here.
 */
export async function land(own: string, copy: string, taskId: string, base: string, s: { privatePaths: string[]; hubPort: number }): Promise<Landed> {
  const branch = branchFor(taskId);
  const bundle = join(copy, ".hecate-land.bundle");
  const made = await sandboxedExec(["/usr/bin/git", ...SAFE_GIT, "bundle", "create", bundle, "HEAD", `^${base}`], {
    projectPath: copy,
    privatePaths: s.privatePaths,
    hubPort: s.hubPort,
    timeoutMs: 60_000,
    maxBuffer: 1 << 16,
    env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  if (!made.ok) return { branch, merged: false, note: `Its work is in ${copy}, which couldn't be bundled back into the repo.` };
  try {
    // fsck: malformed trees (path or symlink tricks) are refused before they reach this repo.
    gitHere(own, [...SAFE_GIT, "-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", bundle, `+HEAD:refs/heads/${branch}`]);
  } catch {
    return { branch, merged: false, note: `Its work is in ${copy}; fetching it back into the repo failed.` };
  }
  removeCopy(copy);
  // node_modules (the link to this checkout's packages) committed by the agent would replace the real one.
  if (gitHere(own, ["ls-tree", "--name-only", branch, "node_modules"]) !== "") {
    return { branch, merged: false, note: `On branch ${branch}: it commits node_modules, so it was not merged. Look at it before merging.` };
  }
  const head = gitHere(own, ["rev-parse", "HEAD"]);
  const clean = gitHere(own, ["status", "--porcelain"]) === "";
  const onBase = head === gitHere(own, ["rev-parse", base]);
  if (!clean || !onBase) {
    return { branch, merged: false, note: `On branch ${branch}: the checkout ${clean ? "has moved on since the task started" : "has uncommitted changes"}, so it was left for you to merge.` };
  }
  try {
    gitHere(own, ["merge", "--quiet", "--ff-only", branch]);
  } catch {
    return { branch, merged: false, note: `On branch ${branch}: it couldn't be fast-forwarded, so it was left for you to merge.` };
  }
  return { branch, merged: true, note: `Merged into the checkout from ${branch}. The hub and runner load it when they're next restarted; app changes need a build, which stages beside the running app.` };
}

/** Removes a task's clone; one the agent made hard to remove (a read-only folder) is left, never an error. */
export function removeCopy(copy: string): void {
  try {
    rmSync(copy, { recursive: true, force: true });
  } catch {
    try {
      execFileSync("/bin/chmod", ["-R", "u+w", copy], { stdio: "ignore", timeout: 30_000 });
      rmSync(copy, { recursive: true, force: true });
    } catch {
      // left in .worktrees/ (ignored by git)
    }
  }
}
