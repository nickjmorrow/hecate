// How npm test deals the suite out to CI's runners (scripts/test.ts): every file runs in exactly one part, the parts are
// even by time, and a mistyped TEST_SHARD is an error rather than a part that runs nothing and passes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseShard, shards, testFiles, timingsFromLog } from "../scripts/test.ts";

test("every test file is in exactly one part, for any number of parts", () => {
  const files = testFiles();
  assert.ok(files.length > 50, "the suite's files are found");
  const timings = JSON.parse(readFileSync(new URL("./timings.json", import.meta.url), "utf8")) as Record<string, number>;
  for (const n of [1, 2, 3, 4, 7]) {
    const parts = shards(files, timings, n);
    assert.equal(parts.length, n);
    assert.deepEqual(parts.flat().sort(), files, `${n} parts hold every file once`);
  }
});

test("the parts are even by time: longest first, each to the part with the least so far", () => {
  const seconds = { "a.test.ts": 100, "b.test.ts": 10, "c.test.ts": 100, "d.test.ts": 10 };
  const parts = shards(Object.keys(seconds), seconds, 2);
  const total = (p: string[]) => p.reduce((s, f) => s + seconds[f as keyof typeof seconds], 0);
  assert.deepEqual(parts.map(total), [110, 110]);
  // Dealt by name instead (a and c, b and d) the parts would be 200 and 20.
});

test("a file with no timing counts as the median, and the same files always make the same parts", () => {
  const seconds = { "a.test.ts": 10, "b.test.ts": 20, "c.test.ts": 30 };
  const files = ["a.test.ts", "b.test.ts", "c.test.ts", "new.test.ts"];
  const parts = shards(files, seconds, 2);
  assert.deepEqual(parts, [["a.test.ts", "c.test.ts"], ["b.test.ts", "new.test.ts"]]);
  assert.deepEqual(shards([...files].reverse(), seconds, 2), parts);
});

test("the timings are read from a CI log's test-timing lines, whatever comes before them on the line", () => {
  const log = [
    "Node (typecheck and npm test 1/4)\tRun npm test\t2026-12-15T14:50:01.1Z test-timing\ttest/e2e-1.test.ts\t61.5",
    "Node (typecheck and npm test 2/4)\tRun npm test\t2026-12-15T14:50:02.2Z test-timing\ttest/live.test.ts\t7",
    "✔ a test that mentions test-timing in its name (3ms)",
    "test-timing\tsrc/not-a-test.ts\t9",
  ].join("\n");
  assert.deepEqual(timingsFromLog(log), { "test/e2e-1.test.ts": 61.5, "test/live.test.ts": 7 });
});

test("TEST_SHARD is k/n with 1 ≤ k ≤ n, or an error", () => {
  assert.deepEqual(parseShard("2/4"), { k: 2, n: 4 });
  for (const bad of ["0/4", "5/4", "2", "2/0", "a/b", " 2/4", "2/4 "]) assert.throws(() => parseShard(bad), /TEST_SHARD/, bad);
});
