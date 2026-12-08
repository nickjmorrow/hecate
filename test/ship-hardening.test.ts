// The ship scan after an adversarial review: patterns that can't be made to run for minutes, nothing opened that
// isn't a regular file, the commit read off the hub's thread, renames, false positives, warnings that fail closed,
// warnings in other outgoing commits, and an auto-ship that doesn't hold the reply that starts it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, startHub } from "./helpers.ts";
import { HubClient } from "../src/runner/hub-client.ts";
import { gitMetaSnapshot, runShip, scanCommit, scanLine, scanOutgoing, type Lookup } from "../src/runner/ship.ts";
import { HttpError } from "../src/hub/db.ts";
import { settleAutoShips, trackAutoShip } from "../src/hub/ship.ts";
import type { Ship, ShipRun } from "../src/shared/types.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-shiphard-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

const RULES_TS = new URL("../src/runner/ship-rules.ts", import.meta.url).pathname;
const SHIP_TS = new URL("../src/runner/ship.ts", import.meta.url).pathname;

/** A seeded generator (mulberry32): the same bytes every run. */
function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { bytes: (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(next() * 256))) };
}

const hard = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => !h.warn).map((h) => h.rule);
const warns = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => h.warn).map((h) => h.rule);

test("no pattern can be made to run long: adversarial lines of 50 000 and 200 000 characters cost about 4 times as much, never 16", () => {
  const script = `
    import { scanLine } from ${JSON.stringify(RULES_TS)};
    const cases = {
      "ssh flags": (n) => "ssh " + "-a ".repeat(n / 3),
      "ssh words": (n) => "ssh " + "x ".repeat(n / 2),
      "ssh tabs": (n) => "ssh" + "\\t-a".repeat(n / 3),
      "tilde": (n) => "~/".repeat(n / 2),
      "digits": (n) => "12 ".repeat(n / 3),
      "phones": (n) => "555-234-5678 ".repeat(n / 13),
      "colons": (n) => "a:".repeat(n / 2),
      "ipv6": (n) => "1:2:3:4:5:6:7:".repeat(n / 14),
      "equals": (n) => "A".repeat(n) + "=====",
      "assign": (n) => "token=".repeat(n / 6),
      "assign2": (n) => "api_key = " + "a".repeat(n),
      "bearer": (n) => "Bearer ".repeat(n / 7),
      "url": (n) => "http://".repeat(n / 7),
      "unc": (n) => "\\\\\\\\a".repeat(n / 3),
      "dots": (n) => "aaaa.".repeat(n / 5),
      "dashes": (n) => "12-34-".repeat(n / 6),
      "slashes": (n) => "a/".repeat(n / 2),
      "streets": (n) => "12 Aaaa ".repeat(n / 8),
      "hex": (n) => "9f3c1e".repeat(n / 6),
    };
    const out = {};
    for (const [k, g] of Object.entries(cases)) for (const n of [50000, 200000]) {
      const s = g(n);
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t = performance.now();
        scanLine(s, "x", {});
        best = Math.min(best, performance.now() - t);
      }
      out[k + " " + n] = best;
    }
    console.log(JSON.stringify(out));
  `;
  const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 60_000 }).trim().split("\n").at(-1)!) as Record<string, number>;
  // Best of three runs each; four times the text may cost up to about 10 times as much (linear is 4, quadratic 16), whatever the load.
  for (const [k, ms] of Object.entries(out)) {
    if (!k.endsWith(" 200000")) continue;
    const small = Math.max(out[k.replace(" 200000", " 50000")], 15);
    assert.ok(ms < small * 10, `${k}: ${ms.toFixed(0)} ms against ${small.toFixed(0)} ms for a quarter of it`);
  }
});

