// Landing, the runner's half in a chat's clone (his folder's side is src/runner/landfolder.ts; the hub keeps the
// queue: src/hub/landing.ts). Before a catch-up or Undo turn's agent, his branch's latest commit is brought in and
// merged, or the landing reverted, without committing; the agent resolves what conflicts, the check and verifier judge,
// and only then does Hecate commit. Every commit on a chat's branch is Hecate's own, built from a fresh index with the
// files as they were checked and parents Hecate chose; the clone's index, HEAD and MERGE_HEAD (all the agent's to
// write) are never trusted. Git here runs in the sandbox, as every git call on an agent's folder does.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommitIdentity, GitStep } from "../shared/types.ts";
import { blankFilters, gitIn, identityArgs, SAFE_GIT, sandboxedExec } from "./check.ts";
import { assertOwnGit, removeCopy } from "./selfrepo.ts";
import { copyModules, real } from "./chatclone.ts";

type Sandbox = { privatePaths: string[]; hubPort: number };

const SHA = /^[0-9a-f]{40,64}$/;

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
        const fetched = await git(["-c", "fetch.fsckObjects=true", "fetch", "-q", "--no-tags", "--no-recurse-submodules", brought.bundle, `refs/heads/${x.baseBranch}`], 1 << 16);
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
 * A turn's start in a chat's clone: its branch and HEAD put back on the last commit Hecate made there (`head`), and
 * the clone's index read from it. The files are left as they are, so anything the agent committed itself in an
 * earlier turn (failed, stopped or sent back) shows up as a change of this turn, to be checked like any other; no
 * commit the agent made is ever built on.
 */
export async function pinToRecorded(s: Sandbox, clone: string, branch: string, head: string): Promise<void> {
  if (!SHA.test(head) || !/^hecate\/[0-9a-z-]+$/.test(branch)) throw new Error("the chat's branch or its last commit isn't known");
  assertOwnGit(clone);
  const git = gitIn(s, clone);
  const has = await git(["cat-file", "-e", `${head}^{commit}`], 1 << 12);
  if (!has.ok) throw new Error("the chat's last commit isn't in its copy");
  for (const args of [
    ["update-ref", "--no-deref", `refs/heads/${branch}`, head],
    ["symbolic-ref", "HEAD", `refs/heads/${branch}`],
    ["read-tree", head],
  ]) {
    const r = await git(args, 1 << 16);
    if (!r.ok) throw new Error(`git couldn't put the chat's copy back on its last commit (${firstLine(r.out)})`);
  }
}

/**
 * Hecate's commit of a passed turn in a chat's clone, built from what was checked and nothing else: a fresh index
 * (never the clone's own, which the agent can write) read from `start`, the last commit Hecate made there, with the
 * turn's changed files taken from the folder as the check and verifier saw them; then a commit with the parents Hecate
 * chooses (`start`, and his branch's commit for a catch-up), and the chat's branch moved to it. Runs sandboxed, hooks
 * and filters off, as `who`. No commit (and no problem) when a one-parent commit would change nothing.
 *
 * With `adopt: false` the commit is only made (frozen), the branch left where it is: a chat's turn freezes its work
 * this way before anything judges it, the check and verifier run on a fresh checkout of exactly that commit
 * (checkCopy), and adoptCommit moves the branch to it only once they pass.
 */
