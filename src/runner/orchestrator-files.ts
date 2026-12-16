// The orchestrator's read-only view of his projects (read docs/security-brief.md before changing a rule here). It can
// read a file, list a folder and search for text, inside the folders it is given (his projects folder, each project's
// folder, and Hecate's own code), and nothing else: no writes, no shell, no web. These run in the runner, outside any
// sandbox, so this file is the whole guard:
//  - a path is judged by its real path (links resolved, the nearest existing parent for one that is missing), compared
//    case-folded, and must lie inside one of the given folders; a folder that is the home folder or above it, or lies
//    in a private one (Hecate's running code aside), is never given;
//  - below a folder, a name with any character outside ASCII is refused: his disk folds case the Unicode way ("ſ" is
//    "s", "ß" is "ss"), so such a name could reach a file no rule here would recognise;
//  - his credentials stay out of reach: everything under the private home paths (~/.ssh, ~/.claude.json and its copies,
//    ~/.config, Hecate's own home with its keys and tokens...), and any file or folder whose name reads as a secret
//    (.env, *.pem, tokens, credentials), git's own folder and .keys folders, at any depth;
//  - a file is opened, then judged again by what was opened (the same file on disk as the path now names), so a folder
//    swapped for a link between the check and the read is refused;
//  - a listing or a search walks folders without following links and skips hidden entries and node_modules, within a
//    bound of entries, bytes and time;
//  - a line that looks like a secret by its text is hidden in what it returns, and a search never matches one (it
//    would tell a right guess from a wrong one);
//  - any error is a refusal, never a pass.
import { closeSync, fstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SECRETISH, holdsSecret, looksBinary } from "./setup-sync.ts";
import { HOME_SECRET_PREFIXES, homePrivatePaths, userHome } from "./private-paths.ts";

/** A folder the orchestrator may read, with what it is, for its prompt. `code`: Hecate's own running code. */
export interface ReadRoot {
  path: string;
  label: string;
  code?: boolean;
}

/** Limits that keep one call's answer readable and its work bounded. */
export const READ_MAX_BYTES = 2 * 1024 * 1024;
export const READ_DEFAULT_LINES = 400;
const LINE_MAX = 2000;
const ANSWER_MAX = 60_000;
const LIST_MAX = 400;
const SEARCH_MAX_HITS = 80;
/** A search stops at whichever comes first: entries looked at, bytes read, or time. */
const SEARCH_MAX_ENTRIES = 50_000;
const SEARCH_MAX_BYTES = 64 * 1024 * 1024;
const SEARCH_MAX_MS = 5_000;
const SEARCH_FILE_MAX = 1024 * 1024;
const GLOB_MAX = 100;

/** Names closed at any depth, compared lower-cased, besides those that read as secrets. */
const CLOSED_NAMES = new Set([".git", ".keys", "keys", ".ssh", ".gnupg", ".aws", ".hecate"]);
/** Settings files kept on one machine (settings.local.json, CLAUDE.local.md): they hold private values. */
const LOCAL_FILE = /\.local(\.|$)/i;
const NOT_ASCII = /[^\x20-\x7e]/;
const HIDDEN_LINE = "[line hidden by Hecate: it looks like a secret]";

const lc = (s: string) => s.toLowerCase();
const inside = (child: string, parent: string) => lc(child) === lc(parent) || lc(child).startsWith(lc(parent.endsWith(sep) ? parent : parent + sep));

/** Whether a single file or folder name is closed to the orchestrator. */
export function closedName(name: string): boolean {
  return NOT_ASCII.test(name) || CLOSED_NAMES.has(lc(name)) || SECRETISH.test(name) || LOCAL_FILE.test(name);
}

