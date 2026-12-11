// Landing, in his folder (the clone side is src/runner/landing.ts, the queue src/hub/landing.ts). A chat's work lands
// as one merge commit "Land: <chat title>" on the branch the chat started from, built without touching his folder:
// the chat's commits come in through a bundle its clone's sandboxed git writes, fetched with fsck, no tags and no
// submodules, without writing a ref; only a chain of commits Hecate itself made on the chat's branch is accepted; the
// merge's tree comes from `git merge-tree` and its commit from `git commit-tree`. Every gate is tried again right
// before anything moves. Then, journaled in the hub first: his branch moves with a compare-and-swap (`update-ref <new>
// <old>`, so a commit of his made meanwhile wins) and `git read-tree -m -u` writes only the files the landing changes,
// refusing any he has changed or any plain untracked file in the way; it writes over an ignored file without a word,
// so untracked and ignored files and links in the way are looked for once more right before it (inTheWay). A crash or a failure in between is settled from the
// journal: finished when every file is the landing's or his branch's, else put back, his own edits always left byte for
// byte. Nothing here pushes, fetches from or touches a remote, runs the ship recipe or moves another branch.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readlinkSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { HubClient } from "./hub-client.ts";
import type { LandJob } from "../hub/landing.ts";
import { SAFE_GIT, isSwiftMarker, sandboxedExec } from "./check.ts";
import { chatCopyFor, real, retireClone } from "./chatclone.ts";
import { assertOwnGit } from "./selfrepo.ts";
import { riskyChanges, type TreeView } from "./ship.ts";
import { landsAutomatically, plain } from "./landwaits.ts";

type Sandbox = { privatePaths: string[]; hubPort: number };
type Settings = Sandbox & { clonesDir: string; log: (line: string) => void };

const SHA = /^[0-9a-f]{40,64}$/;

/**
 * git in his folder: his own repository and config (trusted), with hooks off and submodules never recursed into
 * (nothing of the repo runs as him here). Never reads stdin, so nothing it starts (a signing prompt) can wait on it.
 */
function his(path: string, args: string[], o: { input?: string; timeoutMs?: number } = {}): { ok: boolean; out: string } {
  try {
    const out = execFileSync("/usr/bin/git", ["-C", path, "-c", "core.hooksPath=/dev/null", "-c", "core.pager=cat", "-c", "submodule.recurse=false", ...args], {
      encoding: "utf8",
      timeout: o.timeoutMs ?? 120_000,
      input: o.input,
      stdio: [o.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      maxBuffer: 64 << 20,
    });
    return { ok: true, out };
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, out: `${x.stderr ?? ""}${x.stdout ?? ""}` || String(x.message) };
  }
}

const line = (r: { out: string }) => r.out.trim();

const gitPath = (path: string, name: string) => {
  const p = line(his(path, ["rev-parse", "--git-path", name]));
  return p.startsWith("/") ? p : join(path, p);
};

/** The branch his folder has checked out (refs/heads/<name>), or null when HEAD is detached. */
function headRef(path: string): string | null {
  const r = his(path, ["symbolic-ref", "-q", "HEAD"]);
  return r.ok && line(r).startsWith("refs/heads/") ? line(r) : null;
}

/** Why his folder is not in a state a landing may write into (mid-merge, rebase, detached, another branch), or null. */
export function folderState(path: string, branch: string | null): string | null {
  for (const [name, what] of [
    ["MERGE_HEAD", "it is in the middle of a merge"],
    ["rebase-merge", "it is in the middle of a rebase"],
    ["rebase-apply", "it is in the middle of a rebase or git am"],
    ["CHERRY_PICK_HEAD", "it is in the middle of a cherry-pick"],
    ["REVERT_HEAD", "it is in the middle of a revert"],
    ["BISECT_LOG", "it is in the middle of a bisect"],
  ] as const) {
    if (existsSync(gitPath(path, name))) return what;
  }
  if (existsSync(gitPath(path, "index.lock"))) return "git is working in it right now (index.lock)";
  const ref = headRef(path);
  if (!ref) return "it is on a detached HEAD, not on a branch";
  if (!branch) return "the chat doesn't know which of your branches it started from";
  if (ref !== `refs/heads/${branch}`) return `it is on branch ${ref.slice("refs/heads/".length)}, and this chat started from ${branch}`;
  return null;
}

