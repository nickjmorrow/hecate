// Which part of a project's check can't run in the check's sandbox: SwiftPM and xcodebuild need writes to shared temp
// and cache folders the sandbox refuses. Decided from the check command and the files it names, never by running it,
// and a Swift tool only counts in command position (never an argument, a quoted string or a comment).
import { normalize } from "node:path";

/** Programs that build Swift. */
const SWIFT_TOOLS = new Set(["swift", "swiftc", "swift-build", "swift-test", "swift-package", "xcodebuild", "xcodegen"]);
/** Words that come before the command of a simple command (xcrun runs the tool that follows it). */
const PREFIX = new Set(["env", "command", "exec", "time", "sudo", "nice", "nohup", "xcrun", "if", "then", "do", "else", "elif", "while", "until", "!", "{", "}"]);
const WHY = "builds Swift, which can't run inside the check's sandbox yet";

interface Scan {
  parts: string[];
  /** The operator that ended each part ("" for the last). */
  ops: string[];
  /** Something other than `&&`, `;` and line breaks was seen outside quotes: a pipe, `||`, `&`, a group, a subshell, a here-document. */
  complex: boolean;
}

/** Splits at every operator outside quotes, dropping comments (a `#` that starts a word). */
function scan(src: string): Scan {
  const parts: string[] = [];
  const ops: string[] = [];
  let cur = "";
  let q: string | null = null;
  let complex = false;
  const end = (op: string) => {
    parts.push(cur.trim());
    ops.push(op);
    cur = "";
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      cur += c;
      if (c === "\\" && q === '"' && i + 1 < src.length) cur += src[++i];
      else if (c === q) q = null;
      continue;
    }
    if (c === "\\" && i + 1 < src.length) {
      cur += c + src[++i];
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      cur += c;
      continue;
    }
    if (c === "#" && (cur === "" || /\s$/.test(cur))) {
      while (i + 1 < src.length && src[i + 1] !== "\n") i++;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "&&") {
      end("&&");
      i++;
    } else if (two === "||") {
      complex = true;
      end("||");
      i++;
    } else if (two === "<<") {
      complex = true;
      cur += two;
      i++;
    } else if (c === "&") {
      // `2>&1` and `&>` are redirections, not a background job.
      if (src[i - 1] === ">" || src[i - 1] === "<" || src[i + 1] === ">") cur += c;
      else {
        complex = true;
        end("&");
      }
    } else if (c === "|") {
      complex = true;
      end("|");
    } else if (c === ";") end(";");
    else if (c === "\n") end("\n");
    else if (c === "(" || c === ")" || c === "`") {
      complex = true;
      end(c);
    } else cur += c;
  }
  end("");
  return { parts, ops, complex };
}

/** The words of one simple command, quotes removed (a quoted string is one word, whatever it holds). */
function words(simple: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let q: string | null = null;
  for (let i = 0; i < simple.length; i++) {
    const c = simple[i];
    if (q) {
      if (c === q) q = null;
      else if (c === "\\" && q === '"' && i + 1 < simple.length) cur += simple[++i];
      else cur += c;
    } else if (c === "'" || c === '"') {
      q = c;
      has = true;
    } else if (c === "\\" && i + 1 < simple.length) {
      cur += simple[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

/** The command of a simple command: its first word past assignments (`FOO=1`), prefixes (`env`, `time`, `xcrun`…) and their options. */
function commandWord(simple: string): string | null {
  for (const w of words(simple)) if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) && !PREFIX.has(w) && !w.startsWith("-")) return w;
  return null;
}

/** Whether a simple command runs a Swift tool, or a .swift file, in command position. */
function buildsSwift(simple: string): boolean {
  const w = commandWord(simple);
  if (!w) return false;
  const base = w.slice(w.lastIndexOf("/") + 1);
  return SWIFT_TOOLS.has(base) || base.endsWith(".swift");
}

/** A script's text: some simple command of it (comment lines and trailing comments ignored) runs a Swift tool. */
const scriptBuilds = (text: string): boolean => scan(text).parts.some(buildsSwift);

/**
 * What of a check command can run in the sandbox. A command made only of `&&`, `;` and line breaks is taken apart;
 * each part that runs a Swift tool, or names a script of the project that does, is left out, and the rest runs with
 * its original separators (a `cd` belongs to the part that follows it). A script is never split: one that builds Swift
 * leaves out the whole part that names it. Anything else (pipes, `||`, `&`, groups, subshells) stays whole: it is left
 * out entirely when any simple command in it runs a Swift tool. `cannotRun` says why in one line, and when no part
 * ran it says none of the check ran.
 *
 * The files a command names are read through `read`, which gives the OWNER's version of a path (his folder's commit,
 * never the agent's copy or the judged checkout, which the agent wrote) or null when it isn't a plain file there: a
 * file the agent adds can never change what is left out.
 */
export function splitCheck(command: string, read: (rel: string) => string | null): { run: string | null; cannotRun: string | null } {
  const none = { run: null, cannotRun: `none of this project's check ran: it ${WHY}` };
  const blocked = (text: string): boolean =>
    scan(text).parts.some(buildsSwift) ||
    text.split(/\s+/).some((w) => {
      const f = words(w)[0];
      if (!f || f.startsWith("-") || f.startsWith("/") || f.includes("..")) return false;
      const body = read(normalize(f));
      return body !== null && scriptBuilds(body);
    });
  const s = scan(command);
  if (s.complex) return blocked(command) ? none : { run: command, cannotRun: null };
  // Parts in order, each with the operator that came before it; a `cd` joins the part after it.
  const groups: { text: string; before: string }[] = [];
  let before = "";
  let join = false;
  s.parts.forEach((p, i) => {
    if (!p) return;
    const sep = (op: string) => (op === "\n" ? "\n" : ` ${op} `);
    if (join) groups[groups.length - 1].text += sep(before) + p;
    else groups.push({ text: p, before });
    join = ["cd", "pushd"].includes(commandWord(p) ?? "");
    before = s.ops[i];
  });
  const left = groups.filter((g) => blocked(g.text));
  if (!left.length) return { run: command, cannotRun: null };
  const kept = groups.filter((g) => !left.includes(g));
  if (!kept.length) return none;
  const run = kept.map((g, i) => (i ? (g.before === "\n" ? "\n" : ` ${g.before} `) : "") + g.text).join("");
  return { run, cannotRun: `part of this project's check (${left.map((g) => g.text).join("; ").slice(0, 100)}) ${WHY}` };
}