export async function hecateCommit(
  s: Sandbox,
  clone: string,
  x: { start: string; parents: string[]; files: string[]; branch: string; message: string; who: CommitIdentity; adopt?: boolean },
): Promise<{ commit: string | null; manifest?: Manifest; problem?: string }> {
  if (!SHA.test(x.start) || !x.parents.every((p) => SHA.test(p)) || x.parents[0] !== x.start) return { commit: null, problem: "Not committed: Hecate lost track of where the chat's work starts." };
  if (!/^hecate\/[0-9a-z-]+$/.test(x.branch)) return { commit: null, problem: "Not committed: the chat's branch isn't Hecate's." };
  if (!x.who.name || !x.who.email) return { commit: null, problem: "Not committed: Hecate couldn't read this repo's git user.name and user.email." };
  try {
    assertOwnGit(clone);
  } catch (e) {
    return { commit: null, problem: `Not committed: ${e instanceof Error ? e.message : e}` };
  }
  const gitDir = join(clone, ".git");
  const index = join(gitDir, `hecate-index-${randomUUID()}`);
  const git = gitIn(s, clone, { GIT_INDEX_FILE: index });
  const plain = gitIn(s, clone);
  try {
    // What was checked, hashed here in node from the files themselves (git in the clone is never asked what they hold).
    // Only plain files and links are committed: a folder (a nested repository) is refused, never added as a gitlink.
    const algo = x.start.length === 64 ? "sha256" : "sha1";
    const checked = new Map<string, string | null>();
    for (const f of x.files) {
      const e = entryOf(join(clone, f), algo);
      if (e === "other") return { commit: null, problem: `Not committed: ${f} is a folder or something else that isn't a file.` };
      checked.set(f, e);
    }
    // The manifest: each checked path whose entry differs from the start's (its mode and blob, or null when it goes).
    const was = await treeEntries(plain, x.start, x.files);
    if (!was) return { commit: null, problem: "Not committed: git couldn't read the chat's last commit." };
    const manifest: Manifest = {};
    for (const [f, e] of checked) if ((was.get(f) ?? null) !== e) manifest[f] = e;
    const blank = await blankFilters(plain);
    const read = await git(["read-tree", x.start], 1 << 16);
    if (!read.ok) return { commit: null, problem: `Not committed: git couldn't read the chat's last commit (${firstLine(read.out)}).` };
    for (let i = 0; i < x.files.length; i += 500) {
      const batch = x.files.slice(i, i + 500);
      const up = await git([...blank, "-c", "core.fileMode=true", "-c", "core.symlinks=true", "update-index", "--add", "--remove", "--", ...batch], 1 << 20);
      if (!up.ok) return { commit: null, problem: `Not committed: git could not take the turn's files (${firstLine(up.out)}).` };
    }
    const tree = await git(["write-tree"], 1 << 12);
    const t = tree.stdout.trim();
    if (!tree.ok || !SHA.test(t)) return { commit: null, problem: `Not committed: git couldn't write the turn's files (${firstLine(tree.out)}).` };
    // The tree git wrote must hold exactly what node hashed; his folder checks the same of every commit before it lands.
    const wrote = await treeEntries(plain, t, x.files);
    if (!wrote || x.files.some((f) => (wrote.get(f) ?? null) !== checked.get(f))) {
      return { commit: null, problem: "Not committed: git in the chat's copy didn't take the files as they were checked." };
    }
    if (x.parents.length === 1 && !Object.keys(manifest).length) {
      if (x.adopt !== false) await pinToRecorded(s, clone, x.branch, x.start).catch(() => {});
      return { commit: null };
    }
    const sign = x.who.signing ? ["-S"] : ["--no-gpg-sign"];
    const made = await plain([...identityArgs(x.who), "commit-tree", t, ...x.parents.flatMap((p) => ["-p", p]), ...sign, "-m", x.message], 1 << 12);
    const c = made.stdout.trim();
    if (!made.ok || !SHA.test(c)) {
      return {
        commit: null,
        problem: x.who.signing
          ? "Not committed: this repo signs its commits, and signing could not run unattended in the sandbox. The changes are in the chat's copy."
          : `Not committed: git refused the commit (${firstLine(made.out)}).`,
      };
    }
    if (x.adopt !== false) await adoptCommit(s, clone, x.branch, c);
    return { commit: c, manifest };
  } catch (e) {
    return { commit: null, problem: `Not committed: ${e instanceof Error ? e.message : e}` };
  } finally {
    // Removed by the sandbox too: nothing outside it writes under a copy's .git.
    await inSandbox(s, clone, ["/bin/rm", "-f", "--", index, `${index}.lock`]).catch(() => {});
  }
}

/** The chat's branch, HEAD and the clone's index moved to Hecate's commit; any merge or revert git began is over. */
export async function adoptCommit(s: Sandbox, clone: string, branch: string, commit: string): Promise<void> {
  await pinToRecorded(s, clone, branch, commit);
  await inSandbox(s, clone, ["/bin/rm", "-f", "--", ...["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE", "AUTO_MERGE", "REVERT_HEAD", "CHERRY_PICK_HEAD"].map((n) => join(clone, ".git", n))]);
  await gitIn(s, clone)(["revert", "--quit"], 1 << 12);
}

/** Where the fresh checkouts a turn is judged in live: beside the clones, never inside one. */
export const checksDir = (clonesDir: string) => join(real(clonesDir), ".checks");

/**
 * A fresh checkout of exactly `commit`, in a new folder under the clones folder's .checks, for the check or the
 * verifier to judge. Nothing an earlier sandboxed process could write is in it: the clone's sandboxed git bundles the
 * commit (into a folder of Hecate's, not the clone), Hecate's own git fetches it with fsck into a new repository it made, the fetched
 * commit must be `commit` (its id names its whole content), and that is checked out with hooks, filters and his git
 * settings off. His project's installed packages (node_modules, from his folder, not the clone's) are copied in when
 * `modulesFrom` is given. Every sandboxed command's write grant is its own folder, so no process a turn or an earlier
 * check started (one that escaped its process group) can write here.
 */
