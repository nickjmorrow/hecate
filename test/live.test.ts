// Live replies in the hub (src/hub/live.ts): offsets and dedupe, the hello's snapshot, a dropped connection on either
// side, a slow client, his Stop, the bounds, and an old client that never asked. Everything is made up.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { APP, listen, settle, startHub, until } from "./helpers.ts";
import { LiveHub } from "../src/hub/live.ts";
import { REPLY_MAX, replyText } from "../src/shared/live.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-live-"));

async function hub(name: string, live: Record<string, number> = {}) {
  const projectsDir = join(scratch, name);
  const h = await startHub({ projectsDir }, { live });
  for (const id of ["alpha", "beta"]) {
    const dir = join(projectsDir, id);
    mkdirSync(dir, { recursive: true });
    h.store.upsertProject({ id, name: id.toUpperCase(), path: dir, checkCommand: "true" });
  }
  /** A task of alpha's, claimed by the runner. */
  const claimed = async (projectId = "alpha") => {
    const id = (await h.app("POST", `/v1/projects/${projectId}/tasks`, { brief: "Made-up work" })).body.id as string;
    assert.equal((await h.runner("POST", "/v1/tasks/claim")).body.task?.id, id);
    return id;
  };
  const post = (taskId: string, ops: unknown[], projectId = "alpha") => h.runner("POST", "/v1/live", { projectId, taskId, ops });
  return { h, claimed, post };
}
const sidOf = (taskId: string, n = 0) => `task:${taskId}/msg_made_up/${n}`;
const open = (sid: string) => ({ sid, op: "open", kind: "text" });
const text = (sid: string, at: number, s: string) => ({ sid, op: "text", at, s });

/** What a client holds for one stream: its hello snapshot, then each frame's text applied by offset (the app's rule). */
function reassemble(frames: { event: string; data: any }[], sid: string): string {
  let t = "";
  let held = 0;
  for (const f of frames) {
    if (f.event === "message") {
      const s = f.data.live?.snapshots?.find((x: any) => x.sid === sid);
      if (s) [t, held] = [s.text, s.seq];
      continue;
    }
    if (f.data.snapshots) {
      const s = f.data.snapshots.find((x: any) => x.sid === sid);
      if (s) [t, held] = [s.text, s.seq];
      continue;
    }
    if (f.data.sid !== sid || f.data.seq <= held) continue;
    held = f.data.seq;
    for (const op of f.data.ops) {
      if (op.op !== "text") continue;
      assert.ok(op.at <= t.length, `no gap (at ${op.at}, have ${t.length})`);
      t += op.s.slice(t.length - op.at);
    }
  }
  return t;
}

