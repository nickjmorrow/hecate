// What changed between two versions of Hecate, in plain words, and the record of each reload. The supervisor
// (src/supervisor.ts) and the Mac app report a reload or a rollback here; the hub writes the note from the commits
// between the two versions, keeping only those that touched the part that moved (src/ and bin/ for the hub and
// runner, app/ for the Mac app), and leaving out any already told in an earlier note.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Store } from "./db.ts";

export type Part = "hub" | "app";
export type Outcome = "updated" | "rolled_back" | "needs_restart";

export interface UpdateNote {
  id: string;
  part: Part;
  from: string | null;
  to: string;
  outcome: Outcome;
  title: string;
  items: string[];
  more: number;
  at: string;
  seen: boolean;
}

/** How many changes a note keeps (the app shows three and folds the rest); any beyond are counted. */
const ITEMS = 12;
/** How long one change's line may be. */
const LINE = 140;
const PATHS: Record<Part, string[]> = { hub: ["src/", "bin/", "package.json"], app: ["app/"] };

/** Whether automatic reload is on (the default). */
export function autoReload(store: Store): boolean {
  return store.setting("autoReload") !== "0";
}

export function setAutoReload(store: Store, on: boolean): void {
  store.setSetting("autoReload", on ? "1" : "0");
}

interface Commit {
  sha: string;
  subject: string;
  files: string[];
}

/** The commits after `from` up to `to` (oldest first), with the files each touched; none when git can't say. */
export function commitsBetween(repo: string, from: string | null, to: string): Commit[] {
  const range = from ? [`${from}..${to}`] : ["-1", to];
  let out: string;
  try {
    out = execFileSync("git", ["-C", repo, "log", "--no-merges", "--reverse", "--name-only", "--format=%x1e%H%x1f%s", ...range], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return [];
  }
  return out
    .split("\x1e")
    .filter((c) => c.trim())
    .map((c) => {
      const [head, ...rest] = c.split("\n");
      const [sha, subject] = head.split("\x1f");
      return { sha, subject: subject ?? "", files: rest.map((f) => f.trim()).filter(Boolean) };
    });
}

/**
 * One change in plain words: the commit's own headline (the words before its first colon, when that is a short name)
 * and its first sentence, without the parenthetical detail.
 */
export function plain(subject: string): string {
  let s = subject.replace(/\s*\([^()]*\)/g, "").replace(/\s+/g, " ").trim();
  const first = s.match(/^(.*?[.;])(\s|$)/);
  if (first) s = first[1].replace(/[.;]$/, "");
  if (s.length > LINE) s = s.slice(0, LINE - 1).replace(/\s+\S*$/, "") + "…";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The commit shas already told in earlier notes, so a change is never told twice (the hub's and the app's). */
function told(store: Store, part: Part): Set<string> {
  return new Set(JSON.parse(store.setting(`updatesTold.${part}`) ?? "[]") as string[]);
}

function remember(store: Store, part: Part, shas: string[]): void {
  const all = [...told(store, part), ...shas].slice(-500);
  store.setSetting(`updatesTold.${part}`, JSON.stringify(all));
}

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : "unknown");

/** Writes the note for a reload, a rollback or a version that needs a restart by hand, and returns it. */
export function recordUpdate(store: Store, repo: string, x: { part: Part; from: string | null; to: string; outcome: Outcome; reason?: string | null }): UpdateNote {
  const who = x.part === "hub" ? "Hecate" : "The Mac app";
  let title: string;
  let lines: string[] = [];
  if (x.outcome === "rolled_back") {
    title = `${who} went back to the version it had before`;
    const why = x.reason?.trim() ? ` (${x.reason.trim().slice(0, 200)})` : "";
    lines = [`The new version (${short(x.to)}) did not start properly${why}. Nothing was lost; it tries it once more later, and moves on when a newer version arrives.`];
  } else if (x.outcome === "needs_restart") {
    title = `A new version of ${x.part === "hub" ? "Hecate" : "the Mac app"} needs a restart by hand`;
    lines = [x.reason?.trim() || "It can't load on its own."];
  } else {
    const before = told(store, x.part);
    const commits = commitsBetween(repo, x.from, x.to).filter((c) => !before.has(c.sha) && c.files.some((f) => PATHS[x.part].some((p) => f.startsWith(p))));
    remember(store, x.part, commits.map((c) => c.sha));
    title = x.part === "hub" ? "Hecate updated" : "The Mac app updated";
    lines = commits.map((c) => plain(c.subject)).filter(Boolean);
    if (!lines.length) lines = ["Small fixes behind the scenes."];
  }
  const items = lines.slice(0, ITEMS);
  const note: UpdateNote = { id: randomUUID(), part: x.part, from: x.from, to: x.to, outcome: x.outcome, title, items, more: lines.length - items.length, at: new Date().toISOString(), seen: false };
  store.addUpdate(note);
  return note;
}
