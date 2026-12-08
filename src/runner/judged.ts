// What a chat's judged checkout gets besides the frozen commit, and how Hecate makes sure it still is that commit.
//
// - The tree Hecate recorded when it made the checkout (from its own git, before anything ran there): after the
//   check, every tracked file must still hash to its entry, or the turn goes back to the chat (the acceptance command
//   and the screenshots each get a fresh checkout of their own).
// - The files of his project's opt-in list (checkFiles): ignored files (an .env, a local config) copied from his own
//   folder, never from the chat's clone. These are visible to the sandboxed check.
// - The project's dependencies, installed in the checkout from the frozen lockfile when the turn changed them.

import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { SAFE_GIT, isSwiftMarker } from "./check.ts";
import { entryOf } from "./landing.ts";

/** Hecate's own git in a repository it made: no system or global config, no replace refs. */
function ownGit(dir: string, args: string[]): string {
  return execFileSync("/usr/bin/git", ["-C", dir, ...SAFE_GIT, ...args], {
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1" },
  });
}

/**
 * Whether his folder's own commit has a Swift marker file anywhere (SWIFT_MARKERS: Package.swift, project.yml, a
 * *.xcodeproj or *.xcworkspace). Only the paths are read, through git's objects by Hecate's own git, never a file's
 * contents and never the working tree, a clone or a judged checkout. When it can't be told (no commit, git fails) it
 * says yes: a check is then held rather than run.
 */
export function ownerHasSwiftMarker(folder: string, commit: string | null): boolean {
  if (!commit || !/^[0-9a-f]{40,64}$/.test(commit)) return true;
  try {
    return ownGit(folder, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", commit]).split("\0").some((p) => p && isSwiftMarker(p));
  } catch {
    return true;
  }
}

/** A commit's files: path → "<mode> <blob>"(submodule entries left out: nothing is checked out for them). */
export type JudgedTree = Map<string, string>;

/** The frozen commit's tree, read by Hecate's own git in the judged checkout right after making it. */
export function judgedTree(dir: string, commit: string): JudgedTree {
  const out: JudgedTree = new Map();
  for (const rec of ownGit(dir, ["ls-tree", "-r", "-z", "--full-tree", commit]).split("\0")) {
    const m = rec.match(/^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([\s\S]+)$/);
    if (m && m[2] === "blob") out.set(m[4], `${m[1]} ${m[3]}`);
  }
  return out;
}

/** The first tracked file of the checkout that no longer matches the frozen commit, or null when all still do. */
export function judgedChanged(dir: string, tree: JudgedTree, commit: string): string | null {
  const algo = commit.length === 64 ? "sha256" : "sha1";
  // Every folder on the way (and the checkout itself) must be a real folder: a file reached through a link anywhere on
  // its path counts as rewritten, whatever the link points at (a check could swap a folder for a link to a pristine copy).
  // (A folder is looked at once and files are read later: a swap in between needs a process that survived the run, and the
  // wrapper's sweep, which fails closed, has proved none is left by the time this runs.)
  const real = new Set<string>();
  const realDir = (p: string): boolean => {
    if (real.has(p)) return true;
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st || !st.isDirectory()) return false;
    real.add(p);
    return true;
  };
  for (const [path, want] of tree) {
    const parts = path.split("/");
    let at = dir;
    let ok = realDir(at);
    for (let i = 0; ok && i < parts.length - 1; i++) {
      at = join(at, parts[i]!);
      ok = realDir(at);
    }
    if (!ok || entryOf(join(dir, path), algo) !== want) return path;
  }
  return null;
}

/** A checkFiles entry he may list: relative, no "..", ".", empty parts or backslashes, nothing in .git. */
export function validCheckFile(p: unknown): p is string {
  if (typeof p !== "string" || !p || p.length > 500 || isAbsolute(p) || /[\0\\\r\n]/.test(p)) return false;
  const parts = p.replace(/\/+$/, "").split("/");
  return parts.every((x) => x !== "" && x !== "." && x !== ".." && x.toLowerCase() !== ".git");
}

/**
 * Copies his opt-in files from his folder into the judged checkout. Each path must pass validCheckFile; no part of
 * it may be a link, in his folder or in the checkout; a file already there (one the commit tracks) is never
 * overwritten; inside a listed folder, links and anything not a plain file or folder are skipped.
 */
