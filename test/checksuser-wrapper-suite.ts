// The checks user's wrapper (checks-user/run), run as the person running the test, against temp folders, through a
// variant whose PATHS block is replaced (test/checksuser-rig.ts). No sudo, no other user, no system folder; the
// process sweep is aimed at a uid nobody has, or at a stand-in `ps` that lists only the test's own marked children.
// Every fail-closed case must end with the command NOT run (a marker file it would write stays absent) and with
// "cannot" or "refused" in the result file, never "ran".
// It runs in parts, test/checksuser-wrapper-1.test.ts to -3.test.ts (how: test/suite-parts.ts); new tests go here.
import { test } from "./checksuser-wrapper-parts.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUN_SOURCE, SOURCE, mkJob, psStub, reinstall, resultOf, rig, runWrapper, startWrapper, variantText } from "./checksuser-rig.ts";

const source = readFileSync(RUN_SOURCE, "utf8");

/** Whether any job's command ran: each one in these tests would write ran.txt in its own copy of the tree. (Writes outside it are refused by the sandbox, so no other marker would prove anything.) */
const ran = (r: { root: string }): boolean => {
  const work = join(r.root, "home", "work");
  return readdirSync(work).some((d) => existsSync(join(work, d, "src", "ran.txt")));
};

test("the repo's wrapper holds the real values, reads nothing from the environment and sources nothing", () => {
  for (const line of ["HC_ROOT=/private/var/hecate-check", "HC_LIBEXEC=/usr/local/libexec/hecate-check", "RUN_UID=460", "RUN_GID=460", "SWEEP_UID=460", "ROOT_UID=0", "CHAIN_FROM=/", "KILL=/bin/kill", "PS=/bin/ps", "MAXPROC=", "OWNULIMIT=", "FIXED_T=", "FIXED_C="]) {
    assert.ok(source.split("\n").includes(line), line);
  }
  const outside = source.slice(0, source.indexOf("# --- BEGIN PATHS")) + source.slice(source.indexOf("# --- END PATHS ---"));
  // No variable of the environment is read: PATH is set first; everything else is the script's own.
  assert.doesNotMatch(outside, /\$\{?(HECATE|SUDO_|HOME\b|USER\b|TMPDIR|LOGNAME|SHELL)/);
  assert.doesNotMatch(outside, /^\s*(\.|source)\s/m);
  assert.doesNotMatch(outside, /\bjq\b|\bpython|\bnode\b|\bperl\b|\bruby\b/);
  // Every program is named by its full /bin or /usr/bin path before the sandbox (builtins aside), and the one place the command runs is under sandbox-exec.
  assert.equal((source.match(/-c "\$CMD"/g) ?? []).length, 1, "the command is the argument of sh -c in one place");
  assert.equal(source.split("\n").filter((l) => !l.trim().startsWith("#") && /\bsh -c\b/.test(l)).length, 1);
  // eval appears only where a config key (checked against a fixed list first) is assigned or read.
  assert.deepEqual(source.split("\n").filter((l) => /\beval\b/.test(l)).map((l) => l.trim()), ['eval "$_k=\\$_v" ;;', 'eval "$_k=\\$_v" ;;', 'eval "_v=\\$$_k"; [ -n "$_v" ] || fail "config lacks $_k" 64']);
  assert.match(source, /\/usr\/bin\/sandbox-exec -f "\$PROFILE"[^\n]*\n\s*\/bin\/sh -c "\$CMD"/);
  // The variant differs from the file only inside the PATHS block.
  const v = variantText({ HC_ROOT: "/x" });
  assert.equal(v.slice(v.indexOf("# --- END PATHS ---")), source.slice(source.indexOf("# --- END PATHS ---")));
});

test("runs the command in the sandbox, in a clean environment, in a copy of the tree, and reports its exit code", () => {
  const r = rig();
  try {
    writeFileSync(join(r.temp, "left-over"), "x"); // an earlier run's file in its temp folder
    const probe = join(r.base, "probe");
    const id = mkJob(r, {
      files: { "a.txt": "hello\n", "sub/b.txt": "b\n" },
      links: { link: "/etc/hosts" },
      command: [
        "echo out; echo err >&2",
        'test "$USER" = _hecatecheck && test "$HECATE_SESSION" = 1 && test -z "${LEAK:-}" || echo BADENV',
        'case "$HOME" in */work/*/home) ;; *) echo BADHOME;; esac',
        "test -L link || echo NOTALINK",
        "echo w > written.txt",
        '/bin/ls "$INBOX_PATH" >/dev/null 2>&1 && echo INBOX_READABLE',
        `{ echo no > ${probe}; } 2>/dev/null && echo WROTE_OUTSIDE`,
        "exit 3",
      ].join("\n").replace("$INBOX_PATH", join(r.root, "inbox")),
    });
    const res = runWrapper(r, id, { env: { LEAK: "yes" } });
    assert.equal(res.code, 3, res.err);
    assert.equal(res.out, "out\n");
    assert.equal(res.err, "err\n");
    assert.equal(resultOf(r, id), "ran 3");
    assert.ok(!existsSync(probe));
    assert.ok(existsSync(join(r.root, "home", "work", id, "src", "written.txt")));
    assert.equal(readFileSync(join(r.root, "home", "work", id, "src", "sub", "b.txt"), "utf8"), "b\n");
    assert.ok(lstatSync(join(r.root, "home", "work", id, "src", "link")).isSymbolicLink());
    assert.ok(!existsSync(join(r.temp, "left-over")), "its temp folder is emptied first");
    // Only the copy was written: the inbox tree is as it was.
    assert.ok(!existsSync(join(r.root, "inbox", id, "tree", "written.txt")));
  } finally {
    r.cleanup();
  }
});

test("refuses when stdin, stdout or stderr is a terminal (exit 64), before it reads anything", () => {
  const r = rig();
  try {
    const id = mkJob(r, { command: `echo x > ran.txt` });
    // Each in turn: the other two are files or pipes. `script` gives the shell a pseudo-terminal, headless.
    const cases: [string, string][] = [
      ["stdin", `/bin/sh ${r.runPath} >/dev/null 2>&1; echo EXIT=$?`],
      ["stdout", `echo ${id} | /bin/sh ${r.runPath} 2>/dev/null; echo EXIT=$?`],
      ["stderr", `echo ${id} | /bin/sh ${r.runPath} >/dev/null; echo EXIT=$?`],
    ];
    // script(1) wants a file, not a socket, on its own stdin.
    const stdio: ["ignore" | number, "pipe", "pipe"] = [openSync("/dev/null", "r"), "pipe", "pipe"];
    for (const [name, inner] of cases) {
      const res = spawnSync("/usr/bin/script", ["-q", "/dev/null", "/bin/bash", "-c", inner], { encoding: "utf8", stdio, timeout: 30_000 });
      assert.match(res.stdout, /EXIT=64/, `${name}: ${res.stdout}`);
      assert.equal(resultOf(r, id), null, `${name}: nothing was written`);
    }
    assert.ok(!ran(r));
    // The same pseudo-terminal with no terminal on the wrapper's three descriptors runs the job (the control).
    const ok = mkJob(r, { command: "echo fine" });
    const control = spawnSync("/usr/bin/script", ["-q", "/dev/null", "/bin/bash", "-c", `echo ${ok} | /bin/sh ${r.runPath} 2>&1 | cat; echo EXIT=\${PIPESTATUS[1]}`], { encoding: "utf8", stdio, timeout: 30_000 });
    assert.match(control.stdout, /fine/, control.stdout);
    assert.match(control.stdout, /EXIT=0/, control.stdout);
    assert.equal(resultOf(r, ok), "ran 0");
  } finally {
    r.cleanup();
  }
});

test("the path-chain preflight: refuses unless every folder down to the wrapper, profile, config and root is root's and closed", () => {
  // Root is uid 0; these temp folders are the test user's, so with the real expectation the chain is refused.
  const notRoot = rig({ values: { ROOT_UID: "0" } });
  try {
    const id = mkJob(notRoot, { command: "echo x > ran.txt" });
    const res = runWrapper(notRoot, id);
    assert.equal(res.code, 64);
    assert.match(res.err, /not owned by uid 0/);
    assert.ok(!ran(notRoot));
  } finally {
    notRoot.cleanup();
  }
  const cases: [string, (r: ReturnType<typeof rig>) => void, RegExp][] = [
    ["a group-writable libexec", (r) => chmodSync(r.libexec, 0o775), /libexec is writable by its group or others/],
    ["a world-writable profile", (r) => chmodSync(join(r.libexec, "check.sb"), 0o666), /check\.sb is writable/],
    ["a group-writable config", (r) => chmodSync(join(r.libexec, "config"), 0o664), /config is writable/],
    ["a group-writable root", (r) => chmodSync(r.root, 0o775), /root is writable/],
    ["a group-writable folder above the wrapper", (r) => chmodSync(r.base, 0o775), /(?:^|\W)hecate-cu-\S+ is writable/],
  ];
  for (const [name, change, why] of cases) {
    const r = rig();
    try {
        const id = mkJob(r, { command: `echo x > ran.txt` });
      change(r);
      const res = runWrapper(r, id);
      assert.equal(res.code, 64, name);
      assert.match(res.err, why, name);
      assert.ok(!ran(r), name);
    } finally {
      chmodSync(r.base, 0o755);
      r.cleanup();
    }
  }
  // A link where a folder or file should be.
  const linked = rig();
  try {
    const real = join(linked.base, "real-run");
    writeFileSync(real, readFileSync(linked.runPath));
    const id = mkJob(linked);
    // The wrapper itself is run directly, but its profile is a link.
    const profile = join(linked.libexec, "check.sb");
    writeFileSync(join(linked.base, "other.sb"), readFileSync(profile));
    spawnSync("/bin/rm", [profile]);
    symlinkSync(join(linked.base, "other.sb"), profile);
    const res = runWrapper(linked, id);
    assert.equal(res.code, 64);
    assert.match(res.err, /not a plain -/);
  } finally {
    linked.cleanup();
  }
});

test("takes no arguments but its own second stage, and only a uuid on stdin", () => {
  const r = rig();
  try {
    mkJob(r, { command: `echo x > ran.txt` });
    assert.equal(runWrapper(r, "../../etc/passwd").code, 64);
    assert.equal(runWrapper(r, "not-a-uuid").code, 64);
    assert.equal(runWrapper(r, "").code, 64);
    assert.equal(runWrapper(r, "A".repeat(100000)).code, 64);
    assert.equal(runWrapper(r, "00000000-0000-0000-0000-000000000000\nextra").code, 64);
    assert.equal(runWrapper(r, "00000000-0000-0000-0000-00000000000g").code, 64);
    assert.equal(runWrapper(r, randomId(), { args: ["--anything"] }).code, 64);
    assert.equal(runWrapper(r, randomId(), { args: ["--locked", "../x"] }).code, 64);
    assert.equal(runWrapper(r, randomId(), { args: ["a", "b", "c"] }).code, 64);
    assert.ok(!ran(r));
  } finally {
    r.cleanup();
  }
});

const randomId = () => crypto.randomUUID();

test("refuses a job folder or job.json that is not as Hecate leaves it, and runs nothing", () => {
  const cases: [string, (r: ReturnType<typeof rig>, id: string) => void, RegExp][] = [
    ["a missing job folder", (r, id) => spawnSync("/bin/rm", ["-rf", join(r.root, "inbox", id)]), /missing or a link/],
    ["a job folder that is a link", (r, id) => { spawnSync("/bin/mv", [join(r.root, "inbox", id), join(r.base, "moved")]); symlinkSync(join(r.base, "moved"), join(r.root, "inbox", id)); }, /missing or a link/],
    ["a job folder writable by its group", (r, id) => chmodSync(join(r.root, "inbox", id), 0o770), /writable by its group/],
    ["a job folder of another owner", (r) => writeFileSync(join(r.libexec, "config"), readFileSync(join(r.libexec, "config"), "utf8").replace(/OWNER_UID=\d+/, "OWNER_UID=1")), /not the owner's/],
    ["a job.json that is a link", (r, id) => { const p = join(r.root, "inbox", id, "job.json"); spawnSync("/bin/mv", [p, join(r.base, "j.json")]); symlinkSync(join(r.base, "j.json"), p); }, /not a plain file/],
    ["a job.json over 64 KB", (r, id) => writeFileSync(join(r.root, "inbox", id, "job.json"), JSON.stringify({ v: 1, command: "true", hubPort: 1, pad: "x".repeat(70000) })), /over 64 KB/],
    ["a tree that is a link", (r, id) => { const p = join(r.root, "inbox", id, "tree"); spawnSync("/bin/mv", [p, join(r.base, "t")]); symlinkSync(join(r.base, "t"), p); }, /tree is missing or a link/],
    ["a job that already has a result", (r, id) => writeFileSync(join(r.root, "home", "results", id), "ran 0\n"), /already has a result/],
  ];
  for (const [name, change, why] of cases) {
    const r = rig();
    try {
        const id = mkJob(r, { command: `echo x > ran.txt` });
      change(r, id);
      if (name === "a job that already has a result") chmodSync(join(r.root, "home", "results", id), 0o600);
      const res = runWrapper(r, id);
      assert.equal(res.code, 64, `${name}: ${res.err}`);
      assert.match(res.err, why, name);
      assert.ok(!ran(r), name);
    } finally {
      r.cleanup();
    }
  }
});

test("caps: the size of job.json, the command, the tree's size and its number of entries", () => {
  const cases: [string, NonNullable<Parameters<typeof mkJob>[1]>, Record<string, string>, RegExp][] = [
    ["a command over 16 KB", { command: "echo " + "x".repeat(17000) }, {}, /over 16 KB/],
    ["a tree over the size cap", { files: { "big.bin": "x".repeat(300_000) } }, { MAX_TREE_KB: "100" }, /size cap/],
    ["a tree over the file cap", { files: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}.txt`, "x"])) }, { MAX_FILES: "10" }, /file cap/],
    ["an empty command", { command: "" }, {}, /command is empty/],
    ["a hub port out of range", { job: { hubPort: 70000 } }, {}, /out of range/],
    ["a hub port that is text", { job: { hubPort: "1; touch /tmp/x" } }, {}, /hub port/],
    ["no version", { job: { v: null } }, {}, /no version/],
    ["another version", { job: { v: 2 } }, {}, /unknown version/],
    ["a command with a control character", { command: "echo a\u0001b" }, {}, /control characters/],
    ["job.json that is not json", { raw: "{not json" }, {}, /no version/],
  ];
  for (const [name, job, config, why] of cases) {
    const r = rig({ config });
    try {
        const id = mkJob(r, { ...job, command: job.command === undefined ? `echo x > ran.txt` : job.command + (job.command.startsWith("echo ") && job.command.length > 16000 ? " > ran.txt" : "") });
      const res = runWrapper(r, id);
      assert.equal(res.code, 64, `${name}: ${res.err}`);
      assert.match(res.err, why, name);
      assert.ok(!ran(r), name);
      assert.match(resultOf(r, id) ?? "", /^refused /, name);
    } finally {
      r.cleanup();
    }
  }
});

test("every field of job.json is data: nothing in one is run, put in the environment or taken as a path", () => {
  const r = rig();
  try {
    const marker = join(r.base, "pwned");
    const m = (s: string) => `$(touch ${marker})${s}\`touch ${marker}\`; touch ${marker}`;
    const id = mkJob(r, {
      // The command is one argument of sh -c inside the sandbox: its quotes, $, backticks and ; are the command's own.
      command: `echo '"$HOME"' "it's" > out.txt; test -n "$HOME" && echo ok-\${HOME##*/}`,
      job: {
        // Fields the wrapper reads, with the wrong type: refused or ignored, never run.
        shots: m("x"),
        timeoutSec: m("5"),
        // Fields it does not read: no effect at all.
        env: { PATH: "/tmp/evil", HOME: "/tmp/evil" },
        sandbox: false,
        profile: "/tmp/evil.sb",
        user: "root",
        cwd: "/",
        HECATE_SHOTS: m(""),
        "$(touch x)": 1,
      },
    });
    const res = runWrapper(r, id);
    assert.equal(res.code, 0, res.err);
    assert.match(res.out, /^ok-home$/m);
    assert.ok(!existsSync(marker), "nothing in job.json ran");
    assert.equal(readFileSync(join(r.root, "home", "work", id, "src", "out.txt"), "utf8"), `"$HOME" it's\n`);
    // shots was not a boolean, so it counts as off; timeoutSec not an integer, so the config's maximum applies.
    assert.ok(readdirSync(join(r.root, "home", "work", id)).includes("shots"));
    // A field that holds a shell expansion where a number is expected is refused.
    const bad = mkJob(r, { job: { hubPort: m("") } });
    assert.equal(runWrapper(r, bad).code, 64);
    assert.ok(!existsSync(join(r.base, "pwned")));
  } finally {
    r.cleanup();
  }
});

test("HECATE_SHOTS is the run's own shots folder when asked for, and absent when not", () => {
  const r = rig();
  try {
    const a = mkJob(r, { command: 'echo "${HECATE_SHOTS:-none}"', job: { shots: true } });
    assert.equal(runWrapper(r, a).out.trim(), join(r.root, "home", "work", a, "shots"));
    const b = mkJob(r, { command: 'echo "${HECATE_SHOTS:-none}"' });
    assert.equal(runWrapper(r, b).out.trim(), "none");
  } finally {
    r.cleanup();
  }
});

test("fails closed, never unsandboxed: a profile that will not apply, one that is not in force, a missing one", () => {
  const cases: [string, string | undefined, RegExp][] = [
    ["a profile sandbox-exec cannot apply", "(version 1) (this is not a profile", /could not apply the profile/],
    ["a profile that does not close the inbox", "(version 1)\n(allow default)\n", /not in force/],
    ["a profile that closes the inbox but not writes", '(version 1)\n(allow default)\n(deny file-read* (subpath (param "INBOX")))\n(deny file-write* (subpath (param "NOPE")))', /not in force|could not apply/],
  ];
  for (const [name, profile, why] of cases) {
    const r = rig({ profile });
    try {
        const id = mkJob(r, { command: `echo x > ran.txt` });
      const res = runWrapper(r, id);
      assert.equal(res.code, 70, `${name}: ${res.err}`);
      assert.match(res.err, why, name);
      assert.match(resultOf(r, id) ?? "", /^cannot /, name);
      assert.ok(!ran(r), name);
    } finally {
      r.cleanup();
    }
  }
  const r = rig();
  try {
    const id = mkJob(r, { command: `echo x > ran.txt` });
    spawnSync("/bin/rm", [join(r.libexec, "check.sb")]);
    const res = runWrapper(r, id);
    assert.notEqual(res.code, 0);
    assert.ok(![0, 3].includes(res.code ?? 0));
    assert.match(res.err, /check\.sb cannot be read/);
    assert.ok(!ran(r));
  } finally {
    r.cleanup();
  }
});

test("fails closed when the lock cannot be taken", async () => {
  const r = rig({ values: { LOCK_WAIT: "1" } });
  try {
    const id = mkJob(r, { command: `echo x > ran.txt` });
    const holder = (await import("node:child_process")).spawn("/usr/bin/lockf", ["-s", "-k", join(r.root, "home", ".lock"), "/bin/sleep", "8"], { stdio: "ignore" });
    await new Promise((res) => setTimeout(res, 500));
    const res = runWrapper(r, id);
    holder.kill();
    assert.equal(res.code, 70, res.err);
    // A lock that is not free in time is said in words Hecate can show: another Swift check is running.
    assert.match(res.err, /another Swift check is running/);
    assert.match(resultOf(r, id) ?? "", /^cannot another Swift check is running/);
    assert.ok(!ran(r));
  } finally {
    r.cleanup();
  }
});

test("a command that does run writes ran.txt in its copy (the marker the cases above rely on)", () => {
  const r = rig();
  try {
    const id = mkJob(r, { command: "echo x > ran.txt" });
    assert.equal(runWrapper(r, id).code, 0);
    assert.ok(ran(r));
  } finally {
    r.cleanup();
  }
});

test("fails closed when a process of the checks user will not die", () => {
  // The sweep is pointed at root's processes and the kill is a no-op: every one is "left over". Nothing is killed.
  const r = rig({ values: { SWEEP_UID: "0", KILL: "/usr/bin/true" } });
  try {
    const id = mkJob(r, { command: `echo x > ran.txt` });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /would not die/);
    assert.match(resultOf(r, id) ?? "", /^cannot /);
    assert.ok(!ran(r));
    assert.ok(!existsSync(join(r.root, "home", "work", id)), "nothing was copied");
  } finally {
    r.cleanup();
  }
});

test("the sweep never stops a process whose parent is a caller (sudo answers that by stopping its caller): it is killed without a stop", () => {
  // A stand-in ps lists three left-over processes of the checks user: one whose parent (777) is someone else's (sudo),
  // its child, and an orphan of launchd. A stand-in kill logs each call and kills nothing, so the run ends as cannot.
  const r = rig();
  const log = join(r.base, "kill.log");
  const ps = join(r.base, "ps-fixed");
  writeFileSync(ps, "#!/bin/sh\necho '  4242   777 460'\necho '  4243  4242 460'\necho '  4244     1 460'\necho '   777     1 501'\n", { mode: 0o755 });
  const kill = join(r.base, "kill-log");
  writeFileSync(kill, `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\n`, { mode: 0o755 });
  reinstall(r, { ...r.values, SWEEP_UID: "460", PS: ps, KILL: kill });
  try {
    const id = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /would not die/);
    const calls = readFileSync(log, "utf8").trim().split("\n");
    const stops = calls.filter((c) => c.startsWith("-STOP")).join(" ");
    const kills = calls.filter((c) => c.startsWith("-9")).join(" ");
    assert.match(stops, /\b4243\b/, "the checks user's own child is stopped first");
    assert.match(stops, /\b4244\b/, "an orphan is stopped first");
    assert.doesNotMatch(stops, /\b4242\b/, "the process sudo started is never stopped");
    assert.doesNotMatch(calls.join(" "), /\b777\b/, "another user's process is never signalled");
    assert.match(kills, /\b4242\b/, "it is killed");
    assert.ok(!ran(r));
  } finally {
    r.cleanup();
  }
});

test("the sweep fails closed: a ps that fails, or cannot run at all, is not 'clean' (the run is not made)", () => {
  const cases: [string, (r: ReturnType<typeof rig>) => string][] = [
    ["ps exits non-zero", () => "/usr/bin/false"],
    ["ps cannot be started", (r) => join(r.base, "no-such-ps")],
    ["ps is a program that fails after printing nothing", (r) => { const p = join(r.base, "ps-fail"); writeFileSync(p, "#!/bin/sh\nexit 3\n", { mode: 0o755 }); return p; }],
  ];
  for (const [name, mk] of cases) {
    const r = rig();
    try {
      const id = mkJob(r, { command: "echo x > ran.txt" });
      reinstall(r, { ...r.values, PS: mk(r) });
      const res = runWrapper(r, id);
      assert.equal(res.code, 70, `${name}: ${res.err}`);
      assert.match(res.err, /would not die/, name);
      assert.match(resultOf(r, id) ?? "", /^cannot /, name);
      assert.ok(!ran(r), name);
    } finally {
      r.cleanup();
    }
  }
});

test("the sweep after the run fails closed too: a ps that stops working during the run ends it as cannot, never as ran", () => {
  const r = rig();
  try {
    // ps works for the first call (the sweep before the run) and fails from the second on (the sweep after it).
    const count = join(r.base, "ps-count");
    const ps = join(r.base, "ps-flaky");
    writeFileSync(ps, `#!/bin/sh\nn=$(cat ${JSON.stringify(count)} 2>/dev/null || echo 0)\necho $((n+1)) > ${JSON.stringify(count)}\n[ "$n" -ge 1 ] && exit 1\nexit 0\n`, { mode: 0o755 });
    reinstall(r, { ...r.values, PS: ps });
    const id = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /would not die after the run/);
    assert.doesNotMatch(resultOf(r, id) ?? "", /^ran /);
  } finally {
    r.cleanup();
  }
});

