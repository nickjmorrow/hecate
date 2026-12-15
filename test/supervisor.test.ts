import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Supervisor } from "../src/supervisor.ts";
import { until } from "./helpers.ts";

// Every throwaway folder a test makes. A stand-in hub or runner whose command line is under one of them and is still alive
// when its test ends is a leak: the test fails, and the process is killed so it doesn't outlive the run.
const folders = new Set<string>();
const strays = (dir: string): number[] =>
  execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .filter((l) => l.includes(dir))
    .map((l) => Number(l.trim().split(/\s+/)[0]));
function noStrays(dir: string) {
  const left = strays(dir);
  for (const pid of left) process.kill(pid, "SIGKILL");
  assert.deepEqual(left, [], "no stand-in hub or runner is left running");
}
after(() => {
  for (const d of folders) for (const pid of strays(d)) process.kill(pid, "SIGKILL");
});

// A stand-in hub and runner, committed to a throwaway repo, so each commit is a "version" the supervisor can move to.
const HUB = (mode: string) => `
import { createServer } from "node:http";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const dir = process.env.FAKE_DIR;
const MODE = ${JSON.stringify(mode)};
appendFileSync(dir + "/attempts", process.env.HECATE_VERSION + "\\n");
// "flaky" fails on a version's first start only
if (MODE === "flaky" && readFileSync(dir + "/attempts", "utf8").split("\\n").filter((l) => l === process.env.HECATE_VERSION).length === 1) { console.error("Error: first start"); process.exit(1); }
if (MODE === "crash") { console.error("Error: boom at start"); console.error("Node.js v26"); process.exit(1); }
appendFileSync(dir + "/started", process.env.HECATE_VERSION + "\\n");
const serve = () => createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.url === "/v1/health") return res.end("{}");
    if (req.method === "GET" && req.url.startsWith("/v1/updates") && existsSync(dir + "/hang")) return; // never answers
    if (req.method === "GET" && req.url.startsWith("/v1/updates")) return res.end(JSON.stringify({ autoReload: readFileSync(dir + "/auto", "utf8").trim() === "1" }));
    if (req.method === "POST" && req.url === "/v1/updates") { appendFileSync(dir + "/notes", body + "\\n"); return res.end("{}"); }
    res.statusCode = 404; res.end("{}");
  });
}).listen(Number(process.env.FAKE_PORT), "127.0.0.1");
// "slow" takes a while to answer, so a test can stop the supervisor while it is coming up
if (MODE === "slow") setTimeout(serve, 2000); else serve();
if (MODE === "late-crash") setTimeout(() => { console.error("fell over"); process.exit(3); }, 300);
`;
const RUNNER = `
import { appendFileSync, readFileSync } from "node:fs";
const dir = process.env.FAKE_DIR;
process.send({ ready: true });
process.on("message", (m) => {
  if (typeof m.drain !== "boolean") return;
  appendFileSync(dir + "/drains", String(m.drain) + "\\n");
  process.send({ busy: m.drain ? Number(readFileSync(dir + "/busy", "utf8")) : 0 });
});
process.on("SIGTERM", () => process.exit(0));
`;

