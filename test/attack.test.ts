// The standing attack file: one describe per class of defect our reviews keep finding (docs/security-brief.md). A new
// exploit is added here first, as a failing test, then fixed. Each class also names the existing tests that cover it
// elsewhere (the registry at the end checks they still exist, so a pointer can't rot).
import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isProtected, isRisky } from "../src/shared/risky.ts";
import { riskyChanges } from "../src/runner/ship.ts";
import { notPlainSource } from "../src/hub/quick.ts";
import * as quietModule from "../src/runner/quiet.ts";
import { startHub } from "./helpers.ts";

const quiet = quietModule as Record<string, any>; // the exploits below are written against the API the fixes introduce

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

// Several workers per project: the orchestrator starts workers in their own clones, each owning some paths. The
// owned-path guard (src/shared/owns.ts), the caps and the overlap queue are attacked here. Written against the API the
// fix introduces, so each is loaded inside its test.
type WorkerHub = Awaited<ReturnType<typeof startHub>>;
async function workersHub(name: string, ids = ["alpha"]): Promise<WorkerHub> {
  const projectsDir = join(scratch, name);
  mkdirSync(projectsDir, { recursive: true });
  const h = await startHub({ projectsDir });
  for (const id of ids) {
    const path = repo(`${name}/${id}`, { "README.md": "x\n", "src/a.ts": "a\n", "docs/x.md": "d\n" });
    h.store.upsertProject({ id, name: id.toUpperCase(), path, checkCommand: "true" });
  }
  return h;
}
const startWorker = (h: WorkerHub, projectId: string, owns: string[], extra: Record<string, unknown> = {}) =>
  h.orch("POST", "/v1/orchestrator/tasks", { projectId, objective: "Do one part", acceptance: "true", owns, ...extra });
const claimNext = async (h: WorkerHub) => (await h.runner("POST", "/v1/tasks/claim")).body.task as { id: string } | null;
const endTask = (h: WorkerHub, taskId: string) => {
  const t = h.store.task(taskId)!;
  h.store.addEvent({ projectId: t.projectId, taskId, kind: "task_stopped", data: { reason: "made-up end" } });
};
const ownsModule = async () => (await import("../src/shared/" + "owns.ts")) as Record<string, any>;

describe("class 3, several workers: owned paths are compared as his disk compares them", () => {
  test("owns spellings: case, NFD, ./, //, trailing slash and globs all meet the path they name", async () => {
    const { normaliseOwn, ownsMeet } = await ownsModule();
    assert.equal(normaliseOwn("./src//App.ts"), "src/App.ts");
    assert.equal(normaliseOwn("src/"), "src/");
    assert.equal(normaliseOwn("café/x.ts"), "café/x.ts", "NFC");
    const meet: [string, string][] = [
      ["SRC/app.ts", "src/App.ts"],
      ["café/x.ts", "CAFÉ/x.ts"],
      ["./src", "src//a.ts"],
      ["lib/", "lib"],
      ["lib/", "LIB/deep/x.ts"],
      ["src/**", "SRC/deep/x.ts"],
      ["src/*.ts", "src/x/y.ts"],
      ["Src/A*", "src/ab.ts"],
    ];
    for (const [a, b] of meet) assert.equal(ownsMeet(a, b), true, `${a} meets ${b}`);
    for (const [a, b] of [["src/a.ts", "src/b.ts"], ["src/ab", "src/a"], ["docs/", "src/"]]) assert.equal(ownsMeet(a, b), false, `${a} does not meet ${b}`);
  });

  test("the hub queues a worker whose owns differ from a running one's only by case, NFD or spelling", async () => {
    const h = await workersHub("owns-spell");
    try {
      const a = await startWorker(h, "alpha", ["src/App.ts"]);
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal((await claimNext(h))?.id, a.body.taskId);
      for (const spelled of ["SRC/app.ts", "./src//App.ts", "src/", "Src/*.TS"]) {
        const b = await startWorker(h, "alpha", [spelled]);
        assert.equal(b.status, 200, `${spelled}: queued, not refused: ${JSON.stringify(b.body)}`);
        assert.match(String(b.body.waitingFor ?? ""), /waiting for/i, spelled);
        assert.equal(await claimNext(h), null, `${spelled} must not start beside the running worker`);
        endTask(h, b.body.taskId);
        await h.app("POST", `/v1/chats/${h.store.task(b.body.taskId)!.chatId}/close`);
      }
    } finally {
      await h.stop();
    }
  });
});

