// His own setup as the ship gate reads it: the files Hecate copied into the workers' config folder (his CLAUDE.md, the
// files it imports, his rules and his skills; src/runner/setup-sync.ts), turned into what a push to a public repo must
// never hold. Two kinds of passage: any run of RUN_WORDS words in a row from any copied file (across its line breaks),
// and any whole line of SHORT_MIN_WORDS or more words from his CLAUDE.md, imports and rules (his notes are often short
// lines). Words are compared lower-cased, with characters that draw nothing (soft hyphens, zero-width spaces) taken
// out and every other run of characters that aren't letters, marks or digits read as one space, so case, spacing,
// punctuation and line wrapping don't hide one. A paraphrase, a re-encoding, or a line shorter than both is not caught.
//
// Only hashes of passages are kept. Every passage ever copied is also kept in a history beside the copy, so one he
// later edits out, or that was copied before he turned copying off, is still refused in a commit made while it was
// there. Only the files the copy's manifest names are read, each opened without following a link; a file in the copy's
// folders that the manifest doesn't name, a manifest or history that can't be read, or anything else odd throws, and
// the caller refuses the push (fails closed). No copy, no manifest and no history means nothing was ever copied.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hit } from "./ship-rules.ts";
import { MANIFEST } from "./setup-sync.ts";

/** What the ship scan looks for, as hashes: word runs from any copied file, and whole short lines from his own notes. */
export interface OwnerPassages {
  runs: Set<string>;
  lines: Set<string>;
}

/** The refusal's name. It never quotes the passage. */
export const OWNER_RULE = "a passage from his own setup (his rules, skills or notes, copied to workers)";
/** Words in a row that count as a passage. Fewer matched ordinary text in Hecate's own repo (measured on his setup). */
export const RUN_WORDS = 8;
/** A whole line from his CLAUDE.md, imports or rules counts from this many words (and SHORT_MIN_CHARS characters). */
const SHORT_MIN_WORDS = 4;
const SHORT_MIN_CHARS = 20;
/** The history of every passage copied, beside the copy (not one of its folders). */
export const HISTORY = ".hecate-owner-passages";
/** The copy's own places: a file in them the manifest doesn't name fails closed. */
const COPY_PLACES = ["CLAUDE.md", "rules", "skills", "imports"];
/** Copied files that are pictures: nothing to read. */
const PICTURES = /\.(png|jpe?g|gif|webp)$/i;
/** More than this in one file, or in all of them, or entries in the copy's folders, is not read: it refuses. */
const FILE_LIMIT = 4 << 20;
const TOTAL_LIMIT = 64 << 20; // above the sync's own 50 MB, so a setup the sync copies is always readable here
const ENTRY_LIMIT = 20_000;
/** The history only grows (25 bytes a passage): it has its own, much larger limit, checked before it is written. */
const HISTORY_LIMIT = 256 << 20;

/** The words of a text, as compared. */
export function words(text: string): string[] {
  const t = text
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
  return t ? t.split(" ") : [];
}

const hash = (s: string) => createHash("sha256").update(s).digest("base64").slice(0, 22);
const run = (w: string[], i: number, k: number) => hash(w.slice(i, i + k).join(" "));

/** A manifest path that stays inside the folder: plain parts, no `.` or `..`, not absolute. */
const plain = (rel: string) => rel.length > 0 && !rel.startsWith("/") && rel.split("/").every((p) => p !== "" && p !== "." && p !== ".." && !p.includes("\\") && !p.includes("\0"));

