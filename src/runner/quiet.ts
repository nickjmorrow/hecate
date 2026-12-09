// What git's own status can't show: a quick edit's light check must not hide a change made where `git status` doesn't
// look. This reads the whole project folder (ignored files, untracked ones, and everything under .git/ except what a
// commit legitimately moves) as path -> modification time and size, before the worker starts and again once the check
// has ended. Any path that differs and that git did not report as a changed file is "unseen", and a quick edit with an
// unseen change gets the full verifier. A folder too big to read within the cap is unknown, which is also the full one.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Entries read at most (a node_modules folder is some tens of thousands); more than this is "unknown". */
export const QUIET_MAX_ENTRIES = 200_000;

/** Under .git/: what a commit or a stage moves in the ordinary course. Everything else there (config, hooks, info, modules ...) is watched. */
const GIT_MOVES = new Set(["objects", "logs", "refs", "head", "orig_head", "commit_editmsg", "packed-refs", "fetch_head", "merge_head", "merge_msg", "squash_msg"]);
const gitMoves = (name: string) => GIT_MOVES.has(name.toLowerCase()) || name.toLowerCase().startsWith("index");

export type Quiet = Map<string, string>;

/** The folder as path -> "mtime:size:kind"; null when it can't be read in full or is too big. */
export function quietFingerprint(root: string): Quiet | null {
  const out: Quiet = new Map();
  const walk = (rel: string): boolean => {
    let entries;
    try {
      entries = readdirSync(rel ? join(root, rel) : root, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (rel === ".git" && gitMoves(e.name)) continue;
      if (out.size >= QUIET_MAX_ENTRIES) return false;
      try {
        const st = lstatSync(join(root, path));
        out.set(path, `${st.mtimeMs}:${st.size}:${st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : "f"}`);
      } catch {
        return false;
      }
      if (e.isDirectory() && !walk(path)) return false;
    }
    return true;
  };
  return walk("") ? out : null;
}

/** Paths that were added, removed or changed between two readings (a folder's own time moving counts only through its files). */
export function quietChanges(before: Quiet, after: Quiet): string[] {
  const changed = new Set<string>();
  for (const [p, v] of after) if (before.get(p) !== v && !v.endsWith(":d")) changed.add(p);
  for (const [p, v] of before) if (!after.has(p) && !v.endsWith(":d")) changed.add(p);
  return [...changed].sort();
}

/**
 * What changed on disk that git did not report as a changed file (`reported`): null when either reading is missing,
 * which is unknown. A reported file's own change is the diff's business; this is for the rest.
 */
export function unseenChanges(before: Quiet | null, after: Quiet | null, reported: string[]): string[] | null {
  if (!before || !after) return null;
  const seen = new Set(reported);
  return quietChanges(before, after).filter((p) => !seen.has(p));
}