/** His uncommitted paths (staged, unstaged, untracked) and which of them are staged. */
function dirtyPaths(path: string): { all: Set<string>; staged: Set<string> } | null {
  const r = his(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none"]);
  if (!r.ok) return null;
  const all = new Set<string>();
  const staged = new Set<string>();
  for (const entry of r.out.split("\0")) {
    if (entry.length < 4) continue;
    const f = entry.slice(3);
    all.add(f);
    if (entry[0] !== " " && entry[0] !== "?") staged.add(f);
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

/** What changes between two commits or trees: each path with its new mode and blob ("000000" and null when it goes). */
function changes(path: string, from: string, to: string): { file: string; mode: string; blob: string | null }[] | null {
  const r = his(path, ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", from, to]);
  if (!r.ok) return null;
  const parts = r.out.split("\0");
  const out: { file: string; mode: string; blob: string | null }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = parts[i].match(/^:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) \w/);
    if (!m) continue;
    out.push({ file: parts[i + 1], mode: m[1], blob: /^0+$/.test(m[2]) ? null : m[2] });
  }
  return out;
}

/**
 * A commit's or tree's files as Ship's risky list reads them (src/runner/ship.ts TreeView): whether a path is there,
 * and a regular file's text, both read from his folder's own object store, matched without regard to case (as his
 * disk opens files).
 */
function treeView(path: string, tree: string): TreeView {
  const files = new Map<string, { mode: string; blob: string }>();
  const dirs = new Set<string>();
  const r = his(path, ["ls-tree", "-r", "-z", "--full-tree", tree]);
  for (const rec of r.ok ? r.out.split("\0") : []) {
    const m = rec.match(/^(\d{6}) \w+ ([0-9a-f]{40,64})\t([\s\S]+)$/);
    if (!m) continue;
    const f = m[3].toLowerCase();
    files.set(f, { mode: m[1], blob: m[2] });
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  const key = (rel: string) => rel.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "").toLowerCase();
  return {
    exists: (rel) => files.has(key(rel)) || dirs.has(key(rel)),
    text: (rel, max) => {
      const e = files.get(key(rel));
      if (!e || (e.mode !== "100644" && e.mode !== "100755")) return null;
      const size = Number(line(his(path, ["cat-file", "-s", e.blob])));
      if (!(size <= max)) return null;
      const t = his(path, ["cat-file", "blob", e.blob]);
      return t.ok ? t.out : null;
    },
  };
}

/** The blobs his index holds for these paths (stage 0; a conflicted path's "conflict"), or null when git can't say. */
function indexBlobs(path: string, files: string[]): Map<string, string> | null {
  const out = new Map<string, string>();
  for (let i = 0; i < files.length; i += 500) {
    const r = his(path, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", ...files.slice(i, i + 500)]);
    if (!r.ok) return null;
    for (const rec of r.out.split("\0")) {
      const m = rec.match(/^\d{6} ([0-9a-f]{40,64}) (\d)\t([\s\S]+)$/);
      if (m) out.set(m[3], m[2] === "0" ? m[1] : "conflict");
    }
  }
  return out;
}

/** A path's blob in a commit, or null when it isn't there. */
const blobAt = (path: string, commit: string, f: string): string | null => {
  const r = his(path, ["rev-parse", "-q", "--verify", `${commit}:${f}`]);
  return r.ok && SHA.test(line(r)) ? line(r) : null;
};

/** What a path in his folder holds, as a blob name: null when absent, "other" for a folder or anything else. */
function folderBlob(path: string, f: string): string | null {
  let st;
  try {
    st = lstatSync(join(path, f), { throwIfNoEntry: false });
  } catch {
    return "other"; // a parent that is a file or can't be read
  }
  if (!st) return null;
  if (st.isSymbolicLink()) return line(his(path, ["hash-object", "--stdin"], { input: readlinkSync(join(path, f)) })) || "other";
  if (!st.isFile()) return "other";
  const r = his(path, ["hash-object", "--", f]);
  return r.ok ? line(r) : "other";
}

/**
 * A path the landing writes whose parent in his folder isn't a plain folder (a link, or a file the landing doesn't
 * replace): git could follow or remove it, so the landing waits. Returns the first such parent, or null.
 */
function blockedParent(path: string, touched: string[], tracked: Set<string>): string | null {
  const replaced = new Set(touched.filter((f) => tracked.has(f)));
  for (const f of touched) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) {
      const p = parts.slice(0, i).join("/");
      let st;
      try {
        st = lstatSync(join(path, p), { throwIfNoEntry: false });
      } catch {
        return p; // can't be looked at (ENOTDIR and the like): in the way
      }
      if (!st) break;
      if (st.isDirectory() && !st.isSymbolicLink()) continue;
      if (st.isFile() && replaced.has(p)) break;
      return p;
    }
  }
  return null;
}

/** Why a file is on Ship's risky list, in words that say when it runs: "runs on every push (CI workflow)". Other reasons stand as they are. */
export function riskyWhy(why: string): string {
  const known: Record<string, string> = {
    CI: "runs on every push (CI workflow)",
    "npm scripts and dependencies": "runs on npm install and npm scripts (package.json)",
    "build settings": "changes what a build runs (build settings)",
    executable: "can be run as a program (executable file)",
    "a symlink": "points somewhere else when read (a symlink)",
    "the recipe runs it": "runs when the project ships (a file its ship recipe runs)",
  };
  return known[why] ?? why;
}

type Report = {
  outcome: "begin" | "landed" | "waiting" | "catch_up" | "held" | "stopped" | "nothing";
  note?: string;
  before?: string;
  merge?: string;
  touched?: string[];
  mergeCommit?: string;
  branch?: string;
  files?: string[];
  digests?: string[];
  /** A hold for a commit whose check couldn't fully run: the hub names it from its own record. */
  unrun?: boolean;
  /** Risky files that land on his setting, not his OK, each with why it is on the list (begin and landed). */
  autoLanded?: { file: string; why: string; raw?: string; digest?: string }[];
  /** A catch-up for a conflict: the conflicted files, and the chats whose landings changed them since its work started. */
  conflict?: { paths: string[]; by: { chatId: string; paths: string[] }[] };
};

/**
 * The files the merge of the chat's work onto his branch conflicts in (git merge-tree, nothing written to his folder),
 * and, from the Hecate-Chat trailers of the landings on his branch since the chat's work started, which chats' landings
 * changed them. Null when git can't say (the catch-up goes on without names).
 */
export function conflictWith(path: string, head: string, job: Pick<LandJob, "readyCommit" | "baseCommit">): { paths: string[]; by: { chatId: string; paths: string[] }[] } | null {
  const r = his(path, ["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", head, job.readyCommit]);
  if (r.ok) return null; // no conflict
  const parts = r.out.split("\0");
  if (!SHA.test(parts[0]?.trim() ?? "")) return null; // an error, not a conflict
  const paths = [...new Set(parts.slice(1).filter(Boolean))].slice(0, 50);
  if (!paths.length) return null;
  const by: { chatId: string; paths: string[] }[] = [];
  const base = job.baseCommit && SHA.test(job.baseCommit) && his(path, ["merge-base", "--is-ancestor", job.baseCommit, head]).ok ? job.baseCommit : null;
  if (!base) return { paths, by };
  const log = his(path, ["log", "--first-parent", "-n", "200", "-z", "--format=%H %(trailers:key=Hecate-Chat,valueonly,separator=%x2C)", `${base}..${head}`]);
  for (const rec of log.ok ? log.out.split("\0") : []) {
    const m = rec.trim().match(/^([0-9a-f]{40,64}) ([0-9a-z-]{1,64})/);
    if (!m) continue;
    const d = his(path, ["--literal-pathspecs", "diff", "--name-only", "-z", "--no-renames", `${m[1]}^1`, m[1], "--", ...paths]);
    const changed = d.ok ? d.out.split("\0").filter(Boolean) : [];
    if (!changed.length) continue;
    const seen = by.find((x) => x.chatId === m[2]);
    if (seen) seen.paths = [...new Set([...seen.paths, ...changed])];
    else if (by.length < 20) by.push({ chatId: m[2], paths: changed });
  }
  return { paths, by };
}

/** Why his folder holds a landing that would write `touched` on top of `head`, or null: his uncommitted work and anything in the way. */
function folderHolds(path: string, head: string, touched: string[]): string | null {
  const dirty = dirtyPaths(path);
  if (!dirty) return "git couldn't read its status";
  // Anything staged holds every landing; unstaged or new files hold it only when the landing touches them.
  if (dirty.staged.size) return `staged changes in ${[...dirty.staged].slice(0, 3).join(", ")}`;
  const clash = touched.filter((f) => dirty.all.has(f) || [...dirty.all].some((d) => d.startsWith(f + "/") || f.startsWith(d.endsWith("/") ? d : d + "/")));
  if (clash.length) return `uncommitted changes in ${clash.slice(0, 3).join(", ")}`;
  return inTheWay(path, head, touched);
}

/**
 * What git status doesn't show but `read-tree -m -u` would write over or through: a link or file where the landing
 * needs a folder, and a file git ignores where it lands one. Asked again right before the files are written.
 */
function inTheWay(path: string, head: string, touched: string[]): string | null {
  const listed = his(path, ["ls-tree", "-r", "--name-only", "-z", head]);
  if (!listed.ok) return "git couldn't read its branch's files";
  const tracked = new Set(listed.out.split("\0").filter(Boolean));
  // Parents first: past a link or a file, a path can't be looked at (and lstat would fail, or follow the link).
  const parent = blockedParent(path, touched, tracked);
  if (parent) return `${parent} is a link or a file where it lands a folder`;
  // A file git ignores, where the landing would write one: git could overwrite it without a word.
  const ignored = touched.filter((f) => {
    if (tracked.has(f)) return false;
    try {
      return !!lstatSync(join(path, f), { throwIfNoEntry: false });
    } catch {
      return true; // can't be looked at: taken as in the way
    }
  });
  if (ignored.length) return `a file of yours that git doesn't track is where it lands one: ${ignored.slice(0, 3).join(", ")}`;
  return null;
}

/**
 * Lands one chat (the hub's job), or says why not: every gate, then the merge. Reports each step to the hub. His
 * folder is left as it was unless the landing completed, and his own edits are never written over.
 */
export async function landChat(hub: HubClient, job: LandJob, s: Settings, progress: { reported: boolean } = { reported: false }): Promise<Report["outcome"]> {
  const report = async (r: Report) => {
    await hub.call("POST", `/v1/chats/${encodeURIComponent(job.chatId)}/landing`, { ...r, claim: job.claim });
    // Any outcome but begin ends this claim: nothing more may be said of it.
    if (r.outcome !== "begin") progress.reported = true;
    return r.outcome;
  };
  const path = job.projectPath;
  const retire = () => retireClone(hub, s.clonesDir, { id: job.chatId, projectId: job.projectId, workDir: job.workDir }).catch(() => false);

  // A landing that was under way when the runner stopped: finished, or put back, before anything else. Put back, it
  // goes round the queue again, through every gate (the hub's too).
  if (job.journal) {
    const j = job.journal;
    const settled = settle(path, j, "finish");
    if (settled.outcome === "landed") {
      const r = await report({ outcome: "landed", mergeCommit: settled.merge, before: j.before, touched: j.touched, branch: settled.branch });
      await retire();
      return r;
    }
    if (settled.outcome === "stopped") return report({ outcome: "stopped", note: settled.note });
    s.log(`[${job.projectId}] a landing of ${job.title} was cut short; nothing of it is in your folder, and it is tried again`);
    return report({ outcome: "waiting", note: "Ready to land · a landing cut short was put back; it is tried again" });
  }

  // A commit whose check couldn't fully run lands only with his OK of exactly this commit: whatever route brought the
  // chat here (a restart, a retry, a catch-up), nothing of it moves toward his folder without it.
  if (job.unrun && !job.unrunOk) return report({ outcome: "held", note: job.unrun, unrun: true });

  // The chat's copy: still exactly where Hecate keeps it, with a .git of its own.
  try {
    if (chatCopyFor(s.clonesDir, job.projectId, job.chatId) !== job.workDir || real(job.workDir) !== job.workDir) throw new Error("its copy isn't where Hecate keeps it");
    assertOwnGit(job.workDir);
  } catch (e) {
    return report({ outcome: "stopped", note: `Hecate won't land from its copy: ${e instanceof Error ? e.message : e}` });
  }

  const state = folderState(path, job.baseBranch);
  if (state) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (${state})` });
  const branch = job.baseBranch!;
  const ref = `refs/heads/${branch}`;
  const head = line(his(path, ["rev-parse", "--verify", "-q", ref]));
  if (!SHA.test(head)) return report({ outcome: "waiting", note: "Ready to land · waiting for your folder (git couldn't read its branch)" });

  // The chat's commits, into his folder's object store only, and only the commit its checks passed.
  const brought = await bringChat(path, job, s);
  if ("note" in brought) return report({ outcome: brought.outcome, note: brought.note });

  // Only commits Hecate made on the chat's branch, from its own index with parents it chose, come in: one the agent
  // made itself (in any turn) would bring in what no check judged.
  const stranger = notRecorded(path, job, head);
  if (stranger) return report({ outcome: "stopped", note: stranger });

  const bad = forbidden([...pathsIn(path, job.readyCommit, head), ...(changes(path, head, job.readyCommit) ?? []).map((c) => c.file)]);
  if (bad.length) return report({ outcome: "stopped", note: `Its commits add files a landing never brings into your folder: ${bad.slice(0, 5).join(", ")}` });

  // The merge, made without touching his folder. His branch moved on (the check would be stale) or it conflicts: a
  // catch-up turn first.
  const preview = his(path, ["merge-tree", "--write-tree", "--no-messages", head, job.readyCommit]);
  const tree = preview.out.split("\n")[0]?.trim() ?? "";
  if (!preview.ok || !SHA.test(tree)) {
    // A conflict: which files, and which landings since the chat's work started brought the other side (the hub names them).
    const conflict = preview.ok ? null : conflictWith(path, head, job);
    return report({ outcome: "catch_up", note: "Catching up: its work conflicts with your folder's latest work", ...(conflict ? { conflict } : {}) });
  }
  if (job.baseCommit !== head) return report({ outcome: "catch_up", note: "Catching up with your folder's latest work before it lands" });

  const changed = changes(path, head, tree);
  if (!changed) return report({ outcome: "waiting", note: "Ready to land · waiting for your folder (git couldn't compare the landing with it)" });
  const touched = changed.map((c) => c.file);
  if (!touched.length) return report({ outcome: "nothing", note: "Nothing to land: its work is already in your folder" });

  // Files that can change what runs as him (Ship's list: package.json, .gitattributes, executables, links…), judged on
  // the merged result's own paths, modes and files (a script there naming a new file holds that file too): they wait
  // for his OK, which covers exactly the content he was shown.
  const byFile = new Map(changed.map((c) => [c.file, c]));
  // The Swift markers (SWIFT_MARKERS) decide whether a check runs at all, so a chat that adds, removes or renames one
  // always waits for his OK of exactly those files, whatever else may land without it. (Editing a marker that is
  // already there changes nothing the classifier reads: only the paths count.)
  const markers = changed.filter((c) => isSwiftMarker(c.file) && (c.blob === null || blobAt(path, head, c.file) === null));
  const markerDigests = markers.map((c) => `${c.file}:${c.mode}:${c.blob ?? "gone"}`);
  if (markers.length && !markerDigests.every((d) => job.landOk.includes(d))) {
    const named = markers.slice(0, 6).map((c) => `${plain(c.file, 200)} (${c.blob ? "added" : "removed"})`).join(", ") + (markers.length > 6 ? ` and ${markers.length - 6} more` : "");
    return report({ outcome: "held", note: `files that decide whether its check can run here: ${named}`, files: markers.map((c) => c.file), digests: markerDigests });
  }
  const risky =riskyChanges(path, job.recipe.steps, job.recipe.privacyCheck, touched, (f) => byFile.get(f)?.mode ?? null, treeView(path, tree)).filter((w) => !w.warnOnly);
  // His setting "land automatically" (8 Dec 2026): when the verifier passed (only such commits are here) and no part of the check was left unrun
  // (a commit with `unrun` set never gets here without his OK, and then still waits for these files), the files land without his OK, and the landing names each with why it is on the list.
  // The Swift markers above are never covered by it.
  // What always waits (src/runner/landwaits.ts: empty today, by his choice) is judged by that one list, whatever the setting says.
  const digestOf = (w: { file: string }) => `${w.file}:${byFile.get(w.file)?.mode}:${byFile.get(w.file)?.blob ?? "gone"}`;
  const waiting = risky.filter((w) => !job.landOk.includes(digestOf(w)));
  const withMode = (w: { file: string; why: string }) => ({ file: w.file, why: w.why, mode: byFile.get(w.file)?.mode ?? null });
  const automatic = waiting.filter((w) => landsAutomatically(job, withMode(w)));
  const mustHold = waiting.filter((w) => !landsAutomatically(job, withMode(w)));
  const auto = mustHold.length ? [] : automatic.map((w) => ({ file: w.file, why: riskyWhy(w.why), raw: w.why, digest: digestOf(w) }));
  if (mustHold.length) {
    // The setting in play: only the files that still wait are asked about (the rest land by it once those are OK'd).
    // Otherwise every risky file is named, as it always was.
    const listed = automatic.length ? mustHold : risky;
    const named = listed.slice(0, 6).map((w) => `${plain(w.file, 200)} (${plain(w.why, 120)})`).join(", ") + (listed.length > 6 ? ` and ${listed.length - 6} more` : "");
    return report({ outcome: "held", note: named, files: listed.map((w) => w.file), digests: listed.map(digestOf) });
  }

  const holds = folderHolds(path, head, touched);
  if (holds) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (${holds})` });

  // The merge commit, as an object only: signing (his own setting) that can't run unattended fails here, fast, with
  // nothing in his folder changed.
  const message = `${job.subject}\n\n${job.undoes ? `Undoes landing ${job.undoes}.\n\n` : ""}Hecate-Chat: ${job.chatId}\nHecate-Task: ${job.taskId}\nHecate-Result: /v1/tasks/${job.taskId}/result\n`;
  const signs = line(his(path, ["config", "--type=bool", "--get", "commit.gpgsign"])) === "true";
  const made = his(path, ["commit-tree", tree, "-p", head, "-p", job.readyCommit, signs ? "-S" : "--no-gpg-sign", "-F", "-"], { input: message, timeoutMs: 60_000 });
  const merge = line(made);
  if (!made.ok || !SHA.test(merge)) {
    return report({ outcome: "stopped", note: `git couldn't make the landing's commit in your folder${signs ? " (your commits are signed, and signing couldn't run unattended)" : ""}: ${firstLine(made.out)}` });
  }

  // Every gate once more, right before anything moves: the same branch at the same commit, nothing of his in the way.
  const again = folderState(path, branch) ?? (line(his(path, ["rev-parse", "--verify", "-q", ref])) !== head ? "your branch moved on" : null) ?? folderHolds(path, head, touched);
  if (again) return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (${again})` });

  // Journal first. Then his branch moves only if it is still where it was; then the files.
  // The hub looks at the setting once more as it journals: switched to "wait" meanwhile, it holds these files instead.
  const began = await hub.call("POST", `/v1/chats/${encodeURIComponent(job.chatId)}/landing`, { outcome: "begin", before: head, merge, touched, branch, autoLanded: auto, claim: job.claim });
  if (began?.held === true) {
    progress.reported = true;
    return "held";
  }
  // A ship of the project started meanwhile: the hub put the chat back in the queue, nothing was begun.
  if (began?.wait === true) {
    progress.reported = true;
    return "waiting";
  }
  const journal = { before: head, merge, branch, touched };
  const moved = his(path, ["update-ref", "-m", `Hecate: ${job.subject}`, ref, merge, head]);
  // Refused (his branch moved on a moment ago): nothing moved and no file was written.
  if (!moved.ok) return report({ outcome: "waiting", note: "Ready to land · your branch moved while it was landing; it is tried again" });
  // He switched branch a moment ago: his branch goes back (only if still at the merge) and no file is written.
  if (headRef(path) !== ref) {
    const back = his(path, ["update-ref", "-m", "Hecate: a landing put back", ref, head, merge]);
    if (!back.ok) return report({ outcome: "stopped", note: `you switched branch while it was landing, and ${branch} couldn't be moved back (${firstLine(back.out)}); look at your folder` });
    return report({ outcome: "waiting", note: "Ready to land · you switched branch while it was landing; it is tried again" });
  }
  // Right before the files: read-tree -m -u refuses a plain untracked file in the way but writes over an ignored one
  // without a word, so what is in the way (an untracked or ignored file, a link or file where a folder goes) is looked
  // at once more; found, his branch goes back (no file has been written).
  const blocked = inTheWay(path, head, touched);
  if (blocked) {
    const back = his(path, ["update-ref", "-m", "Hecate: a landing put back", ref, head, merge]);
    if (!back.ok) return report({ outcome: "stopped", note: `something of yours came into its way while it was landing, and ${branch} couldn't be moved back (${firstLine(back.out)}); look at your folder` });
    return report({ outcome: "waiting", note: `Ready to land · waiting for your folder (${blocked})` });
  }
  his(path, ["update-index", "-q", "--refresh"]);
  const wrote = his(path, ["read-tree", "-m", "-u", head, merge]);
  if (!wrote.ok || headRef(path) !== ref) {
    const back = settle(path, journal, "put back");
    if (back.outcome === "stopped") return report({ outcome: "stopped", note: back.note });
    if (back.outcome === "landed") {
      const r = await report({ outcome: "landed", mergeCommit: merge, before: head, touched, branch, autoLanded: auto });
      await retire();
      return r;
    }
    return report({ outcome: "waiting", note: `Ready to land · git wouldn't write its files into your folder (${firstLine(wrote.out)})` });
  }
  const r = await report({ outcome: "landed", mergeCommit: merge, before: head, touched, branch, autoLanded: auto });
  await retire();
  return r;
}

