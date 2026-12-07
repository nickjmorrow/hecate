// His attached files, written into the project for the agent to read: <project>/.hecate/attachments/<task-id>/.
// Git is told to ignore .hecate/ (the repo's own .git/info/exclude), and the task's changed files leave them out, so
// they are never committed or counted as the task's work. A file is only ever created, never overwritten, and never
// through a link: the folder is inside the project, where the agent can write.
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import type { HubClient } from "./hub-client.ts";

export const ATTACH_DIR = ".hecate/attachments";

/** A path the task's changed files, its diff and its commit leave out. */
export function isAttachmentPath(rel: string): boolean {
  return rel === ".hecate/attachments" || rel.startsWith(".hecate/attachments/");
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

/** A real folder (made if missing), never a link: false when something else is in its place. */
function realDir(p: string): boolean {
  try {
    mkdirSync(p, { mode: 0o755 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") return false;
  }
  const st = lstatSync(p);
  return st.isDirectory() && !st.isSymbolicLink();
}

/**
 * Writes the files into the project; returns the paths (in the project) of those now there with his content. A
 * file already there with other content is left alone and not named.
 */
export function writeAttachments(projectPath: string, taskId: string, files: { name: string; data: string }[]): { name: string; path: string }[] {
  if (!files.length || !/^[0-9a-f-]{8,64}$/i.test(taskId)) return [];
  try {
    excludeHecate(projectPath);
  } catch {
    // An exclude file that can't be written (a link in its place): the task's changed files still leave them out.
  }
  const parts = [".hecate", "attachments", taskId];
  let dir = projectPath;
  for (const part of parts) {
    dir = join(dir, part);
    if (!realDir(dir)) return [];
  }
  const out: { name: string; path: string }[] = [];
  for (const f of files) {
    const name = basename(f.name);
    if (!name || name.startsWith(".") || name !== f.name) continue; // the hub made names plain; anything else is skipped
    const data = Buffer.from(f.data, "base64");
    const file = join(dir, name);
    try {
      // O_EXCL: created here, or not at all (an existing file or a link in its place is never written through).
      const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      try {
        writeSync(fd, data);
      } finally {
        closeSync(fd);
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

/** Adds `.hecate/` to the repo's .git/info/exclude, unless it is there; only for a real .git folder. */
export function excludeHecate(projectPath: string): void {
  const git = join(projectPath, ".git");
  try {
    const st = lstatSync(git);
    if (!st.isDirectory()) return; // a worktree's .git file could name any folder: the changed-files filter still holds
  } catch {
    return; // not a git repo
  }
  const info = join(git, "info");
  if (!realDir(info)) return;
  const file = join(info, "exclude");
  let text = "";
  try {
    if (!lstatSync(file).isFile()) return;
    text = readFileSync(file, "utf8");
  } catch {
    // none yet
  }
  if (text.split("\n").some((l) => /^\/?\.hecate(\/\*?)?\s*$/.test(l.trim()))) return;
  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644);
  try {
    writeSync(fd, `${text && !text.endsWith("\n") ? "\n" : ""}# Hecate's own files (his attachments): never committed\n/.hecate/\n`);
  } finally {
    closeSync(fd);
  }
}

/** What the agent is told about the files. */
export function attachmentNote(paths: string[]): string {
  return paths.length ? `He attached these files: ${paths.join(", ")}; read them with Read (images too).` : "";
}
