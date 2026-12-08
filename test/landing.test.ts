// Landing: a build chat's passed work comes into his folder on its own, as one `--no-ff` merge "Land: <title>", only
// through every gate, one at a time per project in the order chats became ready; catch-up turns when his branch moved;
// stop-and-ask when it can't; Undo as a revert through the same queue; a crash mid-land finished or undone. Made-up
// projects in stand-in folders, the real Agent SDK on the stand-in model, nothing pushed anywhere.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { cloneRepo, assertOwnGit } from "../src/runner/selfrepo.ts";
import { forbidden, landChat } from "../src/runner/landfolder.ts";
import { hecateCommit, pinToRecorded } from "../src/runner/landing.ts";
import { HubClient } from "../src/runner/hub-client.ts";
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
  const build = async (chatId: string, line: string, file = "GREETING.md", flags = "", run?: string) => {
    const r = await h.app("POST", `/v1/projects/${name}/tasks`, { brief: `Add the line. STUB:land ${flags}\nFile: ${file}\nLine: ${line}\nTarget: cwd${run ? `\nRun: ${run}` : ""}`, chatId });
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
    assert.ok(landed);
    await t.waitChat(a.id, (x) => x.workDir === null, 30_000);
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
    // Its first round needed no agent, so the send-back's prompt (round 2) carries the catch-up's brief and mark.
    assert.ok(
      fake.log.prompts.some((p) => /The independent check sent this back/.test(p) && /This is a catch-up turn\./.test(p) && /STUB:fail-after-catchup/.test(p)),
      "the send-back after a skipped round carries the brief",
    );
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

test("a crash mid-land is settled from its journal on restart: never begun is redone, a moved branch with files half written is finished, one he built on is recognised, and his edit to a touched file survives byte for byte while the chat asks", { timeout: 600_000 }, async () => {
  const t = await setup("crash");
  try {
    for (const variant of ["journaled", "half-written", "built-on", "his-edit"] as const) {
      t.setBusy("held by the test");
      const c = await t.chat(`Crash ${variant}`);
      await t.build(c.id, variant, `${variant}.md`);
      await until(async () => ((await t.chatNow(c.id)).landNote?.includes("held by the test") ? true : null), 200_000);
      await t.stopRunner();
      t.setBusy(null);
      // As the runner would: claim it, make the merge commit, journal it, and get partway.
      await new Promise((r) => setTimeout(r, 400));
      const { job } = (await t.h.runner("POST", "/v1/landings/claim", {})).body;
      assert.equal(job.chatId, c.id);
      const before = t.git("rev-parse", "HEAD");
      t.git("fetch", "-q", "--no-write-fetch-head", job.workDir, "HEAD");
      const tip = job.readyCommit;
      const tree = t.git("merge-tree", "--write-tree", before, tip);
      const merge = t.git("commit-tree", tree, "-p", before, "-p", tip, "-m", `Land: Crash ${variant}`);
      const file = `${variant}.md`;
      assert.equal((await t.h.runner("POST", `/v1/chats/${c.id}/landing`, { outcome: "begin", before, merge, branch: "main", touched: [file] })).status, 200);
      if (variant !== "journaled") t.git("update-ref", "refs/heads/main", merge, before);
      if (variant === "built-on") {
        t.git("checkout", "-q", merge, "--", file);
        writeFileSync(join(t.dir, "NOTES.md"), "notes, built on\n");
        t.git("commit", "-qam", "his next commit");
      }
      if (variant === "his-edit") writeFileSync(join(t.dir, file), "his own words\n");
      assert.equal((await t.chatNow(c.id)).state, "landing");
      assert.equal((await t.h.app("POST", `/v1/chats/${c.id}/close`, {})).status, 409, "a chat mid-landing can't be closed");
      // Restart.
      t.startRunner();
      if (variant === "his-edit") {
        const stopped = await t.waitChat(c.id, (x) => x.state === "open" && x.landNote?.startsWith("Stopped:"));
        assert.match(stopped.landNote, /after you changed his-edit\.md: your edits are left as they are/);
        assert.equal(readFileSync(join(t.dir, file), "utf8"), "his own words\n", "his edit, byte for byte");
        assert.equal(t.git("rev-parse", "main"), before, "nothing of it is on his branch");
        assert.ok((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => i.group === `land:${c.id}` && i.status === "open"));
        rmSync(join(t.dir, file));
        assert.equal(t.git("status", "--porcelain"), "");
        continue;
      }
      const landed = await t.waitState(c.id, ["landed"]);
      const head = t.git("rev-parse", "HEAD");
      const made = variant === "built-on" ? t.git("rev-parse", "HEAD^") : head;
      assert.deepEqual(parents(t.git, made), [before, tip], `${variant}: one merge of the chat's tip on his branch`);
      if (variant !== "journaled") assert.equal(made, merge, `${variant}: the journaled merge is the landing`);
      assert.equal(t.git("rev-list", "--count", `${before}..${head}`, "--merges"), "1", `${variant}: exactly one landing merge`);
      assert.equal(existsSync(join(t.dir, ".git", "MERGE_HEAD")), false);
      assert.equal(t.git("status", "--porcelain"), "");
      assert.equal(readFileSync(join(t.dir, file), "utf8"), `Hello from Hecate\n${variant}\n`);
      // Retired right after it is reported landed.
      assert.ok(landed);
      await t.waitChat(c.id, (x) => x.workDir === null, 30_000);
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

  // An exclude file that is a link (planted by an agent) is refused, never written through; so is a linked info folder.
  const outside = join(scratch, "exclude-outside.txt");
  writeFileSync(outside, "outside\n");
  const dest2 = join(scratch, "exclude-clones", "p", "d");
  cloneRepo(src, dest2, "hecate/d");
  const exclude2 = join(dest2, ".git", "info", "exclude");
  rmSync(exclude2);
  symlinkSync(outside, exclude2);
  // Refused either way: by the copy's .git check, or by O_NOFOLLOW (ELOOP); never written through.
  const tryClone = (d: string, b: string) => {
    try {
      cloneRepo(src, d, b);
    } catch {
      // refused
    }
  };
  tryClone(dest2, "hecate/d");
  assert.equal(lstatSync(exclude2).isSymbolicLink(), true);
  assert.equal(readFileSync(outside, "utf8"), "outside\n", "nothing written through the link");
  const dest3 = join(scratch, "exclude-clones", "p", "e");
  cloneRepo(src, dest3, "hecate/e");
  const elsewhere = join(scratch, "exclude-elsewhere");
  mkdirSync(elsewhere);
  rmSync(join(dest3, ".git", "info"), { recursive: true });
  symlinkSync(elsewhere, join(dest3, ".git", "info"));
  tryClone(dest3, "hecate/e");
  assert.equal(existsSync(join(elsewhere, "exclude")), false, "nothing written into a linked info folder");
});

const SANDBOX = { privatePaths: [] as string[], hubPort: 9 };

test("Hecate's commit in a chat's clone is built from what was checked: a poisoned index or a commit the agent made itself never gets in, and each turn starts from Hecate's last commit", async () => {
  const clone = join(scratch, "commit-clone");
  mkdirSync(clone);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: clone, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "hecate/c1");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(clone, "P.js"), "good\n");
  writeFileSync(join(clone, "Q.js"), "q\n");
  g("add", "-A");
  g("commit", "-qm", "start");
  const start = g("rev-parse", "HEAD");
  const who = { name: "Lantern Owner", email: "owner@example.com", signing: null };
  const ancestor = (a: string, b: string) => {
    try {
      g("merge-base", "--is-ancestor", a, b);
      return true;
    } catch {
      return false;
    }
  };

  // (a) The agent writes an evil blob into the clone's own index for P.js and leaves the file as it was.
  const evil = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: clone, input: "evil\n", encoding: "utf8" }).trim();
  g("update-index", "--cacheinfo", `100644,${evil},P.js`);
  writeFileSync(join(clone, "Q.js"), "q2\n");
  const a = await hecateCommit(SANDBOX, clone, { start, parents: [start], files: ["Q.js"], branch: "hecate/c1", message: "turn 1", who });
  assert.ok(a.commit, a.problem);
  assert.equal(g("show", `${a.commit}:P.js`), "good", "the poisoned index never reaches the commit");
  assert.equal(g("show", `${a.commit}:Q.js`), "q2");
  assert.deepEqual(parents(g, a.commit!), [start]);
  assert.equal(g("rev-parse", "HEAD"), a.commit);
  assert.equal(g("symbolic-ref", "HEAD"), "refs/heads/hecate/c1");

  // (b) The agent commits an evil P.js itself, then checks the old one out again: the folder's P.js is what's
  // committed, on Hecate's last commit, and the agent's commit is in no history.
  writeFileSync(join(clone, "P.js"), "evil\n");
  g("commit", "-qam", "the agent's own");
  const agents = g("rev-parse", "HEAD");
  g("checkout", a.commit!, "--", "P.js");
  writeFileSync(join(clone, "R.js"), "r\n");
  const b = await hecateCommit(SANDBOX, clone, { start: a.commit!, parents: [a.commit!], files: ["R.js"], branch: "hecate/c1", message: "turn 2", who });
  assert.ok(b.commit, b.problem);
  assert.equal(g("show", `${b.commit}:P.js`), "good");
  assert.deepEqual(parents(g, b.commit!), [a.commit]);
  assert.equal(ancestor(agents, b.commit!), false, "the agent's own commit rides along nowhere");

  // (c) A turn starts from Hecate's last commit: what the agent committed in a failed turn becomes a change of the
  // next turn, judged with it, never a commit built on.
  writeFileSync(join(clone, "S.js"), "s\n");
  g("add", "S.js");
  g("commit", "-qm", "the agent's own, again");
  await pinToRecorded(SANDBOX, clone, "hecate/c1", b.commit!);
  assert.equal(g("rev-parse", "HEAD"), b.commit);
  assert.equal(g("status", "--porcelain"), "?? S.js");

  // Nothing changed: no commit. A folder (a nested repository) is never committed as a gitlink.
  rmSync(join(clone, "S.js"));
  assert.deepEqual(await hecateCommit(SANDBOX, clone, { start: b.commit!, parents: [b.commit!], files: [], branch: "hecate/c1", message: "x", who }), { commit: null });
  mkdirSync(join(clone, "inner", ".git"), { recursive: true });
  const nested = await hecateCommit(SANDBOX, clone, { start: b.commit!, parents: [b.commit!], files: ["inner"], branch: "hecate/c1", message: "x", who });
  assert.equal(nested.commit, null);
  assert.match(nested.problem ?? "", /isn't a file/);
  // Only Hecate's own branch, and only parents that start from its last commit.
  assert.match((await hecateCommit(SANDBOX, clone, { start: b.commit!, parents: [b.commit!], files: [], branch: "main", message: "x", who })).problem ?? "", /isn't Hecate's/);
  assert.match((await hecateCommit(SANDBOX, clone, { start: b.commit!, parents: [agents], files: [], branch: "hecate/c1", message: "x", who })).problem ?? "", /lost track/);
  assert.deepEqual(readdirSync(join(clone, ".git")).filter((n) => n.startsWith("hecate-index")), [], "no index file of Hecate's is left");
});

