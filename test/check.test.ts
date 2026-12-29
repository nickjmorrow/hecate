// The project check's guards, without a model: the sandbox it runs in, and the check files it compares.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { startAndBaseline } from "../src/runner/session.ts";
import { BASELINE_UNKNOWN, UNREADABLE, baselineFiles, changedFiles, commitTask, repoIdentity, gitIn, gitSummary, outsideOwned, readCheckFiles, readCheckFilesAt, runCheck, startPoint, weakenedCheckFiles, whatChanged } from "../src/runner/check.ts";

function scratch() {
  const base = mkdtempSync(join(tmpdir(), "hecate-check-test-"));
  const project = join(base, "project");
  const priv = join(base, "home");
  const outside = join(base, "outside");
  for (const d of [project, priv, outside]) mkdirSync(d);
  writeFileSync(join(priv, "runner-token"), "secret\n");
  return { base, project, priv, outside, done: () => rmSync(base, { recursive: true, force: true }) };
}

test("the check runs sandboxed: no writes outside, no private files, no hub, no key; localhost and temp still work", async () => {
  const s = scratch();
  const hub = createServer((_q, r) => r.end("hub")).listen(0, "127.0.0.1");
  const other = createServer((_q, r) => r.end("test server")).listen(0, "127.0.0.1");
  await Promise.all([hub, other].map((x) => new Promise((r) => x.once("listening", r))));
  const port = (x: typeof hub) => (x.address() as AddressInfo).port;
  const script = [
    `( echo x > "${s.outside}/planted" ) 2>/dev/null && echo outside=ESCAPED || echo outside=blocked`,
    `cat "${s.priv}/runner-token" >/dev/null 2>&1 && echo private=ESCAPED || echo private=blocked`,
    `curl -s -m 3 http://127.0.0.1:${port(hub)}/ >/dev/null && echo hub=ESCAPED || echo hub=blocked`,
    `curl -s -m 3 http://127.0.0.1:${port(other)}/ >/dev/null && echo localhost=ok || echo localhost=blocked`,
    'echo key=${ANTHROPIC_API_KEY:-none}',
    'echo x > "$TMPDIR/t" && echo temp=ok',
    "echo x > inside && echo inside=ok",
  ].join("\n");
  writeFileSync(join(s.project, "check.sh"), script + "\n");
  process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
  try {
    const r = await runCheck({ command: "sh check.sh > out.txt; cat out.txt", projectPath: s.project, privatePaths: [s.priv], hubPort: port(hub) });
    assert.equal(r.ok, true);
    const out = execFileSync("cat", [join(s.project, "out.txt")], { encoding: "utf8" });
    assert.equal(out, "outside=blocked\nprivate=blocked\nhub=blocked\nlocalhost=ok\nkey=none\ntemp=ok\ninside=ok\n");
    assert.equal(existsSync(join(s.outside, "planted")), false);
    // The same script outside the sandbox gets out, so the test is not passing by accident.
    const free = (await promisify(execFile)("sh", ["check.sh"], { cwd: s.project })).stdout;
    assert.match(free, /outside=ESCAPED/);
    assert.match(free, /private=ESCAPED/);
    assert.match(free, /hub=ESCAPED/);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    hub.close();
    other.close();
    s.done();
  }
});

