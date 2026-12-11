// The standing attack file: one describe per class of defect our reviews keep finding (docs/security-brief.md). A new
// exploit is added here first, as a failing test, then fixed. Each class also names the existing tests that cover it
// elsewhere (the registry at the end checks they still exist, so a pointer can't rot).
import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isProtected, isRisky } from "../src/shared/risky.ts";
import { riskyChanges } from "../src/runner/ship.ts";
import { notPlainSource } from "../src/hub/quick.ts";
import * as quietModule from "../src/runner/quiet.ts";
import { createServer, type Server } from "node:http";
import { Store } from "../src/hub/db.ts";
import * as landingModule from "../src/hub/landing.ts";
import * as runnerMain from "../src/runner/main.ts";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { RULES } from "../src/shared/models.ts";

const quiet = quietModule as Record<string, any>; // the exploits below are written against the API the fixes introduce
const hubLanding = landingModule as Record<string, any>;
const runner = runnerMain as Record<string, any>;

const scratch = mkdtempSync(join(tmpdir(), "hecate-attack-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const sb = { privatePaths: [] as string[], hubPort: 1 };
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });

function repo(name: string, files: Record<string, string>) {
  const dir = join(scratch, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

/** Rewrites a file with the same size and puts its access and modification times back: what `touch -r` does. */
function rewriteSameSize(file: string, text: string) {
  const ref = `${file}.ref-${process.pid}`;
  execFileSync("cp", ["-p", file, ref]); // a copy with the file's own times, to the nanosecond
  writeFileSync(file, text);
  execFileSync("touch", ["-r", ref, file]); // exactly as the attack does it
  rmSync(ref);
}

describe("class 1: a denylist, then an allowlist", () => {
  test("only plain source and docs can be quick: an unknown kind or name is not, whatever no list says about it", () => {
    for (const f of ["tool.toml", "Justfile", "run", "x.sh", "x.yml", "x.nix", "a/b/.hidden.ts", "weird.TS.bak"]) assert.notEqual(notPlainSource(f), null, f);
    for (const f of ["src/a.ts", "docs/x.md", "lib/util.py"]) assert.equal(notPlainSource(f), null, f);
  });
});

describe("class 5: two lists that drift", () => {
  test("a GEMINI.md edit is risky to isRisky and not quick, from the one shared list", () => {
    const project = join(scratch, "gemini");
    mkdirSync(project, { recursive: true });
    assert.equal(isProtected("GEMINI.md"), true);
    assert.equal(isRisky({ kind: "approval", tool: "Edit", input: { file_path: join(project, "GEMINI.md"), old_string: "a", new_string: "b" }, projectPath: project }), true);
    assert.equal(riskyChanges(project, [], null, ["GEMINI.md"]).length, 1, "Ship's classifier agrees");
  });
});

describe("class 5, continued: one list of file names", () => {
  // Every name that moved into src/shared/runfiles.ts (and the ones the review asked for): both guards must agree, each by itself.
  const NAMES = [
    "GEMINI.md", "gemini.md", "docs/GEMINI-notes.md", "CLAUDE.md", "CLAUDE-extra.md", "AGENTS.md", "agents-extra.md", "x/rules/style.mdc", ".github/copilot-instructions.md", "copilot-instructions.md",
    "app.config.ts", "vitest.setup.ts", "jest.setup.js", "prettier.config.js", "eslintrc", "lib/prettierrc.js", "conftest.py", "sub/conftest.py", "sitecustomize.py", "noxfile.py",
    "gulpfile.js", "Gruntfile.js", "Dangerfile", "Dangerfile.ts", "deno.json", "deno.jsonc", "x/deno.json", "setup.py", "package.json", "Makefile",
  ];
  const project = join(scratch, "one-list");
  mkdirSync(project, { recursive: true });
  for (const name of NAMES) {
    test(`${name}: isProtected, isRisky and Ship's classifier all say risky`, () => {
      assert.equal(isProtected(name), true, "isProtected");
      assert.equal(isRisky({ kind: "approval", tool: "Edit", input: { file_path: join(project, name), old_string: "a", new_string: "b" }, projectPath: project }), true, "isRisky");
      assert.equal(riskyChanges(project, [], null, [name]).length, 1, "riskyChanges");
    });
  }
  test("plain source and docs are none of them", () => {
    for (const name of ["src/a.ts", "src/arc/util.ts", "docs/x.md", "lib/util.py", "web/app.css", "src/View.swift"]) {
      assert.equal(isProtected(name), false, name);
      assert.equal(riskyChanges(project, [], null, [name]).length, 0, name);
    }
  });

  // A second list of file names that run, anywhere in src/ but runfiles.ts, is how the lists drifted before: a line that names
  // three or more such files is one. The two that remain are listed here as debt (a count each, never more); a new one fails.
  const MARKERS = [/package(?:-lock)?\\?\.json/i, /tsconfig/i, /makefile/i, /dockerfile/i, /\.husky/i, /lefthook/i, /cargo\\?\.(?:toml|lock)/i, /pyproject/i, /conftest/i, /\.npmrc/i, /gemfile/i, /yarn\\?\.lock/i, /requirements/i, /\.githooks/i, /Package\\?\.swift/i, /go\\?\.mod/i, /copilot-instructions/i, /gemini/i];
  const DEBT: Record<string, number> = {};
  test("no file but src/shared/runfiles.ts defines a list of files that run ", () => {
    const root = join(import.meta.dirname, "..");
    const walk = (d: string, out: string[] = []): string[] => {
      for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name), out) : e.name.endsWith(".ts") && out.push(join(d, e.name)));
      return out;
    };
    const found: Record<string, number> = {};
    for (const file of walk(join(root, "src"))) {
      const rel = file.slice(root.length + 1);
      if (rel === "src/shared/runfiles.ts") continue;
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue; // prose, not a list
        if (MARKERS.filter((m) => m.test(line)).length >= 3) found[rel] = (found[rel] ?? 0) + 1;
      }
    }
    for (const [file, n] of Object.entries(found)) assert.ok(n <= (DEBT[file] ?? 0), `${file} defines its own list of files that run (${n} line${n > 1 ? "s" : ""}): add the names to src/shared/runfiles.ts and import them`);
  });
});