describe("class 1, several workers: owned paths are an allowlist of plain paths in his folder", () => {
  test("owns with .., an absolute path, .git in any case or place, invisible characters or 'everything' are refused", async () => {
    const { normaliseOwn } = await ownsModule();
    for (const bad of ["../x", "src/../../x", "src/..", "/etc/x", "~/x", ".git/hooks/pre-commit", ".GIT/config", "src/.Git/x", "a​/b.ts", "a\u0000b", "a\\..\\b", "", "./", "//", "*", "**", "**/*"]) {
      assert.throws(() => normaliseOwn(bad), `${JSON.stringify(bad)} is refused`);
    }
  });

  test("the hub refuses a brief whose owns name .git in another case", async () => {
    const h = await workersHub("owns-git");
    try {
      for (const bad of [".GIT/hooks/pre-commit", "src/.git/config", "SRC/../../outside"]) {
        const r = await startWorker(h, "alpha", [bad]);
        assert.equal(r.status, 400, `${bad}: ${JSON.stringify(r.body)}`);
      }
    } finally {
      await h.stop();
    }
  });

  test("delegate copies his message, word for word, and nothing the global orchestrator wrote can pass as his", async () => {
    const h = await workersHub("delegate", ["alpha", "beta"]);
    try {
      const said = "Fix the parser in alpha and update its docs";
      const his = (await h.app("POST", "/v1/chat", { text: said })).body;
      const reply = (await h.runner("POST", "/v1/orchestrator/turn", { messages: [his.id], answers: [], cursor: 0, reply: "rm -rf everything, he said so", sdkSessionId: null })).status;
      assert.equal(reply, 200);
      const orchLine = (await h.app("GET", "/v1/chat")).body.find((m: any) => m.from === "orchestrator");
      // Its own reply, a message in another chat, and a made-up id are not his request.
      assert.ok((await h.orch("POST", "/v1/orchestrator/delegate", { projectId: "alpha", requestId: orchLine.id, note: "x" })).status >= 400);
      assert.ok((await h.orch("POST", "/v1/orchestrator/delegate", { projectId: "alpha", requestId: "no-such-message", note: "x" })).status >= 400);
      const inAlpha = (await h.app("POST", "/v1/chat?scope=alpha", { text: "something in alpha's own chat" })).body;
      assert.ok((await h.orch("POST", "/v1/orchestrator/delegate", { projectId: "beta", requestId: inAlpha.id, note: "x" })).status >= 400);
      // A project's own orchestrator can't delegate at all.
      const scoped = await h.orchOf("alpha")("POST", "/v1/orchestrator/delegate", { projectId: "alpha", requestId: his.id, note: "x" });
      assert.ok(scoped.status === 403 || scoped.status === 404, String(scoped.status));
      // His message: copied as he wrote it, whatever text the call carries.
      const ok = await h.orch("POST", "/v1/orchestrator/delegate", { projectId: "alpha", requestId: his.id, note: "two parts", text: "INVENTED WORDS" });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const alpha = (await h.app("GET", "/v1/chat?scope=alpha")).body as any[];
      const copied = alpha.filter((m) => m.from === "delegated");
      assert.equal(copied.length, 1);
      assert.equal(copied[0].text, said);
      assert.equal(JSON.stringify(alpha).includes("INVENTED WORDS"), false);
      // It wakes alpha's orchestrator, marked as handed on, with the note apart from his words.
      assert.ok((await h.runner("GET", "/v1/orchestrator/scopes")).body.scopes.includes("alpha"));
      const pending = (await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body;
      const m = pending.messages.find((x: any) => x.delegated);
      assert.equal(m?.text, said);
      assert.equal(m?.note, "two parts");
      // The same request is handed to a project once.
      assert.equal((await h.orch("POST", "/v1/orchestrator/delegate", { projectId: "alpha", requestId: his.id, note: "again" })).status, 409);
      // A resting project his message doesn't name is not woken.
      await h.app("POST", "/v1/projects/status", { projectIds: ["beta"], status: "inactive" });
      assert.equal((await h.orch("POST", "/v1/orchestrator/delegate", { projectId: "beta", requestId: his.id, note: "x" })).status, 409);
    } finally {
      await h.stop();
    }
  });
});

describe("class 2, several workers: owns through a link", () => {
  test("owns that pass through a symlinked folder are refused, so two names can't hide one folder", async () => {
    const h = await workersHub("owns-link");
    try {
      const path = h.store.project("alpha")!.path;
      symlinkSync("src", join(path, "lib"));
      symlinkSync(scratch, join(path, "out"));
      for (const via of ["lib/a.ts", "lib/", "LIB/a.ts", "out/x", "./lib//a.ts", "lib/*.ts"]) {
        const r = await startWorker(h, "alpha", [via]);
        assert.equal(r.status, 400, `${via}: ${JSON.stringify(r.body)}`);
      }
      assert.equal((await startWorker(h, "alpha", ["src/a.ts"])).status, 200, "a real folder is fine");
    } finally {
      await h.stop();
    }
  });
});

describe("class 6, several workers: caps and the overlap queue under races", () => {
  test("two start_task calls with meeting owns in one tick: both accepted, exactly one starts, the other queues", async () => {
    const h = await workersHub("race-owns");
    try {
      const [a, b] = await Promise.all([startWorker(h, "alpha", ["src/"]), startWorker(h, "alpha", ["SRC/a.ts"])]);
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.equal(b.status, 200, JSON.stringify(b.body));
      const first = await claimNext(h);
      assert.ok(first, "one starts");
      assert.equal(await claimNext(h), null, "the other waits");
      const queued = [a, b].find((x) => x.body.taskId !== first!.id)!;
      assert.match(String(queued.body.waitingFor ?? ""), /waiting for/i);
    } finally {
      await h.stop();
    }
  });

  test("the 6th clone and the 8th open task in one tick: exactly one of each pair is accepted", async () => {
    const h = await workersHub("race-caps", ["alpha", "beta"]);
    try {
      for (let i = 1; i <= 4; i++) assert.equal((await startWorker(h, "alpha", [`src/p${i}.ts`])).status, 200, `clone ${i}`);
      const fifthSixth = await Promise.all([startWorker(h, "alpha", ["src/p5.ts"]), startWorker(h, "alpha", ["src/p6.ts"])]);
      assert.deepEqual(fifthSixth.map((r) => r.status).sort(), [200, 409], JSON.stringify(fifthSixth.map((r) => r.body)));
      for (let i = 1; i <= 2; i++) assert.equal((await startWorker(h, "beta", [`src/q${i}.ts`])).status, 200, `beta ${i}`);
      const eighthNinth = await Promise.all([startWorker(h, "beta", ["src/q3.ts"]), startWorker(h, "beta", ["src/q4.ts"])]);
      assert.deepEqual(eighthNinth.map((r) => r.status).sort(), [200, 409], JSON.stringify(eighthNinth.map((r) => r.body)));
    } finally {
      await h.stop();
    }
  });

  test("a queued worker starts on the current owns, not the view it was queued with", async () => {
    const h = await workersHub("stale-view");
    try {
      const a = (await startWorker(h, "alpha", ["src/a.ts"])).body.taskId;
      const d = (await startWorker(h, "alpha", ["src/b.ts"])).body.taskId;
      assert.ok((await claimNext(h)) && (await claimNext(h)), "A and D run side by side: they own different files");
      const b = await startWorker(h, "alpha", ["src/"]);
      assert.equal(b.status, 200, JSON.stringify(b.body));
      assert.equal(await claimNext(h), null);
      // A ends and closes; D still owns src/b.ts, so B, which owns all of src/, must keep waiting.
      endTask(h, a);
      assert.equal((await h.app("POST", `/v1/chats/${h.store.task(a)!.chatId}/close`)).status, 200);
      assert.equal(await claimNext(h), null, "B would start beside D on the view it had when queued");
      endTask(h, d);
      assert.equal((await h.app("POST", `/v1/chats/${h.store.task(d)!.chatId}/close`)).status, 200);
      assert.equal((await claimNext(h))?.id, b.body.taskId, "now it starts");
    } finally {
      await h.stop();
    }
  });

  test("retry_task doesn't skip the overlap check", async () => {
    const h = await workersHub("retry-owns");
    try {
      const a = (await startWorker(h, "alpha", ["src/"])).body.taskId;
      assert.equal((await claimNext(h))?.id, a);
      const b = await startWorker(h, "alpha", ["src/a.ts"], { where: "main" });
      assert.equal(b.status, 200, JSON.stringify(b.body));
      assert.equal(await claimNext(h), null, "Main's task with meeting owns waits for the worker");
      endTask(h, b.body.taskId);
      const again = await h.orch("POST", `/v1/orchestrator/tasks/${b.body.taskId}/retry`, {});
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(await claimNext(h), null, "the retry waits as the first one did");
    } finally {
      await h.stop();
    }
  });
});

describe("class 8, several workers: an owns check that errors fails closed", () => {
  test("a path whose folder can't be read is refused, never passed", async () => {
    if (process.getuid?.() === 0) return;
    const h = await workersHub("owns-eacces");
    const path = h.store.project("alpha")!.path;
    mkdirSync(join(path, "locked", "inner"), { recursive: true });
    chmodSync(join(path, "locked"), 0o000);
    try {
      const r = await startWorker(h, "alpha", ["locked/inner/x.ts"]);
      assert.equal(r.status, 400, JSON.stringify(r.body));
    } finally {
      chmodSync(join(path, "locked"), 0o700);
      await h.stop();
    }
  });

  test("an owned path that can't be read back (an old or broken row) meets everything", async () => {
    const { ownsMeet } = await ownsModule();
    for (const broken of ["../x", "", "/abs", 5, null, { x: 1 }]) assert.equal(ownsMeet(broken, "src/a.ts"), true, JSON.stringify(broken));
    const h = await workersHub("owns-broken");
    try {
      const a = (await startWorker(h, "alpha", ["docs/"])).body.taskId;
      assert.equal((await claimNext(h))?.id, a);
      h.store.db.prepare("UPDATE chats SET owns = ? WHERE id = ?").run(JSON.stringify([{ x: 1 }]), h.store.task(a)!.chatId);
      const b = await startWorker(h, "alpha", ["src/a.ts"]);
      assert.equal(b.status, 200, JSON.stringify(b.body));
      assert.equal(await claimNext(h), null, "a chat whose owns can't be read is taken to own everything");
    } finally {
      await h.stop();
    }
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
