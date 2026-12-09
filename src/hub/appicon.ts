// A project's own app icon, found in its folder, for the owner's sidebar. The hub only looks: an AppIcon.appiconset (the
// largest PNG its Contents.json lists), else a top-level icon.png or AppIcon.png. The search is bounded (depth, folders
// visited, entries read per folder, file size), skips folders that only hold build output, and never reads a file whose
// real place is outside the project's folder, so a link in a project cannot make the hub serve some other file.
//
// An agent works in these folders, so nothing in one is trusted: every file is opened without following a link and
// without blocking (a named pipe named Contents.json must not stop the hub), checked on the open file (a plain file, within
// the size cap, the one the path named a moment ago), and read from that one handle. The search runs off the request path
// (fs.promises): the board gets the last result at once and a refresh runs beside it, one per project at a time.
// Served to his devices only (GET /v1/projects/:id/icon.png, wired in server.ts); the hidden home project has none.
import { constants, statSync } from "node:fs";
import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { HttpError, type Store } from "./db.ts";

/** The deepest level an AppIcon.appiconset may sit at (the project folder is level 0). */
export const ICON_DEPTH = 4;
/** The largest icon file read, in bytes. */
export const ICON_MAX_BYTES = 2 * 1024 * 1024;
/** The largest Contents.json read, in bytes. */
export const CONTENTS_MAX_BYTES = 1_000_000;
/** How long a search result (found or not) is trusted before the folder is looked at again. */
export const ICON_TTL_MS = 30_000;
/** Folders visited in one search, and entries read in one folder. */
export const MAX_DIRS = 1500;
export const MAX_ENTRIES = 500;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface AppIcon {
  /** The file's real path. */
  file: string;
  mtimeMs: number;
  size: number;
  data: Buffer;
}

/** Folders that hold build output or someone else's code: never searched. */
export function skippedFolder(name: string): boolean {
  const n = name.toLowerCase();
  return n === "node_modules" || n === ".git" || n === ".build" || n.startsWith("build") || n.endsWith(".noindex");
}

/**
 * The bytes of a plain file at `path` of at most `max` bytes, or null. Opened read-only, without following a link and without
 * waiting for a writer (a named pipe or device opens at once and is then refused), and judged on the open handle, not on the path.
 * `same`, when given, is the (device, inode) the path had when it was looked at: another file there now is refused.
 */
