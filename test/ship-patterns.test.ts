// The ship scan's second pass: the patterns the first one missed (unquoted assignments, bearer tokens, hex secrets,
// random base64 with separators), what only warns (he confirms it in the Ship warning), file and ref names, the
// example.com identities, the .git baseline read again when the ship runs, and the Ship warning read off the hub's thread.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

/** Seeded bytes (mulberry32): the same every run, so what is caught is a fact and not a chance. */
function randomBytes(n: number, seed = 1): Buffer {
  let a = (seed + n) >>> 0;
  return Buffer.from(
    Array.from({ length: n }, () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 256);
    }),
  );
}
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, startHub } from "./helpers.ts";
import { HubClient } from "../src/runner/hub-client.ts";
import { emailAllowed, emailWarns, gitLsRemote, gitMetaSnapshot, runShip, scanDiff, scanLine, scanOutgoing, scanPath, scrub, sensitiveName, type Lookup, type LsRemote } from "../src/runner/ship.ts";
import type { Ship, ShipRun } from "../src/shared/types.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-shippat-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

// Made-up values in the shapes the scan looks for, put together here so this file holds none of them whole.
const RANDOM = "q8Zr2LmX9vT4kP7n" + "W1sY6bH3dF5jC0gA";
const HEX40 = "3fa94c07d1b28e65f0a7" + "c4d93b1e8f26a05d7b3c";
const HEX64 = "5d1e90c3a7b42f68" + "e1d07a39c5b4f268" + "0a9c3e57d1b84f26" + "b6e2a0d49c1f7358";
const AWS = "AK" + "IA" + "Q7XZ2M4K9P3R8T6W";
const NOREPLY = "1+kiln@users.noreply.github.com";

const hard = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => !h.warn).map((h) => h.rule);
const warns = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => h.warn).map((h) => h.rule);

test("unquoted assignments, .env lines and bearer tokens are hits; code and stand-ins aren't", () => {
  const caught: [string, string][] = [
    [`TOKEN=${HEX40}`, "an unquoted secret in an assignment"],
    [`export API_KEY=${RANDOM}`, "an unquoted secret in an assignment"],
    ["DB_PASSWORD=hunter" + "2-Orchard9", "an unquoted secret in an assignment"],
    [`--token=ab12cd34ef56`, "an unquoted secret in an assignment"],
    [`curl -H "Authorization: Bearer ${RANDOM}" https://x`, "an authorization header value"],
    ["Authorization: Basic " + "dXNlcjpwYXNzd29yZDEyMzQ=", "an authorization header value"],
  ];
  for (const [text, rule] of caught) assert.deepEqual(hard(text), [rule], text);
  for (const text of ["token=this.token", "TOKEN=changeme123", "token=$TOKEN_FROM_ENV", "password=getPassword(config)", "TOKEN=", "token = process.env.TOKEN", "Authorization: Bearer <token>", "Bearer ${token}", "secretFile=/etc/kiln/secret"]) {
    assert.deepEqual(hard(text), [], text);
  }
});

test("random strings are judged whole: separators no longer hide a token, and a big base64 blob is a hit", () => {
  // Made up, each with three or more of / _ - and over 4.2 bits a character.
  for (const t of ["q8Zr2L-mX9vT_4kP7n" + "W1sY-6bH3d_F5jC0gA-Rt9Vw", "Zk3_Qm-9xTb_Lw2-Vn8" + "_Rp4-Hc7_Yd5-Jf6_Gs1-Bq0", "n7Hd-3Fq_Zs9-Lw2_V" + "x5-Rt8_Kc4-Mb6_Pj1-Yg0"]) {
    assert.deepEqual(hard(`value ${t}`), ["a long random-looking string"], t);
  }
  // Seeded sample of real random base64 (standard and URL-safe): nearly all are caught, none of them skipped for their separators.
  let seen = 0;
  for (let i = 0; i < 400; i++) {
    const urlsafe = randomBytes(36, i * 2 + 1).toString("base64url");
    const std = randomBytes(36, i * 2 + 2).toString("base64");
    seen += hard(`a ${urlsafe} b`).length + hard(`a ${std} b`).length;
  }
  assert.ok(seen >= 780, `caught ${seen} of 800`);
  assert.deepEqual(hard(`blob ${randomBytes(1 << 20).toString("base64")}`), ["a long random-looking string"], "a 1 MB base64 blob");
  // Known shapes in known contexts stay out.
  for (const t of [
    `"/private/var/folders/zz/k3Jd9sAb12/T/hecate-ship-k3Jd9s/elsewhere-26.git"`,
    "see app/Sources/HecateShared/Models/Task2Stuff/TaskCardViewModel",
    "test-hecate-shipwarning-confirm2-view-model-final",
    `"integrity": "sha512-${RANDOM}${RANDOM}=="`,
    `url(data:image/png;base64,${RANDOM}${RANDOM})`,
  ]) {
    assert.deepEqual(hard(t), [], t);
  }
  assert.deepEqual(hard(`"resolved": "${RANDOM}-a_b-c_d-e"`, "package-lock.json"), [], "lockfiles list hashes");
});

