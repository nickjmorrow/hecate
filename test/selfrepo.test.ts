// Hecate's own repo: what comes back from a task's clone, and what is refused.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { land, removeCopy, workCopy } from "../src/runner/selfrepo.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-self-"));
after(() => {
  execFileSync("/bin/chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const sandbox = { privatePaths: [], hubPort: 1 };

function repo(name: string) {
  const dir = join(scratch, name);
  mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "1\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n.worktrees/\n");
  writeFileSync(join(dir, "README.md"), "start\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Repo Owner");
  git("config", "user.email", "owner@example.com");
  git("add", "-A");
  git("commit", "-qm", "start");
  return { dir, git, base: git("rev-parse", "HEAD").trim() };
}

test("a clone that commits the link to node_modules is never merged, and the real node_modules stays", async () => {
  const r = repo("modules");
  const copy = workCopy(r.dir, "aaaaaaaa-task");
  assert.ok(lstatSync(join(copy, "node_modules")).isSymbolicLink());
  const inCopy = (...args: string[]) => execFileSync("git", args, { cwd: copy, encoding: "utf8" });
  // Excluded, so a plain add -A leaves it out.
  inCopy("add", "-A");
  assert.doesNotMatch(inCopy("status", "--porcelain"), /node_modules/);
  // An agent that forces it in anyway.
  inCopy("add", "-f", "node_modules");
  inCopy("commit", "-qm", "with the link");
  const landed = await land(r.dir, copy, "aaaaaaaa-task", r.base, sandbox);
  assert.equal(landed.merged, false);
  assert.match(landed.note, /node_modules/);
  assert.ok(lstatSync(join(r.dir, "node_modules")).isDirectory(), "the real packages are still a folder");
  assert.equal(r.git("rev-parse", "HEAD").trim(), r.base);
});

test("a clone the agent made hard to remove doesn't stop its work coming back", async () => {
  const r = repo("stubborn");
  const copy = workCopy(r.dir, "bbbbbbbb-task");
  writeFileSync(join(copy, "README.md"), "changed\n");
  mkdirSync(join(copy, "locked"));
  writeFileSync(join(copy, "locked", "f"), "x");
  chmodSync(join(copy, "locked"), 0o555);
  execFileSync("git", ["commit", "-qam", "change"], { cwd: copy });
  const landed = await land(r.dir, copy, "bbbbbbbb-task", r.base, sandbox);
  assert.equal(landed.merged, true, landed.note);
  assert.equal(r.git("show", "HEAD:README.md"), "changed\n");
  assert.equal(existsSync(copy), false);
  removeCopy(join(scratch, "nothing-here")); // a missing clone is fine too
});
