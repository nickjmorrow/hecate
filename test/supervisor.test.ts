import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Supervisor } from "../src/supervisor.ts";
import { until } from "./helpers.ts";

// A stand-in hub and runner, committed to a throwaway repo, so each commit is a "version" the supervisor can move to.
const HUB = (mode: string) => `
import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
const dir = process.env.FAKE_DIR;
const MODE = ${JSON.stringify(mode)};
if (MODE === "crash") { console.error("Error: boom at start"); console.error("Node.js v26"); process.exit(1); }
appendFileSync(dir + "/started", process.env.HECATE_VERSION + "\\n");
createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    if (req.url === "/v1/health") return res.end("{}");
    if (req.method === "GET" && req.url.startsWith("/v1/updates")) return res.end(JSON.stringify({ autoReload: readFileSync(dir + "/auto", "utf8").trim() === "1" }));
    if (req.method === "POST" && req.url === "/v1/updates") { appendFileSync(dir + "/notes", body + "\\n"); return res.end("{}"); }
    res.statusCode = 404; res.end("{}");
  });
}).listen(Number(process.env.FAKE_PORT), "127.0.0.1");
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
    assert.equal(lines("drains").at(-1), "false", "new work is let through again while it waits");
    put("busy", "0");
    await until(() => state().good === b, 8000);
    assert.deepEqual(lines("started"), [a, b]);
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
    rmSync(fake, { recursive: true, force: true });
  }
});