test("40- and 64-hex strings warn unless a commit or digest context says what they are", () => {
  assert.deepEqual(hard(`value ${HEX40}`), [], "a hex string of 40 isn't a hard hit");
  assert.deepEqual(warns(`value ${HEX40}`), ["a long random-looking string"]);
  assert.deepEqual(warns(`value = "${HEX64}"`), ["a long random-looking string"]);
  for (const t of [`commit ${HEX40}`, `merged ${HEX40} into main`, `https://github.com/acme/kiln/commit/${HEX40}`, `uses: acme/setup@${HEX40}`, `git+https://x/y.git#${HEX40}`, `"revision": "${HEX40}"`, `sha256 ${HEX64}`, `digest: sha256:${HEX64}`, `checksum ${HEX64}`]) {
    assert.deepEqual([...hard(t), ...warns(t)], [], t);
  }
  assert.deepEqual(hard(`hex ${"9f3c".repeat(4)}${"a1b7".repeat(4)}0e`), ["a long random-looking string"], "other lengths still refuse");
  // Output isn't masked for what only warns (git object names are all over a step's output).
  assert.equal(scrub(`value ${HEX40}`), `value ${HEX40}`);
});

test("phone numbers, street addresses, home paths, IPv6 addresses and bare host names warn, per file", () => {
  const cases: [string, string][] = [
    ["call (555) 234-5678 today", "a phone number"],
    ["call 555-234-5678", "a phone number"],
    ["call +1 555 234 5678", "a phone number"],
    ["call +44 20 7946 0958", "a phone number"],
    ["lives at 221 Orchard Street", "a street address"],
    ["12 West Kiln Avenue", "a street address"],
    ["/home/orchardkeeper/notes", "a home folder path (/home, C:\\Users)"],
    ["C:\\Users\\orchardkeeper\\Documents\\", "a home folder path (/home, C:\\Users)"],
    ["cat ~/Documents/taxes.txt", "a path in a personal folder (~/Documents, ~/.ssh…)"],
    ["addr 2a02:6b8:a:b:c:d:e:f here", "an IPv6 address"],
    ["addr 2a02:6b8::1234 here", "an IPv6 address"],
    ["ssh attic uptime", "a bare host name"],
    ["ssh -p 2222 attic", "a bare host name"],
    ["open http://nas/files", "a bare host name"],
  ];
  for (const [text, rule] of cases) {
    assert.deepEqual(warns(text, "notes.md"), [rule], text);
    assert.deepEqual(hard(text), [], `${text}: only a warning`);
  }
  assert.equal(scanLine("call 555-234-5678", "x", { file: "docs/notes.md" })[0].file, "docs/notes.md", "a warning names its file");
  for (const text of [
    "call 555-0142 or 555-555-0142",
    "version 2026-12-07 and 12:30:45 and ::1 and fe80::1 and 2001:db8::1",
    "see /home/runner/work and /home/me/x",
    "ssh git@github.com and ssh into the box and ssh -T git@github.com",
    "http://localhost:3000 and https://example.com and http://127.0.0.1/",
    "1 Way and 3 apples and 10 Downing",
    "cp ./a ../b",
  ]) {
    assert.deepEqual([...hard(text), ...warns(text)], [], text);
  }
  assert.equal(scrub("ssh attic and 555-234-5678"), "ssh attic and 555-234-5678", "output keeps what only warns");
});