export async function checkCopy(s: Sandbox, clone: string, commit: string, x: { clonesDir: string; modulesFrom: string | null }): Promise<string> {
  if (!SHA.test(commit)) throw new Error("the commit to judge isn't known");
  assertOwnGit(clone);
  const root = checksDir(x.clonesDir);
  mkdirSync(root, { recursive: true });
  const dir = join(root, randomUUID());
  mkdirSync(dir);
  const id = randomUUID().slice(0, 8);
  const ref = `refs/hecate-check/${id}`;
  // The bundle goes into a folder of Hecate's beside the judged copies, never into the clone, where a process the
  // turn left behind could swap it: the clone's git, sandboxed, may write only there for this one command.
  const holder = join(root, `bundle-${id}`);
  mkdirSync(holder);
  const bundle = join(holder, "judged.bundle");
  const git = gitIn(s, clone);
  const ours = (args: string[]) =>
    execFileSync("/usr/bin/git", ["-C", dir, ...SAFE_GIT, "-c", "core.symlinks=true", "-c", "core.autocrlf=false", ...args], {
      encoding: "utf8",
      timeout: 300_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1" },
    }).trim();
  try {
    const marked = await git(["update-ref", ref, commit], 1 << 12);
    if (!marked.ok) throw new Error(`git couldn't mark the commit to judge (${firstLine(marked.out)})`);
    const made = await sandboxedExec(["/usr/bin/git", ...SAFE_GIT, "-C", clone, "bundle", "create", "-q", bundle, ref], {
      projectPath: holder,
      privatePaths: s.privatePaths,
      hubPort: s.hubPort,
      timeoutMs: 300_000,
      maxBuffer: 1 << 16,
      env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1" },
    });
    await git(["update-ref", "-d", ref], 1 << 12);
    if (!made.ok) throw new Error(`git couldn't bundle the commit to judge (${firstLine(made.out)})`);
    if (!lstatSync(bundle, { throwIfNoEntry: false })?.isFile()) throw new Error("the bundle of the commit to judge isn't a plain file");
    ours(["init", "-q"]);
    ours(["-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true", "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", bundle, `${ref}:refs/heads/judged`]);
    if (ours(["rev-parse", "--verify", "-q", "refs/heads/judged^{commit}"]) !== commit) throw new Error("the commit brought in to judge isn't the one made");
    ours(["checkout", "-q", "judged"]);
    if (ours(["rev-parse", "HEAD"]) !== commit) throw new Error("the checkout to judge isn't the commit made");
  } catch (e) {
    removeCopy(dir);
    throw e;
  } finally {
    removeCopy(holder);
  }
  if (x.modulesFrom && copyModules(x.modulesFrom, dir)) appendFileSync(join(dir, ".git", "info", "exclude"), "\nnode_modules\n");
  return dir;
}

/**
 * What a commit changes against its first parent, as Hecate checked it: each path with "<mode> <blob>", or null when
 * the path goes. His folder lands a commit only when git there, in his own store, sees exactly this.
 */
export type Manifest = Record<string, string | null>;

/**
 * A path's tree entry as git would write it, computed in node from the file itself: "<mode> <blob>" (a link's blob
 * is its target; executable when the owner may run it, as git's core.fileMode reads it), null when nothing is there,
 * "other" for a folder or anything else.
 */
export function entryOf(abs: string, algo: "sha1" | "sha256"): string | null | "other" {
  let st;
  try {
    st = lstatSync(abs, { throwIfNoEntry: false });
  } catch {
    return null; // a parent that isn't a folder: nothing is there
  }
  if (!st) return null;
  let body: Buffer;
  let mode: string;
  if (st.isSymbolicLink()) {
    body = readlinkSync(abs, { encoding: "buffer" });
    mode = "120000";
  } else if (st.isFile()) {
    body = readFileSync(abs);
    mode = st.mode & 0o100 ? "100755" : "100644";
  } else return "other";
  const h = createHash(algo);
  h.update(`blob ${body.length}\0`);
  h.update(body);
  return `${mode} ${h.digest("hex")}`;
}

/** The entries `files` have in a commit or tree (only those that are there), read by git in the clone. */
async function treeEntries(git: ReturnType<typeof gitIn>, ish: string, files: string[]): Promise<Map<string, string> | null> {
  const out = new Map<string, string>();
  for (let i = 0; i < files.length; i += 500) {
    // ls-tree matches its paths literally (no wildcards), so a path is only ever itself.
    const r = await git(["ls-tree", "-r", "-z", "--full-tree", ish, "--", ...files.slice(i, i + 500)], 1 << 24);
    if (!r.ok) return null;
    for (const rec of r.stdout.split("\0")) {
      const m = rec.match(/^(\d{6}) \w+ ([0-9a-f]{40,64})\t([\s\S]+)$/);
      if (m) out.set(m[3], `${m[1]} ${m[2]}`);
    }
  }
  return out;
}

const inSandbox = (s: Sandbox, clone: string, argv: string[]) => sandboxedExec(argv, { projectPath: clone, privatePaths: s.privatePaths, hubPort: s.hubPort, timeoutMs: 30_000, maxBuffer: 1 << 12 });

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

const firstLine = (t: string) =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" ")
    .slice(0, 300) || "no output";
