// Owned paths: the files and folders a worker may change, relative to its project. Several workers can run in one
// project at once, so what each owns is compared before it starts: two that might change the same file never run
// side by side (the later one waits). The rules (docs/security-brief.md):
//   - an allowlist of plain relative paths: no "..", nothing absolute, never git's own folder, no invisible or control
//     characters, not "everything" (that is a turn of Main);
//   - compared as his disk compares them: NFC, case-folded, "./" and "//" collapsed, a trailing "/" is a folder;
//   - a glob counts as everything under its literal stem, so two that might meet are said to;
//   - a path that passes through a link in his folder is refused (lib/ and src/ can't be two names for one folder);
//   - any error is a refusal (on disk), or a meeting (when comparing): never a pass.
import { lstatSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** An owned path that isn't one: the message says why, for the brief's author. */
export class OwnsError extends Error {}

const GLOB = /[*?[{]/;
/** Control, format (zero-width and the like) and line or paragraph separators: a name with one matches no rule a person reads. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * One owned path, cleaned: NFC, no "./" or empty parts, a folder keeps its trailing "/". Its case is kept (the brief
 * names files as they are); comparisons fold it (ownKey). Throws OwnsError for anything that isn't a plain path inside
 * the project.
 */
export function normaliseOwn(raw: unknown): string {
  if (typeof raw !== "string") throw new OwnsError("an owned path must be text");
  const s = raw.normalize("NFC").trim();
  const say = (why: string): never => {
    throw new OwnsError(`${JSON.stringify(raw.slice(0, 200))} ${why}`);
  };
  if (!s) say("is empty");
  if (INVISIBLE.test(s)) say("has an invisible or control character");
  if (s.includes("\\")) say("has a backslash: write paths with /");
  if (s.startsWith("/") || s.startsWith("~")) say("must be relative to the project");
  const folder = s.endsWith("/");
  const parts = s.split("/").filter((p) => p !== "" && p !== ".");
  if (!parts.length) say("names the whole project: that is a turn of Main, not a worker");
  for (const p of parts) {
    if (p === "..") say("goes up out of the project (..)");
    if (p.toLowerCase() === ".git") say("is git's own folder");
  }
  if (parts.every((p) => /^\*+$/.test(p))) say("names the whole project: that is a turn of Main, not a worker");
  return parts.join("/") + (folder ? "/" : "");
}

/** Every owned path in a list, cleaned; the first that isn't one throws. Duplicates (by key) are kept once. */
export function normaliseOwns(list: unknown): string[] {
  if (!Array.isArray(list)) throw new OwnsError("owns must be a list of paths");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const clean = normaliseOwn(raw);
    const key = foldKey(clean);
    if (!seen.has(key)) (seen.add(key), out.push(clean));
  }
  return out;
}

const foldKey = (clean: string) => clean.toLowerCase().normalize("NFC");

/** The form two owned paths are compared in: cleaned, then case-folded (his disk ignores case). Throws as normaliseOwn. */
export function ownKey(raw: unknown): string {
  return foldKey(normaliseOwn(raw));
}

/**
 * Whether two owned paths can name the same file. Conservative: a glob is everything under its literal stem, a prefix
 * folder meets what is under it, and a path that can't be read back (an old or broken row) meets everything.
 */
export function ownsMeet(a: unknown, b: unknown): boolean {
  let ka: string;
  let kb: string;
  try {
    ka = ownKey(a);
    kb = ownKey(b);
  } catch {
    return true; // fail closed: unknown is a meeting
  }
  const glob = (p: string) => GLOB.test(p);
  const stem = (p: string) => p.replace(/[*?[{].*$/, "").replace(/\/+$/, "");
  const [pa, pb] = [stem(ka), stem(kb)];
  if (pa === "" || pb === "" || pa === pb) return true;
  if (pa.startsWith(pb + "/") || pb.startsWith(pa + "/")) return true;
  return (glob(ka) && pb.startsWith(pa)) || (glob(kb) && pa.startsWith(pb));
}

/**
 * Whether a path a landing touches lies inside what a chat owns: the path itself, a folder above it, or a glob (`*`,
 * `?`, `**`) that matches it or a folder above it. Compared as his disk compares (ownKey). Unlike ownsMeet this fails
 * closed the other way: a path or an owned entry that can't be read, or a glob with brackets or braces, covers nothing.
 */
export function ownsCover(path: unknown, owns: readonly unknown[]): boolean {
  let p: string;
  try {
    p = ownKey(path).replace(/\/+$/, "");
  } catch {
    return false;
  }
  return owns.some((o) => {
    let k: string;
    try {
      k = ownKey(o).replace(/\/+$/, "");
    } catch {
      return false;
    }
    if (/[[\]{}\\]/.test(k)) return false;
    if (!/[*?]/.test(k)) return p === k || p.startsWith(`${k}/`);
    const re = k
      .split(/(\*\*\/|\*\*|\*|\?)/)
      .map((part) => (part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^$()|]/g, "\\$&")))
      .join("");
    return new RegExp(`^${re}(?:/.*)?$`).test(p);
  });
}

/** The paths of `mine` that meet any of `theirs` (a list that isn't one meets everything). */
export function ownsOverlap(mine: unknown[], theirs: unknown): string[] {
  const other = Array.isArray(theirs) ? theirs : [theirs];
  return mine.filter((a) => other.some((b) => ownsMeet(a, b))).map((a) => String(a));
}

/**
 * Why these owned paths can't be used in his folder at `projectPath`, or null when they can. Each literal part (up to
 * the first glob) is looked at with lstat, in order, from his folder down: a link anywhere is refused, a part whose real
 * path leaves his folder is refused, and a part that can't be read (anything but "not there yet") is refused. A part not
 * there yet ends the walk: nothing below it can be a link today (the landing checks what was really changed).
 */
export function ownsRefusedOnDisk(projectPath: string, owns: readonly string[]): string | null {
  let root: string;
  try {
    root = realpathSync(projectPath);
  } catch (e) {
    // A folder that isn't there has no link in it (the task can't run there either); any other error is a refusal.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    return "the project's folder can't be read";
  }
  for (const own of owns) {
    let clean: string;
    try {
      clean = normaliseOwn(own);
    } catch (e) {
      return (e as Error).message;
    }
    const literal: string[] = [];
    for (const p of clean.replace(/\/$/, "").split("/")) {
      if (GLOB.test(p)) break;
      literal.push(p);
    }
    let at = root;
    for (const p of literal) {
      at = join(at, p);
      let st;
      try {
        st = lstatSync(at);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") break;
        return `${own}: its folder can't be read (${code ?? "error"})`;
      }
      if (st.isSymbolicLink()) return `${own} passes through a link in the project (${at.slice(root.length + 1)}): name the real folder`;
      let real: string;
      try {
        real = realpathSync(at);
      } catch {
        return `${own}: its folder can't be resolved`;
      }
      if (real !== root && !real.startsWith(root + sep)) return `${own} leads out of the project`;
      if (!st.isDirectory()) break;
    }
  }
  return null;
}
