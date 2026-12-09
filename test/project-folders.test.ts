// One folder, one project: a landing and a ship each wait only for the other of their own project, so two projects on one
// folder could run their steps over each other's. The folder is compared by real path with Unicode normalisation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, folderKey } from "../src/hub/db.ts";
import { cannotShip, claimShip } from "../src/hub/ship.ts";
import { startHub } from "./helpers.ts";

const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-folders-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
};

test("a second project on the same folder is refused: by a link to it, by NFC and NFD spellings of the name", () => {
  const s = scratch();
  const store = new Store(join(s.dir, "hub.sqlite"));
  try {
    mkdirSync(join(s.dir, "kiln"));
    symlinkSync(join(s.dir, "kiln"), join(s.dir, "kiln-link"));
    store.upsertProject({ id: "kiln", name: "Kiln", path: join(s.dir, "kiln") });
    assert.throws(() => store.upsertProject({ id: "kiln2", name: "Kiln again", path: join(s.dir, "kiln") }), /already the project in this folder/);
    assert.throws(() => store.upsertProject({ id: "kiln3", name: "Kiln by a link", path: join(s.dir, "kiln-link") }), /already the project/);
    // The same project can be saved again (its own folder is not a duplicate), and another folder is fine.
    store.upsertProject({ id: "kiln", name: "Kiln", path: join(s.dir, "kiln"), checkCommand: "npm test" });
    store.upsertProject({ id: "atlas", name: "Atlas", path: join(s.dir, "atlas") });
    // Names that differ only in Unicode normalisation (folders that don't exist yet are compared as spelled, normalised).
    store.upsertProject({ id: "cafe", name: "Cafe", path: join(s.dir, "café") });
    assert.throws(() => store.upsertProject({ id: "cafe2", name: "Cafe 2", path: join(s.dir, "café") }), /already the project/);
    // Moving a project onto another's folder is refused too.
    assert.throws(() => store.upsertProject({ id: "atlas", name: "Atlas", path: join(s.dir, "kiln") }), /already the project/);
  } finally {
    s.done();
  }
});

test("the owner's PUT refuses a duplicate folder; a database that already has two on one folder reports them and keeps both", async () => {
  const h = await startHub();
  const s = scratch();
  try {
    mkdirSync(join(s.dir, "pots"));
    assert.equal((await h.app("PUT", "/v1/projects/pots", { name: "Pots", path: join(s.dir, "pots") })).status, 200);
    const dup = await h.app("PUT", "/v1/projects/pots-two", { name: "Pots two", path: join(s.dir, "pots") });
    assert.equal(dup.status, 409, JSON.stringify(dup.body));
    assert.match(JSON.stringify(dup.body), /already the project in this folder/);
    assert.equal(h.store.project("pots-two"), null);
    // Older data: written around the check, only reported.
    h.store.db.prepare("INSERT INTO projects (id, name, path) VALUES ('pots-old', 'Pots old', ?)").run(join(s.dir, "pots"));
    assert.deepEqual(h.store.duplicateFolders(), [["pots", "pots-old"]]);
    assert.ok(h.store.project("pots") && h.store.project("pots-old"), "nothing was deleted");
    // An existing duplicate can still be renamed or given a budget (its folder isn't being changed) ...
    const renamed = await h.app("PUT", "/v1/projects/pots-old", { name: "Pots older", path: join(s.dir, "pots"), budgetUsd: 5 });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(h.store.project("pots-old")!.name, "Pots older");
    // ... but not moved onto a folder another project has, and its ships and landings are held with a note he can read.
    mkdirSync(join(s.dir, "elsewhere"));
    assert.equal(h.store.sharedFolder("pots-old")?.id, "pots");
    assert.match(cannotShip(h.store, "no-such-task") ?? "", /no such task/);
    const task = h.store.addTask({ projectId: "pots-old", brief: "x" });
    assert.match(cannotShip(h.store, task.id) ?? "", /This folder is also used by project Pots; move Pots's folder/, "a ship is refused with the note");
    h.store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('q', ?, 'pots-old', 'button', 'queued', '[]', '{}')").run(task.id);
    assert.equal(claimShip(h.store), null, "a queued ship in a shared folder is not run");
    const refused = h.store.db.prepare("SELECT state, note FROM ships WHERE id = 'q'").get() as { state: string; note: string };
    assert.equal(refused.state, "refused");
    assert.match(refused.note, /also used by project Pots/);
    // Moving it to its own folder clears it.
    assert.equal((await h.app("PUT", "/v1/projects/pots-old", { name: "Pots older", path: join(s.dir, "elsewhere") })).status, 200);
    assert.equal(h.store.sharedFolder("pots-old"), null);
  } finally {
    await h.stop();
    s.done();
  }
});

test("folders that don't exist yet are compared without case on macOS, by their deepest existing part and the rest lower-cased", () => {
  const s = scratch();
  const store = new Store(join(s.dir, "hub.sqlite"));
  try {
    mkdirSync(join(s.dir, "base"));
    if (process.platform === "darwin") {
      assert.equal(folderKey(join(s.dir, "base", "New", "Folder")), folderKey(join(s.dir, "base", "new", "folder")));
      store.upsertProject({ id: "later", name: "Later", path: join(s.dir, "base", "Later") });
      assert.throws(() => store.upsertProject({ id: "later2", name: "Later 2", path: join(s.dir, "base", "LATER") }), /already the project/);
    }
    assert.notEqual(folderKey(join(s.dir, "base", "a")), folderKey(join(s.dir, "base", "b")), "different folders stay different");
  } finally {
    s.done();
  }
});
