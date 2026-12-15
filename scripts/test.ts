// npm test [-- node --test options]
// Runs the Node suite: every test/**/*.test.ts file, side by side. With TEST_SHARD=k/n (as CI sets it), only part k of n,
// the parts balanced by how long each file takes (test/timings.json), so no runner waits on another: node's own
// --test-shard deals the files out by name, which put 410 s on one runner and 230 s on another.
//
// The times are CI's own: a runner has three cores, so files rank differently there than on a bigger Mac. With
// TEST_TIMINGS=1 (CI sets it) each file's time is printed to the log (scripts/timing-reporter.ts), and
// `gh run view <id> --log | npm test -- --timings-from -` rewrites test/timings.json from a run's four parts. Do that
// after adding a slow test file or changing how long one takes; a file missing from timings.json counts as a middling one.
// npm test -- --measure times every file on this machine instead (several at once), for when no CI run has it yet.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const TIMINGS = join(root, "test", "timings.json");

/** Every test file under test/, as paths from the repository root, sorted. */
export function testFiles(dir = join(root, "test"), acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) testFiles(p, acc);
    else if (name.endsWith(".test.ts")) acc.push(relative(root, p));
  }
  return acc.sort();
}

/**
 * Deals the files into `n` parts of about equal time: longest first, each to the part with the least time so far (ties to
 * the lower part). A file with no timing counts as the median. Every file is in exactly one part; the same input always
 * gives the same parts.
 */
export function shards(files: string[], seconds: Record<string, number>, n: number): string[][] {
  if (!Number.isInteger(n) || n < 1) throw new Error(`a shard count must be a whole number from 1, not ${n}`);
  const known = files.map((f) => seconds[f]).filter((s): s is number => typeof s === "number" && s >= 0).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weight = (f: string) => (typeof seconds[f] === "number" && seconds[f] >= 0 ? seconds[f] : median);
  const order = [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  const parts = Array.from({ length: n }, () => ({ files: [] as string[], total: 0 }));
  for (const f of order) {
    const least = parts.reduce((best, p) => (p.total < best.total ? p : best));
    least.files.push(f);
    least.total += weight(f);
  }
  return parts.map((p) => p.files.sort());
}

/** "2/4" → { k: 2, n: 4 }; anything else is an error, so a mistyped shard never runs nothing and passes. */
export function parseShard(s: string): { k: number; n: number } {
  const m = /^(\d+)\/(\d+)$/.exec(s);
  const k = m ? Number(m[1]) : NaN;
  const n = m ? Number(m[2]) : NaN;
  if (!m || n < 1 || k < 1 || k > n) throw new Error(`TEST_SHARD must be k/n with 1 ≤ k ≤ n, not "${s}"`);
  return { k, n };
}

function readTimings(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(TIMINGS, "utf8")) as Record<string, number>;
  } catch {
    return {};
  }
}

const nodeTest = (files: string[]) => [process.execPath, ["--import", "./test/preload.ts", "--test", ...files]] as const;

async function measure(): Promise<void> {
  const files = testFiles();
  const out: Record<string, number> = {};
  let next = 0;
  const failed: string[] = [];
  const worker = async () => {
    while (next < files.length) {
      const f = files[next++];
      const [cmd, args] = nodeTest([f]);
      const t = performance.now();
      const code = await new Promise<number>((done) => spawn(cmd, args, { cwd: root, stdio: "ignore" }).on("close", (c) => done(c ?? 1)));
      out[f] = Math.round((performance.now() - t) / 100) / 10;
      if (code !== 0) failed.push(f);
      process.stdout.write(`${out[f].toFixed(1).padStart(6)} s  ${f}${code ? "  (failed)" : ""}\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(4, availableParallelism() - 1)) }, worker));
  writeFileSync(TIMINGS, JSON.stringify(Object.fromEntries(Object.entries(out).sort()), null, 2) + "\n");
  console.log(`wrote ${relative(root, TIMINGS)}: ${files.length} files`);
  if (failed.length) {
    console.error(`failed while timing: ${failed.join(", ")}`);
    process.exit(1);
  }
}

/** The "test-timing<TAB>file<TAB>seconds" lines in a log (CI's prefixes before them are fine), file → seconds. */
export function timingsFromLog(log: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of log.matchAll(/test-timing\t(\S+\.test\.ts)\t(\d+(?:\.\d+)?)/g)) out[m[1]] = Number(m[2]);
  return out;
}

function fromLog(source: string): void {
  const found = timingsFromLog(readFileSync(source === "-" ? 0 : source, "utf8"));
  const files = testFiles();
  const missing = files.filter((f) => !(f in found));
  if (!Object.keys(found).length) {
    console.error("no test-timing lines in that log: was it a run with TEST_TIMINGS=1, all four parts?");
    process.exit(1);
  }
  // Only files that still exist; one the log lacks keeps its old time (or none, and counts as the median).
  const old = readTimings();
  const merged = Object.fromEntries(files.filter((f) => f in found || f in old).map((f) => [f, found[f] ?? old[f]]));
  writeFileSync(TIMINGS, JSON.stringify(merged, null, 2) + "\n");
  console.log(`wrote ${relative(root, TIMINGS)}: ${Object.keys(found).length} files from the log${missing.length ? `; not in it: ${missing.join(", ")}` : ""}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const from = args.indexOf("--timings-from");
  if (from >= 0) {
    fromLog(args[from + 1] ?? "-");
  } else if (args.includes("--measure")) {
    await measure();
  } else {
    let files = testFiles();
    const shard = process.env.TEST_SHARD;
    if (shard) {
      const { k, n } = parseShard(shard);
      files = shards(files, readTimings(), n)[k - 1];
      console.log(`shard ${k}/${n}: ${files.length} files`);
    }
    // node --test with no files would run its default set: a part with none has nothing to run.
    if (!files.length) process.exit(0);
    const timing = process.env.TEST_TIMINGS === "1"
      ? ["--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=./scripts/timing-reporter.ts", "--test-reporter-destination=stderr"]
      : [];
    const r = spawnSync(process.execPath, ["--import", "./test/preload.ts", "--test", ...timing, ...args, ...files], { cwd: root, stdio: "inherit" });
    process.exit(r.status ?? 1);
  }
}