/**
 * Why the chat's commits aren't all Hecate's own, or null: the first-parent chain from the commit it lands back to
 * where it stands on his branch must be commits Hecate recorded, and each one's other parent (a catch-up's) his.
 */
function notRecorded(path: string, job: LandJob, head: string): string | null {
  const recorded = new Map(job.recorded.map((r) => [r.commit, r.manifest]));
  const stop = job.baseCommit && SHA.test(job.baseCommit) && his(path, ["cat-file", "-e", `${job.baseCommit}^{commit}`]).ok ? job.baseCommit : head;
  const chain = his(path, ["rev-list", "--first-parent", "--parents", job.readyCommit, `^${stop}`]);
  if (!chain.ok) return "Hecate couldn't read the chat's commits in your folder";
  const lines = chain.out.trim().split("\n").filter(Boolean);
  if (!lines.length) return null;
  for (const l of lines) {
    const [c, first, ...others] = l.split(" ");
    if (!recorded.has(c)) return `its branch holds a commit Hecate didn't make (${c.slice(0, 12)}), so what would land isn't what was checked`;
    // What the commit changes, as git in his folder (his own store, fsck'd) sees it, must be exactly what Hecate hashed
    // from the checked files: git in the chat's copy (replace refs, a doctored commit-graph) is never taken at its word.
    const manifest = recorded.get(c);
    if (!manifest) return `Hecate has no record of what its commit ${c.slice(0, 12)} changes, so it can't tell that it is what was checked`;
    const seen = first ? changes(path, first, c) : null;
    if (!seen) return `Hecate couldn't read what its commit ${c.slice(0, 12)} changes in your folder`;
    const want = new Map(Object.entries(manifest));
    const differs = (x: { file: string; mode: string; blob: string | null }) => !want.has(x.file) || want.get(x.file) !== (x.blob ? `${x.mode} ${x.blob}` : null);
    if (seen.length !== want.size || seen.some(differs)) {
      const got = new Set(seen.map((x) => x.file));
      const odd = [...seen.filter(differs).map((x) => x.file), ...[...want.keys()].filter((f) => !got.has(f))];
      return `its commit ${c.slice(0, 12)} doesn't hold what was checked (${odd.slice(0, 3).join(", ") || "its files"}), so it isn't landed`;
    }
    for (const o of others) {
      if (!his(path, ["merge-base", "--is-ancestor", o, head]).ok) return `its branch merges a commit that isn't on your branch (${o.slice(0, 12)})`;
    }
  }
  return null;
}

