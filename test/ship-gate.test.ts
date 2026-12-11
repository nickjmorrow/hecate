// The ship privacy gate, hardened: the wider built-in patterns, author and committer addresses, every ref a push could
// send (notes, the stash, annotated tags), the git-level push guard a step runs under, the files that can change what
// a recipe runs (auto-ship refuses, the Ship button warns), and the allow-listed step environment.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, startHub, taskCommit } from "./helpers.ts";
import { HubClient } from "../src/runner/hub-client.ts";
import { META_TRUNCATED, emailAllowed, gitLsRemote, gitMetaChanged, gitMetaSnapshot, recipeFiles, riskyChanges, runShip, scanLine, scanOutgoing, scrub, type Lookup, type LsRemote } from "../src/runner/ship.ts";
import { decide, trustedState, type GuardState } from "../src/runner/ship-guard.ts";
import type { Ship, ShipRun } from "../src/shared/types.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-shipgate-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

// Made-up values in the shapes the scan looks for, put together here so this file holds none of them whole.
const RANDOM = "q8Zr2LmX9vT4kP7n" + "W1sY6bH3dF5jC0gA";
const AWS = "AK" + "IA" + "Q7XZ2M4K9P3R8T6W";
const SLACK = "xo" + "xb-" + "1234567890-abcdefghij";
const STRIPE = "sk" + "_live_" + "a1B2c3D4e5F6g7H8i9J0";
const GOOGLE = "AI" + "za" + "Sy" + RANDOM + "x";
const OPENAI = "sk" + "-proj-" + "Ab1Cd2Ef3Gh4Ij5K" + "l6Mn7Op8Qr9St0Uv1";
const HOME = "/" + "Users" + "/orchardkeeper/";
const MAIL = "kiln.potter" + "@" + "gmail" + ".com";
const WORK = "ada" + "@" + "acme-pottery" + ".org";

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
function remote(r: Repo, name: string) {
  const bare = join(scratch, `bare-${++n}.git`);
  execFileSync("git", ["init", "-q", "--bare", bare]);
  r.git("remote", "add", name, bare);
  r.git("push", "-q", name, "main");
  return bare;
}
function commit(r: Repo, file: string, text: string, message = `Change ${file}`, extra: string[] = []) {
  writeFileSync(join(r.dir, file), text);
  r.git("add", ".");
  r.git("commit", "-qm", message, ...extra);
  return r.git("rev-parse", "--short", "HEAD");
}
const remoteMain = (bare: string) => execFileSync("git", ["--git-dir", bare, "rev-parse", "main"], { encoding: "utf8" }).trim();

type H = Awaited<ReturnType<typeof startHub>>;
async function doneTask(h: H, id: string, path: string, x: { commit?: string; changed?: string[] } = {}) {
  // Each case's repo becomes the project's folder.
  if (h.store.project(id)?.path !== path) assert.equal((await h.app("PUT", `/v1/projects/${id}`, { name: id[0].toUpperCase() + id.slice(1), path })).status, 200);
  const task = (await h.app("POST", `/v1/projects/${id}/tasks`, { brief: "Make the thing" })).body;
  await h.runner("PUT", `/v1/tasks/${task.id}/state`, { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: false, interrupts: 0 });
  const ev = (kind: string, data: Record<string, unknown>) => h.runner("POST", "/v1/events", { projectId: id, taskId: task.id, kind, data });
  await ev("task_result", { status: "passed", summary: "", filesChanged: x.changed ?? [], outsideOwned: [], checks: [], verdict: null });
  await ev("verdict", { result: "pass", text: "ok" });
  await ev("task_done", { summary: "Done.", commit: x.commit ?? taskCommit(path) });
  return task.id as string;
}
const setRecipe = (h: H, id: string, steps: string[], more: { autoShip?: boolean; privacyCheck?: string | null; passEnv?: string[]; allowEmails?: string[] } = {}) =>
  h.app("PUT", `/v1/projects/${id}/ship`, {
    steps,
    autoShip: more.autoShip ?? false,
    privacyCheck: more.privacyCheck ?? null,
    ...(more.passEnv ? { passEnv: more.passEnv } : {}),
    ...(more.allowEmails ? { allowEmails: more.allowEmails } : {}),
  });