export async function readRegular(path: string, max: number, same?: { dev: number; ino: number }): Promise<{ data: Buffer; mtimeMs: number; size: number } | null> {
  let fh;
  try {
    fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await fh.stat();
    if (!st.isFile() || st.size > max || (same && (st.dev !== same.dev || st.ino !== same.ino))) return null;
    const data = Buffer.alloc(st.size);
    let got = 0;
    while (got < data.length) {
      const { bytesRead } = await fh.read(data, got, data.length - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return got === data.length ? { data, mtimeMs: st.mtimeMs, size: st.size } : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** A file inside the project, read as above: its real place must be inside `realRoot` and be a plain file (checked before and on the open). */
async function readInside(realRoot: string, file: string, max: number): Promise<{ real: string; data: Buffer; mtimeMs: number; size: number } | null> {
  try {
    const real = await realpath(file);
    if (!real.startsWith(realRoot + sep)) return null;
    const before = await lstat(real);
    if (!before.isFile()) return null; // a pipe or device is never opened
    const got = await readRegular(real, max, { dev: before.dev, ino: before.ino });
    return got && { real, ...got };
  } catch {
    return null;
  }
}

async function readPng(realRoot: string, file: string): Promise<AppIcon | null> {
  const got = await readInside(realRoot, file, ICON_MAX_BYTES);
  if (!got || got.size < PNG.length || !got.data.subarray(0, PNG.length).equals(PNG)) return null;
  return { file: got.real, mtimeMs: got.mtimeMs, size: got.size, data: got.data };
}

/** The PNG file names an appiconset's Contents.json lists, largest first (size times scale; ties by name). */
export function listedIcons(contents: unknown): string[] {
  const images = (contents as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) return [];
  const out: { name: string; px: number }[] = [];
  for (const i of images) {
    const name = i?.filename;
    if (typeof name !== "string" || !/^[\w. -]+\.png$/i.test(name) || name.startsWith(".")) continue;
    const size = typeof i.size === "string" ? /^(\d+(?:\.\d+)?)x\d/.exec(i.size) : null;
    const scale = typeof i.scale === "string" ? /^(\d+)x$/.exec(i.scale) : null;
    out.push({ name, px: (size ? Number(size[1]) : 0) * (scale ? Number(scale[1]) : 1) });
  }
  return out.sort((a, b) => b.px - a.px || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((x) => x.name);
}

async function fromAppIconSet(realRoot: string, dir: string): Promise<AppIcon | null> {
  const file = await readInside(realRoot, join(dir, "Contents.json"), CONTENTS_MAX_BYTES);
  let contents: unknown;
  try {
    contents = file ? JSON.parse(file.data.toString("utf8")) : null;
  } catch {
    return null;
  }
  for (const name of listedIcons(contents)) {
    const hit = await readPng(realRoot, join(dir, name));
    if (hit) return hit;
  }
  return null;
}

/** Looks in `root` for the project's app icon (no cache). */
export async function searchAppIcon(root: string): Promise<AppIcon | null> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
    if (!(await stat(realRoot)).isDirectory()) return null;
  } catch {
    return null;
  }
  let level = [realRoot];
  let visited = 0;
  walk: for (let depth = 0; depth < ICON_DEPTH && level.length; depth++) {
    const sets: string[] = [];
    const next: string[] = [];
    for (const dir of level) {
      if (++visited > MAX_DIRS) break walk; // too big to finish: the top-level files are still looked at below
      const names: { name: string; dir: boolean }[] = [];
      try {
        const d = await opendir(dir);
        try {
          // A link is neither followed nor searched (Dirent.isDirectory is false for one). Only so many entries are read.
          for await (const e of d) {
            if (names.length >= MAX_ENTRIES) break;
            if (e.isDirectory()) names.push({ name: e.name, dir: true });
          }
        } finally {
          await d.close().catch(() => {});
        }
      } catch {
        continue;
      }
      names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of names) {
        if (e.name === "AppIcon.appiconset") sets.push(join(dir, e.name));
        else if (depth + 1 < ICON_DEPTH && !skippedFolder(e.name)) next.push(join(dir, e.name));
      }
    }
    for (const set of sets) {
      const hit = await fromAppIconSet(realRoot, set);
      if (hit) return hit;
    }
    level = next;
  }
  for (const name of ["icon.png", "AppIcon.png"]) {
    const hit = await readPng(realRoot, join(realRoot, name));
    if (hit) return hit;
  }
  return null;
}

const cache = new Map<string, { at: number; hit: AppIcon | null }>();
const inflight = new Map<string, Promise<AppIcon | null>>();

/** For tests. */
export function clearAppIconCache(): void {
  cache.clear();
}

/** Resolves when every search now running has finished (for tests). */
export async function settleAppIcons(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight.values()]);
}

/** Starts a search of `root` unless one is running for it, and keeps its result; resolves with it. At most one per project at a time. */
function refresh(root: string): Promise<AppIcon | null> {
  const running = inflight.get(root);
  if (running) return running;
  const p = searchAppIcon(root)
    .catch(() => null)
    .then((hit) => {
      cache.set(root, { at: Date.now(), hit });
      return hit;
    })
    .finally(() => inflight.delete(root));
  inflight.set(root, p);
  return p;
}

/**
 * For the board: whether the project has an app icon, and the file's modification time (the app's cache key). Answers at once
 * from the last search (none the first time the project is seen) and starts a new search beside the request when that one
 * is older than ICON_TTL_MS. Never the hidden home.
 */
export function appIconInfo(project: { path: string; kind: string }, now = Date.now()): { appIcon: boolean; appIconAt: number | null } {
  if (project.kind === "home") return { appIcon: false, appIconAt: null };
  const c = cache.get(project.path);
  if (!c || now - c.at >= ICON_TTL_MS) void refresh(project.path);
  const hit = c?.hit ?? null;
  return { appIcon: hit !== null, appIconAt: hit ? Math.round(hit.mtimeMs) : null };
}

/**
 * For the route: the PNG's bytes, or 404 (no such project, the hidden home, or no icon). A file found before is checked again by
 * its modification time and size (so a replaced icon shows at once); with none known the folder is searched now, off the event loop.
 */
export async function appIconBytes(store: Store, id: string): Promise<Buffer> {
  const p = store.project(id);
  if (!p || p.kind === "home") throw new HttpError(404, "no such project");
  const c = cache.get(p.path);
  let hit: AppIcon | null | undefined;
  if (c?.hit) {
    try {
      const st = statSync(c.hit.file); // stat opens nothing: safe on a pipe too
      if (st.isFile() && st.mtimeMs === c.hit.mtimeMs && st.size === c.hit.size) hit = c.hit;
    } catch {
      /* gone: search again */
    }
  } else if (c && Date.now() - c.at < ICON_TTL_MS) hit = null;
  if (hit === undefined) hit = await refresh(p.path);
  if (!hit) throw new HttpError(404, "no app icon");
  return hit.data;
}