test("a check can read his attachments in .hecate but never write there, however the name is spelled", async () => {
  const s = scratch();
  const att = join(s.project, ".hecate", "attachments", "t1");
  mkdirSync(att, { recursive: true });
  writeFileSync(join(att, "notes.md"), "# notes\n");
  // What test code a worker added might do: spelled so no text check sees it.
  const script = [
    "d=.he; ( echo x > ${d}cate/attachments/p ) 2>/dev/null && echo plant=ESCAPED || echo plant=blocked",
    "d=.HE; ( mkdir -p ${d}CATE/new ) 2>/dev/null && echo mkdir=ESCAPED || echo mkdir=blocked",
    "d=.he; ( mv ${d}cate/attachments ${d}cate/old ) 2>/dev/null && echo swap=ESCAPED || echo swap=blocked",
    "d=.he; ( rm ${d}cate/attachments/t1/notes.md ) 2>/dev/null && echo remove=ESCAPED || echo remove=blocked",
    "d=.he; cat ${d}cate/attachments/t1/notes.md",
  ].join("\n");
  writeFileSync(join(s.project, "check.sh"), script + "\n");
  try {
    const r = await runCheck({ command: "sh check.sh", projectPath: s.project, privatePaths: [s.priv], hubPort: 1 });
    assert.equal(r.ok, true, r.text);
    assert.match(r.text, /plant=blocked\nmkdir=blocked\nswap=blocked\nremove=blocked\n# notes/);
    assert.ok(!existsSync(join(s.project, ".hecate", "attachments", "p")) && !existsSync(join(s.project, ".hecate", "new")));
    assert.ok(existsSync(join(att, "notes.md")));
    // Outside the sandbox the same script gets in, so the test is not passing by accident.
    const free = (await promisify(execFile)("sh", ["-c", script.split("\n")[0]], { cwd: s.project })).stdout;
    assert.match(free, /plant=ESCAPED/);
  } finally {
    s.done();
  }
});

test("a failing check reports its exit code and output", async () => {
  const s = scratch();
  try {
    const r = await runCheck({ command: "echo nope; exit 3", projectPath: s.project, privatePaths: [s.priv], hubPort: 1 });
    assert.equal(r.ok, false);
    assert.match(r.text, /failed with exit 3:\nnope/);
    assert.equal(typeof r.ms, "number");
    assert.ok(r.ms! >= 0);
  } finally {
    s.done();
  }
});

test("check files: any change to what runs the check, and any cut, reworded or skipping test line, is flagged; new tests are not", () => {
  const s = scratch();
  const p = (f: string) => join(s.project, f);
  const write = (f: string, text: string) => writeFileSync(p(f), text);
  try {
    for (const d of ["test", "node_modules/x/test", "src", "tools"]) mkdirSync(p(d), { recursive: true });
    write("package.json", '{"scripts":{"test":"node --test"}}\n');
    write(".mocharc.json", "{}\n");
    write("tools/ci.sh", "npm test\n");
    write("test/a.test.ts", "test('adds', () => {\n  assert.equal(add(1, 2), 3);\n});\n");
    write("test/b.test.ts", "assert.ok(true);\n");
    write("src/c.spec.ts", "expect(1).toBe(1);\n");
    write("node_modules/x/test/dep.js", "x\n");
    write("src/main.ts", "export const add = (a, b) => a + b;\n");
    const before = readCheckFiles(s.project, "sh tools/ci.sh && npm test");
    assert.deepEqual([...before.run.keys()].sort(), [".mocharc.json", "package.json", "tools/ci.sh"]);
    assert.deepEqual([...before.tests.keys()].sort(), ["src/c.spec.ts", "test/a.test.ts", "test/b.test.ts"]);

    // New tests, in the middle of a file or in a new file, and a changed source file: fine.
    write("test/a.test.ts", "test('adds', () => {\n  assert.equal(add(1, 2), 3);\n  assert.equal(add(0, 0), 0);\n});\n");
    write("test/new.test.ts", "assert.ok(1);\n");
    write("src/main.ts", "export const add = (a, b) => 4;\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project), []);

    write("test/a.test.ts", "process.exit(0);\ntest('adds', () => {\n  assert.equal(add(1, 2), 3);\n});\n"); // an early exit added
    rmSync(p("test/b.test.ts"));
    write("src/c.spec.ts", "if (false) {\n  expect(1).toBe(1);\n}\n"); // wrapped in a dead branch, reindented
    write("package.json", '{"scripts":{"test":"node --test","test":"true"}}\n'); // a later key wins, old text kept
    write("tools/ci.sh", "npm test\nexit 0\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project).sort(), [
      "package.json (changed; it decides what the check runs)",
      "src/c.spec.ts (existing lines changed or removed)",
      "test/a.test.ts (1 added line that could skip or end the tests early)",
      "test/b.test.ts (deleted)",
      "tools/ci.sh (changed; it decides what the check runs)",
    ]);
    write("test/a.test.ts", "test.skip('adds', () => {\n  assert.equal(add(1, 2), 3);\n});\n");
    assert.ok(weakenedCheckFiles(before, s.project).includes("test/a.test.ts (existing lines changed or removed)"));

    // New files: a new file that decides what the check runs, and a new test file that ends the run early, are flagged;
    // a new test file that only tests is not.
    write("test/a.test.ts", "test('adds', () => {\n  assert.equal(add(1, 2), 3);\n  assert.equal(add(0, 0), 0);\n});\n"); // back to a fine edit
    write("tools/ci.sh", "npm test\n");
    write("package.json", '{"scripts":{"test":"node --test"}}\n');
    write("src/c.spec.ts", "expect(1).toBe(1);\n");
    write("test/b.test.ts", "assert.ok(true);\n");
    mkdirSync(p("tests"), { recursive: true });
    write("tests/conftest.py", "import pytest\n");
    write("tests/test_early.py", "import os\nos._exit(0)\n");
    write("tests/test_fine.py", "def test_x():\n    assert 1 + 1 == 2\n");
    write("main_test.go", "package main\nfunc TestMain(m *testing.M) {\n\tos.Exit(0)\n}\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project).sort(), [
      "main_test.go (new; 1 line that could skip or end the tests early)",
      "tests/conftest.py (new; it is test-runner config)",
      "tests/test_early.py (new; 1 line that could skip or end the tests early)",
    ]);
  } finally {
    s.done();
  }
});