test("the supervisor moves to a newer commit only when nothing is mid-turn, and goes back when one fails", async () => {
  const fake = mkdtempSync(join(tmpdir(), "hecate-sup-"));
  folders.add(fake);
  const repo = join(fake, "repo");
  const home = join(fake, "home");
  mkdirSync(join(repo, "src/hub"), { recursive: true });
  mkdirSync(join(repo, "src/runner"), { recursive: true });
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  const commit = (mode: string, msg: string, lock = "{}") => {
    writeFileSync(join(repo, "src/hub/main.ts"), HUB(mode) + `// ${msg}\n`);
    writeFileSync(join(repo, "src/runner/main.ts"), RUNNER);
    writeFileSync(join(repo, "package-lock.json"), lock + "\n");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    git("add", ".");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  const put = (f: string, v: string) => writeFileSync(join(fake, f), v);
  const lines = (f: string) => (existsSync(join(fake, f)) ? readFileSync(join(fake, f), "utf8").trim().split("\n").filter(Boolean) : []);
  const notes = () => lines("notes").map((l) => JSON.parse(l));
  const state = () => JSON.parse(readFileSync(join(home, "versions/state.json"), "utf8"));
  put("auto", "1");
  put("busy", "0");
  process.env.FAKE_DIR = fake;
  process.env.FAKE_PORT = String(20000 + Math.floor(Math.random() * 20000));
  const log: string[] = [];
  let exited: number | null = null;
  const sup = new Supervisor({
    repo,
    home,
    port: Number(process.env.FAKE_PORT),
    token: () => "t",
    log: (s) => log.push(s),
    pollMs: 150,
    upMs: 5000,
    provingMs: 600,
    exit: (c) => (exited = c),
  });
  try {
    const a = commit("ok", "First version");
    await sup.start();
    assert.equal(state().good, a, "proven after staying up");
    assert.deepEqual(lines("started"), [a]);
    assert.ok(existsSync(join(home, "versions", a, "node_modules")), "the copy uses the checkout's packages");

    // A newer commit while a session is mid-turn: it waits, and the runner is let go again.
    put("busy", "1");
    const b = commit("ok", "Second version");
    await until(() => lines("drains").length >= 4, 5000);
    assert.deepEqual(lines("started"), [a], "not moved while busy");
    // Each look drains and then lets go; the next look may already have drained again by the time this reads the file
    // (a busy machine), so the first two looks are checked whole.
    assert.deepEqual(lines("drains").slice(0, 4), ["true", "false", "true", "false"], "new work is let through again while it waits");
    put("busy", "0");
    await until(() => state().good === b, 8000);
    assert.deepEqual(lines("started"), [a, b]);
    // The state is saved just before the note is posted: wait for the note, not only the state (a slow CI runner shows the gap).
    await until(() => notes().length >= 1, 8000);
    assert.deepEqual(notes().at(-1), { from: a, to: b, outcome: "updated" });

    // A version that fails as it starts: back to the one before, a note, and never tried again.
    const c = commit("crash", "Broken version");
    await until(() => notes().length === 2, 8000);
    assert.deepEqual(notes().at(-1).outcome, "rolled_back");
    assert.equal(notes().at(-1).to, c);
    assert.match(notes().at(-1).reason, /hub stopped as it started.*Error: boom at start\)?$/);
    assert.deepEqual(lines("started").slice(-1), [b], "the version before runs again");
    assert.ok(state().failed[c], "one failure: tried once more after a while, not at once");
    assert.ok(!state().bad.includes(c));
    // One that comes up and then falls over while proving itself: the same.
    const d = commit("late-crash", "Wobbly version");
    await until(() => notes().length === 3, 8000);
    assert.equal(notes().at(-1).to, d);
    assert.match(notes().at(-1).reason, /hub stopped/);
    assert.equal(state().good, b);
    assert.ok(existsSync(join(home, "versions", b)), "the good copy stays");

    // Reload off: a newer commit waits for a restart by hand.
    put("auto", "0");
    const e = commit("ok", "Fifth version");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(lines("started").at(-1), b);
    put("auto", "1");
    await until(() => state().good === e, 8000);
    assert.deepEqual(
      readdirSync(join(home, "versions")).sort(),
      [b, e, "state.json"].sort(),
      "only the good version and the one before it are kept",
    );

    // Its packages changed: Hecate never installs, so it tells him and stays.
    commit("ok", "Needs packages", '{"lockfileVersion": 3}');
    await until(() => notes().at(-1).outcome === "needs_restart", 5000);
    assert.equal(lines("started").at(-1), e);
  } finally {
    await sup.stop(0);
    assert.equal(exited, 0);
    noStrays(fake);
    rmSync(fake, { recursive: true, force: true });
  }
});