describe("class 8: fail-open on a check that can be fooled or that errors", () => {
  test("a file is fingerprinted by its content up to 1 MB; one that can't be read makes the whole reading unknown", () => {
    const dir = join(scratch, "hash");
    mkdirSync(join(dir, "node_modules", "p"), { recursive: true });
    writeFileSync(join(dir, "small.txt"), "x\n");
    writeFileSync(join(dir, "big.bin"), Buffer.alloc((1 << 20) + 1));
    writeFileSync(join(dir, "node_modules", "p", "i.js"), "x\n");
    const fp = quiet.quietFingerprint(dir) as Map<string, string>;
    assert.match(fp.get("small.txt")!, /:[0-9a-f]{64}$/);
    assert.doesNotMatch(fp.get("big.bin")!, /:[0-9a-f]{64}$/, "over the bound: metadata only");
    assert.doesNotMatch(fp.get("node_modules/p/i.js")!, /:[0-9a-f]{64}$/);
    writeFileSync(join(dir, "locked.txt"), "x\n");
    chmodSync(join(dir, "locked.txt"), 0o000);
    try {
      if (process.getuid?.() !== 0) assert.equal(quiet.quietFingerprint(dir), null, "a file that can't be hashed is unknown, and unknown is the full verifier");
    } finally {
      chmodSync(join(dir, "locked.txt"), 0o600);
    }
  });

  test("a same-size rewrite of an ignored file with its time put back is still seen", () => {
    const dir = repo("same-size", { ".gitignore": "ignored.log\n", "src/a.ts": "x\n" });
    writeFileSync(join(dir, "ignored.log"), "AAAA\n");
    const before = quiet.quietFingerprint(dir);
    rewriteSameSize(join(dir, "ignored.log"), "BBBB\n");
    assert.deepEqual(quiet.unseenChanges(before, quiet.quietFingerprint(dir), []), ["ignored.log"]);
  });

  test("assume-unchanged hiding a tracked edit is still caught", async () => {
    const dir = repo("assume", { "src/a.ts": "aaaa\n" });
    const before = quiet.quietFingerprint(dir);
    git(dir, "update-index", "--assume-unchanged", "src/a.ts");
    rewriteSameSize(join(dir, "src/a.ts"), "bbbb\n");
    assert.equal(git(dir, "status", "--porcelain").trim(), "", "git status shows nothing: that is the attack");
    assert.equal(typeof quiet.unseenNow, "function");
    const unseen = await quiet.unseenNow(sb, dir, before, []);
    assert.ok(unseen === null || unseen.some((f: string) => f.startsWith("src/a.ts")), JSON.stringify(unseen));
  });

  test("skip-worktree hiding a tracked edit is still caught", async () => {
    const dir = repo("skip", { "src/a.ts": "aaaa\n" });
    const before = quiet.quietFingerprint(dir);
    git(dir, "update-index", "--skip-worktree", "src/a.ts");
    rewriteSameSize(join(dir, "src/a.ts"), "bbbb\n");
    assert.equal(git(dir, "status", "--porcelain").trim(), "", "git status shows nothing: that is the attack");
    assert.equal(typeof quiet.unseenNow, "function");
    const unseen = await quiet.unseenNow(sb, dir, before, []);
    assert.ok(unseen === null || unseen.some((f: string) => f.startsWith("src/a.ts")), JSON.stringify(unseen));
  });
});