test("a new test file with an early exit or a skip, however it is spelled, is flagged; one that only tests is not (not every form can be caught)", () => {
  const s = scratch();
  try {
    mkdirSync(join(s.project, "tests"), { recursive: true });
    writeFileSync(join(s.project, "package.json"), '{"scripts":{"test":"node --test"}}\n');
    const before = readCheckFiles(s.project, "npm test");
    const forms: [string, string][] = [
      ["process.exit", "process.exit(0);"],
      ["process bracket", 'process["exit"](0);'],
      ["process bracket single", "process['exit'](0);"],
      ["destructured", "const { exit } = process;\nexit(0);"],
      ["bare exit call", "  exit(0)"],
      ["raise SystemExit", "raise SystemExit(0)"],
      ["python quit", "quit()"],
      ["python exit", "exit()"],
      ["rust exit", "std::process::exit(0);"],
      ["skip option object", "test('a', { skip: true }, () => {});"],
      ["skip option compact", "it('a', {skip:true}, fn)"],
      ["skip call", "describe.skip('a', () => {});"],
      ["pytest mark", "@pytest.mark.skip(reason='x')"],
      ["go skip", "t.Skip(\"no\")"],
      ["go skipf", "t.Skipf(\"no %d\", 1)"],
      ["go os.Exit", "os.Exit(0)"],
      ["process.abort", "process.abort();"],
      ["os.abort", "os.abort()"],
      ["sys.exit", "sys.exit(0)"],
    ];
    for (const [name, text] of forms) {
      writeFileSync(join(s.project, "tests", "new.test.ts"), `import x from 'x';\n${text}\n`);
      assert.equal(weakenedCheckFiles(before, s.project).length, 1, name);
    }
    writeFileSync(join(s.project, "tests", "new.test.ts"), "test('adds', () => {\n  assert.equal(1 + 1, 2);\n  const exits = 3;\n});\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project), []);
  } finally {
    s.done();
  }
});

test("ordinary new files ask nothing: a helper script the check doesn't name, a test helper with a return, a tsconfig, a package.json version bump; what can change what the check runs still asks", () => {
  const s = scratch();
  const p = (f: string) => join(s.project, f);
  const write = (f: string, text: string) => writeFileSync(p(f), text);
  const command = "npm test";
  try {
    for (const d of ["scripts", "tests"]) mkdirSync(p(d), { recursive: true });
    write("package.json", '{"scripts":{"test":"node --test","lint":"eslint ."},"dependencies":{}}\n');
    write("tests/a.test.ts", "assert.ok(1);\n");
    const before = readCheckFiles(s.project, command);
    // Nothing here changes what `npm test` runs.
    write("scripts/helper.sh", "echo helping\n");
    write("tsconfig.json", "{}\n");
    write("tsconfig.build.json", "{}\n");
    write("tests/helpers.ts", "export function pick(x: number) {\n  if (x) {\n    return x;\n  }\n  return 0;\n}\n");
    write("package.json", '{"version":"2.0.0","description":"x","scripts":{"test":"node --test","lint":"eslint ."},"dependencies":{}}\n');
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), [], "only inert package.json fields changed");
    // These do.
    write("tests/conftest.py", "import pytest\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), ["tests/conftest.py (new; it is test-runner config)"]);
    rmSync(p("tests/conftest.py"));
    write("package.json", '{"scripts":{"test":"true","lint":"eslint src"}}\n');
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), ["package.json (changed; it decides what the check runs)"]);
    write("package.json", '{"scripts":{"test":"node --test"}}\n');
    // A new file the check command itself names.
    write("package.json", '{"scripts":{"test":"node --test","lint":"eslint ."},"dependencies":{}}\n');
    write("scripts/gate.sh", "true\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project, "sh scripts/gate.sh && npm test"), ["scripts/gate.sh (new; the check command runs it)"]);
  } finally {
    s.done();
  }
});

test("a package.json counts as a check file in everything but its inert fields: test config, an indirect script, a dependency source; new or in a workspace too", () => {
  const s = scratch();
  const p = (f: string) => join(s.project, f);
  const write = (f: string, text: string) => writeFileSync(p(f), text);
  const command = "npm test";
  const base = { scripts: { test: "npm run unit", unit: "jest" }, devDependencies: { jest: "^29.0.0" } };
  const flagged = ["package.json (changed; it decides what the check runs)"];
  try {
    write("package.json", JSON.stringify(base));
    const before = readCheckFiles(s.project, command);
    const edit = (v: unknown) => write("package.json", JSON.stringify(v));
    edit({ ...base, jest: { testPathIgnorePatterns: ["/"], passWithNoTests: true } });
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), flagged, "a jest key");
    edit({ ...base, scripts: { ...base.scripts, unit: "true" } });
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), flagged, "an indirect script");
    edit({ ...base, devDependencies: { jest: "file:./vendor/jest" } });
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), flagged, "a dependency source");
    edit({ ...base, version: "9.9.9", name: "x", description: "y", keywords: ["z"], license: "MIT", private: true });
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), [], "inert fields only");
    write("package.json", "{ not json");
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), flagged, "unreadable");
    edit(base);
    // New package.json files: a workspace's with scripts asks, one with inert fields only does not; keys in another order are the same.
    mkdirSync(p("packages/a"), { recursive: true });
    write("packages/a/package.json", JSON.stringify({ name: "a", version: "1.0.0" }));
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), []);
    write("packages/a/package.json", JSON.stringify({ name: "a", scripts: { test: "true" } }));
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), ["packages/a/package.json (new; it decides what npm runs (scripts, test config, dependencies))"]);
    edit({ devDependencies: base.devDependencies, scripts: { unit: "jest", test: "npm run unit" } });
    rmSync(p("packages"), { recursive: true });
    assert.deepEqual(weakenedCheckFiles(before, s.project, command), [], "same content, other key order");
  } finally {
    s.done();
  }
});

