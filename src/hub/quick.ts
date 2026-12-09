// The quick path for a small edit, and the one rule that keeps it safe: whether a quick edit gets the light check is
// decided here, by the hub, from the files the diff really touched (as the runner read them from git after the worker
// ran), never from what the orchestrator asked for. Anything that can run, or that agents and git obey, takes the full
// verifier and the normal handling of files that run on their own.
//
// One list, not two: "what runs" is Ship's own classifier (riskyChanges, src/runner/ship.ts), given the ship recipe and
// also the project's check command and the brief's acceptance command, so a file those run counts too. It already
// covers scripts and executables, hooks, CI, build settings, package manifests and lockfiles, tool versions, .claude/,
// CLAUDE.md and AGENTS.md. Two things it does not name are added here (PROTECTED below): git's own folder and Hecate's,
// and the files that usually hold a secret (Ship's own sensitiveName). src/shared/risky.ts is not used or changed.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { recipeFiles, riskyChanges, type RiskyFile } from "../runner/ship.ts";
import { sensitiveName } from "../runner/ship-rules.ts";
import { recipe } from "./ship.ts";
import type { Store } from "./db.ts";
import type { Task } from "../shared/types.ts";

/** What a quick edit may spend, how many files it may name, and how many diff lines keep it on the light check. */
export const QUICK_BUDGET_USD = 0.5;
export const QUICK_MAX_FILES = 2;
export const QUICK_MAX_DIFF_LINES = 20;

/** Paths no quick edit may touch, whatever runs them: git's folder, Hecate's folder, agent settings and rules. Not case-sensitive (his disk isn't). */
const PROTECTED: [RegExp, string][] = [
  [/^\.git(?:\/|$)/i, "git's own folder"],
  [/(?:^|\/)\.git(?:\/|$)/i, "a git folder"],
  [/^\.hecate(?:\/|$)/i, "Hecate's own folder"],
  [/(?:^|\/)\.claude(?:\/|$)/i, "Claude Code's settings and agents"],
  [/(?:^|\/)(?:CLAUDE(?:\.local)?\.md|AGENTS\.md)$/i, "instructions every agent session reads"],
  [/(?:^|\/)\.env(?:\.[^/]*)?$/i, "a file that usually holds a secret"],
];

/** The only kinds of file a quick edit may change: plain source and docs. Anything else is the full verifier (unknown is full). */
const QUICK_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".swift", ".py", ".go", ".rs", ".rb", ".java", ".kt", ".md", ".txt", ".css", ".scss", ".html", ".json"]);

/**
 * The allowlist, fail closed: why this file can't be a quick edit, or null when it is plain source or docs. Every rule must
 * pass: no hidden path component; an extension on the list; not a file that configures a tool or is read as setup
 * (*.config.*, *rc, *rc.*, *.setup.*, conftest.py, setup.py, __init__.py at the root); not an agent's instructions
 * (CLAUDE*, AGENTS*, GEMINI*, *.mdc, copilot-instructions*); and not a .json at the project root.
 */
export function notPlainSource(file: string): string | null {
  const parts = file.split("/");
  if (parts.some((p) => p.startsWith("."))) return "a hidden file or inside a hidden folder";
  const base = parts[parts.length - 1].toLowerCase();
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot) : "";
  if (!QUICK_EXTENSIONS.has(ext)) return "not plain source or docs (its kind is not on the quick path's list)";
  if (/\.config\./.test(base) || /rc$/.test(base) || /rc\./.test(base) || /\.setup\./.test(base)) return "a file that configures or sets up a tool";
  if (base === "conftest.py" || base === "setup.py" || (base === "__init__.py" && parts.length === 1)) return "a file Python runs as setup";
  if (/^(claude|agents|gemini)/.test(base) || base.endsWith(".mdc") || base.startsWith("copilot-instructions")) return "instructions an agent reads";
  if (ext === ".json" && parts.length === 1) return "a json file at the project root";
  return null;
}

/** A plain file path inside the project: no globs, no folders, no `..`, no absolute path, no control characters. */
export function literalPath(f: string): boolean {
  if (!f || f.length > 300 || f.startsWith("/") || f.endsWith("/") || /[*?[\]{}!\\\0-\x1f]/.test(f)) return false;
  if (/^[A-Za-z]:/.test(f)) return false;
  return f.split("/").every((part) => part !== "" && part !== ".." && part !== ".");
}