describe("live replies: offsets, snapshots and resumes", () => {
  test("text is applied by offset: a repeat adds nothing, a gap adds nothing and the answer says where to send from", async () => {
    const { h, claimed, post } = await hub("offsets");
    const c = await listen(h.url, APP, "?live=alpha");
    try {
      const t = await claimed();
      const sid = sidOf(t);
      let r = await post(t, [open(sid), text(sid, 0, "Hello")]);
      assert.deepEqual(r.body, { at: { [sid]: 5 }, unknown: [], ended: [], stop: false });
      // The same batch again (a retry whose answer was lost): nothing new.
      r = await post(t, [open(sid), text(sid, 0, "Hello")]);
      assert.equal(r.body.at[sid], 5);
      // Overlapping: only the part past what it holds.
      r = await post(t, [text(sid, 3, "lo, wor")]);
      assert.equal(r.body.at[sid], 10);
      // A gap: not applied; it says 10.
      r = await post(t, [text(sid, 12, "ld")]);
      assert.equal(r.body.at[sid], 10);
      r = await post(t, [text(sid, 10, "ld")]);
      assert.equal(r.body.at[sid], 12);
      await until(() => c.live().filter((f) => f.sid === sid).length === 3);
      await settle();
      const frames = c.live().filter((f) => f.sid === sid);
      assert.deepEqual(frames.map((f) => f.ops), [
        [{ op: "open", kind: "text", name: null }, { op: "text", at: 0, s: "Hello" }],
        [{ op: "text", at: 5, s: ", wor" }],
        [{ op: "text", at: 10, s: "ld" }],
      ]);
      assert.ok(frames[0].seq < frames[1].seq && frames[1].seq < frames[2].seq);
      assert.equal((await h.app("GET", `/v1/live?sid=${encodeURIComponent(sid)}`)).body.text, "Hello, world");
      // A sid the hub doesn't know (a hub restart): it says so, and the runner sends the open and text from 0.
      r = await post(t, [text(sidOf(t, 1), 4, "late")]);
      assert.deepEqual(r.body.unknown, [sidOf(t, 1)]);
    } finally {
      await c.close();
      await h.stop();
    }
  });

  test("a client joining mid-reply gets a snapshot and its seq in the hello, and every later frame after it", async () => {
    const { h, claimed, post } = await hub("hello");
    try {
      const t = await claimed();
      const sid = sidOf(t);
      await post(t, [open(sid), text(sid, 0, "Half a ")]);
      const c = await listen(h.url, APP, "?live=alpha");
      await until(() => c.frames.length > 0);
      const hello = c.frames[0].data;
      assert.equal(hello.live.snapshots.length, 1);
      assert.deepEqual([hello.live.snapshots[0].sid, hello.live.snapshots[0].text, hello.live.snapshots[0].kind], [sid, "Half a ", "text"]);
      assert.equal(hello.live.seq, hello.live.snapshots[0].seq);
      await post(t, [text(sid, 7, "reply.")]);
      await until(() => c.live().length === 1);
      assert.ok(c.live()[0].seq > hello.live.seq);
      assert.equal(reassemble(c.frames, sid), "Half a reply.");
      await c.close();
    } finally {
      await h.stop();
    }
  });

  test("a connection dropped mid-stream, on either side, loses and repeats nothing: 50 runs, reassembled text equals the stored reply", async () => {
    const { h, claimed, post } = await hub("drops");
    try {
      for (let run = 0; run < 50; run++) {
        const t = await claimed(run % 2 ? "beta" : "alpha");
        const projectId = run % 2 ? "beta" : "alpha";
        const sid = sidOf(t);
        const reply = `Run ${run}: ` + Array.from({ length: 30 }, (_, i) => `word${(run * 31 + i) % 97} `).join("") + "end.";
        // The runner's side: chunks of random size; some POSTs are "lost" after the hub took them (the runner sends
        // again from its last acknowledged offset), some repeat, some send from too far on and are told where to start.
        let acked = 0;
        let sent = 0;
        let a = await listen(h.url, APP, `?live=${projectId}`);
        const clients = [a];
        const dropAt = 1 + Math.floor(Math.random() * 8);
        await post(t, [open(sid)], projectId);
        let step = 0;
        while (acked < reply.length) {
          sent = Math.min(reply.length, sent + 1 + Math.floor(Math.random() * 12));
          const lost = Math.random() < 0.25;
          const from = Math.random() < 0.15 ? Math.min(sent, acked + 3) : acked; // sometimes past a gap
          const r = await post(t, [text(sid, from, reply.slice(from, sent))], projectId);
          assert.equal(r.status, 200);
          if (!lost) acked = r.body.at[sid];
          else sent = acked; // the answer never came: send again from what it last heard
          if (++step === dropAt) {
            // The app's side: its connection drops and it reconnects; the hello snapshot carries it on.
            await a.close();
            a = await listen(h.url, APP, `?live=${projectId}`);
            clients.push(a);
          }
        }
        await post(t, [{ sid, op: "end" }], projectId);
        // The stored reply, carrying the sid, takes the live row's place.
        const stored = await h.runner("POST", "/v1/events", { projectId, taskId: t, kind: "assistant_text", data: { role: "worker", text: reply, sid } });
        assert.equal(stored.status, 200);
        await until(() => a.live().some((f) => f.sid === sid && f.ops.some((o: any) => o.op === "stored")));
        const last = clients.at(-1)!;
        assert.equal(reassemble(last.frames, sid), reply, `run ${run}`);
        assert.equal((await h.app("GET", `/v1/live?sid=${encodeURIComponent(sid)}`)).status, 404, "the buffer is gone once stored");
        for (const c of clients) await c.close();
        h.store.addEvent({ projectId, taskId: t, kind: "task_done", data: { summary: "made-up" } });
      }
    } finally {
      await h.stop();
    }
  });

  test("a slow client is skipped, then gets one snapshot when it drains", () => {
    const store = { db: { prepare: () => ({ get: () => undefined }) }, place: () => ({}) } as any;
    const live = new LiveHub(store, { sweepMs: 0 });
    // A made-up stream, put straight in.
    const s = { sid: "task:t1/m/0", projectId: "alpha", taskId: "t1", chatId: null, scope: null, kind: "text", name: null, text: "", bytes: 0, seq: 0, lastAt: 0, ended: null, endedAt: 0, n: 1 };
    (live as any).streams.set(s.sid, s);
    const writes: string[] = [];
    const res = Object.assign(new EventEmitter(), { full: true, write(line: string) { writes.push(line); return !this.full; } });
    live.add(res as unknown as ServerResponse, { projects: new Set(["alpha"]), chats: new Set(), scopes: new Set() });
    s.text = "One";
    (live as any).emit(s, [{ op: "text", at: 0, s: "One" }]);
    s.text = "One two";
    (live as any).emit(s, [{ op: "text", at: 3, s: " two" }]);
    s.text = "One two three";
    (live as any).emit(s, [{ op: "text", at: 7, s: " three" }]);
    assert.equal(writes.length, 1, "after a write that didn't fit, nothing more until it drains");
    res.full = false;
    res.emit("drain");
    assert.equal(writes.length, 2);
    const snapshot = JSON.parse(writes[1].split("data: ")[1]);
    assert.equal(snapshot.snapshots[0].text, "One two three");
    live.close();
  });
});

