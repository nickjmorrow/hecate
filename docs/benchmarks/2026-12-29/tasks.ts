// The four benchmark projects (throwaway samples, made-up data) and their checks, with each hidden test or truth inline
// (base64) so the worker never sees it in a file and the checks user, which can't read his home, can still run it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
const B = process.env.BENCH_DIR ?? "bench";
const H = process.env.BENCH_HIDDEN_DIR ?? "bench-hidden";
const b64 = (s: string) => Buffer.from(s).toString("base64");
const auditCheck = `import pathlib, subprocess, sys
want = ["birch", "dogwood", "ginkgo"]
p = pathlib.Path("no-licence.md")
if not p.exists(): sys.exit("no-licence.md is missing")
got = sorted(l.strip().lstrip("-* ").strip() for l in p.read_text().splitlines() if l.strip() and not l.strip().startswith("#"))
if got != want: sys.exit(f"no-licence.md lists {got}, want {want}")
st = subprocess.run(["git", "status", "--porcelain"], capture_output=True, text=True).stdout.split("\\n")
other = [l for l in st if l.strip() and not l.endswith("no-licence.md")]
if other: sys.exit(f"files other than no-licence.md changed: {other}")
print("audit check passed")
`;
export const BENCH = [
  {
    id: "bench-py-feature", name: "Bench: Python feature (sample)", dir: "py-feature",
    check: `python3 -m unittest discover -s tests -t . && f="\${TMPDIR:-/tmp}/hidden_summary_$$.py" && printf %s '${b64(readFileSync(join(H, "py-feature/test_summary_hidden.py"), "utf8"))}' | base64 -d > "$f" && PYTHONPATH=. python3 "$f"`,
    objective: 'In rooms.py add a function `summary(rooms: list[Room]) -> str` that describes a list of rooms in one line: "2 rooms, 2 of 3 lights on, average brightness 60". Use the singular for one ("1 room", "1 light"). The average brightness is over the lights that are on, rounded to a whole number, and 0 when none are on. An empty list gives "0 rooms, 0 of 0 lights on, average brightness 0". Add tests for it in tests/test_rooms.py.',
    owns: ["rooms.py", "tests/"],
  },
  {
    id: "bench-swift-feature", name: "Bench: Swift feature (sample)", dir: "swift-feature",
    check: `printf %s '${b64(readFileSync(join(H, "RangeHiddenTests.swift"), "utf8"))}' | base64 -d > Tests/OmenTests/RangeHiddenTests.swift && swift test --disable-sandbox`,
    objective: 'In Sources/Omen/TemperatureText.swift add `public static func range(low: Double, high: Double) -> String` that shows a day\'s low and high as one text, joined with an en dash (–, not a hyphen) and one degree sign at the end: range(low: 11.6, high: 18.2) is "12–18°". Round each value like format does. When both round to the same whole degree, show it once: range(low: 7.2, high: 6.8) is "7°". Add a test for each case in Tests/OmenTests/TemperatureTextTests.swift.',
    owns: ["Sources/Omen/", "Tests/OmenTests/TemperatureTextTests.swift"],
  },
  {
    id: "bench-audit", name: "Bench: read-only audit (sample)", dir: "audit",
    check: `printf %s '${b64(auditCheck)}' | base64 -d | python3 -`,
    objective: "The folder projects/ holds one folder per project. Write no-licence.md at the top of this repository listing, one per line in alphabetical order, the names of the project folders that have no licence file at their top level. A file named LICENSE, LICENSE.txt or LICENSE.md directly inside the project's folder counts; one in a subfolder does not. Change nothing else.",
    owns: ["no-licence.md"],
  },
  {
    id: "bench-py-bug", name: "Bench: seeded bug (sample)", dir: "py-bug",
    check: `python3 -m unittest discover -s tests -t . && echo '${readFileSync(join(H, "py-bug.tests.sha256"), "utf8").trim()}  tests/test_playlist.py' | shasum -a 256 -c -`,
    objective: "The tests in tests/test_playlist.py fail. Find the bug in playlist.py and fix it. Do not change the tests.",
    owns: ["playlist.py"],
  },
].map((b) => ({ ...b, path: join(B, b.dir) }));
