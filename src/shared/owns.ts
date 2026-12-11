// Owned paths: the files and folders a worker may change, relative to its project. Several workers can run in one
// project at once, so what each owns is compared before it starts: two that might change the same file never run
// side by side (the later one waits). The rules (docs/security-brief.md):
//   - only two forms: a plain file path ("src/a.ts", which owns that file alone) or a plain folder ending in "/"
//     ("src/", which owns everything under it and nothing beside or above it). No patterns: no glob character at all;
//   - no "..", nothing absolute, never git's own folder, no invisible, control or space oddities, nothing trimmed, and
//     not "everything" ("/", "./", empty: that is a turn of Main);
//   - compared as his disk compares them: NFC, case-folded, "./" and "//" collapsed;
//   - a path that passes through a link in his folder is refused (lib/ and src/ can't be two names for one folder), and
//     an entry must say what is on disk: a folder ends in "/", a file doesn't;
//   - any error is a refusal (on disk), or a meeting (when comparing): never a pass.
import { lstatSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** An owned path that isn't one: the message says why, for the brief's author. */
export class OwnsError extends Error {}

/** Any character a pattern could be made of: owned paths are plain files and folders only. */
const PATTERN = /[*?[\]{}!]/;
/**
 * Control, format (zero-width, bidi and the like), line or paragraph separators, private-use characters, and the
 * fillers and selectors that draw as nothing: a name with one matches no rule a person reads.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}͏ᅟᅠ឴឵᠋-᠏⠀ㅤ︀-️ﾠ]|[\u{E0100}-\u{E01EF}]/u;
/** Any space but the plain one (tabs, no-break and wide spaces ...). */
const ODD_SPACE = /[^\S ]/u;
/**
 * Characters drawn like "/" or "\": division slash, fraction slash, fullwidth solidus, big solidus, box-drawing
 * diagonals, set minus, the reverse solidus lookalikes and a few more. A name with one reads as a path to a person and
 * is one name to the disk (Finder shows a "/" in a name this way), so it is never taken for a folder boundary.
 */
const LOOK_ALIKE_SLASH = /[⁄∕∖⧵⧸⧹╱╲⟋⟍᜵﹨／＼]/u;

/**
 * Why a path as written (an owned path, or one a landing touches) can't be judged, or null. Never loosened to fit: a
 * space at the start or end of the path or of any of its parts, an invisible or control character, or an odd space
 * each refuse it, so "src/a.ts " is never read as "src/a.ts".
 */
export function pathTextRefusal(s: string): string | null {
  if (s !== s.trim() || s.split("/").some((p) => p !== p.trim())) return "has a space at the start or end of a part";
  if (INVISIBLE.test(s)) return "has an invisible or control character";
  if (ODD_SPACE.test(s)) return "has a space that isn't a plain space";
  if (LOOK_ALIKE_SLASH.test(s)) return "has a look-alike of a slash (write / for a folder)";
  return null;
}

const WHOLE = "names the whole project: that is a turn of Main, not a worker";

/**
 * A path cleaned: NFC, no "./" or empty parts, a folder keeps its trailing "/", case kept. `owned`: an owned entry, so
 * a pattern character is refused too (a path a landing touches may have one in a file name: app/[id]/page.tsx).
 */
function cleanPath(raw: unknown, owned: boolean): string {
  if (typeof raw !== "string") throw new OwnsError("an owned path must be text");
  const s = raw.normalize("NFC");
  const say = (why: string): never => {
    throw new OwnsError(`${JSON.stringify(raw.slice(0, 200))} ${why}`);
  };
  if (!s) say(WHOLE);
  const odd = pathTextRefusal(s);
  if (odd) say(odd);
  if (s.includes("\\")) say("has a backslash: write paths with /");
  if (owned && PATTERN.test(s)) say("is a pattern: name files and folders only (a file as src/a.ts, a folder as src/ for everything in it)");
  const folder = s.endsWith("/");
  const parts = s.split("/").filter((p) => p !== "" && p !== ".");
  if (!parts.length) say(WHOLE);
  if (s.startsWith("/") || s.startsWith("~")) say("must be relative to the project");
  for (const p of parts) {
    if (p === "..") say("goes up out of the project (..)");
    if (p.toLowerCase() === ".git") say("is git's own folder");
  }
  return parts.join("/") + (folder ? "/" : "");
}

/**
 * One owned path, cleaned: NFC, no "./" or empty parts, a folder keeps its trailing "/". Its case is kept (the brief
 * names files as they are); comparisons fold it (ownKey). Throws OwnsError for anything that isn't a plain file or
 * folder inside the project. Nothing is trimmed: a path with spaces at its ends is refused, never read as the one without.
 */
export function normaliseOwn(raw: unknown): string {
  return cleanPath(raw, true);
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
 * Whether two owned paths can name the same file. Conservative: equal paths meet, and so does a path with anything
 * under or above it (a folder written without its "/" in an old row is still taken as one); a path that can't be read
 * back (an old or broken row) meets everything.
 */
export function ownsMeet(a: unknown, b: unknown): boolean {
  let ka: string;
  let kb: string;
  try {
    ka = ownKey(a).replace(/\/$/, "");
    kb = ownKey(b).replace(/\/$/, "");
  } catch {
    return true; // fail closed: unknown is a meeting
  }
  return ka === kb || ka.startsWith(kb + "/") || kb.startsWith(ka + "/");
}

/**
 * Whether a path a landing touches lies inside what a chat owns: a folder entry ("src/") covers everything under it
 * and nothing beside or above it; a file entry covers that file alone. Compared as his disk compares (NFC, any case).
 * Fails closed: a touched path or an owned entry that can't be read (a pattern among them) covers nothing.
 */
export function ownsCover(path: unknown, owns: readonly unknown[]): boolean {
  let p: string;
  try {
    p = foldKey(cleanPath(path, false));
  } catch {
    return false;
  }
  if (p.endsWith("/")) return false; // a touched path is a file
  return owns.some((o) => {
    let k: string;
    try {
      k = ownKey(o);
    } catch {
      return false;
    }
    return k.endsWith("/") ? p.startsWith(k) : p === k;
  });
}

/** The paths of `mine` that meet any of `theirs` (a list that isn't one meets everything). */
export function ownsOverlap(mine: unknown[], theirs: unknown): string[] {
  const other = Array.isArray(theirs) ? theirs : [theirs];
  return mine.filter((a) => other.some((b) => ownsMeet(a, b))).map((a) => String(a));
}

/**
 * Why these owned paths can't be used in his folder at `projectPath`, or null when they can. Each part is looked at
 * with lstat, in order, from his folder down: a link anywhere is refused, a part whose real path leaves his folder is
 * refused, and a part that can't be read (anything but "not there yet") is refused, as is a missing project folder.
 * What is there must match how it is written: a folder ends in "/", a file doesn't. A part not there yet ends the
 * walk: nothing below it can be a link today (the landing checks what was really changed).
 */
export function ownsRefusedOnDisk(projectPath: string, owns: readonly string[]): string | null {
  let root: string;
  try {
    root = realpathSync(projectPath);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "the project's folder isn't there" : "the project's folder can't be read";
  }
  for (const own of owns) {
    let clean: string;
    try {
      clean = normaliseOwn(own);
    } catch (e) {
      return (e as Error).message;
    }
    const folder = clean.endsWith("/");
    const parts = clean.replace(/\/$/, "").split("/");
    let at = root;
    for (const [i, p] of parts.entries()) {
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
      const last = i === parts.length - 1;
      if (last && st.isDirectory() && !folder) return `${own} is a folder: write ${clean}/ to own everything in it`;
      if (last && !st.isDirectory() && folder) return `${own} is a file, not a folder: write ${clean.replace(/\/$/, "")}`;
      if (!st.isDirectory()) {
        if (!last) return `${own}: ${at.slice(root.length + 1)} is a file, not a folder`;
        break;
      }
    }
  }
  return null;
}
