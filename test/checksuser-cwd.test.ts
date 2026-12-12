// The first real self-test failed with "getcwd: cannot access parent directories: Permission denied": the one-liner never
// changes directory, so setup, its self-test and Hecate's own `sudo -n -u _hecatecheck <wrapper>` all start in the caller's
// folder (his home, or a folder under it), which the checks user cannot enter. These tests start the wrapper (and setup's and
// uninstall's startup) in a folder whose PARENT has lost its search bit, the way a home folder looks to another user: the
// process has a cwd it can no longer resolve (getcwd fails with "Permission denied"), without sudo or a second user.
// Method: `sh -c 'cd <child> && chmod 000 <parent> && exec <program>'`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { RUN_SOURCE, SOURCE, mkJob, resultOf, rig, runWrapper } from "./checksuser-rig.ts";

/** A cwd that no longer resolves: a folder inside a parent with no permissions. Returns the pieces; call restore() before removing. */
function brokenCwd() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hecate-cwd-")));
  const parent = join(base, "home");
  const child = join(parent, "work");
  mkdirSync(child, { recursive: true });
  // The folder itself is closed too (his home is drwxr-x--- for another user): macOS cp -R fails with "cp: current working
  // directory: Permission denied" when its own cwd cannot be read, which is what stopped his first self-test.
  return { base, parent, child, restore: () => { chmodSync(parent, 0o700); chmodSync(child, 0o700); rmSync(base, { recursive: true, force: true }); } };
}

/** Runs `sh <script> <args>` with the broken folder as cwd. */
function inBroken(b: ReturnType<typeof brokenCwd>, script: string, args: string[], input?: string, env: Record<string, string> = {}) {
  const r = spawnSync("/bin/sh", ["-c", 'cd "$1" && /bin/chmod 000 "$1" "$2" && shift 2 && exec /bin/sh "$@"', "sh", b.child, b.parent, script, ...args], { input, encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...env }, timeout: 120_000 });
  return { code: r.status, out: r.stdout + r.stderr };
}

test("the control: a cwd whose parent cannot be searched really makes the shell complain, as it did on his Mac", () => {
  const b = brokenCwd();
  try {
    const probe = join(b.base, "probe.sh");
    writeFileSync(probe, "pwd -P 2>&1; echo done\n");
    const r = inBroken(b, probe, []);
    assert.match(r.out, /(getcwd|cannot access parent directories|Permission denied)/);
  } finally {
    b.restore();
  }
});

test("the wrapper runs a job correctly when its cwd is a folder it cannot resolve (it changes to / first)", () => {
  const r = rig();
  const b = brokenCwd();
  try {
    const id = mkJob(r, { command: "echo hi > out.txt; pwd" });
    const run = inBroken(b, r.runPath, [], id);
    assert.equal(run.code, 0, run.out);
    // (The shell itself says one thing at its own start-up, before any line of the script runs; nothing after that.)
    assert.doesNotMatch(run.out, /chdir:|job-working-directory/);
    assert.ok((run.out.match(/getcwd/g) ?? []).length <= 1, run.out);
    assert.equal(resultOf(r, id), "ran 0");
    assert.ok(run.out.split("\n").some((l) => l.endsWith("/src")), "the command ran in its own copy of the tree");
  } finally {
    b.restore();
    r.cleanup();
  }
});

/**
 * The dry runs' test settings (as test/checksuser-setup.test.ts uses them): an empty folder for /, and stand-ins for dscl,
 * xcode-select, defaults and ps. Without them the exit code would also say whether this Mac is ready for the checks user
 * (Xcode selected in a root-owned app, its licence accepted, nothing in the way), which a CI runner is not; the cwd is
 * what these tests are about. The stand-ins sit outside the closed folder.
 */