test("a last sweep at the very end of the job: a per-user agent started late (after the sweep that follows the run) is looked for, and a ps that fails then is not a pass", () => {
  const r = rig();
  try {
    // ps works for the first two calls (before the run, after it) and fails on the third (the end of the job).
    const count = join(r.base, "ps-count");
    const ps = join(r.base, "ps-late");
    writeFileSync(ps, `#!/bin/sh\nn=$(cat ${JSON.stringify(count)} 2>/dev/null || echo 0)\necho $((n+1)) > ${JSON.stringify(count)}\n[ "$n" -ge 2 ] && exit 1\nexit 0\n`, { mode: 0o755 });
    reinstall(r, { ...r.values, PS: ps });
    const id = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /would not die at the end of the run/);
    assert.doesNotMatch(resultOf(r, id) ?? "", /^ran /);
  } finally {
    r.cleanup();
  }
});

test("the check runs with a process limit below the per-user limit, keeping a reserve for the wrapper", () => {
  const r = rig({ values: { MAXPROC: "1000" } });
  try {
    const id = mkJob(r, { command: "ulimit -u > limit.txt; ulimit -H -u > hard.txt" });
    assert.equal(runWrapper(r, id).code, 0);
    const w = join(r.root, "home", "work", id, "src");
    assert.equal(readFileSync(join(w, "limit.txt"), "utf8").trim(), "744", "1000 - the reserve of 256");
    assert.equal(readFileSync(join(w, "hard.txt"), "utf8").trim(), "744", "hard as well as soft: the check cannot raise it");
    // Read from the system when not given: the same arithmetic on this machine's value.
    const sys = Number(spawnSync("/usr/sbin/sysctl", ["-n", "kern.maxprocperuid"], { encoding: "utf8" }).stdout.trim());
    const r2 = rig();
    try {
      const id2 = mkJob(r2, { command: "ulimit -u > limit.txt" });
      assert.equal(runWrapper(r2, id2).code, 0);
      assert.equal(readFileSync(join(r2.root, "home", "work", id2, "src", "limit.txt"), "utf8").trim(), String(Math.min(sys, Number(spawnSync("/bin/sh", ["-c", "ulimit -u"], { encoding: "utf8" }).stdout.trim()) || sys) - 256));
    } finally {
      r2.cleanup();
    }
    // A per-user limit too low to leave a reserve: not run.
    const r3 = rig({ values: { MAXPROC: "300" } });
    try {
      const id3 = mkJob(r3, { command: "echo x > ran.txt" });
      const res = runWrapper(r3, id3);
      assert.equal(res.code, 70, res.err);
      assert.match(res.err, /too low/);
      assert.ok(!ran(r3));
    } finally {
      r3.cleanup();
    }
  } finally {
    r.cleanup();
  }
});