/**
 * The files among these that no quick edit may change, each with why. `extraCommands`: the project's check and the
 * brief's acceptance command, whose files count as run (the ship recipe's own are always included).
 */
export function protectedFiles(store: Store, projectId: string, files: string[], extraCommands: string[] = []): RiskyFile[] {
  const project = store.place(projectId);
  if (!project) return files.map((file) => ({ file, why: "in a project the hub can't find" }));
  const r = recipe(store, projectId);
  const out = new Map<string, string>();
  for (const f of files) {
    const hit = PROTECTED.find(([re]) => re.test(f));
    const plain = notPlainSource(f);
    if (hit) out.set(f, hit[1]);
    else if (plain) out.set(f, plain);
    else if (sensitiveName(f)) out.set(f, "a file name that usually holds a secret");
  }
  // What Ship's classifier calls risky, including the files the recipe runs (and a test, which the check runs as him).
  for (const w of riskyChanges(project.path, r.steps, r.privacyCheck, files)) if (!out.has(w.file)) out.set(w.file, w.why);
  // Files the project's check or the acceptance command runs.
  const commands = [project.checkCommand, ...extraCommands].filter((c): c is string => !!c);
  if (commands.length) {
    const runs = recipeFiles(project.path, commands).map((p) => p.toLowerCase());
    for (const f of files) {
      const low = f.toLowerCase();
      if (!out.has(f) && runs.some((p) => low === p || low.startsWith(p + "/"))) out.set(f, "the project's check or the acceptance command runs it");
    }
  }
  // A link (it can lead anywhere) is never a quick edit.
  for (const f of files) {
    if (out.has(f)) continue;
    try {
      if (lstatSync(join(project.path, f), { throwIfNoEntry: false })?.isSymbolicLink()) out.set(f, "a symlink");
    } catch {
      // not there: a new file
    }
  }
  return [...out].map(([file, why]) => ({ file, why }));
}

/**
 * Whether a finished quick edit may be judged by the light verifier: it must have changed something, only the files it
 * was given (exactly those literal paths), in at most QUICK_MAX_DIFF_LINES lines, and none of them protected. Anything
 * else is judged by the full verifier, as any task is. Pure apart from reading the project's recipe.
 */
export function quickCheckFor(store: Store, task: Task, files: string[], changedLines: number | null, unseen: string[] | null): { light: boolean; reason: string } {
  try {
    return quickCheck(store, task, files, changedLines, unseen);
  } catch (e) {
    // Fail closed: anything that can't be decided is the full verifier.
    return { light: false, reason: `it could not be judged eligible (${e instanceof Error ? e.message : String(e)})` };
  }
}

function quickCheck(store: Store, task: Task, files: string[], changedLines: number | null, unseen: string[] | null): { light: boolean; reason: string } {
  const spec = task.spec;
  if (!spec?.quick) return { light: false, reason: "not a quick edit" };
  if (!files.length) return { light: false, reason: "no changed files were reported" };
  if (unseen === null) return { light: false, reason: "what changed outside git's view (ignored files, .git/, files a check made) could not be read" };
  if (unseen.length) return { light: false, reason: `${unseen[0]} changed outside git's view of the task's changes (an ignored file, .git/, or a file a check made)` };
  if (!files.every(literalPath)) return { light: false, reason: "a changed file is not a plain path in the project" };
  const owned = new Set(spec.owns.map((o) => o.toLowerCase()));
  const outside = files.filter((f) => !owned.has(f.toLowerCase()));
  if (outside.length) return { light: false, reason: `it changed files it was not given (${outside.slice(0, 3).join(", ")})` };
  const guarded = protectedFiles(store, task.projectId, files, [spec.acceptance]);
  if (guarded.length) return { light: false, reason: `${guarded[0].file} is ${guarded[0].why}` };
  if (changedLines === null) return { light: false, reason: "the size of the diff is not known" };
  if (changedLines > QUICK_MAX_DIFF_LINES) return { light: false, reason: `the diff is ${changedLines} lines (over ${QUICK_MAX_DIFF_LINES})` };
  return { light: true, reason: "a small diff in the files it was given" };
}
