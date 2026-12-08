// A build chat's own folder: a clone of the project taken from its committed HEAD, on branch hecate/<chat id>, where
// every turn of the chat works, is checked and commits. His own checkout is only read (by git clone and git config):
// nothing is checked out, stashed, written or branched there. Clones live in one folder outside every project
// (clonesDir, by default ~/Library/Application Support/Hecate/clones, beside the demo project), so none shows in his
// git status or in his projects folder, and outside ~/.hecate, which no worker may write. Landing a chat's work into
// his folder is not here (it comes later): retireClone is what that step calls once the work is in.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import type { HubClient } from "./hub-client.ts";
import { gitIn } from "./check.ts";
import { cloneRepo, removeCopy } from "./selfrepo.ts";

/** A chat's branch, in its clone (and, once landing exists, the name its work is known by). */
export const chatBranch = (chatId: string) => `hecate/${chatId}`;

/**
 * A project's or chat's id as it may name a folder: lower-case letters, digits and dashes (the hub's rule), never
 * `.`, `..` or a separator. Lower case only, so two spellings of one id can't name two folders (or, on a disk that
 * ignores case, one folder under two names).
 */
export const safeId = (id: string) => /^[a-z0-9][a-z0-9-]{0,127}$/.test(id);

/** Where a chat's clone lives: one folder per project, one per chat in it, by real path. */
export const chatCopyFor = (root: string, projectId: string, chatId: string) => {
  if (!safeId(projectId) || !safeId(chatId)) throw new Error("a project's or chat's id can't name a folder");
  return join(real(root), projectId, chatId);
};

/** The real path, through the deepest part of it that exists (a clone not made yet still compares by its parent's real path). */
export const real = (p: string): string => {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const up = resolve(abs, "..");
    return up === abs ? abs : join(real(up), basename(abs));
  }
};

/** `inner` is `outer` or lies inside it, by real path. */
export const within = (inner: string, outer: string) => {
  const rel = relative(real(outer), real(inner));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !rel.startsWith(sep));
};

/** A chat as the hub lists it for its clone. */
export interface CloneChat {
  id: string;
  projectId: string;
  projectPath: string;
  state: string;
  workDir: string | null;
  branch: string | null;
  /** A task of the chat is queued, running or waiting for him. */
  openTask: boolean;
}

/**
 * The chat's clone, made the first time (its folder recorded on the chat, or the one it would get). Refused when the
 * project isn't a git repository with a commit, or when the folder would lie in his project (or his project in it):
 * a clone there would show in his git status, and its writes would be his folder's.
 */
