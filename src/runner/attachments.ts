// His attached files, written into the project for the agent to read: <project>/.hecate/attachments/<task-id>/.
// Git is told to ignore .hecate/ (the exclude file in the repo's own git folder), the task's changed files leave them
// out while untracked, and a task that commits them fails; sessions can't write to .hecate at all (the sandbox). A file is only ever created, never overwritten, and never
// through a link: the folder is inside the project, where the agent can write.
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { gitIn } from "./check.ts";
import type { HubClient } from "./hub-client.ts";

export const ATTACH_DIR = ".hecate/attachments";

/** A path the task's changed files and diff leave out while it is untracked. Any case: macOS folders ignore it. */
export function isAttachmentPath(rel: string): boolean {
  const r = rel.toLowerCase();
  return r === ".hecate/attachments" || r.startsWith(".hecate/attachments/");
}

/**
 * Paths under `.hecate/` the task put into git (committed since `start`, or staged): these fail the task and are
 * never hidden from its changed files or diff. Null when git could not say.
 */
export async function committedHecate(s: { privatePaths: string[]; hubPort: number }, path: string, start: string | null): Promise<string[] | null> {
  if (start === null) return [];
  const git = gitIn(s, path);
  const spec = ["--", ":(icase).hecate"];
  // No commit yet (a new repo, start the empty tree, still unborn): only what is staged can hold them.
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"], 1 << 16);
  const committed = head.ok ? await git(["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", start, "HEAD", ...spec]) : { ok: true, stdout: "" };
  const staged = await git(["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--cached", "--name-only", start, ...spec]);
  if (!committed.ok || !staged.ok) return null;
  return [...new Set([...committed.stdout.split("\n"), ...staged.stdout.split("\n")].map((l) => l.trim()).filter(Boolean))].sort();
}

export interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
  messageId: string | null;
  data: string;
}

/** The task's files from the hub (or one message's), with their bytes. */
export async function fetchAttachments(hub: HubClient, taskId: string, messageId?: string): Promise<Attachment[]> {
  const q = messageId ? `?message=${encodeURIComponent(messageId)}` : "";
  return (await hub.call<{ attachments: Attachment[] }>("GET", `/v1/tasks/${encodeURIComponent(taskId)}/attachments${q}`)).attachments;
}

/** The path with links followed as far as it exists. */
function realish(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const up = dirname(p);
    return up === p ? p : join(realish(up), basename(p));
  }
}