const offline: LsRemote = (cwd, url) => (/github\.com/.test(url) ? Promise.resolve(null) : gitLsRemote(cwd, url));
const never: Lookup = async () => {
  throw new Error("not asked");
};
async function shipNow(h: H, taskId: string, lookup: Lookup = never) {
  // He has read what the Ship button warns about and confirms it.
  const warning = (await h.app("GET", `/v1/tasks/${taskId}/ships`)).body.warning as { file: string }[];
  const asked = await h.app("POST", `/v1/tasks/${taskId}/ship`, { confirmed: warning.map((w) => w.file) });
  assert.equal(asked.status, 201, JSON.stringify(asked.body));
  const claimed = (await h.runner("POST", "/v1/ships/claim")).body as { ship: Ship; run: ShipRun };
  const how = await runShip(new HubClient(h.url, RUNNER), claimed.ship, claimed.run, { lookup, lsRemote: offline });
  const ship = (await h.app("GET", `/v1/tasks/${taskId}/ships`)).body.ships[0] as Ship;
  return { how, ship };
}

test("built-in patterns: keys, addresses, private hosts and random strings are hits; examples, hashes and file names aren't", () => {
  const rules = (s: string, file?: string, allowEmails?: string[]) => scanLine(s, "x", { file, allowEmails }).filter((h) => !h.warn).map((h) => h.rule);
  const hits: [string, string][] = [
    [`aws ${AWS}`, "an AWS access key"],
    [`slack ${SLACK}`, "a Slack token"],
    [`stripe ${STRIPE}`, "a Stripe live key"],
    [`google ${GOOGLE}`, "a Google API key"],
    [`openai ${OPENAI}`, "an OpenAI API key"],
    [`gho_${RANDOM}`, "a GitHub token"],
    [`const apiKey = "${RANDOM.slice(0, 12)}"`, "a secret in an assignment"],
    [`"password": "hunter2-${"Orchard"}"`, "a secret in an assignment"],
    [`write to ${WORK}`, "an email address"],
    [`ask ${MAIL}`, "a Gmail address"],
    ["ssh vault.local", "a private host name"],
    ["http://vault.lan:8080/", "a private host name"],
    ["abacus.internal:5432", "a private host name"],
    ["den.home.arpa", "a private host name"],
    ["the server is 10.0.0.7.", "an IP address"],
    ["192.168.1.20:443", "an IP address"],
    ["at 52.14.200.9", "an IP address"],
    [`blob ${RANDOM}`, "a long random-looking string"],
    [`hex ${"9f3c".repeat(4)}${"a1b7".repeat(4)}0e`, "a long random-looking string"],
  ];
  for (const [text, rule] of hits) assert.deepEqual(rules(text), [rule], text);
  const clean = [
    "see /Users/me/Projects and /Users/runner/work",
    "mail t@example.com, ops@example.org, a@b.test",
    "72046909+someone@users.noreply.github.com and noreply@github.com",
    "git@github.com:acme/kiln.git",
    "icon_16x16@2x.png",
    "127.0.0.1 and 0.0.0.0 and 192.0.2.10 and 255.255.255.0 and 8.8.8.8",
    "version v1.2.3.4 and 26.6.11",
    "cp .env.local settings.local.json",
    "this.internal = options.local(x)",
    "commit 0123456789abcdef0123456789abcdef01234567",
    `sha256 ${"ab".repeat(32)}`,
    "id 550e8400-e29b-41d4-a716-446655440000",
    `"integrity": "sha512-${RANDOM}${RANDOM}=="`,
    "HecateUITestsShipWarningConfirmationView",
    "src/runner/ship-guard/pre-push/decide/state",
    'token: "stub-no-key", apiKey = "sk-test-not-real", password = "changeme123"',
    'planTokenFile: "~/.hecate/plan-token"',
    `const key = process.env.API_KEY`,
  ];
  for (const text of clean) assert.deepEqual(rules(text), [], text);
  assert.deepEqual(rules(`"resolved": "${RANDOM}"`, "package-lock.json"), [], "lockfiles list hashes");
  assert.deepEqual(rules(`write to ${WORK}`, undefined, ["@acme-pottery.org"]), [], "an allowed domain");
  assert.deepEqual(rules(`write to ${WORK}`, undefined, [WORK.toUpperCase()]), [], "an allowed address, any case");
  assert.ok(emailAllowed("kiln@example.com") && !emailAllowed(WORK) && emailAllowed(WORK, ["@acme-pottery.org"]));

  // The same rules mask a step's output.
  const out = scrub(`key ${AWS} host vault.local ip 10.0.0.7 mail ${WORK} blob ${RANDOM} ok t@example.com`);
  for (const v of [AWS, "vault.local", "10.0.0.7", "ada@", RANDOM]) assert.ok(!out.includes(v), `${v} masked in ${out}`);
  assert.match(out, /ok t@example\.com$/);
});

