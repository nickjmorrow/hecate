// The orchestrator's read-only view of his projects (read docs/security-brief.md before changing a rule here). It can
// read a file, list a folder and search for text, inside the folders it is given (his projects folder, each project's
// folder, and Hecate's own code), and nothing else: no writes, no shell, no web. These run in the runner, outside any
// sandbox, so this file is the whole guard:
//  - a path is judged by its real path (links resolved, the nearest existing parent for one that is missing), compared
//    case-folded, and must lie inside one of the given folders;
//  - his credentials stay out of reach whatever the folders are: everything under the private home paths (~/.ssh,
//    ~/.claude.json and its copies, ~/.config, Hecate's own home with its keys and tokens...) unless the folder it was
//    given lies in there itself (Hecate's running code does), and any file or folder whose name reads as a secret (.env,
//    *.pem, tokens, credentials), git's own folder and .keys folders, at any depth;
//  - a listing or a search walks folders without following links and skips hidden entries and node_modules;
//  - what it returns has every line that looks like a secret by its text hidden (the same rules Hecate copies his setup by);
//  - any error is a refusal, never a pass.
import { readFileSync, readdirSync, realpathSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SECRETISH, holdsSecret, looksBinary } from "./setup-sync.ts";
import { HOME_SECRET_PREFIXES, homePrivatePaths, userHome } from "./private-paths.ts";

/** A folder the orchestrator may read, with what it is, for its prompt. */
export interface ReadRoot {
  path: string;
  label: string;
}

/** Limits that keep one call's answer readable and its work bounded. */
export const READ_MAX_BYTES = 2 * 1024 * 1024;
export const READ_DEFAULT_LINES = 400;
const LINE_MAX = 2000;
const ANSWER_MAX = 60_000;
const LIST_MAX = 400;
const SEARCH_MAX_HITS = 80;
const SEARCH_MAX_FILES = 20_000;
const SEARCH_FILE_MAX = 1024 * 1024;

/** Names closed at any depth, compared lower-cased, besides those that read as secrets. */
const CLOSED_NAMES = new Set([".git", ".keys", "keys", ".ssh", ".gnupg", ".aws", ".hecate"]);
/** Settings files kept on one machine (settings.local.json, CLAUDE.local.md): they hold private values. */
const LOCAL_FILE = /\.local(\.|$)/i;
const HIDDEN_LINE = "[line hidden by Hecate: it looks like a secret]";

const lc = (s: string) => s.toLowerCase();
const inside = (child: string, parent: string) => lc(child) === lc(parent) || lc(child).startsWith(lc(parent.endsWith(sep) ? parent : parent + sep));

/** Whether a single file or folder name is closed to the orchestrator. */
export function closedName(name: string): boolean {
  return CLOSED_NAMES.has(lc(name)) || SECRETISH.test(name) || LOCAL_FILE.test(name);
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

/** What the orchestrator may read: the folders it was given, minus everything private. */
export class FileAccess {
  readonly roots: { path: string; real: string; label: string }[];
  private readonly privateDirs: string[];
  private readonly home: string;

  constructor(roots: ReadRoot[], home: string = userHome()) {
    this.home = home;
    this.roots = roots
      .map((r) => ({ path: r.path, real: realOf(r.path) ?? "", label: r.label }))
      // A folder that can't be resolved, or is the file system's root, gives nothing.
      .filter((r) => r.real && r.real !== "/");
    // Hecate's home holds its keys and tokens; the rest are his own credentials.
    this.privateDirs = [...homePrivatePaths(home), join(home, ".hecate")].map((p) => realOf(p) ?? p);
  }

  /** Where a path given by the model really is, or why it is refused. */
  resolve(given: unknown): { real: string; root: { path: string; real: string; label: string } } {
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
      if (inside(real, d) && !inside(root.real, d)) throw new Refused(`${p} is in a private folder: Hecate never reads it.`);
    }
    const name = basename(real);
    if (HOME_SECRET_PREFIXES.some((x) => lc(name).startsWith(lc(x))) && lc(dirname(real)) === lc(realOf(this.home) ?? this.home)) throw new Refused(`${p} holds logins: Hecate never reads it.`);
    const below = relative(root.real, real);
    if (below && below.split(sep).some(closedName)) throw new Refused(`${p} is named like a secret, or is git's own or a keys folder: Hecate never reads it.`);
    return { real, root };
  }

  /** A file's text, numbered from `offset` (1-based), at most `limit` lines; lines that look like secrets hidden. */
  read(given: unknown, offset = 1, limit = READ_DEFAULT_LINES): string {
    const { real } = this.resolve(given);
    const st = statSync(real);
    if (st.isDirectory()) throw new Refused(`${String(given)} is a folder: list it instead.`);
    if (!st.isFile()) throw new Refused(`${String(given)} is not a plain file.`);
    if (st.size > READ_MAX_BYTES) throw new Refused(`${String(given)} is ${Math.round(st.size / 1024)} KB, too large to read (the most is ${READ_MAX_BYTES / 1024} KB).`);
    const data = readFileSync(real);
    if (looksBinary(data)) throw new Refused(`${String(given)} is not text.`);
    const lines = data.toString("utf8").split("\n");
    const from = Math.max(1, Math.floor(offset));
    const count = Math.max(1, Math.min(Math.floor(limit), 2000));
    const out: string[] = [];
    let size = 0;
    for (let i = from - 1; i < Math.min(lines.length, from - 1 + count); i++) {
      const line = shown(real, lines[i]);
      const row = `${i + 1}\t${line}`;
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
    const { real, root } = this.resolve(given);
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
    const needle = lc(text);
    const { real, root } = this.resolve(given);
    const nameOk = typeof glob === "string" && glob.trim() ? globTest(glob.trim()) : () => true;
    const hits: string[] = [];
    let files = 0;
    const look = (file: string, rel: string) => {
      if (!nameOk(basename(file))) return true;
      if (++files > SEARCH_MAX_FILES) return false;
      let data: Buffer;
      try {
        const st = statSync(file);
        if (!st.isFile() || st.size > SEARCH_FILE_MAX) return true;
        if (looksBinary(head(file))) return true;
        data = readFileSync(file);
      } catch {
        return true;
      }
      const lines = data.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!lc(lines[i]).includes(needle)) continue;
        hits.push(`${rel}:${i + 1}: ${shown(file, lines[i]).trim()}`);
        if (hits.length >= SEARCH_MAX_HITS) return false;
      }
      return true;
    };
    if (statSync(real).isDirectory()) this.walk(real, 12, (rel, isDir, abs) => (isDir ? true : look(abs, rel)));
    else look(real, basename(real));
    const more = hits.length >= SEARCH_MAX_HITS ? `\n[first ${SEARCH_MAX_HITS} matches: search a smaller folder or a narrower text]` : "";
    return hits.length ? `${real}\n${hits.join("\n")}${more}` : `No match for ${JSON.stringify(text)} in ${real}.`;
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

/** A line as the orchestrator sees it: cut to LINE_MAX, hidden if it looks like a secret. */
function shown(file: string, line: string): string {
  const cut = line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line;
  return holdsSecret(`line${extname(file)}`, line) ? HIDDEN_LINE : cut;
}

function head(file: string): Buffer {
  const fd = openSync(file, "r");
  try {
    const b = Buffer.alloc(8192);
    const n = readSync(fd, b, 0, b.length, 0);
    return b.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** A file-name pattern with * and ? only (anything else is literal), matched in any case. */
function globTest(glob: string): (name: string) => boolean {
  const re = new RegExp(`^${glob.slice(0, 200).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")}$`, "i");
  return (name) => re.test(name);
}
