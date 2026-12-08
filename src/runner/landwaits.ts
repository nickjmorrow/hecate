// What always waits for his OK, whatever his setting "Land files that run on their own" says. By his choice of
// 8 Dec 2026 ("let them land too") the list is EMPTY: with the setting on, every risky file lands once the verifier
// passes, in projects with no check too. The list stays as the one place to turn a kind back on: the runner's hold, the
// hub's own look as a landing begins and the Settings text (GET /v1/landing/settings) all read it, so an entry here
// is the whole change. (What the reviews found that could go here: the files the ship recipe runs, Claude Code and
// agent-instruction files, links, a chat where no check ran.) The Swift `unrun` hold and the Swift marker hold are
// separate decisions and don't read it.
export interface AlwaysWaits {
  id: string;
  /** The line the Settings text shows for it. */
  text: string;
  /** Whether this entry holds the file: its path, Ship's reason for it (riskyChanges) and its git mode. */
  file: (path: string, why: string, mode: string | null) => boolean;
}

/** Empty by his choice. An entry, for example `{ id: "recipe", text: "files its ship recipe runs", file: (_p, why) => why === WHY_RECIPE }` (WHY_RECIPE is in ship.ts), brings a kind back. */
export const ALWAYS_WAITS: readonly AlwaysWaits[] = [];

/** The lines of the Settings text: nothing while nothing always waits. */
export const alwaysWaitsText = (): string[] => ALWAYS_WAITS.map((e) => e.text);

/** Whether this file waits for his OK whatever the setting says. */
export const fileAlwaysWaits = (w: { file: string; why: string; mode?: string | null }): boolean => ALWAYS_WAITS.some((e) => e.file(w.file, w.why, w.mode ?? null));

/**
 * Whether a risky file lands without his OK: his setting is "auto", the commit has no part of its check left out (an
 * `unrun` commit waits for his OK of it, and then its files wait for their own), and the file isn't on the list. Whether
 * a check ran is recorded and named in the landing's note, but isn't a condition.
 */
export function landsAutomatically(job: { riskyAuto: boolean; unrun: string | null }, w: { file: string; why: string; mode?: string | null }): boolean {
  return job.riskyAuto && job.unrun === null && !fileAlwaysWaits(w);
}

/** Characters a name could hide behind: invisible or look-alike blanks. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u115F\u1160\u3164\uFFA0\u2800]/u;

/** A file name or reason as shown in a line of text: control and format characters and line breaks written out, and cut at `max`. */
export function plain(s: string, max: number): string {
  // By code point: a character that can't be seen (control, format, line breaks, default-ignorable ones such as the
  // Hangul fillers and the blank Braille cell, spaces other than " ") is written out as an escape, a literal backslash
  // as two (so a name can't imitate an escape), and a cut never lands inside a surrogate pair.
  const out = Array.from(s, (ch) => {
    if (ch === "\\") return "\\\\";
    if (ch === " " || !HIDDEN.test(ch)) return ch;
    const cp = ch.codePointAt(0)!;
    return `\\u${cp > 0xffff ? `{${cp.toString(16)}}` : cp.toString(16).padStart(4, "0")}`;
  });
  if (out.reduce((n, p) => n + p.length, 0) <= max) return out.join("");
  let len = 0;
  const kept: string[] = [];
  for (const p of out) {
    if (len + p.length > max - 1) break;
    kept.push(p);
    len += p.length;
  }
  return `${kept.join("")}…`;
}
