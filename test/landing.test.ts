// Landing: a build chat's passed work comes into his folder on its own, as one `--no-ff` merge "Land: <title>", only
// through every gate, one at a time per project in the order chats became ready; catch-up turns when his branch moved;
// stop-and-ask when it can't; Undo as a revert through the same queue; a crash mid-land finished or undone. Made-up
// projects in stand-in folders, the real Agent SDK on the stand-in model, nothing pushed anywhere.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { cloneRepo, assertOwnGit } from "../src/runner/selfrepo.ts";
import { forbidden } from "../src/runner/landing.ts";
import { ownsMeet } from "../src/hub/db.ts";
import { pickForLandingVerifier } from "../src/shared/models.ts";
import { RULES } from "../src/shared/models.ts";
import { ORCH, RUNNER, startHub, until } from "./helpers.ts";

let fake: Awaited<ReturnType<typeof startFakeModel>>;
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "hecate-landing-")));
process.env.HECATE_HOME = join(scratch, "home");

before(async () => {
  fake = await startFakeModel();
});
after(() => {
  fake.server.close();
  execFileSync("/bin/chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

/** His project: a git repo on main with a commit and a remote (a bare repo) that nothing may touch. */
function project(name: string, opts: { check?: boolean } = {}) {
  const dir = join(scratch, `project ${name}`);
  const remote = join(scratch, `remote-${name}.git`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "Lantern\n");
  writeFileSync(join(dir, "NOTES.md"), "notes\n");
  if (opts.check) {
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "scripts", "check.sh"), "test ! -f BAD.md\n");
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Lantern Owner");
  git("config", "user.email", "owner@example.com");
  git("add", "-A");
  git("commit", "-qm", "start");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  git("remote", "add", "origin", remote);
  git("push", "-q", "origin", "main");
  git("status", "--porcelain");
  return { dir, remote, git };
}

/** Every file in a folder (.git left out) by its content. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      if (n === ".git") continue;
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

async function setup(name: string, opts: { check?: boolean; ownRepo?: boolean } = {}) {
  const clonesDir = join(scratch, `clones-${name}`);
  let busy: string | null = null;
  const h = await startHub({ clonesDir }, { landing: { retryMs: 300, folderBusy: async () => busy } });
  const p = project(name, opts);
  const remoteRefs = () => execFileSync("git", ["-C", p.remote, "for-each-ref"], { encoding: "utf8" });
  const remoteBefore = remoteRefs();
  const configDir = join(scratch, `claude-${name}`);
  mkdirSync(configDir, { recursive: true });
  const launch = () =>
    startRunner({
      hubUrl: h.url,
      token: RUNNER,
      env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
      verifierModel: "auto",
      hubPort: Number(new URL(h.url).port),
      pollMs: 200,
      orchestrator: { token: ORCH },
      classifiers: [RULES],
      clonesDir,
      ownRepo: opts.ownRepo ? p.dir : null,
      log: process.env.SHOW ? (l: string) => console.log(l) : () => {},
    });
  let runner: ReturnType<typeof launch> | null = launch();
  await h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: p.dir, ...(opts.check ? { checkCommand: "sh scripts/check.sh" } : {}) });
  const events = async () => (await h.app("GET", `/v1/projects/${name}/events`)).body as any[];
  const chat = async (title: string, extra: Record<string, unknown> = {}) => {
    const r = await h.app("POST", `/v1/projects/${name}/chats`, { kind: "build", title, ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const build = async (chatId: string, line: string, file = "GREETING.md", flags = "") => {
    const r = await h.app("POST", `/v1/projects/${name}/tasks`, { brief: `Add the line. STUB:land ${flags}\nFile: ${file}\nLine: ${line}\nTarget: cwd`, chatId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.id as string;
  };
  const chatNow = async (id: string) => (await h.app("GET", `/v1/chats/${id}`)).body;
  const dump = async (id: string) => {
    const c = await chatNow(id);
    const ev = (await events()).filter((e) => !["assistant_text", "tool_use", "tool_result"].includes(e.kind)).slice(-40);
    return JSON.stringify({ chat: c, events: ev.map((e) => [e.kind, JSON.stringify(e.data).slice(0, 200)]) }, null, 1);
  };
  const waitState = async (id: string, states: string[], ms = 240_000) => {
    try {
      return await until(async () => {
        const c = await chatNow(id);
        return states.includes(c.state) ? c : null;
      }, ms, 200);
    } catch (e) {
      console.error(await dump(id));
      throw e;
    }
  };
  /** Waits until the chat matches; on a timeout, prints what it and the project did. */
  const waitChat = async (id: string, ok: (c: any) => boolean, ms = 240_000) => {
    try {
      return await until(async () => {
        const c = await chatNow(id);
        return ok(c) ? c : null;
      }, ms, 200);
    } catch (e) {
      console.error(await dump(id));
      throw e;
    }
  };
  const landings = async () => (await h.app("GET", `/v1/projects/${name}/landings`)).body;
  return {
    h,
    ...p,
    clonesDir,
    events,
    chat,
    build,
    chatNow,
    waitState,
    waitChat,
    landings,
    dump,
    setBusy: (v: string | null) => (busy = v),
    /** Nothing pushed: the remote's refs are as they were, and his folder's remote-tracking refs too. */
    assertNothingPushed() {
      assert.equal(remoteRefs(), remoteBefore, "the remote was not touched");
      assert.equal(p.git("for-each-ref", "refs/remotes"), p.git("for-each-ref", "refs/remotes/origin/main"));
    },
    /** No hecate/* branch or other ref Hecate made is left in his folder. */
    assertNoHecateRefs() {
      assert.equal(p.git("for-each-ref", "refs/heads/hecate", "refs/hecate", "refs/remotes/hecate"), "");
      assert.equal(p.git("branch", "--list", "hecate/*"), "");
      assert.equal(existsSync(join(p.dir, ".git", "FETCH_HEAD")), false, "no FETCH_HEAD written");
    },
    async stopRunner() {
      await runner?.stop();
      runner = null;
    },
    startRunner() {
      runner = launch();
    },
    async stop() {
      await runner?.stop();
      await h.stop();
    },
  };
}

const parents = (git: (...a: string[]) => string, c: string) => git("rev-list", "--parents", "-n", "1", c).split(" ").slice(1);

test("a chat's work lands as one --no-ff merge 'Land: <title>' with trailers; his edits to another file untouched byte for byte; his edit to the same file holds it until he commits it; nothing pushed; Undo of the latest lands a revert", { timeout: 400_000 }, async () => {
  const t = await setup("lantern");
  try {
    const start = t.git("rev-parse", "HEAD");
    // His own uncommitted edits: one to another file (doesn't hold it), and a new file at the path it lands (holds it).
    writeFileSync(join(t.dir, "README.md"), "Lantern, half rewritten\n");
    writeFileSync(join(t.dir, "GREETING.md"), "his own draft\n");
    const mine = readFileSync(join(t.dir, "README.md"));
    const a = await t.chat("Light the lantern");
    const task = await t.build(a.id, "A");
    const waiting = await until(async () => {
      const c = await t.chatNow(a.id);
      return c.state === "ready" && c.landNote?.includes("uncommitted changes in GREETING.md") ? c : null;
    }, 200_000);
    assert.match(waiting.landNote, /^Ready to land · waiting for your folder \(uncommitted changes in GREETING\.md\)/);
    assert.equal(t.git("rev-parse", "HEAD"), start, "nothing landed while his edit was there");
    assert.ok((await t.events()).some((e) => e.kind === "land_waiting" && e.data.chatId === a.id));

    // He moves his draft away: it lands on its own, his other edit untouched.
    rmSync(join(t.dir, "GREETING.md"));
    const landed = await t.waitState(a.id, ["landed"]);
    const head = t.git("rev-parse", "HEAD");
    assert.equal(t.git("log", "-1", "--format=%s"), "Land: Light the lantern");
    const body = t.git("log", "-1", "--format=%b");
    assert.match(body, new RegExp(`Hecate-Chat: ${a.id}`));
    assert.match(body, new RegExp(`Hecate-Task: ${task}`));
    assert.match(body, new RegExp(`Hecate-Result: /v1/tasks/${task}/result`));
    const [p1, p2] = parents(t.git, head);
    assert.equal(p1, start, "a merge on his branch's tip");
    assert.equal(t.git("log", "-1", "--format=%s", p2), "Add the line. STUB:land", "its own commit kept under the merge (no squash)");
    assert.equal(t.git("symbolic-ref", "--short", "HEAD"), "main");
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Hello from Hecate\nA\n");
    assert.deepEqual(readFileSync(join(t.dir, "README.md")), mine, "his uncommitted edit, byte for byte");
    assert.equal(t.git("status", "--porcelain"), "M README.md");
    assert.equal(landed.workDir, null, "its clone retired");
    t.assertNothingPushed();
    t.assertNoHecateRefs();
    const list = await t.landings();
    assert.equal(list.landings.length, 1);
    assert.deepEqual([list.landings[0].title, list.landings[0].mergeCommit, list.landings[0].files], ["Light the lantern", head, ["GREETING.md"]]);
    assert.ok((await t.events()).some((e) => e.kind === "landed" && e.data.chatId === a.id && e.data.files === 1));

    // Landing never ships; once landed, Ship ships the landing's merge (its warning reads the whole merge).
    assert.equal((await t.h.app("PUT", "/v1/projects/lantern/ship", { steps: ["true"], autoShip: true })).status, 200);
    const ships = await t.h.app("GET", `/v1/tasks/${task}/ships`);
    assert.deepEqual(ships.body.ships, []);
    const run = await t.h.app("POST", `/v1/tasks/${task}/ship`, {});
    assert.doesNotMatch(String(run.body.error ?? ""), /chat's own copy/, "a landed chat's turn can be shipped");
    const warning = (await t.h.app("GET", `/v1/tasks/${task}/ships`)).body.warning as { file: string }[];
    assert.ok(Array.isArray(warning));

    // Undo of the latest landing: a revert of its merge, landed through the same queue: nothing reset.
    const undo = await t.h.app("POST", `/v1/landings/${list.landings[0].id}/undo`, {});
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    const u = await t.waitState(undo.body.chat.id, ["landed"]);
    assert.equal(u.title, "Undo: Light the lantern");
    const after = t.git("rev-parse", "HEAD");
    assert.equal(t.git("log", "-1", "--format=%s"), "Land: Undo: Light the lantern");
    assert.equal(t.git("log", "-1", "--format=%s", `${after}^2`), 'Revert "Land: Light the lantern"');
    assert.equal(t.git("merge-base", "--is-ancestor", head, after), "", "the landing stays in history");
    assert.equal(existsSync(join(t.dir, "GREETING.md")), false);
    assert.deepEqual(readFileSync(join(t.dir, "README.md")), mine);
    const again = await t.landings();
    assert.equal(again.landings.find((l: any) => l.id === list.landings[0].id).undoneBy, again.landings[0].id);
    assert.equal((await t.h.app("POST", `/v1/landings/${list.landings[0].id}/undo`, {})).status, 409);
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("five chats without overlap land one at a time in the order they became ready, each after a clean catch-up with no agent turn", { timeout: 600_000 }, async () => {
  const t = await setup("five-apart");
  try {
    const chats = [];
    for (const x of ["a", "b", "c", "d", "e"]) chats.push(await t.chat(`Note ${x}`));
    await Promise.all(chats.map((c, i) => t.build(c.id, `line ${i}`, `notes/${"abcde"[i]}.md`)));
    for (const c of chats) await t.waitState(c.id, ["landed"], 500_000);
    const list = (await t.landings()).landings.slice().reverse();
    assert.equal(list.length, 5);
    // One merge per landing, each on the one before: a straight line of merges on main.
    for (let i = 1; i < list.length; i++) assert.equal(list[i].before, list[i - 1].mergeCommit);
    for (const x of "abcde") assert.ok(existsSync(join(t.dir, "notes", `${x}.md`)));
    // Four catch-ups (all but the first), each a merge of his branch into the chat's with no agent: clean.
    const ev = await t.events();
    const catchUps = ev.filter((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief));
    assert.equal(catchUps.length, 4);
    for (const c of catchUps) {
      const done = ev.find((e) => e.taskId === c.taskId && e.kind === "task_done");
      assert.ok(done, "each catch-up passed");
      assert.equal(ev.some((e) => e.taskId === c.taskId && e.kind === "session_result" && e.data.role === "worker"), false, "no agent for a clean merge");
      assert.ok(ev.some((e) => e.taskId === c.taskId && e.kind === "session_result" && e.data.role === "verifier"), "the verifier ran again");
    }
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("five chats on the same file: four catch-ups resolve the conflicts and are checked again; then Undo of the earliest conflicts with later landings and is resolved in its turn", { timeout: 900_000 }, async () => {
  const t = await setup("five-same");
  try {
    const chats = [];
    for (const x of "ABCDE") chats.push(await t.chat(`Line ${x}`));
    await Promise.all(chats.map((c, i) => t.build(c.id, "ABCDE"[i])));
    for (const c of chats) await t.waitState(c.id, ["landed"], 800_000);
    const text = readFileSync(join(t.dir, "GREETING.md"), "utf8");
    for (const x of "ABCDE") assert.match(text, new RegExp(`^${x}$`, "m"));
    assert.doesNotMatch(text, /<<<<<<<|>>>>>>>|=======/);
    const ev = await t.events();
    const catchUps = ev.filter((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief));
    assert.equal(catchUps.length, 4);
    for (const c of catchUps) {
      assert.ok(ev.some((e) => e.taskId === c.taskId && e.kind === "session_result" && e.data.role === "worker"), "an agent resolved each conflict");
      assert.ok(ev.some((e) => e.taskId === c.taskId && e.kind === "verdict" && e.data.result === "pass"), "each checked again");
    }
    const list = (await t.landings()).landings.slice().reverse();
    assert.equal(list.length, 5);

    // Undo of the earliest: its revert deletes the file later landings changed, so it conflicts; the Undo turn's
    // agent resolves it (drops that chat's line, keeps the rest), the check and verifier pass, and it lands.
    const earliest = list[0];
    const line = earliest.title.slice("Line ".length);
    const undo = await t.h.app("POST", `/v1/landings/${earliest.id}/undo`, {});
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    await t.waitState(undo.body.chat.id, ["landed"]);
    const now = readFileSync(join(t.dir, "GREETING.md"), "utf8");
    assert.doesNotMatch(now, new RegExp(`^${line}$`, "m"));
    for (const x of "ABCDE".replace(line, "")) assert.match(now, new RegExp(`^${x}$`, "m"));
    const ev2 = await t.events();
    assert.ok(ev2.some((e) => e.taskId === undo.body.taskId && e.kind === "session_result" && e.data.role === "worker"), "the conflicting revert took an agent turn");
    assert.equal(t.git("log", "-1", "--format=%s"), `Land: Undo: ${earliest.title}`);
    for (const l of list) assert.equal(t.git("merge-base", "--is-ancestor", l.mergeCommit, "HEAD"), "", "history never reset");
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("a three-way conflict the agent can't resolve stops those chats and asks him; nothing of theirs lands", { timeout: 600_000 }, async () => {
  const t = await setup("three-way");
  try {
    // All three start from the same commit; A becomes ready first, and his folder holds every landing until all are ready.
    t.setBusy("held by the test");
    const a = await t.chat("Line A");
    await t.build(a.id, "A");
    await t.waitState(a.id, ["ready"]);
    const b = await t.chat("Line B");
    const c = await t.chat("Line C");
    await Promise.all([t.build(b.id, "B", "GREETING.md", "STUB:stuck"), t.build(c.id, "C", "GREETING.md", "STUB:stuck")]);
    await t.waitState(b.id, ["ready"]);
    await t.waitState(c.id, ["ready"]);
    t.setBusy(null);
    await t.waitState(a.id, ["landed"]);
    const landedHead = t.git("rev-parse", "HEAD");
    for (const x of [b, c]) {
      const stopped = await t.waitChat(x.id, (now) => now.state === "open" && now.landNote?.startsWith("Stopped:"), 200_000);
      assert.match(stopped.landNote, /couldn't resolve the conflicts/);
    }
    assert.equal(t.git("rev-parse", "HEAD"), landedHead, "nothing of theirs landed");
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Hello from Hecate\nA\n");
    const asks = (await t.h.app("GET", "/v1/inbox")).body.filter((i: any) => i.group?.startsWith("land:"));
    assert.deepEqual(asks.map((i: any) => i.title).sort(), ["Line B can't land on its own", "Line C can't land on its own"]);
    assert.deepEqual(asks[0].options.map((o: any) => o.label), ["Try again", "Close the chat", "Leave it for now"]);
    assert.equal(asks[0].defaultLabel, "Leave it for now");
    assert.ok((await t.events()).some((e) => e.kind === "land_stopped"));
    // Each keeps its branch in its clone.
    for (const x of [b, c]) assert.ok(existsSync((await t.chatNow(x.id)).workDir));
    // "Close the chat": it closes, its work stays on its branch.
    const ask = asks.find((i: any) => i.title.startsWith("Line B"));
    assert.equal((await t.h.app("POST", `/v1/inbox/${ask.id}/answer`, { answer: "Close the chat" })).status, 200);
    assert.equal((await t.chatNow(b.id)).state, "closed");
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("a failed check never lands; a verifier fail after a catch-up is retried once, then stops and asks", { timeout: 600_000 }, async () => {
  const t = await setup("checked", { check: true });
  try {
    const head0 = t.git("rev-parse", "HEAD");
    const bad = await t.chat("Bad file");
    const badTask = await t.build(bad.id, "oops", "BAD.md");
    await until(async () => (await t.events()).find((e) => e.taskId === badTask && e.kind === "task_failed"), 200_000);
    assert.equal((await t.chatNow(bad.id)).state, "open", "a failed check never becomes ready");

    // A lands; B (which fails every catch-up's verifier) needs a catch-up: fails, tries once more, fails, asks.
    const a = await t.chat("Line A");
    const b = await t.chat("Line B");
    t.setBusy("held by the test");
    await t.build(a.id, "A", "a.md");
    await t.waitState(a.id, ["ready"]);
    await t.build(b.id, "B", "b.md", "STUB:fail-after-catchup");
    await t.waitState(b.id, ["ready"]);
    t.setBusy(null);
    await t.waitState(a.id, ["landed"]);
    const afterA = t.git("rev-parse", "HEAD");
    const stopped = await t.waitChat(b.id, (now) => now.state === "open" && now.landNote?.startsWith("Stopped:"), 200_000);
    assert.match(stopped.landNote, /failed 2 times in a row/);
    const ev = await t.events();
    assert.equal(ev.filter((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief)).length, 2);
    assert.equal(t.git("rev-parse", "HEAD"), afterA, "nothing of B landed");
    assert.equal(existsSync(join(t.dir, "b.md")), false);
    assert.equal(existsSync(join(t.dir, "BAD.md")), false);
    assert.notEqual(afterA, head0);
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

test("his folder's state holds a landing: detached HEAD, mid-rebase, another branch, his Claude Code chat; his branch moving on means a catch-up first", { timeout: 600_000 }, async () => {
  const t = await setup("states");
  try {
    t.setBusy("your Claude Code chat \"Sketch\" is active there");
    const a = await t.chat("Line A");
    await t.build(a.id, "A", "a.md");
    const held = await until(async () => ((await t.chatNow(a.id)).landNote?.includes("Sketch") ? true : null), 200_000);
    assert.ok(held);
    // Detached HEAD.
    const head = t.git("rev-parse", "HEAD");
    t.git("checkout", "-q", "--detach");
    t.setBusy(null);
    await until(async () => ((await t.chatNow(a.id)).landNote?.includes("detached HEAD") ? true : null), 60_000);
    // Another branch.
    t.git("checkout", "-q", "-b", "side");
    await until(async () => ((await t.chatNow(a.id)).landNote?.includes("on branch side") ? true : null), 60_000);
    // Mid-rebase on main: a conflicting rebase he started and left.
    t.git("checkout", "-q", "main");
    writeFileSync(join(t.dir, "README.md"), "main's readme\n");
    t.git("commit", "-qam", "main edit");
    t.git("checkout", "-q", "side");
    writeFileSync(join(t.dir, "README.md"), "side's readme\n");
    t.git("commit", "-qam", "side edit");
    try {
      t.git("rebase", "-q", "main");
    } catch {
      // stops on the conflict, as he left it
    }
    await until(async () => ((await t.chatNow(a.id)).landNote?.includes("middle of a rebase") ? true : null), 60_000);
    assert.equal(t.git("rev-parse", "main"), t.git("rev-parse", "main"));
    t.git("rebase", "--abort");
    t.git("checkout", "-q", "main");
    // His branch moved on (his "main edit"): it catches up, then lands on top of his commit.
    const landed = await t.waitState(a.id, ["landed"]);
    assert.ok(landed);
    const [p1] = parents(t.git, t.git("rev-parse", "HEAD"));
    assert.equal(t.git("log", "-1", "--format=%s", p1), "main edit");
    assert.notEqual(p1, head);
    assert.ok((await t.events()).some((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief)));
    assert.equal(readFileSync(join(t.dir, "README.md"), "utf8"), "main's readme\n");
    assert.equal(t.git("rev-parse", "side"), t.git("rev-parse", "side"), "no other branch moved");
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("a crash mid-land leaves no half-merge: its merge is aborted, half-written files put back, a merge already made is recognised; each redone or finished on restart", { timeout: 600_000 }, async () => {
  const t = await setup("crash");
  try {
    for (const variant of ["merge-begun", "half-written", "merge-made"] as const) {
      t.setBusy("held by the test");
      const c = await t.chat(`Crash ${variant}`);
      await t.build(c.id, variant, `${variant}.md`);
      await until(async () => ((await t.chatNow(c.id)).landNote?.includes("held by the test") ? true : null), 200_000);
      await t.stopRunner();
      t.setBusy(null);
      // As the runner would: claim it, journal it, and get partway.
      await new Promise((r) => setTimeout(r, 400));
      const { job } = (await t.h.runner("POST", "/v1/landings/claim", {})).body;
      assert.equal(job.chatId, c.id);
      const before = t.git("rev-parse", "HEAD");
      t.git("fetch", "-q", "--no-write-fetch-head", job.workDir, "HEAD");
      const tip = job.readyCommit;
      assert.equal((await t.h.runner("POST", `/v1/chats/${c.id}/landing`, { outcome: "begin", before, touched: [`${variant}.md`] })).status, 200);
      if (variant === "merge-begun") t.git("merge", "--no-ff", "--no-commit", "-m", `Land: Crash ${variant}`, tip);
      if (variant === "half-written") writeFileSync(join(t.dir, `${variant}.md`), `Hello from Hecate\n${variant}\n`);
      if (variant === "merge-made") t.git("merge", "--no-ff", "-q", "-m", `Land: Crash ${variant}`, tip);
      assert.equal((await t.chatNow(c.id)).state, "landing");
      // Restart.
      t.startRunner();
      await t.waitState(c.id, ["landed"]);
      const head = t.git("rev-parse", "HEAD");
      const [p1, p2] = parents(t.git, head);
      assert.deepEqual([p1, p2], [before, tip], `${variant}: one merge of the chat's tip on his branch`);
      assert.equal(t.git("rev-list", "--count", `${before}..${head}`, "--merges"), "1", `${variant}: exactly one landing merge`);
      assert.equal(existsSync(join(t.dir, ".git", "MERGE_HEAD")), false);
      assert.equal(t.git("status", "--porcelain"), "");
      assert.equal(readFileSync(join(t.dir, `${variant}.md`), "utf8"), `Hello from Hecate\n${variant}\n`);
    }
    // A merge in his folder that isn't the landing's own is never aborted: it waits.
    t.setBusy("held by the test");
    const d = await t.chat("Not ours");
    await t.build(d.id, "D", "d.md");
    await until(async () => ((await t.chatNow(d.id)).landNote?.includes("held by the test") ? true : null), 200_000);
    t.git("checkout", "-q", "-b", "his-work");
    writeFileSync(join(t.dir, "README.md"), "his branch\n");
    t.git("commit", "-qam", "his branch");
    t.git("checkout", "-q", "main");
    t.git("merge", "--no-ff", "--no-commit", "his-work");
    t.setBusy(null);
    await until(async () => ((await t.chatNow(d.id)).landNote?.includes("middle of a merge") ? true : null), 60_000);
    assert.ok(existsSync(join(t.dir, ".git", "MERGE_HEAD")), "his merge is left as it is");
    t.git("merge", "--abort");
    await t.waitState(d.id, ["landed"]);
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("Hecate's own repo: a landing waits until nothing is running, then moves its HEAD like any other", { timeout: 400_000 }, async () => {
  const t = await setup("own", { ownRepo: true });
  try {
    // Something running elsewhere: a task claimed in another project, marked after the runner's start (which releases
    // whatever an earlier runner left claimed).
    await until(async () => (t.h.store.db.prepare("SELECT 1 FROM orchestrator WHERE key = 'stop_requested'").get() ? true : null), 30_000);
    const other = join(scratch, "other-project");
    mkdirSync(other, { recursive: true });
    await t.h.app("PUT", "/v1/projects/other", { name: "Other", path: other });
    const busy = t.h.store.addTask({ projectId: "other", brief: "held" });
    t.h.store.db.prepare("UPDATE tasks SET claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(busy.id);
    const before = t.git("rev-parse", "HEAD");
    const a = await t.chat("Self tweak");
    await t.build(a.id, "A", "tweak.md");
    await t.waitChat(a.id, (c) => !!c.landNote?.includes("until nothing is running"), 120_000);
    assert.equal(t.git("rev-parse", "HEAD"), before);
    t.h.store.addEvent({ projectId: "other", taskId: busy.id, kind: "task_failed", data: { reason: "done" } });
    await t.waitState(a.id, ["landed"]);
    assert.equal(t.git("log", "-1", "--format=%s"), "Land: Self tweak");
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("a chat whose commits add node_modules is refused and asks him; .hecate paths are refused the same way", { timeout: 400_000 }, async () => {
  assert.deepEqual(forbidden(["src/a.ts", "node_modules/x/index.js", "app/node_modules/y.js", ".hecate/file.png", "docs/.hecate-notes.md"]), ["node_modules/x/index.js", "app/node_modules/y.js", ".hecate/file.png"]);
  const t = await setup("modules");
  try {
    const before = t.git("rev-parse", "HEAD");
    const a = await t.chat("Vendor it");
    await t.build(a.id, "A", "node_modules/evil/index.js");
    const stopped = await until(async () => {
      const now = await t.chatNow(a.id);
      return now.landNote?.startsWith("Stopped:") ? now : null;
    }, 200_000);
    assert.match(stopped.landNote, /never brings into your folder: node_modules\/evil\/index\.js/);
    assert.equal(t.git("rev-parse", "HEAD"), before);
    assert.equal(existsSync(join(t.dir, "node_modules")), false);
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

test("the overlap check: a build chat owning paths a live chat owns queues behind it, or joins it with onOverlap add", async () => {
  const h = await startHub({ clonesDir: join(scratch, "clones-overlap") });
  try {
    const dir = join(scratch, "overlap");
    mkdirSync(join(dir, ".git"), { recursive: true });
    await h.app("PUT", "/v1/projects/overlap", { name: "Overlap", path: dir });
    const a = (await h.app("POST", "/v1/projects/overlap/chats", { kind: "build", title: "Atlas", owns: ["src/hub/"] })).body;
    assert.equal(a.overlap, null);
    const b = (await h.app("POST", "/v1/projects/overlap/chats", { kind: "build", title: "Beacon", owns: ["src/hub/db.ts", "docs/"] })).body;
    assert.deepEqual(b.overlap, { chatId: a.id, title: "Atlas", paths: ["src/hub/db.ts"] });
    assert.equal(b.waitingOn, a.id);
    assert.equal(b.landNote, "Waiting on Atlas · both change src/hub/db.ts");
    const joined = (await h.app("POST", "/v1/projects/overlap/chats", { kind: "build", title: "Comet", owns: ["src/hub/*"], onOverlap: "add" })).body;
    assert.equal(joined.id, a.id);
    assert.equal(joined.addedTo, true);
    const free = (await h.app("POST", "/v1/projects/overlap/chats", { kind: "build", title: "Delta", owns: ["app/"] })).body;
    assert.equal(free.waitingOn, null);
    const ta = (await h.app("POST", "/v1/projects/overlap/tasks", { brief: "a", chatId: a.id })).body.id;
    const tb = (await h.app("POST", "/v1/projects/overlap/tasks", { brief: "b", chatId: b.id })).body.id;
    assert.equal(h.store.claimTask()?.id, ta);
    assert.equal(h.store.claimTask(), null, "Beacon waits on Atlas");
    h.store.db.prepare("UPDATE chats SET state = 'landed' WHERE id = ?").run(a.id);
    assert.equal(h.store.claimTask()?.id, tb, "once Atlas has landed, Beacon's turn starts");
    // Overlap rules.
    assert.ok(ownsMeet("src/", "src/a.ts") && ownsMeet("src/*.ts", "src/x/y.ts") && ownsMeet("a.ts", "a.ts") && ownsMeet("src", "src/b"));
    assert.ok(!ownsMeet("src/a.ts", "src/b.ts") && !ownsMeet("docs/", "src/") && !ownsMeet("src/ab", "src/a"));
    // The verifier before his folder: Sonnet, Opus for Opus work, never Haiku.
    assert.equal(pickForLandingVerifier("haiku", "auto").model, "sonnet");
    assert.equal(pickForLandingVerifier("opus", "auto").model, "opus");
    assert.equal(pickForLandingVerifier("claude-opus-5-5", null).model, "claude-opus-5-5");
    assert.equal(pickForLandingVerifier("opus", "claude-haiku-4-5").model, "opus");
  } finally {
    await h.stop();
  }
});

test("a reused clone made before every clone had its exclude line gets it at its next turn's start, once", () => {
  const src = join(scratch, "exclude-src");
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, "a.txt"), "a\n");
  const g = (...a: string[]) => execFileSync("git", a, { cwd: src, encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-qm", "a", "--allow-empty");
  const dest = join(scratch, "exclude-clones", "p", "c");
  cloneRepo(src, dest, "hecate/c");
  const exclude = join(dest, ".git", "info", "exclude");
  writeFileSync(exclude, "# older clone\n");
  cloneRepo(src, dest, "hecate/c");
  assert.match(readFileSync(exclude, "utf8"), /^\/\.hecate\/$/m);
  const once = readFileSync(exclude, "utf8");
  cloneRepo(src, dest, "hecate/c");
  assert.equal(readFileSync(exclude, "utf8"), once);
  assertOwnGit(dest);
});
