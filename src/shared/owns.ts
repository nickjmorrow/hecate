// Owned paths: the files and folders a worker may change, relative to its project. Several workers can run in one
// project at once, so what each owns is compared before it starts: two that might change the same file never run
// side by side (the later one waits). The rules (docs/security-brief.md):
//   - an allowlist of plain relative paths: no "..", nothing absolute, never git's own folder, no invisible or control
//     characters, not "everything" (that is a turn of Main);
//   - compared as his disk compares them: NFC, case-folded, "./" and "//" collapsed, a trailing "/" is a folder;
//   - a glob counts as everything under its literal stem, so two that might meet are said to;
//   - a path that passes through a link in his folder is refused (lib/ and src/ can't be two names for one folder);
//   - any error is a refusal (on disk), or a meeting (when comparing): never a pass.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

/** An owned path that isn't one: the message says why, for the brief's author. */
export class OwnsError extends Error {}

const GLOB = /[*?[{]/;
/**
 * Control, format (zero-width, bidi and the like), line or paragraph separators, private-use characters, and the
 * fillers and selectors that draw as nothing: a name with one matches no rule a person reads.
 */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}͏ᅟᅠ឴឵᠋-᠏⠀ㅤ︀-️ﾠ]|[\u{E0100}-\u{E01EF}]/u;
/** Any space but the plain one (tabs, no-break and wide spaces ...). */
const ODD_SPACE = /[^\S ]/u;

/**
 * Why a path as written (an owned path, or one a landing touches) can't be judged, or null. Never loosened to fit: a
 * space at the start or end of the path or of any of its parts, an invisible or control character, or an odd space
 * each refuse it, so "src/a.ts " is never read as "src/a.ts".
 */
export function pathTextRefusal(s: string): string | null {
  if (s !== s.trim() || s.split("/").some((p) => p !== p.trim())) return "has a space at the start or end of a part";
  if (INVISIBLE.test(s)) return "has an invisible or control character";
  if (ODD_SPACE.test(s)) return "has a space that isn't a plain space";
  return null;
}

/**
 * One owned path, cleaned: NFC, no "./" or empty parts, a folder keeps its trailing "/". Its case is kept (the brief
 * names files as they are); comparisons fold it (ownKey). Throws OwnsError for anything that isn't a plain path inside
 * the project. Nothing is trimmed: a path with spaces at its ends is refused, never read as the one without.
 */
export function normaliseOwn(raw: unknown): string {
  if (typeof raw !== "string") throw new OwnsError("an owned path must be text");
  const s = raw.normalize("NFC");
  const say = (why: string): never => {
    throw new OwnsError(`${JSON.stringify(raw.slice(0, 200))} ${why}`);
  };
  if (!s) say("is empty");
  const odd = pathTextRefusal(s);
  if (odd) say(odd);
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
    // Brackets and braces aren't patterns here: such an entry names a file literally (app/[id]/page.tsx), nothing more.
    if (/[[\]{}\\]/.test(k) || !/[*?]/.test(k)) return p === k || p.startsWith(`${k}/`);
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

/** Most entries one owned path's walk looks at; past it the path is refused (fail closed), never passed unread. */
const WALK_BUDGET = 20_000;

/**
 * Why these owned paths can't be used in his folder at `projectPath`, or null when they can. Every part is looked at
 * with lstat, from his folder down: a literal part directly, a glob part through every entry it can match (any case),
 * and `**` through every folder below. A link anywhere is refused (a glob that matches a linked folder too: `l*` would
 * reach lib -> src), a part whose real path leaves his folder is refused, and anything that can't be read (but "not
 * there yet") is refused, as is a missing project folder or a walk past WALK_BUDGET entries. A part not there yet ends
 * that branch: nothing below it can be a link today (the landing checks what was really changed).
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
    const why = walkOwn(root, root, clean.replace(/\/$/, "").split("/"), own, { left: WALK_BUDGET });
    if (why) return why;
  }
  return null;
}

/** One entry under his folder: null when it isn't there, a refusal, or whether it is a folder. */
function lookAt(root: string, at: string, own: string, budget: { left: number }): null | { why: string } | { dir: boolean } {
  if (--budget.left < 0) return { why: `${own}: its pattern reaches too many files to check` };
  let st;
  try {
    st = lstatSync(at);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    return { why: `${own}: its folder can't be read (${code ?? "error"})` };
  }
  if (st.isSymbolicLink()) return { why: `${own} passes through a link in the project (${at.slice(root.length + 1)}): name the real folder` };
  let real: string;
  try {
    real = realpathSync(at);
  } catch {
    return { why: `${own}: its folder can't be resolved` };
  }
  if (real !== root && !real.startsWith(root + sep)) return { why: `${own} leads out of the project` };
  return { dir: st.isDirectory() };
}

/** A glob part as a test of one name, compared as his disk compares (NFC, any case); brackets and braces match anything. */
function partMatcher(part: string): (name: string) => boolean {
  if (/[[{]/.test(part)) return () => true;
  const re = new RegExp(`^${part.split(/(\*|\?)/).map((x) => (x === "*" ? ".*" : x === "?" ? "." : x.replace(/[.+^$()|\]}\\]/g, "\\$&"))).join("")}$`, "iu");
  return (name) => re.test(name.normalize("NFC"));
}

function walkOwn(root: string, dir: string, parts: string[], own: string, budget: { left: number }): string | null {
  if (!parts.length) return null;
  const [part, ...rest] = parts;
  if (!GLOB.test(part)) {
    const r = lookAt(root, join(dir, part), own, budget);
    if (r === null) return null;
    if ("why" in r) return r.why;
    return r.dir ? walkOwn(root, join(dir, part), rest, own, budget) : null;
  }
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    return `${own}: its folder can't be read (${code ?? "error"})`;
  }
  const deep = part === "**";
  // `**` also matches no folder at all: the rest from here.
  if (deep) {
    const here = walkOwn(root, dir, rest, own, budget);
    if (here) return here;
  }
  const matches = deep ? () => true : partMatcher(part);
  for (const name of names) {
    if (!matches(name)) continue;
    const r = lookAt(root, join(dir, name), own, budget);
    if (r === null) continue;
    if ("why" in r) return r.why;
    if (!r.dir) continue;
    const below = walkOwn(root, join(dir, name), deep ? parts : rest, own, budget);
    if (below) return below;
  }
  return null;
}
