import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALLOWED, forRisk, isRisky } from "../src/shared/risky.ts";

const projectPath = "/Users/me/Projects/kiln";
const bash = (command: string, project: string | null = projectPath) => isRisky({ kind: "approval", tool: "Bash", input: { command }, projectPath: project });
const tool = (name: string, input: Record<string, unknown>, project: string | null = projectPath) => isRisky({ kind: "approval", tool: name, input, projectPath: project });
const edit = (name: string, file_path: string) => tool(name, { file_path });

test("ordinary approvals stay non-risky", () => {
  for (const c of [
    "npm test",
    "npm run build",
    "pnpm test",
    "git status",
    "git diff 'HEAD~1'",
    "git add src/a.ts test/a.test.ts",
    "git commit -m 'Glaze the mugs'",
    "git commit -m 'Fix ../ and ~ and * in the notes'",
    "git commit --message='see ../kiln'",
    "npm run lint",
    "npm run typecheck",
    "git log --oneline -5",
    "ls -la",
    "ls src",
    "cat src/kiln.ts | head -20",
    "rg foo src",
    "rg -n foo src | wc -l",
    "grep -rn foo src 2>&1",
    "find src -name '*.ts' -type f",
    "tsc -p . --noEmit",
    "swift test --filter KilnTests",
    "swift build",
    "pwd",
    "npm test 2>&1 > /dev/null",
    "npm test > out/log.txt",
  ]) {
    assert.equal(bash(c), false, c);
  }
  assert.equal(edit("Edit", "src/a.ts"), false);
  assert.equal(edit("Write", `${projectPath}/src/glaze.ts`), false);
  assert.equal(edit("MultiEdit", "src/a.ts"), false);
  assert.equal(tool("Read", { file_path: "src/a.ts" }), false);
  assert.equal(tool("Grep", { pattern: "foo", path: "src" }), false);
  assert.equal(tool("Glob", { pattern: "src/**/*.ts" }), false);
  assert.equal(tool("Edit", { file_path: "src/a.ts", old_string: null, new_string: null }), false);
});

