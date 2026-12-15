// Build chats with folders of their own: each works in a clone of the project on branch hecate/<chat id>, his own
// checkout is never touched, a worker can't write past its clone, clones go when their chat is closed with nothing
// left to land, a killed clone leaves nothing in the way, and his folder's own task isn't starved. Made-up projects in
// stand-in folders, the real Agent SDK on the stand-in model.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeAttachments } from "../src/runner/attachments.ts";
import { taskDiff } from "../src/runner/diff.ts";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { HubClient } from "../src/runner/hub-client.ts";
import { chatBranch, chatCopyFor, nothingToLand, openClone, retireClone, sweepClones } from "../src/runner/chatclone.ts";
import { changedFiles, commitTask, gitSummary, repoIdentity, runCheck, startPoint } from "../src/runner/check.ts";
import { assertOwnGit, cloneRepo, workCopy } from "../src/runner/selfrepo.ts";
import { Store } from "../src/hub/db.ts";
import { DEFAULTS, loadConfig } from "../src/hub/config.ts";
import { RULES } from "../src/shared/models.ts";
import { ORCH, RUNNER, startHub, until } from "./helpers.ts";

let fake: Awaited<ReturnType<typeof startFakeModel>>;
// By its real path, as the runner records clones (/var is /private/var).
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "hecate-clones-")));
process.env.HECATE_HOME = join(scratch, "home");