function standIns(base: string): Record<string, string> {
  const root = join(base, "root");
  const fake = join(base, "fake");
  mkdirSync(root);
  mkdirSync(fake);
  writeFileSync(join(fake, "dscl"), '#!/bin/sh\ncase "$1 $2" in ". -list") exit 0;; ". -read") exit 56;; esac\necho "dscl: unexpected call: $*" >&2; exit 99\n', { mode: 0o755 });
  writeFileSync(join(fake, "xcode-select"), "#!/bin/sh\necho /Applications/Xcode.app/Contents/Developer\n", { mode: 0o755 });
  writeFileSync(join(fake, "defaults"), "#!/bin/sh\necho 27.0\n", { mode: 0o755 });
  writeFileSync(join(fake, "ps"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return { HC_TEST_PREFIX: root, HC_TEST_DSCL: join(fake, "dscl"), HC_TEST_XCODE_SELECT: join(fake, "xcode-select"), HC_TEST_DEFAULTS: join(fake, "defaults"), HC_TEST_PS: join(fake, "ps"), HC_TEST_USER: userInfo().username };
}

test("setup's and uninstall's dry runs print no getcwd complaint from a cwd that cannot be resolved, and say where they ran from", () => {
  for (const script of ["setup", "uninstall"]) {
    const b = brokenCwd();
    try {
      // (--update: the installed wrapper differs from this repo's, so a plain dry run of setup refuses by design.)
      const out = inBroken(b, join(SOURCE, script), script === "setup" ? ["--dry-run", "--update"] : ["--dry-run"], undefined, standIns(b.base));
      assert.match(out.out, /Preflight passed/, `${script}: ${out.out.slice(0, 1200)}`);
      assert.equal(out.code, 0, out.out.slice(0, 400));
      assert.doesNotMatch(out.out, /chdir:/, `${script}: ${out.out.slice(0, 400)}`);
      assert.ok((out.out.match(/getcwd/g) ?? []).length <= 1, `${script}: ${out.out.slice(-600)}`);
    } finally {
      b.restore();
    }
  }
  // Both scripts leave the caller's folder before anything else (REPO_DIR is read first, from $0).
  for (const script of ["setup", "uninstall", "run"]) {
    const text = readFileSync(join(SOURCE, script), "utf8");
    assert.match(text, /^cd \/ 2>\/dev\/null \|\| /m, `${script} changes to / itself`);
  }
  // Hecate's own call into the wrapper does not inherit the hub's folder either.
  assert.match(readFileSync(join(SOURCE, "..", "src/runner/checksuser.ts"), "utf8"), /env: \{ PATH: "\/usr\/bin:\/bin" \}, cwd: "\/" \}\);\n\s+let out = ""/);
});

test("the control: from such a cwd the real cp -R fails the way his first self-test did", () => {
  const b = brokenCwd();
  try {
    writeFileSync(join(b.base, "a"), "x");
    const probe = join(b.base, "probe.sh");
    writeFileSync(probe, `/bin/cp -cRP ${b.base}/a ${b.base}/dst 2>&1; echo rc=$?\n`);
    const r = inBroken(b, probe, []);
    assert.match(r.out, /cp: current working directory: Permission denied/);
  } finally {
    b.restore();
  }
});

test("setup's post-check membership loop, started from that cwd after setup's own first lines, runs; from the caller's cwd it does not", () => {
  const text = readFileSync(join(SOURCE, "setup"), "utf8");
  const a = text.indexOf("  for g in staff admin _developer; do");
  const loop = text.slice(a, text.indexOf("\n  done\n", a) + 7);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-dsmcwd-")));
  const b = brokenCwd();
  try {
    // A dsmemberutil stand-in that, like cp, cannot work from a folder it cannot read; otherwise it prints the real "no".
    const tool = join(dir, "dsmemberutil");
    writeFileSync(tool, "#!/bin/sh\n/bin/pwd -P >/dev/null 2>&1 || { echo 'cannot read the current directory' >&2; exit 1; }\necho 'user is not a member of the group'\n", { mode: 0o755 });
    // setup's own opening line that leaves the caller's folder, copied from the script (main has none), then the loop.
    const cdLine = text.split("\n").find((l) => /^cd \/ /.test(l)) ?? "";
    const body = ["USER_NAME=_hecatecheck", 'ok() { echo "PASS $1"; }; bad() { echo "FAIL $1"; }', cdLine, loop.replace(/\/usr\/(?:s?bin)\/dsmemberutil/g, tool)].join("\n");
    const script = join(dir, "post.sh");
    writeFileSync(script, body);
    const r = inBroken(b, script, []);
    assert.deepEqual(r.out.split("\n").filter((l) => /^(PASS|FAIL) /.test(l)).map((l) => l.split(" ")[0]), ["PASS", "PASS", "PASS"], r.out);
    // Control: without the opening line the same loop fails from that folder.
    chmodSync(b.parent, 0o700);
    chmodSync(b.child, 0o700);
    writeFileSync(script, body.replace(cdLine, ""));
    const c = inBroken(b, script, []);
    assert.deepEqual(c.out.split("\n").filter((l) => /^(PASS|FAIL) /.test(l)).map((l) => l.split(" ")[0]), ["FAIL", "FAIL", "FAIL"], c.out);
    assert.ok(cdLine.startsWith("cd /"), "setup has the opening line");
  } finally {
    b.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the wrapper says why a tree could not be copied, once, in one line", () => {
  const r = rig();
  try {
    const id = mkJob(r, { files: { "a.txt": "x" } });
    // cp stand-in that fails with a noisy, multi-line message, first in the wrapper's PATH.
    const bin = join(r.base, "bin");
    mkdirSync(bin);
    const text = readFileSync(RUN_SOURCE, "utf8");
    const edited = text.replace('/bin/cp -cRP "$J/tree"', `${bin}/cp -cRP "$J/tree"`);
    assert.notEqual(edited, text, "the copy line is where the test expects it");
    writeFileSync(join(bin, "cp"), "#!/bin/sh\necho 'cp: first error line' >&2\nfor i in 1 2 3 4 5; do echo \"cp: more $i\" >&2; done\nexit 1\n", { mode: 0o755 });
    // (The installed copy in the rig's own folder: the wrapper starts its second stage from there.)
    writeFileSync(r.runPath, readFileSync(r.runPath, "utf8").replace('/bin/cp -cRP "$J/tree"', `${bin}/cp -cRP "$J/tree"`), { mode: 0o755 });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, `${res.out}${res.err}`);
    assert.equal((res.err.match(/hecate-check: cannot run/g) ?? []).length, 1);
    assert.match(res.err, /the tree could not be copied: cp: first error line\n/);
    assert.doesNotMatch(res.err, /more 1/);
    assert.match(resultOf(r, id) ?? "", /^cannot the tree could not be copied: cp: first error line$/);
  } finally {
    r.cleanup();
  }
});

