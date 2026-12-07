// His Claude Code setup for workers: his CLAUDE.md (and the files it imports), his rules and his skills, copied from
// his ~/.claude into the workers' own config folder before each worker or reviewer session, so they load them as user
// settings. Only those: never his settings, hooks, credentials, transcripts or MCP config. A manifest in that folder
// lists what was copied, so only changed files are copied again, and only Hecate's own copies are ever removed.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import type { HubClient } from "./hub-client.ts";

export const MANIFEST = ".hecate-owner-setup.json";
/** A file over this is left out (a skill's data, a build): his setup is text. */
export const MAX_FILE_BYTES = 1 << 20;
/** Bounds on the whole copy, in case a skill folder links to something large. */
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 50 << 20;
const MAX_DEPTH = 8;
/**
 * Names that may hold a secret, anywhere in a path: never copied. Short words count only on their own (between
 * non-letters), so "auth.json", "creds.json" and "github_pat.txt" are caught but "coauthoring", "AUTHORS.md" and
 * "pattern.md" are not. A token file is one named for a token ("tokens.json", "api-token.txt", "oauth_token"): a
 * name that is just token(s), or token next to a word saying whose ("design-tokens.md", "tokenizer.md" are copied).
 */
export const SECRETISH = new RegExp(
  [
    "api[_-]?key", "secret", "credential", "password", "passwd", "auth[_-]?token", "service[_-]?account", "cookie", "netrc", "keychain",
    "(^|[^a-z])(o?auth|creds?|pat)([^a-z]|$)", "(^|[^a-z])oauth",
    "^tokens?([^a-z]|$)",
    "(access|refresh|api|auth|bearer|github|gh|gitlab|session|id|plan|personal|runner|app|bot|slack|npm|pypi|hf|openai|anthropic|claude)[_-]?tokens?([^a-z]|$)",
    "tokens?[_-]?(file|secret|key)",
    "\\.(pem|p8|p12|pfx|key)(\\.|$)", "id_(rsa|dsa|ecdsa|ed25519)",
    "(^|/)\\.env(\\.|$)",
  ].join("|"),
  "i",
);
/** Only text can be imported by CLAUDE.md. */
const IMPORTABLE = new Set([".md", ".markdown", ".txt"]);
/** Folders of ~/.claude that are his sessions or Claude Code's own state, never imported from. */
const PRIVATE_TOP = new Set(["projects", "hooks", "todos", "shell-snapshots", "statsig", "ide", "plugins", "sessions", "session-env", "file-history", "debug", "logs"]);
/** The folders the copies go in (CLAUDE.md sits beside them). */
const OWN_DIRS = ["skills", "rules", "imports"];

/** Where his setup is read from (HECATE_CLAUDE_SOURCE for tests). */
export function claudeSource(): string {
  return process.env.HECATE_CLAUDE_SOURCE ?? join(homedir(), ".claude");
}

export interface SetupSummary {
  ownerSetup: boolean;
  /** Files in his rules and skills left out (by kind or a secret-like name), by path only: never their contents. */
  skipped: string[];
  /** Skill folders copied (each with a SKILL.md). */
  skills: string[];
  /** Rule files copied. */
  rules: number;
  claudeMd: boolean;
  syncedAt: string;
}

interface Manifest {
  files: Record<string, { mtimeMs: number; size: number }>;
}

interface Planned {
  /** Path in the config folder. */
  dest: string;
  /** The real file it is copied from. */
  src: string;
  /** Text written in place of a plain copy (CLAUDE.md and its imports, with their imports rewritten). */
  text?: string;
}

const within = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
// Names compared in any case: macOS folders don't tell "Projects" from "projects".
export const skipName = (name: string) => name.startsWith(".") || name.toLowerCase() === "node_modules" || SECRETISH.test(name);