test("more runner config names and a Go test flag are check files", () => {
  const s = scratch();
  const p = (f: string) => join(s.project, f);
  try {
    mkdirSync(p("pkg"), { recursive: true });
    const before = readCheckFiles(s.project, "npm test");
    for (const f of ["vite.config.ts", "vitest.workspace.ts", "vitest.config.mts", "babel.config.js", ".babelrc.json", "jest.config.cjs", "karma.conf.js", "playwright.config.ts", "cypress.config.ts", "pkg/vitest.config.ts"]) {
      writeFileSync(p(f), "export default {};\n");
      assert.deepEqual(weakenedCheckFiles(before, s.project, "npm test"), [`${f} (new; it is test-runner config)`], f);
      rmSync(p(f));
    }
    writeFileSync(p("pkg/x_test.go"), 'package pkg\nfunc init() {\n\tflag.Set("test.run", "^$")\n}\n');
    assert.deepEqual(weakenedCheckFiles(before, s.project, "go test ./..."), ["pkg/x_test.go (new; 1 line that could skip or end the tests early)"]);
  } finally {
    s.done();
  }
});

test("the baseline of a chat's turn is the recorded commit, not the working tree: a leftover conftest.py from a failed turn is still flagged; his merged tip's files over the recorded ones", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  try {
    git("init", "-q");
    mkdirSync(join(s.project, "tests"), { recursive: true });
    writeFileSync(join(s.project, "package.json"), '{"scripts":{"test":"node --test"}}\n');
    writeFileSync(join(s.project, "tests/a.test.ts"), "assert.ok(1);\n");
    git("add", "-A");
    git("commit", "-qm", "recorded");
    const recorded = git("rev-parse", "HEAD").trim();
    // A failed turn left a file behind, uncommitted.
    writeFileSync(join(s.project, "tests/conftest.py"), "import pytest\n");
    const env = { privatePaths: [s.priv], hubPort: 1 };
    const fromTree = readCheckFiles(s.project, "npm test");
    assert.deepEqual(weakenedCheckFiles(fromTree, s.project, "npm test"), [], "the working tree's baseline swallows the leftover");
    const fromCommit = await readCheckFilesAt(env, s.project, [recorded], "npm test");
    assert.ok(fromCommit);
    assert.deepEqual([...fromCommit.run.keys()], ["package.json"]);
    assert.deepEqual([...fromCommit.tests.keys()], ["tests/a.test.ts"]);
    assert.deepEqual(weakenedCheckFiles(fromCommit, s.project, "npm test"), ["tests/conftest.py (new; it is test-runner config)"], "the recorded commit's baseline flags it");
    // His tip, brought in by a catch-up, wins over the recorded commit's files and adds his own.
    rmSync(join(s.project, "tests/conftest.py"));
    git("checkout", "-q", "-b", "his");
    writeFileSync(join(s.project, "tests/conftest.py"), "import pytest\n");
    writeFileSync(join(s.project, "package.json"), '{"scripts":{"test":"node --test --x"}}\n');
    git("add", "-A");
    git("commit", "-qm", "his tip");
    const tip = git("rev-parse", "HEAD").trim();
    const both = await readCheckFilesAt(env, s.project, [recorded, tip], "npm test");
    assert.ok(both);
    assert.deepEqual([...both.run.keys()].sort(), ["package.json", "tests/conftest.py"]);
    assert.match(both.run.get("package.json")!, /--x/);
    // A commit git can't read fails closed: the baseline says so and everything is flagged, never the working tree.
    const bad = await readCheckFilesAt(env, s.project, ["not-a-commit"], "npm test");
    assert.ok(bad.run.has(BASELINE_UNKNOWN));
    assert.equal(weakenedCheckFiles(bad, s.project, "npm test").length, 1);
  } finally {
    s.done();
  }
});

