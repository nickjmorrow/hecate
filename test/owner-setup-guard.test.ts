// His rules, skills and notes, once copied to workers, never reach a public repo through Hecate: the Ship gate refuses
// any push to a public place whose commits hold a passage from the copy (src/runner/owner-passages.ts), and refuses
// when the copy can't be read. Made-up setup text and repos only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER, startHub, taskCommit } from "./helpers.ts";
import { HubClient } from "../src/runner/hub-client.ts";
import { gitLsRemote, runShip, type Lookup, type LsRemote } from "../src/runner/ship.ts";
import type { Ship, ShipRun } from "../src/shared/types.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-ownerguard-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

const NOTE = "The gardener keeps three beehives behind the old orchard wall and names each queen after a river";

let n = 0;
function setupDir(files: Record<string, string> = { "imports/notes.md": `- [n1] ${NOTE}\n`, "CLAUDE.md": "# Rules\n@imports/notes.md\n" }) {
  const dir = join(scratch, `setup-${++n}`);
  const manifest: Record<string, { mtimeMs: number; size: number }> = {};
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
    manifest[f] = { mtimeMs: 1, size: text.length };
  }
  writeFileSync(join(dir, ".hecate-owner-setup.json"), JSON.stringify({ files: manifest }));
  return dir;
}
function repo() {
  const dir = join(scratch, `repo-${++n}`);
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Kiln Bot");
  git("config", "user.email", "1+kiln@users.noreply.github.com");
  writeFileSync(join(dir, "README.md"), "Kiln\n");
  git("add", ".");
  git("commit", "-qm", "First");
  // A local bare remote: Hecate can't tell its visibility, so it counts as public.
  const bare = join(scratch, `bare-${++n}.git`);
  execFileSync("git", ["init", "-q", "--bare", bare]);
  git("remote", "add", "origin", bare);
  git("push", "-q", "origin", "main");
  return { dir, git };
}
type H = Awaited<ReturnType<typeof startHub>>;
async function doneTask(h: H, path: string) {
  if (h.store.project("kiln")?.path !== path) assert.equal((await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path })).status, 200);
  const task = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "Make the thing" })).body;
  await h.runner("PUT", `/v1/tasks/${task.id}/state`, { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: null, interrupted: false, interrupts: 0 });
  const ev = (kind: string, data: Record<string, unknown>) => h.runner("POST", "/v1/events", { projectId: "kiln", taskId: task.id, kind, data });
  await ev("task_result", { status: "passed", summary: "", filesChanged: [], outsideOwned: [], checks: [], verdict: null });
  await ev("verdict", { result: "pass", text: "ok" });
  await ev("task_done", { summary: "Done.", commit: taskCommit(path) });
  return task.id as string;
}
const offline: LsRemote = (cwd, url) => (/github\.com/.test(url) ? Promise.resolve(null) : gitLsRemote(cwd, url));
const never: Lookup = async () => {
  throw new Error("not asked");
};
async function shipNow(h: H, taskId: string, setup: string) {
  const warning = (await h.app("GET", `/v1/tasks/${taskId}/ships`)).body.warning as { file: string }[];
  assert.equal((await h.app("POST", `/v1/tasks/${taskId}/ship`, { confirmed: warning.map((w) => w.file) })).status, 201);
  const claimed = (await h.runner("POST", "/v1/ships/claim")).body as { ship: Ship; run: ShipRun };
  const how = await runShip(new HubClient(h.url, RUNNER), claimed.ship, claimed.run, { lookup: never, lsRemote: offline, setupDir: setup });
  const ship = (await h.app("GET", `/v1/tasks/${taskId}/ships`)).body.ships.find((s: Ship) => s.id === claimed.ship.id) as Ship;
  return { how, note: ship.note ?? "" };
}

test("a push to a public repo is refused when a commit adds a passage from his copied setup: in a file, a commit message or a file name", async () => {
  const h = await startHub();
  try {
    const cases: [string, (r: ReturnType<typeof repo>) => void][] = [
      ["a file", (r) => (writeFileSync(join(r.dir, "ABOUT.md"), `About\n\n${NOTE.toLowerCase()}.\n`), r.git("add", "."), r.git("commit", "-qm", "About page"))],
      ["a commit message", (r) => (writeFileSync(join(r.dir, "x.txt"), "x\n"), r.git("add", "."), r.git("commit", "-qm", `Add x\n\n${NOTE}`))],
      ["a file name", (r) => (writeFileSync(join(r.dir, "the-gardener-keeps-three-beehives-behind-the-old-orchard.txt"), "x\n"), r.git("add", "."), r.git("commit", "-qm", "Add a file"))],
    ];
    for (const [what, make] of cases) {
      const r = repo();
      make(r);
      const task = await doneTask(h, r.dir);
      assert.equal((await h.app("PUT", "/v1/projects/kiln/ship", { steps: ["touch after.txt"], autoShip: false, privacyCheck: null })).status, 200);
      const s = await shipNow(h, task, setupDir());
      assert.equal(s.how, "refused", what);
      assert.match(s.note, /a passage from his own setup/, what);
      assert.ok(!/gardener|beehive|orchard/i.test(s.note), `${what}: the passage is never quoted`);
      assert.ok(!existsSync(join(r.dir, "after.txt")), what);
    }
    // The same kind of commit with nothing of his setup in it ships.
    const r = repo();
    writeFileSync(join(r.dir, "ABOUT.md"), "About\n\nA small kiln log for potters.\n");
    r.git("add", ".");
    r.git("commit", "-qm", "About page");
    const task = await doneTask(h, r.dir);
    const s = await shipNow(h, task, setupDir());
    assert.equal(s.how, "passed", s.note);
    assert.ok(existsSync(join(r.dir, "after.txt")));
  } finally {
    await h.stop();
  }
});

test("a push to a public repo is refused when his copied setup can't be read", async () => {
  const h = await startHub();
  try {
    const r = repo();
    writeFileSync(join(r.dir, "ABOUT.md"), "About\n\nA small kiln log for potters.\n");
    r.git("add", ".");
    r.git("commit", "-qm", "About page");
    const task = await doneTask(h, r.dir);
    assert.equal((await h.app("PUT", "/v1/projects/kiln/ship", { steps: ["touch after.txt"], autoShip: false, privacyCheck: null })).status, 200);
    const setup = setupDir();
    rmSync(join(setup, "imports", "notes.md"));
    const s = await shipNow(h, task, setup);
    assert.equal(s.how, "refused");
    assert.match(s.note, /his copied setup couldn't be read/);
    assert.ok(!existsSync(join(r.dir, "after.txt")));
  } finally {
    await h.stop();
  }
});
