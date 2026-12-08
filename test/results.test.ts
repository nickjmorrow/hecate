import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, startHub } from "./helpers.ts";
import { changedFiles, startPoint } from "../src/runner/check.ts";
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
      { path: "atlas.md", added: 1, removed: 1, outsideOwned: true, hadOwnerEdits: false },
      { path: "src/kiln.ts", added: 2, removed: 1, outsideOwned: false, hadOwnerEdits: false },
      { path: "src/orchard.ts", added: 3, removed: 0, outsideOwned: false, hadOwnerEdits: false },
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
    const again = { ...body, base: "def456", text: "second\n", truncated: true, files: [{ path: "y", added: 0, removed: 2, outsideOwned: true, hadOwnerEdits: false }] };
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
        checks: [{ name: "project check", command: "npm test", ok: true, output: "ok 12 tests", ms: 4200 }, { name: "acceptance", command: "node kiln.js", ok: false, output: "boom" }],
        verdict: { pass: true, reasons: ["Kiln is faster", "Tests cover it"], checked: ["src/kiln.ts", "npm test"] },
      },
    });
    h.store.addEvent({ ...base, kind: "verdict", data: { result: "pass", text: "Kiln is faster Tests cover it" } });
    h.store.addEvent({ ...base, kind: "task_done", data: { summary: "Done", commit: "9f8e7d6", branch: "task/kiln", merged: false } });

    const noDiff = (await h.app("GET", `/v1/tasks/${id}/result`)).body;
    assert.equal(noDiff.diff, null);
    assert.deepEqual(noDiff.files, [
      { path: "src/kiln.ts", added: 0, removed: 0, outsideOwned: false, hadOwnerEdits: false },
      { path: "atlas.md", added: 0, removed: 0, outsideOwned: true, hadOwnerEdits: false },
    ]);

    const files = [{ path: "src/kiln.ts", added: 4, removed: 1, outsideOwned: false, hadOwnerEdits: false }, { path: "atlas.md", added: 1, removed: 1, outsideOwned: true, hadOwnerEdits: false }];
    await h.runner("POST", `/v1/tasks/${id}/diff`, { base: "abc", text: "diff --git\n", truncated: false, files });
    const r = (await h.app("GET", `/v1/tasks/${id}/result`)).body;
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
      { name: "project check", command: "npm test", passed: true, tail: "ok 12 tests", ms: 4200 },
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

test("a file he had changed before the task, which the worker also edited, is flagged and its hunks are left out", async () => {
  const r = repo();
  try {
    writeFileSync(join(r.dir, "atlas.md"), "keep\nhis own line\n"); // tracked, dirty at the start
    writeFileSync(join(r.dir, "orchard-notes.txt"), "his\nnotes\n"); // untracked at the start
    const start = await startPoint(sb(r.priv), r.dir);
    writeFileSync(join(r.dir, "atlas.md"), "keep\nhis own line\nagent line\n");
    writeFileSync(join(r.dir, "orchard-notes.txt"), "his\nnotes\nmore\n");
    writeFileSync(join(r.dir, "src/kiln.ts"), "one\ntwo\n");
    const changed = (await changedFiles(sb(r.priv), r.dir, start))!;
    assert.deepEqual(changed, ["atlas.md", "orchard-notes.txt", "src/kiln.ts"]);
    const d = (await taskDiff(sb(r.priv), r.dir, start.commit, changed, null, new Set(start.dirty.keys())))!;
    assert.deepEqual(d.files, [
      { path: "atlas.md", added: null, removed: null, outsideOwned: false, hadOwnerEdits: true },
      { path: "orchard-notes.txt", added: null, removed: null, outsideOwned: false, hadOwnerEdits: true },
      { path: "src/kiln.ts", added: 0, removed: 1, outsideOwned: false, hadOwnerEdits: false },
    ]);
    assert.doesNotMatch(d.text, /his own line|agent line|\+more/);
    assert.match(d.text, /atlas\.md: changed by you before the task started/);
    assert.match(d.text, /-three/);
  } finally {
    r.done();
  }
});

test("the diff is from the task's first start, so a second round shows the first round's work too", async () => {
  const r = repo();
  try {
    const start = await startPoint(sb(r.priv), r.dir); // kept by the runner for every round and resume
    writeFileSync(join(r.dir, "src/kiln.ts"), "one\ntwo\nthree\nround one\n");
    const first = (await taskDiff(sb(r.priv), r.dir, start.commit, ["src/kiln.ts"], null))!;
    assert.deepEqual(first.files.map((f) => f.path), ["src/kiln.ts"]);
    writeFileSync(join(r.dir, "src/orchard.ts"), "round two\n");
    const changed = (await changedFiles(sb(r.priv), r.dir, start))!;
    const second = (await taskDiff(sb(r.priv), r.dir, start.commit, changed, null))!;
    assert.equal(second.base, first.base);
    assert.deepEqual(second.files.map((f) => f.path), ["src/kiln.ts", "src/orchard.ts"]);
    assert.match(second.text, /\+round one/);
    assert.match(second.text, /\+round two/);
  } finally {
    r.done();
  }
});

