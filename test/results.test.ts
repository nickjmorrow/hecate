import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub } from "./helpers.ts";
import { startPoint } from "../src/runner/check.ts";
import { changedFiles } from "../src/runner/check.ts";
import { taskDiff } from "../src/runner/diff.ts";

const sb = (priv: string) => ({ privatePaths: [priv], hubPort: 1 });

/** A throwaway repo with two committed files. */
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "hecate-results-"));
  const priv = mkdtempSync(join(tmpdir(), "hecate-results-priv-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/kiln.ts"), "one\ntwo\nthree\n");
  writeFileSync(join(dir, "atlas.md"), "keep\n");
  git("add", ".");
  git("commit", "-qm", "First");
  return { dir, priv, done: () => (rmSync(dir, { recursive: true, force: true }), rmSync(priv, { recursive: true, force: true })) };
}

test("the diff counts a modified file, a new untracked file and a file outside the brief's paths", async () => {
  const r = repo();
  try {
    const start = await startPoint(sb(r.priv), r.dir);
    writeFileSync(join(r.dir, "src/kiln.ts"), "one\nTWO\nthree\nfour\n"); // +2 -1
    writeFileSync(join(r.dir, "src/orchard.ts"), "a\nb\nc\n"); // new, untracked
    writeFileSync(join(r.dir, "atlas.md"), "changed\n"); // +1 -1, outside src/
    const changed = (await changedFiles(sb(r.priv), r.dir, start))!;
    assert.deepEqual(changed, ["atlas.md", "src/kiln.ts", "src/orchard.ts"]);
    const d = (await taskDiff(sb(r.priv), r.dir, start.commit, changed, ["src/"]))!;
    assert.equal(d.base, start.commit);
    assert.equal(d.truncated, false);
    assert.deepEqual(d.files, [
      { path: "atlas.md", added: 1, removed: 1, outsideOwned: true },
      { path: "src/kiln.ts", added: 2, removed: 1, outsideOwned: false },
      { path: "src/orchard.ts", added: 3, removed: 0, outsideOwned: false },
    ]);
    assert.match(d.text, /new file mode/);
    assert.match(d.text, /\+TWO/);
    assert.match(d.text, /\+c/);
  } finally {
    r.done();
  }
});