/** A real folder (made if missing), never a link: false when something else is in its place. */
function realDir(p: string): boolean {
  try {
    mkdirSync(p, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return false;
  }
  const st = lstatSync(p);
  return st.isDirectory() && !st.isSymbolicLink();
}

/**
 * Writes the files into the project; returns the paths (in the project) of those now there with his content. A
 * file already there with other content is left alone and not named.
 *
 * `copy`: the project is a copy an agent works in (a chat's clone, a task clone of Hecate's own repo). Its .git is
 * then never touched: the agent may be rewriting it while this runs (a message's files arrive mid-session), and a
 * `.git` or `.git/info` swapped for a link between any check and the write would send the exclude line into his
 * repository or another clone. A copy's exclude line was written when it was made, before any agent ran in it.
 */
export function writeAttachments(projectPath: string, taskId: string, files: { name: string; data: string }[], beforeOpen?: () => void, copy = false): { name: string; path: string }[] {
  if (!files.length || !/^[0-9a-f-]{8,64}$/i.test(taskId)) return [];
  if (!copy) {
    try {
      excludeHecate(projectPath);
    } catch (e) {
      // Not fatal: untracked attachments are still left out of the changed files, and committing them fails the task.
      console.error(`[attachments] .hecate/ not added to git's exclude file: ${e instanceof Error ? e.message : e}`);
    }
  }
  const parts = [".hecate", "attachments", taskId];
  let dir = projectPath;
  for (const part of parts) {
    dir = join(dir, part);
    if (!realDir(dir)) return [];
  }
  // The folder as made: each file must land in this very folder (the agent can rename folders and plant links).
  const made = lstatSync(dir);
  const expected = join(realpathSync(projectPath), ...parts);
  const sameDir = () => {
    try {
      const st = lstatSync(dir);
      return st.isDirectory() && st.dev === made.dev && st.ino === made.ino && realpathSync(dir) === expected;
    } catch {
      return false;
    }
  };
  const out: { name: string; path: string }[] = [];
  for (const f of files) {
    const name = basename(f.name);
    if (!name || name.startsWith(".") || name !== f.name) continue; // the hub made names plain; anything else is skipped
    const data = Buffer.from(f.data, "base64");
    const file = join(dir, name);
    try {
      // O_EXCL: created here, or not at all (an existing file or a link in its place is never written through).
      beforeOpen?.(); // tests: a swap between the check and the open
      const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      let moved = false;
      try {
        // A folder swapped between the check and the open: the file landed elsewhere, so it is taken back out.
        const st = fstatSync(fd);
        const at = lstatSync(file, { throwIfNoEntry: false });
        moved = !sameDir() || !at || !at.isFile() || at.dev !== st.dev || at.ino !== st.ino;
        if (!moved) writeSync(fd, data);
      } finally {
        closeSync(fd);
      }
      if (moved) {
        // Not deleted by path (the path now leads somewhere else, which could change again): the empty file stays
        // where it landed, nothing was written to it, and none are named.
        console.error("[attachments] the attachments folder changed while writing: nothing written, none named");
        return [];
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") continue;
      // Written on an earlier run: named again only if it is still his file.
      const st = lstatSync(file);
      if (!st.isFile() || !readFileSync(file).equals(data)) continue;
    }
    out.push({ name, path: `${parts.join("/")}/${name}` });
  }
  return out;
}

/** The exclude file git reads here: .git/info/exclude, or git's own answer when .git is a file (worktree, submodule). */
function excludeFile(projectPath: string): string | null {
  const git = join(projectPath, ".git");
  const st = lstatSync(git, { throwIfNoEntry: false });
  if (!st) return null; // not a git repo
  if (st.isDirectory()) {
    const info = join(git, "info");
    return realDir(info) ? join(info, "exclude") : null;
  }
  if (!st.isFile()) throw new Error(".git is neither a folder nor a file");
  // None of his or the repo's config beyond the basics: no fsmonitor or hooks run.
  const out = execFileSync("/usr/bin/git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "rev-parse", "--path-format=absolute", "--git-common-dir", "--git-path", "info/exclude"], {
    cwd: projectPath,
    env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const [common, named] = out.split("\n");
  if (!common || !named || !isAbsolute(common) || !isAbsolute(named)) throw new Error("git named no exclude file");
  // Written only in the repo's own git folder (one that looks like a git folder), as info/exclude in it: a .git file
  // pointed anywhere else is refused, not written to.
  const real = realpathSync(common);
  if (!lstatSync(join(real, "objects"), { throwIfNoEntry: false })?.isDirectory() || !lstatSync(join(real, "HEAD"), { throwIfNoEntry: false })?.isFile()) {
    throw new Error("git's folder is not a git folder");
  }
  if (realish(named) !== join(real, "info", "exclude")) throw new Error("git named an exclude file outside the repo's git folder");
  const info = join(real, "info");
  return realDir(info) ? join(info, "exclude") : null;
}

/** The lines that leave his attachments out of git (in his folder by excludeHecate; in a copy when it is made). */
export const HECATE_EXCLUDE = "# Hecate's own files (his attachments): never committed\n/.hecate/\n";

/** Adds `.hecate/` to the exclude file git reads for this repo, unless it is there. */
export function excludeHecate(projectPath: string): void {
  const file = excludeFile(projectPath);
  if (!file) return;
  let text = "";
  try {
    if (!lstatSync(file).isFile()) return;
    text = readFileSync(file, "utf8");
  } catch {
    // none yet
  }
  if (text.split("\n").some((l) => /^\/?\.hecate(\/\*?)?\s*$/i.test(l.trim()))) return;
  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
  try {
    writeSync(fd, `${text && !text.endsWith("\n") ? "\n" : ""}${HECATE_EXCLUDE}`);
  } finally {
    closeSync(fd);
  }
}

/** What the agent is told about the files. */
export function attachmentNote(paths: string[]): string {
  return paths.length ? `He attached these files: ${paths.join(", ")}; read them with Read (images too).` : "";
}