describe("live replies: Stop, the stored reply and the bounds", () => {
  test("his Stop ends the stream at once and stores what arrived once; the late full message and the runner's next batch store nothing more", async () => {
    const { h, claimed, post } = await hub("stop");
    const c = await listen(h.url, APP, "?live=alpha");
    try {
      const t = await claimed();
      const sid = sidOf(t);
      await post(t, [open(sid), text(sid, 0, "Partly written")]);
      await h.runner("POST", "/v1/runner/heartbeat"); // the runner is up, so the task stops through it
      assert.equal((await h.app("POST", `/v1/tasks/${t}/stop`)).status, 200);
      await until(() => c.live().some((f) => f.sid === sid && f.ops.some((o: any) => o.op === "stored")));
      const ends = c.live().flatMap((f) => (f.sid === sid ? f.ops : [])).filter((o: any) => o.op === "end");
      assert.deepEqual(ends, [{ op: "end", reason: "stopped" }]);
      const texts = () => h.store.events("alpha").filter((e) => e.kind === "assistant_text");
      assert.equal(texts().length, 1);
      assert.deepEqual(texts()[0].data, { role: "worker", text: "Partly written", sid, cut: true, stopped: true });
      // The runner's next batch hears "stop", and nothing it carries is taken.
      const r = await post(t, [text(sid, 14, " and more")]);
      assert.equal(r.body.stop, true);
      assert.deepEqual(r.body.ended, [sid]);
      // The SDK's late full message for the stream is not stored a second time.
      const late = await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: t, kind: "assistant_text", data: { role: "worker", text: "Partly written, and the rest", sid } });
      assert.deepEqual(late.body, { skipped: true });
      assert.equal(texts().length, 1);
    } finally {
      await c.close();
      await h.stop();
    }
  });

  test("his Stop of an orchestrator turn keeps its reply so far, once, as the row with the stream's id", async () => {
    const { h } = await hub("orch-stop");
    const c = await listen(h.url, APP, "?live=orch");
    try {
      assert.equal((await h.runner("PUT", "/v1/orchestrator/run", { running: true })).status, 200);
      const work = "orch:/msg_made_up/0";
      const sid = "orch:/msg_made_up/2";
      const r = await h.runner("POST", "/v1/live", { scope: "", ops: [open(work), text(work, 0, "Looking at the board."), { sid: work, op: "end" }, open(sid), text(sid, 0, "Two projects are")] });
      assert.equal(r.status, 200);
      assert.equal((await h.app("POST", "/v1/orchestrator/stop")).status, 200);
      const rows = async () => (await h.app("GET", "/v1/chat")).body.filter((m: any) => m.from === "orchestrator");
      assert.deepEqual((await rows()).map((m: any) => [m.id, m.text]), [[sid, "Two projects are\n\n(stopped)"]]);
      await until(() => c.live().some((f) => f.sid === sid && f.ops.some((o: any) => o.op === "stored")));
      assert.ok(c.live().some((f) => f.sid === work && f.ops.some((o: any) => o.op === "drop")), "its working text goes");
      assert.equal((await h.runner("POST", "/v1/live", { scope: "", ops: [text(sid, 16, " busy")] })).body.stop, true);
      // The runner's own post of the reply (with more text than reached the hub) stores nothing twice.
      assert.equal((await h.runner("POST", "/v1/orchestrator/turn", { messages: [], answers: [], cursor: 0, reply: "Two projects are busy\n\n(stopped)", sdkSessionId: null, sid })).status, 200);
      assert.equal((await rows()).length, 1);
      // Another orchestrator's sid is refused on the turn.
      assert.equal((await h.runner("POST", "/v1/orchestrator/turn", { messages: [], answers: [], cursor: 0, reply: "x", sdkSessionId: null, sid: "orch:alpha/m/0" })).status, 400);
    } finally {
      await c.close();
      await h.stop();
    }
  });

  test("past the reply limit the stream ends cleanly, cut where the stored reply is cut, and the stored reply still arrives", async () => {
    const { h, claimed, post } = await hub("cap");
    const c = await listen(h.url, APP, "?live=alpha");
    try {
      const t = await claimed();
      const sid = sidOf(t);
      const long = "abcdefghij".repeat(REPLY_MAX / 10 + 50);
      let r = await post(t, [open(sid), text(sid, 0, long.slice(0, 15_000))]);
      r = await post(t, [text(sid, 15_000, long.slice(15_000))]);
      assert.equal(r.body.at[sid], REPLY_MAX);
      assert.deepEqual(r.body.ended, [sid]);
      assert.deepEqual((await post(t, [text(sid, REPLY_MAX, "more")])).body.ended, [sid], "nothing more is taken");
      await until(() => c.live().some((f) => f.ops.some((o: any) => o.op === "end")));
      assert.equal(reassemble(c.frames, sid), long.slice(0, REPLY_MAX));
      await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: t, kind: "assistant_text", data: { role: "worker", text: long, sid } });
      const stored = h.store.events("alpha").find((e) => e.kind === "assistant_text")!;
      assert.equal(stored.data.text, replyText(long).text);
      assert.equal(stored.data.text, long.slice(0, REPLY_MAX), "the live text and the stored one are the same");
      assert.equal(stored.data.cut, true);
      // The one function never splits a pair: an emoji across the limit is left out whole.
      const pair = "x".repeat(REPLY_MAX - 1) + "\u{1F600}";
      assert.equal(replyText(pair).text.length, REPLY_MAX - 1);
    } finally {
      await c.close();
      await h.stop();
    }
  });

  test("past the open-stream cap a stream is never opened, and its stored reply still arrives", async () => {
    const { h, claimed, post } = await hub("open-cap", { maxOpen: 2 });
    try {
      const t = await claimed();
      const r = await post(t, [open(sidOf(t, 0)), open(sidOf(t, 1)), open(sidOf(t, 2)), text(sidOf(t, 2), 0, "third")]);
      assert.deepEqual(r.body.ended, [sidOf(t, 2)]);
      assert.equal((await h.app("GET", `/v1/live?sid=${encodeURIComponent(sidOf(t, 2))}`)).status, 404);
      assert.equal((await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: t, kind: "assistant_text", data: { role: "worker", text: "third", sid: sidOf(t, 2) } })).status, 200);
      assert.equal(h.store.events("alpha").filter((e) => e.kind === "assistant_text").length, 1);
    } finally {
      await h.stop();
    }
  });

  test("a stream with no end op is closed when its task ends, when the runner starts again, and when it goes quiet", async () => {
    const { h, claimed, post } = await hub("closes", { idleMs: 300, sweepMs: 50, keepMs: 60_000 });
    const c = await listen(h.url, APP, "?live=alpha,beta");
    const endOf = (sid: string) => c.live().flatMap((f) => (f.sid === sid ? f.ops : [])).find((o: any) => o.op === "end");
    try {
      const a = await claimed("alpha");
      await post(a, [open(sidOf(a)), text(sidOf(a), 0, "x")]);
      await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: a, kind: "task_failed", data: { reason: "made-up" } });
      await until(() => endOf(sidOf(a)));
      assert.deepEqual(endOf(sidOf(a)), { op: "end", reason: "gone" });
      assert.equal((await h.app("GET", `/v1/live?sid=${encodeURIComponent(sidOf(a))}`)).status, 404);

      const q = await claimed("alpha");
      await post(q, [open(sidOf(q)), text(sidOf(q), 0, "z")]);
      await until(() => endOf(sidOf(q)), 5_000);
      assert.deepEqual(endOf(sidOf(q)), { op: "end", reason: "gone" }, "quiet past idleMs");

      const b = await claimed("beta");
      await post(b, [open(sidOf(b)), text(sidOf(b), 0, "y")], "beta");
      await h.runner("POST", "/v1/runner/started", {});
      await until(() => endOf(sidOf(b)));
      assert.deepEqual(endOf(sidOf(b)), { op: "end", reason: "gone" });
    } finally {
      await c.close();
      await h.stop();
    }
  });

  test("ops never write to the database or poke the stream, and an old client without ?live= sees no change at all", async () => {
    const { h, claimed, post } = await hub("quiet");
    const old = await listen(h.url, APP);
    const fresh = await listen(h.url, APP, "?live=alpha");
    try {
      const t = await claimed();
      await settle();
      const before = { rows: h.store.changeCount(), seq: h.store.lastSeq(), old: old.frames.length };
      const sid = sidOf(t);
      let at = 0;
      await post(t, [open(sid)]);
      for (let i = 0; i < 40; i++) {
        const s = `token${i} `;
        await post(t, [text(sid, at, s), ...(i % 5 === 0 ? [{ sid: sidOf(t, 1), op: "open", kind: "tool", name: "Edit" }, { sid: sidOf(t, 1), op: "tool", bytes: i * 10 }] : [])]);
        at += s.length;
      }
      await post(t, [{ sid, op: "end" }]);
      await until(() => fresh.live().length >= 41);
      await settle();
      assert.equal(h.store.changeCount(), before.rows, "no row written by any op");
      assert.equal(h.store.lastSeq(), before.seq, "no event stored by any op");
      assert.equal(old.frames.length, before.old, "the old client got no frame and no poke");
      assert.ok(old.frames.every((f) => f.event === "message" && f.data.live === undefined));
      assert.deepEqual(Object.keys(old.frames[0].data).sort(), ["epoch", "seq"], "its hello is as it always was");
    } finally {
      await old.close();
      await fresh.close();
      await h.stop();
    }
  });
});