/** The kinds of file copied from his rules and skills (workers can read them): text, code and pictures only. */
const COPIED_KINDS = new Set([".md", ".txt", ".py", ".sh", ".js", ".ts", ".mjs", ".cjs", ".json", ".yaml", ".yml", ".toml", ".html", ".css", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp"]);
/**
 * File names that look like a credential or a store even with an allowed kind: key files (key, *_key, *-key,
 * *key.*), a single token (mytoken.txt; "design-tokens.md" is fine), jwt, bearer, pgpass, an sk key (sk-ant…, stripe-sk), session files
 * and anything local (settings.local.json).
 */
const SECRET_FILE = /key(\.[a-z0-9]+)*$|token(\.[a-z0-9]+)*$|(^|[^a-z])(jwt|bearer|pgpass)([^a-z]|$)|(^|[^a-z])sk([^a-z]|$)|^session|\.local\./i;

/** Whether a file in his rules or skills is copied: an allowed kind, and no secret-like name. */
export const copiedFile = (name: string) => !skipName(name) && COPIED_KINDS.has(extname(name).toLowerCase()) && !SECRET_FILE.test(name);

/** Left out without a mention: tooling clutter, not anything of his. */
const quietSkip = (name: string) => name === ".DS_Store" || name === ".git" || name.toLowerCase() === "node_modules";

/**
 * Copies his setup from `source` into `dest` (on), or removes the copies (off). Returns what is there now. Nothing
 * outside `dest`'s own copies is written or removed; a file there that Hecate did not copy is left alone.
 */
export function syncOwnerSetup(x: { source: string; dest: string; on: boolean }): SetupSummary {
  mkdirSync(x.dest, { recursive: true, mode: 0o700 });
  const old = readManifest(x.dest);
  const skipped: string[] = [];
  const planned = x.on ? plan(x.source, skipped) : [];
  const files: Manifest["files"] = {};
  for (const p of planned) {
    const out = join(x.dest, p.dest);
    // A copy goes only where Hecate's own copy is or nothing is, and never through a link.
    if (!safeParents(x.dest, p.dest)) continue;
    const there = lstatOrNull(out);
    if (there && (!there.isFile() || !old.files[p.dest])) continue;
    const st = statSync(p.src);
    const same = p.text !== undefined ? there !== null && readFileSync(out, "utf8") === p.text : there !== null && old.files[p.dest]?.mtimeMs === st.mtimeMs && old.files[p.dest]?.size === st.size;
    if (!same) {
      mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
      if (there) unlinkSync(out);
      writeFileSync(out, p.text ?? readFileSync(p.src), { flag: "wx", mode: 0o600 });
    }
    files[p.dest] = { mtimeMs: st.mtimeMs, size: st.size };
  }
  // Copies whose source is gone (or that are switched off) go; empty folders they leave go too.
  for (const rel of Object.keys(old.files)) {
    if (files[rel] || !safeParents(x.dest, rel)) continue;
    const out = join(x.dest, rel);
    if (lstatOrNull(out)?.isFile()) unlinkSync(out);
    for (let d = dirname(rel); d !== "." && OWN_DIRS.includes(d.split(sep)[0]); d = dirname(d)) {
      try {
        rmdirSync(join(x.dest, d));
      } catch {
        break; // not empty
      }
    }
  }
  const kept = Object.keys(files);
  const summary: SetupSummary = {
    ownerSetup: x.on,
    skipped: skipped.slice(0, 200),
    skills: [...new Set(kept.filter((f) => /^skills\/[^/]+\/SKILL\.md$/i.test(f)).map((f) => f.split("/")[1]))].sort(),
    rules: kept.filter((f) => f.startsWith("rules/") && f.toLowerCase().endsWith(".md")).length,
    claudeMd: !!files["CLAUDE.md"],
    syncedAt: new Date().toISOString(),
  };
  writeFileSync(join(x.dest, MANIFEST), JSON.stringify({ files }, null, 2), { mode: 0o600 });
  return summary;
}

/** Asks the hub whether his setup is on, syncs it into `configDir`, and tells the hub what is there. */
export async function refreshOwnerSetup(hub: HubClient, configDir: string): Promise<boolean> {
  const { ownerSetup } = await hub.call<{ ownerSetup: boolean }>("GET", "/v1/setup");
  const summary = syncOwnerSetup({ source: claudeSource(), dest: configDir, on: ownerSetup !== false });
  await hub.call("PUT", "/v1/runner/setup", summary).catch(() => {});
  return summary.ownerSetup;
}

function readManifest(dir: string): Manifest {
  try {
    const m = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8"));
    return m && typeof m.files === "object" && m.files ? m : { files: {} };
  } catch {
    return { files: {} };
  }
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

/** True when no folder between `root` and the file is a link (or a file). */
function safeParents(root: string, rel: string): boolean {
  if (rel.split(/[/\\]/).includes("..")) return false;
  let at = root;
  for (const part of dirname(rel).split(sep).filter((s) => s && s !== ".")) {
    at = join(at, part);
    const st = lstatOrNull(at);
    if (st && !st.isDirectory()) return false;
  }
  return true;
}

/** What to copy: CLAUDE.md with its imports, rules/** and skills/**, each file checked. */
function plan(source: string, skipped: string[]): Planned[] {
  const out: Planned[] = [];
  let total = 0;
  const add = (p: Planned, size: number) => {
    if (out.length >= MAX_FILES || total + size > MAX_TOTAL_BYTES) return;
    total += size;
    out.push(p);
  };
  const md = readSmall(join(source, "CLAUDE.md"));
  if (md) {
    const imported = new Map<string, Planned>();
    const text = rewriteImports(md.text, join(source, "CLAUDE.md"), source, (abs, rel) => {
      const f = readSmall(abs);
      if (!f) return null;
      // One level: an imported file's own imports are left as plain text.
      imported.set(rel, { dest: `imports/${rel}`, src: f.real, text: rewriteImports(f.text, abs, source, () => null) });
      return `imports/${rel}`;
    });
    add({ dest: "CLAUDE.md", src: md.real, text }, Buffer.byteLength(text));
    for (const p of imported.values()) add(p, Buffer.byteLength(p.text!));
  }
  for (const top of ["rules", "skills"]) {
    const dir = join(source, top);
    const st = statOrNull(dir);
    if (!st?.isDirectory()) continue;
    for (const name of readdirSync(dir).sort()) {
      if (skipName(name)) {
        if (!quietSkip(name)) skipped.push(`${top}/${name}`);
        continue;
      }
      // The entries he put in his rules and skills folders are his setup, links included (skills are often links to
      // a repo of them). Inside each, a link that leads out of that entry is skipped.
      const entry = join(dir, name);
      const real = realOrNull(entry);
      const est = real ? statOrNull(real) : null;
      if (!real || !est) continue;
      if (est.isFile()) {
        if (est.size <= MAX_FILE_BYTES && copiedFile(name)) add({ dest: `${top}/${name}`, src: real }, est.size);
        else skipped.push(`${top}/${name}`);
      } else if (est.isDirectory()) walk(real, real, `${top}/${name}`, 1, add, skipped);
    }
  }
  return out;
}

function walk(dir: string, root: string, dest: string, depth: number, add: (p: Planned, size: number) => void, skipped: string[]): void {
  if (depth > MAX_DEPTH) return;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (skipName(name)) {
      if (!quietSkip(name)) skipped.push(`${dest}/${name}`);
      continue;
    }
    const real = realOrNull(join(dir, name));
    if (!real || !within(real, root)) {
      skipped.push(`${dest}/${name}`); // a link out of the skill or rule
      continue;
    }
    const st = statOrNull(real);
    if (st?.isDirectory()) walk(real, root, `${dest}/${name}`, depth + 1, add, skipped);
    else if (st?.isFile() && st.size <= MAX_FILE_BYTES && copiedFile(name)) add({ dest: `${dest}/${name}`, src: real }, st.size);
    else if (st?.isFile()) skipped.push(`${dest}/${name}`);
  }
}

function statOrNull(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function realOrNull(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/** A text file under the size limit, with its real path; null for anything else. */
function readSmall(p: string): { text: string; real: string } | null {
  const real = realOrNull(p);
  const st = real ? statOrNull(real) : null;
  if (!real || !st?.isFile() || st.size > MAX_FILE_BYTES) return null;
  const text = readFileSync(real, "utf8");
  return text.includes("\0") ? null : { text, real };
}

/**
 * CLAUDE.md's `@path` imports, outside code blocks. One that names a text file in his ~/.claude (not a secret, not
 * his sessions or Claude Code's state) is copied, via `copy`, and pointed at the copy; any other path-like import
 * loses its `@`, so nothing outside the copies is loaded.
 */
export function rewriteImports(text: string, file: string, source: string, copy: (abs: string, rel: string) => string | null): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced) return line;
      return line.replace(/(^|\s)@([^\s`'"()<>[\]]+)/g, (whole, pre: string, target: string) => {
        const path = target.replace(/[.,;:!?]+$/, "");
        const tail = target.slice(path.length);
        if (!path.includes("/") && !/\.\w+$/.test(path)) return whole; // a mention, not a path
        const abs = path.startsWith("~/.claude/") ? join(source, path.slice("~/.claude/".length))
          : path.startsWith("~/") ? join(homedir(), path.slice(2))
          : resolve(dirname(file), path); // prettier-ignore
        const rel = relative(source, abs);
        const ok = within(abs, source) && rel && !rel.split(sep).some(skipName) && !PRIVATE_TOP.has(rel.split(sep)[0].toLowerCase()) && IMPORTABLE.has(extname(abs).toLowerCase());
        const to = ok ? copy(abs, rel.split(sep).join("/")) : null;
        return to ? `${pre}@${to}${tail}` : `${pre}${path}${tail}`;
      });
    })
    .join("\n");
}