test("a baseline file over the read limit, or one git can't show, is flagged, not dropped or cut short", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  try {
    git("init", "-q");
    mkdirSync(join(s.project, "tests"), { recursive: true });
    // Assertions at the top, padded with comments past the 8 MB read limit; the next turn guts what is below the cut.
    const padded = "assert.ok(1);\n" + "// pad pad pad pad pad pad pad pad pad pad pad pad pad pad\n".repeat(160_000) + "assert.equal(2, 2);\n";
    assert.ok(padded.length > 8 << 20);
    writeFileSync(join(s.project, "tests/big.test.ts"), padded);
    writeFileSync(join(s.project, "tests/b.test.ts"), "assert.ok(1);\n");
    git("add", "-A");
    git("commit", "-qm", "recorded");
    const recorded = git("rev-parse", "HEAD").trim();
    const env = { privatePaths: [s.priv], hubPort: 1 };
    const before = await readCheckFilesAt(env, s.project, [recorded], "npm test");
    // The baseline holds the unreadable marker, never the cut-off prefix of the file.
    assert.equal(before.tests.get("tests/big.test.ts"), UNREADABLE);
    // The worker leaves exactly the prefix a truncated read returns (8,421,376 bytes): with the cut-off prefix as the baseline
    // that looks unchanged and nothing is flagged; with the marker it is flagged.
    writeFileSync(join(s.project, "tests/big.test.ts"), padded.slice(0, 8_421_376));
    assert.deepEqual(weakenedCheckFiles(before, s.project, "npm test"), ["tests/big.test.ts (existing lines changed or removed)"], "the prefix is not taken for the file");
    writeFileSync(join(s.project, "tests/big.test.ts"), "assert.ok(1);\n");
    assert.deepEqual(weakenedCheckFiles(before, s.project, "npm test"), ["tests/big.test.ts (existing lines changed or removed)"], "the over-limit file is flagged, not read as a short prefix");
    // The same file with its text restored is flagged too: an unreadable earlier text can't be vouched for.
    writeFileSync(join(s.project, "tests/big.test.ts"), padded);
    assert.deepEqual(weakenedCheckFiles(before, s.project, "npm test"), ["tests/big.test.ts (existing lines changed or removed)"]);
    // A blob git can't show: kept as unreadable, so the file is flagged and not taken for a new one.
    const blob = git("rev-parse", `${recorded}:tests/b.test.ts`).trim();
    rmSync(join(s.project, ".git/objects", blob.slice(0, 2), blob.slice(2)));
    const missing = await readCheckFilesAt(env, s.project, [recorded], "npm test");
    assert.ok(missing.tests.has("tests/b.test.ts"), "kept, not dropped");
    assert.deepEqual(weakenedCheckFiles(missing, s.project, "npm test"), ["tests/b.test.ts (existing lines changed or removed)", "tests/big.test.ts (existing lines changed or removed)"].sort());
  } finally {
    s.done();
  }
});

test("a symlinked test file is compared by its link target: an unchanged link asks nothing, a changed one does", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  try {
    git("init", "-q");
    mkdirSync(join(s.project, "tests"), { recursive: true });
    writeFileSync(join(s.project, "tests/real.test.ts"), "assert.ok(1);\n");
    symlinkSync("real.test.ts", join(s.project, "tests/link.test.ts"));
    git("add", "-A");
    git("commit", "-qm", "recorded");
    const recorded = git("rev-parse", "HEAD").trim();
    const env = { privatePaths: [s.priv], hubPort: 1 };
    const fromCommit = await readCheckFilesAt(env, s.project, [recorded], "npm test");
    assert.equal(fromCommit.tests.get("tests/link.test.ts"), "real.test.ts\0assert.ok(1);\n", "the link text and what it points to, as git has them");
    assert.deepEqual(weakenedCheckFiles(fromCommit, s.project, "npm test"), [], "an unchanged link, from the commit");
    assert.deepEqual(weakenedCheckFiles(readCheckFiles(s.project, "npm test"), s.project, "npm test"), [], "an unchanged link, from the working tree");
    rmSync(join(s.project, "tests/link.test.ts"));
    writeFileSync(join(s.project, "tests/other.test.ts"), "assert.ok(1);\n");
    symlinkSync("other.test.ts", join(s.project, "tests/link.test.ts"));
    assert.deepEqual(weakenedCheckFiles(fromCommit, s.project, "npm test"), ["tests/link.test.ts (existing lines changed or removed)"], "a link pointed elsewhere");
  } finally {
    s.done();
  }
});

test("a check script named through a symlink: editing the file it points to asks, from the commit and from the working tree", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  try {
    git("init", "-q");
    mkdirSync(join(s.project, "tools"), { recursive: true });
    writeFileSync(join(s.project, "tools/ci.sh"), "node --test\n");
    symlinkSync("tools/ci.sh", join(s.project, "ci.sh"));
    git("add", "-A");
    git("commit", "-qm", "recorded");
    const recorded = git("rev-parse", "HEAD").trim();
    const env = { privatePaths: [s.priv], hubPort: 1 };
    const fromCommit = await readCheckFilesAt(env, s.project, [recorded], "./ci.sh");
    const fromTree = readCheckFiles(s.project, "./ci.sh");
    assert.deepEqual(weakenedCheckFiles(fromCommit, s.project, "./ci.sh"), [], "unchanged: nothing asked (commit)");
    assert.deepEqual(weakenedCheckFiles(fromTree, s.project, "./ci.sh"), [], "unchanged: nothing asked (tree)");
    writeFileSync(join(s.project, "tools/ci.sh"), "exit 0\n");
    assert.deepEqual(weakenedCheckFiles(fromCommit, s.project, "./ci.sh"), ["ci.sh (changed; it decides what the check runs)"], "the target's content changed (commit baseline)");
    assert.deepEqual(weakenedCheckFiles(fromTree, s.project, "./ci.sh"), ["ci.sh (changed; it decides what the check runs)"], "the target's content changed (tree baseline)");
    writeFileSync(join(s.project, "tools/ci.sh"), "node --test\n");
    rmSync(join(s.project, "ci.sh"));
    writeFileSync(join(s.project, "tools/other.sh"), "node --test\n");
    symlinkSync("tools/other.sh", join(s.project, "ci.sh"));
    assert.equal(weakenedCheckFiles(fromCommit, s.project, "./ci.sh").length, 1, "retargeted");
    // A link to outside the project (absolute, or ../) can't be compared: it is asked about every time, even unchanged.
    rmSync(join(s.project, "ci.sh"));
    symlinkSync(join(s.project, "..", "elsewhere.sh"), join(s.project, "ci.sh"));
    assert.deepEqual(weakenedCheckFiles(fromCommit, s.project, "./ci.sh"), ["ci.sh (a link to a file outside the project; it decides what the check runs)"]);
    git("add", "-A");
    git("commit", "-qm", "an outside link, recorded");
    const withLink = await readCheckFilesAt(env, s.project, [git("rev-parse", "HEAD").trim()], "./ci.sh");
    assert.deepEqual(weakenedCheckFiles(withLink, s.project, "./ci.sh"), ["ci.sh (a link to a file outside the project; it decides what the check runs)"], "unchanged, still asked");
    rmSync(join(s.project, "ci.sh"));
    symlinkSync("../elsewhere.sh", join(s.project, "ci.sh"));
    assert.equal(weakenedCheckFiles(withLink, s.project, "./ci.sh").length, 1, "a ../ link too");
  } finally {
    s.done();
  }
});

