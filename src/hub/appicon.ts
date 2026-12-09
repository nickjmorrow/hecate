// A project's own app icon, found in its folder, for the owner's sidebar. The hub only looks: an AppIcon.appiconset (the
// largest PNG its Contents.json lists), else a top-level icon.png or AppIcon.png. The search is bounded (depth, folders
// visited, file size), skips folders that only hold build output, and never reads a file whose real place is outside the
// project's folder, so a link in a project cannot make the hub serve some other file. Served to his devices only
// (GET /v1/projects/:id/icon.png, wired in server.ts); the hidden home project has none.
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, fstatSync } from "node:fs";
import { join, sep } from "node:path";
import { HttpError, type Store } from "./db.ts";

/** The deepest level an AppIcon.appiconset may sit at (the project folder is level 0). */
export const ICON_DEPTH = 4;
/** The largest icon file read, in bytes. */
export const ICON_MAX_BYTES = 2 * 1024 * 1024;
/** How long a search result (found or not) is trusted before the folder is looked at again. */
export const ICON_TTL_MS = 30_000;
const MAX_DIRS = 1500;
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

/** The bytes of a PNG at `file` when its real place is inside `realRoot`, it is a plain file of at most ICON_MAX_BYTES and it starts like a PNG; else null. */
function readPng(realRoot: string, file: string): AppIcon | null {
  try {
    const real = realpathSync(file);
    if (!real.startsWith(realRoot + sep)) return null;
    const st = lstatSync(real);
    if (!st.isFile() || st.size > ICON_MAX_BYTES || st.size < PNG.length) return null;
    const fd = openSync(real, "r");
    try {
      const fst = fstatSync(fd);
      if (!fst.isFile() || fst.size > ICON_MAX_BYTES) return null;
      const data = Buffer.alloc(fst.size);
      let got = 0;
      while (got < data.length) {
        const n = readSync(fd, data, got, data.length - got, got);
        if (n === 0) break;
        got += n;
      }
      if (got !== data.length || !data.subarray(0, PNG.length).equals(PNG)) return null;
      return { file: real, mtimeMs: fst.mtimeMs, size: fst.size, data };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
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

function fromAppIconSet(realRoot: string, dir: string): AppIcon | null {
  let contents: unknown;
  try {
    const f = join(dir, "Contents.json");
    const real = realpathSync(f);
    if (!real.startsWith(realRoot + sep) || statSync(real).size > 1_000_000) return null;
    contents = JSON.parse(readFileSync(real, "utf8"));
  } catch {
    return null;
  }
  for (const name of listedIcons(contents)) {
    const hit = readPng(realRoot, join(dir, name));
    if (hit) return hit;
  }
  return null;
}

/** Looks in `root` for the project's app icon (no cache). */
export function searchAppIcon(root: string): AppIcon | null {
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
    if (!statSync(realRoot).isDirectory()) return null;
  } catch {
    return null;
  }
  let level = [realRoot];
  let visited = 0;
  for (let depth = 0; depth < ICON_DEPTH && level.length; depth++) {
    const sets: string[] = [];
    const next: string[] = [];
    for (const dir of level) {
      if (++visited > MAX_DIRS) return null;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      } catch {
        continue;
      }
      for (const e of entries) {
        // A link is neither followed nor searched (Dirent.isDirectory is false for one).
        if (!e.isDirectory()) continue;
        if (e.name === "AppIcon.appiconset") sets.push(join(dir, e.name));
        else if (depth + 1 < ICON_DEPTH && !skippedFolder(e.name)) next.push(join(dir, e.name));
      }
    }
    for (const set of sets) {
      const hit = fromAppIconSet(realRoot, set);
      if (hit) return hit;
    }
    level = next;
  }
  for (const name of ["icon.png", "AppIcon.png"]) {
    const hit = readPng(realRoot, join(realRoot, name));
    if (hit) return hit;
  }
  return null;
}

const cache = new Map<string, { at: number; hit: AppIcon | null }>();

/** For tests. */
export function clearAppIconCache(): void {
  cache.clear();
}

/**
 * The project's app icon, from a cache that is trusted for ICON_TTL_MS; a found file is checked again by its modification
 * time and size on every call, and the folder is searched anew when either moved (so a replaced icon shows at once).
 */
export function appIconAt(root: string, now = Date.now()): AppIcon | null {
  const c = cache.get(root);
  if (c && now - c.at < ICON_TTL_MS) {
    if (!c.hit) return null;
    try {
      const st = statSync(c.hit.file);
      if (st.mtimeMs === c.hit.mtimeMs && st.size === c.hit.size) return c.hit;
    } catch {
      /* gone: search again */
    }
  }
  const hit = searchAppIcon(root);
  cache.set(root, { at: now, hit });
  return hit;
}

/** For the board: whether the project has an app icon, and the file's modification time (the app's cache key). Never the hidden home. */
export function appIconInfo(project: { path: string; kind: string }): { appIcon: boolean; appIconAt: number | null } {
  const hit = project.kind === "home" ? null : appIconAt(project.path);
  return { appIcon: hit !== null, appIconAt: hit ? Math.round(hit.mtimeMs) : null };
}

/** For the route: the PNG's bytes, or 404 (no such project, the hidden home, or no icon). */
export function appIconBytes(store: Store, id: string): Buffer {
  const p = store.project(id);
  if (!p || p.kind === "home") throw new HttpError(404, "no such project");
  const hit = appIconAt(p.path);
  if (!hit) throw new HttpError(404, "no app icon");
  return hit.data;
}
