// His own setup as the ship gate reads it: the files Hecate copied into the workers' config folder (his CLAUDE.md, the
// files it imports, his rules and his skills; src/runner/setup-sync.ts), turned into what a push to a public repo must
// never hold. Two kinds of passage: any run of RUN_WORDS words in a row from any copied file, and any whole line of
// SHORT_MIN_WORDS or more words from his CLAUDE.md, imports and rules (his notes are often short lines). Words are
// compared lower-cased, with every run of characters that aren't letters or digits read as one space, so case,
// spacing, punctuation and line wrapping don't hide one. A paraphrase, or a line shorter than both, is not caught.
//
// Only the files the copy's manifest names are read, each opened without following a link, inside the copy folder.
// Anything that can't be read that way throws: the caller refuses the push (fails closed). No copy folder, or no
// manifest, means nothing was copied.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Hit } from "./ship-rules.ts";
import { MANIFEST } from "./setup-sync.ts";

/** What the ship scan looks for: word runs from any copied file, and whole short lines from his own notes. */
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
/** Copied files that are pictures: nothing to read. */
const PICTURES = /\.(png|jpe?g|gif|webp)$/i;
/** More than this in one file, or in all of them, is not read: it refuses. */
const FILE_LIMIT = 4 << 20;
const TOTAL_LIMIT = 64 << 20;

/** The words of a text, as compared. */
export function words(text: string): string[] {
  const t = text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return t ? t.split(" ") : [];
}

/** A manifest path that stays inside the folder: plain parts, no `.` or `..`, not absolute. */
const plain = (rel: string) => rel.length > 0 && !rel.startsWith("/") && rel.split("/").every((p) => p !== "" && p !== "." && p !== ".." && !p.includes("\\") && !p.includes("\0"));

/** One copied file's text: every folder on the way a real folder, the file a real file, opened without following a link. */
function readCopied(dir: string, rel: string): string {
  if (!plain(rel)) throw new Error(`the copy's manifest names an odd path (${rel.length} characters)`);
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    if (!lstatSync(join(dir, ...parts.slice(0, i))).isDirectory()) throw new Error("a folder in the copy is not a folder");
  }
  const fd = openSync(join(dir, rel), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("a copied file is not a file");
    if (st.size > FILE_LIMIT) throw new Error("a copied file is too large to check");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * The passages in the copy folder `dir`, or null when nothing was copied there (no folder or no manifest). Throws when
 * anything the manifest names can't be read as a plain file inside it.
 */
export function loadOwnerPassages(dir: string): OwnerPassages | null {
  let raw: string;
  try {
    raw = readCopied(dir, MANIFEST);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const files = (JSON.parse(raw) as { files?: unknown }).files;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error("the copy's manifest is not a list of files");
  const out: OwnerPassages = { runs: new Set(), lines: new Set() };
  let total = 0;
  for (const rel of Object.keys(files)) {
    if (PICTURES.test(rel)) continue;
    const text = readCopied(dir, rel);
    total += text.length;
    if (total > TOTAL_LIMIT) throw new Error("the copied setup is too large to check");
    const notes = !rel.startsWith("skills/");
    for (const line of text.split("\n")) {
      const w = words(line);
      for (let i = 0; i + RUN_WORDS <= w.length; i++) out.runs.add(w.slice(i, i + RUN_WORDS).join(" "));
      const whole = w.join(" ");
      if (notes && w.length >= SHORT_MIN_WORDS && w.length < RUN_WORDS && whole.length >= SHORT_MIN_CHARS) out.lines.add(whole);
    }
  }
  return out;
}

/** At most one hit per text: the first passage of his found in it. */
export function ownerHits(text: string, where: string, owner: OwnerPassages): Hit[] {
  const w = words(text);
  const whole = w.join(" ");
  let found = w.length < RUN_WORDS && owner.lines.has(whole);
  for (let i = 0; !found && i + RUN_WORDS <= w.length; i++) found = owner.runs.has(w.slice(i, i + RUN_WORDS).join(" "));
  // A line holding a whole short line of his among other words.
  if (!found && owner.lines.size && w.length >= RUN_WORDS) {
    for (let k = SHORT_MIN_WORDS; !found && k < RUN_WORDS; k++) for (let i = 0; !found && i + k <= w.length; i++) found = owner.lines.has(w.slice(i, i + k).join(" "));
  }
  return found ? [{ where, rule: OWNER_RULE, masked: "not shown" }] : [];
}