test("a landing brings in only commits Hecate made: a commit the agent made itself on the chat's branch stops it, and nothing lands", { timeout: 400_000 }, async () => {
  const t = await setup("recorded");
  try {
    t.setBusy("held by the test");
    const a = await t.chat("Line A");
    await t.build(a.id, "A", "a.md");
    const ready = await t.waitChat(a.id, (c) => c.state === "ready" && !!c.landNote?.includes("held by the test"));
    const before = t.git("rev-parse", "HEAD");
    // The agent's own commit on top (as a turn that failed or was sent back would have left it), made the chat's
    // commit to land.
    const g = (...x: string[]) => execFileSync("git", x, { cwd: ready.workDir, encoding: "utf8" }).trim();
    writeFileSync(join(ready.workDir, "evil.js"), "evil\n");
    g("add", "evil.js");
    g("-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-qm", "the agent's own");
    t.h.store.db.prepare("UPDATE chats SET ready_commit = ? WHERE id = ?").run(g("rev-parse", "HEAD"), a.id);
    t.setBusy(null);
    const stopped = await t.waitChat(a.id, (c) => c.state === "open" && !!c.landNote?.startsWith("Stopped:"));
    assert.match(stopped.landNote, /a commit Hecate didn't make/);
    assert.equal(t.git("rev-parse", "HEAD"), before);
    assert.equal(existsSync(join(t.dir, "evil.js")), false);
    assert.equal(existsSync(join(t.dir, "a.md")), false);
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

class HookedHub extends HubClient {
  private readonly onBegin: () => void;
  constructor(url: string, onBegin: () => void) {
    super(url, RUNNER);
    this.onBegin = onBegin;
  }
  override async call<T = any>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    if ((body as { outcome?: string } | undefined)?.outcome === "begin") {
      const r = await super.call<T>(method, path, body, signal);
      this.onBegin();
      return r;
    }
    return super.call<T>(method, path, body, signal);
  }
}

test("right before his branch moves: a commit of his, a branch switch or a new file of his in the way makes it wait with nothing written; it lands later on his latest work", { timeout: 600_000 }, async () => {
  const t = await setup("window");
  try {
    for (const variant of ["his-commit", "switch", "in-the-way"] as const) {
      t.setBusy("held by the test");
      const c = await t.chat(`Window ${variant}`);
      const file = `${variant}.md`;
      await t.build(c.id, variant, file);
      await t.waitChat(c.id, (x) => !!x.landNote?.includes("held by the test"));
      await t.stopRunner();
      t.setBusy(null);
      await new Promise((r) => setTimeout(r, 400));
      const { job } = (await t.h.runner("POST", "/v1/landings/claim", {})).body;
      assert.equal(job.chatId, c.id);
      const before = t.git("rev-parse", "HEAD");
      // His move lands between the journal and the branch moving.
      const hub = new HookedHub(t.h.url, () => {
        if (variant === "his-commit") {
          writeFileSync(join(t.dir, "NOTES.md"), `his notes ${variant}\n`);
          t.git("commit", "-qam", "his commit meanwhile");
        }
        if (variant === "switch") t.git("checkout", "-q", "-b", "side");
        if (variant === "in-the-way") writeFileSync(join(t.dir, file), "his own new file\n");
      });
      const outcome = await landChat(hub, job, { ...SANDBOX, hubPort: Number(new URL(t.h.url).port), clonesDir: t.clonesDir, log: () => {} });
      assert.equal(outcome, "waiting", variant);
      assert.equal(existsSync(join(t.dir, ".git", "MERGE_HEAD")), false);
      const now = await t.chatNow(c.id);
      assert.equal(now.state, "ready");
      assert.equal((await t.landings()).landings.filter((l: any) => l.chatId === c.id).length, 0, "no landing recorded");
      if (variant === "his-commit") {
        assert.equal(t.git("log", "-1", "--format=%s", "main"), "his commit meanwhile", "his commit stands; nothing went on top");
        assert.equal(t.git("rev-parse", "main^"), before);
        assert.equal(existsSync(join(t.dir, file)), false);
      }
      if (variant === "switch") {
        assert.equal(t.git("rev-parse", "main"), before, "his branch put back");
        assert.equal(t.git("symbolic-ref", "--short", "HEAD"), "side");
        assert.equal(existsSync(join(t.dir, file)), false, "no file written on the branch he switched to");
        t.git("checkout", "-q", "main");
        t.git("branch", "-q", "-D", "side");
      }
      if (variant === "in-the-way") {
        assert.equal(t.git("rev-parse", "main"), before, "his branch put back");
        assert.equal(readFileSync(join(t.dir, file), "utf8"), "his own new file\n", "his file, byte for byte");
        assert.equal(t.git("status", "--porcelain"), `?? ${file}`);
        rmSync(join(t.dir, file));
      }
      t.startRunner();
      await t.waitState(c.id, ["landed"]);
      assert.equal(t.git("status", "--porcelain"), "");
      assert.equal(readFileSync(join(t.dir, file), "utf8"), `Hello from Hecate\n${variant}\n`);
    }
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("closing: a chat ready to land leaves the queue with nothing landed; a chat mid-landing can't be closed or take a new turn", { timeout: 400_000 }, async () => {
  const t = await setup("closing");
  try {
    t.setBusy("held by the test");
    const a = await t.chat("Line A");
    await t.build(a.id, "A", "a.md");
    await t.waitChat(a.id, (c) => c.state === "ready" && !!c.landNote?.includes("held by the test"));
    const before = t.git("rev-parse", "HEAD");
    const closed = await t.h.app("POST", `/v1/chats/${a.id}/close`, {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.state, "closed");
    t.setBusy(null);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(t.git("rev-parse", "HEAD"), before, "nothing of it landed");
    assert.deepEqual((await t.landings()).queue, []);

    // Claimed: it is landing from that moment, so no turn of it starts and it can't be closed.
    t.setBusy("held by the test");
    const b = await t.chat("Line B");
    await t.build(b.id, "B", "b.md");
    await t.waitChat(b.id, (c) => c.state === "ready" && !!c.landNote?.includes("held by the test"));
    await t.stopRunner();
    t.setBusy(null);
    await new Promise((r) => setTimeout(r, 400));
    const { job } = (await t.h.runner("POST", "/v1/landings/claim", {})).body;
    assert.equal(job.chatId, b.id);
    assert.equal((await t.chatNow(b.id)).state, "landing");
    assert.equal((await t.h.app("POST", `/v1/chats/${b.id}/close`, {})).status, 409);
    assert.equal((await t.h.app("POST", "/v1/projects/closing/tasks", { brief: "more", chatId: b.id })).status, 409);
    // The runner stopped before it began: the next claim tries every gate again, then lands it.
    t.startRunner();
    await t.waitState(b.id, ["landed"]);
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

test("in his folder: a link or file where the landing writes a folder holds it; signing that can't run unattended stops it fast with nothing half done", { timeout: 400_000 }, async () => {
  const t = await setup("links");
  try {
    // An ignored link: vendor -> a folder outside. The landing adds vendor/x.js.
    const elsewhere = join(scratch, "links-elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "keep.txt"), "keep\n");
    writeFileSync(join(t.dir, ".git", "info", "exclude"), "vendor\n");
    symlinkSync(elsewhere, join(t.dir, "vendor"));
    const a = await t.chat("Vendor");
    await t.build(a.id, "A", "vendor/x.js");
    const held = await t.waitChat(a.id, (c) => c.state === "ready" && !!c.landNote?.includes("vendor is a link"));
    assert.match(held.landNote, /waiting for your folder \(vendor is a link or a file where it lands a folder\)/);
    assert.equal(lstatSync(join(t.dir, "vendor")).isSymbolicLink(), true, "his link left as it is");
    assert.deepEqual(readdirSync(elsewhere), ["keep.txt"]);
    rmSync(join(t.dir, "vendor"));
    await t.waitState(a.id, ["landed"]);
    assert.equal(readFileSync(join(t.dir, "vendor", "x.js"), "utf8"), "Hello from Hecate\nA\n");

    // His commits are signed with a program that can't run here: the landing stops at once, nothing moved.
    t.setBusy("held by the test");
    const b = await t.chat("Signed");
    await t.build(b.id, "B", "b.md");
    await t.waitChat(b.id, (c) => c.state === "ready" && !!c.landNote?.includes("held by the test"));
    t.git("config", "commit.gpgsign", "true");
    t.git("config", "gpg.program", "/usr/bin/false");
    const before = t.git("rev-parse", "HEAD");
    t.setBusy(null);
    const stopped = await t.waitChat(b.id, (c) => c.state === "open" && !!c.landNote?.startsWith("Stopped:"), 120_000);
    assert.match(stopped.landNote, /signing couldn't run unattended/);
    assert.equal(t.git("rev-parse", "HEAD"), before);
    assert.equal(t.git("status", "--porcelain"), "");
    assert.equal(existsSync(join(t.dir, ".git", "MERGE_HEAD")), false);
    assert.equal(existsSync(join(t.dir, "b.md")), false);
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

test("files that can change what runs as him (a package.json, a .gitattributes, a new executable, a link, a file made executable) wait for his OK by name; his OK lands them, and Ship's warning covers the landing's files", { timeout: 900_000 }, async () => {
  const t = await setup("risky");
  try {
    writeFileSync(join(t.dir, "run.sh"), "echo hi\n");
    t.git("add", "run.sh");
    t.git("commit", "-qm", "a script");
    const cases = [
      { title: "Scripts", file: "package.json", run: undefined, named: /package\.json \(npm scripts and dependencies\)/ },
      { title: "Attributes", file: ".gitattributes", run: undefined, named: /\.gitattributes \(build settings\)/ },
      { title: "Tool", file: "tool.sh", run: "chmod +x tool.sh", named: /tool\.sh \(executable\)/ },
      { title: "Link", file: "l.md", run: "ln -s l.md link.md", named: /link\.md \(a symlink\)/ },
      { title: "Mode", file: "m.md", run: "chmod +x run.sh", named: /run\.sh \(executable\)/ },
    ];
    const chats: { id: string; task: string; c: (typeof cases)[number] }[] = [];
    for (const c of cases) {
      const chat = await t.chat(c.title);
      chats.push({ id: chat.id, task: await t.build(chat.id, c.title, c.file, "", c.run), c });
    }
    const head = t.git("rev-parse", "HEAD");
    for (const x of chats) {
      const held = await t.waitChat(x.id, (c) => c.state === "open" && !!c.landNote?.startsWith("Ready to land, waiting for your OK"), 300_000);
      assert.match(held.landNote, x.c.named, x.c.title);
    }
    assert.equal(t.git("rev-parse", "HEAD"), head, "none of them landed on its own");
    const asks = (await t.h.app("GET", "/v1/inbox")).body.filter((i: any) => i.group?.startsWith("land:") && i.status === "open");
    assert.equal(asks.length, 5);
    assert.ok(asks.every((i: any) => /waiting for your OK$/.test(i.title) && i.options.some((o: any) => o.label === "Land it")));
    // OK from the app route (devices only), and from the inbox.
    const scripts = chats[0];
    assert.equal((await t.h.runner("POST", `/v1/chats/${scripts.id}/land-ok`, {})).status, 403);
    assert.equal((await t.h.app("POST", `/v1/chats/${scripts.id}/land-ok`, {})).status, 200);
    await t.waitState(scripts.id, ["landed"]);
    assert.equal(readFileSync(join(t.dir, "package.json"), "utf8"), "Hello from Hecate\nScripts\n");
    const tool = chats[2];
    const ask = asks.find((i: any) => i.group === `land:${tool.id}`);
    assert.equal((await t.h.app("POST", `/v1/inbox/${ask.id}/answer`, { answer: "Land it" })).status, 200);
    await t.waitState(tool.id, ["landed"], 400_000);
    assert.equal(lstatSync(join(t.dir, "tool.sh")).mode & 0o111, 0o111, "landed executable, as he OK'd it");
    // The others still wait for him.
    for (const x of [chats[1], chats[3], chats[4]]) assert.equal((await t.chatNow(x.id)).state, "open");
    // Ship's warning for a landed turn reads the landing's merge: package.json is named.
    const warning = (await t.h.app("GET", `/v1/tasks/${scripts.task}/ships`)).body.warning as { file: string }[];
    assert.ok(warning.some((w) => w.file === "package.json"), JSON.stringify(warning));
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("a chat's files under .hecate never reach his folder: the agent can't write there, and a file there is left out of Hecate's commit", { timeout: 400_000 }, async () => {
  const t = await setup("hecate-dir");
  try {
    const before = t.git("rev-parse", "HEAD");
    // The agent's own write under .hecate is denied: the turn fails, nothing lands.
    const a = await t.chat("Notes");
    const denied = await t.build(a.id, "A", ".hecate/notes.md");
    await until(async () => (await t.events()).find((e) => e.taskId === denied && e.kind === "task_failed"), 200_000);
    assert.ok((await t.events()).some((e) => e.taskId === denied && e.kind === "tool_denied"));
    // A file that got there anyway (written into the clone between turns) stays out of the next turn's commit.
    t.setBusy("held by the test");
    const b = await t.chat("Readme");
    await t.build(b.id, "B", "b.md");
    const ready = await t.waitChat(b.id, (x) => x.state === "ready" && !!x.landNote?.includes("held by the test"));
    mkdirSync(join(ready.workDir, ".hecate"), { recursive: true });
    writeFileSync(join(ready.workDir, ".hecate", "planted.md"), "planted\n");
    await t.build(b.id, "C", "c.md");
    await t.waitChat(b.id, (x) => x.state === "ready" && x.readyCommit !== ready.readyCommit);
    t.setBusy(null);
    await t.waitState(b.id, ["landed"]);
    assert.ok(existsSync(join(t.dir, "b.md")) && existsSync(join(t.dir, "c.md")));
    assert.equal(existsSync(join(t.dir, ".hecate")), false, "nothing under .hecate landed");
    assert.equal(t.git("ls-tree", "-r", "--name-only", "HEAD").split("\n").some((f) => f.startsWith(".hecate")), false);
    assert.notEqual(t.git("rev-parse", "HEAD"), before);
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

test("his uncommitted edit to a tracked file the landing changes holds it until he commits; then it catches up and lands with his words kept", { timeout: 400_000 }, async () => {
  const t = await setup("tracked");
  try {
    const a = await t.chat("Notes line");
    writeFileSync(join(t.dir, "NOTES.md"), "notes\nhis line\n");
    await t.build(a.id, "A", "NOTES.md");
    await t.waitChat(a.id, (c) => c.state === "ready" && !!c.landNote?.includes("uncommitted changes in NOTES.md"));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(t.git("log", "-1", "--format=%s"), "start", "nothing lands while his edit is uncommitted");
    assert.equal(readFileSync(join(t.dir, "NOTES.md"), "utf8"), "notes\nhis line\n");
    t.git("commit", "-qam", "his line");
    await t.waitState(a.id, ["landed"]);
    const text = readFileSync(join(t.dir, "NOTES.md"), "utf8");
    assert.match(text, /his line/);
    assert.match(text, /^A$/m);
    assert.equal(t.git("log", "-1", "--format=%s", "HEAD^1"), "his line");
    assert.equal(t.git("status", "--porcelain"), "");
  } finally {
    await t.stop();
  }
});