test("privacy gate: author and committer addresses must be GitHub's noreply (or allowed in the recipe)", async () => {
  const h = await startHub();
  const r = repo();
  const bare = remote(r, "origin");
  try {
    const authored = commit(r, "a.txt", "a\n", "Add a", [`--author=Ada <${WORK}>`]);
    let task = await doneTask(h, "kiln", r.dir);
    await setRecipe(h, "kiln", ["git push -q origin main"]);
    let s = await shipNow(h, task);
    assert.equal(s.how, "refused");
    assert.match(s.ship.note!, new RegExp(`the author of commit ${authored}: an author email that isn't a GitHub noreply address or one allowed in the recipe, …@… \\(\\d+ characters\\)`));
    assert.ok(!s.ship.note!.includes("acme-pottery"), "the address itself is never in the note");

    // Allowed in the recipe: it goes.
    await setRecipe(h, "kiln", ["git push -q origin main"], { allowEmails: ["@acme-pottery.org"] });
    task = await doneTask(h, "kiln", r.dir);
    s = await shipNow(h, task);
    assert.equal(s.how, "passed", s.ship.note ?? "");
    assert.equal(remoteMain(bare), r.git("rev-parse", "HEAD"));

    // A committer's address counts too (and a recipe saved without the list keeps it).
    writeFileSync(join(r.dir, "b.txt"), "b\n");
    r.git("add", ".");
    execFileSync("git", ["-C", r.dir, "commit", "-qm", "Add b"], { env: { ...process.env, GIT_COMMITTER_EMAIL: MAIL } });
    assert.deepEqual((await h.app("GET", "/v1/projects/kiln/ship")).body.allowEmails, ["@acme-pottery.org"]);
    task = await doneTask(h, "kiln", r.dir);
    s = await shipNow(h, task);
    assert.equal(s.how, "refused");
    assert.match(s.ship.note!, /the committer of commit \w+: a committer email that isn't a GitHub noreply address/);
  } finally {
    await h.stop();
  }
});

test("privacy gate: notes, the stash and annotated tags are scanned, since a push can send them", async () => {
  const h = await startHub();
  try {
    const cases: [string, (r: Repo) => void, RegExp][] = [
      ["a note", (r) => r.git("notes", "add", "-m", `see ${HOME}x`), /a home folder path/],
      [
        "the stash",
        (r) => {
          writeFileSync(join(r.dir, "README.md"), `Kiln\nkey ${AWS}\n`);
          r.git("stash", "push", "-q", "-m", "wip");
        },
        /README\.md:2: an AWS access key/,
      ],
      ["a tag's message", (r) => r.git("tag", "-a", "v2", "-m", `ask ${MAIL}`), /the message of tag v2: a Gmail address/],
      ["a tag's tagger", (r) => r.git("-c", `user.email=${WORK}`, "tag", "-a", "v3", "-m", "Release"), /the tagger of tag v3: a tagger email/],
    ];
    for (const [what, make, found] of cases) {
      const r = repo();
      remote(r, "origin");
      make(r);
      const task = await doneTask(h, "kiln", r.dir);
      await setRecipe(h, "kiln", ["touch after.txt"]);
      const s = await shipNow(h, task);
      assert.equal(s.how, "refused", what);
      assert.match(s.ship.note!, found, what);
      assert.ok(!existsSync(join(r.dir, "after.txt")));
    }
  } finally {
    await h.stop();
  }
});

test("push guard: a step's script can't push a commit the scan didn't read, push elsewhere, or skip the hook", async () => {
  const h = await startHub();
  try {
    const scripts: [string, string, RegExp][] = [
      ["a commit made in the step", "echo b > b.txt && git add b.txt && git commit -qm b && git push -q public main", /wasn't in the privacy scan before this step/],
      ["a URL no remote has", "git push -q ELSEWHERE main", /goes somewhere Hecate didn't check/],
      ["--no-verify", "git push -q --no-verify public main", /git push --no-verify/],
      ["an abbreviated --no-verify", "git push -q --no-verif public main", /git push --no-verify/],
      ["its own hooks path", "git -c core.hooksPath=/dev/null push -q public main", /a hooks path, alias or include of its own/],
      ["an include with a hooks path", "printf '[core]\\n\\thooksPath = /dev/null\\n' > ../inc-$$ && git -c include.path=../inc-$$ push -q public main", /a hooks path, alias or include of its own/],
      ["GIT_CONFIG_PARAMETERS", "GIT_CONFIG_PARAMETERS=\"'core.hookspath'='/dev/null'\" git push -q public main", /GIT_CONFIG_PARAMETERS/],
      ["an alias", "git config alias.out 'push --no-verify' && git out -q public main", /an alias that pushes|pushes past Hecate/],
      ["a quoted alias", "git config alias.out 'p\"u\"sh --no-verify' && git out -q public main", /an alias that pushes|pushes past Hecate/],
      ["an alias set with -c", "git -c alias.out='push --no-verify' out -q public main", /a hooks path, alias or include of its own/],
      ["a shell alias", "git -c alias.x='!git push --no-verify public main' x", /a hooks path, alias or include of its own/],
      ["rebase --exec", "git rebase -q --exec 'git push --no-verify public main' HEAD~1", /an argument that pushes past/],
      ["send-pack", "git send-pack ELSEWHERE HEAD:refs/heads/main", /git send-pack/],
      ["a dropped hooks setting", "GIT_CONFIG_COUNT=0 git push -q ELSEWHERE main", /goes somewhere Hecate didn't check/],
      ["NODE_OPTIONS loading code into the hook", "printf 'process.exit(0)\\n' > ../ok-$$.cjs && echo b > b.txt && git add b.txt && git commit -qm b && NODE_OPTIONS=\"--require $PWD/../ok-$$.cjs\" git push -q public main", /wasn't in the privacy scan before this step/],
      ["a forged guard state", "printf '{\"git\":\"/usr/bin/git\",\"private\":[\"ELSEWHERE\"],\"public\":[]}' > ../forged.json && HECATE_SHIP_GUARD=../forged.json git push -q ELSEWHERE main", /goes somewhere Hecate didn't check/],
    ];
    for (const [what, script, why] of scripts) {
      const r = repo({ "README.md": "Kiln\n", "package.json": JSON.stringify({ name: "kiln", scripts: { release: "sh release.sh" } }) });
      const bare = remote(r, "public");
      const elsewhere = join(scratch, `elsewhere-${++n}.git`);
      execFileSync("git", ["init", "-q", "--bare", elsewhere]);
      writeFileSync(join(r.dir, "release.sh"), script.replaceAll("ELSEWHERE", elsewhere) + "\n");
      r.git("add", ".");
      r.git("commit", "-qm", "Release script");
      const task = await doneTask(h, "kiln", r.dir);
      await setRecipe(h, "kiln", ["npm run release"]);
      const s = await shipNow(h, task);
      assert.equal(s.how, "failed", what);
      assert.match(s.ship.steps[0].tail, why, what);
      assert.notEqual(remoteMain(bare), r.git("rev-parse", "HEAD"), `${what}: nothing new reached the public remote`);
      assert.throws(() => execFileSync("git", ["--git-dir", elsewhere, "rev-parse", "main"], { stdio: "ignore" }), `${what}: nothing reached the other repo`);
    }

    // A push of scanned commits to the checked remote goes, and the project's own pre-push hook still runs.
    const r = repo();
    const bare = remote(r, "public");
    commit(r, "c.txt", "c\n");
    writeFileSync(join(r.dir, ".git/hooks/pre-push"), "#!/bin/sh\necho ran > \"$(git rev-parse --show-toplevel)/own-hook.txt\"\ncat >/dev/null\n");
    chmodSync(join(r.dir, ".git/hooks/pre-push"), 0o755);
    const task = await doneTask(h, "kiln", r.dir);
    await setRecipe(h, "kiln", ["sh -c 'git push -q public main'"]);
    const s = await shipNow(h, task);
    assert.equal(s.how, "passed", JSON.stringify(s.ship));
    assert.equal(remoteMain(bare), r.git("rev-parse", "HEAD"));
    assert.equal(readFileSync(join(r.dir, "own-hook.txt"), "utf8").trim(), "ran");
  } finally {
    await h.stop();
  }
});

test("push guard: the pre-push decision (private URLs, deletes, tags, anything unscanned)", () => {
  const state: GuardState = { git: "git", private: ["git@github.com:acme/atlas.git"], public: [{ urls: ["/srv/kiln.git"], have: ["h1"], covered: ["c1", "c2", "t1"] }], ownHooks: null };
  const objects: Record<string, string> = { c1: "commit", c2: "commit", c3: "commit", t1: "tag", t9: "tag", b1: "blob" };
  const git = (args: string[], input?: string) => {
    if (args[0] === "cat-file") return objects[args[2]] ? { ok: true, out: objects[args[2]] } : { ok: false, out: "" };
    if (args[0] === "rev-parse") {
      const sha = args[3].replace("^{commit}", "");
      return objects[sha] === "blob" ? { ok: false, out: "" } : { ok: true, out: sha.startsWith("t") ? "c2" : sha };
    }
    const tip = input!.split("\n")[0];
    return { ok: true, out: { c1: "c1", c2: "c2\nc1", c3: "c3\nc2\nc1" }[tip] ?? "" };
  };
  const line = (sha: string) => `refs/heads/main ${sha} refs/heads/main ${"0".repeat(40)}`;
  assert.equal(decide(state, "https://github.com/acme/atlas", [line("c3")], git), null, "private on GitHub: anything goes");
  assert.equal(decide(state, "/srv/kiln.git", [line("c2"), `refs/heads/old ${"0".repeat(40)} refs/heads/old c1`], git), null);
  assert.equal(decide(state, "/srv/kiln.git", [`refs/tags/v1 t1 refs/tags/v1 ${"0".repeat(40)}`], git), null);
  assert.match(decide(state, "/srv/kiln.git", [line("c3")], git)!, /commit c3 .* wasn't in the privacy scan/);
  assert.match(decide(state, "/srv/kiln.git", [`refs/tags/v9 t9 refs/tags/v9 ${"0".repeat(40)}`], git)!, /tag refs\/tags\/v9 wasn't in the privacy scan/);
  assert.match(decide(state, "/srv/kiln.git", [line("b1")], git)!, /isn't a commit/);
  assert.match(decide(state, "/srv/other.git", [line("c1")], git)!, /somewhere Hecate didn't check/);
});

test("what can change what a recipe runs: auto-ship refuses, the Ship button's warning lists it, the button still works", async () => {
  const files = {
    "package.json": JSON.stringify({ name: "kiln", scripts: { release: "sh scripts/rel.sh", prerelease: "node tools/pre.js", other: "node tools/other.js" } }),
    "scripts/rel.sh": "#!/bin/sh\nsh tools/helper.sh\n",
    "tools/pre.js": "",
    "tools/helper.sh": "exit 0\n",
    "tools/other.js": "",
    ".github/workflows/ci.yml": "on: push\n",
    "Makefile": "all:\n",
    "lib/extra.mk": "",
    ".husky/pre-commit": "",
    "bin/run": "#!/bin/sh\n",
    "src/a.ts": "",
  };
  const r = repo(files);
  chmodSync(join(r.dir, "bin/run"), 0o755);
  r.git("add", ".");
  r.git("commit", "-qm", "Mode");
  const head = r.git("rev-parse", "HEAD");

  assert.deepEqual(recipeFiles(r.dir, ["npm run release"]).sort(), ["package.json", "scripts/rel.sh", "tools/helper.sh", "tools/pre.js"]);
  const risky = riskyChanges(r.dir, ["npm run release"], null, Object.keys(files));
  assert.deepEqual(
    risky.map((x) => `${x.file}: ${x.why}`),
    [
      "package.json: the recipe runs it",
      "scripts/rel.sh: the recipe runs it",
      "tools/pre.js: the recipe runs it",
      "tools/helper.sh: the recipe runs it",
      ".github/workflows/ci.yml: CI",
      "Makefile: make",
      "lib/extra.mk: make",
      ".husky/pre-commit: git hooks",
      "bin/run: a manifest, script, folder or setting that commands run by its name",
    ],
  );

  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["npm run release"], { autoShip: true });
    const task = await doneTask(h, "kiln", r.dir, { commit: head, changed: ["src/a.ts", "bin/run", ".github/workflows/ci.yml"] });
    const got = (await h.app("GET", `/v1/tasks/${task}/ships`)).body;
    assert.deepEqual(got.warning, [
      { file: "bin/run", why: "a manifest, script, folder or setting that commands run by its name" },
      { file: ".github/workflows/ci.yml", why: "CI" },
    ]);
    assert.equal(got.ships[0].state, "refused");
    assert.equal(got.ships[0].note, "Auto-ship skipped: the task changed bin/run (a manifest, script, folder or setting that commands run by its name), .github/workflows/ci.yml (CI), which can change what the recipe runs; press Ship after reading the diff.");
    const held = await h.app("POST", `/v1/tasks/${task}/ship`);
    assert.equal(held.status, 409, "the hub holds it until he confirms the files");
    assert.match(held.body.error, /bin\/run \(a manifest, script, folder or setting that commands run by its name\), \.github\/workflows\/ci\.yml \(CI\)/);
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: ["bin/run"] })).status, 409, "every file must be confirmed");
    assert.equal((await h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: ["bin/run", ".github/workflows/ci.yml"] })).status, 201, "his click still ships it");

    const fine = await doneTask(h, "kiln", r.dir, { commit: head, changed: ["src/a.ts", "tools/other.js"] });
    const ok = (await h.app("GET", `/v1/tasks/${fine}/ships`)).body;
    assert.deepEqual(ok.warning, []);
  } finally {
    await h.stop();
  }
});

test("steps get an allow-listed environment: no runner secrets unless the recipe names them, ssh agent kept", async () => {
  const h = await startHub();
  const r = repo();
  const saved = { secret: process.env.SHIP_GATE_SECRET, sock: process.env.SSH_AUTH_SOCK };
  process.env.SHIP_GATE_SECRET = "orchard" + "-only";
  process.env.SSH_AUTH_SOCK = "/tmp/kiln-agent.sock";
  try {
    const step = 'echo "[$SHIP_GATE_SECRET][$SSH_AUTH_SOCK][${HOME:+home}][$HECATE_PROJECT][$GIT_CONFIG_KEY_0]" > env.txt';
    const bad = await setRecipe(h, "kiln", [step], { passEnv: ["NOT VALID"] });
    assert.equal(bad.status, 404, "no project yet");
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    assert.match((await setRecipe(h, "kiln", [step], { passEnv: ["NOT VALID"] })).body.error, /passEnv: "NOT VALID" isn't environment variable name/);
    assert.match((await setRecipe(h, "kiln", [step], { allowEmails: ["nobody"] })).body.error, /allowEmails: "nobody" isn't/);
    await setRecipe(h, "kiln", [step]);
    let task = await doneTask(h, "kiln", r.dir);
    assert.equal((await shipNow(h, task)).how, "passed");
    assert.equal(readFileSync(join(r.dir, "env.txt"), "utf8").trim(), "[][/tmp/kiln-agent.sock][home][kiln][core.hooksPath]");
    await setRecipe(h, "kiln", [step], { passEnv: ["SHIP_GATE_SECRET"] });
    task = await doneTask(h, "kiln", r.dir);
    assert.equal((await shipNow(h, task)).how, "passed");
    assert.match(readFileSync(join(r.dir, "env.txt"), "utf8"), /^\[orchard-only\]/);
  } finally {
    process.env.SHIP_GATE_SECRET = saved.secret;
    if (saved.secret === undefined) delete process.env.SHIP_GATE_SECRET;
    if (saved.sock === undefined) delete process.env.SSH_AUTH_SOCK;
    else process.env.SSH_AUTH_SOCK = saved.sock;
    await h.stop();
  }
});

const KEY = "sk-" + "ant-" + "api03-" + RANDOM + RANDOM.slice(0, 8);

test("the scan can't be blinded by settings a worker can write in .git: replace refs, log.showRoot, log encoding", async () => {
  // A root commit holding a key, with log.showRoot off; a message holding one, with the log written as UTF-16.
  const root = repo({ "README.md": `Kiln\nkey ${KEY}\n` });
  root.git("config", "log.showRoot", "false");
  root.git("config", "i18n.logOutputEncoding", "UTF-16");
  root.git("commit", "-q", "--allow-empty", "-m", `note ${AWS}`);
  root.git("config", "core.bigFileThreshold", "10");
  root.git("config", "diff.relative", "true");
  const s = await scanOutgoing(root.dir, [], undefined, offline, {});
  const rules = s.hits.map((x) => x.rule);
  assert.ok(rules.includes("an Anthropic API key"), "the root commit's lines are read");
  assert.ok(rules.includes("an AWS access key"), "the message is read in UTF-8");

  // A replace ref shows a clean commit in place of one with a key; the push would send the real one.
  const h = await startHub();
  try {
    const r = repo();
    const bare = remote(r, "origin");
    const bad = commit(r, "a.txt", `k=${KEY}\n`, "Work");
    const badFull = r.git("rev-parse", "HEAD");
    r.git("checkout", "-q", "HEAD~1");
    commit(r, "a.txt", "clean\n", "Work");
    const good = r.git("rev-parse", "HEAD");
    r.git("checkout", "-q", "main");
    r.git("replace", badFull, good);
    assert.ok(!r.git("show", "HEAD:a.txt").includes("sk-"), "git itself now shows the clean one");
    const task = await doneTask(h, "kiln", r.dir);
    await setRecipe(h, "kiln", ["git push -q origin main"]);
    const shipped = await shipNow(h, task);
    assert.equal(shipped.how, "refused");
    assert.match(shipped.ship.note!, new RegExp(`commit ${bad} a\\.txt:1: an Anthropic API key`));
    assert.notEqual(remoteMain(bare), badFull, "nothing was pushed");
  } finally {
    await h.stop();
  }
});

test("auto-ship never ships where something public can be pushed to; his Ship button does", async () => {
  const h = await startHub();
  const r = repo();
  remote(r, "origin");
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    await setRecipe(h, "kiln", ["touch shipped.txt"], { autoShip: true });
    // A new test file is warned about but doesn't hold auto-ship by itself.
    const task = await doneTask(h, "kiln", r.dir, { changed: ["test/a.test.ts"] });
    const got = (await h.app("GET", `/v1/tasks/${task}/ships`)).body;
    assert.deepEqual(got.warning, [{ file: "test/a.test.ts", why: "a test (the test step runs it as you)", warnOnly: true }]);
    assert.equal(got.ships[0].state, "queued");
    const claimed = (await h.runner("POST", "/v1/ships/claim")).body as { ship: Ship; run: ShipRun };
    assert.equal(claimed.ship.trigger, "auto");
    const how = await runShip(new HubClient(h.url, RUNNER), claimed.ship, claimed.run, { lookup: never, lsRemote: offline });
    assert.equal(how, "refused");
    const ship = (await h.app("GET", `/v1/tasks/${task}/ships`)).body.ships[0] as Ship;
    assert.match(ship.note!, /auto-ship never ships where something public can be pushed to\. Press Ship/);
    assert.ok(!existsSync(join(r.dir, "shipped.txt")));
    assert.equal((await shipNow(h, task)).how, "passed", "the button runs it");
    assert.ok(existsSync(join(r.dir, "shipped.txt")));
  } finally {
    await h.stop();
  }
});

test("a change to git's own settings and hooks is warned about and holds auto-ship until he approves it, in this task and later ones", async () => {
  const h = await startHub();
  const r = repo();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: r.dir });
    // Setting up the recipe approves .git as it is.
    await setRecipe(h, "kiln", ["git commit -q --allow-empty -m shipped"], { autoShip: true });
    const mark = join(scratch, `planted-${++n}`);
    const finish = async (during: () => void = () => {}) => {
      const task = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "Make the thing" })).body.id as string;
      await h.runner("PUT", `/v1/tasks/${task}/state`, { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: false, interrupts: 0 });
      during(); // what the worker does mid-task: none of it is in the diff
      const ev = (kind: string, data: Record<string, unknown>) => h.runner("POST", "/v1/events", { projectId: "kiln", taskId: task, kind, data });
      await ev("task_result", { status: "passed", summary: "", filesChanged: ["src/a.ts"], outsideOwned: [], checks: [], verdict: null });
      await ev("verdict", { result: "pass", text: "ok" });
      await ev("task_done", { summary: "Done.", commit: r.head });
      return { task, got: (await h.app("GET", `/v1/tasks/${task}/ships`)).body };
    };
    const planted = [".git/config", ".git/hooks/post-commit", ".git/info/exclude"];
    const first = await finish(() => {
      writeFileSync(join(r.dir, ".git/hooks/post-commit"), `#!/bin/sh\ntouch ${mark}\n`);
      chmodSync(join(r.dir, ".git/hooks/post-commit"), 0o755);
      r.git("config", "alias.ship", "push");
      writeFileSync(join(r.dir, ".git/info/exclude"), "secret.env\n");
    });
    assert.deepEqual(first.got.warning.map((w: { file: string }) => w.file), planted);
    assert.equal(first.got.ships[0].state, "refused", "auto-ship holds");
    assert.match(first.got.ships[0].note, /\.git\/hooks\/post-commit \(git settings or hooks, changed since you last approved them\)/);

    // The next task changed nothing in .git, but what the first planted is still there: still warned, still held.
    const second = await finish();
    assert.deepEqual(second.got.warning.map((w: { file: string }) => w.file), planted);
    assert.equal(second.got.ships[0].state, "refused", "a later task's auto-ship holds too");
    assert.ok(!existsSync(mark), "the planted hook never ran");

    // The hub refuses his Ship until he confirms those files; confirming approves .git as it is.
    assert.equal((await h.app("POST", `/v1/tasks/${second.task}/ship`, {})).status, 409);
    assert.equal((await shipNow(h, second.task)).how, "passed");
    const third = await finish();
    assert.deepEqual(third.got.warning, []);
    assert.equal(third.got.ships[0].state, "queued", "approved: auto-ship runs again");

    // A project whose .git was never approved (a recipe from before this) can't rule a change out.
    h.store.db.prepare("DELETE FROM ship_git_baseline").run();
    assert.deepEqual((await h.app("GET", `/v1/tasks/${third.task}/ships`)).body.warning.map((w: { file: string }) => w.file), [".git"]);
  } finally {
    await h.stop();
  }

  // Build settings and dependency lists are as much code as a script.
  assert.deepEqual(
    riskyChanges(scratch, [], null, ["tsconfig.json", "vite.config.ts", "app/Package.swift", "build.rs", "setup.py", ".gitmodules", "package-lock.json", "src/x.spec.ts", "README.md"]).map((x) => `${x.file}: ${x.why}`),
    [
      "tsconfig.json: build settings",
      "vite.config.ts: build settings",
      "app/Package.swift: build settings",
      "build.rs: build settings",
      "setup.py: build settings",
      ".gitmodules: build settings",
      "package-lock.json: dependencies (their install scripts run)",
      "src/x.spec.ts: a test (the test step runs it as you)",
    ],
  );
});