export function openClone(root: string, project: { id: string; path: string }, chat: { id: string; workDir: string | null }): { path: string; branch: string; base: { branch: string | null; commit: string } | null } {
  // By its real path: the session's working folder is compared with the paths its file tools name, which Claude Code
  // resolves, so a clone reached through a link (/var is /private/var) would have every write in it asked about.
  // Only ever the chat's own place in the clones folder; a folder recorded anywhere else is refused, not used.
  const dest = chatCopyFor(root, project.id, chat.id);
  if (chat.workDir !== null && chat.workDir !== dest) throw new Error(`the chat's recorded folder (${chat.workDir}) isn't its place in Hecate's clones folder`);
  if (within(dest, project.path) || within(project.path, dest)) throw new Error("the chat's folder would lie in the project's own folder");
  try {
    execFileSync("/usr/bin/git", ["-C", project.path, "rev-parse", "--verify", "-q", "HEAD"], { timeout: 10_000, stdio: "ignore" });
  } catch {
    throw new Error("the project isn't a git repository with a commit, so a chat can't have a copy of its own");
  }
  const branch = chatBranch(chat.id);
  // Where the work starts on his folder: his branch then (it lands only there) and the commit the clone was taken
  // from, read in the clone while it is still only the runner's.
  let base: { branch: string | null; commit: string } | null = null;
  const path = cloneRepo(project.path, dest, branch, (copy) => {
    setUp(project.path, copy);
    const commit = execFileSync("/usr/bin/git", ["-C", copy, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    base = { branch: hisBranch(project.path), commit };
  });
  return { path, branch, base };
}

/** The branch his folder has checked out, or null (detached, or git couldn't say). Read by git in his own folder. */
export function hisBranch(projectPath: string): string | null {
  try {
    return execFileSync("/usr/bin/git", ["-C", projectPath, "symbolic-ref", "-q", "--short", "HEAD"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * The project's setup step, run once per clone before it is put in place: its installed packages (node_modules) are
 * copied in, as an APFS clone where the disk allows (instant, and a write in the copy never reaches his), else a
 * plain copy. Never a link to his folder: the agent may write in its packages, and those writes must stay in the clone.
 * The clone's own remote is dropped, so no git command in it has a way back to his repository.
 */
function setUp(source: string, copy: string): void {
  execFileSync("/usr/bin/git", ["-C", copy, "remote", "remove", "origin"], { timeout: 10_000, stdio: "ignore" });
  if (copyModules(source, copy)) appendFileSync(join(copy, ".git", "info", "exclude"), "\nnode_modules\n");
}

/** His project's node_modules copied into a copy (an APFS clone where the disk allows); whether there were any. */
export function copyModules(source: string, copy: string): boolean {
  const modules = join(source, "node_modules");
  if (!lstatSync(modules, { throwIfNoEntry: false })?.isDirectory()) return false;
  try {
    execFileSync("/bin/cp", ["-cR", modules, join(copy, "node_modules")], { timeout: 300_000, stdio: "ignore" });
  } catch {
    rmSync(join(copy, "node_modules"), { recursive: true, force: true });
    execFileSync("/bin/cp", ["-R", modules, join(copy, "node_modules")], { timeout: 600_000, stdio: "ignore" });
  }
  return true;
}

/**
 * What a worker in a chat's clone may never write, besides Hecate's own private paths: his project folder and every
 * other clone (other chats', other projects', half-made ones), both as spelled and by real path. Writes outside the
 * session's own folder are refused anyway; this names them, so neither a file tool nor a link in the clone reaches them.
 */
export function cloneFence(projectPath: string, root: string, own: string): string[] {
  const around = (dir: string, keep: string): string[] => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    return names.flatMap((n) => {
      const p = join(dir, n);
      if (p === keep) return [];
      return keep.startsWith(p + sep) ? around(p, keep) : [p];
    });
  };
  return [...new Set([projectPath, real(projectPath), ...around(root, own), ...around(real(root), real(own))])];
}

/**
 * Removes a chat's clone and clears its folder on the chat. Landing calls this once the chat's work is in his folder;
 * the sweep calls it for a closed chat with nothing left to land. Only a folder that is exactly the chat's own place in
 * the clones folder is ever removed.
 */
export async function retireClone(hub: HubClient, root: string, chat: Pick<CloneChat, "id" | "projectId" | "workDir">): Promise<boolean> {
  if (!chat.workDir || !safeId(chat.projectId) || !safeId(chat.id)) return false;
  // Exactly <clonesDir>/<project>/<chat>, by real path, as spelled and once resolved (so no link leads out of it).
  const place = chatCopyFor(root, chat.projectId, chat.id);
  if (chat.workDir !== place || real(chat.workDir) !== place || !within(chat.workDir, root)) return false;
  if (lstatSync(place, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  removeCopy(chat.workDir);
  if (existsSync(chat.workDir)) return false; // made hard to remove by the agent: left, and kept on the chat
  await hub.call("PUT", `/v1/chats/${encodeURIComponent(chat.id)}/clone`, { workDir: null });
  return true;
}

/**
 * Whether a clone holds nothing that could still land: its HEAD is already in his repository (no commits of its own,
 * or they landed). Its HEAD is read by git in the sandbox, as every git call on an agent's folder is; his repository is
 * then asked whether any of its refs holds that commit. Anything git can't say counts as work left: the clone stays.
 * Uncommitted changes never land, so they don't keep it.
 */
export async function nothingToLand(s: { privatePaths: string[]; hubPort: number }, projectPath: string, clone: string): Promise<boolean> {
  if (!existsSync(clone)) return true;
  const head = await gitIn(s, clone)(["rev-parse", "--verify", "-q", "HEAD"], 1 << 12);
  const sha = head.stdout.trim();
  if (!head.ok || !/^[0-9a-f]{40,64}$/.test(sha)) return false;
  try {
    const refs = execFileSync("/usr/bin/git", ["-C", projectPath, "for-each-ref", "--count=1", "--contains", sha, "--format=%(refname)"], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] });
    return refs.trim() !== "";
  } catch {
    return false; // his repository doesn't have the commit: it is the chat's own
  }
}

/**
 * Looks after the clones folder: a closed chat's clone goes once nothing in it can land, a landed chat's goes, and
 * temporary copies a killed runner left are cleared (cloneRepo clears them too). A clone with work left stays, and is
 * said once. Clones of open chats are never touched: after a runner restart their next turn picks them up again.
 */
export async function sweepClones(hub: HubClient, s: { clonesDir: string; privatePaths: string[]; hubPort: number; log: (line: string) => void }, kept = new Set<string>()): Promise<number> {
  const { chats } = await hub.call<{ chats: CloneChat[] }>("GET", "/v1/clones");
  let removed = 0;
  for (const c of chats) {
    if (!c.workDir || c.openTask || (c.state !== "closed" && c.state !== "landed")) continue;
    if (c.state === "closed" && !(await nothingToLand(s, c.projectPath, c.workDir))) {
      if (!kept.has(c.id)) s.log(`[${c.projectId}] kept the closed chat ${c.id.slice(0, 8)}'s copy: it holds commits that are not in the project (${c.workDir})`);
      kept.add(c.id);
      continue;
    }
    if (await retireClone(hub, s.clonesDir, c)) removed++;
  }
  // Temporary copies whose maker is gone, in every project's folder.
  for (const p of safeList(s.clonesDir)) {
    for (const n of safeList(join(s.clonesDir, p))) {
      const m = /^(.+)\.tmp-(\d+)-/.exec(n);
      if (!m) continue;
      try {
        process.kill(Number(m[2]), 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") removeCopy(join(s.clonesDir, p, n));
      }
    }
  }
  return removed;
}

const safeList = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter((n) => lstatSync(join(dir, n)).isDirectory());
  } catch {
    return [];
  }
};
