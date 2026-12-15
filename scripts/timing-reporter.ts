// A node:test reporter that prints how long each test file took, one line per file: "test-timing<TAB>file<TAB>s".
// npm test adds it when TEST_TIMINGS=1 (CI sets it), writing to stderr beside the usual report, so a CI run's log holds
// the times the runners really take; `npm test -- --timings-from <log>` turns them into test/timings.json.
// It reads node's per-file summary (the file that ran, and its wall time), not the tests' own file: a split suite's
// tests are made in its parts module, which would put every part under one name.
import { relative } from "node:path";

type Event = { type: string; data: { file?: string; duration_ms?: number } };

export default async function* timingReporter(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const lines: string[] = [];
  for await (const e of source) {
    if (e.type !== "test:summary" || !e.data.file || typeof e.data.duration_ms !== "number") continue;
    lines.push(`test-timing\t${relative(process.cwd(), e.data.file)}\t${(e.data.duration_ms / 1000).toFixed(1)}\n`);
  }
  yield* lines.sort();
}
