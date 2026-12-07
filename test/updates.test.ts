import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub } from "./helpers.ts";
import { plain, recordUpdate } from "../src/hub/updates.ts";

/** A throwaway repo with one commit per [file, subject]; returns its shas, oldest first. */
function repoWith(commits: [string, string][]) {
  const dir = mkdtempSync(join(tmpdir(), "hecate-updates-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  git("init", "-q");
  writeFileSync(join(dir, "README.md"), "x\n");
  git("add", ".");
  git("commit", "-qm", "First");
  const shas = [git("rev-parse", "HEAD")];
  for (const [file, subject] of commits) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), subject + "\n");
    git("add", ".");
    git("commit", "-qm", subject);
    shas.push(git("rev-parse", "HEAD"));
  }
  return { dir, shas, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("a change in plain words: the headline and first sentence, without the parenthetical detail", () => {
  assert.equal(
    plain("Project status: each project has a status kept in the hub (working, waiting on you, done) with who set it, and a history. Rules follow its tasks."),
    "Project status: each project has a status kept in the hub with who set it, and a history",
  );
  assert.equal(plain("fix the toast"), "Fix the toast");
  assert.ok(plain("a ".repeat(200)).length <= 140);
});

test("a reload's note names only the changes to the part that moved, each once", async () => {
  const r = repoWith([
    ["src/hub/a.ts", "Snooze: an inbox question can wait an hour (it comes back). More detail here."],
    ["app/UI/b.swift", "Sidebar: projects can be dragged into order."],
    ["test/c.ts", "Tests for snooze"],
    ["src/hub/d.ts", "Costs: the month's spend is shown per project."],
    ["src/hub/e.ts", "Faster board."],
    ["src/runner/f.ts", "The runner retries a lost connection."],
  ]);
  const h = await startHub();
  try {
    const [first, , , , , , last] = r.shas;
    const hub = recordUpdate(h.store, r.dir, { part: "hub", from: first, to: last, outcome: "updated" });
    assert.equal(hub.title, "Hecate updated");
    assert.deepEqual(hub.items, ["Snooze: an inbox question can wait an hour", "Costs: the month's spend is shown per project", "Faster board", "The runner retries a lost connection"]);
    assert.equal(hub.more, 0, "up to twelve are kept; the app folds all but three");

    const app = recordUpdate(h.store, r.dir, { part: "app", from: first, to: last, outcome: "updated" });
    assert.deepEqual(app.items, ["Sidebar: projects can be dragged into order"]);
    // The same range again: everything is already told.
    const again = recordUpdate(h.store, r.dir, { part: "hub", from: first, to: last, outcome: "updated" });
    assert.deepEqual(again.items, ["Small fixes behind the scenes."]);

    const back = recordUpdate(h.store, r.dir, { part: "hub", from: first, to: last, outcome: "rolled_back", reason: "the hub stopped as it started (exit 1)" });
    assert.equal(back.title, "Hecate went back to the version it had before");
    assert.match(back.items[0], /did not start properly \(the hub stopped as it started \(exit 1\)\)\. Nothing was lost/);

    // Newest first, with whether he has seen each.
    const list = (await h.app("GET", "/v1/updates?limit=3")).body;
    assert.equal(list.autoReload, true, "on unless he turns it off");
    assert.deepEqual(list.notes.map((n: any) => n.id), [back.id, again.id, app.id]);
    assert.equal((await h.app("POST", "/v1/updates/seen", { ids: [back.id, back.id, "nope"] })).body.seen, 1);
    assert.equal((await h.app("GET", "/v1/updates?limit=1")).body.notes[0].seen, true);
  } finally {
    await h.stop();
    r.done();
  }
});

test("the setting and the routes: he turns automatic reload off; the supervisor posts as the hub, the app as the app", async () => {
  const h = await startHub();
  try {
    assert.equal((await h.app("PUT", "/v1/updates/settings", { autoReload: "no" })).status, 400);
    assert.equal((await h.app("PUT", "/v1/updates/settings", { autoReload: false })).body.autoReload, false);
    assert.equal((await h.runner("GET", "/v1/updates")).body.autoReload, false, "the supervisor reads it with the runner's token");
    assert.equal((await h.runner("PUT", "/v1/updates/settings", { autoReload: true })).status, 403, "only he changes it");
    assert.equal((await h.orch("POST", "/v1/updates", { to: "abcdef1", outcome: "updated" })).status, 403);
    assert.equal((await h.runner("POST", "/v1/updates", { to: "not a sha", outcome: "updated" })).status, 400);
    assert.equal((await h.runner("POST", "/v1/updates", { to: "abcdef1", outcome: "exploded" })).status, 400);
    const n = (await h.runner("POST", "/v1/updates", { from: "abcdef0", to: "abcdef1", outcome: "rolled_back", reason: "the hub didn't answer" })).body;
    assert.equal(n.part, "hub");
    const a = (await h.app("POST", "/v1/updates", { from: "abcdef0", to: "abcdef1", outcome: "rolled_back" })).body;
    assert.equal(a.part, "app");
    assert.equal(a.title, "The Mac app went back to the version it had before");
  } finally {
    await h.stop();
  }
});