test("every tool the scripts name by an absolute path exists on this Mac (the first real run asked for dsmemberutil in /usr/sbin)", () => {
  for (const name of ["setup", "uninstall", "run"]) {
    const text = readFileSync(join(SOURCE, name), "utf8");
    const missing = [...new Set(text.match(/\/(?:usr\/)?s?bin\/[A-Za-z0-9_.-]+/g) ?? [])].filter((p) => !existsSync(p));
    assert.deepEqual(missing, [], `${name}`);
  }
});

test("setup's membership check passes only dsmemberutil's own 'is not a member' answer with exit 0, and fails closed on a member, another text, a failure or a missing tool", () => {
  const text = readFileSync(join(SOURCE, "setup"), "utf8");
  const a = text.indexOf("  for g in staff admin _developer; do");
  const loop = text.slice(a, text.indexOf("\n  done\n", a) + 7);
  assert.ok(a > 0 && loop.includes("dsmemberutil"));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-dsm-")));
  try {
    const verdict = (fake: string | null) => {
      const tool = join(dir, "dsmemberutil");
      rmSync(tool, { force: true });
      if (fake !== null) writeFileSync(tool, `#!/bin/sh\n${fake}\n`, { mode: 0o755 });
      // The real path swapped for the stand-in (on the old code the path is /usr/sbin: still swapped, so the stand-in is what runs).
      const script = ["USER_NAME=_hecatecheck", 'ok() { echo "PASS $1"; }; bad() { echo "FAIL $1"; }', loop.replace(/\/usr\/(?:s?bin)\/dsmemberutil/g, tool)].join("\n");
      return spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" }).stdout.trim().split("\n").filter((l) => /^(PASS|FAIL) /.test(l)).map((l) => l.split(" ")[0]);
    };
    // What this Mac prints (read from the real tool): "user is not a member of the group" and exit 0; a member: "user is a member of the group".
    assert.deepEqual(verdict("echo 'user is not a member of the group'"), ["PASS", "PASS", "PASS"]);
    assert.deepEqual(verdict("echo 'user is a member of the group'"), ["FAIL", "FAIL", "FAIL"]);
    assert.deepEqual(verdict("echo 'user is not a member of the group'; exit 3"), ["FAIL", "FAIL", "FAIL"], "a failing exit status");
    assert.deepEqual(verdict("echo 'The group x cannot be found'; echo 'There was an unknown error.'; exit 7"), ["FAIL", "FAIL", "FAIL"]);
    assert.deepEqual(verdict("echo 'something it is not a member of, maybe'"), ["FAIL", "FAIL", "FAIL"], "another text that holds the words");
    assert.deepEqual(verdict(""), ["FAIL", "FAIL", "FAIL"], "no output");
    assert.deepEqual(verdict(null), ["FAIL", "FAIL", "FAIL"], "a missing tool");
    // The path it names is the real tool's.
    assert.match(loop, /\/usr\/bin\/dsmemberutil/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