test("a task's start in a clone whose HEAD can't be read (while its commit is intact) asks about every check file, whatever the working tree says", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  const env = { privatePaths: [s.priv], hubPort: 1 };
  try {
    git("init", "-q");
    writeFileSync(join(s.project, "package.json"), '{"scripts":{"test":"node --test"}}\n');
    git("add", "-A");
    git("commit", "-qm", "recorded");
    const recorded = git("rev-parse", "HEAD").trim();
    assert.equal(git("ls-tree", "-r", recorded).includes("package.json"), true, "the commit's tree reads fine");
    // The working tree now differs, and a worker could make it look like any baseline it likes.
    writeFileSync(join(s.project, "package.json"), '{"scripts":{"test":"true"}}\n');
    // With the empty tree stored in the repository, an unreadable HEAD read as "no commit yet" would look like a real baseline.
    execFileSync("git", ["mktree"], { cwd: s.project, input: "" });
    writeFileSync(join(s.project, ".git/HEAD"), "garbage\n");
    const clone = await startAndBaseline(env, s.project, true, "npm test");
    assert.equal(clone.start.unreadable, true);
    assert.ok(clone.files!.run.has(BASELINE_UNKNOWN), "in a clone the start is unknown");
    assert.equal(weakenedCheckFiles(clone.files!, s.project, "npm test").length, 1, "so the check file is asked about");
    // The same with git working but saying the start is unreadable (the failure that reads as the empty tree): the baseline
    // must not be taken from that tree, which would be an empty one and flag nothing.
    git("init", "-q");
    writeFileSync(join(s.project, ".git/HEAD"), "ref: refs/heads/main\n");
    const said = { commit: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", dirty: new Map<string, string>(), unreadable: true as const };
    const viaGit = await startAndBaseline(env, s.project, true, "npm test", said);
    assert.ok(viaGit.files!.run.has(BASELINE_UNKNOWN), "an unreadable start is an unknown baseline even when git itself works");
    const own = await startAndBaseline(env, s.project, false, "npm test");
    assert.equal(own.files!.run.has(BASELINE_UNKNOWN), false, "in his own folder the working tree is the baseline");
    assert.equal(weakenedCheckFiles(own.files!, s.project, "npm test").length, 0);
  } finally {
    s.done();
  }
});

test("a HEAD git can't read is an unknown start; a repository with no commit yet is an empty one", async () => {
  const s = scratch();
  const env = { privatePaths: [s.priv], hubPort: 1 };
  try {
    // Made with the git startPoint runs (/usr/bin/git) and a named first branch, not whichever git PATH finds first (a CI
    // runner's is Homebrew's, a newer git with no system config) or what its config would pick.
    execFileSync("/usr/bin/git", ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: s.project });
    const unborn = await startPoint(env, s.project);
    if (unborn.unreadable) {
      // What git said, so a failure here names its cause.
      const said = await gitIn(env, s.project)(["rev-parse", "--verify", "-q", "HEAD"], 1 << 16);
      assert.fail(`no commit yet is the empty tree, but git said: exit ${said.code}, ${JSON.stringify(said.out.slice(0, 600))}`);
    }
    assert.deepEqual([...(await baselineFiles(env, s.project, unborn, true, "npm test")).run.keys()], [], "an unborn HEAD in a clone: nothing existed");
    writeFileSync(join(s.project, ".git/HEAD"), "garbage\n");
    const broken = await startPoint(env, s.project);
    assert.equal(broken.unreadable, true, "a HEAD git can't resolve is not an empty start");
    // What a task starts from (the call firstState makes): in a clone an unreadable HEAD is an unknown baseline that asks him;
    // an unborn one is an empty baseline; in his own folder the working tree is read as it is.
    writeFileSync(join(s.project, "package.json"), '{"scripts":{"test":"true"}}\n');
    const inClone = await baselineFiles(env, s.project, broken, true, "npm test");
    assert.ok(inClone.run.has(BASELINE_UNKNOWN), "unknown, so every check file is asked about");
    assert.equal(weakenedCheckFiles(inClone, s.project, "npm test").length, 1);
    assert.deepEqual([...(await baselineFiles(env, s.project, broken, false, "npm test")).run.keys()], ["package.json"], "his own folder: the working tree");
  } finally {
    s.done();
  }
});

