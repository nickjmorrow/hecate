// Landing, the runner's half (the hub keeps the queue: src/hub/landing.ts). Two sides:
//  - In a chat's clone, before a catch-up or Undo turn's agent: his branch's latest commit is brought in and merged,
//    or the landing reverted, without committing; the agent resolves what conflicts, the check and verifier judge,
//    and only then is it committed. Git there runs in the sandbox, as every git call on an agent's folder does.
//  - In his folder: the gates, then one `git merge --no-ff` commit "Land: <chat title>" on his current branch. The
//    chat's commits come in only through a bundle the clone's sandboxed git writes, fetched here with fsck and without
//    tags into FETCH_HEAD (no ref is left), and only when they are the commit its checks passed. A merge under way is
//    journaled in the hub first, so a crash leaves nothing half done: on restart it is finished or undone. Nothing
//    here pushes, fetches from or touches a remote, runs the ship recipe or moves any branch but the checked-out one.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubClient } from "./hub-client.ts";
import type { CommitIdentity, GitStep } from "../shared/types.ts";
import type { LandJob } from "../hub/landing.ts";
import { blankFilters, gitIn, identityArgs, SAFE_GIT, sandboxedExec } from "./check.ts";
import { chatCopyFor, hisBranch, real, retireClone } from "./chatclone.ts";
import { assertOwnGit } from "./selfrepo.ts";

type Sandbox = { privatePaths: string[]; hubPort: number };

const SHA = /^[0-9a-f]{40,64}$/;

// ---------------------------------------------------------------------------------------------------------------
// In a chat's clone

/** A merge or revert a failed catch-up or Undo left in the clone: undone, so the turn starts from the chat's own tip. */
export async function clearLeftover(s: Sandbox, clone: string): Promise<boolean> {
  const git = gitIn(s, clone);
  const pending = await Promise.all(["MERGE_HEAD", "REVERT_HEAD", "CHERRY_PICK_HEAD"].map((r) => git(["rev-parse", "-q", "--verify", r], 1 << 12)));
  if (!pending.some((p) => p.ok)) return false;
  await git(["reset", "-q", "--merge"], 1 << 16);
  await git(["revert", "--quit"], 1 << 12);
  return true;
}

/**
 * A git step, taken in the clone before the agent: a catch-up merges his branch's tip in (brought from his folder in
 * a bundle his own git writes, fetched by the clone's sandboxed git); an Undo reverts a landing's merge commit. Both
 * stop before committing, so the check and verifier judge the result and Hecate commits it only if they pass.
 */
export async function takeGitStep(
  s: Sandbox,
  step: GitStep,
  x: { projectPath: string; clone: string; baseBranch: string | null; baseCommit: string | null },
): Promise<{ ok: true; base: string; conflicts: string[] } | { ok: false; reason: string }> {
  const git = gitIn(s, x.clone);
  await clearLeftover(s, x.clone);
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"], 1 << 12);
  if (!head.ok || !SHA.test(head.stdout.trim())) return { ok: false, reason: "the chat's copy has no commit" };
  let base: string;
  let run: { ok: boolean; out: string };
  if (step.op === "undo") {
    if (!SHA.test(step.commit)) return { ok: false, reason: "the landing to undo isn't a commit" };
    base = x.baseCommit && SHA.test(x.baseCommit) ? x.baseCommit : head.stdout.trim();
    const has = await git(["cat-file", "-e", `${step.commit}^{commit}`], 1 << 12);
    if (!has.ok) return { ok: false, reason: "the landing's merge commit isn't in the chat's copy" };
    run = await git(["revert", "--no-commit", "-m", "1", step.commit], 1 << 20);
  } else {
    if (!x.baseBranch) return { ok: false, reason: "the chat doesn't know which of your branches it lands on" };
    const brought = bringBase(x.projectPath, x.baseBranch, x.baseCommit);
    if ("reason" in brought) return { ok: false, reason: brought.reason };
    base = brought.tip;
    try {
      if (brought.bundle) {
        const fetched = await git(["-c", "fetch.fsckObjects=true", "fetch", "-q", "--no-tags", brought.bundle, `refs/heads/${x.baseBranch}`], 1 << 16);
        if (!fetched.ok) return { ok: false, reason: `the chat's copy couldn't read your branch's latest work: ${firstLine(fetched.out)}` };
      }
    } finally {
      if (brought.dir) rmSync(brought.dir, { recursive: true, force: true });
    }
    const has = await git(["cat-file", "-e", `${base}^{commit}`], 1 << 12);
    if (!has.ok) return { ok: false, reason: "your branch's latest commit didn't reach the chat's copy" };
    run = await git(["merge", "--no-ff", "--no-commit", "--no-edit", base], 1 << 20);
  }
  const unmerged = await git(["diff", "--name-only", "--diff-filter=U", "-z"], 1 << 20);
  const conflicts = unmerged.ok ? unmerged.stdout.split("\0").filter(Boolean) : [];
  if (!run.ok && !conflicts.length) {
    await clearLeftover(s, x.clone);
    return { ok: false, reason: `git couldn't ${step.op === "undo" ? "revert the landing" : "merge your branch's latest work"} in the chat's copy: ${firstLine(run.out)}` };
  }
  return { ok: true, base, conflicts };
}

