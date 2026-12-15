// npm run test:related [-- --list] [-- --deep] [file ...]
// Runs only the test files related to the changed files, for quick turns while iterating. The full `npm test` still
// runs once before a push, and CI runs all of it.
//
// Changed files: the ones named, else everything that differs from where this branch left origin/main (commits,
// staged, unstaged and untracked). A test file is related to a file it imports (statically or with import()) or names
// in a string (a script it runs, the README it reads), checked against the files in the repository; with --deep, also
// to every file it reaches through other files. A changed test file runs itself. A change to what every test loads
// (package.json, the lockfile, tsconfig.json, test/preload.ts) runs the whole suite. A changed file no test reaches
// directly is named and its test files found by --deep run instead, so a gap is visible rather than silently green.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const named = args.filter((a) => !a.startsWith("--"));
// Nearly every test reaches the hub's core through test/helpers.ts, so by default only the tests that import or name a
// changed file themselves run; --deep runs every test that reaches it by any path.
const maxHops = args.includes("--deep") ? Infinity : 1;
const EVERYTHING = new Set(["package.json", "package-lock.json", "tsconfig.json", "test/preload.ts"]);

const git = (...a: string[]) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
function changedFiles(): string[] {
  let base = "";
  for (const ref of ["origin/main", "main"]) {
    try {
      base = git("merge-base", "HEAD", ref).trim();
      break;
    } catch {
      /* try the next */
    }
  }
  const out = new Set<string>();
  const add = (s: string) => s.split("\n").filter(Boolean).forEach((f) => out.add(f));
  if (base) add(git("diff", "--name-only", base));
  add(git("diff", "--name-only", "HEAD"));
  add(git("ls-files", "--others", "--exclude-standard"));
  return [...out];
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts")) acc.push(p);
  }
  return acc;
}

// What each source file points at: the modules it imports, and the repository files it names in any string.
const testDir = join(root, "test") + "/";
const edges = new Map<string, { imports: Set<string>; named: Set<string> }>();
function targets(file: string) {
  const known = edges.get(file);
  if (known) return known;
  const found = { imports: new Set<string>(), named: new Set<string>() };
  edges.set(file, found);
  const text = readFileSync(file, "utf8");
  const inRepo = (p: string) => p.startsWith(root + "/") && !p.includes("/node_modules/") && existsSync(p);
  const isFile = (p: string) => inRepo(p) && statSync(p).isFile();
  // A folder it names (join(here, "..", "checks-user")) stands for every file in it, except the big top-level ones.
  const isFolder = (p: string) => inRepo(p) && statSync(p).isDirectory() && !["src", "test", "app", "docs", "bench", "design"].includes(relative(root, p));
  for (const m of text.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
    const p = resolve(dirname(file), m[1]);
    if (isFile(p)) found.imports.add(p);
  }
  for (const m of text.matchAll(/["'`]([^"'`\s${}]+)["'`]/g)) {
    const lit = m[1];
    if (lit.startsWith("node:") || lit.length < 3 || !/[./]/.test(lit)) continue;
    for (const p of /^\.\.?\//.test(lit) ? [resolve(dirname(file), lit)] : [resolve(root, lit), resolve(dirname(file), lit)]) if (isFile(p)) found.named.add(p);
  }
  for (const m of text.matchAll(/["'`]([A-Za-z0-9_.-]+)["'`]/g)) {
    const p = resolve(root, m[1]);
    if (m[1] !== "." && m[1] !== ".." && isFolder(p)) found.named.add(p + "/");
  }
  return found;
}
/**
 * Every file a test reaches, with the fewest steps it takes (1: the test imports or names it itself). Files in test/
 * count what they name (a script a test runs); the app's own files count only what they import, since the app names
 * many of its files as data (the lists of files that run).
 */
// A suite split across several test files (test/landing-suite.ts, run by test/landing-<k>.test.ts through
// test/landing-parts.ts) counts as those test files themselves: reaching it costs no step.
const partOfTest = (f: string) => f.startsWith(testDir) && /-(suite|parts)\.ts$/.test(f);
function reach(test: string): Map<string, number> {
  const hops = new Map<string, number>([[test, 0]]);
  const todo = [test];
  while (todo.length) {
    const f = todo.shift()!;
    const from = hops.get(f)!;
    for (const t of f.startsWith(testDir) ? [...targets(f).imports, ...targets(f).named] : targets(f).imports) {
      const d = from + (partOfTest(t) ? 0 : 1);
      if ((hops.get(t) ?? Infinity) <= d) continue;
      hops.set(t, d);
      if (t.endsWith(".ts")) todo.push(t);
    }
  }
  return hops;
}

const tests = walk(join(root, "test")).filter((f) => f.endsWith(".test.ts")).sort();
const changed = (named.length ? named.map((f) => relative(root, resolve(f))) : changedFiles());
const everything = changed.filter((f) => EVERYTHING.has(f));
let picked: string[];
const unreached: string[] = [];
if (everything.length) {
  console.log(`Changed ${everything.join(", ")}: every test loads it, so the whole suite runs.`);
  picked = tests;
} else {
  const reaches = new Map(tests.map((t) => [t, reach(t)]));
  const set = new Set<string>();
  for (const f of changed) {
    const abs = join(root, f);
    const keys = [abs, ...abs.split("/").slice(1, -1).map((_, i, a) => "/" + a.slice(0, i + 1).join("/") + "/")];
    const within = (n: number) => tests.filter((t) => keys.some((k) => reaches.get(t)!.has(k) && reaches.get(t)!.get(k)! <= n));
    let hit = within(maxHops);
    if (!hit.length && !f.startsWith("app/")) {
      // Nothing names it directly: the tests that reach it by any path, else those whose files name its folder and
      // name (join("checks-user", "setup")).
      hit = within(Infinity);
      if (!hit.length) {
        const parts = f.split("/");
        const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pattern = new RegExp(parts.length > 1 ? `["'\`]${esc(parts.at(-2)!)}["'\`]\\s*,\\s*["'\`]${esc(parts.at(-1)!)}["'\`]|${esc(f)}` : esc(f));
        const said = (t: string) => [...reaches.get(t)!.keys()].filter((p) => p.endsWith(".ts") && p.startsWith(testDir)).some((p) => pattern.test(readFileSync(p, "utf8")));
        hit = tests.filter(said);
      }
      unreached.push(hit.length ? `${f} (by ${hit.length} test files through other files or by name)` : f);
    }
    hit.forEach((t) => set.add(t));
  }
  picked = tests.filter((t) => set.has(t));
}

const rel = picked.map((t) => relative(root, t));
if (unreached.length) console.log(`No test file names directly: ${unreached.join(", ")}`);
if (!rel.length) {
  console.log(changed.length ? "No test file reaches the changed files." : "Nothing changed.");
  process.exit(0);
}
console.log(`${rel.length} of ${tests.length} test files:\n  ${rel.join("\n  ")}`);
if (listOnly) process.exit(0);
const jobs = Math.max(1, Math.min(availableParallelism(), 8));
const r = spawnSync(process.execPath, ["--import", "./test/preload.ts", "--test", `--test-concurrency=${jobs}`, ...rel], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