test("a planted textconv, filter or hook in the repo does not run while the diff is read", async () => {
  const r = repo();
  try {
    const git = (...a: string[]) => execFileSync("git", ["-C", r.dir, ...a], { encoding: "utf8" });
    writeFileSync(join(r.dir, ".gitattributes"), "*.txt filter=evil diff=evil\n");
    writeFileSync(join(r.dir, "a.txt"), "x\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "attrs");
    const marker = join(r.dir, "RAN");
    git("config", "filter.evil.clean", `touch ${marker}; cat`);
    git("config", "filter.evil.smudge", `touch ${marker}; cat`);
    git("config", "diff.evil.textconv", `sh -c 'touch ${marker}; cat "$1"' x`);
    git("config", "core.fsmonitor", `touch ${marker}; false`);
    git("config", "core.pager", `touch ${marker}; cat`);
    const start = await startPoint(sb(r.priv), r.dir);
    assert.equal(existsSync(marker), false, "startPoint runs none of them");
    writeFileSync(join(r.dir, "a.txt"), "y\n");
    writeFileSync(join(r.dir, "b.txt"), "new\n");
    assert.deepEqual(await changedFiles(sb(r.priv), r.dir, start), ["a.txt", "b.txt"]);
    assert.equal(existsSync(marker), false, "changedFiles runs none of them");
    const d = (await taskDiff(sb(r.priv), r.dir, start.commit, ["a.txt", "b.txt"], null))!;
    assert.deepEqual(d.files.map((f) => [f.path, f.added, f.removed]), [["a.txt", 1, 1], ["b.txt", 1, 0]]);
    assert.equal(existsSync(marker), false);
  } finally {
    r.done();
  }
});

test("bodies: /diff takes up to 4 MB and refuses more; any other route keeps the 1 MB limit", async () => {
  const h = await startHub();
  try {
    const id = await taskWith(h);
    const post = async (path: string, body: string) => {
      try {
        return (await fetch(h.url + path, { method: "POST", headers: { authorization: `Bearer ${RUNNER}`, "content-type": "application/json" }, body })).status;
      } catch {
        return 413; // the hub may close the connection as it refuses a body
      }
    };
    assert.equal(await post(`/v1/tasks/${id}/diff`, JSON.stringify({ x: "a".repeat(4_100_000) })), 413);
    assert.equal(await post(`/v1/tasks/${id}/diff`, JSON.stringify({ x: "a".repeat(2_000_000) })), 400, "under the limit: reaches validation");
    assert.equal(await post(`/v1/tasks/${id}/messages/return`, JSON.stringify({ x: "a".repeat(1_100_000) })), 413);
    assert.notEqual(await post(`/v1/tasks/${id}/messages/return`, JSON.stringify({ x: "a".repeat(100) })), 413);
  } finally {
    await h.stop();
  }
});

test("an untracked symlink in the diff shows its target text, never the content of the file outside the repo", async () => {
  const r = repo();
  const outside = mkdtempSync(join(tmpdir(), "hecate-results-out-"));
  try {
    writeFileSync(join(outside, "secret.txt"), "TOP-SECRET-OUTSIDE-CONTENT\n");
    const start = await startPoint(sb(r.priv), r.dir);
    symlinkSync(join(outside, "secret.txt"), join(r.dir, "link-to-secret.txt"));
    symlinkSync(outside, join(r.dir, "link-to-folder"));
    const changed = (await changedFiles(sb(r.priv), r.dir, start))!;
    assert.ok(changed.includes("link-to-secret.txt"));
    const d = (await taskDiff(sb(r.priv), r.dir, start.commit, changed, null))!;
    assert.ok(d, "a link does not break the diff");
    assert.doesNotMatch(d.text, /TOP-SECRET-OUTSIDE-CONTENT/);
    // Git records a link as its target path, mode 120000.
    assert.match(d.text, /new file mode 120000/);
    assert.ok(d.text.includes(join(outside, "secret.txt")), "the link's target text is shown");
    assert.ok(d.files.some((f) => f.path === "link-to-secret.txt"));
  } finally {
    rmSync(outside, { recursive: true, force: true });
    r.done();
  }
});

test("a binary file in the diff is shown as binary, with none of its bytes and no crash", async () => {
  const r = repo();
  try {
    const start = await startPoint(sb(r.priv), r.dir);
    const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0xff, 0xfe, 0x80]), Buffer.from("BINARY-PAYLOAD-MARK"), Buffer.alloc(64, 0)]);
    writeFileSync(join(r.dir, "kiln.bin"), bytes); // new
    writeFileSync(join(r.dir, "src/kiln.ts"), Buffer.from([0, 1, 2, 3, 0, 0xff])); // a tracked text file turned binary
    const changed = (await changedFiles(sb(r.priv), r.dir, start))!;
    const d = (await taskDiff(sb(r.priv), r.dir, start.commit, changed, null))!;
    assert.ok(d);
    assert.deepEqual(d.files.map((f) => [f.path, f.added, f.removed]), [["kiln.bin", 0, 0], ["src/kiln.ts", 0, 0]]);
    assert.match(d.text, /Binary files .*kiln\.bin differ/);
    assert.match(d.text, /Binary files .*src\/kiln\.ts differ/);
    assert.doesNotMatch(d.text, /BINARY-PAYLOAD-MARK/);
    assert.doesNotMatch(d.text, /[\u0000�]/);
  } finally {
    r.done();
  }
});

test("the result page is the app's: a runner token is refused", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: h.dir });
    const t = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "Fix the Atlas screen" })).body;
    assert.equal((await h.runner("GET", `/v1/tasks/${t.id}/result`)).status, 403);
    assert.equal((await h.app("GET", `/v1/tasks/${t.id}/result`)).status, 200);
  } finally {
    await h.stop();
  }
});
