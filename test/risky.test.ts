import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ORDINARY_BASH, forRisk, isRisky } from "../src/shared/risky.ts";
import { RUN_FILES } from "../src/runner/check.ts";

const projectPath = "/Users/me/Projects/kiln";
const bash = (command: string, project: string | null = projectPath) => isRisky({ kind: "approval", tool: "Bash", input: { command }, projectPath: project });
const tool = (name: string, input: Record<string, unknown>, project: string | null = projectPath) => isRisky({ kind: "approval", tool: name, input, projectPath: project });
const edit = (name: string, file_path: string) => tool(name, { file_path });

test("only three bare git commands are ordinary Bash; the list is data", () => {
  assert.deepEqual([...ORDINARY_BASH], ["git status", "git diff", "git log"]);
  for (const c of ORDINARY_BASH) assert.equal(bash(c), false, c);
  assert.equal(bash("  git status  "), false, "surrounding whitespace is trimmed");
  assert.equal(bash("git status\n"), false);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", command: "git log", projectPath }), false, "a Bash command alone is read as its input");
});

test("every other Bash call is risky, however harmless it looks", () => {
  for (const c of [
    "npm test",
    "npm run build",
    "pnpm test",
    "git status --short",
    "git diff HEAD",
    "git log --oneline",
    " git status; rm x",
    "git status && rm x",
    "git status | sh",
    "git  status",
    "Git status",
    "git status #",
    "ls",
    "ls -la",
    "pwd",
    "cat src/a.ts",
    "rg foo src",
    "tsc --noEmit",
    "swift build",
    "echo hi",
    "rm -rf build",
    "bash -c 'rm -rf build'",
    "cat .env",
    "echo x > ../out.txt",
    "constructor",
    "",
    "   ",
  ]) {
    assert.equal(bash(c), true, JSON.stringify(c));
  }
  assert.equal(tool("Bash", { command: "git status", dangerouslyDisableSandbox: true }), true, "another key on Bash");
  assert.equal(tool("Bash", { command: ["git status"] }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", projectPath }), true);
});

test("Read, Grep, Glob and in-project edits are ordinary", () => {
  assert.equal(edit("Edit", "src/a.ts"), false);
  assert.equal(edit("Write", `${projectPath}/src/glaze.ts`), false);
  assert.equal(edit("MultiEdit", "src/a.ts"), false);
  assert.equal(tool("NotebookEdit", { notebook_path: "notes/a.ipynb" }), false);
  assert.equal(tool("Read", { file_path: "src/a.ts" }), false);
  assert.equal(tool("Grep", { pattern: "foo", path: "src" }), false);
  assert.equal(tool("Grep", { pattern: "foo", glob: "**/*.ts" }), false);
  assert.equal(tool("Glob", { pattern: "src/**/*.ts" }), false);
  assert.equal(tool("Edit", { file_path: "src/a.ts", old_string: null, new_string: null }), false);
});

test("a question is non-risky unless it is a ship or unseen landed files", () => {
  assert.equal(isRisky({ kind: "question", projectPath }), false);
  assert.equal(isRisky({ kind: "question", projectPath, ship: true }), true);
  assert.equal(isRisky({ kind: "question", projectPath, unseenLanded: true }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", input: { command: "git status" }, projectPath, ship: true }), true);
});

test("editing a file that commands run is risky: manifests, lockfiles, scripts, build config, CI, hooks", () => {
  for (const f of [
    "package.json",
    "sub/package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "Package.swift",
    "Package.resolved",
    "Cargo.toml",
    "pyproject.toml",
    "requirements.txt",
    "requirements-dev.txt",
    "Gemfile",
    "go.mod",
    "scripts/x.sh",
    "scripts/x.js",
    "bin/kiln",
    "tools/run.sh",
    "Makefile",
    "tsconfig.json",
    "tsconfig.build.json",
    "vite.config.ts",
    "webpack.config.js",
    "rollup.config.mjs",
    "babel.config.js",
    "eslint.config.js",
    ".eslintrc.json",
    "Kiln.xcodeproj/project.pbxproj",
    "Debug.xcconfig",
    "Dockerfile",
    ".github/workflows/x.yml",
    ".gitlab-ci.yml",
    ".husky/pre-commit",
    ".githooks/pre-push",
    ".gitattributes",
    ".gitmodules",
  ]) {
    assert.equal(edit("Write", f), true, f);
    assert.equal(edit("Edit", f), true, f);
  }
  assert.equal(edit("Edit", "src/a.ts"), false);
  assert.equal(edit("Write", "src/identity.ts"), false);
  assert.equal(edit("Write", "docs/guide.md"), false);
  // Everything the check runner counts as a run file is covered too (samples of its globs).
  for (const g of RUN_FILES) {
    const sample = g.replace("**/", "").replace(/\{([^,}]+)[^}]*\}/, "$1").replace("*", "x").replace("x/x", "x/y");
    assert.equal(edit("Write", sample), true, `${g} as ${sample}`);
  }
});

test("one list with the ship code: every file the reviewer named is risky to edit", () => {
  for (const f of [
    ".mcp.json", "CLAUDE.local.md", ".vscode/tasks.json", ".idea/x", "mise.toml", ".tool-versions", ".nvmrc", ".pnpmfile.cjs", ".yarnrc.yml", ".yarn/plugins/x",
    "bunfig.toml", "lefthook.yml", ".pre-commit-config.yaml", "bitbucket-pipelines.yml", ".drone.yml", "build.rs", "CMakeLists.txt", "Rakefile", "Pipfile", "uv.lock",
    "bun.lockb", "jsconfig.json", "esbuild.config.js", "nuxt.config.ts", "astro.config.mjs", "metro.config.js", "project.yml", ".justfile", ".envrc",
    "PACKAGE.JSON", "Sub/Mise.Toml", "sub/Lefthook.yml",
  ]) {
    assert.equal(edit("Write", f), true, f);
    assert.equal(tool("Grep", { pattern: "x", path: f }), true, f);
  }
});

test("workspace files, node_modules and Swift macro or plugin targets are risky, in any case", () => {
  for (const f of [
    "kiln.code-workspace", "sub/Kiln.code-workspace", "KILN.CODE-WORKSPACE",
    "node_modules/x/index.js", "sub/node_modules/x/a.js", "NODE_MODULES/x/a.js",
    "Plugins/Gen/main.swift", "PLUGINS/Gen/main.swift", "pkg/Plugins/a.swift",
    "Sources/KilnMacros/a.swift", "Sources/KILNMACROS/a.swift", "Sources/KilnPlugin/a.swift", "pkg/Sources/sparkplugin/a.swift", "Sources/Macros/a.swift",
  ]) {
    assert.equal(edit("Write", f), true, f);
  }
  assert.equal(edit("Write", "Sources/Kiln/a.swift"), false);
  assert.equal(edit("Write", "src/plugins.ts"), false);
  assert.equal(edit("Write", "docs/workspace.md"), false);
});

test("any path component beginning with a dot is risky, at any depth, in any case", () => {
  for (const f of [".mcp.json", ".vscode/x", ".github/x", ".cargo/x", "src/.hidden/a.ts", "src/a/.b/c/d.ts", "src/.a.ts", ".Hidden", "src/.CACHE/x", "x/.y"]) {
    assert.equal(edit("Write", f), true, f);
    assert.equal(tool("Read", { file_path: f }), true, f);
  }
  assert.equal(edit("Write", "src/a.ts"), false);
  assert.equal(edit("Write", "./src/a.ts"), false, "a plain ./ is not a dot component");
  assert.equal(edit("Write", "src/./a.ts"), false);
});

test("a link whose target has a dot component is risky", () => {
  const root = mkdtempSync(join(tmpdir(), "hecate-risky-"));
  try {
    const project = join(root, "kiln");
    mkdirSync(join(project, ".cache", "d"), { recursive: true });
    mkdirSync(join(project, "src"), { recursive: true });
    symlinkSync(join(project, ".cache", "d"), join(project, "src", "link"));
    symlinkSync(join(project, ".cache"), join(project, "plain"));
    assert.equal(tool("Write", { file_path: "src/link/a.ts" }, project), true);
    assert.equal(tool("Write", { file_path: "plain/a.ts" }, project), true);
    assert.equal(tool("Write", { file_path: "src/a.ts" }, project), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Bash: command plus an optional description only, for the git literals", () => {
  assert.equal(tool("Bash", { command: "git status", description: "Show the status" }), false);
  assert.equal(tool("Bash", { command: "git diff", description: null }), false);
  for (const extra of [{ timeout: 1000 }, { run_in_background: true }, { description: "x", timeout: 5 }, { description: ["x"] }, { cwd: ".." }]) {
    assert.equal(tool("Bash", { command: "git status", ...extra }), true, JSON.stringify(extra));
  }
  assert.equal(tool("Bash", { command: "npm test", description: "Run" }), true);
});

test("protected names: git, claude, env, keys, secrets", () => {
  for (const f of [".git/config", ".git/hooks/pre-commit", ".GIT/config", ".claude/settings.json", "CLAUDE.md", "agents.md", ".env", ".env.local", "deploy/token.txt", "keys/server.pem", "certs/a.p12", "id_ed25519", "id_custom", "service-account-prod.json", ".pgpass", ".netrc", ".npmrc", "config/app.env"]) {
    assert.equal(edit("Write", f), true, f);
  }
  assert.equal(edit("Edit", "sub/../../n/a.ts"), true);
  assert.equal(edit("Write", "/Users/me/Desktop/a.txt"), true);
  assert.equal(edit("Write", "$HOME/a.txt"), true);
  assert.equal(edit("Write", "~/a.txt"), true);
  assert.equal(edit("Read", "~/.ssh/id_rsa"), true);
  assert.equal(edit("Read", ".env"), true);
});

test("Grep and Glob: a glob, path or pattern that names a protected path is risky", () => {
  for (const g of ["**/*.env", "**/.env", ".env*", "**/*.pem", ".git/*", "linkdi?/*", "linkdi*/a.ts", ".e*", ".[e]nv", "src/{a,b}/x", "src/../*", "*/*.ts", "src/CLAUDE.m?", "/etc/*", "scripts/*", "**/package.json", "**/*.sh"]) {
    assert.equal(tool("Grep", { pattern: "x", glob: g }), true, `Grep glob ${g}`);
    assert.equal(tool("Glob", { pattern: g }), true, `Glob ${g}`);
  }
  assert.equal(tool("Grep", { pattern: "x", path: "../anvil" }), true);
  assert.equal(tool("Grep", { pattern: "x", path: ".git" }), true);
  assert.equal(tool("Grep", { pattern: "x", path: "scripts" }), true);
  assert.equal(tool("Glob", { pattern: "*.ts", path: "/etc" }), true);
  assert.equal(tool("Glob", { pattern: "**/*.ts", path: "../anvil" }), true);
  assert.equal(tool("Glob", { pattern: "*.md" }), false);
  assert.equal(tool("Glob", { pattern: "**/*.ts", path: "src" }), false);
  // A key in another case is still a place.
  assert.equal(tool("Grep", { pattern: "x", PATH: "../anvil" }), true);
  assert.equal(tool("Grep", { pattern: "x", Path: "/etc" }), true);
  assert.equal(tool("Grep", { pattern: "x", Path: "src" }), false);
  assert.equal(tool("Read", { FILE_PATH: "/etc/hosts" }), true);
  assert.equal(tool("Edit", { File_Path: "../anvil/a.ts" }), true);
  assert.equal(tool("Edit", { file_path: "src/a.ts", command: "rm -rf /" }), true, "another field on a path tool");
});

test("unknown tools, truncated calls and unreadable ones are risky", () => {
  assert.equal(tool("MadeUpTool", { path: "src/a.ts" }), true);
  assert.equal(tool("mcp__fs__delete_file", { path: "src/a.ts" }), true);
  assert.equal(tool("mcp__kiln__fire", { temp: 1200 }), true);
  assert.equal(isRisky({ kind: "approval", projectPath }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Edit", command: "Edit src/a.ts", projectPath }), true);
  assert.equal(isRisky({ kind: "approval", tool: "NoSuchTool", input: {}, projectPath }), true);
  assert.equal(edit("Edit", "src/a.ts"), false);
  assert.equal(tool("Edit", { file_path: "src/a.ts" }, null), true, "no project to be inside");

  // A long call is cut and flagged: it can't be judged, however harmless the start.
  const long = forRisk("Bash", { command: "git status" + " ".repeat(2100) });
  assert.equal(long.truncated, true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", input: long.input, truncated: long.truncated, projectPath }), true);
  const mcp = forRisk("mcp__kiln__fire", { note: "a".repeat(421), command: "rm -rf /" });
  assert.equal(isRisky({ kind: "approval", tool: "mcp__kiln__fire", input: mcp.input, truncated: mcp.truncated, projectPath }), true);
  // Content a file tool writes is not a place: it is dropped, not a reason to call it long.
  const w = forRisk("Write", { file_path: "src/a.ts", content: "x".repeat(50_000) });
  assert.equal(w.truncated, false);
  assert.equal(isRisky({ kind: "approval", tool: "Write", input: w.input, truncated: w.truncated, projectPath }), false);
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
    assert.equal(tool("Grep", { pattern: "x", path: "out" }, project), true);
    assert.equal(tool("Write", { file_path: "inside/a.ts" }, project), false, "a link that stays inside");
    assert.equal(tool("Write", { file_path: "src/new/a.ts" }, project), false, "a new file in the project");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an agent-setup item is risky", () => {
  assert.equal(isRisky({ kind: "harness", projectPath: null }), true);
});
