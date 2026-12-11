// What git's own status can't show: a quick edit's light check must not hide a change made where `git status` doesn't
// look. This reads the whole project folder (ignored files, untracked ones, and everything under .git/ except what a
// commit legitimately moves) as path -> modification time and size, before the worker starts and again once the check
// has ended. Any path that differs and that git did not report as a changed file is "unseen", and a quick edit with an
// unseen change gets the full verifier. A folder too big to read within the cap is unknown, which is also the full one.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gitIn } from "./check.ts";

/** Entries read at most (a node_modules folder is some tens of thousands); more than this is "unknown". */
export const QUIET_MAX_ENTRIES = 200_000;

/** A file up to this size is fingerprinted by its content (sha256) as well as its metadata; a bigger one by its full metadata (a hidden one is never quick anyway). */
export const QUIET_HASH_MAX_BYTES = 1 << 20;
/** Content read at most in one reading (node_modules is stamped by metadata only: its files are far too many to read twice); beyond this is unknown. */
const QUIET_HASH_BUDGET_BYTES = 512 << 20;

/** Under .git/: what a commit or a stage moves in the ordinary course. Everything else there (config, hooks, info, modules ...) is watched. */
const GIT_MOVES = new Set(["objects", "logs", "refs", "head", "orig_head", "commit_editmsg", "packed-refs", "fetch_head", "merge_head", "merge_msg", "squash_msg"]);
const gitMoves = (name: string) => GIT_MOVES.has(name.toLowerCase()) || name.toLowerCase().startsWith("index");

export type Quiet = Map<string, string>;

/** The folder as path -> "mtime:size:kind"; null when it can't be read in full or is too big. */
export function quietFingerprint(root: string): Quiet | null {
  const out: Quiet = new Map();
  let hashed = 0;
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
        // Everything that can change without the content's time or size: ctime (which `touch -r` can't put back), the inode (a
        // file swapped in), the mode and the link count, as the billing and ship code stamp a file. Nanoseconds, not milliseconds.
        const st = lstatSync(join(root, path), { bigint: true });
        let content = "";
        // By content too: the stamp says "untouched" only as far as the times and the inode can be trusted. A file that can't
        // be read or hashed makes the whole reading unknown, which is the full verifier.
        if (st.isFile() && st.size <= BigInt(QUIET_HASH_MAX_BYTES) && !/(?:^|\/)node_modules\//.test(path)) {
          hashed += Number(st.size);
          if (hashed > QUIET_HASH_BUDGET_BYTES) return false;
          content = `:${createHash("sha256").update(readFileSync(join(root, path))).digest("hex")}`;
        }
        out.set(path, `${st.dev}:${st.ino}:${st.mode}:${st.nlink}:${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : "f"}${content}`);
      } catch {
        return false;
      }
      if (e.isDirectory() && !walk(path)) return false;
    }
    return true;
  };
  return walk("") ? out : null;
}

/**
 * Tracked files the repository is told not to look at (assume-unchanged or skip-worktree): an edit to one is invisible to
 * the status and to the diff, and .git/index (where that is kept) moves with every stage, so it is not fingerprinted.
 * Their names; null when it can't be said (unknown, so not eligible).
 */
export async function hiddenFromStatus(s: { privatePaths: string[]; hubPort: number }, path: string): Promise<string[] | null> {
  const r = await gitIn(s, path)(["ls-files", "-v", "-z"]);
  if (!r.ok) return null;
  // "H name" is an ordinary tracked file; a lower-case tag is assume-unchanged, "S" is skip-worktree.
  return r.stdout.split("\0").filter((e) => e.length > 2 && (/[a-z]/.test(e[0]) || e[0] === "S")).map((e) => e.slice(2)).sort();
}

/** Paths that were added, removed or changed between two readings (a folder's own time moving counts only through its files). */
export function quietChanges(before: Quiet, after: Quiet): string[] {
  const changed = new Set<string>();
  for (const [p, v] of after) if (before.get(p) !== v && !v.endsWith(":d")) changed.add(p);
  for (const [p, v] of before) if (!after.has(p) && !v.endsWith(":d")) changed.add(p);
  return [...changed].sort();
}

/**
 * Everything a quick edit's light check must not miss, read now (after the check ended): what changed on disk that git did not
 * list, and any tracked file hidden from the status. A name in the answer, or null when anything could not be read, is the full verifier.
 */
export async function unseenNow(s: { privatePaths: string[]; hubPort: number }, root: string, before: Quiet | null, reported: string[]): Promise<string[] | null> {
  const seen = unseenChanges(before, quietFingerprint(root), reported);
  const hidden = await hiddenFromStatus(s, root);
  if (seen === null || hidden === null) return null;
  return [...seen, ...hidden.map((f) => `${f} (hidden from git status: assume-unchanged or skip-worktree)`)];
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
