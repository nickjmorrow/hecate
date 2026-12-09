// A project's own app icon, found in its folder, for the owner's sidebar. The hub only looks: an AppIcon.appiconset (the
// largest PNG its Contents.json lists; a Mac or iOS one first), else a top-level icon.png or AppIcon.png, else a web project's
// PNG icons (apple-touch-icon*, favicon*, web manifest entries; top level, public/, static/), else the largest PNG frame
// (64 px or more) of a favicon.ico. SVG is never drawn. The search is bounded (depth, folders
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
export const ICON_DEPTH = 6;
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
  return (
    n === "node_modules" || n === ".git" || n === ".build" || n.startsWith("build") || n.endsWith(".noindex") ||
    // Copies of the project (agent worktrees) and dependency or build caches: never the project's own icon.
    n === ".worktrees" || n === "worktrees" || n === ".claude" || n === "deriveddata" || n === "pods" || n === "carthage"
  );
}

/** Folders and files of a web project that may hold its icons: the top level, public/ and static/. */
async function webFolders(realRoot: string): Promise<string[]> {
  const found: string[] = [];
  try {
    const d = await opendir(realRoot);
    try {
      let seen = 0;
      for await (const e of d) {
        if (++seen > MAX_ENTRIES) break;
        // Matched case-folded (Public/, Static/); a link is not a folder here.
        if (e.isDirectory() && /^(public|static)$/i.test(e.name)) found.push(join(realRoot, e.name));
      }
    } finally {
      await d.close().catch(() => {});
    }
  } catch {
    /* no listing: the top level alone */
  }
  return [realRoot, ...found.sort()];
}
const MANIFESTS = ["manifest.json", "site.webmanifest", "manifest.webmanifest"];
/** The smallest edge (px) of an .ico's PNG frame that is served. */
export const ICO_MIN_PX = 64;
/** The largest width or height a PNG icon may declare. */
export const PNG_MAX_PX = 4096;
/** PNG files and manifest icons looked at in one search. */
const MAX_WEB_ICONS = 24;

/** A path of a project exactly as named, with no link anywhere in it (its real path is itself), read as readRegular does. */
async function readUnlinked(file: string, max: number): Promise<{ data: Buffer; mtimeMs: number; size: number } | null> {
  try {
    if ((await realpath(file)) !== file) return null;
    const before = await lstat(file);
    if (!before.isFile()) return null;
    return await readRegular(file, max, { dev: before.dev, ino: before.ino });
  } catch {
    return null;
  }
}

/** A PNG's width and height from its IHDR, or null when the bytes are not a PNG with one. */
export function pngSize(data: Buffer): { w: number; h: number } | null {
  if (data.length < 24 || !data.subarray(0, PNG.length).equals(PNG) || data.toString("latin1", 12, 16) !== "IHDR") return null;
  const w = data.readUInt32BE(16);
  const h = data.readUInt32BE(20);
  // The declared size is capped: a small file may claim to decode to a huge picture.
  return w > 0 && h > 0 && w <= PNG_MAX_PX && h <= PNG_MAX_PX ? { w, h } : null;
}

/**
 * The largest PNG frame (at least ICO_MIN_PX each way) of an .ico file's bytes, as PNG bytes, or null. The directory is
 * bounds-checked: every entry must lie after the directory and inside the file, and the size is taken from the PNG's own
 * header, not from the directory. BMP frames are ignored.
 */
export function icoPngFrame(ico: Buffer): Buffer | null {
  if (ico.length < 6 || ico.readUInt16LE(0) !== 0 || ico.readUInt16LE(2) !== 1) return null;
  const count = ico.readUInt16LE(4);
  const dirEnd = 6 + count * 16;
  if (count === 0 || dirEnd > ico.length) return null;
  let best: { px: number; data: Buffer } | null = null;
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    const size = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    if (size < 24 || offset < dirEnd || offset > ico.length || size > ico.length - offset) continue;
    const frame = ico.subarray(offset, offset + size);
    const dim = pngSize(frame);
    if (!dim || dim.w < ICO_MIN_PX || dim.h < ICO_MIN_PX) continue;
    const px = Math.min(dim.w, dim.h);
    if (!best || px > best.px) best = { px, data: Buffer.from(frame) };
  }
  return best?.data ?? null;
}