test("a FIFO anywhere git would read under .git never stalls: it is found by looking, and counts as unreadable", () => {
  for (const name of ["commondir", "shallow", "packed-refs", "HEAD", "config"]) {
    const dir = join(scratch, `fifo-${name}`);
    mkdirSync(join(dir, ".git"), { recursive: true });
    for (const f of ["HEAD", "config"]) if (f !== name) writeFileSync(join(dir, ".git", f), f === "HEAD" ? "ref: refs/heads/main\n" : "[core]\n");
    execFileSync("mkfifo", [join(dir, ".git", name)]);
    const script = `import { unreadableInclude } from ${JSON.stringify(SHIP_TS)}; console.log(JSON.stringify(unreadableInclude(${JSON.stringify(dir)})));`;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 8000 }).trim();
    assert.equal(out, JSON.stringify(name === "commondir" ? ".git (or commondir)" : name), `a FIFO as ${name}`);
  }
});

let n = 0;
function repo(files: Record<string, string> = { "README.md": "Kiln\n" }) {
  const dir = join(scratch, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Kiln Bot");
  git("config", "user.email", "1+kiln@users.noreply.github.com");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git("add", ".");
  git("commit", "-qm", "First");
  return { dir, git, head: git("rev-parse", "HEAD") };
}
type Repo = ReturnType<typeof repo>;
const AWS = "AK" + "IA" + "Q7XZ2M4K9P3R8T6W";

test("the commit is read off the hub's thread: a 4 MB diff doesn't hold the event loop, and a slow read fails closed", async () => {
  const r = repo();
  writeFileSync(join(r.dir, "blob.txt"), seeded(7).bytes(3 << 20).toString("base64") + "\n");
  r.git("add", ".");
  r.git("commit", "-qm", "Big");
  const head = r.git("rev-parse", "HEAD");
  let worst = 0;
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    worst = Math.max(worst, now - last - 10);
    last = now;
  }, 10);
  const got = await scanCommit(r.dir, head);
  clearInterval(timer);
  assert.deepEqual(got.hits.map((h) => h.rule), ["a long random-looking string"], "it still reads the blob");
  assert.ok(worst < 250, `the event loop stalled ${worst} ms`);
  await assert.rejects(scanCommit(r.dir, head, undefined, {}, 1), /took longer/);
});

test("renames and moves are read: the new name is scanned, and a secret in a folder name is a hit that isn't quoted", async () => {
  const r = repo({ "README.md": "Kiln\n", "notes.txt": "plain words here to keep it a rename\n".repeat(20) });
  r.git("mv", "notes.txt", ".env");
  r.git("commit", "-qm", "Move");
  const moved = await scanCommit(r.dir, r.git("rev-parse", "HEAD"));
  assert.deepEqual(moved.warnings.map((h) => h.file), [".env"]);
  mkdirSync(join(r.dir, `logs-${AWS}`));
  r.git("mv", "README.md", `logs-${AWS}/README.md`);
  r.git("commit", "-qm", "Move again");
  const folder = await scanCommit(r.dir, r.git("rev-parse", "HEAD"));
  assert.deepEqual(folder.hits.map((h) => h.rule), ["an AWS access key"]);
  assert.ok(!JSON.stringify(folder.hits).includes(AWS), "the name isn't in a hit");
  // A content hit in a file whose name is flagged doesn't name the file either.
  writeFileSync(join(r.dir, `logs-${AWS}`, "a.txt"), "ssh kiln.local\n");
  r.git("add", ".");
  r.git("commit", "-qm", "Content");
  const inside = await scanCommit(r.dir, r.git("rev-parse", "HEAD"));
  assert.ok(inside.hits.length > 0 && !JSON.stringify(inside.hits).includes(AWS), JSON.stringify(inside.hits));
  // A ref name warns like any text.
  r.git("branch", "call/555-234-5678");
  const refs = await scanOutgoing(r.dir, [], undefined, async () => null);
  assert.ok(refs.warnings.some((h) => h.file === "ref refs/heads/call/555-234-5678" && h.rule === "a phone number"), JSON.stringify(refs.warnings));
});

