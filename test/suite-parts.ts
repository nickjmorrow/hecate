// A slow test file split into parts, the way the landing suite is (test/landing-parts.ts): node:test runs the tests of
// one file in turn, so one long file sets the floor however many run beside it. The suite lives in test/<name>-suite.ts
// and imports `test` from test/<name>-parts.ts; test/<name>-1.test.ts to test/<name>-<count>.test.ts each run a part,
// side by side like any other files. Part k holds every count-th test in the order the suite makes them, starting with
// the k-th, so every test runs in exactly one part, each part in its own process with the suite's own before and after.
import { test as nodeTest } from "node:test";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function suiteParts(name: string, count: number, load: () => Promise<unknown>) {
  let part = 0; // 0: the suite imported on its own runs every test
  let made = 0;

  /** node:test's test, for the part this process runs: a test of another part is left to that part's file. */
  const test = ((...args: unknown[]) => {
    const index = made++;
    if (part === 0 || index % count === part - 1) return (nodeTest as (...a: unknown[]) => unknown)(...args);
  }) as typeof nodeTest;

  /** Runs part `k` of the suite. Every part's file must exist, or some of the suite's tests would never run. */
  async function runPart(k: number): Promise<void> {
    const here = dirname(fileURLToPath(import.meta.url));
    for (let i = 1; i <= count; i++) {
      if (!existsSync(join(here, `${name}-${i}.test.ts`))) throw new Error(`test/${name}-${i}.test.ts is missing: its part of test/${name}-suite.ts would never run`);
    }
    if (!Number.isInteger(k) || k < 1 || k > count) throw new Error(`no part ${k} of ${name}`);
    part = k;
    await load();
  }

  return { test, runPart };
}