/**
 * Brings the chat's tip into his folder: the clone's sandboxed git bundles what his folder lacks into a new file in
 * the clone, his folder's git fetches it (fsck on, no tags, no submodules) without writing any ref or FETCH_HEAD, and
 * the file goes. Refused unless the tip is the commit the chat's last passed turn left.
 */
async function bringChat(path: string, job: LandJob, s: Sandbox): Promise<{ ok: true } | { outcome: "stopped" | "waiting" | "nothing"; note: string }> {
  if (his(path, ["cat-file", "-e", `${job.readyCommit}^{commit}`]).ok) return { ok: true }; // already here (an earlier try)
  const tip = await sandboxedExec(["/usr/bin/git", ...SAFE_GIT, "rev-parse", "--verify", "-q", "HEAD"], {
    projectPath: job.workDir,
    privatePaths: s.privatePaths,
    hubPort: s.hubPort,
    timeoutMs: 30_000,
    maxBuffer: 1 << 12,
    env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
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
    const fetched = his(path, [
      ...SAFE_GIT,
      "-c", "fetch.fsckObjects=true",
      "-c", "transfer.fsckObjects=true",
      "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", bundle, "HEAD",
    ]); // prettier-ignore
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

/**
 * Settles a landing that was under way (from its journal): after a crash ("finish") or a failure ("put back").
 *  - His branch still at `before`: nothing of it is in his folder (files are written only after the branch moved).
 *  - His branch past the merge (he committed on top of it): it landed.
 *  - His branch at the merge: each file the landing touches is looked at. Finishing, with every file either the
 *    landing's or his branch's old one, the rest is written and it landed. Otherwise it is put back: files holding the
 *    landing's content get his branch's back, his branch goes back to `before` (only if still at the merge), and a
 *    file holding anything else (his edit) is left byte for byte and named, and the chat stops to ask him.
 *  - Anything else (his branch went elsewhere, or he switched branch): nothing is touched; it stops and asks.
 */
export function settle(
  path: string,
  j: { before: string; merge: string | null; branch: string | null; touched: string[] },
  how: "finish" | "put back",
): { outcome: "clear" } | { outcome: "landed"; merge: string; branch: string } | { outcome: "stopped"; note: string } {
  if (!j.merge || !j.branch) return { outcome: "clear" }; // the merge was never made: nothing of it can be in his folder
  const ref = `refs/heads/${j.branch}`;
  const tip = line(his(path, ["rev-parse", "--verify", "-q", ref]));
  if (!SHA.test(tip)) return { outcome: "stopped", note: `a landing was cut short and your branch ${j.branch} isn't there any more; look at your folder` };
  if (tip === j.before) return { outcome: "clear" };
  if (tip !== j.merge) {
    if (his(path, ["merge-base", "--is-ancestor", j.merge, tip]).ok) return { outcome: "landed", merge: j.merge, branch: j.branch };
    return { outcome: "stopped", note: `a landing was cut short and your branch ${j.branch} has moved somewhere else since; look at your folder` };
  }
  if (headRef(path) !== ref) return { outcome: "stopped", note: `a landing was cut short and your folder is on another branch now; ${j.branch} has its commit, its files may not; look at your folder` };
  if (existsSync(gitPath(path, "index.lock"))) return { outcome: "stopped", note: "a landing was cut short while git was writing in your folder (index.lock is left); look at it before landing again" };

  // Each file the landing touches, in his folder and in his index: the landing's, his branch's old one, or his (an
  // edit, or something staged that is neither), which is never written over, staged or unstaged.
  const staged = indexBlobs(path, j.touched);
  const ours: string[] = [];
  const old: string[] = [];
  const his_: string[] = [];
  for (const f of j.touched) {
    const have = folderBlob(path, f);
    const after = blobAt(path, j.merge, f);
    const before = blobAt(path, j.before, f);
    const inIndex = staged ? (staged.get(f) ?? null) : "unknown";
    if (inIndex !== after && inIndex !== before) his_.push(f);
    else if (have === after) ours.push(f);
    else if (have === before) old.push(f);
    else his_.push(f);
  }
  // git with its paths taken as they are (never as patterns), so a file named like a wildcard is only itself.
  const exact = (args: string[]) => his(path, ["--literal-pathspecs", ...args]);
  if (how === "finish" && !his_.length) {
    // Finish: the files still as his branch had them get the landing's; the index follows the landing's commit for
    // them all (each held the landing's or his branch's content, never anything of his).
    for (const f of old) {
      if (blobAt(path, j.merge, f)) {
        const w = exact(["checkout", j.merge, "--", f]);
        if (!w.ok) return { outcome: "stopped", note: `a landing cut short couldn't finish writing ${f} (${firstLine(w.out)}); look at your folder` };
      } else {
        exact(["rm", "-q", "--cached", "--ignore-unmatch", "--", f]);
        rmSync(join(path, f), { force: true });
      }
    }
    if (j.touched.length) exact(["reset", "-q", j.merge, "--", ...j.touched]);
    return { outcome: "landed", merge: j.merge, branch: j.branch };
  }
  // Put back: only files holding exactly the landing's content; then his branch, then the index for those same
  // paths (his staged and unstaged edits elsewhere are left as they are).
  for (const f of ours) {
    if (blobAt(path, j.before, f)) {
      const w = exact(["checkout", j.before, "--", f]);
      if (!w.ok) return { outcome: "stopped", note: `a landing that was put back couldn't restore ${f} (${firstLine(w.out)}); look at your folder` };
    } else {
      exact(["rm", "-q", "--cached", "--ignore-unmatch", "--", f]);
      rmSync(join(path, f), { force: true });
    }
  }
  const back = his(path, ["update-ref", "-m", "Hecate: a landing put back", ref, j.before, j.merge]);
  if (!back.ok) return { outcome: "stopped", note: `a landing that was put back couldn't move your branch back (${firstLine(back.out)}); look at your folder` };
  if (ours.length) exact(["reset", "-q", j.before, "--", ...ours]);
  // Put back right after git refused to write (it checks everything before writing anything): a file of his there is
  // simply his, and the gates name it next time. After a crash it may be an edit made since: he is asked.
  if (his_.length && how === "finish") {
    return {
      outcome: "stopped",
      note: `a landing was cut short after you changed ${his_.slice(0, 3).join(", ")}${his_.length > 3 ? ` and ${his_.length - 3} more` : ""}: your edits are left as they are, and nothing of the landing is in your folder`,
    };
  }
  return { outcome: "clear" };
}

/** The runner's landings: one at a time, asked of the hub when the runner has nothing else of it under way. */
export async function landingTick(hub: HubClient, s: Settings, ownRepo: string | null): Promise<string | null> {
  const { job } = await hub.call<{ job: LandJob | null }>("POST", "/v1/landings/claim", { ownRepo });
  if (!job) return null;
  const progress = { reported: false };
  try {
    const outcome = await landChat(hub, job, s, progress);
    s.log(`[${job.projectId}] landing ${job.title}: ${outcome}`);
    return outcome;
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    s.log(`[${job.projectId}] landing ${job.title} failed: ${why}`);
    // The claim is let go: one never begun goes back to the queue (its gates are tried again after the usual wait); a
    // journaled one stays "landing" and the next claim settles it from the journal.
    if (!progress.reported) {
      await hub
        .call("POST", `/v1/chats/${encodeURIComponent(job.chatId)}/landing`, { outcome: "release", claim: job.claim, note: `Ready to land · a try failed (${why.slice(0, 200)}); it is tried again` })
        .catch(() => {});
    }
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