test("ordinary code isn't refused: only a value that looks secret refuses, other literals warn, and ~/ warns only for personal folders", () => {
  for (const code of ["inputTokens = x.usage?.input_tokens ?? 0", 'client_secret=os.environ["CLIENT_SECRET"]', "token=abc&device=sim", "const authToken = this.config.authToken", "password=getPassword(user)", "apiKey = loadKey()"]) {
    assert.deepEqual([...hard(code), ...warns(code)], [], code);
  }
  assert.deepEqual(hard("DB_PASSWORD=hunter" + "2-Orchard9"), ["an unquoted secret in an assignment"]);
  assert.deepEqual(hard("TOKEN=3fa94c07d1b2" + "8e65f0a7c4d93b1e8f26"), ["an unquoted secret in an assignment"]);
  const pwLine = "password=aaaa" + "1111zz";
  assert.deepEqual([hard(pwLine), warns(pwLine)], [["an unquoted secret in an assignment"], []], "a password-named value with a digit refuses");
  assert.deepEqual([hard("api_token=abcd1111zz"), warns("api_token=abcd1111zz")], [[], ["an unquoted secret in an assignment"]], "a short literal under a token name only warns");
  for (const t of ["~/.hecate/plan-token", "~/.claude/skills", "see ~/Projects/kiln", "~/.config/git"]) assert.deepEqual([...hard(t), ...warns(t)], [], t);
  for (const t of ["~/Documents/taxes.txt", "~/.ssh/id_rsa", "cd ~/Downloads", "~/Library/Keychains"]) assert.deepEqual(warns(t), ["a path in a personal folder (~/Documents, ~/.ssh…)"], t);
});

test("only real path or URL contexts are exempt: a webhook URL and slashed base64 tokens are caught, paths stay clean", () => {
  const rnd = seeded(11);
  const b62 = (len: number) => Array.from(rnd.bytes(len), (b) => ("ABCDEFGHIJKLMNOPQRSTUVWXYZ" + "abcdefghijklmnopqrstuvwxyz" + "0123456789")[b % 62]).join("");
  for (let i = 0; i < 10; i++) {
    const hook = `https://hooks.slack.com/services/T${b62(8)}/B${b62(8)}/${b62(24)}`;
    assert.deepEqual(hard(`url = "${hook}"`), ["a long random-looking string"], hook);
  }
  // 32-64 character base64 cut by slashes: not a path (no leading slash, no URL), so judged by randomness.
  let caught = 0;
  const total = 60;
  for (let i = 0; i < total; i++) {
    const t = rnd.bytes(48).toString("base64").slice(0, 32 + (i % 33)).split("");
    for (const at of [7, 15, 24]) t[at] = "/";
    caught += hard(`secret ${t.join("")} end`).length ? 1 : 0;
  }
  assert.ok(caught >= total - 3, `caught ${caught} of ${total}`);
  for (const ok of [
    "/private/var/folders/zz/k3Jd9sAb12Xx34Yy56Zz78Aa90Bb/T/hecate-ship-k3Jd9s/elsewhere-26",
    "see app/Sources/HecateShared/Models/Task2Stuff/TaskCardViewModel",
    "https://github.com/acme/kiln/commit/3fa94c07d1b28e65f0a7c4d93b1e8f26a05d7b3c",
    "https://registry.example.com/v2/kiln/blobs/sha256/5d1e90c3a7b42f68e1d07a39c5b4f2680a9c3e57d1b84f26b6e2a0d49c1f7358",
  ]) {
    assert.deepEqual([...hard(ok), ...warns(ok)], [], ok);
  }
  assert.deepEqual(warns("https://example.com/files/3fa94c07d1b28e65f0a7c4d93b1e8f26a05d7b3c"), ["a long random-looking string"], "other hex in a URL warns");
});

