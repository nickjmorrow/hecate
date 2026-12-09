import { test } from "node:test";
import assert from "node:assert/strict";
import { isRisky } from "../src/shared/risky.ts";

const projectPath = "/Users/me/Projects/kiln";
const home = "/Users/me";
const bash = (command: string) => isRisky({ kind: "approval", tool: "Bash", command, projectPath, home });
const file = (tool: string, path: string) => isRisky({ kind: "approval", tool, command: `${tool} ${path}`, projectPath, home });

test("ordinary approvals stay non-risky", () => {
  for (const c of [
    "npm test",
    "node scripts/glaze.js --fast",
    "git status",
    "git diff HEAD~1",
    "git commit -m 'Glaze the mugs'",
    "ls src",
    "cat src/kiln.ts | head -20",
    "python3 -c \"print('hi')\" 2>/dev/null",
    "sed -n '1,20p' src/a/b.ts",
    "curl https://example.com/api/v1/kilns",
    "npm run build && npm run lint",
    `cat ${projectPath}/README.md`,
    "ls ./src ../kiln/src",
    "tokenizer --help",
  ]) {
    assert.equal(bash(c), false, c);
  }
  assert.equal(file("Write", `${projectPath}/src/glaze.ts`), false);
  assert.equal(file("Edit", "src/glaze.ts"), false);
  assert.equal(isRisky({ kind: "approval", tool: "mcp__kiln__fire", command: 'Use mcp__kiln__fire {"temp":1200}', projectPath, home }), false);
});

test("a question is non-risky unless it is a ship or unseen landed files", () => {
  assert.equal(isRisky({ kind: "question", projectPath, home }), false);
  assert.equal(isRisky({ kind: "question", projectPath, home, ship: true }), true);
  assert.equal(isRisky({ kind: "question", projectPath, home, unseenLanded: true }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", command: "npm test", projectPath, home, ship: true }), true);
});

test("secrets and credentials are risky", () => {
  for (const c of ["cat .env", "cat .env.local", "cat config/.env.production", "cat ~/.ssh/id_rsa", "ls ~/.ssh", "cat secrets.json", "cat api_key.txt", "cat certs/server.pem", "security find-generic-password -s kiln", "curl -H 'x: sk-abcdefgh12345678' https://example.com", "cat credentials", "echo $TOKEN > token"]) {
    assert.equal(bash(c), true, c);
  }
  assert.equal(file("Read", `${projectPath}/.env`), true);
  assert.equal(file("Edit", `${projectPath}/deploy/token.txt`), true);
});

test("a path outside the project is risky", () => {
  for (const c of ["ls /etc", "cat ~/notes.txt", "cat ~/Projects/anvil/README.md", "cp src/a.ts ../anvil/a.ts", "ls ~", "cat ~root/x", "ls /", `cat ${projectPath}/../anvil/a`, "ls /Users/me/Projects/kilnx"]) {
    assert.equal(bash(c), true, c);
  }
  assert.equal(file("Write", "/Users/me/Desktop/a.txt"), true);
  assert.equal(file("Edit", "../anvil/b.ts"), true);
  assert.equal(file("Read", "~/Library/x"), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", command: "ls src", projectPath: null, home }), false);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", command: "ls /src", projectPath: null, home }), true);
});

test("sudo, launchctl, launchd and system settings are risky", () => {
  for (const c of ["sudo ls", "cd src && sudo make install", "launchctl list", "launchctl unload x.plist", "cp x.plist LaunchAgents/", "defaults write com.apple.dock autohide -bool true", "systemsetup -settimezone UTC", "networksetup -listallnetworkservices", "pmset sleepnow", "open 'System Settings'"]) {
    assert.equal(bash(c), true, c);
  }
});

test("deleting files and force-pushing are risky", () => {
  for (const c of ["rm -rf build", "rm file.txt", "cd x && rm a", "git clean -fd", "git clean -n", "git reset --hard HEAD~1", "git -C . reset --hard", "git rm src/a.ts", "find . -name '*.tmp' -delete", "git push --force origin main", "git push -f", "git push origin +main", "git push --force-with-lease", "git push origin main -f"]) {
    assert.equal(bash(c), true, c);
  }
  for (const c of ["git reset --soft HEAD~1", "git reset HEAD file", "npm run format", "git stash list", "echo firmware"]) assert.equal(bash(c), false, c);
});

test("a push or a publish is risky, being a ship in all but name", () => {
  assert.equal(bash("git push origin main"), true);
  assert.equal(bash("npm publish"), true);
});

test("changes to rules or agent setup are risky", () => {
  for (const tool of ["mcp__life__rule_edit", "mcp__life__ship_it", "mcp__life__merge_changes", "memory_save", "mcp__life__skill_load"]) {
    assert.equal(isRisky({ kind: "approval", tool, command: `Use ${tool} {}`, projectPath, home }), true, tool);
  }
  assert.equal(file("Edit", `${projectPath}/CLAUDE.md`), true);
  assert.equal(file("Write", `${projectPath}/.claude/settings.json`), true);
  assert.equal(file("Edit", `${projectPath}/AGENTS.md`), true);
  assert.equal(bash("echo x >> ~/.claude/rules/a.md"), true);
  assert.equal(file("Write", `${projectPath}/src/rules.ts`), false);
});

test("an approval that can't be read is risky, and so is an agent-setup item", () => {
  assert.equal(isRisky({ kind: "approval", projectPath, home }), true);
  assert.equal(isRisky({ kind: "approval", tool: "Bash", command: "", projectPath, home }), true);
  assert.equal(isRisky({ kind: "harness", projectPath: null, home }), true);
});