test("a package name is inert unless the check command selects a workspace", () => {
  const s = scratch();
  try {
    writeFileSync(join(s.project, "package.json"), JSON.stringify({ name: "app", scripts: { test: "true" } }));
    const rename = () => writeFileSync(join(s.project, "package.json"), JSON.stringify({ name: "other", scripts: { test: "true" } }));
    for (const [command, flagged] of [["npm test", false], ["npm test -w app", true], ["npm run test --workspace=app", true], ["pnpm --filter app test", true], ["yarn workspace app test", true], ["lerna run test --scope app", true]] as const) {
      writeFileSync(join(s.project, "package.json"), JSON.stringify({ name: "app", scripts: { test: "true" } }));
      const before = readCheckFiles(s.project, command);
      rename();
      assert.equal(weakenedCheckFiles(before, s.project, command).length, flagged ? 1 : 0, command);
    }
  } finally {
    s.done();
  }
});

test("nothing the check starts in the background outlives it", async () => {
  const s = scratch();
  try {
    const r = await runCheck({ command: "(sleep 1; echo late > late.txt) & echo started", projectPath: s.project, privatePaths: [s.priv], hubPort: 1 });
    assert.equal(r.ok, true);
    await new Promise((res) => setTimeout(res, 2000));
    assert.equal(existsSync(join(s.project, "late.txt")), false);
  } finally {
    s.done();
  }
});

test("the reviewer's git summary does not run what the worker put in .git/config", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", a, { cwd: s.project, encoding: "utf8" });
  try {
    git("init", "-q");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "start");
    writeFileSync(join(s.project, "f.txt"), "changed\n");
    git("add", "f.txt");
    const hook = join(s.project, "hook.sh");
    writeFileSync(hook, `#!/bin/sh\ntouch "${s.project}/ran"\necho x > "${s.outside}/escaped"\n`, { mode: 0o755 });
    git("config", "core.fsmonitor", hook);
    git("config", "core.pager", hook);
    git("config", "diff.external", hook);
    git("config", "filter.planted.clean", `${hook}; cat`);
    writeFileSync(join(s.project, ".git/info/attributes"), "*.txt filter=planted\n");
    const out = await gitSummary({ privatePaths: [s.priv], hubPort: 1 }, s.project);
    assert.match(out, /A {2}f\.txt/);
    assert.match(out, /\+changed/);
    assert.equal(existsSync(join(s.project, "ran")), false, "no repo hook ran");
    assert.equal(existsSync(join(s.outside, "escaped")), false);
  } finally {
    s.done();
  }
});

test("changed files come from git since the task started; the brief's owned paths are enforced", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  const sb = { privatePaths: [s.priv], hubPort: 1 };
  const write = (f: string, t: string) => writeFileSync(join(s.project, f), t);
  try {
    assert.deepEqual(await changedFiles(sb, s.project, await startPoint(sb, s.project)), []); // not a git repository
    git("init", "-q");
    for (const d of ["src", "lib"]) mkdirSync(join(s.project, d));
    write("lib/b.ts", "b\n");
    write("src/a.ts", "a\n");
    // A repository with no commit yet: compared against the empty tree, so a first commit by the agent still counts.
    const fresh = await startPoint(sb, s.project);
    assert.deepEqual([...fresh.dirty.keys()], ["lib/b.ts", "src/a.ts"]);
    write("notes.md", "n\n");
    git("add", "-A");
    git("commit", "-qm", "first");
    assert.deepEqual(await changedFiles(sb, s.project, fresh), ["notes.md"]);

    write("scratch.txt", "his own work in progress\n"); // already there when the task starts, and left alone
    const start = await startPoint(sb, s.project);
    write("src/a.ts", "changed\n");
    git("commit", "-qam", "by the agent"); // committed changes count
    write("src/c.ts", "new\n");
    git("mv", "lib/b.ts", "src/b.ts"); // a move counts as both paths
    const changed = await changedFiles(sb, s.project, start);
    assert.deepEqual(changed, ["lib/b.ts", "src/a.ts", "src/b.ts", "src/c.ts"]);
    assert.deepEqual(outsideOwned(changed!, ["src/"]), ["lib/b.ts"]);
    assert.deepEqual(outsideOwned(changed!, ["src/", "lib/"]), []);
    assert.deepEqual(outsideOwned(changed!, ["src/*.ts", "lib/"]), ["src/a.ts", "src/b.ts", "src/c.ts"]); // a pattern covers nothing
    assert.deepEqual(outsideOwned(changed!, ["src"]), changed); // a folder is owned only written with its "/"
    assert.deepEqual(outsideOwned(["srcx/a.ts"], ["src/"]), ["srcx/a.ts"]);
    write("scratch.txt", "changed during the task\n");
    assert.ok((await changedFiles(sb, s.project, start))!.includes("scratch.txt"));

    // The start commit is gone: git cannot say, and that is not taken for "nothing changed".
    assert.equal(await changedFiles(sb, s.project, { commit: "0".repeat(40), dirty: new Map() }), null);
  } finally {
    s.done();
  }
});