/** A manifest icon's `src` as a path under `base`, or null when it is a URL, absolute, backslashed or climbs out with "..". */
export function manifestPath(base: string, src: unknown): string | null {
  if (typeof src !== "string" || !src || src.includes("\\") || src.includes("\0") || src.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.includes("?") || src.includes("#")) return null;
  const parts = src.split("/").filter((s) => s !== "" && s !== ".");
  if (!parts.length || parts.includes("..")) return null;
  return join(base, ...parts);
}

/** PNG icons a web project carries: apple-touch-icon*.png and favicon*.png, and the PNG entries of its web manifest; the largest wins. */
async function webPngIcon(realRoot: string): Promise<AppIcon | null> {
  const files = new Set<string>();
  for (const dir of await webFolders(realRoot)) {
    let names: string[] = [];
    try {
      const d = await opendir(dir);
      try {
        for await (const e of d) {
          if (names.length >= MAX_ENTRIES) break;
          if (e.isFile()) names.push(e.name);
        }
      } finally {
        await d.close().catch(() => {});
      }
    } catch {
      continue;
    }
    names = names.sort();
    for (const name of names) {
      if (/^(apple-touch-icon|favicon)[\w.@-]*\.png$/i.test(name) && files.size < MAX_WEB_ICONS) files.add(join(dir, name));
    }
    for (const m of MANIFESTS) {
      if (!names.includes(m)) continue;
      const got = await readUnlinked(join(dir, m), CONTENTS_MAX_BYTES);
      let icons: unknown;
      try {
        icons = got ? (JSON.parse(got.data.toString("utf8")) as { icons?: unknown }).icons : null;
      } catch {
        continue;
      }
      if (!Array.isArray(icons)) continue;
      for (const i of icons.slice(0, MAX_WEB_ICONS)) {
        const p = manifestPath(dir, (i as { src?: unknown } | null)?.src);
        if (p && /\.png$/i.test(p) && files.size < MAX_WEB_ICONS) files.add(p);
      }
    }
  }
  let best: { px: number; icon: AppIcon } | null = null;
  for (const file of [...files].sort()) {
    const got = await readUnlinked(file, ICON_MAX_BYTES);
    const dim = got ? pngSize(got.data) : null;
    if (!got || !dim) continue;
    const px = Math.min(dim.w, dim.h);
    if (!best || px > best.px) best = { px, icon: { file, mtimeMs: got.mtimeMs, size: got.size, data: got.data } };
  }
  return best?.icon ?? null;
}

/** The largest PNG frame of favicon.ico, public/favicon.ico or static/favicon.ico, served as PNG bytes. */
async function icoIcon(realRoot: string): Promise<AppIcon | null> {
  for (const dir of await webFolders(realRoot)) {
    const file = join(dir, "favicon.ico");
    const got = await readUnlinked(file, ICON_MAX_BYTES);
    const frame = got ? icoPngFrame(got.data) : null;
    if (got && frame) return { file, mtimeMs: got.mtimeMs, size: got.size, data: frame };
  }
  return null;
}

/** Whether an appiconset sits under a Mac or iOS folder of the project (those are the app's own icon). */
function preferredSet(realRoot: string, dir: string): boolean {
  return dir.slice(realRoot.length).split(sep).some((s) => /^(mac|ios|macos)$/i.test(s));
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
    // A file with another name for it (a hard link) may be one outside the project: refused.
    if (!st.isFile() || st.nlink > 1 || st.size > max || (same && (st.dev !== same.dev || st.ino !== same.ino))) return null;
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
  const dim = pngSize(got.data);
  if (dim === null && got.data.length >= 24 && got.data.toString("latin1", 12, 16) === "IHDR") return null; // declares more than PNG_MAX_PX (or zero)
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
  const found: { set: string; depth: number }[] = [];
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
    found.push(...sets.map((set) => ({ set, depth })));
    level = next;
  }
  // The Mac or iOS app's own set first, then the shallowest.
  found.sort((a, b) => Number(preferredSet(realRoot, b.set)) - Number(preferredSet(realRoot, a.set)) || a.depth - b.depth);
  for (const { set } of found) {
    const hit = await fromAppIconSet(realRoot, set);
    if (hit) return hit;
  }
  for (const name of ["icon.png", "AppIcon.png"]) {
    const hit = await readPng(realRoot, join(realRoot, name));
    if (hit) return hit;
  }
  return (await webPngIcon(realRoot)) ?? (await icoIcon(realRoot));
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