/** The real path of p, through its nearest existing parent when p (or part of it) does not exist yet; null on any error. */
function realOf(p: string): string | null {
  const rest: string[] = [];
  let cur = p;
  for (;;) {
    try {
      return join(realpathSync(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return null;
      rest.push(basename(cur));
      cur = up;
    }
  }
}

export class Refused extends Error {}

type Root = { path: string; real: string; label: string; code: boolean };

/** What the orchestrator may read: the folders it was given, minus everything private. */
export class FileAccess {
  readonly roots: Root[];
  private readonly privateDirs: string[];
  private readonly home: string;
  private readonly homeReal: string;

  constructor(roots: ReadRoot[], home: string = userHome()) {
    this.home = home;
    this.homeReal = realOf(home) ?? home;
    // Hecate's home holds its keys and tokens; the rest are his own credentials.
    this.privateDirs = [...homePrivatePaths(home), join(home, ".hecate")].map((p) => realOf(p) ?? p);
    this.roots = roots
      .map((r) => ({ path: r.path, real: realOf(r.path) ?? "", label: r.label, code: r.code === true }))
      // Nothing for a folder that can't be resolved, the home folder or one above it (his whole disk), or one inside a
      // private folder (except Hecate's own code, which runs from its home).
      .filter((r) => r.real && !inside(this.homeReal, r.real) && (r.code || !this.privateDirs.some((d) => inside(r.real, d))));
  }

  /** Where a path given by the model really is, or why it is refused. */
  resolve(given: unknown): { real: string; root: Root } {
    if (typeof given !== "string" || !given.trim() || given.includes("\0")) throw new Refused("Name a file or folder.");
    if (!this.roots.length) throw new Refused("No folders are open for reading.");
    const p = given.trim();
    const abs = p === "~" || p.startsWith("~/") ? join(this.home, p.slice(1)) : isAbsolute(p) ? p : resolve(this.roots[0].path, p);
    const real = realOf(resolve(abs));
    if (!real) throw new Refused(`${p} can't be read.`);
    // The innermost folder it lies in decides which names are judged (those below that folder).
    const root = this.roots.filter((r) => inside(real, r.real)).sort((a, b) => b.real.length - a.real.length)[0];
    if (!root) throw new Refused(`${p} is outside the folders you can read: ${this.roots.map((r) => r.path).join(", ")}.`);
    for (const d of this.privateDirs) {
      if (inside(real, d) && !(root.code && inside(root.real, d))) throw new Refused(`${p} is in a private folder: Hecate never reads it.`);
    }
    const name = basename(real);
    if (HOME_SECRET_PREFIXES.some((x) => lc(name).startsWith(lc(x))) && lc(dirname(real)) === lc(this.homeReal)) throw new Refused(`${p} holds logins: Hecate never reads it.`);
    const below = relative(root.real, real);
    if (below && below.split(sep).some((n) => NOT_ASCII.test(n))) throw new Refused(`${p} has a character outside ASCII in its name: Hecate doesn't read such names.`);
    if (below && below.split(sep).some(closedName)) throw new Refused(`${p} is named like a secret, or is git's own or a keys folder: Hecate never reads it.`);
    return { real, root };
  }

  /**
   * A file's bytes, opened and then judged again by what was opened: the path must still resolve to the same real path
   * and the same file on disk, or a link swapped in between could lead elsewhere. Null when it is not a plain file of
   * at most `max` bytes.
   */
  private readChecked(real: string, max: number, headOnly = false): Buffer | null {
    const fd = openSync(real, "r");
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > max) return null;
      const again = this.resolve(real).real;
      const now = statSync(again);
      if (again !== real || now.ino !== st.ino || now.dev !== st.dev) throw new Refused("The file changed while it was read.");
      const b = Buffer.alloc(headOnly ? Math.min(st.size, 8192) : st.size);
      let n = 0;
      while (n < b.length) {
        const got = readSync(fd, b, n, b.length - n, n);
        if (got === 0) break;
        n += got;
      }
      return b.subarray(0, n);
    } finally {
      closeSync(fd);
    }
  }

  /** A file's text, numbered from `offset` (1-based), at most `limit` lines; lines that look like secrets hidden. */
  read(given: unknown, offset = 1, limit = READ_DEFAULT_LINES): string {
    const { real } = this.resolve(given);
    const st = statSync(real);
    if (st.isDirectory()) throw new Refused(`${String(given)} is a folder: list it instead.`);
    if (!st.isFile()) throw new Refused(`${String(given)} is not a plain file.`);
    if (st.size > READ_MAX_BYTES) throw new Refused(`${String(given)} is ${Math.round(st.size / 1024)} KB, too large to read (the most is ${READ_MAX_BYTES / 1024} KB).`);
    const data = this.readChecked(real, READ_MAX_BYTES);
    if (!data) throw new Refused(`${String(given)} is not a plain file of at most ${READ_MAX_BYTES / 1024} KB.`);
    if (looksBinary(data)) throw new Refused(`${String(given)} is not text.`);
    const lines = data.toString("utf8").split("\n");
    const from = Math.max(1, Math.floor(offset));
    const count = Math.max(1, Math.min(Math.floor(limit), 2000));
    const out: string[] = [];
    let size = 0;
    for (let i = from - 1; i < Math.min(lines.length, from - 1 + count); i++) {
      const row = `${i + 1}\t${secretLine(real, lines[i]) ? HIDDEN_LINE : cut(lines[i])}`;
      if (size + row.length > ANSWER_MAX) {
        out.push(`[cut at line ${i}: read on from line ${i + 1}]`);
        break;
      }
      out.push(row);
      size += row.length + 1;
    }
    const tail = from - 1 + count < lines.length ? `\n[${lines.length} lines in all: read on from line ${from + count}]` : "";
    return `${real}\n${out.join("\n")}${tail}`;
  }

  /** A folder's entries (folders end in "/"), to `depth` levels; hidden entries, node_modules and closed names left out. */
  list(given: unknown, depth = 1): string {
    const { real } = this.resolve(given);
    if (!statSync(real).isDirectory()) throw new Refused(`${String(given)} is a file: read it instead.`);
    const out: string[] = [];
    this.walk(real, Math.max(1, Math.min(Math.floor(depth), 4)), (rel, isDir) => {
      out.push(isDir ? `${rel}/` : rel);
      return out.length < LIST_MAX;
    });
    return `${real}\n${out.join("\n")}${out.length >= LIST_MAX ? `\n[first ${LIST_MAX} entries: list a folder inside it for more]` : ""}`;
  }

  /** Lines holding `text` (any case) in the files under a folder, or in one file; `glob` limits the file names ("*.swift"). */
  search(text: unknown, given: unknown, glob?: unknown): string {
    if (typeof text !== "string" || !text.trim()) throw new Refused("Give the text to look for.");
    if (typeof glob === "string" && glob.length > GLOB_MAX) throw new Refused(`The file-name pattern is longer than ${GLOB_MAX} characters.`);
    const needle = lc(text);
    const { real } = this.resolve(given);
    const pattern = typeof glob === "string" && glob.trim() ? lc(glob.trim()) : null;
    const hits: string[] = [];
    const started = Date.now();
    let entries = 0;
    let bytes = 0;
    let cutShort = "";
    const look = (file: string, rel: string) => {
      if (++entries > SEARCH_MAX_ENTRIES || bytes > SEARCH_MAX_BYTES || Date.now() - started > SEARCH_MAX_MS) {
        cutShort = "\n[the search stopped at its limit: search a smaller folder, or name the files with a pattern]";
        return false;
      }
      if (pattern && !wildcard(pattern, lc(basename(file)))) return true;
      let data: Buffer | null;
      try {
        const start = this.readChecked(file, SEARCH_FILE_MAX, true);
        if (!start || looksBinary(start)) return true;
        data = this.readChecked(file, SEARCH_FILE_MAX);
      } catch {
        return true;
      }
      if (!data) return true;
      bytes += data.length;
      const lines = data.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        // A line that looks like a secret is never a match: a hit, even hidden, would confirm a guess at it.
        if (!lc(lines[i]).includes(needle) || secretLine(file, lines[i])) continue;
        hits.push(`${rel}:${i + 1}: ${cut(lines[i]).trim()}`);
        if (hits.length >= SEARCH_MAX_HITS) return false;
      }
      return true;
    };
    if (statSync(real).isDirectory()) this.walk(real, 12, (rel, isDir, abs) => (isDir ? !cutShort && entries++ < SEARCH_MAX_ENTRIES : look(abs, rel)));
    else look(real, basename(real));
    const more = hits.length >= SEARCH_MAX_HITS ? `\n[first ${SEARCH_MAX_HITS} matches: search a smaller folder or a narrower text]` : cutShort;
    return hits.length ? `${real}\n${hits.join("\n")}${more}` : `No match for ${JSON.stringify(text)} in ${real}.${cutShort}`;
  }

  /** Walks a folder without following links; `visit` returns false to stop. Names are relative to `from`. */
  private walk(from: string, depth: number, visit: (rel: string, isDir: boolean, abs: string) => boolean): void {
    const go = (dir: string, level: number): boolean => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return true;
      }
      for (const e of entries) {
        if (e.name.startsWith(".") || lc(e.name) === "node_modules" || closedName(e.name) || e.isSymbolicLink()) continue;
        const abs = join(dir, e.name);
        // Every entry is judged as a path given by the model would be (a private folder inside a project, say).
        try {
          this.resolve(abs);
        } catch {
          continue;
        }
        const rel = relative(from, abs);
        if (!visit(rel, e.isDirectory(), abs)) return false;
        if (e.isDirectory() && level + 1 < depth && !go(abs, level + 1)) return false;
      }
      return true;
    };
    go(from, 0);
  }
}

const cut = (line: string) => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line);
/** Whether a line looks like it holds a secret, by Hecate's rules for his copied setup. */
const secretLine = (file: string, line: string) => holdsSecret(`line${extname(file)}`, line);

/**
 * Whether a name matches a pattern of * (any run) and ? (one character), both lower-cased. Linear in the name's length
 * times the pattern's (no backtracking): the classic two-pointer match with one saved star.
 */
export function wildcard(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === name[n])) {
      p++;
      n++;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      mark = n;
    } else if (star >= 0) {
      p = star + 1;
      n = ++mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}