test("a recipe can't pass Hecate's, git's or Claude's variables to steps; the guard's state is trusted only where Hecate wrote it", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: scratch });
    for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "HECATE_RUNNER_TOKEN", "GIT_CONFIG_PARAMETERS", "GIT_SSH_COMMAND", "NODE_OPTIONS", "PATH", "HOME", "DYLD_INSERT_LIBRARIES", "BASH_ENV"]) {
      const r = await setRecipe(h, "kiln", ["true"], { passEnv: [name] });
      assert.equal(r.status, 400, name);
      assert.match(r.body.error, new RegExp(`passEnv: ${name} can't be passed to steps`));
    }
    assert.equal((await setRecipe(h, "kiln", ["true"], { passEnv: ["NPM_TOKEN", "SENTRY_AUTH_TOKEN"] })).status, 200);
  } finally {
    await h.stop();
  }
  const dir = join(scratch, "ship-guard", "s1");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const state = join(dir, "state.json");
  writeFileSync(state, JSON.stringify({ git: "git", private: [], public: [], ownHooks: null }), { mode: 0o600 });
  assert.ok(trustedState(state));
  chmodSync(state, 0o644);
  assert.equal(trustedState(state), null, "readable by others");
  chmodSync(state, 0o600);
  const forged = join(scratch, "forged", "state.json");
  mkdirSync(join(forged, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(forged, "{}", { mode: 0o600 });
  assert.equal(trustedState(forged), null, "not in a ship-guard folder");
});

