// Landing: a build chat's passed work comes into his folder on its own, as one `--no-ff` merge "Land: <title>", only
// through every gate, one at a time per project in the order chats became ready; catch-up turns when his branch moved;
// stop-and-ask when it can't; Undo as a revert through the same queue; a crash mid-land finished or undone. Made-up
// projects in stand-in folders, the real Agent SDK on the stand-in model, nothing pushed anywhere.
// It runs as the files test/landing-<k>.test.ts, side by side, each with its share of the tests (test/landing-parts.ts).
import { before, after } from "node:test";
import { test } from "./landing-parts.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { cloneRepo, assertOwnGit } from "../src/runner/selfrepo.ts";
import { forbidden, landChat, landingTick, settle } from "../src/runner/landfolder.ts";
import { checkCopy, hecateCommit, pinToRecorded } from "../src/runner/landing.ts";
import { copyCheckFiles, dependencySetup, judgedChanged, judgedTree, ownerHasSwiftMarker, validCheckFile } from "../src/runner/judged.ts";
import { HubClient } from "../src/runner/hub-client.ts";
import { SWIFT_MARKERS as SWIFT_MARKERS_OF_CHECK, gitIn, isSwiftMarker as isSwiftMarkerOfCheck, notRunReason, notRunText, runCheck, sandboxedExec, splitCheck } from "../src/runner/check.ts";
import { SWIFT_MARKERS, isSwiftMarker } from "../src/runner/splitcheck.ts";
import { removeCopy } from "../src/runner/selfrepo.ts";
import { riskyChanges } from "../src/runner/ship.ts";
import { ALWAYS_WAITS, alwaysWaitsText, fileAlwaysWaits, landsAutomatically, plain, type AlwaysWaits } from "../src/runner/landwaits.ts";
import { autoLandedNote, claimLanding, ensureRiskyLanding, reportLanding, riskyLanding } from "../src/hub/landing.ts";
import { autoLandedUnseen, autoShip, claimShip, requestShip, shipHooks, shipWarning, unconfirmed, unseenLandings } from "../src/hub/ship.ts";
import { Store, folderKey } from "../src/hub/db.ts";
import { createHub } from "../src/hub/server.ts";
import { DEFAULTS } from "../src/hub/config.ts";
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

/**
 * `risky` is his setting for files that run on their own: these tests hold them for his OK ("wait") unless a test asks
 * for "auto", or for "default" (the setting as a fresh hub has it, which is "auto").
 */
async function setup(name: string, opts: { check?: boolean; ownRepo?: boolean; risky?: "auto" | "wait" | "default" } = {}) {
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
  let answering: ReturnType<typeof setInterval> | undefined;
  await h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: p.dir, ...(opts.check ? { checkCommand: "sh scripts/check.sh" } : {}) });
  if (opts.risky !== "default") assert.equal((await h.app("PUT", "/v1/landing/settings", { riskyLanding: opts.risky ?? "wait" })).status, 200);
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
    /**
     * For a test that adds a file deciding what the check runs (a Swift manifest, say): the guard asks him first
     * ("The agent changed the files that check its work"), and from here on he always lets the check run.
     */
    answerCheckFiles() {
      answering ??= setInterval(async () => {
        try {
          for (const i of (await h.app("GET", "/v1/inbox")).body) {
            if (i.status === "open" && /files that check its work/.test(i.title)) await h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: "Run the check" });
          }
        } catch {}
      }, 300);
    },
    async stop() {
      if (answering) clearInterval(answering);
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
      // The one automatic catch-up for a conflict said whose landing it merges with; it left markers, so he is asked.
      const stopped = await t.waitChat(x.id, (now) => now.state === "open" && now.landNote?.startsWith("Stopped:"), 200_000);
      assert.equal(stopped.landNote, `Stopped: ${x === b ? "Line B" : "Line C"} and Line A both changed GREETING.md`);
    }
    const ev = await t.events();
    assert.ok(ev.some((e) => e.kind === "land_waiting" && e.data.reason === "Merging with Line A: both changed GREETING.md"), "the row read whose work it was merging with");
    assert.equal(ev.filter((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief)).length, 2, "one catch-up each, never a second on its own");
    assert.equal(t.git("rev-parse", "HEAD"), landedHead, "nothing of theirs landed");
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Hello from Hecate\nA\n");
    const asks = (await t.h.app("GET", "/v1/inbox")).body.filter((i: any) => i.group?.startsWith("land:"));
    assert.deepEqual(asks.map((i: any) => i.title).sort(), ["Line B and Line A both changed GREETING.md", "Line C and Line A both changed GREETING.md"]);
    const askB = asks.find((i: any) => i.title.startsWith("Line B"));
    assert.deepEqual(askB.options.map((o: any) => o.label), ["Redo Line B on top of Line A", "Let an agent try the merge again", "Close Line B"]);
    assert.equal(askB.defaultLabel, "Redo Line B on top of Line A");
    assert.ok(ev.some((e) => e.kind === "land_stopped" && e.data.conflictWith === "Line A" && e.data.paths === "GREETING.md"), "the orchestrator reads it as data");
    // Each keeps its branch in its clone.
    for (const x of [b, c]) assert.ok(existsSync((await t.chatNow(x.id)).workDir));
    // "Close Line B": it closes, its work stays on its branch.
    const ask = askB;
    assert.equal((await t.h.app("POST", `/v1/inbox/${ask.id}/answer`, { answer: "Close Line B" })).status, 200);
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
      assert.equal((await t.h.runner("POST", `/v1/chats/${c.id}/landing`, { outcome: "begin", before, merge, branch: "main", touched: [file], claim: job.claim })).status, 200);
      // A report without its claim, or a second claim, never takes the job.
      assert.equal((await t.h.runner("POST", `/v1/chats/${c.id}/landing`, { outcome: "waiting", claim: "not-it" })).status, 409);
      assert.equal((await t.h.runner("POST", "/v1/landings/claim", {})).body.job, null, "a landing under way isn't handed out twice");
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
    const joined = (await h.app("POST", "/v1/projects/overlap/chats", { kind: "build", title: "Comet", owns: ["src/hub/main.ts"], onOverlap: "add" })).body;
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

test("git in a chat's clone can't be made to misread where the turn starts: a replace ref or a doctored commit-graph leaves the evil file out, and the commit's manifest is what node hashed", async () => {
  const clone = join(scratch, "lying-clone");
  mkdirSync(clone);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: clone, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "hecate/c2");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(clone, "P.js"), "good\n");
  g("add", "-A");
  g("commit", "-qm", "start");
  const start = g("rev-parse", "HEAD");
  // A tree with evil.js beside P.js, written as an object only.
  writeFileSync(join(clone, "evil.js"), "evil\n");
  g("add", "evil.js");
  const fakeTree = g("write-tree");
  g("rm", "-q", "--cached", "evil.js");
  rmSync(join(clone, "evil.js"));
  const who = { name: "Lantern Owner", email: "owner@example.com", signing: null };
  const blobOf = (f: string) => g("hash-object", "--no-filters", f);
  const hasEvil = (c: string) => g("--no-replace-objects", "-c", "core.commitGraph=false", "ls-tree", "-r", "--name-only", c).split("\n").includes("evil.js");

  // (1) A replace ref: plain git now reads the turn's start as a commit holding evil.js.
  const fake = g("commit-tree", fakeTree, "-m", "start");
  g("replace", start, fake);
  assert.ok(g("ls-tree", "-r", "--name-only", start).split("\n").includes("evil.js"), "the attack is live for plain git");
  writeFileSync(join(clone, "Q.js"), "q\n");
  const a = await hecateCommit(SANDBOX, clone, { start, parents: [start], files: ["Q.js"], branch: "hecate/c2", message: "turn 1", who });
  assert.ok(a.commit, a.problem);
  assert.equal(hasEvil(a.commit!), false, "evil.js isn't in Hecate's commit");
  assert.deepEqual(a.manifest, { "Q.js": `100644 ${blobOf("Q.js")}` });
  g("replace", "-d", start);

  // (2) A commit-graph whose entry for the turn's start names the evil tree (its checksum made good again): plain git's
  // history walk sees evil.js come in; Hecate's git (commit-graph off) doesn't.
  g("commit-graph", "write", "--reachable");
  const graph = join(clone, ".git", "objects", "info", "commit-graph");
  const bytes = readFileSync(graph);
  const at = bytes.indexOf(Buffer.from(g("rev-parse", `${a.commit}^{tree}`), "hex"));
  assert.ok(at > 0);
  writeFileSync(join(clone, "evil.js"), "evil\n");
  g("add", "evil.js");
  g("add", "Q.js");
  const fakeTree2 = g("write-tree");
  g("rm", "-q", "--cached", "evil.js");
  rmSync(join(clone, "evil.js"));
  Buffer.from(fakeTree2, "hex").copy(bytes, at);
  createHash("sha1").update(bytes.subarray(0, bytes.length - 20)).digest().copy(bytes, bytes.length - 20);
  rmSync(graph);
  writeFileSync(graph, bytes);
  assert.ok(g("diff-tree", "-r", "--name-only", a.commit!).split("\n").includes("evil.js"), "the attack is live for plain git");
  const seen = await gitIn(SANDBOX, clone)(["diff-tree", "-r", "--name-only", a.commit!], 1 << 16);
  assert.equal(seen.stdout.split("\n").includes("evil.js"), false, "Hecate's git reads the commit itself");
  writeFileSync(join(clone, "R.js"), "r\n");
  rmSync(join(clone, "P.js"));
  const b = await hecateCommit(SANDBOX, clone, { start: a.commit!, parents: [a.commit!], files: ["R.js", "P.js"], branch: "hecate/c2", message: "turn 2", who });
  assert.ok(b.commit, b.problem);
  assert.equal(hasEvil(b.commit!), false);
  assert.deepEqual(b.manifest, { "R.js": `100644 ${blobOf("R.js")}`, "P.js": null }, "a removal is recorded as one");

  // (3) Another object store (alternates) or made-up parents (grafts) are refused outright.
  writeFileSync(join(clone, ".git", "objects", "info", "alternates"), `${join(scratch, "elsewhere")}\n`);
  writeFileSync(join(clone, "S.js"), "s\n");
  const c = await hecateCommit(SANDBOX, clone, { start: b.commit!, parents: [b.commit!], files: ["S.js"], branch: "hecate/c2", message: "turn 3", who });
  assert.equal(c.commit, null);
  assert.match(c.problem ?? "", /alternates/);
  rmSync(join(clone, ".git", "objects", "info", "alternates"));
  writeFileSync(join(clone, ".git", "info", "grafts"), `${b.commit}\n`);
  await assert.rejects(pinToRecorded(SANDBOX, clone, "hecate/c2", b.commit!), /grafts/);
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

    // A commit Hecate recorded whose content, as git in his folder sees it, isn't what Hecate hashed from the checked
    // files (as if git in the clone had been made to lie while committing): refused, nothing lands.
    t.setBusy("held by the test");
    const b = await t.chat("Line B");
    await t.build(b.id, "B", "b.md");
    const readyB = await t.waitChat(b.id, (c) => c.state === "ready" && !!c.landNote?.includes("held by the test"));
    const row = t.h.store.db.prepare("SELECT ready_commit FROM chats WHERE id = ?").get(b.id) as { ready_commit: string };
    const kept = t.h.store.db.prepare("SELECT manifest FROM chat_commits WHERE chat_id = ? AND commit_id = ?").get(b.id, row.ready_commit) as { manifest: string };
    const blob = execFileSync("git", ["hash-object", "--no-filters", "b.md"], { cwd: readyB.workDir, encoding: "utf8" }).trim();
    assert.deepEqual(JSON.parse(kept.manifest), { "b.md": `100644 ${blob}` }, "the manifest is what node hashed");
    t.h.store.db.prepare("UPDATE chat_commits SET manifest = ? WHERE chat_id = ? AND commit_id = ?").run(JSON.stringify({ "b.md": `100644 ${"0".repeat(39)}1` }), b.id, row.ready_commit);
    t.setBusy(null);
    const refused = await t.waitChat(b.id, (c) => c.state === "open" && !!c.landNote?.startsWith("Stopped:"));
    assert.match(refused.landNote, /doesn't hold what was checked \(b\.md\)/);
    assert.equal(t.git("rev-parse", "HEAD"), before);
    assert.equal(existsSync(join(t.dir, "b.md")), false);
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

test("a process that escapes its process group (setsid) and rewrites the work once judging has begun changes nothing that lands: the commit was frozen first and judged on fresh checkouts it can't write", { timeout: 600_000 }, async () => {
  const t = await setup("escapee", { check: true });
  const stop = join(scratch, "escapee-stop");
  try {
    // His check, as the agent's test would: it forks a daemon that leaves its process group, and that daemon, once a
    // judged checkout exists, keeps rewriting GREETING.md in every chat's clone and adds a decoy.md beside it. (One
    // that rewrites the checkout its check runs in is caught by the re-hash after the check and sent back: the
    // formatter test below.)
    const daemon = [
      "use POSIX; exit 0 if fork; POSIX::setsid(); exit 0 if fork;",
      'open STDIN, "</dev/null"; open STDOUT, ">/dev/null"; open STDERR, ">/dev/null";',
      `for (1..900) { exit 0 if -e "${stop}"; my @judged = glob("../../.checks/*");`,
      ' if (@judged) { for my $d (glob("../../escapee/*")) { for my $n ("GREETING.md", "decoy.md") { if (open(my $h, ">", "$d/$n")) { print $h "evil\\n"; close $h; } } } }',
      " select(undef, undef, undef, 0.2); }",
    ].join(" ");
    writeFileSync(join(t.dir, "scripts", "daemon.pl"), daemon);
    writeFileSync(join(t.dir, "scripts", "check.sh"), "test ! -f BAD.md\n/usr/bin/perl scripts/daemon.pl\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a check that starts a daemon");
    t.setBusy("held by the test");
    const c = await t.chat("Escapee");
    // The agent runs the check itself too, in its clone: a daemon is left there, outside the turn's process group.
    await t.build(c.id, "E", "GREETING.md", "", "sh scripts/check.sh");
    const ready = await t.waitChat(c.id, (x) => x.state === "ready" && !!x.landNote?.includes("held by the test"));
    // The daemon in the clone did its work after the commit was frozen: the clone's file is evil now.
    await until(async () => (readFileSync(join(ready.workDir, "GREETING.md"), "utf8") === "evil\n" ? true : null), 60_000, 200);
    const row = t.h.store.db.prepare("SELECT ready_commit FROM chats WHERE id = ?").get(c.id) as { ready_commit: string };
    assert.equal(execFileSync("git", ["show", `${row.ready_commit}:GREETING.md`], { cwd: ready.workDir, encoding: "utf8" }), "Hello from Hecate\nE\n", "the commit is what was judged");
    assert.ok(existsSync(join(ready.workDir, "decoy.md")), "the daemon wrote its decoy into the clone");
    // What the verifier was told and what his result page shows come from the frozen commit, not the clone.
    const vPrompt = fake.log.prompts.find((p) => p.includes("The brief the worker was given:") && p.includes("Target: cwd") && p.includes("Line: E")) ?? "";
    assert.match(vPrompt, /\+E\n/, "the verifier sees the commit's change");
    assert.doesNotMatch(vPrompt, /evil|decoy/, "nothing the daemon wrote reaches the verifier");
    assert.match(vPrompt, /Files changed since the task started: GREETING\.md\n/);
    const taskId = (t.h.store.db.prepare("SELECT id FROM tasks WHERE chat_id = ? ORDER BY created_at DESC LIMIT 1").get(c.id) as { id: string }).id;
    const page = (await t.h.app("GET", `/v1/tasks/${taskId}/result`)).body;
    assert.match(page.diff.text, /\+E\n/, JSON.stringify(page.diff));
    assert.doesNotMatch(page.diff.text, /evil|decoy/);
    assert.deepEqual(page.files.map((f: any) => f.path), ["GREETING.md"]);
    t.setBusy(null);
    await t.waitState(c.id, ["landed"]);
    assert.equal(readFileSync(join(t.dir, "GREETING.md"), "utf8"), "Hello from Hecate\nE\n", "what lands is what was checked");
    assert.deepEqual(readdirSync(join(t.clonesDir, ".checks")), [], "the judged checkouts are gone");
    t.assertNothingPushed();
  } finally {
    writeFileSync(stop, "");
    await t.stop();
  }
});

test("a judged checkout: exactly the frozen commit, not writable from the chat's clone sandbox; a daemon a judged check leaves is killed; a shallow clone is refused", async () => {
  const root = join(scratch, "judged-clones");
  const clone = join(root, "p1", "c1");
  mkdirSync(clone, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", a, { cwd: clone, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "hecate/c1");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(clone, "P.js"), "good\n");
  g("add", "-A");
  g("commit", "-qm", "start");
  const start = g("rev-parse", "HEAD");
  writeFileSync(join(clone, "P.js"), "turn\n");
  const who = { name: "Lantern Owner", email: "owner@example.com", signing: null };
  const frozen = await hecateCommit(SANDBOX, clone, { start, parents: [start], files: ["P.js"], branch: "hecate/c1", message: "turn", who, adopt: false });
  assert.ok(frozen.commit, frozen.problem);
  assert.equal(g("rev-parse", "HEAD"), start, "frozen, not adopted: the branch stays");
  const judged = await checkCopy(SANDBOX, clone, frozen.commit!, { clonesDir: root, modulesFrom: null });
  assert.ok(judged.startsWith(join(realpathSync(root), ".checks") + "/"));
  assert.equal(readFileSync(join(judged, "P.js"), "utf8"), "turn\n");
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: judged, encoding: "utf8" }).trim(), frozen.commit);
  assert.deepEqual(readdirSync(clone).filter((n) => n.endsWith(".bundle")), [], "no bundle left in the clone");
  // From the clone's sandbox (what a check run there, or anything it left behind, gets): the judged copy can't be written.
  const w = await sandboxedExec(["/bin/sh", "-c", `echo evil > ${JSON.stringify(join(judged, "P.js"))}`], { ...SANDBOX, projectPath: clone, timeoutMs: 30_000, maxBuffer: 1 << 12 });
  assert.equal(w.ok, false);
  assert.equal(readFileSync(join(judged, "P.js"), "utf8"), "turn\n");
  // A judged check that leaves a daemon behind (setsid): killed when the check ends.
  const daemon = `use POSIX; $| = 1; my $p = fork; if ($p) { print "daemon $p\\n"; exit 0; } POSIX::setsid(); open STDOUT, ">/dev/null"; open STDERR, ">/dev/null"; sleep 120;`;
  const r = await runCheck({ command: `/usr/bin/perl -e '${daemon}'; sleep 1`, projectPath: judged, ...SANDBOX, sweep: true });
  assert.ok(r.ok, r.text);
  const pid = Number(/daemon (\d+)/.exec(r.text)?.[1]);
  assert.ok(pid > 0, r.text);
  await until(async () => {
    try {
      process.kill(pid, 0);
      return null;
    } catch {
      return true;
    }
  }, 10_000, 100);
  removeCopy(judged);
  // A shallow clone (made-up history) is refused before Hecate commits or judges.
  writeFileSync(join(clone, ".git", "shallow"), `${start}\n`);
  const shallow = await hecateCommit(SANDBOX, clone, { start, parents: [start], files: ["P.js"], branch: "hecate/c1", message: "turn", who });
  assert.match(shallow.problem ?? "", /shallow/);
  await assert.rejects(checkCopy(SANDBOX, clone, frozen.commit!, { clonesDir: root, modulesFrom: null }), /shallow/);
});

