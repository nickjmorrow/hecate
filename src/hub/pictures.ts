// Pictures in his questions: an agent names an image file in its project's folder for a question or an option, and
// the hub keeps a copy for the app to show. Only real image files (read by their first bytes, not their name) from
// inside the project's folder, so a question can't carry a secret or a file from elsewhere.
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { HttpError, type Store } from "./db.ts";
import type { Option } from "../shared/types.ts";

export const PICTURE_MAX_BYTES = 3 * 1024 * 1024;
/** The most pixels along either side, and in all (a small file can still claim a huge canvas the app would decode). */
export const PICTURE_MAX_SIDE = 8192;
export const PICTURE_MAX_PIXELS = 40_000_000;
/** How many open questions in one project may carry pictures: each waits on him, so this bounds what is stored. */
export const PICTURED_OPEN_MAX = 4;

/** The picture's type from its first bytes, or null when it isn't a PNG, JPEG, GIF or WebP. */
export function pictureType(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** The picture's real width and height from its header (PNG IHDR, GIF screen, JPEG SOFn, WebP VP8/VP8L/VP8X); null when malformed. */
export function pictureSize(b: Buffer, type: string): { width: number; height: number } | null {
  if (type === "image/png") {
    // The first chunk must be IHDR, 13 bytes long.
    if (b.length < 24 || b.readUInt32BE(8) !== 13 || b.subarray(12, 16).toString("latin1") !== "IHDR") return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (type === "image/gif") return b.length < 10 ? null : { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (type === "image/jpeg") {
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) {
        i++; // fill byte
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2; // no length
        continue;
      }
      if (m === 0xd9 || m === 0xda) return null; // end or scan before any frame header
      const len = b.readUInt16BE(i + 2);
      if (len < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (len < 8 || i + 9 > b.length) return null;
        return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  if (type === "image/webp") {
    const kind = b.length >= 16 ? b.subarray(12, 16).toString("latin1") : "";
    if (kind === "VP8 " && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (kind === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
      const v = b.readUInt32LE(21);
      return { width: (v & 0x3fff) + 1, height: ((v >>> 14) & 0x3fff) + 1 };
    }
    if (kind === "VP8X" && b.length >= 30) return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** Copies a picture from inside the project's folder into the hub; returns its id. Refuses anything else, saying why. */
export function storePicture(store: Store, projectPath: string, path: unknown): string {
  const bad = (why: string) => {
    throw new HttpError(400, `picture ${JSON.stringify(String(path)).slice(0, 200)}: ${why}`);
  };
  if (typeof path !== "string" || !path.trim()) bad("give the image file's path in the project's folder");
  // One answer for a missing file and one outside the folder, so asking can't be used to learn what exists elsewhere.
  const outside = "no such file in the project's folder";
  const inside = (f: string) => {
    try {
      const real = realpathSync(f); // links followed, then checked
      return real.startsWith(root + sep) ? real : null;
    } catch {
      return null;
    }
  };
  let root: string;
  try {
    root = realpathSync(projectPath);
  } catch {
    return bad("the project's folder is missing");
  }
  const file = inside(isAbsolute(path as string) ? (path as string) : resolve(root, path as string)) ?? bad(outside);
  // Read through the descriptor opened on the checked path, never by name again: a link put in its place is refused
  // (O_NOFOLLOW), and a folder on the way swapped for a link is caught by checking the path once more after the read.
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return bad(outside);
  }
  let data: Buffer;
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) bad("not a file");
    data = Buffer.alloc(PICTURE_MAX_BYTES + 1);
    let n = 0;
    for (let got = 1; got > 0 && n < data.length; n += got) got = readSync(fd, data, n, data.length - n, null);
    if (n > PICTURE_MAX_BYTES) bad(`larger than ${PICTURE_MAX_BYTES / 1024 / 1024} MB`);
    data = data.subarray(0, n);
  } finally {
    closeSync(fd);
  }
  if (inside(file) !== file) bad(outside);
  const type = pictureType(data);
  if (!type) bad("not a PNG, JPEG, GIF or WebP image");
  const size = pictureSize(data, type!);
  if (!size || size.width < 1 || size.height < 1) bad("the image header is malformed");
  if (size!.width > PICTURE_MAX_SIDE || size!.height > PICTURE_MAX_SIDE || size!.width * size!.height > PICTURE_MAX_PIXELS) bad(`larger than ${PICTURE_MAX_SIDE}x${PICTURE_MAX_SIDE} pixels or ${PICTURE_MAX_PIXELS / 1_000_000} megapixels`);
  return store.addPicture(type!, Buffer.from(data));
}

/** Refuses pictures when the project already has PICTURED_OPEN_MAX open questions with pictures. */
export function roomForPictures(store: Store, projectId: string) {
  const n = Number((store.db.prepare(
    `SELECT COUNT(*) AS n FROM inbox WHERE project_id = ? AND status = 'open'
       AND (image IS NOT NULL OR options LIKE '%"image":%')`,
  ).get(projectId) as { n: number }).n);
  if (n >= PICTURED_OPEN_MAX) throw new HttpError(400, `picture: ${n} questions with pictures are already waiting for him in this project; ask without one`);
}

/** Options as asked (a `picture` path on any of them) as stored (an `image` id in its place). */
export function withPictures(store: Store, projectPath: string, options: (Option & { picture?: unknown })[]): Option[] {
  return options.map(({ picture, ...o }) => (picture == null ? o : { ...o, image: storePicture(store, projectPath, picture) }));
}