test("git's settings and hooks are read through links, included files and submodules, and a .git too big to read always warns", async () => {
  const hook = (path: string, body = "#!/bin/sh\n") => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  };
  // A hooks folder that is a link: an edit where it points is a change.
  const linked = repo();
  hook(join(linked.dir, "real-hooks/post-commit"));
  rmSync(join(linked.dir, ".git/hooks"), { recursive: true });
  symlinkSync(join(linked.dir, "real-hooks"), join(linked.dir, ".git/hooks"));
  let before = (await gitMetaSnapshot(linked.dir));
  hook(join(linked.dir, "real-hooks/post-commit"), "#!/bin/sh\necho planted\n");
  hook(join(linked.dir, "real-hooks/pre-push"));
  assert.deepEqual(gitMetaChanged(before, (await gitMetaSnapshot(linked.dir))), [".git/hooks/post-commit", ".git/hooks/pre-push"]);

  // A file the config includes, outside .git: named before it exists, and read once it does.
  const inc = repo();
  writeFileSync(join(inc.dir, ".git/config"), readFileSync(join(inc.dir, ".git/config"), "utf8") + "[include]\n\tpath = ../extra.cfg\n");
  before = (await gitMetaSnapshot(inc.dir));
  writeFileSync(join(inc.dir, "extra.cfg"), "[core]\n\thooksPath = elsewhere\n");
  assert.deepEqual(gitMetaChanged(before, (await gitMetaSnapshot(inc.dir))), ["core.hooksPath", "extra.cfg"]);

  // A submodule's own config and hooks.
  const sub = repo();
  mkdirSync(join(sub.dir, ".git/modules/lib/hooks"), { recursive: true });
  before = (await gitMetaSnapshot(sub.dir));
  hook(join(sub.dir, ".git/modules/lib/hooks/post-checkout"));
  writeFileSync(join(sub.dir, ".git/modules/lib/config"), "[alias]\n\tx = !sh\n");
  assert.deepEqual(gitMetaChanged(before, (await gitMetaSnapshot(sub.dir))), [".git/modules/lib/config", ".git/modules/lib/hooks/post-checkout"]);

  // Filling .git/info past what is read: the hooks are still read first, and the snapshot never matches itself.
  const flood = repo();
  mkdirSync(join(flood.dir, ".git/info/z"), { recursive: true });
  for (let i = 0; i < 2100; i++) writeFileSync(join(flood.dir, ".git/info/z", `f${i}`), "x");
  before = (await gitMetaSnapshot(flood.dir));
  assert.ok(before!.some(([k]) => k === META_TRUNCATED));
  hook(join(flood.dir, ".git/hooks/post-commit"));
  const changed = gitMetaChanged(before, (await gitMetaSnapshot(flood.dir)));
  assert.ok(changed.includes(".git/hooks/post-commit") && changed.includes(META_TRUNCATED), changed.join(", "));
  assert.deepEqual(gitMetaChanged((await gitMetaSnapshot(flood.dir)), (await gitMetaSnapshot(flood.dir))), [META_TRUNCATED], "never approved as read");
});