export function copyCheckFiles(from: string, to: string, paths: string[]): { copied: string[]; skipped: string[] } {
  const copied: string[] = [];
  const skipped: string[] = [];
  const noLinkAlong = (root: string, parts: string[]) => {
    for (let i = 1; i <= parts.length; i++) {
      const st = lstatSync(join(root, ...parts.slice(0, i)), { throwIfNoEntry: false });
      if (!st) return true;
      if (st.isSymbolicLink() || (i < parts.length && !st.isDirectory())) return false;
    }
    return true;
  };
  const copy = (src: string, dst: string, rel: string) => {
    const st = lstatSync(src, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) return void skipped.push(rel);
    if (st.isDirectory()) {
      const there = lstatSync(dst, { throwIfNoEntry: false });
      if (there && (there.isSymbolicLink() || !there.isDirectory())) return void skipped.push(rel);
      if (!there) mkdirSync(dst);
      for (const name of readdirSync(src)) {
        if (name.toLowerCase() === ".git") continue;
        copy(join(src, name), join(dst, name), `${rel}/${name}`);
      }
      return;
    }
    if (!st.isFile()) return void skipped.push(rel);
    try {
      writeFileSync(dst, readFileSync(src), { flag: "wx", mode: st.mode & 0o777 });
      copied.push(rel);
    } catch {
      skipped.push(rel); // already there (tracked by the commit), or not writable
    }
  };
  for (const p of paths) {
    if (!validCheckFile(p)) {
      skipped.push(String(p));
      continue;
    }
    const parts = p.replace(/\/+$/, "").split("/");
    if (!noLinkAlong(from, parts) || !noLinkAlong(to, parts) || !lstatSync(join(from, ...parts), { throwIfNoEntry: false })) {
      skipped.push(p);
      continue;
    }
    // The checkout's folders on the way are made here (none of them is a link: checked just above).
    if (parts.length > 1) mkdirSync(join(to, ...parts.slice(0, -1)), { recursive: true });
    copy(join(from, ...parts), join(to, ...parts), p);
  }
  return { copied, skipped };
}

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"];
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies", "overrides", "resolutions", "workspaces", "packageManager", "pnpm"];

const canon = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v ?? null);

function dependencyFields(text: string): string | null {
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || Array.isArray(j)) return null;
    return canon(Object.fromEntries(DEPENDENCY_FIELDS.map((k) => [k, j[k] ?? null])));
  } catch {
    return null;
  }
}

/**
 * Whether the frozen commit changes the project's dependencies against his folder's HEAD (whose installed packages
 * the checkout was given): a lockfile differs, or package.json's dependency fields do (a package.json either side
 * can't parse counts as no change). When it does, the files that differ and the command that installs them from the
 * frozen lockfile. His folder is only read, by Hecate's own git with hooks and fsmonitor off and no sandbox: no
 * sandboxed process is ever given his folder to write.
 */
export interface DependencySetup {
  command: string;
  changed: string[];
}

export async function dependencySetup(dir: string, tree: JudgedTree, folder: string, configured: string | null): Promise<DependencySetup | null> {
  const names = ["package.json", ...LOCKFILES];
  if (!names.some((n) => tree.has(n))) return null;
  const his = new Map<string, string>();
  const read = (args: string[]) => {
    try {
      return ownGit(folder, args);
    } catch {
      return null;
    }
  };
  for (const rec of (read(["ls-tree", "-z", "HEAD", "--", ...names]) ?? "").split("\0")) {
    const m = rec.match(/^(\d{6}) \w+ ([0-9a-f]{40,64})\t([\s\S]+)$/);
    if (m) his.set(m[3], `${m[1]} ${m[2]}`);
  }
  const blob = (e: string | undefined) => e?.split(" ")[1];
  const changed = LOCKFILES.filter((n) => blob(tree.get(n)) !== blob(his.get(n)));
  if (blob(tree.get("package.json")) !== blob(his.get("package.json"))) {
    const ours = tree.has("package.json") ? dependencyFields(ownGit(dir, ["cat-file", "blob", blob(tree.get("package.json"))!])) : null;
    const hisBlob = blob(his.get("package.json"));
    // No package.json at his HEAD: every dependency the commit names is new.
    const theirs = hisBlob ? read(["cat-file", "blob", hisBlob]) : "{}";
    const before = theirs === null ? null : dependencyFields(theirs);
    if (ours !== null && before !== null && ours !== before) changed.unshift("package.json");
  }
  if (!changed.length) return null;
  const by = (command: string) => ({ command: configured ?? command, changed });
  if (tree.has("package-lock.json") || tree.has("npm-shrinkwrap.json")) return by("npm ci");
  if (tree.has("pnpm-lock.yaml")) return by("pnpm install --frozen-lockfile");
  if (tree.has("yarn.lock")) return by("yarn install --frozen-lockfile");
  if (tree.has("bun.lock") || tree.has("bun.lockb")) return by("bun install --frozen-lockfile");
  return by("npm install");
}
