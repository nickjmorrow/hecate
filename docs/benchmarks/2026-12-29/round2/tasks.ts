// Round 2 of the benchmark: the three original Python tasks (the seeded bug now with a hidden test) and three harder
// ones, each with its hidden tests inline in the check, so the worker never sees them in a file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BENCH } from "../tasks.ts";
const HID = process.env.BENCH_HIDDEN_DIR ?? "bench-hidden";
const SRC1 = process.env.BENCH_DIR ?? "bench";
const SRC2 = process.env.BENCH2_DIR ?? "bench2-src";
const b64 = (p: string) => Buffer.from(readFileSync(join(HID, p), "utf8")).toString("base64");
const hidden = (p: string, name: string) => `f="\${TMPDIR:-/tmp}/${name}_$$.py" && printf %s '${b64(p)}' | base64 -d > "$f" && PYTHONPATH=. python3 "$f"`;
const unchanged = (p: string) => readFileSync(join(HID, p), "utf8").trim().split("\n").map((l) => `echo '${l}' | shasum -a 256 -c -`).join(" && ");
const UT = "python3 -m unittest discover -s tests -t .";
const old = Object.fromEntries(BENCH.map((b) => [b.id, b]));
export const TASKS = [
  { key: "bug", src: join(SRC1, "py-bug"), objective: old["bench-py-bug"].objective, owns: old["bench-py-bug"].owns, visible: UT,
    check: `${UT} && echo '${readFileSync(join(HID, "py-bug.tests.sha256"), "utf8").trim()}  tests/test_playlist.py' | shasum -a 256 -c - && ${hidden("test_hidden_playlist.py", "hidden_playlist")}` },
  { key: "audit", src: join(SRC1, "audit"), objective: old["bench-audit"].objective, owns: old["bench-audit"].owns, visible: "test -f no-licence.md", check: old["bench-audit"].check },
  { key: "feature", src: join(SRC1, "py-feature"), objective: old["bench-py-feature"].objective, owns: old["bench-py-feature"].owns, visible: UT, check: old["bench-py-feature"].check },
  { key: "h1-crossfile", src: join(SRC2, "h1-shop"), visible: UT, owns: ["shop/"],
    objective: "tests/test_report.py's test_monthly_total fails. Find the cause and fix it in the shop package; the cause may not be in the file the test imports. Do not change the tests.",
    check: `${UT} && ${unchanged("h1/tests.sha256")} && ${hidden("h1/test_hidden_h1.py", "hidden_h1")}` },
  { key: "h2-refactor", src: join(SRC2, "h2-timesheet"), visible: UT, owns: ["durations.py", "timesheet.py", "timers.py", "estimates.py"],
    objective: "timesheet.py, timers.py and estimates.py each have their own copy of `_minutes()`, which parses a duration like \"1h30m\". Move it into a new module durations.py as `parse_duration(text: str) -> int` (minutes; it raises ValueError on anything that isn't a duration, as the copies do), make the three modules import and use it, and delete their copies. Behaviour must not change: the tests in tests/ must still pass, and you must not change them.",
    check: `${UT} && ${unchanged("h2/tests.sha256")} && ${hidden("h2/test_hidden_h2.py", "hidden_h2")}` },
  { key: "h3-feature", src: join(SRC2, "h3-todo"), visible: UT, owns: ["todo/", "tests/"],
    objective: [
      "Add tags, due dates and an overdue view to this todo command line (python3 -m todo.cli). Keep every existing behaviour, and keep reading task files written before this change (no tags or due date).",
      "1. `add` takes `--tag NAME` (may repeat, kept in the order given) and `--due YYYY-MM-DD`. A due date that isn't a real YYYY-MM-DD date makes the command exit with code 2, saying YYYY-MM-DD in its error message, and saves nothing.",
      "2. A task's line shows its tags and due date after the title, each part separated by two spaces: `1 [ ] Buy clay  #studio #errands  due 2027-01-05`. A task with only tags is `2 [ ] B  #x`, with only a due date `1 [ ] A  due 2027-02-01`, and with neither stays as now.",
      "3. `list --tag NAME` shows only the tasks that have that tag, in the usual order.",
      "4. A new command `overdue --today YYYY-MM-DD` lists the tasks not done whose due date is before that day, sorted by due date, then id, in the same line format.",
      "Add tests for each of these in tests/.",
    ].join("\n"),
    check: `${UT} && ${hidden("h3/test_hidden_h3.py", "hidden_h3")}` },
];