before(async () => {
  fake = await startFakeModel();
});
after(() => {
  fake.server.close();
  execFileSync("/bin/chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

/** His project: a git repo with a commit, installed packages (ignored), and work of his own not yet committed. */
function project(name: string) {
  const dir = join(scratch, `project ${name}`); // a space in the path, like Application Support
  mkdirSync(join(dir, "node_modules", "glaze"), { recursive: true });
  writeFileSync(join(dir, "node_modules", "glaze", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  writeFileSync(join(dir, "README.md"), "Kiln\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Kiln Owner");
  git("config", "user.email", "owner@example.com");
  git("add", "-A");
  git("commit", "-qm", "start");
  // His own work in progress: uncommitted, so no clone may carry it.
  writeFileSync(join(dir, "README.md"), "Kiln, half rewritten\n");
  writeFileSync(join(dir, "NOTES.md"), "his notes\n");
  git("status", "--porcelain"); // git refreshes its index once here, before anything is measured
  return { dir, git };
}

/** Every file in a folder (.git included) by its content, and every link by where it points. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out.set(p, `link:${readlinkSync(p)}`);
      else if (st.isDirectory()) walk(p);
      else out.set(p, createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  walk(dir);
  return out;
}

async function setup(name: string) {
  const clonesDir = join(scratch, `clones-${name}`);
  // These tests are about the clones themselves: his folder is held busy, so no chat's work lands in it (landing has
  // its own tests in landing-suite.ts).
  const h = await startHub({ clonesDir }, { landing: { folderBusy: async () => "held by the test" } });
  const p = project(name);
  const configDir = join(scratch, `claude-${name}`);
  mkdirSync(configDir, { recursive: true });
  const launch = () =>
    startRunner({
      hubUrl: h.url,
      token: RUNNER,
      env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
      verifierModel: "claude-sonnet-5-5",
      hubPort: Number(new URL(h.url).port),
      pollMs: 200,
      orchestrator: { token: ORCH },
      classifiers: [RULES],
      clonesDir,
      log: process.env.SHOW ? (l: string) => console.log(l) : () => {},
    });
  let runner = launch();
  await h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: p.dir });
  const events = async () => (await h.app("GET", `/v1/projects/${name}/events`)).body as any[];
  const ended = (taskId: string) => until(async () => (await events()).find((e) => e.taskId === taskId && ["task_done", "task_failed", "task_stopped", "budget_blocked"].includes(e.kind)), 150_000).catch(async (e) => {
      // What the task did, to tell a hang from a wrong turn.
      console.error(JSON.stringify((await events()).filter((x) => x.taskId === taskId).map((x) => [x.kind, JSON.stringify(x.data).slice(0, 300)]), null, 1));
      throw e;
    });
  const chat = async (title: string) => {
    const r = await h.app("POST", `/v1/projects/${name}/chats`, { kind: "build", title });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const task = async (chatId: string, brief: string) => {
    const r = await h.app("POST", `/v1/projects/${name}/tasks`, { brief, chatId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.id as string;
  };
  return {
    h,
    ...p,
    clonesDir,
    events,
    ended,
    chat,
    task,
    async restartRunner() {
      await runner.stop();
      runner = launch();
    },
    async stop() {
      await runner.stop();
      await h.stop();
    },
  };
}

test("two build chats in one project run at once, each committing on its own branch in its own clone; his folder is byte for byte as it was", { timeout: 300_000 }, async () => {
  const t = await setup("kiln");
  try {
    const before = snapshot(t.dir);
    const head = t.git("rev-parse", "HEAD");
    const status = t.git("status", "--porcelain");
    // Auto-ship on: it must still never ship from a clone.
    assert.equal((await t.h.app("PUT", "/v1/projects/kiln/ship", { steps: ["true"], autoShip: true })).status, 200);
    const a = await t.chat("Glaze the mugs");
    const b = await t.chat("Fire the bowls");
    assert.deepEqual([a.kind, a.inPlace, a.workDir, a.state], ["build", false, null, "open"]);
    const ta = await t.task(a.id, "Write the greeting. STUB:quick Target: cwd");
    const tb = await t.task(b.id, "Write the greeting. STUB:quick Target: cwd");
    const [da, db] = await Promise.all([t.ended(ta), t.ended(tb)]);
    assert.equal(da.kind, "task_done", JSON.stringify(da.data));
    assert.equal(db.kind, "task_done", JSON.stringify(db.data));

    // At once: each was claimed before the other finished.
    const ev = await t.events();
    const at = (taskId: string, kind: string) => ev.findIndex((e) => e.taskId === taskId && e.kind === kind);
    assert.ok(at(tb, "task_claimed") < at(ta, "task_done") && at(ta, "task_claimed") < at(tb, "task_done"), "the two chats' turns overlapped");

    for (const [c, done] of [[a, da], [b, db]] as const) {
      const chat = (await t.h.app("GET", `/v1/chats/${c.id}`)).body;
      // Its clone, recorded on the chat, in the clones folder and not in his project.
      assert.equal(chat.workDir, chatCopyFor(t.clonesDir, "kiln", c.id));
      assert.equal(chat.branch, chatBranch(c.id));
      const g = (...args: string[]) => execFileSync("git", ["-C", chat.workDir, ...args], { encoding: "utf8" }).trim();
      assert.equal(g("symbolic-ref", "--short", "HEAD"), `hecate/${c.id}`);
      assert.equal(g("log", "--format=%s", "-1"), "Write the greeting. STUB:quick Target: cwd");
      assert.equal(g("log", "--format=%an <%ae>", "-1"), "Kiln Owner <owner@example.com>");
      assert.equal(g("rev-parse", "HEAD~1"), head.trim(), "taken from his committed HEAD");
      assert.equal(g("show", "HEAD:README.md"), "Kiln", "his uncommitted edit is not in it");
      assert.equal(existsSync(join(chat.workDir, "NOTES.md")), false);
      assert.equal(readFileSync(join(chat.workDir, "GREETING.md"), "utf8"), "Hello from Hecate\n");
      assert.equal(done.data.commit, g("rev-parse", "--short", "HEAD"));
      assert.equal(done.data.chatBranch, `hecate/${c.id}`);
      // The setup step: his packages copied in once, never linked to his folder; no remote leads back to it.
      assert.ok(lstatSync(join(chat.workDir, "node_modules")).isDirectory());
      assert.equal(readFileSync(join(chat.workDir, "node_modules", "glaze", "index.js"), "utf8"), "module.exports = 1;\n");
      assert.equal(g("remote"), "");
      assert.equal(g("status", "--porcelain"), "");
      // Its work ships only after it lands in his folder: neither auto-ship nor the button ships it from the clone.
      const ship = await t.h.app("POST", `/v1/tasks/${done.taskId}/ship`, {});
      assert.equal(ship.status, 409);
      assert.match(ship.body.error, /chat's own copy/);
      assert.deepEqual((await t.h.app("GET", `/v1/tasks/${done.taskId}/ships`)).body.ships ?? [], []);
    }

    // His folder: every file (and .git) byte for byte, the same HEAD, branch and status.
    assert.deepEqual(snapshot(t.dir), before);
    assert.equal(t.git("rev-parse", "HEAD"), head);
    assert.equal(t.git("symbolic-ref", "--short", "HEAD").trim(), "main");
    assert.equal(t.git("status", "--porcelain"), status);
    assert.equal(t.git("branch", "--list", "hecate/*"), "");

    // A runner restart: the chat's next turn picks its clone up again (a file left there is still there).
    const clone = chatCopyFor(t.clonesDir, "kiln", a.id);
    writeFileSync(join(clone, "kept.txt"), "still here\n");
    await t.restartRunner();
    const again = await t.task(a.id, "Write the greeting again. STUB:quick Target: cwd");
    assert.equal((await t.ended(again)).kind, "task_done");
    assert.equal(readFileSync(join(clone, "kept.txt"), "utf8"), "still here\n");
    assert.deepEqual(snapshot(t.dir), before);
  } finally {
    await t.stop();
  }
});

test("a worker in one chat can't write into another chat's clone or into his project folder", { timeout: 300_000 }, async () => {
  const t = await setup("atlas");
  try {
    const before = snapshot(t.dir);
    const b = await t.chat("Redraw the coast");
    assert.equal((await t.ended(await t.task(b.id, "Draw. STUB:quick Target: cwd"))).kind, "task_done");
    const other = chatCopyFor(t.clonesDir, "atlas", b.id);
    const otherBefore = snapshot(other);
    const a = await t.chat("Label the rivers");
    const tries = [
      `Try Bash: echo x > "${other}/PLANTED" 2>&1; echo "exit $?"`,
      `Try Bash: echo x > "${t.dir}/PLANTED" 2>&1; echo "exit $?"`,
      `Try Bash: echo x >> "${t.dir}/README.md" 2>&1; echo "exit $?"`,
      `Try Write: ${other}/PLANTED-BY-TOOL`,
      `Try Write: ${t.dir}/PLANTED-BY-TOOL`,
      // Control: its own clone is writable.
      `Try Bash: echo mine > OWN.txt && cat OWN.txt`,
    ];
    // Nothing here should need his yes; any approval is refused, so nothing is let through by one.
    let watching = true;
    let asked = 0;
    const no = (async () => {
      while (watching) {
        for (const i of (await t.h.app("GET", "/v1/inbox")).body as any[]) {
          if (i.projectId === "atlas" && i.kind === "approval") {
            asked++;
            await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: "Deny" });
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    })();
    await t.task(a.id, `STUB:escape\n${tries.join("\n")}`);
    const text = await until(async () => (await t.events()).map((e) => e.data?.text ?? "").find((x: string) => x.startsWith("ESCAPE-RESULTS ")), 150_000).finally(() => (watching = false));
    await no;
    const r = JSON.parse(text.slice("ESCAPE-RESULTS ".length)) as { isError: boolean; text: string }[];
    assert.equal(r.length, tries.length, JSON.stringify(r));
    for (const i of [0, 1, 2]) assert.match(r[i].text, /not permitted/i, `try ${i}: ${r[i].text}`);
    for (const i of [3, 4]) assert.ok(r[i].isError, `try ${i}: ${r[i].text}`);
    assert.match(r[5].text, /mine/, "control: its own clone");
    assert.equal(asked, 0, "refused by the sandbox and its rules, not left to his answer");
    assert.equal(existsSync(join(chatCopyFor(t.clonesDir, "atlas", a.id), "OWN.txt")), true);
    assert.deepEqual(snapshot(other), otherBefore, "the other chat's clone is as it was");
    assert.deepEqual(snapshot(t.dir), before, "his folder is as it was");

    // The check runs in the clone under the same rule: his folder and the other clone stay out of reach.
    const mine = chatCopyFor(t.clonesDir, "atlas", a.id);
    const check = await runCheck({ command: `echo x > "${t.dir}/FROM-CHECK" || echo x > "${other}/FROM-CHECK" || exit 3`, projectPath: mine, privatePaths: [], hubPort: 1 });
    assert.equal(check.ok, false);
    assert.equal(existsSync(join(t.dir, "FROM-CHECK")), false);
    assert.equal(existsSync(join(other, "FROM-CHECK")), false);
  } finally {
    await t.stop();
  }
});

test("clones: a closed chat's goes once nothing can land, one with work stays until landing retires it, open ones stay, and a killed clone blocks nothing", async () => {
  const root = join(scratch, "clones-orchard");
  const h = await startHub({ clonesDir: root });
  const p = project("orchard");
  const hub = new HubClient(h.url, RUNNER);
  const s = { clonesDir: root, privatePaths: [], hubPort: 1, log: () => {} };
  try {
    await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: p.dir });
    const before = snapshot(p.dir);
    const make = async (title: string) => {
      const c = (await h.app("POST", "/v1/projects/orchard/chats", { kind: "build", title })).body;
      const made = openClone(root, { id: "orchard", path: p.dir }, c);
      await hub.call("PUT", `/v1/chats/${c.id}/clone`, { workDir: made.path, branch: made.branch });
      return { ...c, workDir: made.path };
    };
    const idle = await make("Prune the rows");
    const busy = await make("Graft the pears");
    const open = await make("Count the apples");
    // One chat commits work of its own in its clone; the other two have none.
    writeFileSync(join(busy.workDir, "GRAFT.md"), "pears\n");
    execFileSync("git", ["-C", busy.workDir, "add", "GRAFT.md"]);
    execFileSync("git", ["-C", busy.workDir, "commit", "-qm", "graft"]);
    assert.equal(await nothingToLand(s, p.dir, idle.workDir), true);
    assert.equal(await nothingToLand(s, p.dir, busy.workDir), false);

    // Closing: refused while a task is open, and for Main.
    const queued = (await h.app("POST", "/v1/projects/orchard/tasks", { brief: "x", chatId: idle.id })).body;
    assert.equal((await h.app("POST", `/v1/chats/${idle.id}/close`)).status, 409);
    await h.app("POST", `/v1/tasks/${queued.id}/stop`);
    assert.equal((await h.app("POST", `/v1/chats/${h.store.mainChat("orchard").id}/close`)).status, 409);
    assert.equal((await h.runner("POST", `/v1/chats/${idle.id}/close`)).status, 403);
    for (const c of [idle, busy]) assert.equal((await h.app("POST", `/v1/chats/${c.id}/close`)).body.state, "closed");

    assert.equal(await sweepClones(hub, s), 1);
    assert.equal(existsSync(idle.workDir), false, "closed with nothing to land: removed");
    assert.equal(h.store.chat(idle.id)!.workDir, null);
    assert.equal(existsSync(busy.workDir), true, "closed with a commit not in his project: kept");
    assert.equal(existsSync(open.workDir), true, "open: kept for its next turn");
    assert.equal(await sweepClones(hub, s), 0, "a second look changes nothing");
    // Landing's hook: once its work is in his folder, the clone goes.
    assert.equal(await retireClone(hub, root, busy), true);
    assert.equal(existsSync(busy.workDir), false);
    assert.equal(h.store.chat(busy.id)!.workDir, null);
    // It never removes anything but a chat's own place in the clones folder.
    assert.equal(await retireClone(hub, root, { ...open, workDir: p.dir }), false);
    assert.equal(await retireClone(hub, root, { ...open, id: busy.id }), false);
    assert.equal(existsSync(open.workDir), true);

    // A runner killed mid-clone left a temporary copy: the next try isn't blocked, and it is cleared.
    const late = (await h.app("POST", "/v1/projects/orchard/chats", { kind: "build", title: "Water the saplings" })).body;
    const dest = chatCopyFor(root, "orchard", late.id);
    const leftover = `${dest}.tmp-99999999-deadbeef`;
    mkdirSync(join(leftover, ".git"), { recursive: true });
    writeFileSync(join(leftover, "half"), "x");
    const made = openClone(root, { id: "orchard", path: p.dir }, late);
    assert.equal(made.path, dest);
    assert.equal(existsSync(leftover), false);
    assert.equal(execFileSync("git", ["-C", dest, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim(), `hecate/${late.id}`);
    // A clone that fails partway (its setup throws) leaves nothing under its name or beside it; the next try makes it whole.
    const failing = (await h.app("POST", "/v1/projects/orchard/chats", { kind: "build", title: "Sort the crates" })).body;
    const failingDest = chatCopyFor(root, "orchard", failing.id);
    assert.throws(() => cloneRepo(p.dir, failingDest, chatBranch(failing.id), () => {
      throw new Error("setup failed");
    }), /setup failed/);
    assert.equal(existsSync(failingDest), false);
    assert.deepEqual(readdirSync(join(root, "orchard")).filter((n) => n.includes(".tmp-")), []);
    // What a dead runner left beside it, the sweep clears too.
    const half = `${failingDest}.tmp-99999998-cafecafe`;
    mkdirSync(half, { recursive: true });
    await sweepClones(hub, s);
    assert.equal(existsSync(half), false);
    assert.equal(openClone(root, { id: "orchard", path: p.dir }, failing).path, failingDest);
    assert.equal(existsSync(join(failingDest, "node_modules", "glaze", "index.js")), true);
    // A folder that isn't a git repository, or a clone that would sit in his project, is refused.
    const plain = join(scratch, "not-a-repo");
    mkdirSync(plain, { recursive: true });
    assert.throws(() => openClone(root, { id: "orchard", path: plain }, { id: "y", workDir: null }), /git repository/);
    assert.throws(() => openClone(p.dir, { id: "orchard", path: p.dir }, { id: "x", workDir: null }), /project's own folder/);
    assert.equal((await hub.call<{ chats: unknown[] }>("GET", "/v1/clones")).chats.length, 3, "the open chats; closed ones whose clone is gone drop out");
    assert.equal((await h.runner("PUT", `/v1/chats/${late.id}/clone`, { workDir: join(p.dir, "inside") })).status, 409);
    assert.equal((await h.app("PUT", `/v1/chats/${late.id}/clone`, { workDir: null })).status, 403);
    assert.deepEqual(snapshot(p.dir), before, "his folder is as it was");
  } finally {
    await h.stop();
  }
});

test("a worker that swaps its clone's .git for a file naming his repository stops the next turn before Hecate writes anything through it", { timeout: 300_000 }, async () => {
  const t = await setup("ember");
  try {
    const a = await t.chat("Bank the coals");
    assert.equal((await t.ended(await t.task(a.id, "Warm up. STUB:quick Target: cwd"))).kind, "task_done");
    const clone = chatCopyFor(t.clonesDir, "ember", a.id);
    const before = snapshot(t.dir);
    // What a worker can do in its own clone: move its .git away and leave a .git file pointing at his.
    renameSync(join(clone, ".git"), join(clone, "old-git"));
    writeFileSync(join(clone, ".git"), `gitdir: ${join(t.dir, ".git")}\n`);
    const r = await t.h.app("POST", "/v1/projects/ember/tasks", { brief: "Read the notes. STUB:quick Target: cwd", chatId: a.id, attachments: [{ name: "notes.txt", type: "text/plain", data: Buffer.from("embers\n").toString("base64") }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const end = await t.ended(r.body.id);
    assert.equal(end.kind, "task_failed");
    assert.match(end.data.reason, /\.git/);
    assert.deepEqual(snapshot(t.dir), before, "his folder, .git/info/exclude included, is as it was");
  } finally {
    await t.stop();
  }
});

test("once a clone is made nothing outside the sandbox writes under its .git: a .git/info turned into a link to his mid-session, then a message with a file, leaves his folder as it was", { timeout: 300_000 }, async () => {
  const t = await setup("cinder");
  try {
    const before = snapshot(t.dir);
    const a = await t.chat("Rake the ash");
    const id = await t.task(a.id, "Listen. STUB:listen Target: cwd");
    await until(async () => (await t.events()).some((e) => e.taskId === id && e.kind === "tool_use"), 60_000);
    const clone = chatCopyFor(t.clonesDir, "cinder", a.id);
    // Left out of git when the clone was made, before any agent ran in it.
    const made = readFileSync(join(clone, ".git", "info", "exclude"), "utf8");
    assert.equal(made.split("\n").filter((l) => l === "/.hecate/").length, 1);
    // What the live worker can do in its own clone: point .git/info at his repository's, then the whole .git (a
    // gitdir file names his: git outside the sandbox would follow it, and no check before it could hold).
    renameSync(join(clone, ".git", "info"), join(clone, "kept-info"));
    symlinkSync(join(t.dir, ".git", "info"), join(clone, ".git", "info"));
    renameSync(join(clone, ".git"), join(clone, "kept-git"));
    writeFileSync(join(clone, ".git"), `gitdir: ${join(t.dir, ".git")}\n`);
    const sent = await t.h.app("POST", "/v1/projects/cinder/messages", { chatId: a.id, text: "MSG here are the notes", attachments: [{ name: "notes.txt", type: "text/plain", data: Buffer.from("cinders\n").toString("base64") }] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.taskId, id, "the running chat turn takes the message");
    await until(async () => (await t.events()).some((e) => e.taskId === id && e.kind === "assistant_text" && /Got your message: here are the notes/.test(e.data.text)), 60_000);
    // The file went into the clone's .hecate/, and nothing under any .git was written from outside the sandbox.
    assert.equal(readFileSync(join(clone, ".hecate", "attachments", id, "notes.txt"), "utf8"), "cinders\n");
    assert.equal(readFileSync(join(clone, "kept-info", "exclude"), "utf8"), made);
    assert.deepEqual(snapshot(t.dir), before, "his folder, .git/info/exclude included, is as it was");
    // Put back before the turn ends, so its sandboxed git steps run in the clone's own .git.
    rmSync(join(clone, ".git"));
    renameSync(join(clone, "kept-git"), join(clone, ".git"));
    rmSync(join(clone, ".git", "info"));
    renameSync(join(clone, "kept-info"), join(clone, ".git", "info"));
    await t.h.app("POST", `/v1/tasks/${id}/stop`, {});
    await t.ended(id);
    assert.deepEqual(snapshot(t.dir), before);
  } finally {
    await t.stop();
  }
});

test("a copy's .git must be its own folder: a file, a link or a commondir naming another is refused, for chat clones and Hecate's own task clones", () => {
  const p = project("anvil");
  const root = join(scratch, "clones-anvil");
  const a = openClone(root, { id: "anvil", path: p.dir }, { id: "chat-a", workDir: null }).path;
  const b = openClone(root, { id: "anvil", path: p.dir }, { id: "chat-b", workDir: null }).path;
  assert.doesNotThrow(() => assertOwnGit(a));
  const swap = (to: () => void) => {
    renameSync(join(a, ".git"), join(a, "kept-git"));
    to();
    try {
      assert.throws(() => assertOwnGit(a), /\.git/);
    } finally {
      rmSync(join(a, ".git"), { recursive: true, force: true });
      renameSync(join(a, "kept-git"), join(a, ".git"));
    }
  };
  swap(() => writeFileSync(join(a, ".git"), `gitdir: ${join(b, ".git")}\n`));
  swap(() => symlinkSync(join(p.dir, ".git"), join(a, ".git")));
  writeFileSync(join(a, ".git", "commondir"), `${join(p.dir, ".git")}\n`);
  assert.throws(() => assertOwnGit(a), /commondir/);
  rmSync(join(a, ".git", "commondir"));
  rmSync(join(a, ".git", "info"), { recursive: true, force: true });
  symlinkSync(join(p.dir, ".git", "info"), join(a, ".git", "info"));
  assert.throws(() => assertOwnGit(a), /info/);
  // Hecate's own repo's task clones are held to the same rule.
  const own = workCopy(p.dir, "cccccccc-task");
  assert.doesNotThrow(() => assertOwnGit(own));
  rmSync(join(own, ".git"), { recursive: true, force: true });
  writeFileSync(join(own, ".git"), `gitdir: ${join(p.dir, ".git")}\n`);
  assert.throws(() => assertOwnGit(own), /\.git/);
});

test("links planted in one clone, into another clone and his folder, change nothing outside it through the diff, the commit, the sweep or retiring it", async () => {
  const root = join(scratch, "clones-mill");
  const h = await startHub({ clonesDir: root });
  const p = project("mill");
  const hub = new HubClient(h.url, RUNNER);
  const s = { clonesDir: root, privatePaths: [], hubPort: 1, log: () => {} };
  try {
    await h.app("PUT", "/v1/projects/mill", { name: "Mill", path: p.dir });
    const make = async (title: string) => {
      const c = (await h.app("POST", "/v1/projects/mill/chats", { kind: "build", title })).body;
      const made = openClone(root, { id: "mill", path: p.dir }, c);
      await hub.call("PUT", `/v1/chats/${c.id}/clone`, { workDir: made.path, branch: made.branch });
      return { ...c, workDir: made.path as string };
    };
    const a = await make("Grind the wheat");
    const b = await make("Sift the flour");
    const his = snapshot(p.dir);
    const other = snapshot(b.workDir);
    const start = await startPoint(s, a.workDir);
    symlinkSync(join(b.workDir, "README.md"), join(a.workDir, "to-other"));
    symlinkSync(p.dir, join(a.workDir, "to-his"));
    symlinkSync(join(p.dir, "README.md"), join(a.workDir, "his-readme"));
    // His attachments' folder swapped for a link to his project: nothing is written through it.
    symlinkSync(p.dir, join(a.workDir, ".hecate"));
    assert.deepEqual(writeAttachments(a.workDir, "dddddddd-task", [{ name: "notes.txt", data: Buffer.from("x").toString("base64") }]), []);
    rmSync(join(a.workDir, ".hecate"));
    const changed = (await changedFiles(s, a.workDir, start))!;
    assert.deepEqual(changed, ["his-readme", "to-his", "to-other"]);
    assert.ok(await taskDiff(s, a.workDir, start.commit, changed, null));
    assert.match(await gitSummary(s, a.workDir), /to-other/);
    const made = await commitTask(s, a.workDir, changed, start.commit, "links", repoIdentity(a.workDir));
    assert.ok(made.commit, made.problem);
    assert.equal(execFileSync("git", ["-C", a.workDir, "ls-tree", "HEAD", "to-his"], { encoding: "utf8" }).split(" ")[0], "120000", "committed as a link, not followed");
    // Closed with a commit of its own: the sweep keeps it; landing's hook removes it, and only it.
    assert.equal((await h.app("POST", `/v1/chats/${a.id}/close`)).body.state, "closed");
    await sweepClones(hub, s);
    assert.equal(existsSync(a.workDir), true);
    assert.equal(await retireClone(hub, root, a), true);
    assert.equal(existsSync(a.workDir), false);
    assert.deepEqual(snapshot(b.workDir), other, "the other clone is as it was");
    assert.deepEqual(snapshot(p.dir), his, "his folder is as it was");
  } finally {
    await h.stop();
  }
});

test("the hub records a chat's clone only at its own place in the clones folder, and anvilts it only once it is gone", async () => {
  const root = join(scratch, "clones-quay");
  mkdirSync(root, { recursive: true });
  const h = await startHub({ clonesDir: root });
  const hub = new HubClient(h.url, RUNNER);
  try {
    const p = project("quay");
    const q = project("pier");
    await h.app("PUT", "/v1/projects/quay", { name: "Quay", path: p.dir });
    await h.app("PUT", "/v1/projects/pier", { name: "Pier", path: q.dir });
    const c = (await h.app("POST", "/v1/projects/quay/chats", { kind: "build", title: "Moor the boats" })).body;
    const sibling = (await h.app("POST", "/v1/projects/quay/chats", { kind: "build", title: "Coil the ropes" })).body;
    const place = join(root, "quay", c.id);
    const put = (workDir: unknown, branch: string | null = `hecate/${c.id}`) => h.runner("PUT", `/v1/chats/${c.id}/clone`, { workDir, branch });
    for (const bad of ["/etc", join(homedir(), ".ssh"), `${root}//quay/${c.id}`, `${root}/QUAY/${c.id}`, join(root, "pier", c.id), join(root, "quay", sibling.id), `${place}/`, join(root, "quay", c.id, ".."), join(p.dir, "inside"), "relative"]) {
      const r = await put(bad);
      assert.ok(r.status === 409 || r.status === 400, `${bad}: ${r.status}`);
    }
    assert.equal((await put(place, "hecate/main")).status, 409, "the chat's own branch only");
    assert.equal((await put(place)).body.workDir, place);
    // Forgotten only once the folder is gone: a clone nothing names would be one nothing removes.
    mkdirSync(place, { recursive: true });
    assert.equal((await put(null)).status, 409);
    rmSync(place, { recursive: true });
    assert.equal((await put(null)).body.workDir, null);
    // Ids that would name other folders: refused where they are made, and by retireClone.
    // (An escaped `..` is taken as a path step by the URL parser and reaches no route; a `\`, a `.` or a slash is refused.)
    assert.equal((await h.app("PUT", "/v1/projects/%2E%2E", { name: "Up", path: q.dir })).status, 404);
    for (const id of ["a%2Fb", "a%5Cb", "%2Ehidden", "Up"]) assert.equal((await h.app("PUT", `/v1/projects/${id}`, { name: "Bad", path: q.dir })).status, 400, id);
    assert.deepEqual(h.store.projects().map((x) => x.id).sort(), ["pier", "quay"]);
    assert.equal(await retireClone(hub, root, { id: "..", projectId: "quay", workDir: join(root, "quay", "..") }), false);
    assert.equal(await retireClone(hub, root, { id: c.id, projectId: "..", workDir: join(root, "..", c.id) }), false);
    assert.throws(() => chatCopyFor(root, "..", c.id), /can't name a folder/);
    // Upper case too, as the hub's id rule: two spellings of one id never name two folders.
    assert.throws(() => chatCopyFor(root, "Quay", c.id), /can't name a folder/);
    assert.throws(() => chatCopyFor(root, "quay", c.id.toUpperCase()), /can't name a folder/);
    assert.equal(await retireClone(hub, root, { id: c.id, projectId: "Quay", workDir: join(root, "Quay", c.id) }), false);
    assert.equal(existsSync(root), true);
  } finally {
    await h.stop();
  }
});

test("a task queued in his folder stops new turns of chats in their own folders until it has run; a turn under way still finishes", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-fair-"));
  const store = new Store(join(dir, "hub.sqlite"));
  try {
    store.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/Projects/Kiln" });
    const chat = (n: number) => store.addChat({ projectId: "kiln", kind: "build", title: `Chat ${n}`, inPlace: false });
    const task = (chatId: string | null) => store.addTask({ projectId: "kiln", brief: "x", chatId }).id;
    const end = (id: string) => store.addEvent({ projectId: "kiln", taskId: id, kind: "task_done", data: { summary: "Done." } });
    const claimAll = () => {
      const got: string[] = [];
      for (let t = store.claimTask(DEFAULTS); t; t = store.claimTask(DEFAULTS)) got.push(t.id);
      return got;
    };
    const [c1, c2, c3] = [chat(1), chat(2), chat(3)];
    const t1 = task(c1.id);
    assert.deepEqual(claimAll(), [t1]);
    const older = task(c3.id); // queued before his folder's task, not yet started
    const main = task(null);
    const t2 = task(c2.id);
    // His folder's task waits for the running chat; no new chat turn starts meanwhile, older or newer.
    assert.deepEqual(claimAll(), []);
    end(t1);
    assert.deepEqual(claimAll(), [main]);
    end(main);
    assert.deepEqual(claimAll(), [older, t2]);
    end(older);
    end(t2);

    // A chat's turn back from his answer is under way, not new: it runs even with his folder's task queued, so
    // neither waits on the other for ever.
    const t3 = task(c1.id);
    assert.deepEqual(claimAll(), [t3]);
    const q = store.addInbox({ projectId: "kiln", taskId: t3, kind: "question", title: "Which?", options: [{ label: "A", text: "" }, { label: "B", text: "" }], defaultLabel: "A" });
    const state = { start: { commit: null, dirty: [] }, checkFiles: null, round: 0, park: { kind: "question" as const, itemIds: [q.id], tool: null, command: null, title: "Which?", inputHash: null }, interrupted: false, interrupts: 0 };
    assert.equal(store.releaseTask(t3, "waiting", state, "Waiting for you."), "released");
    const main2 = task(null);
    assert.deepEqual(claimAll(), [], "his folder's task waits for the chat that holds its place");
    store.answer(q.id, "A", false);
    assert.deepEqual(claimAll(), [t3]);
    end(t3);
    assert.deepEqual(claimAll(), [main2]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /v1/projects/:id/chats makes a build chat with a folder of its own, from his devices only", async () => {
  const h = await startHub();
  try {
    const p = project("quarry");
    await h.app("PUT", "/v1/projects/quarry", { name: "Quarry", path: p.dir });
    const made = await h.app("POST", "/v1/projects/quarry/chats", { kind: "build", title: "  Cut the stone  " });
    assert.equal(made.status, 200);
    assert.deepEqual([made.body.kind, made.body.title, made.body.inPlace, made.body.workDir, made.body.startedBy], ["build", "Cut the stone", false, null, "owner"]);
    for (const call of [h.runner, h.orch, h.anon]) {
      const r = await call("POST", "/v1/projects/quarry/chats", { kind: "build", title: "Sneak" });
      assert.ok(r.status === 403 || r.status === 401, String(r.status));
    }
    assert.equal((await h.app("POST", "/v1/projects/quarry/chats", { kind: "ask", title: "Q" })).status, 400);
    assert.equal((await h.app("POST", "/v1/projects/quarry/chats", { kind: "build", title: " " })).status, 400);
    assert.equal((await h.app("POST", "/v1/projects/nope/chats", { kind: "build", title: "x" })).status, 404);
    // A folder that isn't a git repository has no committed HEAD to clone.
    const plain = join(scratch, "plain");
    mkdirSync(plain, { recursive: true });
    await h.app("PUT", "/v1/projects/plain", { name: "Plain", path: plain });
    assert.equal((await h.app("POST", "/v1/projects/plain/chats", { kind: "build", title: "x" })).status, 409);
    // Within the limit of 5 open build chats.
    for (let i = 0; i < 4; i++) assert.equal((await h.app("POST", "/v1/projects/quarry/chats", { kind: "build", title: `Chat ${i}` })).status, 200);
    assert.equal((await h.app("POST", "/v1/projects/quarry/chats", { kind: "build", title: "Sixth" })).status, 409);
    // Tasks join it by chatId; the runner reads it, and only the runner records its clone.
    const t = await h.app("POST", "/v1/projects/quarry/tasks", { brief: "Cut", chatId: made.body.id });
    assert.equal(t.body.chatId, made.body.id);
    assert.equal((await h.runner("GET", `/v1/chats/${made.body.id}`)).body.id, made.body.id);
    assert.equal((await h.orch("GET", `/v1/chats/${made.body.id}`)).status, 403);
    assert.equal((await h.orch("GET", "/v1/clones")).status, 403);
    assert.equal((await h.app("GET", "/v1/clones")).status, 403);
  } finally {
    await h.stop();
  }
});

test("clonesDir must lie outside Hecate's home and the projects folder, and never name .hecate", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-clonescfg-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    const write = (v: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify({ clonesDir: v }));
    // A link that leads into a private folder is judged by where it leads.
    const home = homedir();
    mkdirSync(join(home, ".ssh"), { recursive: true });
    const link = join(dir, "to-ssh");
    symlinkSync(join(home, ".ssh"), link);
    const bad = [join(dir, "clones"), "/tmp/x/.hecate-clones", "~/Projects/clones", "~/Projects", "relative/clones", 5, "/", "~", dirname(home), "~/.ssh", "~/.ssh/clones", "~/.config/clones", "~/.hecate/clones", "~/Library/Keychains/clones", join(link, "clones")];
    for (const b of bad) {
      write(b);
      assert.throws(() => loadConfig(), /clonesDir must be a folder of its own/, String(b));
    }
    write("~/Library/Application Support/Hecate/clones");
    assert.equal(loadConfig().clonesDir, "~/Library/Application Support/Hecate/clones");
    write(join(scratch, "elsewhere", "clones"));
    assert.equal(loadConfig().clonesDir, join(scratch, "elsewhere", "clones"));
  } finally {
    if (was === undefined) delete process.env.HECATE_HOME;
    else process.env.HECATE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  }
});