type H = Awaited<ReturnType<typeof startHub>>;
async function doneTask(h: H, id: string, path: string, commit: string, changed: string[] = []) {
  if (h.store.project(id)?.path !== path) assert.equal((await h.app("PUT", `/v1/projects/${id}`, { name: id[0].toUpperCase() + id.slice(1), path })).status, 200);
  const task = (await h.app("POST", `/v1/projects/${id}/tasks`, { brief: "Make the thing" })).body;
  await h.runner("PUT", `/v1/tasks/${task.id}/state`, { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: false, interrupts: 0 });
  const ev = (kind: string, data: Record<string, unknown>) => h.runner("POST", "/v1/events", { projectId: id, taskId: task.id, kind, data });
  await ev("task_result", { status: "passed", summary: "", filesChanged: changed, outsideOwned: [], checks: [], verdict: null });
  await ev("verdict", { result: "pass", text: "ok" });
  await ev("task_done", { summary: "Done.", commit });
  return task.id as string;
}
const setRecipe = (h: H, id: string, steps: string[], autoShip = false) => h.app("PUT", `/v1/projects/${id}/ship`, { steps, autoShip, privacyCheck: null });
const warningOf = async (h: H, task: string) => (await h.app("GET", `/v1/tasks/${task}/ships`)).body.warning as { file: string; why: string }[];
const never: Lookup = async () => {
  throw new Error("not asked");
};

