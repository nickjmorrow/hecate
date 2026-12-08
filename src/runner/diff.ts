// A task's full diff for its result page: from the start commit to the working tree, for the files it changed.
// Git runs the same sandboxed, filter-free way gitSummary does, because the worker could have written to .git/config.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { blankFilters, gitIn, outsideOwned } from "./check.ts";

/** The most diff text kept, in characters (the hub refuses more). */
export const MAX_DIFF_CHARS = 400_000;
/** More changed files than this are left out of the diff text (listed without counts). */
const MAX_FILES = 300;

export interface TaskDiff {
  base: string;
  text: string;
  truncated: boolean;
  /** A file he had already changed when the task started: its counts and hunks are not told apart from the agent's. */
  files: { path: string; added: number | null; removed: number | null; outsideOwned: boolean; hadOwnerEdits: boolean }[];
}

/** Lines added and removed in one file's unified diff; a binary file counts as none. */
export function countLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) continue;
    else if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

/**
 * A chat turn's diff for its result page: between two commits (the turn's start and the commit Hecate froze), read
 * in a judged checkout Hecate made (never the chat's clone, where a process the turn left behind can still write).
 */
export async function commitDiff(
  s: { privatePaths: string[]; hubPort: number },
  dir: string,
  base: string,
  commit: string | null,
  files: string[],
  owns: string[] | null,
): Promise<TaskDiff | null> {
  const out: TaskDiff = { base, text: "", truncated: false, files: [] };
  if (!commit) return out;
  try {
    const git = gitIn(s, dir);
    const outside = new Set(owns ? outsideOwned(files, owns) : []);
    for (const f of files.slice(0, MAX_FILES)) {
      const r = await git(["diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, commit, "--", `:(literal)${f}`]);
      if (!r.ok) return null;
      out.files.push({ path: f, ...countLines(r.stdout), outsideOwned: outside.has(f), hadOwnerEdits: false });
      if (out.text.length <= MAX_DIFF_CHARS) out.text += r.stdout;
    }
    for (const f of files.slice(MAX_FILES, 1000)) out.files.push({ path: f, added: 0, removed: 0, outsideOwned: outside.has(f), hadOwnerEdits: false });
    if (out.text.length > MAX_DIFF_CHARS || files.length > MAX_FILES) {
      out.text = out.text.slice(0, MAX_DIFF_CHARS);
      out.truncated = true;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * The diff of `files` (what the task changed) against `base`, new untracked files shown as added. Null when it
 * cannot be worked out (not a git repository, git failed): the result page then has no diff, and nothing fails.
 */
export async function taskDiff(
  s: { privatePaths: string[]; hubPort: number },
  path: string,
  base: string | null,
  files: string[],
  owns: string[] | null,
  dirtyAtStart: ReadonlySet<string> = new Set(),
): Promise<TaskDiff | null> {
  if (base === null || !existsSync(join(path, ".git"))) return null;
  try {
    const git = gitIn(s, path);
    const blank = await blankFilters(git);
    const untracked = await git(["ls-files", "--others", "--exclude-standard"]);
    if (!untracked.ok) return null;
    const isNew = new Set(untracked.stdout.split("\n").map((l) => l.trim()).filter(Boolean));
    const outside = new Set(owns ? outsideOwned(files, owns) : []);
    const out: TaskDiff = { base, text: "", truncated: false, files: [] };
    for (const f of files.slice(0, MAX_FILES)) {
      // A file he had changed before the task and the agent also touched: git cannot say which hunks are whose, so
      // none are shown.
      if (dirtyAtStart.has(f)) {
        out.files.push({ path: f, added: null, removed: null, outsideOwned: outside.has(f), hadOwnerEdits: true });
        out.text += `# ${f}: changed by you before the task started, so its changes are not shown here\n`;
        continue;
      }
      // A new file is compared with nothing (--no-index exits 1 when the files differ, so the exit code is no signal).
      const r = isNew.has(f)
        ? await git([...blank, "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--", "/dev/null", f])
        : await git([...blank, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, "--", `:(literal)${f}`]);
      if (!isNew.has(f) && !r.ok) return null;
      out.files.push({ path: f, ...countLines(r.stdout), outsideOwned: outside.has(f), hadOwnerEdits: false });
      if (out.text.length <= MAX_DIFF_CHARS) out.text += r.stdout;
    }
    // Files beyond the cap are listed without counts.
    for (const f of files.slice(MAX_FILES, 1000)) out.files.push({ path: f, added: 0, removed: 0, outsideOwned: outside.has(f), hadOwnerEdits: dirtyAtStart.has(f) });
    if (out.text.length > MAX_DIFF_CHARS || files.length > MAX_FILES) {
      out.text = out.text.slice(0, MAX_DIFF_CHARS);
      out.truncated = true;
    }
    return out;
  } catch {
    return null;
  }
}
