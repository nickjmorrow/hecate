// Which part of a project's check can't run in the check's sandbox: SwiftPM and xcodebuild need writes to shared temp
// and cache folders the sandbox refuses. Decided from the check command the hub holds and whether his folder has a
// Swift marker, never from any file's contents and never by running it; a Swift tool only counts in command position
// (never an argument, a quoted string or a comment).

/**
 * The files that say a project is a Swift project: Package.swift and project.yml, and anything inside a *.xcodeproj or
 * *.xcworkspace folder. They decide whether a script of the check runs at all, so a chat that adds, removes or renames
 * one is always held for his OK (landfolder.ts), whatever else he lets land. The classifier and that hold read this one list.
 */
export const SWIFT_MARKERS = { files: ["package.swift", "project.yml"], folderSuffixes: [".xcodeproj", ".xcworkspace"] } as const;

/** Whether a path (relative, any depth, any case) is a Swift marker. */
export function isSwiftMarker(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  const last = parts[parts.length - 1];
  return (SWIFT_MARKERS.files as readonly string[]).includes(last) || parts.some((p) => SWIFT_MARKERS.folderSuffixes.some((x) => p.endsWith(x)));
}

/** Programs that build Swift. */
const SWIFT_TOOLS = new Set(["swift", "swiftc", "swift-build", "swift-test", "swift-package", "xcodebuild", "xcodegen"]);
/** Words that open or close shell structure: a command using them is never taken apart. */
const STRUCTURE = new Set(["cd", "pushd", "popd", "{", "}", "if", "then", "else", "elif", "fi", "while", "until", "for", "do", "done", "case", "esac", "select", "function"]);
/** Shells that run a script file named by their first plain argument. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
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
  const ws = words(simple);
  const i = commandIndex(ws);
  return i < 0 ? null : ws[i];
}

/** The options of a prefix that take the next word as their argument (`env -u X`, `nice -n 5`, `xcrun --sdk macosx`). */
const OPTION_ARGS: Record<string, string[]> = {
  env: ["-u", "-C", "-S", "--unset", "--chdir"],
  nice: ["-n", "--adjustment"],
  sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-T", "-U", "--user", "--group"],
  xcrun: ["--sdk", "-sdk", "--toolchain", "-toolchain"],
  time: ["-f", "-o"],
};

/** Where the command is in a simple command's words: past assignments, prefixes (`env`, `time`, `xcrun`…) and the options of those. */
function commandIndex(ws: string[]): number {
  let prefix = "";
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) continue;
    if (PREFIX.has(w)) {
      prefix = w;
      continue;
    }
    if (w.startsWith("-")) {
      if (OPTION_ARGS[prefix]?.includes(w)) i++;
      continue;
    }
    return i;
  }
  return -1;
}

/** Whether a simple command runs a Swift tool, or a .swift file, in command position. */
function buildsSwift(simple: string): boolean {
  const w = commandWord(simple);
  if (!w) return false;
  const base = w.slice(w.lastIndexOf("/") + 1);
  return SWIFT_TOOLS.has(base) || base.endsWith(".swift");
}

/**
 * Whether a simple command runs a script file (so, in a Swift project, may build Swift): its command has a `/`
 * (`./ci.sh`, `scripts/ci.sh`), or it is a shell (`sh`, `bash`…) given a file rather than `-c` text, or `.` / `source`.
 * Only the words are looked at, never what the script holds.
 */
function runsScript(simple: string): boolean {
  const ws = words(simple);
  const i = commandIndex(ws);
  if (i < 0) return false;
  const cmd = ws[i];
  if (cmd.includes("/")) return true;
  if (cmd === "." || cmd === "source") return true;
  if (!SHELLS.has(cmd)) return false;
  const rest = ws.slice(i + 1);
  return !rest.some((w) => /^-[a-zA-Z]*c/.test(w)) && rest.some((w) => !w.startsWith("-"));
}

/** Whether a simple command can't run in the sandbox: a Swift tool, or (in a project with a Swift marker) a script. */
const cannotRunHere = (simple: string, marker: boolean): boolean => buildsSwift(simple) || (marker && runsScript(simple));

/** A part of a command opens or closes shell structure (a `cd`, a group, an `if`, a loop, a function): it is never taken apart. */
function structural(simple: string): boolean {
  const first = words(simple).find((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  return (first !== undefined && STRUCTURE.has(first)) || STRUCTURE.has(commandWord(simple) ?? "") || /^\S+\s*\(\s*\)/.test(simple);
}

/** The text cut to `max` characters on one line, with "…" when anything was cut. */
export const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
};

/**
 * What of a check command can run in the sandbox, decided from the command text alone and `marker` (whether his
 * folder, at the commit the chat stands on, has a Swift marker file; see SWIFT_MARKERS): nothing a chat writes, and
 * no file's contents, ever changes it. A part that runs a Swift tool in command position can't run; in a project with
 * a marker a part that runs a script can't either. A command of only `&&`, `;` and line breaks, with no `cd`, group, `if`,
 * loop or function in it, is taken apart: the parts that can't run are left out and the rest run with their
 * original separators. Anything else stays whole: left out entirely when any of its simple commands can't run.
 * `left` is every part left out, in full (the whole command when `run` is null: none of it ran).
 */
export function splitCheck(command: string, marker: boolean): { run: string | null; left: string[] } {
  const s = scan(command);
  const parts = s.parts.map((p, i) => ({ text: p, before: i ? s.ops[i - 1] : "" })).filter((g) => g.text);
  const sep = (op: string) => (op === "\n" ? "\n" : ` ${op} `);
  if (s.complex || parts.some((g) => structural(g.text))) {
    return parts.some((g) => cannotRunHere(g.text, marker)) ? { run: null, left: [command.trim()] } : { run: command, left: [] };
  }
  const left = parts.filter((g) => cannotRunHere(g.text, marker));
  if (!left.length) return { run: command, left: [] };
  const kept = parts.filter((g) => !left.includes(g));
  if (!kept.length) return { run: null, left: [command.trim()] };
  return { run: kept.map((g, i) => (i ? sep(g.before) : "") + g.text).join(""), left: left.map((g) => g.text) };
}

/** What didn't run of one check ("this project's check", "the brief's acceptance command"), in full and in plain words, or null when all of it ran. */
export function notRunText(what: string, command: string, split: { run: string | null; left: string[] }): string | null {
  if (!split.left.length) return null;
  if (split.run === null) return `none of ${what} ran (${clip(command, 300)}): it ${WHY}`;
  const shown = split.left.slice(0, 5).map((p) => clip(p, 200));
  return `part of ${what} didn't run (${shown.join("; ")}${split.left.length > 5 ? `; and ${split.left.length - 5} more` : ""}): it ${WHY}`;
}

/** Everything that didn't run, then what did: the one line the hold, the verifier and the result carry. */
export function notRunReason(entries: string[], ran: string[]): string {
  return `${entries.join("; and ")}. ${ran.length ? `What ran and passed: ${ran.map((c) => clip(c, 200)).join("; ")}` : "Nothing of the check ran"}`;
}