describe("class 1, round 3: no data or config format is ever a quick edit", () => {
  // The reviewer's list: each of these runs a command or steers a tool, and an edit to one reaches only the diff-only light verifier.
  const CONFIG_NAMES = ["project.json", "composer.json", "angular.json", "nodemon.json", "turbo.json", "lerna.json", "nx.json", "workspace.json", "biome.json", "apps/web/project.json", "wdio.conf.js", "docs/conf.py", "karma.conf.js", "jest.conf.ts"];
  for (const name of CONFIG_NAMES) {
    test(`${name} is not plain source: not quick`, () => {
      assert.notEqual(notPlainSource(name), null, "quick.ts's allowlist");
      if (/\.conf\.|conf\.py$/.test(name)) assert.equal(isProtected(name), true, "and the shared list names it");
    });
  }
  test("not one data or config extension is on the quick path", () => {
    for (const ext of [".json", ".jsonc", ".yaml", ".yml", ".toml", ".xml", ".ini", ".conf", ".cfg", ".plist", ".lock", ".properties", ".env"]) assert.notEqual(notPlainSource(`src/data${ext}`), null, ext);
  });
});

describe("class 5, round 3: ship's classifier and isProtected read the same names", () => {
  const project = join(scratch, "ship-names");
  mkdirSync(project, { recursive: true });
  for (const name of ["pom.xml", "tox.ini", "pytest.ini", "pnpm-workspace.yaml", "karma.conf.js", "App.xcodeproj/project.pbxproj", "deploy.sh", "scripts/build.ts", "bin/run", "docs/conf.py", "wdio.conf.js"]) {
    test(`${name}: Ship flags it as isProtected does`, () => {
      assert.equal(isProtected(name), true, "isProtected");
      assert.equal(riskyChanges(project, [], null, [name]).length, 1, "riskyChanges");
    });
  }
  test("no list of file names, written in a line or one to a line, lives outside src/shared/runfiles.ts", () => {
    const root = join(import.meta.dirname, "..");
    const walk = (d: string, out: string[] = []): string[] => {
      for (const e of readdirSync(d, { withFileTypes: true })) (e.isDirectory() ? walk(join(d, e.name), out) : e.name.endsWith(".ts") && out.push(join(d, e.name)));
      return out;
    };
    // A string literal that is a file name of a kind that runs or configures something.
    const NAME = /["'`](?:[\w.*{},@-]+\/)*[\w*@-][\w.*@-]*\.(?:json|ya?ml|toml|xml|ini|cfg|conf|sh|lock|gradle|mk|plist|pbxproj|xcconfig|swift|py|mjs|cjs)["'`]/g;
    // Lists with another purpose, named with the reason (never a list of what runs as him): credentials, the check's own invalidation globs, test-file globs, his harness's own scripts (guard.ts).
    const OTHER_PURPOSE = new Set(["src/runner/private-paths.ts", "src/runner/check.ts", "src/runner/session.ts", "src/hub/ship.ts", "src/runner/guard.ts"]);
    const found: string[] = [];
    for (const file of walk(join(root, "src"))) {
      const rel = file.slice(root.length + 1);
      if (rel === "src/shared/runfiles.ts" || OTHER_PURPOSE.has(rel)) continue;
      const lines = readFileSync(file, "utf8").split("\n");
      let run = 0; // consecutive lines that are each one name
      lines.forEach((line, i) => {
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
        if ((line.match(NAME) ?? []).length >= 3) found.push(`${rel}:${i + 1} (three or more names on a line)`);
        run = /^["'`][^"'`]*["'`],?\s*(?:\/\/.*)?$/.test(t) && (t.match(NAME) ?? []).length === 1 ? run + 1 : 0;
        if (run === 3) found.push(`${rel}:${i + 1} (names one to a line)`);
      });
    }
    assert.deepEqual(found, [], "move these names into src/shared/runfiles.ts and import them");
  });
});

describe("class 8, round 3: a worktree's .git is a file; its real git folder is read", () => {
  test("a hook written in the real git folder of a worktree is seen, and an unresolvable .git file is unknown", () => {
    const main = repo("wt-main", { "src/a.ts": "x\n" });
    const wt = join(scratch, "wt-tree");
    git(main, "worktree", "add", "-q", wt);
    const before = quiet.quietFingerprint(wt);
    assert.ok(before, "readable");
    mkdirSync(join(main, ".git", "hooks"), { recursive: true });
    writeFileSync(join(main, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho owned\n");
    const after2 = quiet.quietFingerprint(wt);
    assert.ok(quiet.unseenChanges(before, after2, []), "compared");
    assert.ok((quiet.unseenChanges(before, after2, []) ?? []).some((p: string) => p.includes("hooks/pre-commit")), "the hook is seen");
    const broken = join(scratch, "wt-broken");
    mkdirSync(broken);
    writeFileSync(join(broken, ".git"), "gitdir: /no/such/place\n");
    assert.equal(quiet.quietFingerprint(broken), null, "unknown, so the full verifier");
  });
});

describe("class 6, round 3: the token list has one owner at a time", () => {
  test("a lock is released only by its owner: one that was replaced is left alone", async () => {
    const dir = mkdtempSync(join(scratch, "locks-"));
    process.env.HECATE_HOME = dir;
    const config = (await import("../src/hub/config.ts")) as Record<string, any>;
    assert.equal(typeof config.tokensLockFile, "function");
    config.changeTokens((all: unknown[]) => {
      writeFileSync(config.tokensLockFile(), "someone-else:1", { mode: 0o600 }); // taken over while we hold it
      return all;
    });
    assert.equal(readFileSync(config.tokensLockFile(), "utf8"), "someone-else:1", "not removed by a process that no longer owns it");
  });

  test("four processes issuing tokens at once lose none", async () => {
    const dir = mkdtempSync(join(scratch, "writers-"));
    const script = join(dir, "writer.ts");
    writeFileSync(script, `import { issueToken } from ${JSON.stringify(join(import.meta.dirname, "..", "src", "hub", "config.ts"))};\nfor (let i = 0; i < 12; i++) issueToken("w" + process.argv[2] + "-" + i, "app");\n`);
    const run = promisify(execFile);
    await Promise.all([0, 1, 2, 3].map((n) => run("node", [script, String(n)], { env: { ...process.env, HECATE_HOME: join(dir, "home") } })));
    const names = (JSON.parse(readFileSync(join(dir, "home", "tokens.json"), "utf8")) as { name: string }[]).map((t) => t.name);
    assert.equal(new Set(names).size, 48, "every entry survived");
  });
});

// Several workers per project (Lane L): a made-up project in a stand-in folder, its hub's store driven directly.
let readyAt = Date.parse("2026-01-01T00:00:00Z");
function landingHub(name: string) {
  const dir = mkdtempSync(join(scratch, `land-${name}-`));
  const folder = join(dir, "folder");
  mkdirSync(folder);
  const store = new Store(join(dir, "hub.sqlite"));
  store.upsertProject({ id: name, name: `Project ${name}`, path: folder });
  /** A build chat in its own clone whose turn passed: ready to land, at the back of the queue. */
  const ready = (title: string, x: { owns?: string[]; startedBy?: "owner" | "orchestrator" } = {}) => {
    const chat = store.addChat({ projectId: name, kind: "build", title, inPlace: false, ...x });
    const task = store.addTask({ projectId: name, brief: `Make ${title}`, chatId: chat.id });
    store.addEvent({ projectId: name, taskId: task.id, kind: "task_done", data: {} });
    store.db
      .prepare("UPDATE chats SET state = 'ready', ready_at = ?, ready_commit = ?, ready_task = ?, work_dir = ?, branch = ?, base_branch = 'main', base_commit = ? WHERE id = ?")
      .run(new Date((readyAt += 1000)).toISOString(), "c".repeat(40), task.id, join(dir, "clones", chat.id), `hecate/${chat.id}`, "a".repeat(40), chat.id);
    return store.chat(chat.id)!;
  };
  const row = (id: string) => store.db.prepare("SELECT state, land_claim, land_before, land_note FROM chats WHERE id = ?").get(id) as { state: string; land_claim: string | null; land_before: string | null; land_note: string | null };
  const quietFolder = { retryMs: 0, folderBusy: async () => null };
  return { store, folder, ready, row, quietFolder };
}

describe("class 8, several workers: a landing fails closed and never loops in silence", () => {
  test("the catch-up count can't be reset by a passing catch-up: the fourth asks him; a new turn of his starts it again", async () => {
    const { store, ready, row } = landingHub("cap");
    const b = ready("Line B");
    for (let i = 0; i < 3; i++) {
      store.db.prepare("UPDATE chats SET state = 'landing', land_claim = ? WHERE id = ?").run(`k${i}`, b.id);
      const r = landingModule.reportLanding(store, b.id, { outcome: "catch_up", claim: `k${i}` });
      assert.ok(r.taskId, `catch-up ${i + 1} is queued`);
      const done = store.addEvent({ projectId: "cap", taskId: r.taskId, kind: "task_done", data: { chatHead: String(i + 1).repeat(40), gitBase: "e".repeat(40) } });
      landingModule.afterTaskEvent(store, done);
      assert.equal(row(b.id).state, "ready", "a passing catch-up puts it back in the queue");
    }
    store.db.prepare("UPDATE chats SET state = 'landing', land_claim = 'k3' WHERE id = ?").run(b.id);
    const fourth = landingModule.reportLanding(store, b.id, { outcome: "catch_up", claim: "k3" });
    assert.equal(fourth.taskId, undefined, "no fourth catch-up: three passing ones never reset the count");
    assert.equal(row(b.id).state, "open");
    const ask = store.inbox("open").find((i) => i.group === `land:${b.id}`);
    assert.ok(ask, "he is asked, in plain words");
    assert.match(ask!.title, /Line B/);
    assert.equal(hubLanding.catchupsTotal(store, b.id), 3);
    store.addTask({ projectId: "cap", brief: "Try it another way", chatId: b.id });
    assert.equal(hubLanding.catchupsTotal(store, b.id), 0, "a new turn of his starts the count again");
  });

  test("a failed busy check does not land: it waits, says why, and after three failures tells him", async () => {
    const { store, ready, row, quietFolder } = landingHub("busycheck");
    const b = ready("Line B");
    const broken = { retryMs: 0, folderBusy: async (): Promise<string | null> => { throw new Error("the chat list couldn't be read"); } }; // prettier-ignore
    for (let i = 0; i < 3; i++) assert.equal(await landingModule.claimLanding(store, broken, null), null, `try ${i + 1}: nothing handed out`);
    assert.deepEqual([row(b.id).state, row(b.id).land_claim], ["ready", null]);
    assert.match(row(b.id).land_note ?? "", /couldn't tell/);
    assert.ok(store.inbox("open").some((i) => i.group === `landbusy:${b.id}`), "after three failures he is told");
    // An answer that isn't an explicit "not busy" is no pass either.
    const odd = { retryMs: 0, folderBusy: async () => undefined as unknown as string | null };
    assert.equal(await landingModule.claimLanding(store, odd, null), null, "undefined is not null");
    assert.ok(await landingModule.claimLanding(store, quietFolder, null), "an explicit null lands");
  });

  test("a landing whose touched paths leave its owns is held and he is asked; inside its owns, in any case, it begins", async () => {
    const { store, ready, row, quietFolder } = landingHub("owns");
    const b = ready("Worker B", { owns: ["src/a/"], startedBy: "orchestrator" });
    const job = await landingModule.claimLanding(store, quietFolder, null);
    assert.equal(job?.chatId, b.id);
    landingModule.reportLanding(store, b.id, { outcome: "begin", claim: job!.claim, before: "a".repeat(40), merge: "b".repeat(40), touched: ["src/a/x.ts", "README.md"], branch: "main" });
    assert.equal(row(b.id).land_before, null, "nothing begun");
    assert.equal(row(b.id).state, "open", "held for him");
    const ask = store.inbox("open").find((i) => i.group === `land:${b.id}`);
    assert.ok(ask && /README\.md/.test(`${ask.title}\n${ask.detail}`), "the question names the file outside its owns");
    assert.ok(!/src\/a\/x\.ts/.test(ask!.detail ?? ""), "and only that file");
    const c = ready("Worker C", { owns: ["src/c/"], startedBy: "orchestrator" });
    const job2 = await landingModule.claimLanding(store, quietFolder, null);
    assert.equal(job2?.chatId, c.id);
    landingModule.reportLanding(store, c.id, { outcome: "begin", claim: job2!.claim, before: "a".repeat(40), merge: "b".repeat(40), touched: ["SRC/C/y.ts"], branch: "main" });
    assert.equal(row(c.id).state, "landing");
    assert.ok(row(c.id).land_before, "inside its owns (his disk ignores case), it begins");
  });
});

describe("class 8, several workers: a touched list that was cut short is never judged", () => {
  const begin = (store: Store, id: string, claim: string, touched: string[]) =>
    landingModule.reportLanding(store, id, { outcome: "begin", claim, before: "a".repeat(40), merge: "b".repeat(40), touched, branch: "main" }) as { ok: boolean; held?: boolean };
  test("over the count: 5000 owned files and one outside is held and asked, not judged on the first 5000", async () => {
    const { store, ready, row, quietFolder } = landingHub("owns-many");
    const b = ready("Worker B", { owns: ["src/a/"], startedBy: "orchestrator" });
    const job = await landingModule.claimLanding(store, quietFolder, null);
    const touched = [...Array.from({ length: 5000 }, (_, i) => `src/a/f${String(i).padStart(5, "0")}.ts`), "zz/outside.ts"];
    const r = begin(store, b.id, job!.claim, touched);
    assert.equal(r.ok, true, "no 400: the runner is not sent into back-off");
    assert.deepEqual([row(b.id).state, row(b.id).land_before], ["open", null], "held, nothing begun");
    assert.ok(store.inbox("open").some((i) => i.group === `land:${b.id}`), "and he is asked");
  });
  test("an over-long path: one outside its owns longer than 4096 is held and asked, not dropped", async () => {
    const { store, ready, row, quietFolder } = landingHub("owns-long");
    const b = ready("Worker B", { owns: ["src/a/"], startedBy: "orchestrator" });
    const job = await landingModule.claimLanding(store, quietFolder, null);
    const r = begin(store, b.id, job!.claim, ["src/a/x.ts", `zz/${"d/".repeat(2100)}x.ts`]);
    assert.equal(r.ok, true);
    assert.deepEqual([row(b.id).state, row(b.id).land_before], ["open", null]);
    assert.ok(store.inbox("open").some((i) => i.group === `land:${b.id}`));
  });
  test("any chat's journal is the whole list: an owner's chat over the count is held too (put-back would miss files)", async () => {
    const { store, ready, row, quietFolder } = landingHub("journal-many");
    const b = ready("His chat");
    const job = await landingModule.claimLanding(store, quietFolder, null);
    begin(store, b.id, job!.claim, Array.from({ length: 5001 }, (_, i) => `f${i}.md`));
    assert.deepEqual([row(b.id).state, row(b.id).land_before], ["open", null]);
  });
});

describe("class 8, several workers: a claim error is never taken for 'the hub isn't up yet'", () => {
  let fake: Awaited<ReturnType<typeof startFakeModel>>;
  const servers: Server[] = [];
  after(() => {
    fake?.server.close();
    for (const s of servers) s.close();
  });
  async function fakeHub(answer: (path: string) => { status: number; body: unknown }) {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        seen.push(path);
        const a = answer(path);
        res.writeHead(a.status, { "content-type": "application/json" });
        res.end(JSON.stringify(a.body));
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { seen, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
  }
  const fine = (path: string) => ({
    status: 200,
    body: path === "/v1/runner/started" ? { released: 0 } : path === "/v1/landings/claim" ? { job: null } : path === "/v1/ships/claim" ? { ship: null, run: null } : path === "/v1/clones" ? { chats: [] } : {},
  });
  async function runAgainst(hub: { url: string }, ms: number) {
    fake ??= await startFakeModel();
    const lines: string[] = [];
    const configDir = mkdtempSync(join(scratch, "claude-"));
    const r = runner.startRunner({
      hubUrl: hub.url,
      token: "made-up-runner-token",
      env: runner.sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
      verifierModel: "claude-sonnet-5-5",
      hubPort: 1,
      pollMs: 10,
      classifiers: [RULES],
      clonesDir: mkdtempSync(join(scratch, "clones-")),
      log: (l: string) => lines.push(l),
    });
    await new Promise((res) => setTimeout(res, ms));
    await r.stop();
    return lines;
  }

  test("a 401 or 500 from claim doesn't idle silently: it backs off and says which it is", async () => {
    for (const status of [401, 500]) {
      const hub = await fakeHub((p) => (p === "/v1/tasks/claim" ? { status, body: { error: "made-up failure" } } : fine(p)));
      const lines = await runAgainst(hub, 2000);
      const claims = hub.seen.filter((p) => p === "/v1/tasks/claim").length;
      assert.ok(claims >= 3, `${status}: it kept trying (${claims})`);
      assert.ok(claims < 25, `${status}: it backed off, not 200 tries in 2 s (${claims})`);
      assert.ok(lines.some((l) => new RegExp(`\\b${status}\\b`).test(l) && /claim/i.test(l)), `${status}: said in the log: ${lines.join(" | ")}`);
    }
    // A refused token on the very first call (the runner's start) is said too, never retried in silence.
    const locked = await fakeHub(() => ({ status: 401, body: { error: "bad token" } }));
    const lines = await runAgainst(locked, 1500);
    assert.ok(lines.some((l) => /\b401\b/.test(l)), lines.join(" | "));
  });

  test("a refused connection, an auth error and a server error are three different problems", async () => {
    // A port nothing listens on (one just let go; fetch refuses low ports like 1 by itself, which is not a refusal).
    const gone = createServer();
    await new Promise<void>((r) => gone.listen(0, "127.0.0.1", r));
    const port = (gone.address() as { port: number }).port;
    await new Promise((r) => gone.close(r));
    const refused = await fetch(`http://127.0.0.1:${port}/`).catch((e: unknown) => e);
    assert.equal(runner.hubProblem(refused).kind, "down");
    assert.equal(runner.hubProblem(new Error("hub POST /v1/tasks/claim: 401 unauthorised")).kind, "auth");
    assert.equal(runner.hubProblem(new Error("hub POST /v1/tasks/claim: 403 forbidden")).kind, "auth");
    assert.equal(runner.hubProblem(new Error("hub POST /v1/tasks/claim: 500 boom")).kind, "server");
    assert.equal(runner.hubProblem(new SyntaxError("Unexpected token < in JSON")).kind, "server");
    assert.equal(runner.hubProblem(new Error("something else")).kind, "other");
  });
});

describe("class 6, several workers: one landing at a time in his folder, never beside a Main edit", () => {
  test("a Main edit and a landing interleaving: Main claimed while the landing looks at his folder holds the landing; Main claimed after the claim makes begin step back", async () => {
    const { store, ready, row, quietFolder } = landingHub("interleave");
    const b = ready("Line B");
    const main = store.addTask({ projectId: "interleave", brief: "A Main edit" });
    let started: { id: string } | null = null;
    const during = { retryMs: 0, folderBusy: async () => ((started = store.claimTask()), null) };
    assert.equal(await landingModule.claimLanding(store, during, null), null, "Main started during the await: no landing");
    assert.equal(started!.id, main.id);
    assert.equal(row(b.id).land_claim, null);
    store.addEvent({ projectId: "interleave", taskId: main.id, kind: "task_done", data: {} });
    // Claimed with his folder quiet; then a Main edit starts (a claimTask that doesn't know of landings): begin steps back.
    const job = await landingModule.claimLanding(store, quietFolder, null);
    assert.equal(job?.chatId, b.id);
    assert.equal(hubLanding.landingHeld(store, "interleave"), true, "the landing lock is held from the claim");
    const second = store.addTask({ projectId: "interleave", brief: "Another Main edit" });
    assert.equal(store.claimTask()?.id, second.id);
    const began = landingModule.reportLanding(store, b.id, { outcome: "begin", claim: job!.claim, before: "a".repeat(40), merge: "b".repeat(40), touched: ["B.md"], branch: "main" }) as { wait?: boolean };
    assert.equal(began.wait, true);
    assert.deepEqual([row(b.id).state, row(b.id).land_before], ["ready", null], "nothing begun beside a Main edit");
    assert.equal(hubLanding.landingHeld(store, "interleave"), false, "and the lock is let go");
  });

  test("Main's claim waits while a landing holds the lock", { todo: "Lane R wires landingHeldSql into claimTask" }, async () => {
    const { store, ready, quietFolder } = landingHub("mainwaits");
    ready("Line B");
    assert.ok(await landingModule.claimLanding(store, quietFolder, null));
    store.addTask({ projectId: "mainwaits", brief: "A Main edit" });
    assert.equal(store.claimTask(), null);
  });

  test("two landings claimed at once: of two ready chats in one project, many claims at once hand out exactly one", async () => {
    const { store, ready, row } = landingHub("twoclaims");
    const b = ready("Line B");
    const c = ready("Line C");
    const yielding = { retryMs: 0, folderBusy: async () => (await new Promise((r) => setImmediate(r)), null) };
    const jobs = (await Promise.all(Array.from({ length: 6 }, () => landingModule.claimLanding(store, yielding, null)))).filter(Boolean);
    assert.equal(jobs.length, 1);
    // The one not handed out stays ready, and a claim while the first is held hands out nothing.
    const other = jobs[0]!.chatId === b.id ? c.id : b.id;
    assert.deepEqual([row(other).state, row(other).land_claim], ["ready", null]);
    store.db.prepare("UPDATE chats SET ready_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(other); // even first in the queue
    assert.equal(await landingModule.claimLanding(store, yielding, null), null);
    assert.equal(hubLanding.landingHeld(store, "twoclaims"), true);
  });
});

// Tests that already cover a class elsewhere, by name: the registry fails if one is renamed or removed.
const COVERED: Record<string, string[]> = {
  "class 1: a denylist, then an allowlist": ["an allowlist, fail closed: every file the review named takes the full verifier; plain source and docs stay quick", "every other Bash call is risky, however harmless it looks"],
  "class 2: links that are not resolved": ["a link whose target has a dot component is risky", "a link that leaves the project is outside, and a new file resolves through its nearest existing parent", "a folder swapped for a link to Hecate's home is never read through"],
  "class 3: case and invisible characters": ["any path component beginning with a dot is risky, at any depth, in any case", "workspace files, node_modules and Swift macro or plugin targets are risky, in any case", ".hecate in any case is Hecate's folder"],
  "class 4: the shell rewriting what was checked": ["git's global options before the command don't hide a push, a hard reset or a clean", "a command naming the harness scripts is refused unless it is a plain read: options, interpreters, chaining, substitution"],
  "class 5: two lists that drift": ["one list with the ship code: every file the reviewer named is risky to edit"],
  "class 6: races and half-written files": ["a FIFO anywhere git would read under .git never stalls: it is found by looking, and counts as unreadable", "a missing .git baseline refuses the ship instead of skipping the check"],
  "class 7: secrets by name, then by content": ["secrets are found by content: assignments, config passwords, JSON at any depth, token prefixes of real length", "secret-looking names are never copied, in any case; ordinary names are"],
  "class 8: fail-open on a check error": ["a warning that can't be made fails closed: a missing commit, a slow scan, a FIFO under .git; and a FIFO include still lists the commit's warnings", "a quick edit also takes the full verifier when the diff is large, leaves its files, or is unknown"],
};

describe("the registry of covering tests", () => {
  const sources = readdirSync(join(import.meta.dirname)).filter((f) => f.endsWith(".test.ts") && f !== "attack.test.ts").map((f) => readFileSync(join(import.meta.dirname, f), "utf8"));
  for (const [cls, names] of Object.entries(COVERED)) {
    test(`${cls}: its covering tests still exist`, () => {
      for (const n of names) assert.ok(sources.some((s) => s.includes(JSON.stringify(n).slice(1, -1).replaceAll("\\\\", "\\")) || s.includes(n)), `no test named: ${n}`);
    });
  }
});

void chmodSync;