test("a diff over the cap is cut and says so; outside git there is no diff", async () => {
  const r = repo();
  try {
    const start = await startPoint(sb(r.priv), r.dir);
    writeFileSync(join(r.dir, "big.txt"), "x".repeat(100) + "\n" .repeat(1) + "line\n".repeat(100_000));
    const d = (await taskDiff(sb(r.priv), r.dir, start.commit, ["big.txt"], null))!;
    assert.equal(d.truncated, true);
    assert.equal(d.text.length, 400_000);
    assert.equal(d.files[0].added, 100_001);
    const plain = mkdtempSync(join(tmpdir(), "hecate-results-plain-"));
    try {
      assert.equal(await taskDiff(sb(r.priv), plain, null, [], null), null);
      assert.equal(await taskDiff(sb(r.priv), plain, "abc", ["x"], null), null);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  } finally {
    r.done();
  }
});

async function taskWith(h: Awaited<ReturnType<typeof startHub>>) {
  await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
  return (await h.app("POST", "/v1/projects/demo/tasks", { brief: "Make Kiln faster" })).body.id as string;
}

test("POST /v1/tasks/:id/diff: the runner stores it and a later one replaces it; the app is refused; bad bodies are 400", async () => {
  const h = await startHub();
  try {
    const id = await taskWith(h);
    const body = { base: "abc123", text: "diff --git a/x b/x\n", truncated: false, files: [{ path: "x", added: 1, removed: 0, outsideOwned: false }] };
    assert.equal((await h.app("POST", `/v1/tasks/${id}/diff`, body)).status, 403);
    assert.equal((await h.runner("POST", `/v1/tasks/${id}/diff`, body)).status, 200);
    assert.equal((await h.app("GET", `/v1/tasks/${id}/result`)).body.diff.text, body.text);
    const again = { ...body, base: "def456", text: "second\n", truncated: true, files: [{ path: "y", added: 0, removed: 2, outsideOwned: true }] };
    assert.equal((await h.runner("POST", `/v1/tasks/${id}/diff`, again)).status, 200);
    const got = (await h.app("GET", `/v1/tasks/${id}/result`)).body;
    assert.deepEqual(got.diff, { base: "def456", text: "second\n", truncated: true });
    assert.deepEqual(got.files, again.files);
    assert.equal((h.store.db.prepare("SELECT COUNT(*) AS n FROM task_diffs").get() as any).n, 1);

    for (const bad of [{}, { ...body, base: "" }, { ...body, text: 5 }, { ...body, truncated: "no" }, { ...body, files: "x" }, { ...body, files: [{ path: "x", added: -1, removed: 0, outsideOwned: false }] }, { ...body, files: [{ path: "x", added: 1, removed: 0 }] }, { ...body, text: "x".repeat(400_001) }]) {
      assert.equal((await h.runner("POST", `/v1/tasks/${id}/diff`, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
    assert.equal((await h.runner("POST", "/v1/tasks/nope/diff", body)).status, 404);
    // Bigger than a normal body, still accepted.
    const big = { ...body, text: "\u0001".repeat(300_000) };
    assert.equal((await h.runner("POST", `/v1/tasks/${id}/diff`, big)).status, 200);
  } finally {
    await h.stop();
  }
});

test("GET /v1/tasks/:id/result gathers verdict, checks, files and diff; 404 for an unknown task", async () => {
  const h = await startHub();
  try {
    const id = await taskWith(h);
    // Before any result: running or queued, nothing else.
    const early = (await h.app("GET", `/v1/tasks/${id}/result`)).body;
    assert.equal(early.verdict, null);
    assert.deepEqual(early.checks, []);
    assert.equal(early.diff, null);
    assert.deepEqual(early.screenshots, []);
    assert.equal(early.task.finishedAt, null);

    const base = { projectId: "demo", taskId: id };
    h.store.addEvent({ ...base, kind: "task_claimed" });
    h.store.addEvent({
      ...base,
      kind: "task_result",
      data: {
        status: "passed",
        summary: "Done",
        filesChanged: ["src/kiln.ts", "atlas.md"],
        outsideOwned: ["atlas.md"],
        checks: [{ name: "project check", command: "npm test", ok: true, output: "ok 12 tests" }, { name: "acceptance", command: "node kiln.js", ok: false, output: "boom" }],
        verdict: { pass: true, reasons: ["Kiln is faster", "Tests cover it"], checked: ["src/kiln.ts", "npm test"] },
      },
    });
    h.store.addEvent({ ...base, kind: "verdict", data: { result: "pass", text: "Kiln is faster Tests cover it" } });
    h.store.addEvent({ ...base, kind: "task_done", data: { summary: "Done", commit: "9f8e7d6", branch: "task/kiln", merged: false } });

    const noDiff = (await h.app("GET", `/v1/tasks/${id}/result`)).body;
    assert.equal(noDiff.diff, null);
    assert.deepEqual(noDiff.files, [
      { path: "src/kiln.ts", added: 0, removed: 0, outsideOwned: false },
      { path: "atlas.md", added: 0, removed: 0, outsideOwned: true },
    ]);

    const files = [{ path: "src/kiln.ts", added: 4, removed: 1, outsideOwned: false }, { path: "atlas.md", added: 1, removed: 1, outsideOwned: true }];
    await h.runner("POST", `/v1/tasks/${id}/diff`, { base: "abc", text: "diff --git\n", truncated: false, files });
    const r = (await h.runner("GET", `/v1/tasks/${id}/result`)).body;
    assert.equal(r.task.id, id);
    assert.equal(r.task.projectId, "demo");
    assert.equal(r.task.projectName, "Demo");
    assert.equal(r.task.brief, "Make Kiln faster");
    assert.equal(r.task.state, "passed");
    assert.match(r.task.finishedAt, /^\d{4}-/);
    assert.equal(r.task.commit, "9f8e7d6");
    assert.equal(r.task.branch, "task/kiln");
    assert.equal(r.task.merged, false);
    assert.deepEqual(r.verdict, { pass: true, reasons: ["Kiln is faster", "Tests cover it"], checked: ["src/kiln.ts", "npm test"] });
    assert.deepEqual(r.checks, [
      { name: "project check", command: "npm test", passed: true, tail: "ok 12 tests" },
      { name: "acceptance", command: "node kiln.js", passed: false, tail: "boom" },
    ]);
    assert.deepEqual(r.files, files);
    assert.deepEqual(r.diff, { base: "abc", text: "diff --git\n", truncated: false });
    assert.deepEqual(r.screenshots, []);

    assert.equal((await h.app("GET", "/v1/tasks/nope/result")).status, 404);
  } finally {
    await h.stop();
  }
});

test("a failed task shows state failed and falls back to the verdict event when no result was made", async () => {
  const h = await startHub();
  try {
    const id = await taskWith(h);
    const base = { projectId: "demo", taskId: id };
    h.store.addEvent({ ...base, kind: "task_claimed" });
    h.store.addEvent({ ...base, kind: "verdict", data: { result: "fail", text: "Orchard is broken" } });
    h.store.addEvent({ ...base, kind: "task_failed", data: { reason: "x" } });
    const r = (await h.app("GET", `/v1/tasks/${id}/result`)).body;
    assert.equal(r.task.state, "failed");
    assert.deepEqual(r.verdict, { pass: false, reasons: ["Orchard is broken"], checked: [] });
  } finally {
    await h.stop();
  }
});