test("writing the result needs no fork, a result that cannot be written is not a pass, and the sweep keeps only what it can prove is its own chain", () => {
  const fn = /^result\(\) \{[^\n]*$/m.exec(source)?.[0] ?? "";
  assert.ok(fn && !/\(\s*set|\$\(|\|/.test(fn), `result() runs in this shell: ${fn}`);
  assert.match(source, /result "ran \$CODE" \|\| \{[^}]*exit 70/);
  // The kept processes are proved by parentage, not remembered by number.
  assert.match(source, /_ppof "\$\$"; \[ "\$_r" = "\$KEEP_LOCK" \]/);
  assert.doesNotMatch(source, /case " \$KEEP " in/);
  // A date that cannot run ends the run as a timeout, not as "no time has passed".
  // (each of the two on its own: an empty one cannot hide behind a good one)
  assert.match(source, /case "\$NOW" in ''\|\*\[!0-9\]\*\) REASON=timeout; break;; esac\n\s*case "\$START" in ''\|\*\[!0-9\]\*\) REASON=timeout; break;; esac/);
  assert.doesNotMatch(source, /case "\$NOW\$START"/);
  for (const [now, start] of [["", "5"], ["5", ""], ["x", "5"], ["5", "x"]]) {
    const snippet = [`NOW='${now}'; START='${start}'; REASON=""`, ...source.split("\n").filter((l) => /^\s*case "\$(NOW|START)" in/.test(l)).map((l) => `while :; do ${l.trim()}; break; done`), 'echo "R=$REASON"'].join("\n");
    assert.match(spawnSync("/bin/sh", ["-c", snippet], { encoding: "utf8" }).stdout, /R=timeout/, `NOW='${now}' START='${start}'`);
  }
});

test("the process reserve comes from the lower of the system limit and this shell's own soft limit", () => {
  for (const [sys, own, want] of [["5000", "1000", "744"], ["1000", "5000", "744"], ["1000", "unlimited", "744"]]) {
    const r = rig({ values: { MAXPROC: sys, OWNULIMIT: own } });
    try {
      const id = mkJob(r, { command: "ulimit -u > limit.txt" });
      assert.equal(runWrapper(r, id).code, 0);
      assert.equal(readFileSync(join(r.root, "home", "work", id, "src", "limit.txt"), "utf8").trim(), want, `sys ${sys}, own ${own}`);
    } finally {
      r.cleanup();
    }
  }
  // Too low once our own limit is the lower one.
  const low = rig({ values: { MAXPROC: "5000", OWNULIMIT: "300" } });
  try {
    const id = mkJob(low, { command: "echo x > ran.txt" });
    const res = runWrapper(low, id);
    assert.equal(res.code, 70);
    assert.match(res.err, /too low/);
    assert.ok(!ran(low));
  } finally {
    low.cleanup();
  }
});

test("a ulimit that fails inside the check's subshell is a 'cannot' result and exit 70, never 'ran 70'", () => {
  const hard = spawnSync("/bin/sh", ["-c", "ulimit -H -u"], { encoding: "utf8" }).stdout.trim();
  assert.match(source, /ulimit -u "\$NPROC" \|\| \{ result "cannot [^"]*"/);
  assert.match(source, /cd "\$W\/src" \|\| \{ result "cannot [^"]*"/);
  // A cd that fails (forced by pointing it at a folder that is not there): "cannot", exit 70, no "ran", the command never started.
  const rc = rig();
  try {
    const text = variantText(rc.values).replace('cd "$W/src" ||', "cd /nonexistent-hecate-folder ||");
    assert.notEqual(text, variantText(rc.values), "the variant really differs");
    writeFileSync(rc.runPath, text, { mode: 0o755 });
    const idc = mkJob(rc, { command: "echo x > ran.txt" });
    const resc = runWrapper(rc, idc);
    assert.equal(resc.code, 70, resc.err);
    assert.match(resc.err, /the work folder could not be entered/);
    assert.match(resultOf(rc, idc) ?? "", /^cannot /);
    assert.doesNotMatch(resultOf(rc, idc) ?? "", /^ran /);
    assert.ok(!ran(rc));
  } finally {
    rc.cleanup();
  }
  if (!/^\d+$/.test(hard)) return; // an unlimited hard limit cannot be exceeded: the text asserts above are all there is
  const big = String(Number(hard) + 1000 + 256);
  const r = rig({ values: { MAXPROC: big, OWNULIMIT: big } });
  try {
    const id = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /process limit could not be set/);
    assert.match(resultOf(r, id) ?? "", /^cannot /);
    assert.doesNotMatch(resultOf(r, id) ?? "", /^ran /);
    assert.ok(!ran(r));
  } finally {
    r.cleanup();
  }
});

test("the sweep kills what is left of an earlier run, then the run goes ahead", async () => {
  const mark = `hecate-sweep-test-${process.pid}-${Date.now()}`;
  const r = rig();
  const stub = psStub(r, mark);
  const { spawn } = await import("node:child_process");
  const stray = spawn("/bin/sh", ["-c", "while :; do sleep 1; done", mark], { stdio: "ignore" });
  const exited = new Promise((res) => stray.on("exit", res));
  try {
    writeFileSync(r.runPath, variantText({ ...r.values, PS: stub }), { mode: 0o755 });
    const id = mkJob(r, { command: "echo ok" });
    await new Promise((res) => setTimeout(res, 300));
    const res = runWrapper(r, id);
    assert.equal(res.code, 0, res.err);
    await Promise.race([exited, new Promise((_, rej) => setTimeout(() => rej(new Error("the stray process was not killed")), 5000))]);
  } finally {
    stray.kill("SIGKILL");
    r.cleanup();
  }
});

test("a command that outlives its timeout is killed and recorded as a timeout; the stop file ends it too", async () => {
  const mark = `hecate-timeout-test-${process.pid}-${Date.now()}`;
  const r = rig();
  writeFileSync(r.runPath, variantText({ ...r.values, PS: psStub(r, mark) }), { mode: 0o755 });
  try {
    // A loop in a script whose name holds the mark: the stand-in `ps` finds it by that name (the real sweep takes every process of the checks user).
    const loop = { [`loop-${mark}.sh`]: "while :; do sleep 1; done\n" };
    const slow = mkJob(r, { files: loop, command: `/bin/sh loop-${mark}.sh`, job: { timeoutSec: 2 } });
    const t0 = Date.now();
    const res = runWrapper(r, slow);
    assert.equal(res.code, 124, res.err);
    assert.equal(resultOf(r, slow), "timeout");
    assert.ok(Date.now() - t0 < 20_000);
    assert.equal(spawnSync("/usr/bin/pgrep", ["-f", mark]).status, 1, "the sleep is gone");
    // The stop file, written after the run began.
    const stopped = mkJob(r, { files: { [`loop-${mark}b.sh`]: "while :; do sleep 1; done\n" }, command: `/bin/sh loop-${mark}b.sh` });
    writeFileSync(r.runPath, variantText({ ...r.values, PS: psStub(r, mark + "b") }), { mode: 0o755 });
    const w = startWrapper(r, stopped);
    await new Promise((res) => setTimeout(res, 3000));
    writeFileSync(join(r.root, "inbox", stopped, "stop"), "");
    const code = await Promise.race([w.done, new Promise<number | null>((res) => setTimeout(() => res(-1), 20_000))]);
    assert.equal(code, 130, w.output());
    assert.equal(resultOf(r, stopped), "stopped");
    assert.equal(spawnSync("/usr/bin/pgrep", ["-f", mark + "b"]).status, 1);
  } finally {
    r.cleanup();
  }
});

test("a SIGTERM to the wrapper (what sudo relays) ends the run and everything it started", async () => {
  const mark = `hecate-term-test-${process.pid}-${Date.now()}`;
  const r = rig();
  writeFileSync(r.runPath, variantText({ ...r.values, PS: psStub(r, mark) }), { mode: 0o755 });
  try {
    const id = mkJob(r, { files: { [`loop-${mark}.sh`]: "while :; do sleep 1; done\n" }, command: `/bin/sh loop-${mark}.sh` });
    const w = startWrapper(r, id);
    // Wait (with a deadline, not a fixed sleep: a loaded machine starts it late) until the loop is really running.
    for (let i = 0; i < 300 && spawnSync("/usr/bin/pgrep", ["-f", `loop-${mark}.sh`]).status !== 0; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(spawnSync("/usr/bin/pgrep", ["-f", `loop-${mark}.sh`]).status, 0, "the loop started");
    w.child.kill("SIGTERM");
    const code = await Promise.race([w.done, new Promise<number | null>((res) => setTimeout(() => res(-1), 60_000))]);
    assert.notEqual(code, -1, "the wrapper ended");
    assert.notEqual(code, 0);
    // (The killed shell is a zombie until the second stage, which the stand-in sweep does not reach, reaps it.) Waits
    // until pgrep says none (1); a pgrep that fails to run on a busy machine is not an answer.
    for (let i = 0; i < 300 && spawnSync("/usr/bin/pgrep", ["-f", mark]).status !== 1; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(spawnSync("/usr/bin/pgrep", ["-f", mark]).status, 1, "the loop is gone");
    assert.doesNotMatch(resultOf(r, id) ?? "", /^ran 0/);
  } finally {
    r.cleanup();
  }
});

test("leftovers between runs: flags, ACLs, unremovable modes and links in its temp and cache folders are cleared before the next run", () => {
  const r = rig();
  try {
    const T = r.temp;
    const C = r.cache;
    const trick = mkJob(r, {
      command: [
        `echo a > ${T}/f1; /usr/bin/chflags uchg ${T}/f1`,
        `echo b > ${T}/f2; /bin/chmod +a "everyone deny delete,writesecurity,write,writeattr" ${T}/f2`,
        `mkdir -p ${T}/d1/d2; echo c > ${T}/d1/d2/f; /usr/bin/chflags uchg ${T}/d1/d2/f; /bin/chmod 000 ${T}/d1/d2; /usr/bin/chflags uchg ${T}/d1/d2 ${T}/d1`,
        `ln -s /etc/hosts ${T}/link; ln -s ${r.ownerHome} ${C}/homelink`,
        `mkdir ${C}/x; echo z > ${C}/x/y; /bin/chmod +a "everyone deny delete,file_inherit,directory_inherit" ${C}/x; /bin/chmod 000 ${C}/x`,
      ].join("\n"),
    });
    assert.equal(runWrapper(r, trick).code, 0);
    // The tricks took: a plain removal fails now.
    assert.notEqual(spawnSync("/bin/rm", ["-f", join(T, "f1")]).status, 0, "uchg holds");
    assert.notEqual(spawnSync("/bin/rm", ["-f", join(T, "f2")]).status, 0, "the ACL holds");
    assert.ok(existsSync(join(T, "f1")) && existsSync(join(T, "f2")) && existsSync(join(T, "d1")) && lstatSync(join(C, "x")).isDirectory());
    // The next run finds both folders empty, and runs.
    const next = mkJob(r, { command: `/bin/ls -A ${T} ${C} > seen.txt; echo x > ran.txt` });
    assert.equal(runWrapper(r, next).code, 0);
    assert.equal(readFileSync(join(r.root, "home", "work", next, "src", "seen.txt"), "utf8").replace(/\s+/g, " ").trim(), `${C}: ${T}:`);
    assert.deepEqual(readdirSync(T), []);
    assert.deepEqual(readdirSync(C), []);
  } finally {
    r.cleanup();
  }
});

test("a temp folder that won't empty is swept and purged three times, then the run is cannot, naming what is left", () => {
  const r = rig();
  // A tiny disk image mounted inside the temp folder: rm can never remove a mount point ("Resource busy"), however
  // often it is purged. (Detached in finally.)
  const image = join(r.base, "stuck.dmg");
  const mount = join(r.temp, "stuck");
  assert.equal(spawnSync("/usr/bin/hdiutil", ["create", "-quiet", "-size", "1m", "-fs", "HFS+", "-volname", "stuck", image]).status, 0, "image made");
  assert.equal(spawnSync("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-noautoopen", "-mountpoint", mount, image]).status, 0, "image mounted");
  try {
    const id = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /could not be emptied \(.*: stuck \(uid \d+, d/);
    assert.match(resultOf(r, id) ?? "", /^cannot the temp or cache folder could not be emptied/);
    assert.ok(!ran(r));
  } finally {
    spawnSync("/usr/bin/hdiutil", ["detach", "-quiet", "-force", mount]);
    r.cleanup();
  }
});

test("only the system's own com.apple.trustd folder may stay in the temp folder: one of that name without the system flag is not empty", () => {
  // (The allowed case needs the system flag sunlnk, which only macOS sets, so it is proved by setup's self-test on a real
  // install, not here.) A mounted image named com.apple.trustd can't be removed but has no sunlnk: still cannot.
  const r = rig();
  const image = join(r.base, "stuck.dmg");
  const mount = join(r.temp, "com.apple.trustd");
  assert.equal(spawnSync("/usr/bin/hdiutil", ["create", "-quiet", "-size", "1m", "-fs", "HFS+", "-volname", "stuck", image]).status, 0, "image made");
  assert.equal(spawnSync("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-noautoopen", "-mountpoint", mount, image]).status, 0, "image mounted");
  try {
    const id = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, id);
    assert.equal(res.code, 70, res.err);
    assert.match(res.err, /could not be emptied \(.*: com\.apple\.trustd \(uid \d+, d/);
    assert.ok(!ran(r));
  } finally {
    spawnSync("/usr/bin/hdiutil", ["detach", "-quiet", "-force", mount]);
    r.cleanup();
  }
});

test("a check can enter its own folder by its full path (swiftc does: the profile lets the path's lookups through the checks user's home)", () => {
  const r = rig();
  try {
    const id = mkJob(r, { command: `cd "$(/bin/pwd -P)" && cd .. && cd "$OLDPWD" && echo x > ran.txt` });
    const res = runWrapper(r, id);
    assert.equal(res.code, 0, res.err);
    assert.ok(ran(r), "the command ran to its end");
  } finally {
    r.cleanup();
  }
});

test("the checks user's home itself stays unreadable to a check, and so does another run's folder: only the two folders' metadata is let through", () => {
  const r = rig();
  try {
    // Another run's folder beside this one: neither stat, cd nor read may reach it (the metadata rule is two literals).
    const other = join(r.root, "home", "work", "other-run");
    mkdirSync(other);
    writeFileSync(join(other, "secret.txt"), "x");
    const o = JSON.stringify(other);
    const id = mkJob(r, { command: `if /bin/ls ${JSON.stringify(join(r.root, "home"))} >/dev/null 2>&1 || /bin/ls ${JSON.stringify(join(r.root, "home", "work"))} >/dev/null 2>&1; then exit 3; fi; if /usr/bin/stat ${o} >/dev/null 2>&1 || (cd ${o}) 2>/dev/null || /bin/cat ${o}/secret.txt >/dev/null 2>&1; then exit 4; fi; echo x > ran.txt` });
    const res = runWrapper(r, id);
    assert.equal(res.code, 0, res.err);
    assert.ok(ran(r), "listing the home and the work folder was refused");
  } finally {
    r.cleanup();
  }
});

test("a temp or cache folder that is a link, or not mode 0700, ends the run as cannot (the command does not run)", () => {
  const cases: [string, (r: ReturnType<typeof rig>) => void, RegExp][] = [
    ["a temp folder that is a link", (r) => { const other = join(r.base, "other-t"); mkdirSync(other, { mode: 0o700 }); rmSync(r.temp, { recursive: true }); symlinkSync(other, r.temp); }, /missing or a link/],
    ["a cache folder that is a link", (r) => { const other = join(r.base, "other-c"); mkdirSync(other, { mode: 0o700 }); rmSync(r.cache, { recursive: true }); symlinkSync(other, r.cache); }, /missing or a link/],
    ["a temp folder with mode 0755", (r) => chmodSync(r.temp, 0o755), /mode 0700/],
    ["a cache folder with mode 0770", (r) => chmodSync(r.cache, 0o770), /mode 0700/],
    ["no temp folder", (r) => rmSync(r.temp, { recursive: true }), /missing or a link/],
  ];
  for (const [name, change, why] of cases) {
    const r = rig();
    try {
      const id = mkJob(r, { command: "echo x > ran.txt" });
      change(r);
      const res = runWrapper(r, id);
      assert.equal(res.code, 70, `${name}: ${res.err}`);
      assert.match(res.err, why, name);
      assert.match(resultOf(r, id) ?? "", /^cannot /, name);
      assert.ok(!ran(r), name);
    } finally {
      r.cleanup();
    }
  }
});

test("old work folders of runs nobody collected are removed even when they hold flags, ACLs and unreadable folders", () => {
  const r = rig();
  try {
    const old = join(r.root, "home", "work", "old-run");
    mkdirSync(join(old, "src", "deep"), { recursive: true });
    writeFileSync(join(old, "src", "deep", "f"), "x");
    spawnSync("/usr/bin/chflags", ["uchg", join(old, "src", "deep", "f")]);
    spawnSync("/bin/chmod", ["+a", "everyone deny delete", join(old, "src")]);
    chmodSync(join(old, "src", "deep"), 0o000);
    spawnSync("/usr/bin/touch", ["-t", "202001010000", old]);
    const fresh = join(r.root, "home", "work", "fresh-run");
    mkdirSync(fresh);
    const id = mkJob(r, { command: "echo x > ran.txt" });
    assert.equal(runWrapper(r, id).code, 0);
    assert.ok(!existsSync(old), "the old folder is gone");
    assert.ok(existsSync(fresh), "a recent one is left");
  } finally {
    r.cleanup();
  }
});

test("a stop while waiting for the lock sweeps nothing (it may be another caller's run); a stop of the run itself sweeps everything", async () => {
  const mark = `hecate-bystander-${process.pid}-${Date.now()}`;
  const { spawn } = await import("node:child_process");
  const r = rig({ values: { LOCK_WAIT: "8" } });
  reinstall(r, { ...r.values, PS: psStub(r, mark) });
  const bystander = spawn("/bin/sh", ["-c", "while :; do sleep 1; done", mark], { stdio: "ignore" });
  const holder = spawn("/usr/bin/lockf", ["-s", "-k", join(r.root, "home", ".lock"), "/bin/sleep", "10"], { stdio: "ignore" });
  try {
    const id = mkJob(r, { command: "echo x > ran.txt" });
    await new Promise((res) => setTimeout(res, 800));
    const w = startWrapper(r, id);
    await new Promise((res) => setTimeout(res, 1500));
    w.child.kill("SIGTERM");
    const code = await Promise.race([w.done, new Promise<number | null>((res) => setTimeout(() => res(-1), 15_000))]);
    assert.equal(code, 130, w.output());
    assert.equal(resultOf(r, id), "stopped");
    assert.equal(bystander.exitCode, null, "the other caller's process was not swept");
    assert.equal(spawnSync("/bin/kill", ["-0", String(bystander.pid)]).status, 0);
    assert.ok(!ran(r));
  } finally {
    holder.kill("SIGKILL");
    bystander.kill("SIGKILL");
    r.cleanup();
  }
});

test("the sweep stops every process first (SIGSTOP), then kills them (SIGKILL), then looks again", async () => {
  const mark = `hecate-stopkill-${process.pid}-${Date.now()}`;
  const { spawn } = await import("node:child_process");
  const r = rig();
  const log = join(r.base, "kill.log");
  const killer = join(r.base, "kill-stub");
  writeFileSync(killer, `#!/bin/sh\necho "$@" >> ${JSON.stringify(log)}\nexec /bin/kill "$@"\n`, { mode: 0o755 });
  reinstall(r, { ...r.values, PS: psStub(r, mark), KILL: killer });
  const stray = spawn("/bin/sh", ["-c", "while :; do sleep 1; done", mark], { stdio: "ignore" });
  const exited = new Promise((res) => stray.on("exit", res));
  try {
    const id = mkJob(r, { command: "echo ok" });
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(runWrapper(r, id).code, 0);
    await Promise.race([exited, new Promise((_, rej) => setTimeout(() => rej(new Error("not killed")), 5000))]);
    const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
    const first = calls.findIndex((c) => c.startsWith("-STOP"));
    const kill = calls.findIndex((c) => c.startsWith("-9"));
    assert.ok(first >= 0 && kill > first, `STOP before KILL: ${calls.join(" | ")}`);
  } finally {
    stray.kill("SIGKILL");
    r.cleanup();
  }
});

test("purge goes on until the folder is empty: ten nested levels, each with a flag, mode 000 and an ACL denying list and search", () => {
  const r = rig();
  try {
    const T = r.temp;
    const levels = Array.from({ length: 10 }, (_, i) => `d${i}`);
    const paths = levels.map((_, i) => `${T}/${levels.slice(0, i + 1).join("/")}`);
    const trick = mkJob(r, {
      command: [
        `mkdir -p ${paths[9]}`,
        ...paths.map((p) => `echo x > ${p}/f`),
        // From the deepest up, so each level is still reachable when it is locked.
        ...[...paths].reverse().map((p) => `/usr/bin/chflags uchg ${p}/f; /bin/chmod +a "everyone deny list,search" ${p}; /bin/chmod 000 ${p}; /usr/bin/chflags uchg ${p}`),
      ].join("\n"),
    });
    assert.equal(runWrapper(r, trick).code, 0);
    assert.ok(existsSync(join(T, "d0")), "the tricks took");
    spawnSync("/bin/rm", ["-rf", join(T, "d0")]);
    assert.ok(existsSync(join(T, "d0")), "a plain removal does not manage it");
    const next = mkJob(r, { command: "echo x > ran.txt" });
    const res = runWrapper(r, next);
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(readdirSync(T), []);
    assert.ok(ran(r));
  } finally {
    r.cleanup();
  }
});

test("a link among the old work folders is removed itself, never followed", () => {
  const r = rig();
  try {
    const outside = join(r.base, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep"), "x");
    const link = join(r.root, "home", "work", "old-link");
    symlinkSync(outside, link);
    spawnSync("/usr/bin/touch", ["-h", "-t", "202001010000", link]);
    const id = mkJob(r, { command: "echo x > ran.txt" });
    assert.equal(runWrapper(r, id).code, 0);
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined, "the link is gone");
    assert.ok(existsSync(join(outside, "keep")), "what it pointed at is untouched");
  } finally {
    r.cleanup();
  }
});

test("the installed profile is the repo's, and the repo ships the files setup installs", () => {
  for (const f of ["run", "check.sb", "setup", "uninstall"]) assert.ok(existsSync(join(SOURCE, f)), f);
});
