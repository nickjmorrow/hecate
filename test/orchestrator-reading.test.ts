// The orchestrator reads, and acts like a colleague: it can read files in his projects and Hecate's own code (never his
// logins and keys, never outside the folders it is given), its prompt asks for short answers, looking things up in the
// turn and acting on small reversible things, and it closes its own stale workers instead of asking him to.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAccess, Refused, closedName } from "../src/runner/orchestrator-files.ts";
import { HECATE_CODE, ORCHESTRATOR_PROMPT, orchestratorPrompt, orchestratorToolNames, readingFor, screenGuide } from "../src/runner/orchestrator.ts";
import { startHub } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-reading-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A stand-in home with credentials in the usual places, a projects folder, and Hecate's home with its code inside. */
function world() {
  const home = mkdtempSync(join(scratch, "home-"));
  const projects = join(home, "Projects");
  const moss = join(projects, "moss");
  mkdirSync(join(moss, "src"), { recursive: true });
  mkdirSync(join(moss, ".git"), { recursive: true });
  mkdirSync(join(moss, ".keys"), { recursive: true });
  mkdirSync(join(home, ".ssh"), { recursive: true });
  mkdirSync(join(home, ".hecate", "versions", "abc", "src"), { recursive: true });
  writeFileSync(join(moss, "README.md"), "# Moss\nWaters plants every three days.\n");
  writeFileSync(join(moss, "src", "water.ts"), `export const EVERY_DAYS = 3;\nconst apiKey = "sk-ant-api03-${"x".repeat(90)}";\nexport const port = 8803;\n`);
  writeFileSync(join(moss, ".env"), "MOSS_TOKEN=made-up-value-1234567890\n");
  writeFileSync(join(moss, ".ENV.local"), "MOSS_TOKEN=made-up-value-1234567890\n");
  writeFileSync(join(moss, "id_rsa"), "made-up key\n");
  writeFileSync(join(moss, ".git", "config"), "[remote]\nurl = https://made-up:token@example.com/x\n");
  writeFileSync(join(moss, ".keys", "deploy.txt"), "made-up\n");
  writeFileSync(join(home, ".ssh", "config"), "Host made-up\n");
  writeFileSync(join(home, ".claude.json.bak"), "{}\n");
  writeFileSync(join(home, ".hecate", "anthropic-api-key"), "made-up\n");
  writeFileSync(join(home, ".hecate", "versions", "abc", "src", "main.ts"), "export const running = true;\n");
  symlinkSync(join(home, ".ssh"), join(moss, "ssh-link"));
  symlinkSync(join(home, ".hecate", "anthropic-api-key"), join(moss, "src", "notes.txt"));
  mkdirSync(join(moss, "config"), { recursive: true });
  writeFileSync(join(moss, "config", "secrets.yml"), "db_pass: made-up\n");
  const access = new FileAccess([{ path: projects, label: "projects" }, { path: join(home, ".hecate", "versions", "abc"), label: "Hecate's code", code: true }], home);
  return { home, projects, moss, access };
}

const refuses = (f: () => unknown, re: RegExp, what: string) => assert.throws(f, (e: unknown) => e instanceof Refused && re.test(e.message), what);