test("a question is non-risky unless it is a ship or unseen landed files", () => {
  assert.equal(isRisky({ kind: "question", projectPath }), false);
  assert.equal(isRisky({ kind: "question", projectPath, ship: true }), true);
  assert.equal(isRisky({ kind: "question", projectPath, unseenLanded: true }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", input: { command: "npm test" }, projectPath, ship: true }), true);
});

test("every input from the review comes back risky", () => {
  for (const c of [
    "bash -c 'rm -rf build'",
    'sh -c "rm -rf build"',
    "\\rm -rf build",
    "rm -rf build",
    "RM -rf build",
    "perl -e 'unlink glob q(*)'",
    "python3 -c 'import shutil; shutil.rmtree(\"build\")'",
    "truncate -s0 data.db",
    "> data.db",
    "mv x /dev/null",
    "SUDO ls",
    "sudo ls",
    "echo hi >> $HOME/.zshrc",
    "cat ${HOME}/.zshrc",
    "cat ~/.zshrc",
    "cat build/../../../tmp/x",
    "cp out.txt sub/../../n/in.txt",
    "printenv",
    "env",
    "env X=1 npm test",
    "eval ls",
    "xargs rm",
    "echo `whoami`",
    "echo $(whoami)",
    "ls; rm -rf build",
    "npm test && rm -rf build",
    "ls || ls",
    "ls &",
    "cat .env",
    "cat .git/config",
    "cat CLAUDE.md",
    "cat ~/.ssh/id_rsa",
    "echo x > ../out.txt",
    "echo x > /etc/hosts",
    "echo x > .env",
    "ls | sh",
    "ls | bash",
    "cat x | node",
    "echo x | python3",
    "curl https://example.com",
    "npm install",
    "npm publish",
    "git push origin main",
    "git push --force",
    "git reset --hard",
    "git clean -fd",
    "git -C .. status",
    "git commit --no-verify -m x",
    "find . -delete",
    "find . -exec rm {} ;",
    "find . -name x -fprint out",
    "rg --pre sh foo",
    "node -e 'process.exit()'",
    "make clean",
    "ls /",
    "ls /etc",
    "cat /Users/me/Projects/kilnx/a",
    "cat 'unclosed",
    "cat <<EOF",
    "cat < a",
    "ls #comment",
    "constructor",
    "",
    "   ",
  ]) {
    assert.equal(bash(c), true, JSON.stringify(c));
  }
  assert.equal(edit("Edit", "sub/../../n/a.ts"), true);
  assert.equal(edit("Write", ".git/config"), true);
  assert.equal(edit("Write", ".git/hooks/pre-commit"), true);
  assert.equal(edit("Write", ".GIT/config"), true);
  assert.equal(edit("Write", ".claude/settings.json"), true);
  assert.equal(edit("Edit", "CLAUDE.md"), true);
  assert.equal(edit("Edit", "agents.md"), true);
  assert.equal(edit("Write", ".env.local"), true);
  assert.equal(edit("Write", "deploy/token.txt"), true);
  assert.equal(edit("Write", "keys/server.pem"), true);
  assert.equal(edit("Write", "/Users/me/Desktop/a.txt"), true);
  assert.equal(edit("Write", "$HOME/a.txt"), true);
  assert.equal(edit("Write", "~/a.txt"), true);
  assert.equal(edit("Read", "~/.ssh/id_rsa"), true);
  assert.equal(tool("Grep", { pattern: "x", path: "../anvil" }), true);
  assert.equal(tool("Glob", { pattern: "../*" }), true);
  assert.equal(tool("Edit", { file_path: "src/a.ts", command: "rm -rf /" }), true, "another field on a path tool");
  assert.equal(tool("Bash", { command: "ls", dangerouslyDisableSandbox: true }), true);
});

test("an unquoted word the shell rewrites is risky: globs, braces, tilde, history", () => {
  for (const c of [
    "echo x > .gi?/config",
    "echo x >> CLAUDE.m?",
    "echo x > .clau*/settings.json",
    "cat .e*",
    "cat .en?",
    "cat .[e]nv",
    "cat link*/target.txt",
    "cat .{e,x}nv",
    "cat {a,b}",
    "ls src/*",
    "cat ~",
    "cat ~root/x",
    "cat src/~x",
    "echo !!",
    "echo hi!",
    "git diff HEAD~1",
    "grep -rn foo src/*.ts",
    "ls ]",
  ]) {
    assert.equal(bash(c), true, c);
  }
  // Quoted, the shell leaves them alone.
  assert.equal(bash("rg 'a*b?' src"), false);
  assert.equal(bash('find src -name "*.ts"'), false);
});

test("Glob: wildcards only as ** or *.ext, never a folder or hidden name; field keys are read in any case", () => {
  for (const p of ["linkdi?/*", "linkdi*/a.ts", ".e*", ".[e]nv", "src/{a,b}/x", "src/../*", "*/*.ts", ".git/*", "**/.env*", "src/CLAUDE.m?", "/etc/*"]) {
    assert.equal(tool("Glob", { pattern: p }), true, p);
  }
  assert.equal(tool("Glob", { pattern: "src/**/*.ts" }), false);
  assert.equal(tool("Glob", { pattern: "*.md" }), false);
  assert.equal(tool("Glob", { pattern: "**/*.ts", path: "src" }), false);
  assert.equal(tool("Glob", { pattern: "**/*.ts", path: "../anvil" }), true);
  assert.equal(tool("Glob", { pattern: "*.ts", path: "/etc" }), true);
  // A key in another case is still a place.
  assert.equal(tool("Grep", { pattern: "x", PATH: "../anvil" }), true);
  assert.equal(tool("Grep", { pattern: "x", Path: "/etc" }), true);
  assert.equal(tool("Grep", { pattern: "x", Path: "src" }), false);
  assert.equal(tool("Read", { FILE_PATH: "/etc/hosts" }), true);
  assert.equal(tool("Edit", { File_Path: "../anvil/a.ts" }), true);
});

test("git: a message is data, but add and commit take only named files", () => {
  for (const c of [
    "git add -A",
    "git add .",
    "git add ./",
    "git add src/..",
    "git add --all",
    "git add -u",
    "git add .git/config",
    "git add .env",
    "git add CLAUDE.md",
    "git add keys/server.pem",
    "git commit -a -m x",
    "git commit -am 'x'",
    "git commit --all -m x",
    "git commit -m x ../a",
  ]) {
    assert.equal(bash(c), true, c);
  }
});

test("more protected names: service accounts, pgpass, netrc, npmrc, pem, p12, id_*", () => {
  for (const f of ["service-account-prod.json", "config/service-account.json", ".pgpass", ".netrc", ".npmrc", "certs/a.pem", "certs/a.p12", "id_ed25519", "id_custom", "ssh/id_x.pub"]) {
    assert.equal(edit("Write", f), true, f);
    assert.equal(bash(`cat ${f}`), true, f);
  }
  assert.equal(edit("Write", "src/identity.ts"), false);
});

test("node <file>, make and other npm scripts are risky; the project's own checks stay ordinary", () => {
  for (const c of ["node scripts/glaze.js", "node --test", "make", "make test", "npm run deploy", "pnpm run start", "npm run build deploy","npm exec foo", "npx foo", "yarn test"]) {
    assert.equal(bash(c), true, c);
  }
  for (const c of ["npm test", "npm t", "pnpm test", "npm run build", "pnpm run lint", "npm run typecheck", "npm run test", "tsc --noEmit", "swift build", "swift test"]) {
    assert.equal(bash(c), false, c);
  }
});

test("unknown tools, truncated calls and unreadable ones are risky", () => {
  assert.equal(tool("MadeUpTool", { path: "src/a.ts" }), true);
  assert.equal(tool("mcp__fs__delete_file", { path: "src/a.ts" }), true);
  assert.equal(tool("mcp__kiln__fire", { temp: 1200 }), true);
  assert.equal(isRisky({ kind: "approval", projectPath }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", projectPath }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", command: "npm test", projectPath }), false, "a Bash command alone is read as its input");
  assert.equal(isRisky({ kind: "approval", tool: "Edit", command: "Edit src/a.ts", projectPath }), true);
  assert.equal(bash("not a command at all ((("), true);
  assert.equal(bash("echo 'a"), true);
  assert.equal(bash("npm test", null), false, "no path in it");
  assert.equal(bash("ls ./src", null), true, "no project to be inside");
  assert.equal(edit("Edit", "src/a.ts"), false);
  assert.equal(tool("Edit", { file_path: "src/a.ts" }, null), true);

  // A long call is cut and flagged: it can't be judged, however harmless the start.
  const long = forRisk("Bash", { command: "echo " + "a".repeat(421) + "x".repeat(1700) + " > ../out" });
  assert.equal(long.truncated, true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", input: long.input, truncated: long.truncated, projectPath }), true);
  const mcp = forRisk("mcp__kiln__fire", { note: "a".repeat(421), command: "rm -rf /" });
  assert.equal(isRisky({ kind: "approval", tool: "mcp__kiln__fire", input: mcp.input, truncated: mcp.truncated, projectPath }), true);
  // Content a file tool writes is not a place: it is dropped, not a reason to call it long.
  const w = forRisk("Write", { file_path: "src/a.ts", content: "x".repeat(50_000) });
  assert.equal(w.truncated, false);
  assert.equal(isRisky({ kind: "approval", tool: "Write", input: w.input, truncated: w.truncated, projectPath }), false);
});

test("a made-up tool and an unparseable command fall through to risky", () => {
  assert.equal(isRisky({ kind: "approval", tool: "NoSuchTool", input: {}, projectPath }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", input: { command: "frobnicate --now" }, projectPath }), true);
});

test("a link that leaves the project is outside, and a new file resolves through its nearest existing parent", () => {
  const root = mkdtempSync(join(tmpdir(), "hecate-risky-"));
  try {
    const project = join(root, "kiln");
    const elsewhere = join(root, "anvil");
    mkdirSync(join(project, "src"), { recursive: true });
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(project, "out"));
    symlinkSync(join(project, "src"), join(project, "inside"));
    assert.equal(tool("Write", { file_path: "out/a.txt" }, project), true, "through a link that escapes");
    assert.equal(tool("Write", { file_path: "out/new/deeper/a.txt" }, project), true, "a path that doesn't exist yet, past the link");
    assert.equal(tool("Read", { file_path: "out" }, project), true);
    assert.equal(isRisky({ kind: "approval", tool: "Bash", input: { command: "cat out/a.txt" }, projectPath: project }), true);
    assert.equal(isRisky({ kind: "approval", tool: "Bash", input: { command: "echo x > out/a.txt" }, projectPath: project }), true);
    assert.equal(tool("Write", { file_path: "inside/a.ts" }, project), false, "a link that stays inside");
    assert.equal(tool("Write", { file_path: "src/new/a.ts" }, project), false, "a new file in the project");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the allowlist is a table of programs and what they may be given", () => {
  assert.ok(ALLOWED.git.subs && Object.keys(ALLOWED.git.subs).sort().join() === "add,commit,diff,log,show,status");
  for (const never of ["rm", "sh", "bash", "sudo", "env", "xargs", "python3", "perl", "curl", "mv", "cp", "truncate", "printenv", "eval"]) {
    assert.equal(Object.hasOwn(ALLOWED, never), false, never);
  }
});

test("an approval that can't be read is risky, and so is an agent-setup item", () => {
  assert.equal(isRisky({ kind: "harness", projectPath: null }), true);
});
