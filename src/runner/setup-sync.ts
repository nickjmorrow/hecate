// His Claude Code setup for workers: his CLAUDE.md (and the files it imports), his rules and his skills, copied from
// his ~/.claude into the workers' own config folder before each worker or reviewer session, so they load them as user
// settings. Only those: never his settings, hooks, credentials, transcripts or MCP config. A manifest in that folder
// lists what was copied, so only changed files are copied again, and only Hecate's own copies are ever removed.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import type { HubClient } from "./hub-client.ts";
import { recordPassages } from "./owner-passages.ts";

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
  /** Files in his rules, skills and imports left out, by path and why: never their contents. */
  skipped: Skipped[];
  /** Skill folders copied (each with a SKILL.md). */
  skills: string[];
  /** Rule files copied. */
  rules: number;
  claudeMd: boolean;
  syncedAt: string;
}

export interface Skipped {
  path: string;
  reason: string;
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
const SECRET_FILE = new RegExp(
  [
    "key(\\.[a-z0-9]+)*$", "token(\\.[a-z0-9]+)*$", "(^|[^a-z])(jwt|bearer|pgpass|t?otp|mnemonic|keystore|vault|adminsdk)([^a-z]|$)", "(^|[^a-z])sk([^a-z]|$)", "^session", "\\.local\\.",
    // Logins and recovery: browser sessions (Playwright's storage state), one-time and backup codes, wallet seeds.
    "(storage|browser)[-_]?state", "(recovery|backup)[-_]?codes?", "^seed\\.txt$", "^pass\\.txt$", "^(login|accounts|keys)\\.json$",
  ].join("|"),
  "i",
);

/** Whether a file in his rules or skills is copied: an allowed kind, and no secret-like name. */
export const copiedFile = (name: string) => !skipName(name) && COPIED_KINDS.has(extname(name).toLowerCase()) && !SECRET_FILE.test(name);

/** Why a file in his rules or skills is not copied by its name or kind; null when it may be. */
function leftOutFor(name: string): string | null {
  if (skipName(name) || SECRET_FILE.test(name)) return "hidden, or named like a secret";
  return COPIED_KINDS.has(extname(name).toLowerCase()) ? null : "not a kind that is copied";
}

/**
 * Text that is a credential however the file is named: private key headers (not public keys or certificates), and
 * known token prefixes followed by a token's length, so prose that only names a prefix ("starts with sk-ant-") is kept.
 * AWS's documented example keys (…EXAMPLE) are prose too.
 */
const SECRET_TEXT = new RegExp(
  [
    "-{4}\\s{0,8}BEGIN\\s{1,8}(?![A-Z ]{0,60}PUBLIC KEY|\\s{0,8}CERTIFICATE)[A-Z0-9 ]{0,60}-{4}",
    "sk-ant-[\\w-]{20}", "sk-(proj|live|test)-[\\w-]{10}", "sk_(live|test)_[\\w]{10}",
    "\\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20}", "github_pat_[\\w]{20}", "glpat-[\\w-]{20}",
    "\\bAKIA(?![0-9A-Z]{0,40}EXAMPLE)[0-9A-Z]{16}\\b", "\\bAIza[0-9A-Za-z_-]{30}", "\\bhf_[A-Za-z]{30}", "\\bnpm_[A-Za-z0-9]{30}",
    "\\bxox[abpre]-[A-Za-z0-9-]{10}", "\\beyJ[\\w-]{10,300}\\.eyJ[\\w-]{10}",
  ].join("|"),
  "i",
);
/**
 * A line that sets a key, token, secret or password to a real value (`API_KEY=…`, `aws_secret = …`): quoted, or bare
 * with a digit in it, 8+ characters; never `$VAR`, `${VAR}` or `<placeholder>`, and not code (`tokenCount = count(x)`).
 */
const SECRET_ASSIGNMENT = /(?<![A-Za-z0-9_])(export[ \t]+)?[A-Za-z0-9_]{0,40}(key|token|secret|pass(word)?)[A-Za-z0-9_]{0,40}\s{0,8}[=:]\s{0,8}(?![$<{])(['"](?![$<{])[^\s'"]{8}|(?=[^\s'"]{0,200}\d)[\w\-./+=:]{8}(?![\w\-./+=:]{0,192}[()]))/i;
/** A password in a URL (`scheme://user:pass@host`, `redis://:pass@host`); not `<placeholder>` or `$VAR`. */
const URL_CREDENTIALS = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@<>{}$'"]{0,100}:[^\s/@<>{}$'"]{1,100}@[^\s/]/i;
/** A Bearer line with a token's length, letters only or not; `Bearer $TOKEN`, `Bearer <token>` and prose are kept. */
const BEARER = /\bBearer[ \t]{1,8}(?![$<{])[A-Za-z0-9._~+/=-]{20}/;
/**
 * `pass=`, `password=`, `PGPASSWORD=`, `db_pass =` set to a word of 3+ characters (any word, no digit needed): not a
 * `$VAR`, `<placeholder>`, a call (`input()`), a boolean or `ask`.
 */
const PASSWORD_ASSIGNMENT = /(?<![A-Za-z0-9])(export[ \t]+)?(?:[A-Za-z0-9_]{0,40}(?:password|passwd|pwd)|(?:[A-Za-z0-9]{1,40}_)?pass)[ \t]{0,8}=[ \t]{0,8}(?![$<{(\s])(?!(?:true|false|null|none|nil|yes|no|ask|prompt|input|getpass|required|env)\b)['"]?[^\s'"$<{()]{3}(?![^\s'"$<{()]{0,100}\()/i;
/** An api key, secret or token set to a long value, letters only or not (20+ characters, not a call). */
const LONG_KEY_ASSIGNMENT = /(?<![A-Za-z0-9])(export[ \t]+)?[A-Za-z0-9_]{0,40}(?:api[_-]?key|secret|token)[A-Za-z0-9_]{0,40}[ \t]{0,8}=[ \t]{0,8}['"]?(?![$<{])[A-Za-z0-9+/_=.-]{20}(?![A-Za-z0-9+/_=.-]{0,60}\()/i;
/** A base64 blob: 80+ base64 characters in a row holding capitals, lower case and digits. Checked run by run. */
function hasBase64Blob(text: string): boolean {
  for (const m of text.matchAll(/[A-Za-z0-9+/]{80,}={0,2}/g)) if (/[A-Z]/.test(m[0]) && /[a-z]/.test(m[0]) && /\d/.test(m[0])) return true;
  return false;
}

/** Whether bytes are not text: a NUL byte, or not valid UTF-8. A heuristic on content, whatever the file is called. */
export function looksBinary(data: Buffer): boolean {
  if (data.includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return false;
  } catch {
    return true;
  }
}
/** YAML and TOML: any password set to something. */
const CONFIG_PASSWORD = /(^|\s)['"]?password['"]?\s*[:=]\s*\S/im;
/** JSON keys that hold a login whatever their value: cookies and browser storage, refresh and id tokens, seeds. */
const LOGIN_KEY = /^(cookies|localstorage|sessionstorage|refresh[_-]?token|access[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key(_id)?|mnemonic|seed[_-]?phrase|otp|totp)$/i;
/** JSON keys whose string value is a secret (a password at any length, others at a token's). */
const PASSWORD_KEY = /(^|[_-])pass(w(or)?d)?$|passw(or)?d$/i;
const SECRET_KEY = /token|secret|passw(or)?d|pass|api[_-]?key|private[_-]?key/i;
/** A key under which any string is a secret ("auth": {"tokens": {"refresh": "…"}}). */
const SECRET_PARENT = /auth|token|secret|credential/i;
const PICTURES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

/** Whether parsed JSON holds a login or a secret: by key, at any depth; a schema's `"password": {"type": …}` is not one. */
function jsonHoldsSecret(v: unknown, underSecret = false): boolean {
  if (Array.isArray(v)) return v.some((x) => jsonHoldsSecret(x, underSecret));
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (o.type === "service_account") return true; // a Google service account key file
  return Object.entries(o).some(([k, x]) => {
    const filled = typeof x === "string" ? x.length > 0 : Array.isArray(x) ? x.length > 0 : !!x && typeof x === "object" && !("type" in (x as object));
    if (LOGIN_KEY.test(k) && filled) return true;
    if (typeof x === "string" && x.length > 0 && !/^[$<{]/.test(x)) {
      if (PASSWORD_KEY.test(k) || underSecret) return true;
      if (SECRET_KEY.test(k) && x.length >= 8) return true;
    }
    return jsonHoldsSecret(x, underSecret || SECRET_PARENT.test(k));
  });
}

function parseJsonish(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(text.replace(/'/g, '"')); // single-quoted, as some tools write it
    } catch {
      return undefined;
    }
  }
}

/** Whether a file's text looks like it holds a secret (pictures aren't read). */
export function holdsSecret(name: string, data: Buffer | string): boolean {
  const ext = extname(name).toLowerCase();
  if (PICTURES.has(ext)) return false;
  if (typeof data !== "string" && looksBinary(data)) return true;
  const text = typeof data === "string" ? data : data.toString("utf8");
  // Line by line; a line past LINE_LIMIT is read in overlapping pieces, so nothing is skipped and the patterns' work
  // stays bounded by the text's size (each character is read about 1.2 times).
  const config = [".yaml", ".yml", ".toml"].includes(ext);
  const piece = (l: string) =>
    SECRET_TEXT.test(l) || SECRET_ASSIGNMENT.test(l) || URL_CREDENTIALS.test(l) || BEARER.test(l) || PASSWORD_ASSIGNMENT.test(l) || LONG_KEY_ASSIGNMENT.test(l) || (config && CONFIG_PASSWORD.test(l));
  for (const line of text.split("\n")) {
    if (line.length <= LINE_LIMIT) {
      if (piece(line)) return true;
      continue;
    }
    for (let i = 0; i < line.length; i += LINE_LIMIT - LINE_OVERLAP) {
      if (piece(line.slice(i, i + LINE_LIMIT))) return true;
      if (i + LINE_LIMIT >= line.length) break;
    }
  }
  if (hasBase64Blob(text)) return true;
  if (ext === ".json") {
    const parsed = parseJsonish(text);
    // Unreadable JSON: its keys are looked at as text.
    return parsed === undefined ? /["'](cookies|refresh[_-]?token|password|passwd|private[_-]?key|client[_-]?secret)["']\s*:\s*["'][^"']+/i.test(text) : jsonHoldsSecret(parsed);
  }
  return false;
}
/** The most of a line the content patterns read. */
const LINE_LIMIT = 2000;
/** How much consecutive pieces of a longer line share, so a token on a boundary is whole in one of them. */
const LINE_OVERLAP = 300;
const SECRET_INSIDE = "looks like it holds a secret";
const NOT_TEXT = "not text (binary content)";

/** Left out without a mention: tooling clutter, not anything of his. */
const quietSkip = (name: string) => name === ".DS_Store" || name === ".git" || name.toLowerCase() === "node_modules";

/**
 * Copies his setup from `source` into `dest` (on), or removes the copies (off). Returns what is there now. Nothing
 * outside `dest`'s own copies is written or removed; a file there that Hecate did not copy is left alone.
 */
export function syncOwnerSetup(x: { source: string; dest: string; on: boolean }): SetupSummary {
  mkdirSync(x.dest, { recursive: true, mode: 0o700 });
  // What is there now is recorded before anything changes (copies older than the history, or a sync that died).
  recordPassages(x.dest);
  const old = readManifest(x.dest);
  const skipped: Skipped[] = [];
  const planned = x.on ? plan(x.source, skipped) : [];
  const files: Manifest["files"] = {};
  for (const p of planned) {
    const out = join(x.dest, p.dest);
    // A copy goes only where Hecate's own copy is or nothing is, and never through a link.
    if (!safeParents(x.dest, p.dest)) continue;
    const there = lstatOrNull(out);
    const st = statSync(p.src);
    // A file the manifest doesn't list is Hecate's own only when it holds exactly what Hecate would write there now
    // (a sync that died between the copy and the manifest): then it is adopted. Anything else is left alone.
    if (there && !old.files[p.dest] && there.isFile() && !readFileSync(out).equals(p.text !== undefined ? Buffer.from(p.text) : readFileSync(p.src))) continue;
    if (there && !there.isFile()) continue;
    const same = p.text !== undefined ? there !== null && readFileSync(out, "utf8") === p.text : there !== null && old.files[p.dest]?.mtimeMs === st.mtimeMs && old.files[p.dest]?.size === st.size;
    if (!same) {
      mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
      // Written beside it and renamed, so the ship gate never reads half a file.
      const tmp = join(x.dest, `.copy-${process.pid}-${Date.now()}.tmp`);
      writeFileSync(tmp, p.text ?? readFileSync(p.src), { flag: "wx", mode: 0o600 });
      renameSync(tmp, out);
    }
    files[p.dest] = { mtimeMs: st.mtimeMs, size: st.size };
  }
  // Copies whose source is gone (or that are switched off) go; empty folders they leave go too.
  // His disk folds case: a copy renamed only in case is the same file as the one just kept, and stays.
  const keptFolded = new Set(Object.keys(files).map((f) => f.toLowerCase()));
  for (const rel of Object.keys(old.files)) {
    if (files[rel] || keptFolded.has(rel.toLowerCase()) || !safeParents(x.dest, rel)) continue;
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
  const tmp = join(x.dest, `${MANIFEST}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ files }, null, 2), { mode: 0o600 });
  renameSync(tmp, join(x.dest, MANIFEST));
  // Every passage ever copied stays refused in a push to a public repo, after an edit or with copying off.
  recordPassages(x.dest);
  return summary;
}

/**
 * What would be copied, and what left out and why, from `source`: the same check the copy makes, writing nothing.
 * Paths and reasons only, never contents. For the app to show before the switch is turned on.
 */
export function previewOwnerSetup(source: string, limitMs = 2000): Pick<SetupSummary, "skipped" | "skills" | "rules" | "claudeMd"> & { files: string[] } {
  const skipped: Skipped[] = [];
  // The hub runs this on its own thread: past the limit the rest of the files are listed as not checked.
  deadline = Date.now() + limitMs;
  let planned: Planned[];
  try {
    planned = plan(source, skipped);
  } finally {
    deadline = Infinity;
  }
  const files = [...new Set(planned.map((p) => p.dest))].sort();
  return {
    files,
    skipped: skipped.slice(0, 200),
    skills: [...new Set(files.filter((f) => /^skills\/[^/]+\/SKILL\.md$/i.test(f)).map((f) => f.split("/")[1]))].sort(),
    rules: files.filter((f) => f.startsWith("rules/") && f.toLowerCase().endsWith(".md")).length,
    claudeMd: files.includes("CLAUDE.md"),
  };
}

/** Asks the hub whether his setup is on, syncs it into `configDir`, and tells the hub what is there. */
export async function refreshOwnerSetup(hub: HubClient, configDir: string): Promise<boolean> {
  const { ownerSetup } = await hub.call<{ ownerSetup: boolean }>("GET", "/v1/setup");
  const summary = syncOwnerSetup({ source: claudeSource(), dest: configDir, on: ownerSetup === true });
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
function plan(source: string, skipped: Skipped[]): Planned[] {
  const out: Planned[] = [];
  let total = 0;
  const add = (p: Planned, size: number) => {
    if (out.length >= MAX_FILES || total + size > MAX_TOTAL_BYTES) return;
    total += size;
    out.push(p);
  };
  // A file that holds a secret is left out whatever its name; listed, by path, so he can see it.
  const md = readSmall(join(source, "CLAUDE.md"));
  if (md && holdsSecret("CLAUDE.md", md.text)) skipped.push({ path: "CLAUDE.md", reason: SECRET_INSIDE });
  else if (md) {
    const imported = new Map<string, Planned>();
    const text = rewriteImports(md.text, join(source, "CLAUDE.md"), source, (abs, rel) => {
      const f = readSmall(abs);
      if (!f) return null;
      if (holdsSecret(abs, f.text) || SECRET_FILE.test(basename(abs))) {
        skipped.push({ path: `imports/${rel}`, reason: SECRET_INSIDE });
        return null;
      }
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
        if (!quietSkip(name)) skipped.push({ path: `${top}/${name}`, reason: "hidden, or named like a secret" });
        continue;
      }
      // The entries he put in his rules and skills folders are his setup, links included (skills are often links to
      // a repo of them). Inside each, a link that leads out of that entry is skipped.
      const entry = join(dir, name);
      const real = realOrNull(entry);
      const est = real ? statOrNull(real) : null;
      if (!real || !est) continue;
      if (est.isFile()) considerFile(real, name, est.size, `${top}/${name}`, add, skipped);
      else if (est.isDirectory()) walk(real, real, `${top}/${name}`, 1, add, skipped);
    }
  }
  return out;
}

/** When a dry run stops reading files (Infinity: never; the real copy always reads them all). */
let deadline = Infinity;

/** A file in his rules or skills: planned for copying, or listed with why not. */
function considerFile(real: string, name: string, size: number, dest: string, add: (p: Planned, size: number) => void, skipped: Skipped[]): void {
  if (Date.now() > deadline) {
    skipped.push({ path: dest, reason: "not checked (time limit)" });
    return;
  }
  const why = size > MAX_FILE_BYTES ? "over 1 MB" : leftOutFor(name);
  if (why) {
    skipped.push({ path: dest, reason: why });
    return;
  }
  let data: Buffer;
  try {
    data = readFileSync(real);
  } catch {
    return;
  }
  if (!PICTURES.has(extname(name).toLowerCase()) && looksBinary(data)) skipped.push({ path: dest, reason: NOT_TEXT });
  else if (holdsSecret(name, data)) skipped.push({ path: dest, reason: SECRET_INSIDE });
  else add({ dest, src: real }, size);
}

function walk(dir: string, root: string, dest: string, depth: number, add: (p: Planned, size: number) => void, skipped: Skipped[]): void {
  if (depth > MAX_DEPTH) return;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (skipName(name)) {
      if (!quietSkip(name)) skipped.push({ path: `${dest}/${name}`, reason: "hidden, or named like a secret" });
      continue;
    }
    const real = realOrNull(join(dir, name));
    if (!real || !within(real, root)) {
      skipped.push({ path: `${dest}/${name}`, reason: "a link out of the skill or rule" });
      continue;
    }
    const st = statOrNull(real);
    if (st?.isDirectory()) walk(real, root, `${dest}/${name}`, depth + 1, add, skipped);
    else if (st?.isFile()) considerFile(real, name, st.size, `${dest}/${name}`, add, skipped);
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
  const data = readFileSync(real);
  return looksBinary(data) ? null : { text: data.toString("utf8"), real };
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