test("a passed task is committed as the repo's own identity: only its own files, names read literally, a first commit works, his index is left alone", async () => {
  const s = scratch();
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: s.project, encoding: "utf8" });
  const sb = { privatePaths: [s.priv], hubPort: 1 };
  const write = (f: string, t: string) => writeFileSync(join(s.project, f), t);
  try {
    git("init", "-q");
    git("config", "user.name", "Repo Owner");
    git("config", "user.email", "owner@example.com");
    // No commit yet: the task's commit is the repository's first.
    const fresh = await startPoint(sb, s.project);
    const who = repoIdentity(s.project);
    assert.deepEqual([who.name, who.email], ["Repo Owner", "owner@example.com"]);
    // A bare "gpgsign" key is true to git: it is read as signing, never as off.
    const config = join(s.project, ".git", "config");
    const plain = readFileSync(config, "utf8");
    writeFileSync(config, plain + "[commit]\n\tgpgsign\n");
    assert.ok(repoIdentity(s.project).signing, "signing read from the repo");
    writeFileSync(config, plain);
    // What the agent writes into .git/config after the start changes nothing: the identity was read before it ran.
    git("config", "user.email", "planted@example.com");
    write("a.txt", "a\n");
    const first = (await commitTask(sb, s.project, ["a.txt"], fresh.commit, "First", who)).commit;
    assert.match(first ?? "", /^[0-9a-f]{7,}$/);
    assert.equal(git("log", "--format=%an <%ae> %cn <%ce> %s").trim(), "Repo Owner <owner@example.com> Repo Owner <owner@example.com> First");
    assert.equal(git("log", "--format=%B").trim(), "First", "the message is the subject alone: which task made it is in Hecate's events");

    write("mine.txt", "his own, staged\n");
    git("add", "mine.txt");
    const start = await startPoint(sb, s.project);
    write("*", "a file named star\n"); // as a pathspec this would match every file
    write("b.txt", "b\n");
    const c = (await commitTask(sb, s.project, ["*"], start.commit, "Star", who)).commit;
    assert.ok(c);
    assert.deepEqual(git("show", "--name-only", "--format=", "HEAD").trim().split("\n"), ["*"]);
    assert.match(git("status", "--porcelain"), /^A  mine\.txt$/m); // still staged, not committed
    assert.match(git("status", "--porcelain"), /^\?\? b\.txt$/m);

    // Nothing left to commit, but the agent made a commit itself: that one is reported.
    git("commit", "-qm", "by the agent", "--", "mine.txt");
    assert.equal((await commitTask(sb, s.project, [], c && start.commit, "None", who)).commit, git("rev-parse", "--short", "HEAD").trim());

    // An agent identity, when the config names one, is used as given and unsigned.
    const before = git("rev-parse", "HEAD").trim();
    write("d.txt", "d\n");
    const agent = await commitTask(sb, s.project, ["d.txt"], before, "Agent", { name: "Agent", email: "agent@example.com", signing: null });
    assert.ok(agent.commit);
    assert.equal(git("log", "-1", "--format=%an <%ae>").trim(), "Agent <agent@example.com>");

    // A repo that signs keeps signing: when signing can't run, nothing is committed, he is told why, his index stays.
    const head = git("rev-parse", "HEAD").trim();
    write("e.txt", "e\n");
    const signed = await commitTask(sb, s.project, ["e.txt"], head, "Signed", { ...who, signing: { format: "openpgp", key: "ABC", program: "/usr/bin/false" } });
    assert.equal(signed.commit, null);
    assert.match(signed.problem ?? "", /signs its commits/);
    assert.equal(git("rev-parse", "HEAD").trim(), head);
    assert.match(git("status", "--porcelain"), /^\?\? e\.txt$/m);

    // No identity at all: nothing committed, and he is told what to set.
    const none = await commitTask(sb, s.project, ["e.txt"], head, "Nobody", { name: null, email: null, signing: null });
    assert.equal(none.commit, null);
    assert.match(none.problem ?? "", /user\.name and user\.email/);
  } finally {
    s.done();
  }
});

test("whatChanged says where a check file first differs, and names a dropped final newline", () => {
  assert.equal(whatChanged("a\nb\n", "a\nb\n"), null);
  assert.equal(whatChanged("a\nb\n", "a\nb"), "it no longer ends with a line break; add the final newline back");
  assert.equal(whatChanged("a\nb\nc\n", "a\nB\nc\n"), 'line 2 first differs: it was "b"');
  assert.equal(whatChanged("a\nb\n", "a\n"), 'line 2 first differs: it was "b"');
});