test("a warning that can't be made fails closed: a missing commit, a slow scan, a FIFO under .git; and a FIFO include still lists the commit's warnings", async () => {
  const r = repo({ "README.md": "Kiln\n", ".env": "PORT=80\n" });
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["true"]);
    // A commit the folder doesn't have.
    const lost = await doneTask(h, "kiln", r.dir, "abcdef1234567");
    assert.ok((await warningOf(h, lost)).some((w) => w.file === ".git" && /isn't in the repository/.test(w.why)));
    assert.equal((await h.app("POST", `/v1/tasks/${lost}/ship`)).status, 409);
    // A scan that can't finish in time.
    const task = await doneTask(h, "kiln", r.dir, r.head, [".env"]);
    process.env.HECATE_SHIP_SCAN_MS = "1";
    try {
      assert.ok((await warningOf(h, task)).some((w) => w.file === ".git" && /couldn't be scanned/.test(w.why)));
      assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`)).status, 409, "held until he confirms it");
    } finally {
      delete process.env.HECATE_SHIP_SCAN_MS;
    }
    // A FIFO under .git (shallow): answered at once, and it warns.
    execFileSync("mkfifo", [join(r.dir, ".git", "shallow")]);
    const t0 = Date.now();
    const shallow = await warningOf(h, task);
    assert.ok(Date.now() - t0 < 2000, "no wait on the FIFO");
    assert.ok(shallow.some((w) => w.file.startsWith(".git (a file git")), JSON.stringify(shallow));
    assert.ok(shallow.some((w) => w.file === ".git" && /couldn't be scanned/.test(w.why)), "a shallow boundary that can't be read means nothing can be said about what is sent");
    rmSync(join(r.dir, ".git", "shallow"));
    // A FIFO as an include: same.
    const fifo = join(scratch, `include-${++n}`);
    execFileSync("mkfifo", [fifo]);
    r.git("config", "include.path", fifo);
    const inc = await warningOf(h, task);
    assert.ok(inc.some((w) => w.file === ".env"), JSON.stringify(inc));
    assert.ok(inc.some((w) => w.file.startsWith(".git (a file git")));
  } finally {
    await h.stop();
  }
});

function fakeHub() {
  const calls: [string, string | null][] = [];
  const hub = {
    call: async (_m: string, path: string, body: { state?: string; note?: string | null }) => {
      if (path.endsWith("/finish")) calls.push([body.state!, body.note ?? null]);
      return {};
    },
  } as unknown as HubClient;
  return { hub, calls };
}

test("a push is refused for a warning-level match in any outgoing commit he didn't confirm; the claim carries what he did", async () => {
  const r = repo();
  const bare = join(scratch, `bare-${++n}.git`);
  execFileSync("git", ["init", "-q", "--bare", bare]);
  r.git("remote", "add", "origin", bare);
  r.git("push", "-q", "origin", "main");
  // An older commit, never shown in a Ship warning, holds a .env; the task's own commit is clean.
  writeFileSync(join(r.dir, ".env"), "PORT=80\n");
  r.git("add", ".");
  r.git("commit", "-qm", "Older");
  writeFileSync(join(r.dir, "a.txt"), "a\n");
  r.git("add", ".");
  r.git("commit", "-qm", "Task");
  const baseline = await gitMetaSnapshot(r.dir);
  const { hub, calls } = fakeHub();
  const run = (confirmed: string[]): ShipRun => ({ path: r.dir, steps: ["true"], privacyCheck: null, env: {}, gitBaseline: baseline, confirmed });
  const o = { lookup: never, retryMs: 1, guardRoot: join(scratch, "guard") };
  const ship = { id: "s1", trigger: "button" } as Ship;
  assert.equal(await runShip(hub, ship, run([]), o), "refused");
  assert.match(calls.at(-1)![1]!, /didn't confirm in the Ship warning \(\.env\)/);
  assert.equal(await runShip(hub, ship, run(["a.txt"]), o), "refused", "confirming another file isn't enough");
  assert.equal(await runShip(hub, ship, run([".env"]), o), "passed");

  // The hub lists the older commit's warning too (what the remote-tracking refs say isn't pushed), and sends what he confirmed.
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["true"]);
    const task = await doneTask(h, "kiln", r.dir, r.git("rev-parse", "HEAD"), ["a.txt"]);
    const files = (await warningOf(h, task)).map((w) => w.file);
    assert.ok(files.includes(".env"), files.join(", "));
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: files })).status, 201);
    const claimed = (await h.runner("POST", "/v1/ships/claim")).body as { run: ShipRun };
    assert.deepEqual([...claimed.run.confirmed!].sort(), [...files].sort());
  } finally {
    await h.stop();
  }
});

test("a missing .git baseline refuses the ship instead of skipping the check", async () => {
  const r = repo();
  const { hub, calls } = fakeHub();
  const run: ShipRun = { path: r.dir, steps: ["true"], privacyCheck: null, env: {} };
  assert.equal(await runShip(hub, { id: "s2", trigger: "button" } as Ship, run, { lookup: never, retryMs: 1, guardRoot: join(scratch, "guard") }), "refused");
  assert.match(calls.at(-1)![1]!, /no approved state/);
});

test("an auto-ship runs after the reply that starts it, and a failure or a 409 from a concurrent ship is harmless", async () => {
  const r = repo();
  writeFileSync(join(r.dir, "blob.txt"), seeded(3).bytes(2 << 20).toString("base64") + "\n");
  r.git("add", ".");
  r.git("commit", "-qm", "Big");
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["true"], true);
    const task = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "x" })).body.id as string;
    await h.runner("PUT", `/v1/tasks/${task}/state`, { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: false, interrupts: 0 });
    const ev = (kind: string, data: Record<string, unknown>) => fetch(`${h.url}/v1/events`, { method: "POST", headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" }, body: JSON.stringify({ projectId: "kiln", taskId: task, kind, data }) });
    await ev("task_result", { status: "passed", summary: "", filesChanged: ["blob.txt"], outsideOwned: [], checks: [], verdict: null });
    await ev("verdict", { result: "pass", text: "ok" });
    const reply = await ev("task_done", { summary: "Done.", commit: r.git("rev-parse", "HEAD") });
    assert.equal(reply.status, 200);
    assert.equal(h.store.db.prepare("SELECT COUNT(*) AS c FROM ships").get()!.c, 0, "the reply came before the auto-ship was settled");
    await settleAutoShips();
    assert.equal(h.store.db.prepare("SELECT COUNT(*) AS c FROM ships").get()!.c, 1, "and it is recorded after");
  } finally {
    await h.stop();
  }
  let unhandled = false;
  const mark = () => (unhandled = true);
  process.once("unhandledRejection", mark);
  trackAutoShip(Promise.reject(new HttpError(409, "a ship is already queued")));
  trackAutoShip(Promise.reject(new Error("boom")));
  await settleAutoShips();
  await new Promise((res) => setTimeout(res, 20));
  process.off("unhandledRejection", mark);
  assert.equal(unhandled, false);
});