// A shared rig for the retry tests: a throwaway repo, the fake hub and a supervisor with a short retryMs.
function rig(retryMs: number) {
  const fake = mkdtempSync(join(tmpdir(), "hecate-sup-"));
  folders.add(fake);
  const repo = join(fake, "repo");
  const home = join(fake, "home");
  mkdirSync(join(repo, "src/hub"), { recursive: true });
  mkdirSync(join(repo, "src/runner"), { recursive: true });
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  const commit = (mode: string, msg: string) => {
    writeFileSync(join(repo, "src/hub/main.ts"), HUB(mode) + `// ${msg}\n`);
    writeFileSync(join(repo, "src/runner/main.ts"), RUNNER);
    writeFileSync(join(repo, "package-lock.json"), "{}\n");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    git("add", ".");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  writeFileSync(join(fake, "auto"), "1");
  writeFileSync(join(fake, "busy"), "0");
  process.env.FAKE_DIR = fake;
  process.env.FAKE_PORT = String(20000 + Math.floor(Math.random() * 20000));
  const lines = (f: string) => (existsSync(join(fake, f)) ? readFileSync(join(fake, f), "utf8").trim().split("\n").filter(Boolean) : []);
  const supervisor = (r = retryMs, extra: Record<string, unknown> = {}) =>
    new Supervisor({ repo, home, port: Number(process.env.FAKE_PORT), token: () => "t", log: () => {}, pollMs: 100, upMs: 5000, provingMs: 400, retryMs: r, exit: () => {}, ...extra });
  return {
    fake,
    git,
    put: (f: string, v: string) => writeFileSync(join(fake, f), v),
    commit,
    lines,
    supervisor,
    notes: () => lines("notes").map((l) => JSON.parse(l)),
    attempts: (sha: string) => lines("attempts").filter((l) => l === sha).length,
    state: () => JSON.parse(readFileSync(join(home, "versions/state.json"), "utf8")),
    setState: (x: object) => writeFileSync(join(home, "versions/state.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(home, "versions/state.json"), "utf8")), ...x })),
    done: () => {
      try {
        noStrays(fake);
      } finally {
        rmSync(fake, { recursive: true, force: true });
      }
    },
  };
}

test("a version that fails once is not tried again before retryMs, then is, and is good if it comes up", async () => {
  const r = rig(1500);
  const sup = r.supervisor();
  try {
    const a = r.commit("ok", "First version");
    await sup.start();
    assert.equal(r.state().good, a);
    assert.deepEqual(r.notes(), [], "head is the good version: no note");
    const f = r.commit("flaky", "Fails once");
    await until(() => !!r.state().failed[f], 8000);
    assert.equal(r.attempts(f), 1);
    await new Promise((res) => setTimeout(res, 600));
    assert.equal(r.attempts(f), 1, "not tried again before retryMs");
    await until(() => r.state().good === f, 10000);
    assert.equal(r.attempts(f), 2, "tried once more after retryMs");
    assert.equal(r.state().failed[f], undefined, "no longer failed");
    assert.ok(!r.state().bad.includes(f));
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("a version that fails twice ends up bad and is never tried again", async () => {
  const r = rig(400);
  const sup = r.supervisor();
  try {
    const a = r.commit("ok", "First version");
    await sup.start();
    const c = r.commit("crash", "Always fails");
    await until(() => r.state().bad.includes(c), 10000);
    assert.equal(r.attempts(c), 2);
    assert.equal(r.state().failed[c], undefined, "moved out of failed");
    await new Promise((res) => setTimeout(res, 1200));
    assert.equal(r.attempts(c), 2, "never tried again, even after retryMs");
    assert.equal(r.state().good, a);
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("start() leaves a note when it keeps the good version because the newest commit is blocked", async () => {
  const r = rig(60_000);
  const first = r.supervisor();
  let second: Supervisor | null = null;
  try {
    const a = r.commit("ok", "First version");
    await first.start();
    const c = r.commit("crash", "Fails once");
    await until(() => !!r.state().failed[c], 8000);
    const at = r.state().failed[c];
    await first.stop(0);
    const before = r.notes().length;

    // Failed recently: blocked for now.
    second = r.supervisor();
    await second.start();
    assert.equal(r.notes().length, before + 1);
    assert.deepEqual(r.notes().at(-1), {
      from: a,
      to: c,
      outcome: "rolled_back",
      reason: `kept the version before: the newest one failed to start at ${at} and will be tried again later`,
    });
    await second.stop(0);

    // Failed twice: bad.
    r.setState({ bad: [c], failed: {} });
    second = r.supervisor();
    await second.start();
    assert.equal(r.notes().at(-1).reason, "kept the version before: the newest one failed twice and won't be tried again");
    assert.equal(r.notes().length, before + 2);
    await second.stop(0);

    // Head equal to good: nothing to say.
    r.setState({ good: c, bad: [], failed: {} });
    second = r.supervisor();
    await second.start();
    assert.equal(r.notes().length, before + 2);
  } finally {
    await first.stop(0);
    await second?.stop(0);
    r.done();
  }
});

test("a head that isn't ahead of the running version is said once, with both shas and why, and not moved to", async () => {
  const r = rig(60_000);
  const log: string[] = [];
  const sup = r.supervisor(60_000, { log: (l: string) => log.push(l) });
  try {
    const a = r.commit("ok", "First version");
    const b = r.commit("ok", "Second version");
    await sup.start();
    assert.equal(r.state().good, b);
    const told = (head: string) => log.filter((l) => l.includes(b.slice(0, 7)) && l.includes(head.slice(0, 7)) && /won't move/.test(l));

    // Another line of history: not a descendant, and no ancestor has the running tree.
    r.git("reset", "-q", "--hard", a);
    const c = r.commit("ok", "Another line");
    await until(() => told(c).length > 0, 3000);
    await new Promise((res) => setTimeout(res, 500)); // several more polls
    assert.equal(told(c).length, 1, "once per head, not once per poll");
    assert.match(told(c)[0], /not a descendant/);

    // Going back to an older commit is refused too, with its own reason.
    r.git("reset", "-q", "--hard", a);
    await until(() => told(a).length > 0, 3000);
    assert.match(told(a)[0], /behind|older/);
    assert.equal(r.lines("started").at(-1), b, "never moved");
    assert.equal(r.state().good, b);
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("rewritten history counts as forward: the running commit is gone but an ancestor of head has its tree", async () => {
  const r = rig(60_000);
  const sup = r.supervisor(60_000);
  try {
    const a = r.commit("ok", "First version");
    const b = r.commit("ok", "Second version");
    await sup.start();
    assert.equal(r.state().good, b);
    // b is rewritten out of the branch: the same tree under another sha, then a new commit on top.
    const b2 = r.git("commit-tree", `${b}^{tree}`, "-p", a, "-m", "Second version, rewritten");
    assert.notEqual(b2, b);
    r.git("reset", "-q", "--hard", b2);
    const c = r.commit("ok", "Third version");
    await until(() => r.state().good === c, 8000);
    assert.deepEqual(r.lines("started"), [b, c]);
    // The state is saved just before the note is posted: wait for the note too.
    await until(() => r.notes().some((n) => n.to === c), 8000);
    assert.deepEqual(r.notes().at(-1), { from: b, to: c, outcome: "updated" });
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("a hung hub doesn't leave the look stuck: it times out and the next poll tries again", async () => {
  const r = rig(60_000);
  const sup = r.supervisor(60_000, { hubTimeoutMs: 300 });
  try {
    r.commit("ok", "First version");
    await sup.start();
    r.put("hang", "1");
    const b = r.commit("ok", "Second version");
    const outcome = await Promise.race([sup.look().then(() => "returned"), new Promise((res) => setTimeout(() => res("hung"), 3000))]);
    assert.equal(outcome, "returned", "look() gave up on the hub");
    rmSync(join(r.fake, "hang"));
    await until(() => r.state().good === b, 8000);
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("stopping while a reload is under way leaves no hub or runner behind", async () => {
  const r = rig(60_000);
  let stopped: Promise<void> | null = null;
  let starts = 0;
  let sup: Supervisor;
  // Stop at the line that says the new version is about to start: the old one is already stopped, so the supervisor has
  // no child to kill, and whatever it spawns next would be left running.
  sup = r.supervisor(60_000, { log: (l: string) => void (/^starting version/.test(l) && ++starts === 2 && (stopped ??= sup.stop(0))) });
  try {
    r.commit("ok", "First version");
    await sup.start();
    r.commit("ok", "Second version");
    await until(() => stopped !== null, 5000);
    await stopped;
    await new Promise((res) => setTimeout(res, 1500)); // a late child would be up by now
    assert.deepEqual(strays(r.fake), [], "nothing was started after stop()");
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("a revert doesn't make a stale branch look forward, and a rewritten copy with nothing new isn't reloaded", async () => {
  const r = rig(60_000);
  const log: string[] = [];
  const sup = r.supervisor(60_000, { log: (l: string) => log.push(l) });
  try {
    const a = r.commit("ok", "First version");
    const b = r.commit("ok", "Second version");
    // The running commit reverts b: it has a's files, and a is its own ancestor.
    const rv = r.git("commit-tree", `${a}^{tree}`, "-p", b, "-m", "Revert second");
    r.git("reset", "-q", "--hard", rv);
    await sup.start();
    assert.equal(r.state().good, rv);
    // A stale branch from a: a shares the running files but is behind it, so this isn't ahead.
    r.git("reset", "-q", "--hard", a);
    const s = r.commit("ok", "Stale branch");
    await until(() => log.some((l) => l.includes(s.slice(0, 7)) && /won't move/.test(l)), 3000);
    await new Promise((res) => setTimeout(res, 400));
    assert.equal(r.state().good, rv, "not moved to the stale branch");
    assert.deepEqual(r.lines("started"), [rv]);

    // A rewritten copy of the running commit with nothing new: said once, not reloaded.
    const copy = r.git("commit-tree", `${rv}^{tree}`, "-p", a, "-m", "Revert second, rewritten");
    r.git("reset", "-q", "--hard", copy);
    await until(() => log.some((l) => l.includes(copy.slice(0, 7)) && /nothing new/.test(l)), 3000);
    await new Promise((res) => setTimeout(res, 400));
    assert.equal(log.filter((l) => l.includes(copy.slice(0, 7)) && /nothing new/.test(l)).length, 1);
    assert.deepEqual(r.lines("started"), [rv], "not reloaded onto the same files");
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("stopping while the first version comes up doesn't mark it failed", async () => {
  const r = rig(60_000);
  let sup: Supervisor;
  let stopped: Promise<void> | null = null;
  sup = r.supervisor(60_000, { log: (l: string) => void (/^starting version/.test(l) && (stopped ??= sup.stop(0).then(() => undefined))) });
  try {
    r.commit("slow", "Slow to start");
    await sup.start();
    await stopped;
    const f = join(r.fake, "home/versions/state.json");
    const st = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
    assert.deepEqual(st.failed ?? {}, {}, "not marked failed");
    assert.deepEqual(st.bad ?? [], []);
  } finally {
    await sup.stop(0);
    r.done();
  }
});

test("a running no-op merge stands for its parent: head descending from that parent is forward", async () => {
  const r = rig(60_000);
  const sup = r.supervisor(60_000);
  try {
    const a = r.commit("ok", "First version");
    const b = r.commit("ok", "Second version");
    // The running commit merges a into b and changes nothing: b's files.
    const m = r.git("commit-tree", `${b}^{tree}`, "-p", b, "-p", a, "-m", "No-op merge");
    r.git("reset", "-q", "--hard", m);
    await sup.start();
    assert.equal(r.state().good, m);
    // The branch moves on from b, not from the merge.
    r.git("reset", "-q", "--hard", b);
    const c = r.commit("ok", "Third version");
    await until(() => r.state().good === c, 8000);
    assert.deepEqual(r.lines("started"), [m, c]);
  } finally {
    await sup.stop(0);
    r.done();
  }
});
