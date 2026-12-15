// The landing suite (test/landing-suite.ts) is the slowest by far: about 8 minutes on a Mac and 13 on a CI runner,
// one test after another, since node:test runs the tests of one file in turn. So it runs as LANDING_PARTS files,
// test/landing-1.test.ts to test/landing-<LANDING_PARTS>.test.ts, which npm test runs side by side like any others.
// Part k holds every LANDING_PARTS-th test of the suite in the order the suite makes them, starting with the k-th, so
// every test runs in exactly one part, each in its own process with its own stand-in model and scratch folder.
import { test as nodeTest } from "node:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const LANDING_PARTS = 8;

let part = 0; // 0: the suite imported on its own runs every test
let made = 0;

/** node:test's test, for the part this process runs: a test of another part is left to that part's file. */
export const test = ((...args: unknown[]) => {
  const index = made++;
  if (part === 0 || index % LANDING_PARTS === part - 1) return (nodeTest as (...a: unknown[]) => unknown)(...args);
}) as typeof nodeTest;

/** Runs part `k` of the suite. Every part's file must exist, or some of the suite's tests would never run. */
export async function runPart(k: number): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  for (let i = 1; i <= LANDING_PARTS; i++) {
    if (!existsSync(join(here, `landing-${i}.test.ts`))) throw new Error(`test/landing-${i}.test.ts is missing: its part of the landing suite would never run`);
  }
  if (!Number.isInteger(k) || k < 1 || k > LANDING_PARTS) throw new Error(`no landing part ${k}`);
  part = k;
  await import("./landing-suite.ts");
}