test("file names are read with the same rules, and .env, keys and certificates always warn", () => {
  for (const f of [".env", "config/.env.production", ".env.local", "tls/server.pem", "a/b.p12", "c.pfx", "secrets/app.key", "id_rsa", "home/.ssh/id_ed25519", "id_ecdsa", "KEY.PEM"]) {
    assert.ok(sensitiveName(f), f);
    const w = scanPath(f);
    assert.deepEqual([w.length, w[0]?.warn, w[0]?.file], [1, true, f], f);
  }
  for (const f of ["README.md", "src/env.ts", "id_rsa.pub", "docs/keyboard.md", "src/monkey.ts", "environment.yml"]) assert.equal(scanPath(f).length, 0, f);
  // A secret in a name is a hit that doesn't repeat it.
  const named = scanPath(`logs/${AWS}.txt`, "commit abc1234");
  assert.equal(named.length, 1);
  assert.ok(!named[0].where.includes("AKIA") && !named[0].masked.includes(AWS.slice(4)), "the name is never quoted");
  assert.equal(named[0].rule, "an AWS access key");
  // An empty new file has no +++ line; its name is still read.
  const diff = ["diff --git a/.env b/.env", "new file mode 100644", "index 0000000..e69de29", "diff --git a/src/a.ts b/src/a.ts", "new file mode 100644", "index 0000000..3b18e51", "--- /dev/null", "+++ b/src/a.ts", "@@ -0,0 +1 @@", "+hello"].join("\n");
  const hits = scanDiff(diff, "commit abc1234");
  assert.deepEqual(hits.map((h) => [h.rule, h.warn, h.file]), [["a file name that usually holds a secret (.env, a key or certificate)", true, ".env"]]);
});

let n = 0;
function repo(files: Record<string, string> = { "README.md": "Kiln\n" }, email = NOREPLY) {
  const dir = join(scratch, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Kiln Bot");
  git("config", "user.email", email);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git("add", ".");
  git("commit", "-qm", "First");
  return { dir, git, head: git("rev-parse", "HEAD") };
}
const offline: LsRemote = (cwd, url) => gitLsRemote(cwd, url);

test("a push's scan reads file names and ref names, and warns on .env files and example.com identities", async () => {
  const r = repo({ "README.md": "Kiln\n", ".env": "", "tls/server.pem": "x\n" });
  const warned = await scanOutgoing(r.dir, [], undefined, offline);
  assert.deepEqual(warned.hits, []);
  assert.deepEqual(warned.warnings.map((h) => h.file).sort(), [".env", "tls/server.pem"]);

  // A ref's name goes to the remote too.
  r.git("branch", `leak-${AWS}`);
  const refd = await scanOutgoing(r.dir, [], undefined, offline);
  assert.deepEqual(refd.hits.map((h) => [h.where, h.rule]), [["a ref name (refs/heads/…)", "an AWS access key"]]);
  assert.ok(!JSON.stringify(refd.hits).includes(AWS));

  // example.com is allowed (tests use it), but isn't his noreply address: a warning, not a refusal.
  assert.ok(emailAllowed("kiln@example.com") && emailAllowed("a@example.org") && emailAllowed("b@example.net"));
  assert.ok(emailWarns("kiln@example.com") && emailWarns("a@sub.example.org") && !emailWarns(NOREPLY) && !emailWarns("kiln@example.com", ["@example.com"]));
  const ex = repo({ "README.md": "Kiln\n" }, "kiln@example.com");
  const got = await scanOutgoing(ex.dir, [], undefined, offline);
  assert.deepEqual(got.hits, []);
  assert.deepEqual(
    got.warnings.map((h) => h.file).sort(),
    ["commit author", "commit committer"],
  );
  const allowed = await scanOutgoing(ex.dir, [], undefined, offline, { allowEmails: ["@example.com"] });
  assert.deepEqual(allowed.warnings, [], "an address he allowed doesn't warn");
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
const setRecipe = (h: H, id: string, steps: string[]) => h.app("PUT", `/v1/projects/${id}/ship`, { steps, autoShip: false, privacyCheck: null });
const never: Lookup = async () => {
  throw new Error("not asked");
};

test("the Ship warning lists what only warns in the task's commit, and the hub holds the ship until he confirms it", async () => {
  const r = repo({ "README.md": "Kiln\n" });
  writeFileSync(join(r.dir, ".env"), "PORT=80\n");
  writeFileSync(join(r.dir, "notes.md"), "call (555) 234-5678\n");
  r.git("add", ".");
  r.git("commit", "-qm", "Add notes");
  const head = r.git("rev-parse", "HEAD");
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["true"]);
    const task = await doneTask(h, "kiln", r.dir, head, [".env", "notes.md"]);
    const warning = (await h.app("GET", `/v1/tasks/${task}/ships`)).body.warning as { file: string; why: string }[];
    assert.deepEqual(warning.map((w) => w.file).sort(), [".env", "notes.md"]);
    assert.match(warning.find((w) => w.file === "notes.md")!.why, /a phone number/);
    assert.ok(!JSON.stringify(warning).includes("482"), "the value isn't in the warning");
    const held = await h.app("POST", `/v1/tasks/${task}/ship`);
    assert.equal(held.status, 409);
    assert.match(held.body.error, /\.env \(.*notes\.md/);
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: [".env"] })).status, 409, "every file must be confirmed");
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: [".env", "notes.md"] })).status, 201);
  } finally {
    await h.stop();
  }
});