test("reading: a file, a folder and a search inside the folders it is given, with line numbers and relative paths from the first", () => {
  const { access, moss } = world();
  const r = access.read("moss/README.md");
  assert.match(r, /1\t# Moss\n2\tWaters plants every three days\./);
  assert.match(access.read(join(moss, "src", "water.ts"), 3, 1), /3\texport const port = 8803;/);
  assert.match(access.list("moss", 2), /src\/\n(.|\n)*src\/water\.ts/);
  assert.match(access.search("every_days", "moss"), /src\/water\.ts:1: export const EVERY_DAYS = 3;/);
  assert.match(access.search("EVERY_DAYS", "moss", "*.md"), /No match/, "the glob limits the files");
  assert.match(access.read("~/.hecate/versions/abc/src/main.ts"), /running = true/, "Hecate's own code is readable, though it lies in Hecate's home");
});

test("reading never reaches his logins and keys: private home paths, Hecate's keys, secret names, git's folder, keys folders, links out, in any case", () => {
  const { access, moss, home } = world();
  refuses(() => access.read("/etc/hosts"), /outside the folders/, "outside every folder");
  refuses(() => access.read("moss/../../.ssh/config"), /outside the folders|private/, "a way up");
  refuses(() => access.read(join(home, ".ssh", "config")), /outside the folders|private/, "~/.ssh");
  refuses(() => access.read("~/.hecate/anthropic-api-key"), /outside the folders/, "Hecate's keys, beside its readable code");
  // His home folder, a folder above it, or a private folder given as a project is never opened; Hecate's code is, only when marked as such.
  for (const wide of [home, join(home, ".."), "/", join(home, ".ssh"), join(home, ".hecate", "versions", "abc")]) {
    refuses(() => new FileAccess([{ path: wide, label: "too wide" }], home).read("~/Projects/moss/README.md"), /No folders are open/, wide);
  }
  // Names his disk folds to a closed one ("ſ" is "s", "ß" is "ss", a "K" sign is "k"): refused, as is any name outside ASCII.
  for (const p of ["moss/config/ſecrets.yml", "moss/.keyſ/deploy.txt", "moss/.Keys/deploy.txt", "moss/ssh-link/../.ßh/config"]) refuses(() => access.read(p), /outside ASCII|outside the folders|private/, p);
  refuses(() => access.list("moss/.keyſ"), /outside ASCII/, "listing a keys folder spelled with a long s");
  refuses(() => access.read("moss/config/secrets.yml"), /named like a secret/, "the same file by its own name");
  refuses(() => access.read("~/.claude.json.bak"), /outside the folders|logins/, "a copy of ~/.claude.json");
  for (const p of ["moss/.env", "moss/.ENV.local", "moss/id_rsa", "moss/.git/config", "moss/.GIT/config", "moss/.keys/deploy.txt"]) refuses(() => access.read(p), /named like a secret|git's own/, p);
  refuses(() => access.read("moss/ssh-link/config"), /outside the folders|private/, "a link to ~/.ssh");
  refuses(() => access.read(join(moss, "src", "notes.txt")), /outside the folders|private folder/, "a file linked to Hecate's key");
  refuses(() => access.list("moss/ssh-link"), /outside the folders|private/, "listing through a link");
  for (const n of [".env", ".Env.production", "credentials.json", "server.pem", "github_token", ".git", ".keys", "settings.local.json"]) assert.ok(closedName(n), n);
  for (const n of ["README.md", "keyboard.ts", "design-tokens.md", "src"]) assert.ok(!closedName(n), n);
});

test("a listing or a search skips links, hidden entries and secret files, and hides lines that look like secrets in ordinary files", () => {
  const { access } = world();
  const listed = access.list("moss", 4);
  for (const hidden of [".env", "id_rsa", ".git", ".keys", "ssh-link", "notes.txt"]) assert.ok(!listed.includes(hidden), `${hidden} is not listed`);
  assert.match(access.search("made-up", "moss"), /^No match/, "nothing from .env, git's config, the keys folder or a link");
  // A secret line is hidden when read, and never a search match: a hit, even hidden, would confirm a guess at it.
  assert.match(access.read("moss/src/water.ts"), /2\t\[line hidden by Hecate: it looks like a secret\]/);
  for (const guess of ["sk-ant", `sk-ant-api03-${"x".repeat(20)}`, "apiKey"]) assert.match(access.search(guess, "moss"), /^No match/, guess);
  assert.match(access.search("EVERY_DAYS", "moss/src/water.ts"), /water\.ts:1:/, "the other lines of that file still match");
});

test("a search's file-name pattern is matched without backtracking, and its length is capped", () => {
  const { access, moss } = world();
  writeFileSync(join(moss, `${"a".repeat(60)}.txt`), "made-up\n");
  const evil = `${"*a".repeat(12)}*b`;
  const t0 = Date.now();
  assert.match(access.search("made-up", "moss", evil), /^No match/);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms for a pattern that backtracks in a regular expression`);
  refuses(() => access.search("x", "moss", "*".repeat(101)), /longer than 100/, "a pattern too long");
  assert.match(access.search("EVERY_DAYS", "moss", "*.TS"), /water\.ts:1:/, "a pattern matches in any case");
  assert.match(access.search("Moss", "moss", "read?e.md"), /README\.md:1:/, "? is one character");
});

test("its prompt: it reads, answers first and briefly, looks things up in the turn, acts on small things, hands him no chores", () => {
  for (const p of [ORCHESTRATOR_PROMPT, orchestratorPrompt(undefined, { id: "moss", name: "Moss" })]) {
    assert.doesNotMatch(p, /you have no way to/, "it is not told it can't read");
    assert.match(p, /Answer first, then stop\. One to three short sentences by default/);
    assert.match(p, /A greeting or small talk gets one friendly line back/);
    assert.match(p, /Don't bring up budgets, spend, limits, the backlog/);
    assert.match(p, /look it up now with read_file, search_files and\s+list_files/);
    assert.match(p, /never queue a task just to read code/);
    assert.match(p, /Never end a reply with "Do you want me to …\?"/);
    assert.match(p, /close it\s+\(close_worker\)/);
    assert.match(p, /Never tell him to edit a source file, restart the hub or run the tests/);
  }
  const reading = readingFor(["/Users/me/Projects", "/Users/me/Projects/moss", "/Volumes/x/kiln"], false);
  assert.deepEqual(reading.roots.map((r) => r.path), ["/Users/me/Projects", "/Volumes/x/kiln", HECATE_CODE], "a project inside the projects folder is listed once; Hecate's code last");
  const p = orchestratorPrompt(undefined, undefined, false, null, reading);
  assert.match(p, /What you can read[^\n]*\n- \/Users\/me\/Projects: his projects folder/);
  assert.ok(p.includes(screenGuide()) && screenGuide().length > 1000, "the screen guide is in its prompt");
  for (const t of ["read_file", "list_files", "search_files", "close_worker"]) {
    assert.ok(orchestratorToolNames(false).includes(`mcp__hecate__${t}`), t);
    assert.ok(orchestratorToolNames(false, true).includes(`mcp__hecate__${t}`), `${t}, for a project's own too`);
  }
});

function gitRepo(path: string) {
  mkdirSync(join(path, "src"), { recursive: true });
  writeFileSync(join(path, "src", "a.ts"), "a\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: path });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
}

test("the hub gives it the folders to read: the main one his projects folder and every project's, a project's own only its folder", async () => {
  const projectsDir = join(scratch, "roots");
  const path = join(projectsDir, "alpha");
  const elsewhere = join(scratch, "elsewhere-kiln");
  mkdirSync(path, { recursive: true });
  mkdirSync(elsewhere, { recursive: true });
  const h = await startHub({ projectsDir });
  try {
    h.store.upsertProject({ id: "alpha", name: "Alpha", path, checkCommand: "true" });
    h.store.upsertProject({ id: "kiln", name: "Kiln", path: elsewhere, checkCommand: "true" });
    const all = (await h.runner("GET", "/v1/orchestrator/pending")).body.readRoots as string[];
    assert.deepEqual(new Set(all), new Set([projectsDir, path, elsewhere]));
    const one = (await h.runner("GET", "/v1/orchestrator/pending?scope=kiln")).body.readRoots;
    assert.deepEqual(one, [elsewhere]);
  } finally {
    await h.stop();
  }
});

test("close_worker: it closes its own stale worker and the retry held behind it starts; his chats, open tasks and work waiting to land are refused", async () => {
  const projectsDir = join(scratch, "close");
  const path = join(projectsDir, "alpha");
  mkdirSync(path, { recursive: true });
  gitRepo(path);
  const h = await startHub({ projectsDir });
  try {
    h.store.upsertProject({ id: "alpha", name: "Alpha", path, checkCommand: "true" });
    const start = (owns: string[]) => h.orch("POST", "/v1/orchestrator/tasks", { projectId: "alpha", objective: "Add a snooze button", acceptance: "true", owns });
    const claim = async () => (await h.runner("POST", "/v1/tasks/claim")).body.task as { id: string } | null;
    const old = (await start(["src/"])).body;
    assert.equal((await claim())?.id, old.taskId);
    // Its task open: refused (stop it first).
    const busy = await h.orch("POST", `/v1/orchestrator/chats/${old.chatId}/close`, {});
    assert.equal(busy.status, 409);
    assert.match(busy.body.error, /task open/);
    // It ends without landing, and its chat stays open, holding src/: the retry waits behind it.
    h.store.addEvent({ projectId: "alpha", taskId: old.taskId, kind: "task_capped", data: { reason: "made-up silence" } });
    const again = (await start(["src/"])).body;
    assert.equal(await claim(), null, "the new worker is held behind the stale one");
    const closed = await h.orch("POST", `/v1/orchestrator/chats/${old.chatId}/close`, {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(h.store.chat(old.chatId)!.state, "closed");
    assert.equal((await claim())?.id, again.taskId, "the new worker starts once the stale one is closed");
    // His own chat is his to close.
    const his = h.store.addChat({ projectId: "alpha", kind: "build", title: "His chat", inPlace: false, owns: [] }, h.config);
    assert.equal((await h.orch("POST", `/v1/orchestrator/chats/${his.id}/close`, {})).status, 403);
    // Checked work waiting to land would be dropped: that is his call.
    const ready = (await start(["docs/"])).body;
    (h.store as unknown as { db: { prepare(s: string): { run(...a: unknown[]): void } } }).db.prepare("UPDATE chats SET state = 'ready' WHERE id = ?").run(ready.chatId);
    h.store.addEvent({ projectId: "alpha", taskId: ready.taskId, kind: "task_done", data: { summary: "made-up" } });
    const waiting = await h.orch("POST", `/v1/orchestrator/chats/${ready.chatId}/close`, {});
    assert.equal(waiting.status, 409);
    assert.match(waiting.body.error, /waiting to land/);
    assert.equal((await h.orch("POST", "/v1/orchestrator/chats/no-such-chat/close", {})).status, 404);
  } finally {
    await h.stop();
  }
});
