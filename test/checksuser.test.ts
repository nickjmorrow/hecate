// The Hecate side of the checks user (src/runner/checksuser.ts): when the install is intact a check that builds Swift is
// handed over and run through the wrapper; in every other case it is left exactly as it was ("can't run here yet").
// The wrapper is the repo's own, with its paths replaced (test/checksuser-rig.ts), and sudo is a stand-in that runs it
// as the person running the test: no sudo, no other user.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REAL_CHECKS_USER, checksProfile, checksUserReady, inboxEntries, parseConfig, runParts, runViaChecksUser, type ChecksUserResult } from "../src/runner/checksuser.ts";
import { judgedChanged, judgedTree } from "../src/runner/judged.ts";
import { serviceRules } from "../src/runner/sandboxrules.ts";
import { SOURCE, psStub, reinstall, rig } from "./checksuser-rig.ts";

const git = (dir: string, ...args: string[]) => execFileSync("/usr/bin/git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();

/** A judged checkout: a repository with one commit, and the tree Hecate would have read from it. */
function judged(files: Record<string, string> = { "a.txt": "one\n", "dir/b.txt": "two\n" }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-judged-")));
  git(dir, "init", "-q");
  for (const [n, t] of Object.entries(files)) {
    mkdirSync(join(dir, n, ".."), { recursive: true });
    writeFileSync(join(dir, n), t);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "x");
  const commit = git(dir, "rev-parse", "HEAD");
  return { dir, commit, tree: judgedTree(dir, commit), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the shipped profile is the generated one, and the real install uses fixed names", () => {
  assert.equal(readFileSync(join(SOURCE, "check.sb"), "utf8"), checksProfile());
  assert.deepEqual({ ...REAL_CHECKS_USER, ownerUid: 0 }, { root: "/private/var/hecate-check", libexec: "/usr/local/libexec/hecate-check", sudo: "/usr/bin/sudo", user: "_hecatecheck", rootUid: 0, ownerUid: 0, chainFrom: "/" });
  const real = checksUserReady();
  assert.equal(typeof real.ok, "boolean");
  if (!real.ok) assert.equal(typeof real.why, "string");
});

test("the profile, applied with its parameters: no network at all (not even localhost), nothing of his home, writes only in the run's folders, no terminal", async () => {
  const r = rig();
  const open = (port = 0) => new Promise<{ port: number; close(): void }>((res) => { const s = createServer((c) => c.end()).listen(port, "127.0.0.1", () => res({ port: (s.address() as { port: number }).port, close: () => s.close() })); });
  const a = await open();
  const hub = await open();
  try {
    const w = join(r.base, "w");
    mkdirSync(w);
    const sb = (cmd: string[]) =>
      spawnSync("/usr/bin/sandbox-exec", ["-f", join(r.libexec, "check.sb"), "-D", `WORK=${w}`, "-D", `TMP=${r.temp}`, "-D", `CACHE=${r.cache}`, "-D", `OWNER_HOME=${r.ownerHome}`, "-D", `HCHOME=${join(r.root, "home")}`, "-D", `INBOX=${join(r.root, "inbox")}`, ...cmd], { encoding: "utf8" });
    // The control: outside the profile both ports answer; inside it, neither does.
    for (const p of [a.port, hub.port]) assert.equal(spawnSync("/usr/bin/nc", ["-z", "127.0.0.1", String(p)]).status, 0, `outside the profile, port ${p} answers`);
    assert.notEqual(sb(["/usr/bin/nc", "-z", "127.0.0.1", String(a.port)]).status, 0, "a localhost port is refused");
    assert.notEqual(sb(["/usr/bin/nc", "-z", "127.0.0.1", String(hub.port)]).status, 0, "the hub's port is refused");
    assert.notEqual(sb(["/usr/bin/nc", "-z", "-w", "2", "203.0.113.1", "80"]).status, 0, "an outside address (a documentation one) is refused");
    writeFileSync(join(r.ownerHome, "secret"), "s");
    assert.notEqual(sb(["/bin/cat", join(r.ownerHome, "secret")]).status, 0, "his home is closed");
    assert.notEqual(sb(["/bin/ls", join(r.root, "inbox")]).status, 0, "the inbox is closed");
    assert.notEqual(sb(["/bin/ls", join(r.root, "home")]).status, 0, "the checks user's home is closed");
    assert.equal(sb(["/usr/bin/touch", join(w, "ok")]).status, 0, "the work folder is writable");
    assert.equal(sb(["/usr/bin/touch", join(r.temp, "ok")]).status, 0, "its own temp folder is writable");
    assert.notEqual(sb(["/usr/bin/touch", join(r.base, "nope")]).status, 0, "nothing else is");
    assert.ok(!existsSync(join(r.base, "nope")));
  } finally {
    a.close();
    hub.close();
    r.cleanup();
  }
});

test("the profile: the run's own folders can't be replaced (moved, removed, swapped for a link), and /dev/tty is closed", () => {
  const r = rig();
  try {
    // The folders sit INSIDE an allowed area here (the work folder), so only the profile's own deny stops their replacement.
    const w = join(r.base, "w");
    const t = join(w, "t");
    const c = join(w, "c");
    for (const d of [w, t, c, join(w, "src"), join(w, "shots")]) mkdirSync(d);
    const sb = (cmd: string[], profile = join(r.libexec, "check.sb")) =>
      spawnSync("/usr/bin/sandbox-exec", ["-f", profile, "-D", `WORK=${w}`, "-D", `TMP=${t}`, "-D", `CACHE=${c}`, "-D", `OWNER_HOME=${r.ownerHome}`, "-D", `HCHOME=${join(r.root, "home")}`, "-D", `INBOX=${join(r.root, "inbox")}`, ...cmd], { encoding: "utf8" });
    // What is inside is the check's own.
    assert.equal(sb(["/bin/sh", "-c", `echo x > ${t}/f && mkdir ${c}/d && echo y > ${w}/src/g && echo z > ${w}/shots/s && rm ${t}/f`]).status, 0);
    // The folders themselves are not.
    for (const [name, cmd] of [
      ["move the temp folder", `/bin/mv ${t} ${w}/t2`],
      ["move the cache folder", `/bin/mv ${c} ${w}/c2`],
      ["remove the temp folder", `/bin/rmdir ${t}`],
      ["remove the cache folder", `/bin/rmdir ${c}`],
      ["move the checked copy (src)", `/bin/mv ${w}/src ${w}/src2`],
      ["swap the checked copy for a link", `/bin/rm -rf ${w}/src && /bin/ln -s ${r.ownerHome} ${w}/src`],
      ["move the shots folder", `/bin/mv ${w}/shots ${w}/shots2`],
      ["move the work folder", `/bin/mv ${w} ${w}.x`],
    ] as const) {
      assert.notEqual(sb(["/bin/sh", "-c", cmd]).status, 0, name);
    }
    for (const d of [t, c, join(w, "src"), join(w, "shots")]) assert.ok(lstatSync(d).isDirectory() && !lstatSync(d).isSymbolicLink(), d);
    assert.ok(!existsSync(`${w}.x`));
    // The control: a profile without that line lets src be moved (so the test above proves the line, not the folders' modes).
    const without = join(r.base, "without.sb");
    writeFileSync(without, checksProfile().split("\n").filter((l) => !l.startsWith("(deny file-write* (literal (param \"TMP\"))")).join("\n"));
    assert.equal(sb(["/bin/mv", `${w}/src`, `${w}/src2`], without).status, 0, "without the line the same move works");
    // /dev/tty: a pseudo-terminal gives the command a controlling terminal; the profile still refuses its /dev/tty.
    const probe = "echo X > /dev/tty && echo WROTE_TTY";
    const stdio: ["ignore" | number, "pipe", "pipe"] = [openSync("/dev/null", "r"), "pipe", "pipe"];
    const viaPty = (profile: string) =>
      spawnSync("/usr/bin/script", ["-q", "/dev/null", "/usr/bin/sandbox-exec", "-f", profile, "-D", `WORK=${w}`, "-D", `TMP=${t}`, "-D", `CACHE=${c}`, "-D", `OWNER_HOME=${r.ownerHome}`, "-D", `HCHOME=${join(r.root, "home")}`, "-D", `INBOX=${join(r.root, "inbox")}`, "/bin/sh", "-c", probe], { encoding: "utf8", stdio, timeout: 30_000 }).stdout;
    const open = join(r.base, "open.sb");
    writeFileSync(open, "(version 1)\n(allow default)\n");
    assert.match(viaPty(open), /WROTE_TTY/, "control: with no profile, /dev/tty is writable here");
    assert.doesNotMatch(viaPty(join(r.libexec, "check.sb")), /WROTE_TTY/, "with the profile it is not");
  } finally {
    r.cleanup();
  }
});

test("readiness: the wrapper's hash, the profile, the config, the owner and the chain are all checked", () => {
  const cases: [string, (r: ReturnType<typeof rig>) => void, RegExp][] = [
    ["a wrapper that differs by a byte", (r) => writeFileSync(r.runPath, readFileSync(r.runPath, "utf8") + "\n# x\n"), /not this version's: run setup again/],
    ["a profile that differs", (r) => writeFileSync(join(r.libexec, "check.sb"), checksProfile() + "; x\n"), /profile is not this version's/],
    ["a missing profile", (r) => rmSync(join(r.libexec, "check.sb")), /not installed/],
    ["a missing wrapper", (r) => rmSync(r.runPath), /not installed/],
    ["a config for another user", (r) => writeFileSync(join(r.libexec, "config"), "OWNER_UID=1\nOWNER_HOME=/Users/x\n"), /another user/],
    ["a config that can't be read", (r) => writeFileSync(join(r.libexec, "config"), "garbage\n"), /config can't be read/],
    ["a group-writable wrapper folder", (r) => chmodSync(r.libexec, 0o775), /libexec is writable by its group or others/],
    ["a wrapper writable by others", (r) => chmodSync(r.runPath, 0o757), /run is writable by its group or others/],
    ["files not owned by root", (r) => { r.env.rootUid = 0; }, /is not owned by root/],
    ["no inbox", (r) => rmSync(join(r.root, "inbox"), { recursive: true }), /inbox is missing/],
    ["no home", (r) => rmSync(join(r.root, "home"), { recursive: true }), /home is missing/],
  ];
  const good = rig();
  try {
    const ok = checksUserReady(good.env);
    assert.equal(ok.ok, true, JSON.stringify(ok));
  } finally {
    good.cleanup();
  }
  for (const [name, change, why] of cases) {
    const r = rig();
    try {
      change(r);
      const res = checksUserReady(r.env);
      assert.equal(res.ok, false, name);
      assert.match(res.ok ? "" : res.why, why, name);
    } finally {
      chmodSync(r.libexec, 0o755);
      r.cleanup();
    }
  }
  assert.deepEqual(parseConfig("# c\nOWNER_UID=501\nOWNER_HOME=/Users/x\nMAX_FILES=3\n"), { ownerUid: 501, ownerHome: "/Users/x" });
  assert.equal(parseConfig("OWNER_UID=abc\nOWNER_HOME=/Users/x\n"), null);
});

test("a judged checkout is handed over, run through the wrapper, compared with the frozen commit and cleaned up", async () => {
  const r = rig();
  const j = judged();
  try {
    const run = (command: string, extra: Partial<Parameters<typeof runViaChecksUser>[0]> = {}) => runViaChecksUser({ command, dir: j.dir, tree: j.tree, commit: j.commit, hubPort: 7777, timeoutMs: 60_000, env: r.env, ...extra });
    const pass = await run("echo built; cat a.txt dir/b.txt");
    assert.deepEqual({ ran: pass.ran, ok: pass.ran && pass.ok }, { ran: true, ok: true }, JSON.stringify(pass));
    assert.match(pass.ran ? pass.text : "", /built\none\ntwo/);
    assert.deepEqual(inboxEntries(r.env), [], "the inbox is cleaned");
    assert.deepEqual(readdirSync(join(r.root, "home", "work")), []);
    assert.deepEqual(readdirSync(join(r.root, "home", "results")), []);
    // A failing check: its output and exit code come back.
    const fail = await run("echo oops >&2; exit 3");
    assert.ok(fail.ran && !fail.ok);
    assert.match(fail.ran ? fail.text : "", /failed with exit 3:\noops/);
    // A check that rewrote a file of the frozen commit, or removed one, is not what would land.
    for (const [name, cmd, file] of [["a changed file", "echo changed > a.txt", "a.txt"], ["a removed file", "rm dir/b.txt", "dir/b.txt"]] as const) {
      const bad = await run(cmd);
      assert.ok(bad.ran && !bad.ok, name);
      assert.match(bad.ran ? bad.text : "", new RegExp(`rewrote ${file.replace(".", "\\.")}`), name);
    }
    // The hand-over is a copy: the judged checkout itself was never written.
    assert.equal(readFileSync(join(j.dir, "a.txt"), "utf8"), "one\n");
    // Screenshots are read from the run's own folder.
    const seen: string[] = [];
    const shots = await run('echo png > "$HECATE_SHOTS/s.png"', { collectShots: async (dir) => { seen.push(...readdirSync(dir)); } });
    assert.ok(shots.ran && shots.ok);
    assert.deepEqual(seen, ["s.png"]);
    assert.deepEqual(inboxEntries(r.env), []);
  } finally {
    j.cleanup();
    r.cleanup();
  }
});

test("when the checks user is not usable the check is not run and says why, each time as before", async () => {
  const j = judged();
  const never = "echo ran > ran.txt";
  const ranAnywhere = (r: ReturnType<typeof rig>) => readdirSync(join(r.root, "home", "work")).some((d) => existsSync(join(r.root, "home", "work", d, "src", "ran.txt")));
  try {
    const cases: [string, (r: ReturnType<typeof rig>) => void, RegExp][] = [
      ["a wrapper whose hash differs", (r) => writeFileSync(r.runPath, readFileSync(r.runPath, "utf8") + "\n"), /run setup again/],
      ["no install", (r) => rmSync(r.libexec, { recursive: true }), /not installed/],
      ["a profile that is not this version's", (r) => writeFileSync(join(r.libexec, "check.sb"), "(version 1)(allow default)\n"), /profile is not this version's/],
      ["a tree over the wrapper's cap", (r) => writeFileSync(join(r.libexec, "config"), readFileSync(join(r.libexec, "config"), "utf8").replace(/MAX_FILES=\d+/, "MAX_FILES=2")), /refused: .*file cap/],
      ["sudo that refuses (no rule, a password needed)", (r) => writeFileSync(r.env.sudo, "#!/bin/sh\necho 'sudo: a password is required' >&2\nexit 1\n", { mode: 0o755 }), /no result/],
    ];
    for (const [name, change, why] of cases) {
      const r = rig();
      try {
        change(r);
        const res: ChecksUserResult = await runViaChecksUser({ command: never, dir: j.dir, tree: j.tree, commit: j.commit, hubPort: 1, timeoutMs: 30_000, env: r.env });
        assert.equal(res.ran, false, `${name}: ${JSON.stringify(res)}`);
        assert.match(res.ran ? "" : res.why, why, name);
        if (existsSync(join(r.root, "home", "work"))) assert.ok(!ranAnywhere(r), `${name}: the command did not run`);
        assert.deepEqual(inboxEntries(r.env), [], `${name}: nothing left in the inbox`);
      } finally {
        r.cleanup();
      }
    }
    // No frozen tree to compare with: not run.
    const r = rig();
    try {
      const res = await runViaChecksUser({ command: never, dir: j.dir, tree: null, commit: j.commit, hubPort: 1, timeoutMs: 30_000, env: r.env });
      assert.deepEqual(res, { ran: false, why: "no frozen tree to compare against" });
    } finally {
      r.cleanup();
    }
  } finally {
    j.cleanup();
  }
});

test("a stopped task stops the run: the stop file ends it and nothing is reported as run", async () => {
  const mark = `hecate-abort-test-${process.pid}-${Date.now()}`;
  const r = rig();
  reinstall(r, { ...r.values, PS: psStub(r, mark) });
  const j = judged({ "a.txt": "one\n", [`loop-${mark}.sh`]: "while :; do sleep 1; done\n" });
  try {
    const abort = new AbortController();
    const p = runViaChecksUser({ command: `/bin/sh loop-${mark}.sh`, dir: j.dir, tree: j.tree, commit: j.commit, hubPort: 1, timeoutMs: 60_000, signal: abort.signal, env: r.env });
    await new Promise((res) => setTimeout(res, 3000));
    abort.abort();
    const res = await Promise.race([p, new Promise<"hung">((res) => setTimeout(() => res("hung"), 30_000))]);
    assert.deepEqual(res, { ran: false, why: "stopped" });
    assert.deepEqual(inboxEntries(r.env), []);
  } finally {
    j.cleanup();
    r.cleanup();
  }
});

test("one check at a time: two Swift checks started together run one after the other", async () => {
  const r = rig();
  const j = judged();
  try {
    const run = () => runViaChecksUser({ command: "date +%s; sleep 2; date +%s", dir: j.dir, tree: j.tree, commit: j.commit, hubPort: 1, timeoutMs: 60_000, env: r.env });
    const [a, b] = await Promise.all([run(), run()]);
    const span = (x: ChecksUserResult) => {
      assert.ok(x.ran && x.ok, JSON.stringify(x));
      const [s, e] = (x.ran ? x.text : "").trim().split("\n").map(Number);
      return { s, e };
    };
    const [x, y] = [span(a), span(b)].sort((p, q) => p.s - q.s);
    assert.ok(y.s >= x.e, `second started at ${y.s}, first ended at ${x.e}`);
  } finally {
    j.cleanup();
    r.cleanup();
  }
});

test("runParts: what runs today runs as today; the rest goes to the checks user only when it is usable", async () => {
  const calls: string[] = [];
  const normal = (ok = true, ms = 10) => async (command: string) => {
    calls.push(`normal:${command}`);
    return { ok, text: ok ? "fine" : "broke", ms };
  };
  const user = (r: ChecksUserResult) => async (command: string) => {
    calls.push(`user:${command}`);
    return r;
  };
  const split = { run: "npm test", left: ["swift test", "xcodebuild build"] };
  // Not usable (no checks user, or it says no): exactly today's result, the left-out parts still left out.
  for (const u of [null, user({ ran: false, why: "is not installed" })]) {
    calls.length = 0;
    const why: string[] = [];
    const res = await runParts(split, { normal: normal(), user: u, unavailable: (w) => why.push(w) });
    assert.deepEqual(res, { check: { ok: true, text: "fine", ms: 10, ran: "npm test" }, left: ["swift test", "xcodebuild build"] });
    assert.deepEqual(calls, u ? ["normal:npm test", "user:swift test && xcodebuild build"] : ["normal:npm test"]);
    assert.deepEqual(why, u ? ["is not installed"] : []);
  }
  // Usable: both run, both counted.
  calls.length = 0;
  const both = await runParts(split, { normal: normal(), user: user({ ran: true, ok: true, text: "built", ms: 5 }) });
  assert.deepEqual(both, { check: { ok: true, text: "built", ms: 15, ran: "npm test && swift test && xcodebuild build" }, left: [] });
  // The checks user's part failing fails the check, with its output.
  const swiftFails = await runParts(split, { normal: normal(), user: user({ ran: true, ok: false, text: "swift failed", ms: 5 }) });
  assert.equal(swiftFails.check?.ok, false);
  assert.equal(swiftFails.check?.text, "swift failed");
  assert.deepEqual(swiftFails.left, []);
  // The ordinary part failing: the Swift part is not started and stays left out.
  calls.length = 0;
  const first = await runParts(split, { normal: normal(false), user: user({ ran: true, ok: true, text: "x", ms: 1 }) });
  assert.deepEqual(calls, ["normal:npm test"]);
  assert.deepEqual(first, { check: { ok: false, text: "broke", ms: 10, ran: "npm test" }, left: ["swift test", "xcodebuild build"] });
  // Only Swift parts: they run as the checks user, or nothing runs and all stay left out.
  const only = { run: null, left: ["swift test"] };
  assert.deepEqual(await runParts(only, { normal: normal(), user: user({ ran: true, ok: true, text: "t", ms: 2 }) }), { check: { ok: true, text: "t", ms: 2, ran: "swift test" }, left: [] });
  assert.deepEqual(await runParts(only, { normal: normal(), user: user({ ran: false, why: "x" }) }), { check: null, left: ["swift test"] });
  assert.deepEqual(await runParts(only, { normal: normal(), user: null }), { check: null, left: ["swift test"] });
  // Nothing left out: the checks user is never asked.
  calls.length = 0;
  await runParts({ run: "npm test", left: [] }, { normal: normal(), user: user({ ran: true, ok: true, text: "", ms: 0 }) });
  assert.deepEqual(calls, ["normal:npm test"]);
});

test("the runner reaches the checks user only for a judged checkout of a chat's clone, with its frozen tree", () => {
  const session = readFileSync(join(SOURCE, "..", "src", "runner", "session.ts"), "utf8");
  assert.equal((session.match(/runViaChecksUser\(/g) ?? []).length, 1);
  assert.match(session, /user: inClone && judgedAs \? \(command\) => runViaChecksUser\(\{ command, dir, tree: judgedAs\.tree, commit: judgedAs\.commit/);
  // The worker's own pre-check in its clone (runDoneChecks) still leaves the Swift parts to the hold.
  const done = session.slice(session.indexOf("async function runDoneChecks"), session.indexOf("/** The task's first run"));
  assert.doesNotMatch(done, /runParts|runSplit|runViaChecksUser/);
  // Nothing here ever starts the wrapper any other way, or runs sudo with anything but the fixed wrapper.
  const mod = readFileSync(join(SOURCE, "..", "src", "runner", "checksuser.ts"), "utf8");
  assert.equal((mod.match(/spawn\(env\.sudo,/g) ?? []).length, 1);
  assert.match(mod, /\["-n", "-u", env\.user, "--", join\(env\.libexec, "run"\)\]/);
});

test("judgedChanged: a link anywhere on a tracked file's path counts as a rewrite", () => {
  const j = judged({ "a.txt": "one\n", "dir/sub/b.txt": "two\n" });
  try {
    assert.equal(judgedChanged(j.dir, j.tree, j.commit), null);
    // An intermediate folder swapped for a link to a pristine copy: every file under it still hashes right.
    const pristine = `${j.dir}-pristine`;
    renameSync(join(j.dir, "dir"), pristine);
    symlinkSync(pristine, join(j.dir, "dir"));
    assert.equal(judgedChanged(j.dir, j.tree, j.commit), "dir/sub/b.txt");
    rmSync(join(j.dir, "dir"));
    renameSync(pristine, join(j.dir, "dir"));
    assert.equal(judgedChanged(j.dir, j.tree, j.commit), null);
    // A deeper link, and the checkout itself reached through a link.
    renameSync(join(j.dir, "dir", "sub"), pristine);
    symlinkSync(pristine, join(j.dir, "dir", "sub"));
    assert.equal(judgedChanged(j.dir, j.tree, j.commit), "dir/sub/b.txt");
    rmSync(join(j.dir, "dir", "sub"));
    renameSync(pristine, join(j.dir, "dir", "sub"));
    const alias = `${j.dir}-alias`;
    symlinkSync(j.dir, alias);
    assert.notEqual(judgedChanged(alias, j.tree, j.commit), null);
    rmSync(alias);
  } finally {
    j.cleanup();
  }
});

const hasCc = existsSync("/usr/bin/cc");
test("the profile denies mach-register (a check registers no service), and the checks profile has no Chromium rendezvous lookup while the normal one keeps it", { skip: !hasCc && "no C compiler" }, () => {
  const r = rig();
  try {
    const src = join(r.base, "reg.c");
    writeFileSync(src, '#include <mach/mach.h>\n#include <servers/bootstrap.h>\n#include <stdio.h>\nint main(void){mach_port_t p;if(mach_port_allocate(mach_task_self(),MACH_PORT_RIGHT_RECEIVE,&p))return 2;mach_port_insert_right(mach_task_self(),p,p,MACH_MSG_TYPE_MAKE_SEND);printf("register %d\\n",bootstrap_register(bootstrap_port,"org.hecate.test.register",p));return 0;}\n');
    const bin = join(r.base, "reg");
    assert.equal(spawnSync("/usr/bin/cc", ["-Wno-deprecated-declarations", "-o", bin, src]).status, 0);
    const w = join(r.base, "w");
    mkdirSync(w);
    const sb = (profile: string) =>
      spawnSync("/usr/bin/sandbox-exec", ["-f", profile, "-D", `WORK=${w}`, "-D", `TMP=${r.temp}`, "-D", `CACHE=${r.cache}`, "-D", `OWNER_HOME=${r.ownerHome}`, "-D", `HCHOME=${join(r.root, "home")}`, "-D", `INBOX=${join(r.root, "inbox")}`, bin], { encoding: "utf8" }).stdout.trim();
    const without = join(r.base, "without.sb");
    writeFileSync(without, checksProfile().replace("(deny mach-register)\n", ""));
    assert.equal(sb(without), "register 0", "control: without the rule a registration succeeds");
    assert.notEqual(sb(join(r.libexec, "check.sb")), "register 0", "with it, it is refused");
    assert.ok(checksProfile().includes("(deny mach-register)"));
    assert.ok(!checksProfile().includes("MachPortRendezvousServer"), "the checks user's profile has no Chromium lookup prefix");
    assert.ok(serviceRules().includes("MachPortRendezvousServer"), "the normal check sandbox keeps it");
  } finally {
    r.cleanup();
  }
});

test("under the test preload, the Mac's own checks user is never used: a test's outcome can't depend on whether it is set up", async () => {
  assert.equal(process.env.HECATE_TEST_HOOKS, "1", "the preload switched the test seams on");
  const r = await runViaChecksUser({ command: "true", dir: "/nonexistent", tree: new Map(), commit: "c", hubPort: 0, timeoutMs: 1000 });
  assert.deepEqual(r, { ran: false, why: "the checks user is not installed" });
});