/**
 * His branch's tip, and a bundle of what the chat's copy lacks of it, made by git in his own folder (trusted) into a
 * fresh temporary folder the sandbox can read. No bundle when his branch is where the chat's work already stands.
 */
function bringBase(projectPath: string, branch: string, have: string | null): { tip: string; bundle: string | null; dir: string | null } | { reason: string } {
  const g = (args: string[]) => execFileSync("/usr/bin/git", ["-C", projectPath, ...SAFE_GIT, ...args], { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
  let tip: string;
  try {
    tip = g(["rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`]);
  } catch {
    return { reason: `your branch ${branch} isn't there any more` };
  }
  if (tip === have) return { tip, bundle: null, dir: null };
  const dir = mkdtempSync(join(tmpdir(), "hecate-base-"));
  const bundle = join(dir, "base.bundle");
  let known = false;
  if (have && SHA.test(have)) {
    try {
      g(["cat-file", "-e", `${have}^{commit}`]);
      known = true;
    } catch {
      known = false;
    }
  }
  try {
    g(["bundle", "create", "-q", bundle, `refs/heads/${branch}`, ...(known ? [`^${have}`] : [])]);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    return { reason: `your branch's latest work couldn't be bundled: ${firstLine(String((e as { stderr?: string }).stderr ?? e))}` };
  }
  return { tip, bundle, dir };
}

/** Changed files that still hold conflict markers, read by grep in the sandbox. */
export async function unresolved(s: Sandbox, clone: string, files: string[]): Promise<string[]> {
  const left: string[] = [];
  for (let i = 0; i < files.length; i += 200) {
    const batch = files.slice(i, i + 200).filter((f) => !f.startsWith("-"));
    if (!batch.length) continue;
    const r = await sandboxedExec(["/usr/bin/grep", "-l", "-s", "-I", "-E", "-e", "^<<<<<<<( |$)", "-e", "^>>>>>>>( |$)", "--", ...batch], {
      projectPath: clone,
      privatePaths: s.privatePaths,
      hubPort: s.hubPort,
      timeoutMs: 60_000,
      maxBuffer: 1 << 20,
    });
    left.push(...r.stdout.split("\n").filter(Boolean));
  }
  return [...new Set(left)];
}

/**
 * Commits a passed catch-up or Undo: everything the step and the agent changed (never anything outside `files`), as
 * the merge (two parents) or the revert git began. Runs sandboxed, with hooks and filters off, as `who`.
 */
export async function finishGitStep(s: Sandbox, clone: string, files: string[], message: string, who: CommitIdentity): Promise<{ commit: string | null; problem?: string }> {
  const git = gitIn(s, clone, { GIT_LITERAL_PATHSPECS: "1" });
  if (!who.name || !who.email) return { commit: null, problem: "Not committed: Hecate couldn't read this repo's git user.name and user.email." };
  const blank = await blankFilters(git);
  // Files there are staged as they are; files gone (a revert or the agent deleted them) are staged as removed.
  const present = files.filter((f) => lstatSync(join(clone, f), { throwIfNoEntry: false }));
  const gone = files.filter((f) => !present.includes(f));
  if (present.length) {
    const add = await git([...blank, "add", "-A", "--", ...present], 1 << 20);
    if (!add.ok) return { commit: null, problem: `Not committed: git could not stage the merge (${firstLine(add.out)}).` };
  }
  if (gone.length) {
    const rm = await git(["rm", "-q", "--cached", "--ignore-unmatch", "--", ...gone], 1 << 20);
    if (!rm.ok) return { commit: null, problem: `Not committed: git could not stage the removals (${firstLine(rm.out)}).` };
  }
  const left = await git(["diff", "--name-only", "--diff-filter=U"], 1 << 20);
  if (left.ok && left.stdout.trim()) return { commit: null, problem: `Not committed: git still has conflicts in ${left.stdout.trim().split("\n").join(", ")}.` };
  const commit = await git([...blank, ...identityArgs(who), "commit", "--no-verify", "-q", "--allow-empty", "-m", message], 1 << 20);
  if (!commit.ok) return { commit: null, problem: `Not committed: git refused the commit (${firstLine(commit.out)}).` };
  const head = await git(["rev-parse", "HEAD"], 1 << 12);
  return head.ok && SHA.test(head.stdout.trim()) ? { commit: head.stdout.trim() } : { commit: null, problem: "Not committed: git couldn't say what it committed." };
}

/** The clone's HEAD, read by git in the sandbox. */
export async function cloneHead(s: Sandbox, clone: string): Promise<string | null> {
  const h = await gitIn(s, clone)(["rev-parse", "--verify", "-q", "HEAD"], 1 << 12);
  return h.ok && SHA.test(h.stdout.trim()) ? h.stdout.trim() : null;
}

/** What a catch-up or Undo turn's agent is told, with what git left for it. */
export function gitStepPrompt(step: GitStep, base: string, conflicts: string[], brief: string): string {
  const what =
    step.op === "undo"
      ? `Hecate has begun reverting the landing ${step.commit.slice(0, 12)} in this chat's copy (git revert -m 1, not committed), and git stopped on conflicts with work that landed after it`
      : `Hecate has begun merging your owner's latest work (${base.slice(0, 12)}) into this chat's branch (not committed), and git stopped on conflicts`;
  return [
    `${what} in: ${conflicts.join(", ")}.`,
    step.op === "undo"
      ? "Resolve each so the undone work is gone and everything that landed after it is kept."
      : "Resolve each so both his latest work and this chat's own work are kept.",
    "Leave no conflict markers. Don't commit, stage or run git merge/revert/reset: Hecate commits once the check and the verifier pass.",
    "Then end with one short sentence saying what you did, or say plainly that you can't resolve it and why.",
    "",
    brief,
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// In his folder

/** git in his folder: his own repository and config (trusted), with hooks off (nothing of the repo runs as him here). */
function his(path: string, args: string[], input?: { allowFail?: boolean }): { ok: boolean; out: string } {
  try {
    const out = execFileSync("/usr/bin/git", ["-C", path, "-c", "core.hooksPath=/dev/null", "-c", "core.pager=cat", ...args], { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
    return { ok: true, out };
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string; message?: string };
    if (!input?.allowFail) return { ok: false, out: `${x.stderr ?? ""}${x.stdout ?? ""}` || String(x.message) };
    return { ok: false, out: `${x.stdout ?? ""}${x.stderr ?? ""}` };
  }
}

const gitPath = (path: string, name: string) => {
  const r = his(path, ["rev-parse", "--git-path", name]);
  const p = r.out.trim();
  return p.startsWith("/") ? p : join(path, p);
};

/** Why his folder is not in a state a landing may write into (mid-merge, rebase, detached, another branch), or null. */
export function folderState(path: string, branch: string | null, ours?: { readyCommit: string; before: string }): string | null {
  for (const [name, what] of [
    ["MERGE_HEAD", "it is in the middle of a merge"],
    ["rebase-merge", "it is in the middle of a rebase"],
    ["rebase-apply", "it is in the middle of a rebase or git am"],
    ["CHERRY_PICK_HEAD", "it is in the middle of a cherry-pick"],
    ["REVERT_HEAD", "it is in the middle of a revert"],
    ["BISECT_LOG", "it is in the middle of a bisect"],
  ] as const) {
    if (existsSync(gitPath(path, name))) {
      if (name === "MERGE_HEAD" && ours && isOurMerge(path, ours)) continue;
      return what;
    }
  }
  if (existsSync(gitPath(path, "index.lock"))) return "git is working in it right now (index.lock)";
  const now = hisBranch(path);
  if (!now) return "it is on a detached HEAD, not on a branch";
  if (branch && now !== branch) return `it is on branch ${now}, and this chat started from ${branch}`;
  if (!branch) return "the chat doesn't know which of your branches it started from";
  return null;
}

/** A merge in his folder that this landing began: MERGE_HEAD is the chat's commit, HEAD where the journal says, and its message ours. */
function isOurMerge(path: string, ours: { readyCommit: string; before: string }): boolean {
  try {
    const mergeHead = readFileSync(gitPath(path, "MERGE_HEAD"), "utf8").trim().split("\n");
    const msg = readFileSync(gitPath(path, "MERGE_MSG"), "utf8");
    const head = his(path, ["rev-parse", "HEAD"]).out.trim();
    return mergeHead.length === 1 && mergeHead[0] === ours.readyCommit && head === ours.before && msg.startsWith("Land: ");
  } catch {
    return false;
  }
}

/** His uncommitted paths (staged, unstaged, untracked) and which of them are staged. */
function dirtyPaths(path: string): { all: Set<string>; staged: Set<string> } | null {
  const r = his(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]);
  if (!r.ok) return null;
  const all = new Set<string>();
  const staged = new Set<string>();
  for (const entry of r.out.split("\0")) {
    if (entry.length < 4) continue;
    const x = entry[0];
    const f = entry.slice(3);
    all.add(f);
    if (x !== " " && x !== "?") staged.add(f);
  }
  return { all, staged };
}

/** Paths a commit range touches anywhere in its history (each commit against its first parent). */
function pathsIn(path: string, tip: string, notIn: string): string[] {
  const r = his(path, ["log", "--format=", "--name-only", "-z", "--no-renames", "--diff-merges=first-parent", tip, `^${notIn}`]);
  return r.ok ? r.out.split("\0").map((l) => l.replace(/^\n+/, "")).filter(Boolean) : [];
}

/** Paths a landing must never bring into his folder: installed packages and Hecate's own files. */
export function forbidden(paths: string[]): string[] {
  return [...new Set(paths.filter((p) => p.split("/").some((part) => part === "node_modules") || p.split("/")[0] === ".hecate"))];
}

const touchedBy = (path: string, from: string, to: string): string[] => {
  const r = his(path, ["diff", "--name-only", "-z", "--no-renames", from, to]);
  return r.ok ? r.out.split("\0").filter(Boolean) : [];
};

type Report = { outcome: "begin" | "landed" | "waiting" | "catch_up" | "stopped" | "nothing"; note?: string; before?: string; touched?: string[]; mergeCommit?: string; branch?: string };

/**
 * Lands one chat (the hub's job), or says why not: every gate, then the merge. Reports each step to the hub. Always
 * leaves his folder as it found it unless the landing completed: a merge begun and not finished is aborted only when it
 * is this landing's own.
 */
export async function landChat(hub: HubClient, job: LandJob, s: Sandbox & { clonesDir: string; log: (line: string) => void }): Promise<Report["outcome"]> {
  const report = async (r: Report) => {
    await hub.call("POST", `/v1/chats/${encodeURIComponent(job.chatId)}/landing`, r);
    return r.outcome;
  };
  const path = job.projectPath;
  const ours = { readyCommit: job.readyCommit, before: job.journal?.before ?? "" };

  // A landing that was under way when the runner stopped: finished, or undone when it is ours, before anything else.
  if (job.journal) {
    const done = finishedMerge(path, job.journal.before, job.readyCommit);
    if (done) return report({ outcome: "landed", mergeCommit: done, before: job.journal.before, touched: touchedBy(path, job.journal.before, done), branch: hisBranch(path) ?? job.baseBranch ?? "" });
    const undone = undoHalfLanding(path, job);
    if (undone) return report({ outcome: "stopped", note: undone });
    s.log(`[${job.projectId}] a landing of ${job.title} was cut short; it was undone in your folder and is tried again`);
  }

  // The chat's copy: still exactly where Hecate keeps it, with a .git of its own.
  try {
    if (chatCopyFor(s.clonesDir, job.projectId, job.chatId) !== job.workDir || real(job.workDir) !== job.workDir) throw new Error("its copy isn't where Hecate keeps it");
    assertOwnGit(job.workDir);
  } catch (e) {
    return report({ outcome: "stopped", note: `Hecate won't land from its copy: ${e instanceof Error ? e.message : e}` });
  }

  const state = folderState(path, job.baseBranch, ours);
  if (state) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (${state})` });
  const head = his(path, ["rev-parse", "HEAD"]).out.trim();
  if (!SHA.test(head)) return report({ outcome: "waiting", note: "Ready to land · waiting for your folder (git couldn't read its HEAD)" });

  // The chat's commits, into his folder's object store only (FETCH_HEAD), and only the commit its checks passed.
  const brought = await bringChat(path, job, s);
  if ("note" in brought) return report({ outcome: brought.outcome, note: brought.note });

  const bad = forbidden([...pathsIn(path, job.readyCommit, head), ...touchedBy(path, head, job.readyCommit)]);
  if (bad.length) return report({ outcome: "stopped", note: `Its commits add files a landing never brings into your folder: ${bad.slice(0, 5).join(", ")}` });

  // The merge, tried without touching his folder. His branch moved on (the check would be stale) or it conflicts: a
  // catch-up turn first.
  const preview = his(path, ["merge-tree", "--write-tree", "--no-messages", head, job.readyCommit], { allowFail: true });
  const tree = preview.out.split("\n")[0]?.trim() ?? "";
  if (!preview.ok || !SHA.test(tree)) return report({ outcome: "catch_up", note: "Catching up: its work conflicts with your folder's latest work" });
  if (job.baseCommit !== head) return report({ outcome: "catch_up", note: "Catching up with your folder's latest work before it lands" });

  // His uncommitted work: anything staged holds every landing (git merges only onto a clean index); unstaged or new
  // files hold it only when the landing touches them.
  const touched = touchedBy(path, head, tree);
  if (!touched.length) return report({ outcome: "nothing", note: "Nothing to land: its work is already in your folder" });
  const dirty = dirtyPaths(path);
  if (!dirty) return report({ outcome: "waiting", note: "Ready to land · waiting for your folder (git couldn't read its status)" });
  if (dirty.staged.size) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (staged changes in ${[...dirty.staged].slice(0, 3).join(", ")})` });
  const clash = touched.filter((f) => dirty.all.has(f) || [...dirty.all].some((d) => d.startsWith(f + "/") || f.startsWith(d.endsWith("/") ? d : d + "/")));
  if (clash.length) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (uncommitted changes in ${clash.slice(0, 3).join(", ")})` });
  // A file git ignores, where the landing would write one: git would overwrite it without a word, so it waits too.
  const tracked = new Set(his(path, ["ls-tree", "-r", "--name-only", "-z", head]).out.split("\0").filter(Boolean));
  const ignored = touched.filter((f) => !tracked.has(f) && lstatSync(join(path, f), { throwIfNoEntry: false }));
  if (ignored.length) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (a file of yours git ignores is where it lands one: ${ignored.slice(0, 3).join(", ")})` });

  // Journal first, then the merge.
  await report({ outcome: "begin", before: head, touched });
  const message = `${job.subject}\n\n${job.undoes ? `Undoes landing ${job.undoes}.\n\n` : ""}Hecate-Chat: ${job.chatId}\nHecate-Task: ${job.taskId}\nHecate-Result: /v1/tasks/${job.taskId}/result\n`;
  const merged = his(path, ["merge", "--no-ff", "--no-edit", "-q", "-m", message, job.readyCommit]);
  if (!merged.ok) {
    const note = firstLine(merged.out);
    if (isOurMerge(path, { readyCommit: job.readyCommit, before: head })) his(path, ["merge", "--abort"]);
    if (his(path, ["rev-parse", "HEAD"]).out.trim() !== head) return report({ outcome: "stopped", note: `git moved your branch while landing and failed (${note}); look at your folder` });
    return report({ outcome: "waiting", note: `Ready to land · git refused the merge in your folder (${note})` });
  }
  const done = finishedMerge(path, head, job.readyCommit);
  if (!done) return report({ outcome: "stopped", note: "git said the merge was made, but your branch doesn't show it; look at your folder" });
  const r = await report({ outcome: "landed", mergeCommit: done, before: head, touched, branch: hisBranch(path) ?? job.baseBranch ?? "" });
  await retireClone(hub, s.clonesDir, { id: job.chatId, projectId: job.projectId, workDir: job.workDir }).catch(() => false);
  return r;
}

/**
 * Brings the chat's tip into his folder: the clone's sandboxed git bundles what his folder lacks into a new file in
 * the clone, his folder's git fetches it (fsck on, no tags) into FETCH_HEAD only, and the file goes. Refused unless
 * the tip is the commit the chat's last passed turn left.
 */
async function bringChat(path: string, job: LandJob, s: Sandbox): Promise<{ ok: true } | { outcome: "stopped" | "waiting" | "nothing"; note: string }> {
  if (his(path, ["cat-file", "-e", `${job.readyCommit}^{commit}`]).ok) return { ok: true }; // already here (an earlier try)
  const git = gitIn(s, job.workDir);
  const tip = await git(["rev-parse", "--verify", "-q", "HEAD"], 1 << 12);
  if (!tip.ok || tip.stdout.trim() !== job.readyCommit) return { outcome: "stopped", note: "its branch isn't at the commit its check and verifier passed" };
  const name = `.hecate-land-${randomUUID().slice(0, 8)}.bundle`;
  const bundle = join(job.workDir, name);
  const exclude = job.baseCommit && SHA.test(job.baseCommit) && his(path, ["cat-file", "-e", `${job.baseCommit}^{commit}`]).ok ? [`^${job.baseCommit}`] : [];
  try {
    const made = await sandboxedExec(["/usr/bin/git", ...SAFE_GIT, "bundle", "create", "-q", bundle, "HEAD", ...exclude], {
      projectPath: job.workDir,
      privatePaths: s.privatePaths,
      hubPort: s.hubPort,
      timeoutMs: 120_000,
      maxBuffer: 1 << 16,
      env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
    if (!made.ok) return { outcome: "waiting", note: `Ready to land · its commits couldn't be bundled (${firstLine(made.out)})` };
    const st = lstatSync(bundle, { throwIfNoEntry: false });
    if (!st?.isFile()) return { outcome: "stopped", note: "the bundle of its commits isn't a plain file" };
    // fsck: malformed trees (path or link tricks) are refused before they reach his repository.
    const fetched = his(path, [...SAFE_GIT, "-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true", "fetch", "-q", "--no-tags", "--no-write-fetch-head", bundle, "HEAD"]);
    if (!fetched.ok) return { outcome: "stopped", note: `its commits couldn't be brought into your folder (${firstLine(fetched.out)})` };
  } finally {
    try {
      if (lstatSync(bundle, { throwIfNoEntry: false })) unlinkSync(bundle);
    } catch {
      // left in the clone, which goes once it lands
    }
  }
  if (!his(path, ["cat-file", "-e", `${job.readyCommit}^{commit}`]).ok) return { outcome: "stopped", note: "its commit didn't arrive in your folder" };
  return { ok: true };
}

/** The landing's merge commit on his branch, if it was made: HEAD itself, or one on top of `before` he has built on since. */
function finishedMerge(path: string, before: string, chatCommit: string): string | null {
  const head = his(path, ["rev-parse", "HEAD"]).out.trim();
  const parents = (c: string) => his(path, ["rev-list", "--parents", "-n", "1", c]).out.trim().split(" ").slice(1);
  if (SHA.test(head)) {
    const p = parents(head);
    if (p.length === 2 && p[0] === before && p[1] === chatCommit) return head;
  }
  const merges = his(path, ["rev-list", "--merges", "--parents", "--ancestry-path", `${before}..HEAD`]);
  for (const line of merges.out.trim().split("\n").filter(Boolean)) {
    const [c, p1, p2] = line.split(" ");
    if (p1 === before && p2 === chatCommit) return c;
  }
  return null;
}

/**
 * A landing the runner was in the middle of when it stopped, which never made its commit: undone in his folder when
 * it is plainly this landing's (its merge, or files it had begun to write), so it can be done again from the start.
 * Returns why it can't be when something there isn't ours to undo; null once his folder is as it was.
 */
function undoHalfLanding(path: string, job: LandJob): string | null {
  const j = job.journal!;
  const head = his(path, ["rev-parse", "HEAD"]).out.trim();
  if (existsSync(gitPath(path, "MERGE_HEAD"))) {
    if (!isOurMerge(path, { readyCommit: job.readyCommit, before: j.before })) return null; // his own merge: the gates wait for it
    const aborted = his(path, ["merge", "--abort"]);
    if (!aborted.ok) return `a landing cut short left a merge in your folder that git couldn't abort (${firstLine(aborted.out)})`;
    return null;
  }
  if (head !== j.before) return null; // his branch moved on without the merge: nothing of ours is in the way
  if (existsSync(gitPath(path, "index.lock"))) return "a landing was cut short while git was writing in your folder (index.lock is left); look at it before landing again";
  // git stopped while writing files and before recording the merge: put back each file the landing touches that
  // differs from his branch (he had no uncommitted change in any of them, or the landing would not have begun).
  const changed = new Set((his(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"]).out.split("\0").filter((e) => e.length > 3)).map((e) => e.slice(3)));
  const back = j.touched.filter((f) => changed.has(f));
  if (!back.length) return null;
  const inHead = back.filter((f) => his(path, ["cat-file", "-e", `${j.before}:${f}`]).ok);
  const added = back.filter((f) => !inHead.includes(f));
  if (inHead.length) {
    his(path, ["reset", "-q", j.before, "--", ...inHead]);
    const restored = his(path, ["checkout", j.before, "--", ...inHead]);
    if (!restored.ok) return `a landing cut short left files half written that git couldn't put back (${firstLine(restored.out)})`;
  }
  for (const f of added) {
    // Only a file holding exactly what the chat's commit has there is the landing's own: anything else is left for him.
    const want = his(path, ["rev-parse", "-q", "--verify", `${job.readyCommit}:${f}`]).out.trim();
    const have = his(path, ["hash-object", "--", f]).out.trim();
    if (!want || want !== have) return `a landing cut short left ${f} in your folder, and it isn't plainly the landing's: look at it`;
    his(path, ["rm", "-q", "--cached", "--ignore-unmatch", "--", f]);
    rmSync(join(path, f), { force: true });
  }
  return null;
}

/** The runner's landings: one at a time, asked of the hub when the runner has nothing else of it under way. */
export async function landingTick(hub: HubClient, s: Sandbox & { clonesDir: string; log: (line: string) => void }, ownRepo: string | null): Promise<string | null> {
  const { job } = await hub.call<{ job: LandJob | null }>("POST", "/v1/landings/claim", { ownRepo });
  if (!job) return null;
  try {
    const outcome = await landChat(hub, job, s);
    s.log(`[${job.projectId}] landing ${job.title}: ${outcome}`);
    return outcome;
  } catch (e) {
    s.log(`[${job.projectId}] landing ${job.title} failed: ${e instanceof Error ? e.message : e}`);
    // A journaled landing stays "landing" in the hub: the next claim finishes or undoes it.
    return "error";
  }
}

const firstLine = (t: string) =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" ")
    .slice(0, 300) || "no output";