/** One file's text: every folder on the way a real folder, the file a real file, opened without following a link. */
function readPlain(dir: string, rel: string, limit = FILE_LIMIT): string {
  if (!plain(rel)) throw new Error(`the copy's manifest names an odd path (${rel.length} characters)`);
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    if (!lstatSync(join(dir, ...parts.slice(0, i))).isDirectory()) throw new Error("a folder in the copy is not a folder");
  }
  const fd = openSync(join(dir, rel), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("a copied file is not a file");
    if (st.size > limit) throw new Error(`${rel === HISTORY ? "the history" : "a copied file"} is too large to check`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** A file's text, or null when it isn't there; any other error throws. */
function readIfThere(dir: string, rel: string, limit = FILE_LIMIT): string | null {
  try {
    return readPlain(dir, rel, limit);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Every entry in the copy's own places, as paths relative to `dir` (links and folders included, never followed). */
function copyEntries(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    if (out.length > ENTRY_LIMIT) throw new Error("the copy holds too many files to check");
    let st;
    try {
      st = lstatSync(join(dir, rel));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
    // Finder's folder notes are nothing of his.
    if (!st.isDirectory()) return void (rel.endsWith("/.DS_Store") && st.isFile() ? undefined : out.push(rel));
    for (const name of readdirSync(join(dir, rel))) walk(`${rel}/${name}`);
  };
  for (const p of COPY_PLACES) walk(p);
  return out;
}

/** The passages in one copied file's text. */
function addText(out: OwnerPassages, text: string, notes: boolean): void {
  const all = words(text);
  for (let i = 0; i + RUN_WORDS <= all.length; i++) out.runs.add(run(all, i, RUN_WORDS));
  if (!notes) return;
  for (const line of text.split("\n")) {
    const w = words(line);
    if (w.length >= SHORT_MIN_WORDS && w.length < RUN_WORDS && w.join(" ").length >= SHORT_MIN_CHARS) out.lines.add(hash(w.join(" ")));
  }
}

/** The passages of what is in the copy now, or null when nothing is. Throws on anything it can't read or account for. */
function currentCopy(dir: string, strict = true): OwnerPassages | null {
  let raw: string | null;
  let listed: unknown;
  try {
    raw = readIfThere(dir, MANIFEST);
    listed = raw === null ? {} : (JSON.parse(raw) as { files?: unknown }).files;
    if (!listed || typeof listed !== "object" || Array.isArray(listed)) throw new Error("the copy's manifest is not a list of files");
  } catch (e) {
    // Recording takes what it can: the sync that follows writes a good manifest.
    if (strict) throw e;
    return null;
  }
  const names = new Set(Object.keys(listed));
  // A lost, cut or stale manifest must not leave copies unchecked.
  // Compared case-folded, as his disk compares names (a folder renamed only in case keeps its old spelling there).
  const folded = new Set([...names].map((n) => n.toLowerCase()));
  const unlisted = copyEntries(dir).filter((e) => !folded.has(e.toLowerCase()));
  if (strict && unlisted.length) throw new Error(`the copy holds files its manifest doesn't name (${unlisted.slice(0, 5).join(", ")}${unlisted.length > 5 ? ` and ${unlisted.length - 5} more` : ""}); the next sync adopts its own, others must be moved out`);
  if (raw === null) return null;
  const out: OwnerPassages = { runs: new Set(), lines: new Set() };
  let total = 0;
  for (const rel of names) {
    if (PICTURES.test(rel)) continue;
    let text: string;
    try {
      text = readPlain(dir, rel);
    } catch (e) {
      if (strict) throw e;
      continue; // recording: a file it can't read has nothing to add
    }
    total += text.length;
    if (total > TOTAL_LIMIT) throw new Error("the copied setup is too large to check");
    addText(out, text, !rel.startsWith("skills/"));
  }
  return out;
}

function readHistory(dir: string, strict = true): OwnerPassages | null {
  let raw: string | null;
  try {
    raw = readIfThere(dir, HISTORY, HISTORY_LIMIT);
  } catch (e) {
    if (strict) throw e;
    return null;
  }
  if (raw === null) return null;
  const out: OwnerPassages = { runs: new Set(), lines: new Set() };
  for (const l of raw.split("\n")) {
    if (!l) continue;
    if (!/^[rl]:[A-Za-z0-9+/]{22}$/.test(l)) {
      // The gate refuses on a damaged history; recording keeps its good lines and writes it whole again.
      if (strict) throw new Error("the history of his copied setup is damaged");
      continue;
    }
    (l[0] === "r" ? out.runs : out.lines).add(l.slice(2));
  }
  return out;
}

/**
 * What a push to a public repo must not hold: the passages of the copy in `dir` now, and every one copied there
 * before. Null when nothing was ever copied. Throws when any of it can't be read (the caller refuses).
 */
export function loadOwnerPassages(dir: string, strict = true): OwnerPassages | null {
  const now = currentCopy(dir, strict);
  const before = readHistory(dir, strict);
  if (!now && !before) return null;
  const out: OwnerPassages = { runs: new Set(before?.runs), lines: new Set(before?.lines) };
  for (const h of now?.runs ?? []) out.runs.add(h);
  for (const h of now?.lines ?? []) out.lines.add(h);
  return out;
}

/**
 * Adds what the copy in `dir` holds now to the history (after each sync). Written to a temp file and renamed, so a
 * reader never sees half of it. Throws when it can't (the sync fails, and the session runs without his setup).
 */
export function recordPassages(dir: string): void {
  // The history as it is. One that can't be read throws, so the sync changes no copy and writes nothing: the history never
  // shrinks (the gate refuses until it can be read). One with damaged lines is kept aside whole before it is rewritten.
  // Throws through to the sync, which then changes nothing: no copy comes or goes unrecorded.
  const raw = readIfThere(dir, HISTORY, HISTORY_LIMIT);
  const lines = raw === null ? [] : raw.split("\n").filter(Boolean);
  const good = lines.filter((l) => /^[rl]:[A-Za-z0-9+/]{22}$/.test(l));
  // A file in the copy's folders that Hecate didn't put there is left for the gate to refuse on, not recorded.
  const now = currentCopy(dir, false);
  if (!now && raw === null) return;
  if (good.length < lines.length) writeFileSync(join(dir, `${HISTORY}.damaged-${Date.now()}`), raw!, { flag: "wx", mode: 0o600 });
  const all = new Set(good);
  for (const h of now?.runs ?? []) all.add(`r:${h}`);
  for (const h of now?.lines ?? []) all.add(`l:${h}`);
  const text = [...all].join("\n") + "\n";
  if (text.length > HISTORY_LIMIT) throw new Error("the history of his copied setup would be too large to check");
  const tmp = join(dir, `${HISTORY}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
  renameSync(tmp, join(dir, HISTORY));
}

/** Whether these words hold a passage: a run, a whole short line, or (in a longer line) a short line among its words. */
export function holdsPassage(w: string[], owner: OwnerPassages): boolean {
  for (let i = 0; i + RUN_WORDS <= w.length; i++) if (owner.runs.has(run(w, i, RUN_WORDS))) return true;
  if (!owner.lines.size) return false;
  for (let k = SHORT_MIN_WORDS; k < RUN_WORDS; k++) for (let i = 0; i + k <= w.length; i++) if (owner.lines.has(run(w, i, k))) return true;
  return false;
}

/** At most one hit for a text (its words read straight through its line breaks). Never quotes it. */
export function ownerHits(text: string, where: string, owner: OwnerPassages): Hit[] {
  return holdsPassage(words(text), owner) ? [{ where, rule: OWNER_RULE, masked: "not shown" }] : [];
}