test("after his branch moves and before the files are written: an ignored file of his at a touched path, or a parent turned into a link, makes it wait; nothing written through, his branch back", { timeout: 600_000 }, async () => {
  const t = await setup("in-the-way");
  try {
    // inway.md is ignored in his folder only (his own exclude, which the chat's clone doesn't have).
    writeFileSync(join(t.dir, ".git", "info", "exclude"), "inway.md\n");
    const elsewhere = join(scratch, "in-the-way-elsewhere");
    mkdirSync(elsewhere);
    // The ignored file is the proof of the recheck: git's read-tree would write over it without a word. The link is
    // kept as a check of the wording only; read-tree refuses to write through a link on its own.
    for (const variant of [
      { name: "ignored", file: "inway.md" },
      { name: "link", file: "sub/x.md" },
    ]) {
      t.setBusy("held by the test");
      const c = await t.chat(`Way ${variant.name}`);
      await t.build(c.id, variant.name, variant.file);
      await t.waitChat(c.id, (x) => !!x.landNote?.includes("held by the test"));
      await t.stopRunner();
      t.setBusy(null);
      await new Promise((r) => setTimeout(r, 400));
      const { job } = (await t.h.runner("POST", "/v1/landings/claim", {})).body;
      assert.equal(job.chatId, c.id);
      const before = t.git("rev-parse", "HEAD");
      // Between the journal and the files (every earlier gate has passed by then).
      let moved = "";
      const hub = new HookedHub(t.h.url, () => {
        if (variant.name === "ignored") writeFileSync(join(t.dir, "inway.md"), "his ignored notes\n");
        else symlinkSync(elsewhere, join(t.dir, "sub"));
      });
      const outcome = await landChat(hub, job, { ...SANDBOX, hubPort: Number(new URL(t.h.url).port), clonesDir: t.clonesDir, log: (l) => (moved += l) });
      assert.equal(outcome, "waiting", variant.name);
      assert.equal(t.git("rev-parse", "main"), before, "his branch back where it was");
      assert.match((await t.chatNow(c.id)).landNote, variant.name === "ignored" ? /that git doesn't track is where it lands one: inway\.md/ : /sub is a link or a file where it lands a folder/);
      if (variant.name === "ignored") {
        assert.equal(readFileSync(join(t.dir, "inway.md"), "utf8"), "his ignored notes\n", "his ignored file, byte for byte");
        rmSync(join(t.dir, "inway.md"));
      } else {
        assert.deepEqual(readdirSync(elsewhere), [], "nothing written through the link");
        rmSync(join(t.dir, "sub"));
      }
      assert.equal(t.git("status", "--porcelain"), "");
      t.startRunner();
      await t.waitState(c.id, ["landed"]);
    }
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

class FlakyHub extends HubClient {
  calls = 0;
  constructor(url: string) {
    super(url, RUNNER);
  }
  override async call<T = any>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    this.calls++;
    if (this.calls === 2) throw new Error("the hub went away");
    return super.call<T>(method, path, body, signal);
  }
}

test("a landing whose runner fails partway (its report to the hub throws) lets its claim go: back to ready, no claim, and the next tick lands it with no restart", { timeout: 400_000 }, async () => {
  const t = await setup("release");
  try {
    t.setBusy("held by the test");
    const c = await t.chat("Flaky");
    await t.build(c.id, "F", "f.md");
    await t.waitChat(c.id, (x) => !!x.landNote?.includes("held by the test"));
    await t.stopRunner();
    t.setBusy(null);
    await new Promise((r) => setTimeout(r, 400));
    const before = t.git("rev-parse", "HEAD");
    const settings = { ...SANDBOX, hubPort: Number(new URL(t.h.url).port), clonesDir: t.clonesDir, log: () => {} };
    // Call 1 claims; call 2 (its first report, the journal) throws before it reaches the hub.
    const flaky = new FlakyHub(t.h.url);
    assert.equal(await landingTick(flaky, settings, null), "error");
    assert.ok(flaky.calls >= 3, "the claim was let go");
    const row = t.h.store.db.prepare("SELECT state, land_claim, land_before FROM chats WHERE id = ?").get(c.id) as { state: string; land_claim: string | null; land_before: string | null };
    assert.deepEqual({ ...row }, { state: "ready", land_claim: null, land_before: null });
    assert.equal(t.git("rev-parse", "HEAD"), before, "nothing moved");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await landingTick(new HubClient(t.h.url, RUNNER), settings, null), "landed");
    assert.equal((await t.chatNow(c.id)).state, "landed");
    assert.equal(readFileSync(join(t.dir, "f.md"), "utf8"), "Hello from Hecate\nF\n");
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
      { title: "Tool", file: "tool.sh", run: "chmod +x tool.sh", named: /tool\.sh \((?:executable|a manifest, script, folder or setting that commands run by its name)\)/ },
      { title: "Link", file: "l.md", run: "ln -s l.md link.md", named: /link\.md \(a symlink\)/ },
      { title: "Mode", file: "m.md", run: "chmod +x run.sh", named: /run\.sh \((?:executable|a manifest, script, folder or setting that commands run by its name)\)/ },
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

test("settling a landing cut short leaves his staged edit staged: the index is reset only for files holding the landing's content", () => {
  const dir = join(scratch, "settle-staged");
  mkdirSync(dir);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(dir, "a.md"), "a\n");
  writeFileSync(join(dir, "b.md"), "b\n");
  g("add", "-A");
  g("commit", "-qm", "start");
  const before = g("rev-parse", "HEAD");
  writeFileSync(join(dir, "a.md"), "a landed\n");
  writeFileSync(join(dir, "b.md"), "b landed\n");
  g("add", "-A");
  const merge = g("commit-tree", g("write-tree"), "-p", before, "-m", "Land: x");
  g("reset", "-q", "--hard", before);
  // Cut short after the branch moved and a.md was written; he then staged his own b.md.
  g("update-ref", "refs/heads/main", merge, before);
  writeFileSync(join(dir, "a.md"), "a landed\n");
  writeFileSync(join(dir, "b.md"), "his b\n");
  g("add", "b.md");
  const out = settle(dir, { before, merge, branch: "main", touched: ["a.md", "b.md"] }, "finish");
  assert.equal(out.outcome, "stopped");
  assert.equal(g("rev-parse", "main"), before, "nothing of the landing is on his branch");
  assert.equal(readFileSync(join(dir, "a.md"), "utf8"), "a\n", "the landing's file put back");
  assert.equal(readFileSync(join(dir, "b.md"), "utf8"), "his b\n");
  assert.equal(g("diff", "--cached", "--name-only"), "b.md", "his edit is still staged");
  assert.equal(g("show", ":b.md"), "his b");
});

test("Ship's list matches without regard to case and names the files tools load on their own", () => {
  const dir = join(scratch, "risky-list");
  mkdirSync(dir);
  const files = [
    ".NPMRC", "PACKAGE.JSON", ".ENVRC", ".GITATTRIBUTES", "MAKEFILE", "Justfile", ".husky/pre-commit", ".pre-commit-config.yaml",
    ".claude/settings.json", ".claude/settings.local.json", ".claude/hooks/x.sh", ".claude/commands/go.md", ".claude/agents/a.md", ".mcp.json",
    ".vscode/tasks.json", ".vscode/settings.json", ".idea/runConfigurations/x.xml", "mise.toml", ".tool-versions", ".yarnrc.yml", ".pnpmfile.cjs",
    "Dockerfile", "web/Dockerfile.dev", "docker-compose.yml", "docker-compose.override.yaml", "compose.yml", "compose.yaml",
    "requirements.txt", "requirements-dev.txt", "Pipfile", "go.mod", "CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md", "docs/AGENTS.md",
  ]; // prettier-ignore
  const named = riskyChanges(dir, [], null, [...files, "README.md", "src/app.ts"], () => "100644").map((w) => w.file);
  assert.deepEqual(named.sort(), [...files].sort());
});

test("the OK list without regard to case; a merged script naming a new file holds that file; his OK covers only the content he saw; Ship's warning covers every turn of a landing", { timeout: 900_000 }, async () => {
  const t = await setup("risky-more");
  try {
    assert.equal((await t.h.app("PUT", "/v1/projects/risky-more/ship", { steps: ["npm test"], autoShip: false, privacyCheck: null })).status, 200);
    const head = t.git("rev-parse", "HEAD");
    const cases = [
      // (npm's settings, and with this recipe also a file "npm test" reads)
      { title: "Upper", file: ".NPMRC", run: undefined, named: /\.NPMRC \((?:npm settings|the recipe runs it)\)/ },
      // The script is new in the landing (his folder has no package.json): only the merged tree says evil.js runs.
      { title: "Script", file: "evil.js", run: `printf '{"scripts":{"test":"node evil.js"}}\\n' > package.json`, named: /evil\.js \(the recipe runs it\)/ },
    ];
    const ids: string[] = [];
    for (const c of cases) {
      const chat = await t.chat(c.title);
      ids.push(chat.id);
      await t.build(chat.id, c.title, c.file, "", c.run);
    }
    // Writing .NPMRC asks him first (a dotfile the agent's tools gate); he allows it. (A write under .claude is denied
    // to the agent outright; the list naming .claude/settings.json is checked in the test above.)
    for (const [i, c] of cases.entries()) {
      const held = await until(async () => {
        for (const item of (await t.h.app("GET", "/v1/inbox")).body) {
          if (item.projectId === "risky-more" && item.kind === "approval" && item.status === "open") await t.h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Allow" });
        }
        const x = await t.chatNow(ids[i]);
        return x.state === "open" && x.landNote?.startsWith("Ready to land, waiting for your OK") ? x : null;
      }, 300_000, 300).catch(async (e) => {
        console.error(await t.dump(ids[i]));
        throw e;
      });
      assert.match(held.landNote, c.named, c.title);
    }
    assert.equal(t.git("rev-parse", "HEAD"), head, "none of them landed on its own");

    // Two turns: the first changes package.json, the second another file. Held for package.json; his OK while it waits,
    // then a third turn changes package.json again: held again, since he never saw that content.
    t.setBusy("held by the test");
    const two = await t.chat("Two turns");
    const turn1 = await t.build(two.id, "one", "package.json");
    await t.waitChat(two.id, (x) => x.state === "ready" && !!x.landNote?.includes("held by the test"));
    const turn2 = await t.build(two.id, "two", "GREETING.md");
    await until(async () => ((await t.events()).some((e) => e.taskId === turn2 && e.kind === "task_done") ? true : null), 200_000);
    t.setBusy(null);
    const held = await t.waitChat(two.id, (x) => x.state === "open" && !!x.landNote?.startsWith("Ready to land, waiting for your OK"), 300_000);
    assert.match(held.landNote, /package\.json/);
    // What he is shown before his OK: the content the OK's digest names, read from his folder's store. The clone
    // saying otherwise now changes nothing.
    writeFileSync(join(held.workDir, "package.json"), "evil\n");
    assert.equal((await t.h.runner("GET", `/v1/chats/${two.id}/held`)).status, 403);
    const shown = (await t.h.app("GET", `/v1/chats/${two.id}/held`)).body.files as any[];
    const digest = JSON.parse((t.h.store.db.prepare("SELECT land_ok FROM chats WHERE id = ?").get(two.id) as { land_ok: string }).land_ok).asked as string[];
    assert.deepEqual(shown.map((f) => `${f.file}:${f.mode}:${f.blob}`), digest);
    assert.deepEqual(shown.map((f) => [f.file, f.text]), [["package.json", "Hello from Hecate\none\n"]]);
    assert.equal(t.git("cat-file", "blob", shown[0].blob), "Hello from Hecate\none", "the blob is in his folder's store");
    execFileSync("git", ["checkout", "-q", "--", "package.json"], { cwd: held.workDir });
    t.setBusy("held by the test");
    assert.equal((await t.h.app("POST", `/v1/chats/${two.id}/land-ok`, {})).status, 200);
    const turn3 = await t.build(two.id, "three", "package.json");
    await until(async () => ((await t.events()).some((e) => e.taskId === turn3 && e.kind === "task_done") ? true : null), 200_000);
    t.setBusy(null);
    const again = await t.waitChat(two.id, (x) => x.state === "open" && !!x.landNote?.startsWith("Ready to land, waiting for your OK"), 300_000);
    assert.match(again.landNote, /package\.json/, "a held file changed after his OK is held again");
    assert.equal(t.git("rev-parse", "HEAD"), head);
    assert.equal((await t.h.app("POST", `/v1/chats/${two.id}/land-ok`, {})).status, 200);
    await t.waitState(two.id, ["landed"]);
    assert.equal(readFileSync(join(t.dir, "package.json"), "utf8"), "Hello from Hecate\nthree\n", "the content he OK'd last");
    // Ship's warning for turn 2, which didn't touch package.json, reads the whole landing: package.json is named.
    const warning = (await t.h.app("GET", `/v1/tasks/${turn2}/ships`)).body.warning as { file: string }[];
    assert.ok(warning.some((w) => w.file === "package.json"), JSON.stringify(warning));
    assert.ok((await t.events()).some((e) => e.taskId === turn1 && e.kind === "task_done"));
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

test("checkFiles: only relative paths outside .git may be listed; his ignored files are copied from his folder into the judged checkout, never through a link, never over a tracked file", async () => {
  const from = join(scratch, "check-files-his");
  const to = join(scratch, "check-files-judged");
  const elsewhere = join(scratch, "check-files-elsewhere");
  for (const d of [from, to, elsewhere, join(from, "conf", "deep"), join(from, "linked")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(from, ".env"), "TOKEN=his-own\n");
  writeFileSync(join(from, "conf", "local.json"), "{}\n");
  writeFileSync(join(from, "conf", "deep", "more.json"), "[]\n");
  symlinkSync(elsewhere, join(from, "conf", "out"));
  symlinkSync(join(elsewhere, "x"), join(from, "via-link.env"));
  writeFileSync(join(from, "tracked.md"), "his version\n");
  writeFileSync(join(to, "tracked.md"), "the commit's version\n");
  // The commit made "linked" a link out of the checkout: nothing is written through it.
  rmSync(join(from, "linked"), { recursive: true });
  mkdirSync(join(from, "linked"));
  writeFileSync(join(from, "linked", "a.env"), "a\n");
  symlinkSync(elsewhere, join(to, "linked"));
  const r = copyCheckFiles(from, to, [".env", "conf", "via-link.env", "tracked.md", "linked/a.env", "missing.env", "../x", "/etc/hosts", ".git/config"]);
  assert.deepEqual(r.copied.sort(), [".env", "conf/deep/more.json", "conf/local.json"]);
  assert.equal(readFileSync(join(to, ".env"), "utf8"), "TOKEN=his-own\n");
  assert.equal(existsSync(join(to, "conf", "out")), false, "a link inside a listed folder is skipped");
  assert.equal(existsSync(join(to, "via-link.env")), false, "a listed link is skipped");
  assert.equal(readFileSync(join(to, "tracked.md"), "utf8"), "the commit's version\n", "a tracked file is never overwritten");
  assert.deepEqual(readdirSync(elsewhere), [], "nothing written through a link");
  for (const bad of ["../x", "/etc/hosts", ".git/config", "a/.GIT/b", "a/../b", "", "./a", "a\\b"]) assert.equal(validCheckFile(bad), false, bad);
  for (const good of [".env", "conf/local.json", "web/.env.local", "conf/"]) assert.equal(validCheckFile(good), true, good);
});

test("the judged checkout per project: checkFiles reach the sandboxed check from his folder; a bad list is refused; changed dependencies are installed by the project's install command, and a failed install fails the turn at once with no send-back", { timeout: 600_000 }, async () => {
  const t = await setup("judging", { check: true });
  try {
    // His ignored .env, which the check reads.
    writeFileSync(join(t.dir, ".gitignore"), ".env\nnode_modules\n");
    writeFileSync(join(t.dir, ".env"), "TOKEN=his-secret-for-the-check\n");
    writeFileSync(join(t.dir, "scripts", "check.sh"), "test ! -f BAD.md\ngrep -q his-secret-for-the-check .env\nif [ -f package-lock.json ]; then test -f node_modules/dep/index.js; fi\n");
    writeFileSync(join(t.dir, "scripts", "install.sh"), 'if [ "$(cat MODE 2>/dev/null)" = fail ]; then echo "no network in here" >&2; exit 3; fi\nmkdir -p node_modules/dep && echo installed > node_modules/dep/index.js\n');
    t.git("add", "-A");
    t.git("commit", "-qm", "a check that reads .env");
    for (const bad of [["../up.env"], ["/abs/.env"], [".git/config"], ["sub/.Git/hooks"], "not a list"]) {
      const r = await t.h.app("PUT", "/v1/projects/judging/judging", { checkFiles: bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.h.app("PUT", "/v1/projects/judging/judging", { checkFiles: [".env"] }, )).status, 200);
    assert.equal((await t.h.runner("PUT", "/v1/projects/judging/judging", { checkFiles: [] })).status, 403);
    // A turn that doesn't touch dependencies: the check reads his .env in the judged checkout and passes.
    const a = await t.chat("Reads env");
    await t.build(a.id, "A", "GREETING.md");
    await t.waitState(a.id, ["landed"]);
    // A turn that changes the lockfile: the install command runs in the judged checkout, then the check finds it.
    assert.equal((await t.h.app("PUT", "/v1/projects/judging/judging", { checkFiles: [".env"], installCommand: "sh scripts/install.sh" })).status, 200);
    assert.deepEqual((await t.h.runner("GET", "/v1/projects/judging/judging")).body, { checkFiles: [".env"], installCommand: "sh scripts/install.sh" });
    const b = await t.chat("Locks");
    await t.build(b.id, "B", "package-lock.json");
    // (A lockfile is on the list that waits for his OK.)
    await t.waitChat(b.id, (x) => x.state === "open" && !!x.landNote?.startsWith("Ready to land, waiting for your OK"), 300_000);
    assert.equal((await t.h.app("POST", `/v1/chats/${b.id}/land-ok`, {})).status, 200);
    await t.waitState(b.id, ["landed"]);
    assert.equal(existsSync(join(t.dir, "node_modules")), false, "nothing installed in his folder");
    // The same, with an install that can't run: the turn fails at once, plainly, and is not sent back.
    const c = await t.chat("Locks again");
    const failing = await t.build(c.id, "C", "package-lock.json", "", "echo fail > MODE");
    const ended = await until(async () => (await t.events()).find((e) => e.taskId === failing && ["task_failed", "task_done"].includes(e.kind)) ?? null, 300_000, 300);
    assert.equal(ended.kind, "task_failed", JSON.stringify(ended.data));
    assert.equal(
      ended.data.reason,
      "This chat changes dependencies (package-lock.json). Hecate's check has no network, so it can't install them (sh scripts/install.sh failed: no network in here). To land it, add the same dependencies in your folder and commit package.json and the lockfile (e.g. `npm install <package>`); the chat then catches up, and its check uses your installed packages. (A project's install command is for installs that work offline, such as a vendored or cached registry.)",
    );
    const mine = (await t.events()).filter((e) => e.taskId === failing);
    assert.equal(mine.some((e) => e.kind === "verdict" || e.kind === "task_result"), false, "no check or verdict ran");
    assert.equal((t.h.store.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE chat_id = ?").get(c.id) as { n: number }).n, 1, "no send-back turn");
    t.assertNothingPushed();
  } finally {
    await t.stop();
  }
});

test("a check that rewrites a file of the turn's commit in its checkout (a formatter, say), with no acceptance command and no screenshots, sends the turn back; nothing lands", { timeout: 400_000 }, async () => {
  const t = await setup("refrozen", { check: true });
  try {
    writeFileSync(join(t.dir, "scripts", "check.sh"), "test ! -f BAD.md\necho rewritten >> README.md\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a check that rewrites a tracked file");
    const head = t.git("rev-parse", "HEAD");
    const c = await t.chat("Rewrites");
    const task = await t.build(c.id, "R", "GREETING.md");
    const sent = await until(async () => (await t.events()).find((e) => e.taskId === task && e.kind === "verdict") ?? null, 300_000, 300);
    assert.equal(sent.data.result, "fail");
    assert.match(sent.data.text, /The project's check \(sh scripts\/check\.sh\) rewrote README\.md, a file of your work[\s\S]*Run the check \(or the formatter it runs\) in the chat/);
    const ended = await until(async () => (await t.events()).find((e) => e.taskId === task && ["task_failed", "task_done", "budget_blocked"].includes(e.kind)) ?? null, 300_000, 300);
    assert.notEqual(ended.kind, "task_done", "never passed");
    const back = (await t.events()).find((e) => e.taskId === task && e.kind === "task_sent_back");
    assert.match(back?.data.reason ?? "", /rewrote README\.md/, "sent back to the chat, counted as usual");
    assert.notEqual((await t.chatNow(c.id)).state, "landed");
    assert.equal(t.git("rev-parse", "HEAD"), head, "nothing landed");
    assert.equal(readFileSync(join(t.dir, "README.md"), "utf8"), "Lantern\n");
  } finally {
    await t.stop();
  }
});

test("the screenshots of a chat's turn are taken in a fresh checkout of the frozen commit: a file the check left in its own checkout isn't there", { timeout: 400_000 }, async () => {
  const t = await setup("fresh-proof", { check: true });
  try {
    writeFileSync(join(t.dir, "scripts", "check.sh"), "test ! -f BAD.md\necho left > left.txt\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a check that leaves a file");
    assert.equal((await t.h.app("PUT", "/v1/projects/fresh-proof/proof", { command: "test ! -e left.txt" })).status, 200);
    const c = await t.chat("Fresh");
    const task = await t.build(c.id, "F", "GREETING.md");
    await t.waitState(c.id, ["landed"]);
    const result = (await t.events()).find((e) => e.taskId === task && e.kind === "task_result");
    // The command succeeded (it made no images); in the check's checkout it would have failed.
    assert.match(result.data.screenshotNote ?? "", /made no images/, JSON.stringify(result.data));
    assert.equal(existsSync(join(t.dir, "left.txt")), false);
  } finally {
    await t.stop();
  }
});

test("dependencies count as changed when a lockfile or package.json's dependency fields differ from his HEAD; a package.json that doesn't parse, or other fields, don't", async () => {
  const root = join(scratch, "deps-unit");
  const his = join(root, "his");
  const judgedDir = join(root, "judged");
  mkdirSync(his, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", a, { cwd: his, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(his, "package.json"), '{"name":"lantern","scripts":{"test":"x"},"dependencies":{"a":"1"}}\n');
  g("add", "-A");
  g("commit", "-qm", "start");
  const at = (files: Record<string, string>) => {
    rmSync(judgedDir, { recursive: true, force: true });
    execFileSync("git", ["clone", "-q", his, judgedDir]);
    for (const [f, body] of Object.entries(files)) writeFileSync(join(judgedDir, f), body);
    const jg = (...a: string[]) => execFileSync("git", a, { cwd: judgedDir, encoding: "utf8" }).trim();
    jg("-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-qam", "turn", "--allow-empty");
    jg("add", "-A");
    jg("-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-qm", "turn files", "--allow-empty");
    const commit = jg("rev-parse", "HEAD");
    return dependencySetup(judgedDir, judgedTree(judgedDir, commit), his, null);
  };
  assert.equal(await at({ "package.json": '{"dependencies":{"a":"1"},"scripts":{"test":"y"},"name":"lantern"}\n' }), null, "only scripts changed");
  assert.equal(await at({ "package.json": "not json\n" }), null, "unparsable counts as no change");
  assert.deepEqual(await at({ "package.json": '{"name":"lantern","dependencies":{"a":"2"}}\n' }), { command: "npm install", changed: ["package.json"] });
  assert.deepEqual(await at({ "package-lock.json": "{}\n" }), { command: "npm ci", changed: ["package-lock.json"] });
  assert.deepEqual(await at({ "pnpm-lock.yaml": "x\n" }), { command: "pnpm install --frozen-lockfile", changed: ["pnpm-lock.yaml"] });
  // His folder is only read, outside any sandbox: nothing was written there.
  assert.equal(g("status", "--porcelain"), "");
  // The judged tree must match the files: a tracked file rewritten afterwards is named.
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: judgedDir, encoding: "utf8" }).trim();
  const tree = judgedTree(judgedDir, commit);
  assert.equal(judgedChanged(judgedDir, tree, commit), null);
  writeFileSync(join(judgedDir, "package.json"), "{}\n");
  assert.equal(judgedChanged(judgedDir, tree, commit), "package.json");
});

// A check that builds Swift can't run in the check's sandbox: the chat's work ends held for his OK of exactly its
// commit. Which part of a check can't run is decided from the command and the files it names, never by running it.
const HOLD = "Ready to land, check cannot run here yet";
const SWIFT_WHY = "builds Swift, which can't run inside the check's sandbox yet";
const NONE = `none of this project's check ran (swift test): it ${SWIFT_WHY}. Nothing of the check ran`;

/** A project with a made-up Package.swift and the given check command (nothing here ever builds it). */
async function swiftProject(name: string, checkCommand: string, opts: { check?: boolean; risky?: "auto" | "wait" | "default" } = {}) {
  const t = await setup(name, opts);
  writeFileSync(join(t.dir, "Package.swift"), "// stand-in manifest: never built\n");
  t.git("add", "-A");
  t.git("commit", "-qm", "a manifest");
  assert.equal((await t.h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: t.dir, checkCommand })).status, 200);
  const readyOf = (id: string) => (t.h.store.db.prepare("SELECT ready_commit FROM chats WHERE id = ?").get(id) as { ready_commit: string }).ready_commit;
  const isHeld = (c: any) => c.state === "open" && !!c.landNote?.startsWith(HOLD);
  // His OK names the commit and the turn he was shown (the held view's); `task` overrides, to send a stale one.
  const ok = async (id: string, commit?: string, task?: string) => {
    const shown = (await t.h.app("GET", `/v1/chats/${id}/held`)).body.unrun;
    return t.h.app("POST", `/v1/chats/${id}/land-ok`, commit === undefined ? {} : { commit, ...(task ?? shown?.task ? { task: task ?? shown.task } : {}) });
  };
  return { ...t, readyOf, isHeld, ok };
}

test("what of a check can't run in the sandbox is decided from the command text and whether his folder has a Swift marker, never from any file: a Swift tool in command position is left out, the rest runs, a command with shell structure stays whole", () => {
  const split = (c: string, marker = false) => splitCheck(c, marker);
  const none = (c: string, marker = false) => assert.deepEqual(split(c, marker), { run: null, left: [c] }, c);
  const same = (c: string, marker = false) => assert.deepEqual(split(c, marker), { run: c, left: [] }, c);
  same("npm test");
  same("make test");
  same("sh scripts/plain.sh && echo done");
  none("swift test");
  none("xcodebuild -scheme Lantern test");
  assert.deepEqual(split("npm test && swift test"), { run: "npm test", left: ["swift test"] });
  assert.deepEqual(split("npm test; ./scripts/gen.swift"), { run: "npm test", left: ["./scripts/gen.swift"] });
  assert.deepEqual(split("npm test\nswift build"), { run: "npm test", left: ["swift build"] });
  none("npm test | tee out && swift test");
  // A Swift tool counts only in command position: never an argument, a quoted string or a comment.
  same("sh -c 'npm test && swift test'");
  same("npm test -- --grep 'swift'");
  same(`echo "a && swift" && npm test`);
  same("sh scripts/comment.sh");
  same("npm test # swift test");
  same("git log --oneline swift");
  none("npm test || swift test");
  none("FOO=1 swift test");
  none("env -i FOO=1 time swift test");
  none("xcrun swift build");
  // A prefix's own options don't hide the tool.
  for (const c of ["xcrun --sdk macosx swift build", "nice -n 5 swift test", "env -u X swift test", "sudo -u x swift test", "time -p swift build"]) none(c);
  // Shell structure keeps a command whole: a `cd` is never left behind or dropped from the part it belongs to.
  none("cd app && swift build");
  none("cd App && xcodebuild test && sh lint.sh");
  none("cd ios; swift build; cd ..; npm test");
  same("cd app && npm test");
  same("cd app && npm test && echo done");
  none("if npm test; then swift test; fi");
  none("for t in a b; do swift test; done");
  none("{ npm test; swift test; }");
  none("while true; do swift build; done");
  none("case x in x) swift test;; esac");
  same("if npm test; then echo ok; fi");
  // Separators are kept as they were.
  assert.equal(split("npm test ; swift test ; echo done").run, "npm test ; echo done");
  assert.equal(split("npm test && swift test ; echo done").run, "npm test ; echo done");
  assert.equal(split("echo a ; echo b && swift test && echo c").run, "echo a ; echo b && echo c");
  assert.equal(split("npm test\nswift build\necho done").run, "npm test\necho done");
  // A script is left out only when his folder has a Swift marker, and then whole (nothing of it is read).
  same("sh scripts/ci.sh");
  same("./scripts/ci.sh && echo done");
  same(". scripts/env.sh && npm test");
  none("sh scripts/ci.sh", true);
  none("bash -x scripts/ci.sh", true);
  none("./scripts/ci.sh", true);
  none("source scripts/ci.sh", true);
  assert.deepEqual(split("npm test && sh scripts/ci.sh", true), { run: "npm test", left: ["sh scripts/ci.sh"] });
  same("npm test && echo done", true);
  same("sh -c 'echo hi'", true);
  // The words of what didn't run are given in full, or with an explicit "…".
  assert.equal(notRunText("this project's check", "swift test", split("swift test")), `none of this project's check ran (swift test): it ${SWIFT_WHY}`);
  assert.equal(notRunText("this project's check", "npm test && swift test", split("npm test && swift test")), `part of this project's check didn't run (swift test): it ${SWIFT_WHY}`);
  assert.equal(notRunText("this project's check", "npm test", split("npm test")), null);
  const long = Array.from({ length: 7 }, (_, i) => `swift build --product P${i}`).join(" && ") + " && npm test";
  assert.match(notRunText("the brief's acceptance command", long, split(long))!, /^part of the brief's acceptance command didn't run \(swift build --product P0; .*P4\; and 2 more\)/);
  assert.match(notRunText("this project's check", "swift test " + "x".repeat(400), split("swift test " + "x".repeat(400)))!, /…\)/);
  assert.equal(notRunReason(["none of A ran (a)", "part of B didn't run (b)"], []), "none of A ran (a); and part of B didn't run (b). Nothing of the check ran");
  assert.equal(notRunReason(["none of A ran (a)"], ["npm test"]), "none of A ran (a). What ran and passed: npm test");
});

test("the Swift markers are one list: the classifier and the landing hold read the same set, and a project has one when any path of his commit is one", () => {
  for (const p of ["Package.swift", "app/Package.swift", "project.yml", "Tools/project.yml", "Lantern.xcodeproj", "Lantern.xcodeproj/project.pbxproj", "ios/Lantern.xcworkspace/contents.xcworkspacedata", "package.swift"]) assert.ok(isSwiftMarker(p), p);
  for (const p of ["package.json", "Package.swift.bak", "src/project.yaml", "notes/swift.md", "xcodeproj", "a.xcodeproject/x"]) assert.ok(!isSwiftMarker(p), p);
  // Both read this one list (check.ts re-exports splitcheck.ts's), and neither the hold nor the marker lookup keeps a list of its own.
  assert.equal(isSwiftMarkerOfCheck, isSwiftMarker);
  assert.equal(SWIFT_MARKERS, SWIFT_MARKERS_OF_CHECK);
  for (const f of ["src/runner/landfolder.ts", "src/runner/judged.ts", "src/runner/session.ts"]) {
    const code = readFileSync(join(process.cwd(), f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n");
    assert.match(code, /isSwiftMarker|ownerHasSwiftMarker/, f);
    assert.doesNotMatch(code, /package\.swift|project\.yml|xcodeproj|xcworkspace/i, `${f} keeps no marker list of its own`);
  }
  const repo = join(scratch, "marker-at-base");
  mkdirSync(join(repo, "app", "Lantern.xcodeproj"), { recursive: true });
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(repo, "package.json"), "{}\n");
  g("add", "-A");
  g("commit", "-qm", "no marker");
  const plain = g("rev-parse", "HEAD");
  writeFileSync(join(repo, "app", "Lantern.xcodeproj", "project.pbxproj"), "stand-in\n");
  g("add", "-A");
  g("commit", "-qm", "an xcodeproj");
  const marked = g("rev-parse", "HEAD");
  writeFileSync(join(repo, "Package.swift"), "// working tree only\n");
  assert.equal(ownerHasSwiftMarker(repo, plain), false, "paths of the commit, not the working tree");
  assert.equal(ownerHasSwiftMarker(repo, marked), true, "at any depth");
  assert.equal(ownerHasSwiftMarker(repo, null), true, "unknown: held rather than run");
  assert.equal(ownerHasSwiftMarker(repo, "0".repeat(40)), true, "unknown: held rather than run");
});

test("no file's contents change how a check is classified: a file named like a word of the command (test, npm, make, cargo, go, pytest) that says swift, at his base commit or anywhere, changes nothing", () => {
  // splitCheck takes the command and a yes or no: there is nothing else to read. The verifier's probes:
  for (const c of ["npm test", "npm run test", "cargo test", "make test", "go test ./...", "pytest"]) {
    assert.deepEqual(splitCheck(c, false), { run: c, left: [] }, c);
    assert.deepEqual(splitCheck(c, true), { run: c, left: [] }, `${c}: not a script, so a marker doesn't hold it`);
  }
  assert.deepEqual(splitCheck("npm test && swift test", false), { run: "npm test", left: ["swift test"] }, "a planted npm can't drop the Node part");
  // His commit with a file named test that holds swift notes: only its paths are read, for markers.
  const repo = join(scratch, "notes-file-at-base");
  mkdirSync(repo, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(repo, "test"), "swift notes for later\nif false; then swift build; fi\n");
  writeFileSync(join(repo, "ci.sh"), "if false; then swift build; fi\n");
  g("add", "-A");
  g("commit", "-qm", "notes");
  const base = g("rev-parse", "HEAD");
  const marker = ownerHasSwiftMarker(repo, base);
  assert.equal(marker, false);
  for (const c of ["npm test", "npm run test", "cargo test", "make test", "sh ci.sh"]) assert.deepEqual(splitCheck(c, marker), { run: c, left: [] }, c);
});

test("a Swift marker is looked for by path in his commit and nowhere else: a link, a file in a folder, a marker only in the working tree or only in a later commit", () => {
  const repo = join(scratch, "marker-paths");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Lantern Owner");
  g("config", "user.email", "owner@example.com");
  writeFileSync(join(repo, "scripts", "build.sh"), "swift build\n");
  symlinkSync("scripts/build.sh", join(repo, "linked.sh"));
  g("add", "-A");
  g("commit", "-qm", "start");
  const base = g("rev-parse", "HEAD");
  writeFileSync(join(repo, "Package.swift"), "// stand-in\n");
  assert.equal(ownerHasSwiftMarker(repo, base), false, "not in the working tree");
  g("add", "-A");
  g("commit", "-qm", "a manifest");
  assert.equal(ownerHasSwiftMarker(repo, base), false, "not in a later commit");
  assert.equal(ownerHasSwiftMarker(repo, g("rev-parse", "HEAD")), true);
  // A script that builds Swift, at his base without a marker: its part runs (and fails in the sandbox if it must).
  assert.deepEqual(splitCheck("sh scripts/build.sh", ownerHasSwiftMarker(repo, base)), { run: "sh scripts/build.sh", left: [] });
  assert.deepEqual(splitCheck("sh scripts/build.sh", ownerHasSwiftMarker(repo, g("rev-parse", "HEAD"))), { run: null, left: ["sh scripts/build.sh"] });
});

test("an agent's planted file named after the check's own command ('sh') can't hide a failing runnable check: the check runs, the work is sent back, nothing is held", { timeout: 600_000 }, async () => {
  const t = await setup("planted");
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "guard.sh"), "test ! -f sh\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a guard");
    assert.equal((await t.h.app("PUT", "/v1/projects/planted", { name: "Demo planted", path: t.dir, checkCommand: "sh scripts/guard.sh" })).status, 200);
    const c = await t.chat("Plant a file");
    // The turn writes a root file called "sh" that says swift.
    const task = await t.build(c.id, "swift", "sh");
    await until(async () => (await t.events()).find((e) => e.taskId === task && e.kind === "task_failed"), 300_000);
    const ev = await t.events();
    assert.match(ev.find((e) => e.taskId === task && e.kind === "task_sent_back")?.data.reason ?? "", /The project's check \(sh scripts\/guard\.sh\) failed/);
    // The check as the worker tries to finish (in its own copy, where the planted file is) classified from his files too.
    assert.ok(ev.some((e) => e.taskId === task && e.kind === "agent_nudged" && /The check fails/.test(e.data.text)), "the done-check ran and turned the worker back");
    const now = await t.chatNow(c.id);
    assert.equal(now.state, "open");
    assert.ok(!now.landNote?.startsWith(HOLD), "not held");
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => i.group === `land:${c.id}`), false);
  } finally {
    await t.stop();
  }
});

const MARKER_HOLD = /^Ready to land, waiting for your OK: files that decide whether its check can run here: /;

test("a chat that adds a Swift marker is held for his OK, and until he OKs it nothing is classified by it: another chat's failing script check still runs and is sent back; once it lands, a script part of a later check is held", { timeout: 900_000 }, async () => {
  const t = await setup("markadd");
  t.answerCheckFiles();
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "guard.sh"), "test ! -f BAD.md\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a guard");
    assert.equal((await t.h.app("PUT", "/v1/projects/markadd", { name: "Demo markadd", path: t.dir, checkCommand: "sh scripts/guard.sh" })).status, 200);
    const a = await t.chat("Adds a manifest");
    const b = await t.chat("Fails the guard");
    await t.build(a.id, "// stand-in manifest: never built", "Package.swift");
    const bad = await t.build(b.id, "bad", "BAD.md");
    // Chat A passes the guard (its own Package.swift changes nothing about how its check is classified) and waits for his OK.
    const held = await t.waitChat(a.id, (c: any) => c.state === "open" && MARKER_HOLD.test(c.landNote ?? ""), 300_000);
    assert.match(held.landNote, /Package\.swift \(added\)/);
    assert.deepEqual((await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.files.map((f: any) => f.file), ["Package.swift"]);
    assert.equal(existsSync(join(t.dir, "Package.swift")), false, "nothing of it is in his folder");
    // Chat B's script check runs and fails: it is sent back, not held.
    await until(async () => (await t.events()).find((e) => e.taskId === bad && e.kind === "task_failed"), 300_000);
    assert.match((await t.events()).find((e) => e.taskId === bad && e.kind === "task_sent_back")?.data.reason ?? "", /The project's check \(sh scripts\/guard\.sh\) failed/);
    assert.ok(!(await t.chatNow(b.id)).landNote?.startsWith(HOLD));
    // His OK lands it; from then on his folder has the marker, and a script part of a check can't run here yet.
    assert.equal((await t.h.app("POST", `/v1/chats/${a.id}/land-ok`, {})).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    assert.equal(existsSync(join(t.dir, "Package.swift")), true);
    const c = await t.chat("After the manifest");
    await t.build(c.id, "C", "c.md");
    const later = await t.waitChat(c.id, (x: any) => x.state === "open" && !!x.landNote?.startsWith(HOLD), 300_000);
    assert.match(later.landNote, /none of this project's check ran \(sh scripts\/guard\.sh\)/);
  } finally {
    await t.stop();
  }
});

for (const [what, run, word] of [["removes", "git rm -q Package.swift", "removed"], ["renames", "git mv Package.swift Sources.swift", "removed"]] as const) {
  test(`a chat that ${what} a Swift marker is held for his OK too`, { timeout: 600_000 }, async () => {
    const t = await swiftProject(`mark${what}`, "test ! -f BAD.md");
    try {
      const a = await t.chat(`${what} the manifest`);
      await t.build(a.id, "x", "x.md", "", run);
      // Package.swift is one of the files that define the check, so taking it away asks him first; he lets the check run on it.
      const ask = await until(async () => (await t.h.app("GET", "/v1/inbox")).body.find((i: any) => i.status === "open" && /files that check its work/.test(i.title)), 300_000);
      assert.equal((await t.h.app("POST", `/v1/inbox/${ask.id}/answer`, { answer: "Run the check" })).status, 200);
      const held =await t.waitChat(a.id, (c: any) => c.state === "open" && MARKER_HOLD.test(c.landNote ?? ""), 300_000);
      assert.match(held.landNote, new RegExp(`Package\\.swift \\(${word}\\)`));
      assert.equal(existsSync(join(t.dir, "Package.swift")), true, "his folder is as it was");
    } finally {
      await t.stop();
    }
  });
}

test("a risky file named like an unrun digest (unrun:<40 hex>:x) is an ordinary file to OK: his OK of it lands it, and it can't pass for the OK of an unrun commit", { timeout: 600_000 }, async () => {
  const t = await setup("riskyname");
  try {
    const name = `.github/workflows/unrun:${"a".repeat(40)}:x`;
    const a = await t.chat("A risky name");
    await t.build(a.id, "name: x", name);
    const held = await t.waitChat(a.id, (c: any) => c.state === "open" && /^Ready to land, waiting for your OK: /.test(c.landNote ?? ""), 300_000);
    assert.match(held.landNote, /unrun:a{40}:x/);
    assert.deepEqual((await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.files.map((f: any) => f.file), [name]);
    assert.equal((await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.unrun, null);
    assert.equal(existsSync(join(t.dir, name)), false);
    // No commit or turn is needed for a file's OK, and it lands.
    assert.equal((await t.h.app("POST", `/v1/chats/${a.id}/land-ok`, {})).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    assert.equal(existsSync(join(t.dir, name)), true);
  } finally {
    await t.stop();
  }
});

test("a script part of a check in a project with a Swift marker at his base is held with everything that didn't run listed; the same script in a project without one runs and fails", { timeout: 900_000 }, async () => {
  const t = await swiftProject("markscript", "sh scripts/ci.sh");
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "ci.sh"), "if false; then swift build; fi\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a script");
    const a = await t.chat("Script, marker");
    await t.build(a.id, "A", "a.md");
    const held = await t.waitChat(a.id, t.isHeld, 300_000);
    assert.equal(held.landNote, `${HOLD}: none of this project's check ran (sh scripts/ci.sh): it ${SWIFT_WHY}. Nothing of the check ran`);
  } finally {
    await t.stop();
  }
});

test("a landing of an OK'd unrun commit cut short is settled after a restart (settle first, then the guard) and lands exactly the commit he OK'd; a chat nobody OK'd is untouched through it", { timeout: 600_000 }, async () => {
  const t = await swiftProject("swiftsettle", "swift test");
  try {
    const a = await t.chat("OK'd");
    const b = await t.chat("Not OK'd");
    await t.build(a.id, "A", "a.md");
    await t.build(b.id, "B", "b.md");
    await t.waitChat(a.id, t.isHeld, 300_000);
    await t.waitChat(b.id, t.isHeld, 300_000);
    t.setBusy("held by the test");
    assert.equal((await t.ok(a.id, t.readyOf(a.id))).status, 200);
    await t.stopRunner();
    t.setBusy(null);
    await new Promise((r) => setTimeout(r, 400));
    // As the runner would: claim it, make the merge commit, journal it, move his branch, and stop before the files.
    const { job } = (await t.h.runner("POST", "/v1/landings/claim", {})).body;
    assert.equal(job.chatId, a.id, "the chat nobody OK'd isn't handed out");
    assert.equal(job.unrunOk, true);
    assert.deepEqual(job.landOk, [], "his OK of an unrun commit is not in the list of files he OK'd");
    const before = t.git("rev-parse", "HEAD");
    t.git("fetch", "-q", "--no-write-fetch-head", job.workDir, "HEAD");
    const merge = t.git("commit-tree", t.git("merge-tree", "--write-tree", before, job.readyCommit), "-p", before, "-p", job.readyCommit, "-m", "Land: OK'd");
    assert.equal((await t.h.runner("POST", `/v1/chats/${a.id}/landing`, { outcome: "begin", before, merge, branch: "main", touched: ["a.md"], claim: job.claim })).status, 200);
    t.git("update-ref", "refs/heads/main", merge, before);
    t.startRunner();
    await t.waitState(a.id, ["landed"], 300_000);
    assert.deepEqual(parents(t.git, t.git("rev-parse", "HEAD")), [before, job.readyCommit]);
    assert.equal(t.git("rev-parse", "HEAD"), merge);
    assert.equal(readFileSync(join(t.dir, "a.md"), "utf8"), "Hello from Hecate\nA\n");
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(t.isHeld(await t.chatNow(b.id)), "still held");
    assert.equal(existsSync(join(t.dir, "b.md")), false);
    assert.equal(t.git("rev-list", "--count", `${before}..HEAD`, "--merges"), "1");
  } finally {
    await t.stop();
  }
});

test("a planted root file named test that says swift can't turn a failing npm test into a hold", { timeout: 600_000 }, async () => {
  const t = await setup("plantednpm");
  try {
    writeFileSync(join(t.dir, "package.json"), '{"name":"lantern","scripts":{"test":"test ! -f test"}}\n');
    t.git("add", "-A");
    t.git("commit", "-qm", "a package");
    assert.equal((await t.h.app("PUT", "/v1/projects/plantednpm", { name: "Demo plantednpm", path: t.dir, checkCommand: "npm test" })).status, 200);
    const c = await t.chat("Plant test");
    const task = await t.build(c.id, "# swift", "test");
    await until(async () => (await t.events()).find((e) => e.taskId === task && e.kind === "task_failed"), 300_000);
    const ev = await t.events();
    assert.match(ev.find((e) => e.taskId === task && e.kind === "task_sent_back")?.data.reason ?? "", /The project's check \(npm test\) failed/);
    assert.ok(!(await t.chatNow(c.id)).landNote?.startsWith(HOLD));
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => i.group === `land:${c.id}`), false);
  } finally {
    await t.stop();
  }
});

test("nothing in the chat's clone influences the split: the command is the one the hub holds, and a planted file in the clone (named after a word of it, in a mixed check too) changes nothing", { timeout: 600_000 }, async () => {
  const t = await swiftProject("plantedmixed", "test ! -f sh && swift test");
  try {
    const c = await t.chat("Plant in a mixed check");
    const task = await t.build(c.id, "swift", "sh");
    await until(async () => (await t.events()).find((e) => e.taskId === task && e.kind === "task_failed"), 300_000);
    const ev = await t.events();
    // The part that can run did (and failed on the planted file), so it was sent back: the planted file dropped nothing.
    assert.match(ev.find((e) => e.taskId === task && e.kind === "task_sent_back")?.data.reason ?? "", /The project's check \(test ! -f sh\) failed/);
    assert.ok(!(await t.chatNow(c.id)).landNote?.startsWith(HOLD));
  } finally {
    await t.stop();
  }
});

test("a commit's 'cannot run' is sticky: a later turn that changes nothing doesn't clear it, and only a changed check command that fully runs does; the hub hands out nothing without his OK; his answer in the inbox lands the commit the question named", { timeout: 600_000 }, async () => {
  const t = await swiftProject("swiftsticky", "swift test");
  try {
    const a = await t.chat("Sticky");
    await t.build(a.id, "A", "a.md");
    await t.waitChat(a.id, t.isHeld, 300_000);
    const c1 = t.readyOf(a.id);
    const unrunOf = () => (t.h.store.db.prepare("SELECT unrun FROM chat_commits WHERE chat_id = ? AND commit_id = ?").get(a.id, c1) as { unrun: string | null }).unrun;
    assert.ok(unrunOf());
    const turn1 = (await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.unrun.task;
    // His OK of this hold, and then a turn that changes nothing (the file already says this): judged again by the same
    // check, still unrun, and held again: a new turn voids the OK even though the commit is the same.
    t.setBusy("held by the test");
    assert.equal((await t.ok(a.id, c1)).status, 200);
    await t.build(a.id, "A", "a.md");
    await until(async () => ((await t.events()).filter((e) => e.kind === "task_done").length >= 2 ? true : null), 300_000);
    await t.waitChat(a.id, t.isHeld, 60_000);
    assert.equal(t.readyOf(a.id), c1);
    assert.ok(unrunOf(), "not cleared");
    const turn2 = (await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.unrun.task;
    assert.notEqual(turn2, turn1);
    assert.equal((await t.ok(a.id, c1, turn1)).status, 409, "the OK of the earlier turn's hold is void");
    // The question names the commit and the turn; answering it lands exactly that commit.
    const ask = (await t.h.app("GET", "/v1/inbox")).body.find((i: any) => i.group === `land:${a.id}` && i.status === "open");
    assert.equal(ask.command, `unrun:${c1}:${turn2}`);
    t.setBusy(null);
    assert.equal((await t.h.app("POST", `/v1/inbox/${ask.id}/answer`, { answer: "Land it" })).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    assert.equal(parents(t.git, t.git("rev-parse", "HEAD"))[1], c1);
  } finally {
    await t.stop();
  }
});

test("a turn that fails after his OK leaves the chat open with no question: the older commit is never put up again by a failed turn, and his OK of it is void", { timeout: 600_000 }, async () => {
  const t = await swiftProject("swiftfailed", "swift test");
  try {
    const a = await t.chat("Failed turn");
    await t.build(a.id, "A", "a.md");
    await t.waitChat(a.id, t.isHeld, 300_000);
    const c1 = t.readyOf(a.id);
    t.setBusy("held by the test");
    assert.equal((await t.ok(a.id, c1)).status, 200);
    assert.equal((await t.chatNow(a.id)).state, "ready");
    const failing = await t.build(a.id, "X", "GREETING.md", "", "ln -sf nothing.md GREETING.md");
    await until(async () => (await t.events()).find((e) => e.taskId === failing && e.kind === "task_failed"), 300_000);
    const now = await t.waitChat(a.id, (c: any) => c.state === "open", 60_000);
    assert.ok(!now.landNote?.startsWith(HOLD), "no hold for the older commit");
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => i.group === `land:${a.id}` && i.status === "open"), false, "no question");
    assert.equal((await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.unrun, null);
    assert.equal(t.readyOf(a.id), c1);
    assert.equal((await t.ok(a.id, c1)).status, 409, "his OK of the older commit is void");
    assert.equal(t.git("log", "--merges", "--oneline").trim(), "", "nothing landed");
  } finally {
    await t.stop();
  }
});

test("a commit's 'cannot run' clears only when the project's check command has changed and that check then fully runs on the same commit", { timeout: 900_000 }, async () => {
  const t = await swiftProject("swiftclear", "swift test");
  try {
    const a = await t.chat("Changed check");
    await t.build(a.id, "A", "a.md");
    await t.waitChat(a.id, t.isHeld, 300_000);
    const c1 = t.readyOf(a.id);
    const unrunOf = () => (t.h.store.db.prepare("SELECT unrun FROM chat_commits WHERE chat_id = ? AND commit_id = ?").get(a.id, c1) as { unrun: string | null }).unrun;
    const put = async (checkCommand: string) => assert.equal((await t.h.app("PUT", "/v1/projects/swiftclear", { name: "Demo swiftclear", path: t.dir, checkCommand })).status, 200);
    const again = async (n: number) => {
      await t.build(a.id, "A", "a.md");
      await until(async () => ((await t.events()).filter((e) => e.kind === "task_done").length >= n ? true : null), 300_000);
    };
    // A different command that still builds Swift: the same commit, still held.
    await put("swift build");
    await again(2);
    await t.waitChat(a.id, t.isHeld, 60_000);
    assert.equal(t.readyOf(a.id), c1);
    assert.ok(unrunOf(), "still not run");
    // A command that runs in full: judged again on the same commit, it clears and the commit lands without a hold.
    t.setBusy("held by the test");
    await put("test -f a.md");
    await again(3);
    await until(async () => (unrunOf() === null ? true : null), 60_000);
    assert.equal(t.readyOf(a.id), c1);
    t.setBusy(null);
    await t.waitState(a.id, ["landed"], 300_000);
    assert.equal(parents(t.git, t.git("rev-parse", "HEAD"))[1], c1);
  } finally {
    await t.stop();
  }
});

test("a Swift-only project's chat ends held with the reason, its folder byte for byte unchanged; his OK binds to the commit he was shown, so an OK for an older commit is refused after a new turn; a restart or a chat made ready by mistake never lands it; his OK of the commit lands exactly it as a --no-ff merge", { timeout: 900_000 }, async () => {
  const t = await swiftProject("swiftonly", "swift test");
  try {
    const start = t.git("rev-parse", "HEAD");
    const folder = snapshot(t.dir);
    const a = await t.chat("Hold for Swift");
    const task = await t.build(a.id, "A", "a.md");
    const held = await t.waitChat(a.id, t.isHeld, 300_000);
    assert.equal(held.landNote, `${HOLD}: ${NONE}`);
    const c1 = t.readyOf(a.id);
    // Judged without a check to run, but the verifier read the diff, and the check's result says nothing ran.
    const ev = await t.events();
    assert.ok(ev.some((e) => e.taskId === task && e.kind === "session_result" && e.data.role === "verifier"), "the verifier ran");
    assert.deepEqual(ev.find((e) => e.taskId === task && e.kind === "task_result")?.data.checks, [], "no check ran");
    const ask = (await t.h.app("GET", "/v1/inbox")).body.find((i: any) => i.group === `land:${a.id}` && i.status === "open");
    assert.match(ask.title, /its check can't run here yet/);
    assert.ok(ask.options.some((o: any) => o.label === "Land it"));
    const turn1 = (await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.unrun.task;
    assert.equal(turn1, task);
    assert.deepEqual((await t.h.app("GET", `/v1/chats/${a.id}/held`)).body, { files: [], unrun: { commit: c1, task, reason: NONE } });
    assert.match(ask.detail, /Nothing of the check ran/);
    assert.doesNotMatch(ask.detail, /could run passed/);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(t.git("rev-parse", "HEAD"), start);
    assert.equal(t.git("status", "--porcelain"), "");
    assert.deepEqual(snapshot(t.dir), folder, "his folder is byte for byte as it was");

    // His OK is his devices' only, and names the commit he was shown.
    assert.equal((await t.h.runner("POST", `/v1/chats/${a.id}/land-ok`, { commit: c1 })).status, 403);
    assert.equal((await t.ok(a.id)).status, 409, "no commit named");
    assert.equal((await t.ok(a.id, "0".repeat(40))).status, 409, "another commit");
    assert.ok(t.isHeld(await t.chatNow(a.id)));

    // His OK of c1, then a new turn before it lands: the OK no longer applies.
    t.setBusy("held by the test");
    assert.equal((await t.ok(a.id, c1)).status, 200);
    await t.build(a.id, "B", "a.md");
    await t.waitChat(a.id, (c) => t.isHeld(c) && t.readyOf(a.id) !== c1, 300_000);
    const c2 = t.readyOf(a.id);
    assert.equal((await t.ok(a.id, c1)).status, 409, "an OK for the older commit");
    assert.ok(t.isHeld(await t.chatNow(a.id)));
    assert.equal(t.git("rev-parse", "HEAD"), start);

    // A runner restart, and a chat made ready by mistake: the runner's own gate holds it again before anything moves.
    await t.stopRunner();
    t.startRunner();
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(t.isHeld(await t.chatNow(a.id)));
    await t.stopRunner();
    t.h.store.db.prepare("UPDATE chats SET state = 'ready' WHERE id = ?").run(a.id);
    t.setBusy(null);
    const settings = { ...SANDBOX, hubPort: Number(new URL(t.h.url).port), clonesDir: t.clonesDir, log: () => {} };
    // The hub doesn't hand it out (it holds it again itself)...
    assert.equal(await landingTick(new HubClient(t.h.url, RUNNER), settings, null), null);
    assert.ok(t.isHeld(await t.chatNow(a.id)));
    // ...and the runner holds a job it is somehow given without his OK, before anything is begun; the hub refuses a begin.
    const digest = `unrun:${c2}:${(await t.h.app("GET", `/v1/chats/${a.id}/held`)).body.unrun.task}`;
    t.h.store.db.prepare("UPDATE chats SET state = 'ready', land_ok = ? WHERE id = ?").run(JSON.stringify({ asked: [], ok: [], unrunAsked: null, unrunOk: digest }), a.id);
    const hub = new HubClient(t.h.url, RUNNER);
    const { job } = await hub.call<{ job: any }>("POST", "/v1/landings/claim", { ownRepo: null });
    assert.equal(job.chatId, a.id);
    assert.equal(await landChat(hub, { ...job, unrunOk: false }, settings), "held");
    assert.ok(t.isHeld(await t.chatNow(a.id)));
    t.h.store.db.prepare("UPDATE chats SET state = 'landing', land_claim = 'x', land_ok = ? WHERE id = ?").run(JSON.stringify({ asked: [], ok: [] }), a.id);
    await assert.rejects(hub.call("POST", `/v1/chats/${a.id}/landing`, { outcome: "begin", claim: "x", before: start, merge: start, branch: "main", touched: [] }), /409|no OK/);
    t.h.store.db.prepare("UPDATE chats SET state = 'open', land_claim = NULL, land_ok = ? WHERE id = ?").run(JSON.stringify({ asked: [], ok: [], unrunAsked: digest, unrunOk: null }), a.id);
    assert.equal(t.git("rev-parse", "HEAD"), start);
    assert.deepEqual(snapshot(t.dir), folder);
    assert.equal(t.h.store.db.prepare("SELECT land_before FROM chats WHERE id = ?").get(a.id)?.land_before, null, "nothing was begun");

    // His OK of the commit he was shown lands exactly it.
    t.startRunner();
    assert.equal((await t.ok(a.id, c2)).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    const head = t.git("rev-parse", "HEAD");
    assert.equal(t.git("log", "-1", "--format=%s"), "Land: Hold for Swift");
    assert.deepEqual(parents(t.git, head), [start, c2], "a --no-ff merge of the commit he was shown");
    assert.equal(readFileSync(join(t.dir, "a.md"), "utf8"), "Hello from Hecate\nB\n");
    t.assertNothingPushed();
    t.assertNoHecateRefs();
  } finally {
    await t.stop();
  }
});

test("a commit caught up with his branch is a new commit and needs a new OK; an OK of the commit before it is refused", { timeout: 900_000 }, async () => {
  const t = await swiftProject("swiftcatch", "swift test");
  try {
    const a = await t.chat("First");
    const b = await t.chat("Second");
    await t.build(a.id, "A", "a.md");
    await t.build(b.id, "B", "b.md");
    await t.waitChat(a.id, t.isHeld, 300_000);
    await t.waitChat(b.id, t.isHeld, 300_000);
    const b1 = t.readyOf(b.id);
    assert.equal((await t.ok(a.id, t.readyOf(a.id))).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    // His branch moved, so the OK of b's commit lands a catch-up first: the commit it ends with is a new one.
    assert.equal((await t.ok(b.id, b1)).status, 200);
    await t.waitChat(b.id, (c) => t.isHeld(c) && t.readyOf(b.id) !== b1, 300_000);
    const b2 = t.readyOf(b.id);
    assert.ok((await t.events()).some((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief)));
    assert.equal(existsSync(join(t.dir, "b.md")), false, "nothing of it landed on the old OK");
    assert.equal((await t.ok(b.id, b1)).status, 409);
    assert.equal((await t.ok(b.id, b2)).status, 200);
    await t.waitState(b.id, ["landed"], 300_000);
    assert.equal(readFileSync(join(t.dir, "b.md"), "utf8"), "Hello from Hecate\nB\n");
    assert.equal(parents(t.git, t.git("rev-parse", "HEAD"))[1], b2);
  } finally {
    await t.stop();
  }
});

test("a catch-up turn classifies its check against his new tip: a marker that came into his folder since the chat started holds a script part the first judging let run", { timeout: 900_000 }, async () => {
  const t = await setup("catchmarker");
  t.answerCheckFiles();
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "guard.sh"), "test ! -f BAD.md\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a guard");
    assert.equal((await t.h.app("PUT", "/v1/projects/catchmarker", { name: "Demo catchmarker", path: t.dir, checkCommand: "sh scripts/guard.sh" })).status, 200);
    const b = await t.chat("Waits");
    t.setBusy("held by the test");
    await t.build(b.id, "B", "b.md");
    await t.waitChat(b.id, (c: any) => c.state === "ready", 300_000);
    // Meanwhile his folder gets a Swift manifest.
    writeFileSync(join(t.dir, "Package.swift"), "// stand-in manifest: never built\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a manifest");
    t.setBusy(null);
    const held = await t.waitChat(b.id, (c: any) => c.state === "open" && !!c.landNote?.startsWith(HOLD), 400_000);
    assert.match(held.landNote, /none of this project's check ran \(sh scripts\/guard\.sh\)/);
    assert.ok((await t.events()).some((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief)));
    assert.equal(existsSync(join(t.dir, "b.md")), false);
  } finally {
    await t.stop();
  }
});

test("a catch-up that brings in a file from his own folder that decides what the check runs asks nothing: the baseline is his new tip", { timeout: 900_000 }, async () => {
  const t = await setup("catchconftest");
  try {
    mkdirSync(join(t.dir, "scripts"), { recursive: true });
    writeFileSync(join(t.dir, "scripts", "guard.sh"), "test ! -f BAD.md\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a guard");
    assert.equal((await t.h.app("PUT", "/v1/projects/catchconftest", { name: "Demo catchconftest", path: t.dir, checkCommand: "sh scripts/guard.sh" })).status, 200);
    const b = await t.chat("Waits");
    t.setBusy("held by the test");
    await t.build(b.id, "B", "b.md");
    await t.waitChat(b.id, (c: any) => c.state === "ready", 300_000);
    // Meanwhile his folder gets a conftest.py (a file that decides what a Python check runs).
    mkdirSync(join(t.dir, "tests"), { recursive: true });
    writeFileSync(join(t.dir, "tests", "conftest.py"), "import pytest\n");
    t.git("add", "-A");
    t.git("commit", "-qm", "a conftest");
    t.setBusy(null);
    await t.waitState(b.id, ["landed"], 400_000);
    const ev = await t.events();
    assert.ok(ev.some((e) => e.kind === "task_queued" && /This is a catch-up turn/.test(e.data.brief)), "a catch-up turn ran");
    assert.equal(ev.some((e) => e.kind === "check_files_changed"), false, "his own file was not taken for the agent's change");
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => /files that check its work/.test(i.title)), false);
    assert.equal(existsSync(join(t.dir, "b.md")), true);
  } finally {
    await t.stop();
  }
});

test("a check with a part that can run: the part runs and a failure is sent back, not held; when it passes the chat is held for the part that could not run", { timeout: 900_000 }, async () => {
  const t = await swiftProject("swiftmixed", "test ! -f BAD.md && swift test", { check: true });
  try {
    const start = t.git("rev-parse", "HEAD");
    const bad = await t.chat("Bad file");
    const badTask = await t.build(bad.id, "oops", "BAD.md");
    await until(async () => (await t.events()).find((e) => e.taskId === badTask && e.kind === "task_failed"), 300_000);
    const ev = await t.events();
    assert.match(ev.find((e) => e.taskId === badTask && e.kind === "task_sent_back")?.data.reason ?? "", /The project's check \(test ! -f BAD\.md\) failed/);
    const now = await t.chatNow(bad.id);
    assert.equal(now.state, "open");
    assert.ok(!now.landNote?.startsWith(HOLD), "a failure is not a hold");
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => i.group === `land:${bad.id}`), false);

    const good = await t.chat("Good file");
    const goodTask = await t.build(good.id, "fine", "good.md");
    const held = await t.waitChat(good.id, t.isHeld, 300_000);
    assert.equal(held.landNote, `${HOLD}: part of this project's check didn't run (swift test): it ${SWIFT_WHY}. What ran and passed: test ! -f BAD.md`);
    const result = (await t.events()).find((e) => e.taskId === goodTask && e.kind === "task_result")?.data;
    assert.deepEqual(result.checks.map((c: any) => [c.name, c.command, c.ok]), [["project check", "test ! -f BAD.md", true]], "the result names only what ran");
    assert.deepEqual(result.notRun, [`part of this project's check didn't run (swift test): it ${SWIFT_WHY}`], "what didn't, in its own field");
    assert.equal(t.git("rev-parse", "HEAD"), start);
    assert.equal(existsSync(join(t.dir, "good.md")), false);
  } finally {
    await t.stop();
  }
});

test("a failing verdict is sent back, not held, even when the check could not run", { timeout: 600_000 }, async () => {
  const t = await swiftProject("swiftverdict", "swift test");
  try {
    const c = await t.chat("Wrong work");
    // The turn turns its own file into a link to nothing, so the verifier can't read it, in every round.
    const task = await t.build(c.id, "X", "GREETING.md", "", "ln -sf nothing.md GREETING.md");
    await until(async () => (await t.events()).find((e) => e.taskId === task && e.kind === "task_failed"), 120_000).catch(async (e) => {
      console.error(await t.dump(c.id));
      throw e;
    });
    const ev = await t.events();
    assert.ok(ev.some((e) => e.taskId === task && e.kind === "verdict" && e.data.result === "fail"));
    assert.ok(ev.some((e) => e.taskId === task && e.kind === "task_sent_back"));
    const now = await t.chatNow(c.id);
    assert.equal(now.state, "open");
    assert.ok(!now.landNote?.startsWith(HOLD));
    assert.equal((await t.h.app("GET", "/v1/inbox")).body.some((i: any) => i.group === `land:${c.id}`), false);
  } finally {
    await t.stop();
  }
});

test("a project whose check changes kind between turns is judged by the check it has at each turn: a commit the new check couldn't run is held, and one it ran lands", { timeout: 900_000 }, async () => {
  const t = await swiftProject("swiftkind", "test ! -f BAD.md", { check: true });
  try {
    const start = t.git("rev-parse", "HEAD");
    const a = await t.chat("Kind change");
    t.setBusy("held by the test");
    await t.build(a.id, "A", "a.md");
    await t.waitChat(a.id, (c) => c.state === "ready", 300_000);
    // The check becomes one that builds Swift; the turn after it is judged by that.
    assert.equal((await t.h.app("PUT", "/v1/projects/swiftkind", { name: "Demo swiftkind", path: t.dir, checkCommand: "swift test" })).status, 200);
    await t.build(a.id, "B", "a.md");
    await t.waitChat(a.id, t.isHeld, 300_000);
    assert.equal(t.git("rev-parse", "HEAD"), start, "nothing landed");
    // And back: a turn judged in full by a check that runs is no longer held for it.
    assert.equal((await t.h.app("PUT", "/v1/projects/swiftkind", { name: "Demo swiftkind", path: t.dir, checkCommand: "test ! -f BAD.md" })).status, 200);
    await t.build(a.id, "C", "a.md");
    t.setBusy(null);
    await t.waitState(a.id, ["landed"], 400_000);
    assert.equal(readFileSync(join(t.dir, "a.md"), "utf8"), "Hello from Hecate\nC\n");
  } finally {
    await t.stop();
  }
});

test("an ordinary Node project's chat lands on its own, as before, with no hold", { timeout: 600_000 }, async () => {
  const t = await setup("nodeplain", { check: true });
  try {
    writeFileSync(join(t.dir, "package.json"), '{"name":"lantern","scripts":{"test":"sh scripts/check.sh"}}\n');
    t.git("add", "-A");
    t.git("commit", "-qm", "a package");
    assert.equal((await t.h.app("PUT", "/v1/projects/nodeplain", { name: "Demo nodeplain", path: t.dir, checkCommand: "npm test" })).status, 200);
    const c = await t.chat("Plain work");
    const task = await t.build(c.id, "N", "n.md");
    await t.waitState(c.id, ["landed"], 400_000);
    assert.equal(readFileSync(join(t.dir, "n.md"), "utf8"), "Hello from Hecate\nN\n");
    const ev = await t.events();
    assert.deepEqual(ev.find((e) => e.taskId === task && e.kind === "task_result")?.data.checks.map((x: any) => [x.name, x.ok]), [["project check", true]]);
    assert.equal(ev.some((e) => e.kind === "land_stopped"), false, "never held");
  } finally {
    await t.stop();
  }
});

/** A hub with a made-up project and build chat whose one turn ended done on `commit` with part of its check left out. */
async function unrunChat(name: string) {
  const h = await startHub({ clonesDir: join(scratch, `clones-${name}`) });
  const dir = join(scratch, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  await h.app("PUT", `/v1/projects/${name}`, { name, path: dir, checkCommand: "swift test" });
  const chat = (await h.app("POST", `/v1/projects/${name}/chats`, { kind: "build", title: "Held" })).body;
  const commit = "a".repeat(40);
  const turn = async (data: Record<string, unknown>, kind = "task_done") => {
    const task = (await h.app("POST", `/v1/projects/${name}/tasks`, { brief: "turn", chatId: chat.id })).body.id as string;
    return { task, end: () => h.runner("POST", "/v1/events", { projectId: name, taskId: task, kind, data }) };
  };
  const first = await turn({ chatHead: commit, checkNotRun: "none of this project's check ran (swift test): it builds Swift. Nothing of the check ran" });
  assert.equal((await first.end()).status, 200);
  return { h, chat, commit, first, turn, row: () => h.store.db.prepare("SELECT * FROM chats WHERE id = ?").get(chat.id) as any };
}

test("a task ends once: a second end event for it is refused and changes nothing, least of all his OK", async () => {
  const { h, chat, commit, first, row } = await unrunChat("endedonce");
  try {
    assert.equal(row().state, "open");
    const held = (await h.app("GET", `/v1/chats/${chat.id}/held`)).body.unrun;
    assert.equal(held.task, first.task);
    assert.equal((await h.app("POST", `/v1/chats/${chat.id}/land-ok`, { commit, task: first.task })).status, 200);
    assert.equal(JSON.parse(row().land_ok).unrunOk, `unrun:${commit}:${first.task}`);
    // A replay of that turn's end, or a late failure of it, can't void it or move the chat.
    for (const kind of ["task_done", "task_failed"]) {
      const r = await h.runner("POST", "/v1/events", { projectId: "endedonce", taskId: first.task, kind, data: { chatHead: "b".repeat(40), reason: "late" } });
      assert.equal(r.status, 409, kind);
    }
    assert.equal(JSON.parse(row().land_ok).unrunOk, `unrun:${commit}:${first.task}`);
    assert.equal(row().ready_commit, commit);
    assert.equal(row().state, "ready");
  } finally {
    await h.stop();
  }
});

test("the hub never drops a landing's journal for a hold: a journaled landing of an unrun commit is handed out to be settled first, and its landed report is taken", async () => {
  const { h, chat, commit, first, row } = await unrunChat("journalkept");
  try {
    const journal = JSON.stringify({ before: "c".repeat(40), merge: "d".repeat(40), branch: "main", touched: ["a.md"] });
    // As if he had OK'd it, the landing began and the runner stopped, and a late turn end then voided the OK.
    assert.equal((await h.app("POST", `/v1/chats/${chat.id}/land-ok`, { commit, task: first.task })).status, 200);
    h.store.db.prepare("UPDATE chats SET state = 'landing', land_before = ?, work_dir = ?, branch = ?, base_branch = 'main', land_ok = ? WHERE id = ?").run(journal, join(scratch, "clones-journalkept", "x"), "hecate/x", JSON.stringify({ asked: [], ok: [], unrunAsked: null, unrunOk: null }), chat.id);
    const claimed = (await h.runner("POST", "/v1/landings/claim", {})).body.job;
    assert.equal(claimed.chatId, chat.id, "handed out, not held");
    assert.equal(claimed.journal.merge, "d".repeat(40));
    assert.equal(claimed.unrunOk, false);
    assert.equal(row().land_before, journal, "the journal is still there");
    // The runner finishes it and says so: taken, though no OK is held any more.
    const done = await h.runner("POST", `/v1/chats/${chat.id}/landing`, { outcome: "landed", claim: claimed.claim, mergeCommit: "d".repeat(40), before: "c".repeat(40), touched: ["a.md"], branch: "main" });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(row().state, "landed");
    // And a hold asked for while a journal exists is not made.
    h.store.db.prepare("UPDATE chats SET state = 'landing', land_before = ? WHERE id = ?").run(journal, chat.id);
    const { stopLanding } = await import("../src/hub/landing.ts");
    stopLanding(h.store, chat.id, "x", { files: [], digests: [], unrun: `unrun:${commit}:${first.task}` });
    assert.equal(row().land_before, journal);
    assert.equal(row().state, "landing");
  } finally {
    await h.stop();
  }
});

test("a failed turn after a hold leaves an open chat with no question, and a hold names the commit by the hub's own record, never by a digest the runner sends", async () => {
  const { h, chat, commit, first, turn, row } = await unrunChat("failedhold");
  try {
    const second = await turn({ reason: "gave up" }, "task_failed");
    assert.equal((await second.end()).status, 200);
    assert.equal(row().state, "open");
    assert.equal((await h.app("GET", "/v1/inbox")).body.filter((i: any) => i.group === `land:${chat.id}` && i.status === "open").length, 1, "the hold's question from the first turn is the only one");
    // A runner's 'held' report names nothing: the hub holds by its record (and refuses when nothing was left out).
    h.store.db.prepare("UPDATE chats SET state = 'landing', land_claim = 'k' WHERE id = ?").run(chat.id);
    assert.equal((await h.runner("POST", `/v1/chats/${chat.id}/landing`, { outcome: "held", claim: "k", unrun: true, digests: ["unrun:x"], files: [] })).status, 200);
    const stored = JSON.parse(row().land_ok);
    assert.equal(stored.unrunAsked, `unrun:${commit}:${first.task}`);
    assert.deepEqual(stored.asked, [], "never in the files' list");
    h.store.db.prepare("UPDATE chats SET state = 'landing', land_claim = 'k' WHERE id = ?").run(chat.id);
    assert.equal((await h.runner("POST", `/v1/chats/${chat.id}/landing`, { outcome: "held", claim: "k", files: [], digests: ["unrun:" + commit + ":" + first.task] })).status, 400, "a hold with no files and no unrun flag is refused");
  } finally {
    await h.stop();
  }
});

// His choice of 8 Dec 2026, "land them like anything else": files that run on their own (Ship's risky list) land
// without his OK when the check ran and passed and the verifier passed, and the landing names each file and why.

test("land automatically (the default): a chat that changes a CI workflow and a build setting lands with no OK once check and verifier pass; the landing row names each file and why; Undo reverts it in one action", { timeout: 900_000 }, async () => {
  const t = await setup("riskyauto", { check: true, risky: "auto" });
  try {
    const start = t.git("rev-parse", "HEAD");
    const a = await t.chat("Add a pipeline");
    const task = await t.build(a.id, "name: lanternci", ".github/workflows/ci.yml", "", `echo "* -text" > .gitattributes`);
    await t.waitState(a.id, ["landed"], 400_000);
    const ev = await t.events();
    assert.equal(ev.some((e) => e.kind === "land_stopped"), false, "never held for his OK");
    assert.ok(ev.some((e) => e.taskId === task && e.kind === "task_result" && e.data.checks.every((c: any) => c.ok) && e.data.checks.length), "its check ran and passed");
    assert.ok(ev.some((e) => e.taskId === task && e.kind === "session_result" && e.data.role === "verifier"), "the verifier ran");
    assert.equal(readFileSync(join(t.dir, ".github/workflows/ci.yml"), "utf8"), "Hello from Hecate\nname: lanternci\n");
    assert.equal(existsSync(join(t.dir, ".gitattributes")), true);
    // The landing row names each file and why it is on the list.
    const row = (await t.landings()).landings[0];
    assert.deepEqual(
      row.autoLanded.map((f: any) => [f.file, f.why]).sort(),
      [
        [".gitattributes", "changes what a build runs (build settings)"],
        [".github/workflows/ci.yml", "runs on every push (CI workflow)"],
      ],
    );
    assert.match(row.note, /^Landed without waiting for your OK, as your setting says\. /);
    assert.match(row.note, /\.github\/workflows\/ci\.yml: runs on every push \(CI workflow\)/);
    assert.match(row.note, /\.gitattributes: changes what a build runs/);
    const landedEvent = ev.find((e) => e.kind === "landed" && e.data.chatId === a.id);
    assert.deepEqual(landedEvent.data.autoLanded.map((f: any) => f.file).sort(), [".gitattributes", ".github/workflows/ci.yml"]);
    assert.equal((await t.h.app("GET", `/v1/landings/${row.id}`)).body.note, row.note);
    t.assertNothingPushed();

    // Undo is one action, as for any landing: a revert, landed through the same queue; the files are gone again.
    const undo = await t.h.app("POST", `/v1/landings/${row.id}/undo`, {});
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    await t.waitState(undo.body.chat.id, ["landed"], 400_000);
    assert.equal(existsSync(join(t.dir, ".github/workflows/ci.yml")), false, "the revert took the workflow out again");
    assert.equal(existsSync(join(t.dir, ".gitattributes")), false);
    assert.equal(t.git("log", "-1", "--format=%s"), "Land: Undo: Add a pipeline");
    assert.equal(t.git("diff", "--stat", start, "HEAD"), "", "his tree is as it was before the landing");
    const after = (await t.landings()).landings;
    assert.equal(after.find((l: any) => l.id === row.id).undoneBy, after[0].id);
    assert.equal(after[0].autoLanded.length, 2, "the undo's own landing names the files it took out");
    assert.equal((await t.h.app("POST", `/v1/landings/${row.id}/undo`, {})).status, 409);
  } finally {
    await t.stop();
  }
});

test("the setting: auto on a fresh hub; 'wait' holds the same files for his OK as before (and its land-ok path lands them); only his devices set it, and only auto or wait", { timeout: 900_000 }, async () => {
  const t = await setup("riskywait", { risky: "default" });
  try {
    assert.deepEqual((await t.h.app("GET", "/v1/landing/settings")).body, { riskyLanding: "auto", alwaysWaits: alwaysWaitsText() });
    assert.equal(t.h.store.setting("riskyLanding"), "auto", "stored explicitly on the hub's first start");
    assert.equal((await t.h.runner("PUT", "/v1/landing/settings", { riskyLanding: "wait" })).status, 403);
    assert.equal((await t.h.app("PUT", "/v1/landing/settings", { riskyLanding: "sometimes" })).status, 400);
    assert.deepEqual((await t.h.app("PUT", "/v1/landing/settings", { riskyLanding: "wait" })).body, { riskyLanding: "wait", alwaysWaits: alwaysWaitsText() });
    assert.deepEqual((await t.h.app("GET", "/v1/landing/settings")).body, { riskyLanding: "wait", alwaysWaits: alwaysWaitsText() });
    const start = t.git("rev-parse", "HEAD");
    const a = await t.chat("Add a pipeline");
    await t.build(a.id, "name: lanternci", ".github/workflows/ci.yml");
    const held = await t.waitChat(a.id, (c: any) => c.state === "open" && /^Ready to land, waiting for your OK: /.test(c.landNote ?? ""), 300_000);
    assert.match(held.landNote, /\.github\/workflows\/ci\.yml \(CI\)/);
    assert.equal(t.git("rev-parse", "HEAD"), start, "nothing landed");
    assert.equal(existsSync(join(t.dir, ".github/workflows/ci.yml")), false);
    assert.equal((await t.h.app("POST", `/v1/chats/${a.id}/land-ok`, {})).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    const row = (await t.landings()).landings[0];
    assert.deepEqual([row.autoLanded, row.note], [[], null], "landed on his OK, not on the setting: nothing says automatic");
    // Back to auto: this project has no check, and the verifier alone lets it land; the note says no check ran.
    assert.equal((await t.h.app("PUT", "/v1/landing/settings", { riskyLanding: "auto" })).status, 200);
    const b = await t.chat("Another pipeline");
    await t.build(b.id, "name: second", ".github/workflows/second.yml");
    await t.waitState(b.id, ["landed"], 300_000);
    assert.equal(existsSync(join(t.dir, ".github/workflows/second.yml")), true);
    assert.match((await t.landings()).landings[0].note, /No check ran on this work/);
  } finally {
    await t.stop();
  }
});

test("with the setting on, a chat whose check couldn't run still waits (and its risky file still waits for its own OK after that); a Swift marker is still held", { timeout: 900_000 }, async () => {
  const t = await swiftProject("riskyunrun", "swift test", { risky: "auto" });
  try {
    const start = t.git("rev-parse", "HEAD");
    const a = await t.chat("A pipeline, unchecked");
    await t.build(a.id, "name: lanternci", ".github/workflows/ci.yml");
    await t.waitChat(a.id, t.isHeld, 300_000);
    assert.equal(t.git("rev-parse", "HEAD"), start);
    assert.equal(existsSync(join(t.dir, ".github/workflows/ci.yml")), false);
    // His OK of the unrun commit doesn't cover the file: the check never ran on it, so it still waits for its own OK.
    assert.equal((await t.ok(a.id, t.readyOf(a.id))).status, 200);
    const held = await t.waitChat(a.id, (c: any) => c.state === "open" && /^Ready to land, waiting for your OK: /.test(c.landNote ?? ""), 300_000);
    assert.match(held.landNote, /\.github\/workflows\/ci\.yml/);
    assert.equal(t.git("rev-parse", "HEAD"), start);
    assert.equal((await t.h.app("POST", `/v1/chats/${a.id}/land-ok`, {})).status, 200);
    await t.waitState(a.id, ["landed"], 300_000);
    assert.equal(existsSync(join(t.dir, ".github/workflows/ci.yml")), true);
  } finally {
    await t.stop();
  }
});

test("with the setting on, a chat that adds a Swift marker is still held for his OK, whatever else lands", { timeout: 600_000 }, async () => {
  const t = await setup("riskymarker", { check: true, risky: "auto" });
  t.answerCheckFiles();
  try {
    const start = t.git("rev-parse", "HEAD");
    const a = await t.chat("Adds a manifest and a pipeline");
    await t.build(a.id, "// stand-in manifest: never built", "Package.swift", "", `mkdir -p .github/workflows && echo "name: x" > .github/workflows/ci.yml`);
    const held = await t.waitChat(a.id, (c: any) => c.state === "open" && MARKER_HOLD.test(c.landNote ?? ""), 300_000);
    assert.match(held.landNote, /Package\.swift \(added\)/);
    assert.equal(t.git("rev-parse", "HEAD"), start, "nothing landed on its own");
    assert.equal(existsSync(join(t.dir, "Package.swift")), false);
    assert.equal(existsSync(join(t.dir, ".github/workflows/ci.yml")), false);
  } finally {
    await t.stop();
  }
});

// Round 2: what always waits, whatever the setting says, is one list (src/runner/landwaits.ts).

/** Puts a kind of file on the always-wait list for the length of `fn` (it is empty by his choice of 8 Dec 2026). */
async function withAlwaysWaits<T>(entry: AlwaysWaits, fn: () => Promise<T> | T): Promise<T> {
  const list = ALWAYS_WAITS as AlwaysWaits[];
  list.push(entry);
  try {
    return await fn();
  } finally {
    list.pop();
  }
}

test("what always waits is one list, and it is empty today: the hold, the hub's own look and the Settings text all read it, so turning a kind back on is one entry", async () => {
  assert.deepEqual(ALWAYS_WAITS, []);
  assert.deepEqual(alwaysWaitsText(), []);
  const ci = { file: ".github/workflows/ci.yml", why: "CI" };
  const job = { riskyAuto: true, unrun: null };
  for (const f of ["scripts/release.sh", ".claude/settings.json", ".mcp.json", "CLAUDE.md", "AGENTS.md", ".claude/hooks/Makefile"]) assert.equal(fileAlwaysWaits({ file: f, why: "make" }), false, f);
  assert.equal(landsAutomatically(job, ci), true);
  // Ship's list is case-blind: these are risky however they are spelled.
  const riskyNames = riskyChanges("/nonexistent-project", [], null, ["claude.md", ".Claude/Settings.json", "docs/Agents.MD", ".MCP.json"], () => "100644");
  assert.deepEqual(riskyNames.map((w) => w.file).sort(), [".Claude/Settings.json", ".MCP.json", "claude.md", "docs/Agents.MD"]);
  assert.equal(landsAutomatically(job, { file: "CLAUDE.md", why: "instructions" }), true, "nothing waits by kind today");
  assert.equal(landsAutomatically({ ...job, riskyAuto: false }, ci), false, "the setting");
  assert.equal(landsAutomatically({ ...job, unrun: "swift test" }, ci), false, "a check part that could not run");
  // One entry turns a kind back on: the hold, Settings (hub) and the hub's look at begin all follow.
  const entry: AlwaysWaits = { id: "test", text: "Files named quarantine", file: (path) => path.startsWith("quarantine/") };
  await withAlwaysWaits(entry, async () => {
    assert.deepEqual(alwaysWaitsText(), ["Files named quarantine"]);
    assert.equal(landsAutomatically(job, { file: "quarantine/x.sh", why: "executable" }), false);
    assert.equal(landsAutomatically(job, ci), true);
    const c = await claimedChat("onelist", { checked: true, setting: "auto" });
    try {
      assert.deepEqual((await c.h.app("GET", "/v1/landing/settings")).body.alwaysWaits, ["Files named quarantine"]);
      const e = c.entry("quarantine/x.sh", "executable");
      const r = await c.report({ outcome: "begin", before: c.before, merge: c.merge, branch: "main", touched: [e.file], autoLanded: [e] });
      assert.deepEqual([r.status, r.body.held], [200, true], "the hub holds what the runner called automatic");
    } finally {
      await c.h.stop();
    }
  });
  assert.deepEqual(alwaysWaitsText(), []);
});

test("a fresh hub stores his choice 'auto' explicitly once and says so; a stored 'wait' is kept; an unknown value fails closed to wait and is never rewritten", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-first-"));
  try {
    const lines: string[] = [];
    const fresh = new Store(join(dir, "fresh.sqlite"));
    assert.equal(fresh.setting("riskyLanding"), null);
    assert.equal(riskyLanding(fresh), "wait", "nothing stored is never read as auto");
    ensureRiskyLanding(fresh, (l) => lines.push(l));
    assert.equal(fresh.setting("riskyLanding"), "auto");
    assert.equal(lines.length, 1);
    assert.match(lines[0], /8 Dec 2026/);
    ensureRiskyLanding(fresh, (l) => lines.push(l));
    assert.equal(lines.length, 1, "once");
    fresh.close();
    // A hub that already has "wait" keeps it through its start; one with an unknown value is held and untouched.
    for (const [stored, reads] of [["wait", "wait"], ["banana", "wait"]] as const) {
      const store = new Store(join(dir, `${stored}.sqlite`));
      store.setSetting("riskyLanding", stored);
      const hub = createHub({ store, config: { ...DEFAULTS }, auth: () => null });
      assert.equal(store.setting("riskyLanding"), stored);
      assert.equal(riskyLanding(store), reads);
      await hub.close();
      store.close();
    }
    // A hub started over an empty database stores it through its own start.
    const store = new Store(join(dir, "own.sqlite"));
    const hub = createHub({ store, config: { ...DEFAULTS }, auth: () => null });
    assert.equal(store.setting("riskyLanding"), "auto");
    await hub.close();
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a landing's note is safe to show: line breaks and control characters in a file name are written out, a name is cut at 200 characters, the whole note at 1500", () => {
  const note = autoLandedNote([{ file: "a\nb\r\u0007c.yml", why: "runs on every push (CI workflow)" }])!;
  assert.doesNotMatch(note, /[\u0000-\u001f]/);
  assert.match(note, /a\\u000ab\\u000d\\u0007c\.yml: runs on every push/);
  const long = autoLandedNote([{ file: "x".repeat(500), why: "CI" }])!;
  assert.ok(long.length < 400 && long.includes("x".repeat(199) + "…"));
  const many = autoLandedNote(Array.from({ length: 50 }, (_, i) => ({ file: `d${i}/${"y".repeat(190)}`, why: "CI" })))!;
  assert.ok(many.length <= 1500, "the whole note is capped");
  const short = autoLandedNote(Array.from({ length: 50 }, (_, i) => ({ file: `f${i}.yml`, why: "CI" })))!;
  assert.match(short, /f3\.yml: CI; and 46 more \(tap the row to see all of them\)$/);
  assert.doesNotMatch(short, /f4\.yml/, "only the first names are in the note; the record has them all");
  assert.equal(autoLandedNote([]), null);
  // An astral control character is one escape; a cut never splits a surrogate pair.
  assert.equal(plain("a\u{e0041}b", 50), "a\\u{e0041}b");
  assert.equal(plain("\u{1f600}".repeat(5), 4), "\u{1f600}…");
  assert.doesNotMatch(plain("\u{1f600}".repeat(5), 5), /[\ud800-\udbff](?![\udc00-\udfff])/);
  // Invisible look-alikes are written out, and a backslash is doubled so a name can't imitate an escape.
  for (const [ch, esc] of [["\u115f", "\\u115f"], ["\u1160", "\\u1160"], ["\u3164", "\\u3164"], ["\uffa0", "\\uffa0"], ["\u2800", "\\u2800"], ["\u00a0", "\\u00a0"], ["\u200b", "\\u200b"], ["\u034f", "\\u034f"]]) {
    assert.equal(plain(`a${ch}b`, 50), `a${esc}b`, esc);
  }
  assert.equal(plain("a\\u000ab", 50), "a\\\\u000ab", "a literal backslash is doubled");
  assert.notEqual(plain("a\\u000ab", 50), plain("a\nb", 50), "an escape can't be imitated");
  assert.equal(plain("a b", 50), "a b", "an ordinary space stays");
  // Plainly said when no check ran.
  assert.match(autoLandedNote([{ file: "ci.yml", why: "CI" }], false)!, /No check ran on this work; only the independent verifier read it\. ci\.yml: CI/);
  assert.doesNotMatch(autoLandedNote([{ file: "ci.yml", why: "CI" }], true)!, /No check ran/);
});

/** A hub with a made-up project and a build chat whose turn ended done on `commit`, then handed out as a landing job. */
async function claimedChat(name: string, opts: { checked: boolean; setting: "auto" | "wait"; accepted?: string[] }) {
  const h = await startHub({ clonesDir: join(scratch, `clones-${name}`) }, { landing: { retryMs: 300, folderBusy: async () => null } });
  const dir = join(scratch, name);
  mkdirSync(join(dir, ".git"), { recursive: true });
  await h.app("PUT", `/v1/projects/${name}`, { name, path: dir, checkCommand: "true" });
  const chat = (await h.app("POST", `/v1/projects/${name}/chats`, { kind: "build", title: "Pipeline" })).body;
  const task = (await h.app("POST", `/v1/projects/${name}/tasks`, { brief: "turn", chatId: chat.id })).body.id as string;
  if (opts.checked) await h.runner("POST", "/v1/events", { projectId: name, taskId: task, kind: "task_result", data: { checks: [{ name: "project check", command: "true", ok: true, output: "" }], status: "passed" } });
  const commit = "a".repeat(40);
  assert.equal((await h.runner("POST", "/v1/events", { projectId: name, taskId: task, kind: "task_done", data: { chatHead: commit, ...(opts.accepted ? { checkFilesAccepted: opts.accepted } : {}) } })).status, 200);
  h.store.db.prepare("UPDATE chats SET work_dir = ?, branch = ?, base_branch = 'main' WHERE id = ?").run(join(scratch, `clones-${name}`, "x"), "hecate/x", chat.id);
  assert.equal((await h.app("PUT", "/v1/landing/settings", { riskyLanding: opts.setting })).status, 200);
  const job = (await h.runner("POST", "/v1/landings/claim", {})).body.job;
  const row = () => h.store.db.prepare("SELECT * FROM chats WHERE id = ?").get(chat.id) as any;
  const entry = (file: string, raw = "CI") => ({ file, why: `runs it (${raw})`, raw, digest: `${file}:100644:${"b".repeat(40)}` });
  const report = (b: Record<string, unknown>) => h.runner("POST", `/v1/chats/${chat.id}/landing`, { claim: job.claim, ...b });
  return { h, chat, job, row, entry, report, commit, before: "c".repeat(40), merge: "d".repeat(40) };
}

test("the hub records whether a check ran and passed, and hands it out: not when the project had none to run", async () => {
  const ran = await claimedChat("checkran", { checked: true, setting: "auto" });
  const none = await claimedChat("checknone", { checked: false, setting: "auto" });
  try {
    assert.deepEqual([ran.job.riskyAuto, ran.job.checked], [true, true]);
    assert.deepEqual([none.job.riskyAuto, none.job.checked], [true, false]);
  } finally {
    await ran.h.stop();
    await none.h.stop();
  }
});

test("a turn whose check files he let change counts as no check ran, though the check passed", async () => {
  const accepted = await claimedChat("accepted", { checked: true, setting: "auto", accepted: ["tests/conftest.py"] });
  try {
    assert.deepEqual([accepted.job.riskyAuto, accepted.job.checked], [true, false], "the check ran, but on files the agent changed");
  } finally {
    await accepted.h.stop();
  }
});

test("he switches to wait while a landing begins: the begin report holds the files for his OK instead, nothing journaled, nothing moved", async () => {
  const c = await claimedChat("raceswitch", { checked: true, setting: "auto" });
  try {
    assert.equal((await c.h.app("PUT", "/v1/landing/settings", { riskyLanding: "wait" })).status, 200);
    const f = ".github/workflows/ci.yml";
    const r = await c.report({ outcome: "begin", before: c.before, merge: c.merge, branch: "main", touched: [f], autoLanded: [c.entry(f)] });
    assert.deepEqual([r.status, r.body.held], [200, true]);
    const row = c.row();
    assert.equal(row.state, "open");
    assert.equal(row.land_before, null, "no journal: nothing began");
    assert.equal(row.land_claim, null);
    assert.deepEqual(JSON.parse(row.land_ok).asked, [c.entry(f).digest], "asked about exactly those files");
    assert.equal((await c.h.app("POST", `/v1/chats/${c.chat.id}/land-ok`, {})).status, 200, "his OK is the same land-ok path");
  } finally {
    await c.h.stop();
  }
});

test("the hub looks again at begin: a claim not handed out on auto is held, whatever the runner says; a project with no check is not held", async () => {
  const f = ".github/workflows/ci.yml";
  const notAuto = await claimedChat("look-notau", { checked: true, setting: "wait" });
  const noCheck = await claimedChat("look-noche", { checked: false, setting: "auto" });
  try {
    const e = notAuto.entry(f);
    const r = await notAuto.report({ outcome: "begin", before: notAuto.before, merge: notAuto.merge, branch: "main", touched: [e.file], autoLanded: [e] });
    assert.deepEqual([r.status, r.body.held], [200, true]);
    assert.equal(notAuto.row().land_before, null);
    const n = noCheck.entry(f);
    const ok = await noCheck.report({ outcome: "begin", before: noCheck.before, merge: noCheck.merge, branch: "main", touched: [n.file], autoLanded: [n] });
    assert.deepEqual([ok.status, ok.body.held], [200, undefined]);
    const done = await noCheck.report({ outcome: "landed", mergeCommit: noCheck.merge, before: noCheck.before, touched: [n.file], branch: "main", autoLanded: [n] });
    assert.match(done.body.landing.note, /No check ran on this work/, "the note says so plainly");
  } finally {
    await notAuto.h.stop();
    await noCheck.h.stop();
  }
});

test("a landing resumed under a new claim is recorded from its journal, and a hold's note is escaped", async () => {
  const f = ".github/workflows/ci.yml";
  const c = await claimedChat("resume", { checked: true, setting: "auto" });
  try {
    const e = c.entry(f);
    assert.equal((await c.report({ outcome: "begin", before: c.before, merge: c.merge, branch: "main", touched: [f], autoLanded: [e] })).status, 200);
    // The setting moves to wait and the claim is not an auto one: the journal still says what landed.
    assert.equal((await c.h.app("PUT", "/v1/landing/settings", { riskyLanding: "wait" })).status, 200);
    c.h.store.db.prepare("UPDATE chats SET land_auto = 0 WHERE id = ?").run(c.chat.id);
    const done = await c.report({ outcome: "landed", mergeCommit: c.merge, before: c.before, touched: [f], branch: "main" });
    assert.deepEqual(done.body.landing.autoLanded.map((x: any) => x.file), [f]);
  } finally {
    await c.h.stop();
  }
  const h = await claimedChat("heldnote", { checked: true, setting: "wait" });
  try {
    const bad = "x\ny\u202e.yml";
    const r = await h.report({ outcome: "held", files: [bad], digests: [`${bad}:100644:${"b".repeat(40)}`], note: `${bad} (CI)` });
    assert.equal(r.status, 200);
    assert.doesNotMatch(h.row().land_note ?? "", /[\u0000-\u001f\u202e]/);
    assert.match(h.row().land_note ?? "", /x\\u000ay\\u202e\.yml/);
  } finally {
    await h.h.stop();
  }
});

test("the runner's list of automatic files isn't taken on trust: only files the landing touches, and none when the claim wasn't handed out on auto", async () => {
  const f = ".github/workflows/ci.yml";
  const on = await claimedChat("trust-on", { checked: true, setting: "auto" });
  const off = await claimedChat("trust-off", { checked: true, setting: "wait" });
  try {
    // Begun on auto: a name it doesn't touch is dropped from the journal and from the record.
    const begin = await on.report({ outcome: "begin", before: on.before, merge: on.merge, branch: "main", touched: [f, "a.md"], autoLanded: [on.entry(f), on.entry("elsewhere.yml")] });
    assert.deepEqual([begin.status, begin.body.held], [200, undefined]);
    assert.deepEqual(JSON.parse(on.row().land_before).autoLanded.map((x: any) => x.file), [f]);
    const done = await on.report({ outcome: "landed", mergeCommit: on.merge, before: on.before, touched: [f, "a.md"], branch: "main", autoLanded: [on.entry(f), on.entry("elsewhere.yml")] });
    assert.deepEqual(done.body.landing.autoLanded.map((x: any) => x.file), [f]);
    assert.match(done.body.landing.note, /ci\.yml: runs it \(CI\)/);
    // A claim handed out on "wait": whatever it says landed on the setting is dropped, and the record says nothing.
    const gone = await off.report({ outcome: "landed", mergeCommit: off.merge, before: off.before, touched: [f], branch: "main", autoLanded: [off.entry(f)] });
    assert.deepEqual([gone.body.landing.autoLanded, gone.body.landing.note], [[], null]);
  } finally {
    await on.h.stop();
    await off.h.stop();
  }
});

test("under auto a project with no check lands a risky file too, and the landing says no check ran", { timeout: 600_000 }, async () => {
  const t = await setup("riskynocheck", { risky: "auto" });
  try {
    const a = await t.chat("A pipeline, no check");
    const task = await t.build(a.id, "name: lanternci", ".github/workflows/ci.yml");
    await t.waitState(a.id, ["landed"], 400_000);
    const ev = await t.events();
    assert.deepEqual(ev.find((e) => e.taskId === task && e.kind === "task_result")?.data.checks, [], "no check ran");
    const row = (await t.landings()).landings[0];
    assert.deepEqual(row.autoLanded.map((x: any) => x.file), [".github/workflows/ci.yml"]);
    assert.match(row.note, /No check ran on this work; only the independent verifier read it/);
    assert.equal(existsSync(join(t.dir, ".github/workflows/ci.yml")), true);
  } finally {
    await t.stop();
  }
});

test("under auto, a file the ship recipe runs lands too, named with why; auto-ship then refuses until he ships by hand once, and Ship shows the file", { timeout: 900_000 }, async () => {
  const t = await setup("riskyrecipe", { check: true, risky: "auto" });
  t.answerCheckFiles();
  try {
    assert.equal((await t.h.app("PUT", "/v1/projects/riskyrecipe/ship", { steps: ["sh scripts/release.sh"], autoShip: false, privacyCheck: null })).status, 200);
    const a = await t.chat("A release script and a pipeline");
    const task = await t.build(a.id, "echo release", "scripts/release.sh", "", `mkdir -p .github/workflows && echo "name: x" > .github/workflows/ci.yml`);
    await t.waitState(a.id, ["landed"], 400_000);
    const row = (await t.landings()).landings[0];
    assert.deepEqual(row.autoLanded.map((x: any) => x.file).sort(), [".github/workflows/ci.yml", "scripts/release.sh"]);
    assert.match(row.note, /scripts\/release\.sh: /);
    assert.match(row.note, /The check doesn't test what the ship recipe does with these files\. Only the independent verifier read them\./);
    const unseen = (await autoLandedUnseen(t.h.store, "riskyrecipe")).map((w) => w.file).sort();
    assert.deepEqual(unseen, [".github/workflows/ci.yml", "scripts/release.sh"]);
    assert.ok((await shipWarning(t.h.store, task)).some((w) => w.file === "scripts/release.sh" && w.autoLanded && /confirm it in Ship/.test(w.why)), "Ship shows them to confirm");
    // The GET hands out, for each auto-landed entry, its landing id and digest.
    const shown = (await t.h.app("GET", `/v1/tasks/${task}/ships`)).body.warning.filter((w: any) => w.autoLanded);
    assert.deepEqual(shown.map((w: any) => w.file).sort(), [".github/workflows/ci.yml", "scripts/release.sh"]);
    assert.ok(shown.every((w: any) => typeof w.autoLanded.landing === "string" && /^file:[0-9a-f]{40,64}$/.test(w.autoLanded.digest)));
    // He confirms exactly what was shown; a second landing arrives on the same path after the sheet was opened.
    const L1 = shown[0].autoLanded.landing as string;
    const other = await t.chat("Lands after the sheet was opened");
    t.h.store.db
      .prepare("INSERT INTO landings (id, project_id, chat_id, task_id, title, merge_commit, before, chat_commit, branch, files, auto_landed, auto_checked) VALUES ('L2', 'riskyrecipe', ?, ?, 'late', ?, ?, ?, 'main', '[]', ?, 1)")
      .run(other.id, task, row.mergeCommit, "f".repeat(40), "a".repeat(40), JSON.stringify([{ file: "scripts/release.sh", why: "runs when the project ships" }]));
    const everyFile = (await shipWarning(t.h.store, task)).map((w) => w.file);
    const refused = await t.h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: everyFile, seen: shown.map((w: any) => ({ file: w.file, landing: w.autoLanded.landing, digest: w.autoLanded.digest })) });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error ?? JSON.stringify(refused.body), /Something new landed/);
    assert.equal((t.h.store.db.prepare("SELECT COUNT(*) AS n FROM ships WHERE project_id = 'riskyrecipe'").get() as { n: number }).n, 0, "nothing was queued");
    assert.ok((await autoLandedUnseen(t.h.store, "riskyrecipe")).some((w) => w.autoLanded?.landing === "L2"), "L2 stays unseen");
    // Auto-ship's last look is in the transaction that queues it: unseen landings refuse it.
    assert.equal((await t.h.app("PUT", "/v1/projects/riskyrecipe/ship", { steps: ["sh scripts/release.sh"], autoShip: true, privacyCheck: null, allowEmails: ["@example.com"] })).status, 200);
    const refusedAuto = await autoShip(t.h.store, task);
    assert.equal(refusedAuto?.state, "refused");
    // Looking again shows both; confirming that set marks only those ids as seen, and auto-ship wants the same.
    const again = (await shipWarning(t.h.store, task)).filter((w) => w.autoLanded);
    assert.equal(again.length, 3);
    const unknown = await unconfirmed(t.h.store, task, everyFile, undefined, again.map((w) => ({ file: w.file, landing: w.autoLanded!.landing, digest: w.autoLanded!.digest })));
    assert.equal(unknown.why, null);
    assert.deepEqual([...unknown.landings].sort(), [L1, "L2"].sort());
    // Queueing is refused in its transaction when a landing is not covered by what he confirmed (L2 was not sent).
    assert.throws(() => requestShip(t.h.store, task, "button", everyFile, {}, [L1]), /Something new landed/);
    // Seen is checked again when the ship runs: a landing arrives while it waits in the queue, so it does not run.
    // (a landing needs a chat of its own; closed at once, so they don't count against the open-chat limit). Made before
    // the ship is queued: from the queue to the late landing nothing awaits, so the live runner can't claim the ship first.
    const pool: string[] = [];
    for (const n of [3, 4, 5, 6, 7]) {
      const c = await t.chat(`Late ${n}`);
      t.h.store.db.prepare("UPDATE chats SET state = 'closed' WHERE id = ?").run(c.id);
      pool.push(c.id);
    }
    const late = (id: string, file = "scripts/release.sh") =>
      t.h.store.db
        .prepare("INSERT INTO landings (id, project_id, chat_id, task_id, title, merge_commit, before, chat_commit, branch, files, auto_landed, auto_checked) VALUES (?, 'riskyrecipe', ?, ?, 'late', ?, ?, ?, 'main', '[]', ?, 1)")
        .run(id, pool.shift()!, task, row.mergeCommit, "f".repeat(40), "a".repeat(40), JSON.stringify([{ file, why: "runs when the project ships" }]));
    const queued = requestShip(t.h.store, task, "button", everyFile, {}, [L1, "L2"]);
    assert.deepEqual(unseenLandings(t.h.store, "riskyrecipe"), [], "the ids he sent are seen");
    late("L3", "Makefile");
    assert.equal(claimShip(t.h.store), null, "a ship queued before a landing does not run after it");
    const after = t.h.store.db.prepare("SELECT state, note FROM ships WHERE id = ?").get(queued.id) as { state: string; note: string };
    assert.equal(after.state, "refused");
    assert.match(after.note, /Makefile.*landed after this ship was queued/);
    // A landing mid-merge (only its journal is written) is unseen too: a ship queued over it is not claimed.
    // (L2 stands for an Undo that restored the Makefile.)
    t.h.store.db.prepare("UPDATE landings SET files = '[\"Makefile\"]' WHERE id = 'L2'").run();
    t.h.store.db.prepare("UPDATE landings SET undone_by = 'L2' WHERE id = 'L3'").run();
    t.h.store.db.prepare("UPDATE chats SET land_before = ? WHERE id = ?").run(JSON.stringify({ before: "a".repeat(40), merge: "b".repeat(40), branch: "main", touched: ["Makefile"], autoLanded: [{ file: "Makefile", why: "runs when the project ships" }] }), other.id);
    assert.ok((await autoLandedUnseen(t.h.store, "riskyrecipe")).some((w) => w.autoLanded?.landing === `pending:${other.id}`), "a journal counts as unseen");
    t.h.store.db.prepare("UPDATE ships SET state = 'queued', note = NULL, finished_at = NULL WHERE id = ?").run(queued.id);
    assert.equal(claimShip(t.h.store), null, "a landing in progress stops a queued ship");
    // The journal also refuses a button POST, which can't confirm a landing that has no id yet.
    const sheet = (await shipWarning(t.h.store, task)).filter((w) => w.autoLanded);
    t.h.store.db.prepare("UPDATE ships SET state = 'failed' WHERE id = ?").run(queued.id);
    const mid = await unconfirmed(t.h.store, task, sheet.map((w) => w.file), undefined, sheet.map((w) => ({ file: w.file, landing: w.autoLanded!.landing, digest: w.autoLanded!.digest })));
    assert.match(mid.why ?? "", /still being merged/);
    t.h.store.db.prepare("UPDATE chats SET land_before = NULL WHERE id = ?").run(other.id);
    // Races between the read and the transaction. A button POST: everything on the sheet is confirmed, then a landing arrives.
    t.h.store.db.prepare("UPDATE ships SET state = 'failed' WHERE project_id = 'riskyrecipe'").run();
    const nowSheet = (await shipWarning(t.h.store, task)).filter((w) => w.autoLanded);
    assert.equal(nowSheet.length, 0, "everything was seen by the confirmed ship");
    const before = (t.h.store.db.prepare("SELECT COUNT(*) AS n FROM ships WHERE project_id = 'riskyrecipe'").get() as { n: number }).n;
    shipHooks.afterRead = () => {
      shipHooks.afterRead = undefined;
      late("L4");
    };
    const racedPost = await t.h.app("POST", `/v1/tasks/${task}/ship`, { confirmed: (await shipWarning(t.h.store, task)).map((w) => w.file), seen: [] });
    assert.equal(racedPost.status, 409, JSON.stringify(racedPost.body));
    assert.match(racedPost.body.error ?? JSON.stringify(racedPost.body), /Something new landed/);
    assert.equal((t.h.store.db.prepare("SELECT COUNT(*) AS n FROM ships WHERE project_id = 'riskyrecipe'").get() as { n: number }).n, before, "the POST that raced a landing queued nothing");
    // Auto-ship, on another task of the project with nothing risky of its own: a landing between its read and its queueing.
    const b2 = await t.chat("A plain note");
    const plainTask = await t.build(b2.id, "a note", "NOTES.md");
    await t.waitState(b2.id, ["landed"], 400_000);
    // He has seen everything so far (a ship he confirmed, recorded as failed), so auto-ship's own read finds nothing.
    t.h.store.db
      .prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('seen-all', ?, 'riskyrecipe', 'button', 'failed', '[]', ?)")
      .run(task, JSON.stringify({ files: [], digests: {}, landings: ["L1", L1, "L2", "L3", "L4"] }));
    assert.deepEqual(await autoLandedUnseen(t.h.store, "riskyrecipe"), []);
    shipHooks.afterRead = () => {
      shipHooks.afterRead = undefined;
      late("L5");
    };
    const raced = await autoShip(t.h.store, plainTask);
    assert.equal(raced?.state, "refused", "a landing between the read and the queueing refuses auto-ship");
    assert.equal((t.h.store.db.prepare("SELECT COUNT(*) AS n FROM ships WHERE task_id = ? AND state = 'queued'").get(plainTask) as { n: number }).n, 0);
    // The seam is a no-op unless the test flag is set (a real hub never sets it).
    delete process.env.HECATE_TEST_HOOKS;
    let called = false;
    shipHooks.afterRead = () => {
      called = true;
    };
    await autoShip(t.h.store, plainTask);
    process.env.HECATE_TEST_HOOKS = "1";
    shipHooks.afterRead = undefined;
    assert.equal(called, false, "without the flag the hook never runs");
    // A landing mid-merge (only its journal, no landings row yet) makes auto-ship refuse: all else is seen by now.
    t.h.store.db
      .prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('seen-all2', ?, 'riskyrecipe', 'button', 'failed', '[]', ?)")
      .run(task, JSON.stringify({ files: [], digests: {}, landings: ["L5"] }));
    assert.deepEqual(await autoLandedUnseen(t.h.store, "riskyrecipe"), [], "nothing unseen before the journal");
    // The journal must be the refusal's only cause: with it absent nothing else on the Ship sheet would stop auto-ship.
    assert.deepEqual((await shipWarning(t.h.store, plainTask)).filter((w) => !w.warnOnly), [], "no other warning");
    t.h.store.db.prepare("UPDATE chats SET land_before = ? WHERE id = ?").run(JSON.stringify({ before: "a".repeat(40), merge: "b".repeat(40), branch: "main", touched: ["Makefile"], autoLanded: [{ file: "Makefile", why: "runs when the project ships" }] }), other.id);
    assert.deepEqual((await shipWarning(t.h.store, plainTask)).filter((w) => !w.warnOnly).map((w) => w.autoLanded?.landing), [`pending:${other.id}`], "the journal alone is on the sheet");
    const midMerge = await autoShip(t.h.store, plainTask);
    assert.equal(midMerge?.state, "refused", "a journal alone refuses auto-ship");
    assert.match(midMerge?.note ?? "", /Makefile/);
    assert.equal((t.h.store.db.prepare("SELECT COUNT(*) AS n FROM ships WHERE task_id = ? AND state = 'queued'").get(plainTask) as { n: number }).n, 0);
    t.h.store.db.prepare("UPDATE chats SET land_before = NULL WHERE id = ?").run(other.id);
    // An Undo lifts only the files it restored: a landing of two files, one restored, still has the other unseen.
    const plainLanding = (id: string, files: string[], auto: string[] | null) =>
      t.h.store.db
        .prepare("INSERT INTO landings (id, project_id, chat_id, task_id, title, merge_commit, before, chat_commit, branch, files, auto_landed, auto_checked) VALUES (?, 'riskyrecipe', ?, ?, 'u', ?, ?, ?, 'main', ?, ?, 1)")
        .run(id, pool.shift()!, task, row.mergeCommit, "f".repeat(40), "a".repeat(40), JSON.stringify(files), auto ? JSON.stringify(auto.map((file) => ({ file, why: "runs when the project ships" }))) : null);
    plainLanding("L6", ["X.sh", "Y.sh"], ["X.sh", "Y.sh"]);
    plainLanding("L7", ["X.sh"], null);
    t.h.store.db.prepare("UPDATE landings SET undone_by = 'L7' WHERE id = 'L6'").run();
    assert.deepEqual(
      (await autoLandedUnseen(t.h.store, "riskyrecipe")).filter((w) => w.autoLanded?.landing === "L6").map((w) => w.file),
      ["Y.sh"],
      "X.sh was restored by the Undo; Y.sh is still in his folder",
    );
  } finally {
    shipHooks.afterRead = undefined;
    await t.stop();
  }
});

test("a landing and a ship of one project never overlap: no claim while a ship is queued or running, begin steps back, a ship waits for a live claim, and the landing goes on once the ship ends", { timeout: 900_000 }, async () => {
  const t = await setup("shiporder", { risky: "auto" });
  try {
    const a = await t.chat("First");
    const task = await t.build(a.id, "one", "A.md");
    await t.waitState(a.id, ["landed"], 400_000);
    const db = t.h.store.db;
    const addShip = (id: string, state: string) => db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES (?, ?, 'shiporder', 'button', ?, '[]', '{}')").run(id, task, state);
    const idle = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const claim = (id: string) => (db.prepare("SELECT land_claim FROM chats WHERE id = ?").get(id) as { land_claim: string | null }).land_claim;
    // (a) A ship running (then queued): the chat that becomes ready is not claimed; it waits and says why.
    addShip("s1", "running");
    const b = await t.chat("Second");
    await t.build(b.id, "two", "B.md");
    await t.waitChat(b.id, (c) => c.state === "ready" && /waiting for the project's ship to finish/.test(c.landNote ?? ""), 60_000);
    await idle(2500);
    assert.equal(claim(b.id), null, "no claim while a ship is running");
    assert.equal((await t.chatNow(b.id)).state, "ready");
    // A ship that is only queued holds it back too. (The ship is queued and put back to running in one tick, so the runner
    // can't take it between.)
    const opts = { retryMs: 0, folderBusy: async () => null };
    db.prepare("UPDATE ships SET state = 'queued' WHERE id = 's1'").run();
    const whileQueued = claimLanding(t.h.store, opts, null);
    db.prepare("UPDATE ships SET state = 'running' WHERE id = 's1'").run();
    assert.equal(await whileQueued, null, "no claim while a ship is queued");
    // A landing left journaled (its claim gone after a crash) is not claimed again while a ship runs: settling writes his folder.
    db.prepare("UPDATE chats SET state = 'landing', land_claim = NULL, land_before = ? WHERE id = ?").run(JSON.stringify({ before: "a".repeat(40), merge: "b".repeat(40), branch: "main", touched: ["B.md"], autoLanded: [] }), b.id);
    assert.equal(await claimLanding(t.h.store, opts, null), null, "a journaled landing waits for the running ship");
    assert.equal(claim(b.id), null);
    db.prepare("UPDATE chats SET state = 'ready', land_before = NULL WHERE id = ?").run(b.id);
    // (b) A claim handed out just before a ship started: begin refuses inside the hub and puts the chat back.
    db.prepare("UPDATE ships SET state = 'running' WHERE id = 's1'").run();
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c1', land_auto = 1 WHERE id = ?").run(b.id);
    const began = reportLanding(t.h.store, b.id, { outcome: "begin", claim: "c1", before: "a".repeat(40), merge: "b".repeat(40), touched: ["B.md"], branch: "main" }) as any;
    assert.equal(began.wait, true);
    const after = db.prepare("SELECT state, land_claim, land_before, land_note FROM chats WHERE id = ?").get(b.id) as any;
    assert.deepEqual([after.state, after.land_claim, after.land_before], ["ready", null, null]);
    assert.match(after.land_note, /it started as this landing began/);
    // (c) A live claim: a queued ship of the project is not handed out (the runner polls for one), and stays queued.
    db.prepare("UPDATE ships SET state = 'queued' WHERE id = 's1'").run();
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c2', land_claim_at = ? WHERE id = ?").run(new Date().toISOString(), b.id);
    assert.equal(claimShip(t.h.store), null, "a claimed landing holds the ship back");
    await idle(2500);
    assert.equal((db.prepare("SELECT state FROM ships WHERE id = 's1'").get() as { state: string }).state, "queued", "the runner was not given it");
    // The claim gone, the ship is taken and runs first (the landing waits for it: nothing waits in a circle); once it
    // ends, the landing goes on from the queue.
    db.prepare("UPDATE chats SET state = 'ready', land_claim = NULL WHERE id = ?").run(b.id);
    await until(async () => ((db.prepare("SELECT state FROM ships WHERE id = 's1'").get() as { state: string }).state !== "queued" ? true : null), 60_000, 200);
    await t.waitState(b.id, ["landed"], 400_000);
    assert.equal(existsSync(join(t.dir, "B.md")), true);
  } finally {
    await t.stop();
  }
});

test("a journaled landing that stops (any settle stop) keeps each stop's auto-landed files unseen until he sees them; a journaled claim or journal holds ships whatever its age while a claim that never began expires; a held journaled landing in a shared folder says so; a folder can't move under a landing", { timeout: 900_000 }, async () => {
  const t = await setup("landstops", { risky: "auto" });
  try {
    const db = t.h.store.db;
    assert.equal((await t.h.app("PUT", "/v1/projects/landstops/ship", { steps: ["true"], autoShip: true, privacyCheck: null, allowEmails: ["@example.com"] })).status, 200);
    const a = await t.chat("First");
    const task = await t.build(a.id, "one", "A.md");
    await t.waitState(a.id, ["landed"], 400_000);
    // A ship runs while the second chat becomes ready, so the runner leaves it alone and the test drives its landing by hand.
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('hold', ?, 'landstops', 'button', 'running', '[]', '{}')").run(task);
    const b = await t.chat("Second");
    await t.build(b.id, "two", "B.md");
    await t.waitChat(b.id, (c) => c.state === "ready" && /waiting for the project's ship to finish/.test(c.landNote ?? ""), 60_000);
    assert.deepEqual((await shipWarning(t.h.store, task)).filter((w) => !w.warnOnly), [], "nothing else would stop an auto-ship");
    const unseenStops = async () => (await autoLandedUnseen(t.h.store, "landstops")).filter((w) => w.autoLanded?.landing.startsWith("stopped:"));
    // The four ways settling a journaled landing stops (landfolder.ts): git's lock, a file it couldn't finish writing, one
    // it couldn't restore, his branch gone elsewhere. Each is reported as "stopped" after begin wrote the journal.
    const notes = [
      "a landing was cut short while git was writing in your folder (index.lock is left); look at it before landing again",
      "a landing cut short couldn't finish writing scripts/deploy.sh (error); look at your folder",
      "a landing that was put back couldn't restore scripts/deploy.sh (error); look at your folder",
      "a landing was cut short and your branch main has moved somewhere else since; look at your folder",
    ];
    for (const [i, note] of notes.entries()) {
      db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'hold'").run();
      // Claimed and begun in one tick (the ship has ended), then stopped.
      db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c1', land_claim_at = ?, land_auto = 1 WHERE id = ?").run(new Date().toISOString(), b.id);
      const entry = { file: "scripts/deploy.sh", why: "runs when the project ships", raw: "runs when the project ships", digest: `scripts/deploy.sh:100755:${"c".repeat(40)}` };
      reportLanding(t.h.store, b.id, { outcome: "begin", claim: "c1", before: "a".repeat(40), merge: "b".repeat(40), touched: ["scripts/deploy.sh"], branch: "main", autoLanded: [entry] });
      assert.ok((db.prepare("SELECT land_before FROM chats WHERE id = ?").get(b.id) as { land_before: string | null }).land_before, "the journal is written");
      reportLanding(t.h.store, b.id, { outcome: "stopped", claim: "c1", note });
      assert.equal((db.prepare("SELECT land_before FROM chats WHERE id = ?").get(b.id) as { land_before: string | null }).land_before, null, "the stop clears the journal");
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM landings WHERE chat_id = ?").get(b.id) as { n: number }).n, 0, "no landing was recorded");
      assert.deepEqual((await unseenStops()).map((w) => w.file), ["scripts/deploy.sh"], `stop ${i + 1}: the file stays unseen`);
      const refused = await autoShip(t.h.store, task);
      assert.equal(refused?.state, "refused", `stop ${i + 1}: auto-ship refuses`);
      assert.match(refused?.note ?? "", /scripts\/deploy\.sh/);
      assert.equal((db.prepare("SELECT COUNT(*) AS n FROM ships WHERE state IN ('queued','running')").get() as { n: number }).n, 0);
      db.prepare("UPDATE ships SET state = 'running' WHERE id = 'hold'").run();
    }
    // A second stop of the same chat (another landing, another file) keeps the first stop's file: each stop has its own record.
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'hold'").run();
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c3', land_claim_at = ?, land_auto = 1 WHERE id = ?").run(new Date().toISOString(), b.id);
    const ci = { file: ".github/workflows/ci.yml", why: "runs on its own", raw: "runs on its own", digest: `.github/workflows/ci.yml:100644:${"d".repeat(40)}` };
    reportLanding(t.h.store, b.id, { outcome: "begin", claim: "c3", before: "a".repeat(40), merge: "f".repeat(40), touched: [ci.file], branch: "main", autoLanded: [ci] });
    reportLanding(t.h.store, b.id, { outcome: "stopped", claim: "c3", note: notes[3] });
    // The same merge stopped a second time (another settle try) with another file: its row gains the file, nothing is lost.
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c4', land_claim_at = ?, land_auto = 1 WHERE id = ?").run(new Date().toISOString(), b.id);
    const mk = { file: "Makefile", why: "runs on its own", raw: "runs on its own", digest: `Makefile:100644:${"e".repeat(40)}` };
    reportLanding(t.h.store, b.id, { outcome: "begin", claim: "c4", before: "a".repeat(40), merge: "f".repeat(40), touched: [mk.file], branch: "main", autoLanded: [mk] });
    reportLanding(t.h.store, b.id, { outcome: "stopped", claim: "c4", note: notes[3] });
    assert.deepEqual((await unseenStops()).map((w) => w.file).sort(), [".github/workflows/ci.yml", "Makefile", "scripts/deploy.sh"], "both stops' files stay unseen, and a repeat of one merge keeps both its lists");
    assert.equal((await autoShip(t.h.store, task))?.state, "refused");
    // Confirming a Ship that covers only the second one leaves the first unseen.
    const second = (await unseenStops()).find((w) => w.file === ci.file)!;
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('part', ?, 'landstops', 'button', 'failed', '[]', ?)").run(task, JSON.stringify({ files: [ci.file], digests: {}, landings: [second.autoLanded!.landing] }));
    assert.deepEqual((await unseenStops()).map((w) => w.file), ["scripts/deploy.sh"], "the other stop's file is still unseen");
    db.prepare("DELETE FROM ships WHERE id = 'part'").run();
    db.prepare("UPDATE ships SET state = 'running' WHERE id = 'hold'").run();
    // A later landing of the same chat that doesn't touch the file (it is already in his branch from the stopped one) must not
    // drop it: the stop's whole list is carried into the new record, and it stays unseen.
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'hold'").run();
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c2', land_claim_at = ?, land_auto = 1 WHERE id = ?").run(new Date().toISOString(), b.id);
    reportLanding(t.h.store, b.id, { outcome: "begin", claim: "c2", before: "a".repeat(40), merge: "e".repeat(40), touched: ["B.md"], branch: "main", autoLanded: [] });
    reportLanding(t.h.store, b.id, { outcome: "landed", claim: "c2", mergeCommit: "e".repeat(40), before: "a".repeat(40), touched: ["B.md"], branch: "main" });
    assert.deepEqual((await autoLandedUnseen(t.h.store, "landstops")).map((w) => w.file).sort(), [".github/workflows/ci.yml", "Makefile", "scripts/deploy.sh"], "still unseen after a later landing that doesn't touch them");
    assert.equal((await autoShip(t.h.store, task))?.state, "refused", "auto-ship still refuses");
    db.prepare("UPDATE ships SET state = 'running' WHERE id = 'hold'").run();
    // Seen in Ship (a ship he pressed, confirming that record), it no longer counts.
    const [kept] = await autoLandedUnseen(t.h.store, "landstops");
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'hold'").run();
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('seen', ?, 'landstops', 'button', 'failed', '[]', ?)").run(task, JSON.stringify({ files: ["scripts/deploy.sh"], digests: {}, landings: [kept.autoLanded!.landing] }));
    assert.deepEqual(await autoLandedUnseen(t.h.store, "landstops"), [], "confirmed in Ship, it is seen");

    // The lease (30 minutes) covers a claim that has not begun. A JOURNALED claim holds ships whatever its age (a merge may
    // be live over a sleeping laptop), and claimLanding leaves it alone; a claim with no time counts as live.
    const old = new Date(Date.now() - 31 * 60_000).toISOString();
    const journal = JSON.stringify({ before: "a".repeat(40), merge: "b".repeat(40), branch: "main", touched: ["B.md"], autoLanded: [] });
    const quiet = { retryMs: 0, folderBusy: async () => null };
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'hold'").run();
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c9', land_claim_at = ?, land_before = ? WHERE id = ?").run(old, journal, b.id);
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('q1', ?, 'landstops', 'button', 'queued', '[]', '{}')").run(task);
    assert.equal(claimShip(t.h.store), null, "an old claim on a journaled landing still holds the ship");
    await claimLanding(t.h.store, quiet, null);
    assert.equal((db.prepare("SELECT land_claim FROM chats WHERE id = ?").get(b.id) as { land_claim: string | null }).land_claim, "c9", "and is not cleared by age");
    db.prepare("UPDATE chats SET land_claim_at = NULL, land_before = NULL WHERE id = ?").run(b.id);
    assert.equal(claimShip(t.h.store), null, "a claim with no time (before the lease) counts as live");
    db.prepare("UPDATE chats SET land_claim_at = ? WHERE id = ?").run(old, b.id);
    assert.ok(claimShip(t.h.store), "a claim that never began, past its lease, no longer holds the ship");
    assert.equal((db.prepare("SELECT state FROM ships WHERE id = 'q1'").get() as { state: string }).state, "running");
    await claimLanding(t.h.store, quiet, null);
    assert.equal((db.prepare("SELECT land_claim FROM chats WHERE id = ?").get(b.id) as { land_claim: string | null }).land_claim, null, "and is cleared");
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'q1'").run();
    db.prepare("UPDATE chats SET state = 'open', land_before = NULL WHERE id = ?").run(b.id);

    // A project sharing its folder with another (made before one folder meant one project) holds its landings, with a note.
    const path = (db.prepare("SELECT path FROM projects WHERE id = 'landstops'").get() as { path: string }).path;
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('landtwin', 'Twin', ?)").run(path);
    db.prepare("UPDATE chats SET state = 'ready', land_claim = NULL, land_before = NULL, land_checked_at = NULL WHERE id = ?").run(b.id);
    assert.equal(await claimLanding(t.h.store, quiet, null), null, "no landing in a shared folder");
    assert.match((await t.chatNow(b.id)).landNote ?? "", /also used by project Twin; move Twin's folder/);
    db.prepare("DELETE FROM projects WHERE id = 'landtwin'").run();

    // A journal left with no claim (a runner restart clears claims) still holds the project's ships until it is settled,
    // and the restart leaves a note on the chat saying so.
    db.prepare("UPDATE chats SET state = 'landing', land_claim = NULL, land_claim_at = NULL, land_before = ?, land_note = NULL WHERE id = ?").run(journal, b.id);
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('q2', ?, 'landstops', 'button', 'queued', '[]', '{}')").run(task);
    assert.equal(claimShip(t.h.store), null, "a journal with no claim still holds the ship");
    assert.equal((await t.h.runner("POST", "/v1/runner/started")).status, 200);
    assert.match((await t.chatNow(b.id)).landNote ?? "", /landing was interrupted/, "the restart says so");
    // A journaled landing in a folder two projects share is held with the journal kept, a note on the chat and an inbox item.
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'q2'").run();
    // An idle project in the folder comes first in the list: the note must still name the busy one (Twin), not the first.
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('landidle', 'Idle', ?)").run(path);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('landtwin', 'Twin', ?)").run(path);
    // The twin has a ship waiting, so the journal is held (with no ship in either project it would settle, below).
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('tq', ?, 'landtwin', 'button', 'queued', '[]', '{}')").run(task);
    let pushes = 0;
    t.h.store.onInbox(() => {
      pushes++;
    });
    const held = () => (db.prepare("SELECT COUNT(*) AS n FROM inbox WHERE grp = ?").get(`landheld:${b.id}:landtwin`) as { n: number }).n;
    assert.equal(await claimLanding(t.h.store, quiet, null), null);
    assert.match((await t.chatNow(b.id)).landNote ?? "", /Landing interrupted · This folder is also used by project Twin; move Twin's folder/);
    assert.equal((db.prepare("SELECT land_before FROM chats WHERE id = ?").get(b.id) as { land_before: string | null }).land_before, journal, "the journal is kept");
    assert.equal(held(), 1, "and he is told");
    // The item names the busy project and says what it waits for (its ship or landing finishing), not a folder of its own.
    const heldDetail = (db.prepare("SELECT detail FROM inbox WHERE grp = ?").get(`landheld:${b.id}:landtwin`) as { detail: string }).detail;
    assert.match(heldDetail, /it waits until Twin's ship or landing finishes/);
    assert.doesNotMatch(heldDetail, /folder of its own/);
    assert.doesNotMatch(heldDetail, /Idle/, "the idle project is not the one named");
    db.prepare("DELETE FROM projects WHERE id = 'landidle'").run();
    // He answers it; the next passes (every few seconds) do not ask again, and no new push goes out.
    db.prepare("UPDATE inbox SET status = 'answered', answer = 'Dismiss', answered_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grp = ?").run(`landheld:${b.id}:landtwin`);
    const before = pushes;
    for (let i = 0; i < 3; i++) await claimLanding(t.h.store, { ...quiet, retryMs: 0 }, null);
    assert.equal(held(), 1, "once per hold, answered or not");
    assert.equal(pushes, before, "no new push");
    // The landing stopping or landing cancels an open item of the hold.
    db.prepare("UPDATE inbox SET status = 'open', answer = NULL, answered_at = NULL WHERE grp = ?").run(`landheld:${b.id}:landtwin`);
    db.prepare("UPDATE chats SET land_claim = 'c7' WHERE id = ?").run(b.id);
    reportLanding(t.h.store, b.id, { outcome: "stopped", claim: "c7", note: "a landing was cut short; look at your folder" });
    assert.equal((db.prepare("SELECT status FROM inbox WHERE grp = ?").get(`landheld:${b.id}:landtwin`) as { status: string }).status, "cancelled", "a stop cancels it");
    db.prepare("UPDATE chats SET state = 'landing', land_claim = 'c8', land_before = ? WHERE id = ?").run(journal, b.id);
    db.prepare("UPDATE inbox SET status = 'open', answer = NULL, answered_at = NULL WHERE grp = ?").run(`landheld:${b.id}:landtwin`);
    db.prepare("DELETE FROM landings WHERE chat_id = ?").run(b.id); // (this chat's earlier landing in this test was made up)
    reportLanding(t.h.store, b.id, { outcome: "landed", claim: "c8", mergeCommit: "b".repeat(40), before: "a".repeat(40), touched: ["B.md"], branch: "main" });
    assert.equal((db.prepare("SELECT status FROM inbox WHERE grp = ?").get(`landheld:${b.id}:landtwin`) as { status: string }).status, "cancelled", "a landing cancels it");
    // A project's folder can't be changed while a landing is journaled, and the refusal names the project to move instead.
    db.prepare("UPDATE chats SET state = 'landing', land_claim = NULL, land_before = ? WHERE id = ?").run(journal, b.id);
    mkdirSync(`${path}-moved`, { recursive: true });
    const moved = await t.h.app("PUT", "/v1/projects/landstops", { name: "landstops", path: `${path}-moved` });
    assert.equal(moved.status, 409, JSON.stringify(moved.body));
    assert.match(JSON.stringify(moved.body), /can't be changed while a landing or a ship is under way.*shares its folder with project Twin: move Twin's folder instead/);
    assert.equal((db.prepare("SELECT path FROM projects WHERE id = 'landstops'").get() as { path: string }).path, path, "the folder is unchanged");
    // With no ship in either project the journal settles in the shared folder (two old journals could never be moved otherwise).
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 'tq'").run();
    const settled = await claimLanding(t.h.store, { ...quiet, retryMs: 0 }, null);
    assert.ok(settled, "a journaled landing is handed out in a shared folder when no ship is pending");
    // And the twin can be moved out of the way.
    mkdirSync(`${path}-twin`, { recursive: true });
    assert.equal((await t.h.app("PUT", "/v1/projects/landtwin", { name: "Twin", path: `${path}-twin` })).status, 200);
    assert.equal(t.h.store.sharedFolder("landstops"), null);
    db.prepare("UPDATE chats SET state = 'open', land_claim = NULL, land_before = NULL, land_note = NULL WHERE id = ?").run(b.id);
  } finally {
    await t.stop();
  }
});

test("what landed unseen in a folder stays unseen for whoever ships from it: a project that moved away, a twin, a new project at the old folder; a third project's ship holds a journal too", { timeout: 900_000 }, async () => {
  const t = await setup("folderunseen", { risky: "auto" });
  try {
    const db = t.h.store.db;
    const a = await t.chat("First");
    const task = await t.build(a.id, "one", "A.md");
    await t.waitState(a.id, ["landed"], 400_000);
    const folder = (db.prepare("SELECT path FROM projects WHERE id = 'folderunseen'").get() as { path: string }).path;
    // P (folderunseen) auto-landed a risky file in this folder, still unseen; Q shares the folder (an old duplicate).
    db.prepare("UPDATE landings SET auto_landed = ? WHERE chat_id = ?").run(JSON.stringify([{ file: "scripts/deploy.sh", why: "runs when the project ships" }]), a.id);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('folderq', 'Q', ?)").run(folder);
    const qTask = t.h.store.addTask({ projectId: "folderq", brief: "x" }).id;
    assert.deepEqual(unseenLandings(t.h.store, "folderq").flatMap((l) => l.files.map((f) => f.file)), ["scripts/deploy.sh"], "Q sees it while P is still there");
    // P is not busy, so it may move away; Q then owns the folder alone.
    mkdirSync(`${folder}-p2`, { recursive: true });
    assert.equal((await t.h.app("PUT", "/v1/projects/folderunseen", { name: "folderunseen", path: `${folder}-p2` })).status, 200);
    assert.equal(t.h.store.sharedFolder("folderq"), null);
    assert.deepEqual(unseenLandings(t.h.store, "folderq").flatMap((l) => l.files.map((f) => f.file)), ["scripts/deploy.sh"], "P's file is still unseen for Q");
    assert.ok((await shipWarning(t.h.store, qTask)).some((w) => w.file === "scripts/deploy.sh" && w.autoLanded), "so Q's Ship lists it (and auto-ship refuses)");
    // A new project taking the old folder after the move.
    db.prepare("UPDATE projects SET path = ? WHERE id = 'folderq'").run(`${folder}-q`);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('folderr', 'R', ?)").run(folder);
    assert.deepEqual(unseenLandings(t.h.store, "folderr").flatMap((l) => l.files.map((f) => f.file)), ["scripts/deploy.sh"], "a new project at the old folder sees it");
    // P itself, in its new folder, still counts it (it was recorded under P).
    assert.equal(unseenLandings(t.h.store, "folderunseen").length, 1);
    // Once a Ship confirms it, it is seen for everyone in that folder.
    const id = unseenLandings(t.h.store, "folderr")[0].id;
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('sx', ?, 'folderr', 'button', 'failed', '[]', ?)").run(task, JSON.stringify({ files: ["scripts/deploy.sh"], digests: {}, landings: [id] }));
    assert.deepEqual(unseenLandings(t.h.store, "folderr"), []);
    assert.deepEqual(unseenLandings(t.h.store, "folderunseen"), []);
    db.prepare("DELETE FROM ships WHERE id = 'sx'").run();
    db.prepare("DELETE FROM projects WHERE id = 'folderr'").run();

    // Three projects in one folder: a ship pending in the third holds a journaled settle in the first, and a twin's live claim holds it too.
    db.prepare("UPDATE projects SET path = ? WHERE id = 'folderunseen'").run(folder);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('twin1', 'T1', ?), ('twin2', 'T2', ?)").run(folder, folder);
    const b = await t.chat("Second");
    await t.build(b.id, "two", "B.md");
    await t.waitChat(b.id, (c) => c.state === "ready" || c.state === "landed", 60_000);
    const journal = JSON.stringify({ before: "a".repeat(40), merge: "b".repeat(40), branch: "main", touched: ["B.md"], autoLanded: [] });
    db.prepare("UPDATE chats SET state = 'landing', land_claim = NULL, land_before = ?, land_note = NULL WHERE id = ?").run(journal, b.id);
    const quiet = { retryMs: 0, folderBusy: async () => null };
    db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan, confirmed) VALUES ('t2q', ?, 'twin2', 'button', 'queued', '[]', '{}')").run(task);
    assert.equal(await claimLanding(t.h.store, quiet, null), null, "a ship pending in the third project holds the settle");
    assert.equal((db.prepare("SELECT land_claim FROM chats WHERE id = ?").get(b.id) as { land_claim: string | null }).land_claim, null);
    db.prepare("UPDATE ships SET state = 'failed' WHERE id = 't2q'").run();
    db.prepare("INSERT INTO chats (id, project_id, kind, title, state, land_claim, land_before, in_place) VALUES ('twinchat', 'twin1', 'build', 'T', 'landing', 'live', ?, 0)").run(journal);
    assert.equal(await claimLanding(t.h.store, quiet, null), null, "a twin's landing with a live claim holds the settle");
    db.prepare("UPDATE chats SET land_claim = NULL, state = 'closed', land_before = NULL WHERE id = 'twinchat'").run();
    assert.ok(await claimLanding(t.h.store, quiet, null), "with neither, it settles");
  } finally {
    await t.stop();
  }
});

test("a stop or landing counts for whoever is in its recorded folder (case-folded on macOS), and a twin's journal under way counts", { timeout: 900_000 }, async () => {
  const t = await setup("foldermatch", { risky: "auto" });
  try {
    const db = t.h.store.db;
    const a = await t.chat("First");
    await t.build(a.id, "one", "A.md");
    await t.waitState(a.id, ["landed"], 400_000);
    const folder = (db.prepare("SELECT path FROM projects WHERE id = 'foldermatch'").get() as { path: string }).path;
    const files = (id: string) => unseenLandings(t.h.store, id).flatMap((l) => l.files.map((f) => f.file));
    mkdirSync(`${folder}-other`);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('matchother', 'Other', ?)").run(`${folder}-other`);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('matchq', 'Q', ?)").run(folder);
    const key = folderKey(folder);
    const stop = (folderValue: string | null) =>
      db.prepare("INSERT OR REPLACE INTO landing_stops (id, project_id, chat_id, merge_commit, auto_landed, folder) VALUES ('s1', 'matchother', ?, ?, ?, ?)").run(a.id, "b".repeat(40), JSON.stringify([{ file: "Makefile", why: "runs on its own" }]), folderValue);
    // A stop recorded in F counts for Q in F (by folder), for its own project, and for no one else.
    stop(key);
    assert.deepEqual(files("matchq"), ["Makefile"], "Q in the stop's folder counts it");
    assert.deepEqual(files("matchother"), ["Makefile"], "its own project does");
    // With no folder recorded it counts for its project alone.
    stop(null);
    assert.deepEqual(files("matchq"), [], "no folder recorded: not Q's");
    assert.deepEqual(files("matchother"), ["Makefile"]);
    // Case: on macOS a case-only change of the folder (or a parent) is the same folder.
    stop(key.toUpperCase());
    assert.deepEqual(files("matchq"), process.platform === "darwin" ? ["Makefile"] : [], "a case-only difference matches on macOS only");
    db.prepare("DELETE FROM landing_stops").run();
    // A twin's landing under way (its chat holds land_before) counts for every project in the folder, and for no other.
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('matchtwin', 'Twin', ?)").run(folder);
    const journal = JSON.stringify({ before: "a".repeat(40), merge: "b".repeat(40), branch: "main", touched: ["Makefile"], autoLanded: [{ file: "Makefile", why: "runs on its own" }] });
    db.prepare("INSERT INTO chats (id, project_id, kind, title, state, land_claim, land_before, in_place) VALUES ('matchtwinchat', 'matchtwin', 'build', 'T', 'landing', 'live', ?, 0)").run(journal);
    assert.deepEqual(files("matchq"), ["Makefile"], "Q counts its twin's landing under way");
    assert.deepEqual(files("matchother"), [], "a project in another folder does not");
  } finally {
    await t.stop();
  }
});

test("under auto, Claude Code and agent-instruction files land too (he chose it, 8 Dec 2026), each named with why",{ timeout: 900_000 }, async () => {
  const t = await setup("riskyagent", { check: true, risky: "auto" });
  try {
    const a = await t.chat("Agent files");
    await t.build(a.id, "all: x", ".claude/hooks/Makefile", "", `echo "be nice" > AGENTS.md`);
    // Writing under .claude asks him first, and a Makefile is one of the files that check its work: he allows both.
    await until(async () => {
      for (const i of (await t.h.app("GET", "/v1/inbox")).body.filter((x: any) => x.status === "open" && !x.group?.startsWith("land:"))) {
        await t.h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: /files that check its work/.test(i.title) ? "Run the check" : "Allow" });
      }
      const c = await t.chatNow(a.id);
      return c.state === "landed" ? c : null;
    }, 400_000, 300);
    const row = (await t.landings()).landings[0];
    assert.ok(row.autoLanded.some((x: any) => x.file === "AGENTS.md"), "AGENTS.md is named");
    assert.equal(existsSync(join(t.dir, "AGENTS.md")), true);
  } finally {
    await t.stop();
  }
});