test("the .git baseline is checked again when the ship runs: a hook planted after he asked refuses it, and nothing runs", async () => {
  const r = repo();
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", [`touch ${join(r.dir, "ran.txt")}`]);
    const task = await doneTask(h, "kiln", r.dir, r.head);
    const warning = (await h.app("GET", `/v1/tasks/${task}/ships`)).body.warning as { file: string }[];
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: warning.map((w) => w.file) })).status, 201);
    // Between the click and the run:
    writeFileSync(join(r.dir, ".git/hooks/pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const claimed = (await h.runner("POST", "/v1/ships/claim")).body as { ship: Ship; run: ShipRun };
    assert.ok(Array.isArray(claimed.run.gitBaseline), "the hub sends the approved baseline");
    const how = await runShip(new HubClient(h.url, RUNNER), claimed.ship, claimed.run, { lookup: never, lsRemote: offline });
    assert.equal(how, "refused");
    const ship = (await h.app("GET", `/v1/tasks/${task}/ships`)).body.ships[0] as Ship;
    assert.match(ship.note!, /Refused before step 1: the project's \.git settings or hooks changed after you approved them \(\.git\/hooks\/pre-push\)/);
    assert.ok(!existsSync(join(r.dir, "ran.txt")), "no step ran");
  } finally {
    await h.stop();
  }
});

test("the run-time .git check fails closed: never approved, unreadable, or not what was approved", async () => {
  const r = repo();
  const calls: [string, string | null][] = [];
  const fake = {
    call: async (_m: string, path: string, body: { state?: string; note?: string | null }) => {
      if (path.endsWith("/finish")) calls.push([body.state!, body.note ?? null]);
      return {};
    },
  } as unknown as HubClient;
  const ship = { id: "s1", trigger: "button" } as Ship;
  const run = (gitBaseline: ShipRun["gitBaseline"]): ShipRun => ({ path: r.dir, steps: [`touch ${join(r.dir, "ran.txt")}`], privacyCheck: null, env: {}, gitBaseline });
  const o = { lookup: never, lsRemote: offline, retryMs: 1, guardRoot: join(scratch, "guard") };

  assert.equal(await runShip(fake, ship, run(false), o), "refused");
  assert.match(calls.at(-1)![1]!, /never approved/);
  const approved = await gitMetaSnapshot(r.dir);
  assert.equal(await runShip(fake, ship, run(approved!.map(([k, v]) => (k === "core.hooksPath" ? [k, "elsewhere"] : [k, v]))), o), "refused");
  assert.match(calls.at(-1)![1]!, /core\.hooksPath/);
  assert.ok(!existsSync(join(r.dir, "ran.txt")));
  // The same state it was approved in runs.
  assert.equal(await runShip(fake, ship, run(approved), o), "passed");
  assert.ok(existsSync(join(r.dir, "ran.txt")));
});

test("a FIFO named by include.path doesn't stall the hub: the Ship warning answers at once and warns", async () => {
  const r = repo();
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["true"]);
    const task = await doneTask(h, "kiln", r.dir, r.head);
    const fifo = join(scratch, `fifo-${++n}`);
    execFileSync("mkfifo", [fifo]);
    r.git("config", "include.path", fifo);
    const t0 = Date.now();
    const pending = h.app("GET", `/v1/tasks/${task}/ships`);
    const other = await h.app("GET", "/v1/projects/kiln/ship");
    assert.equal(other.status, 200);
    assert.ok(Date.now() - t0 < 1500, `another request waited ${Date.now() - t0} ms`);
    const got = (await pending).body;
    assert.ok(Date.now() - t0 < 2500, "the warning itself doesn't wait on the FIFO");
    assert.ok((got.warning as { file: string }[]).some((w) => w.file.startsWith(".git (a file git")), JSON.stringify(got.warning));
    // The snapshot at ship time refuses too, rather than trusting a repo it can't read.
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`)).status, 409);
  } finally {
    await h.stop();
  }
});

test("a slow git is cut off: reading .git gives up after its timeout instead of holding the caller", async () => {
  const r = repo();
  await assert.rejects(gitMetaSnapshot(r.dir, 1), /didn't answer within/);
});
