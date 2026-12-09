// One folder, one project: a landing and a ship each wait only for the other of their own project, so two projects on one
// folder could run their steps over each other's. The folder is compared by real path with Unicode normalisation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/hub/db.ts";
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
  } finally {
    await h.stop();
    s.done();
  }
});
