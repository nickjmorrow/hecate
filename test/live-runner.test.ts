// The runner's live sender (src/runner/live.ts) on a made-up clock: the first text at once, then a POST per 75 ms or
// per 4 KB; one POST at a time; a failed POST sent again from what the hub holds; a hub that lost the stream gets it
// from 0; a refusal or "ended" stops it; "stop" is told at once. And `intake`: a delta is never a sign of life or billed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LiveSender, intake, type LiveClock } from "../src/runner/live.ts";
import type { LiveBatch, LiveOp } from "../src/shared/live.ts";

function fakeClock() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let ids = 0;
  const clock: LiveClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++ids;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout: (id) => (timers = timers.filter((t) => t.id !== id)),
  };
  return {
    clock,
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = t.at;
        t.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}
const flush = () => new Promise((r) => setImmediate(r));

/** A made-up hub: holds each stream's text by offset, as the real one does, and answers as it would. */
function fakeHub() {
  const held = new Map<string, string>();
  const known = new Set<string>();
  const batches: LiveBatch[] = [];
  let fail = 0;
  let status = 200;
  const extra: { ended?: string[]; stop?: boolean } = {};
  const post = async (b: LiveBatch) => {
    batches.push(structuredClone(b));
    if (fail > 0) {
      fail--;
      throw new Error("made-up network failure");
    }
    if (status !== 200) return { status, body: { error: "made-up" } };
    const at: Record<string, number> = {};
    const unknown: string[] = [];
    for (const op of b.ops) {
      if (op.op === "open") {
        known.add(op.sid);
        held.set(op.sid, held.get(op.sid) ?? "");
      } else if (!known.has(op.sid)) unknown.push(op.sid);
      else if (op.op === "text") {
        const t = held.get(op.sid)!;
        if (op.at <= t.length) held.set(op.sid, t + op.s.slice(t.length - op.at));
      }
      if (known.has(op.sid)) at[op.sid] = held.get(op.sid)!.length;
    }
    return { status: 200, body: { at, unknown, ended: extra.ended ?? [], stop: extra.stop ?? false } };
  };
  return {
    post,
    held,
    known,
    batches,
    failNext: (n: number) => (fail = n),
    setStatus: (s: number) => (status = s),
    extra,
    /** Forgets everything, as a restarted hub would. */
    restart: () => (held.clear(), known.clear()),
  };
}
const ev = {
  start: (id = "msg_a") => ({ type: "message_start", message: { id } }),
  text: (index: number) => ({ type: "content_block_start", index, content_block: { type: "text", text: "" } }),
  tool: (index: number, name: string) => ({ type: "content_block_start", index, content_block: { type: "tool_use", id: "toolu_x", name, input: {} } }),
  thinking: (index: number) => ({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } }),
  delta: (index: number, text: string) => ({ type: "content_block_delta", index, delta: { type: "text_delta", text } }),
  json: (index: number, partial_json: string) => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } }),
  think: (index: number, thinking: string) => ({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking } }),
  stop: (index: number) => ({ type: "content_block_stop", index }),
};
const owner = { projectId: "alpha", taskId: "11111111-2222-3333-4444-555555555555" };
const SID = `task:${owner.taskId}/msg_a/0`;
const textOps = (b: LiveBatch) => b.ops.filter((o): o is Extract<LiveOp, { op: "text" }> => o.op === "text");

test("the first text goes at once; the rest is coalesced into one POST per 75 ms", async () => {
  const c = fakeClock();
  const hub = fakeHub();
  const live = new LiveSender(hub.post, owner, { clock: c.clock });
  live.feed(ev.start());
  live.feed(ev.text(0));
  assert.equal(hub.batches.length, 0, "an open alone waits for the flush");
  live.feed(ev.delta(0, "Hel"));
  await flush();
  assert.equal(hub.batches.length, 1, "the first text went at once");
  assert.deepEqual(hub.batches[0].ops, [{ sid: SID, op: "open", kind: "text" }, { sid: SID, op: "text", at: 0, s: "Hel" }]);
  assert.deepEqual([hub.batches[0].projectId, hub.batches[0].taskId], ["alpha", owner.taskId]);
  for (const s of ["lo", ", ", "wor", "ld"]) live.feed(ev.delta(0, s));
  await c.advance(74);
  assert.equal(hub.batches.length, 1, "nothing before 75 ms");
  await c.advance(1);
  assert.equal(hub.batches.length, 2);
  assert.deepEqual(textOps(hub.batches[1]), [{ sid: SID, op: "text", at: 3, s: "lo, world" }]);
  live.feed(ev.stop(0));
  await c.advance(75);
  assert.deepEqual(hub.batches[2].ops, [{ sid: SID, op: "end" }]);
  assert.equal(hub.held.get(SID), "Hello, world");
  await c.advance(1000);
  assert.equal(hub.batches.length, 3, "nothing more to send");
});

test("4 KB waiting goes at once, without waiting for the timer", async () => {
  const c = fakeClock();
  const hub = fakeHub();
  const live = new LiveSender(hub.post, owner, { clock: c.clock });
  live.feed(ev.start());
  live.feed(ev.text(0));
  live.feed(ev.delta(0, "x"));
  await flush();
  live.feed(ev.delta(0, "y".repeat(4096)));
  await flush();
  assert.equal(hub.batches.length, 2);
  assert.equal(textOps(hub.batches[1])[0].s.length, 4096);
});

test("one POST at a time; a failed POST is sent again from what the hub holds, and a restarted hub gets the stream from 0", async () => {
  const c = fakeClock();
  const hub = fakeHub();
  let release!: () => void;
  const slow = async (b: LiveBatch) => {
    if (hub.batches.length === 0) await new Promise<void>((r) => (release = r));
    return hub.post(b);
  };
  const live = new LiveSender(slow, owner, { clock: c.clock });
  live.feed(ev.start());
  live.feed(ev.text(0));
  live.feed(ev.delta(0, "One "));
  await flush();
  live.feed(ev.delta(0, "two "));
  await c.advance(200);
  assert.equal(hub.batches.length, 0, "the first POST hasn't answered: no second one beside it");
  release();
  await c.advance(0);
  await c.advance(75);
  assert.equal(hub.held.get(SID), "One two ");
  // Lost twice: sent again from 8 each time, after a growing pause.
  hub.failNext(2);
  live.feed(ev.delta(0, "three "));
  await c.advance(75);
  await c.advance(150);
  await c.advance(300);
  assert.equal(hub.held.get(SID), "One two three ");
  const resent = hub.batches.slice(-3).map((b) => textOps(b)[0]);
  assert.deepEqual(resent.map((o) => [o.at, o.s]), [[8, "three "], [8, "three "], [8, "three "]]);
  // The hub restarts and forgets it: it says "unknown", and the next POST opens it again with all the text.
  hub.restart();
  live.feed(ev.delta(0, "four"));
  await c.advance(75);
  await c.advance(75);
  assert.equal(hub.held.get(SID), "One two three four");
  const again = hub.batches.at(-1)!;
  assert.deepEqual(again.ops[0], { sid: SID, op: "open", kind: "text" });
  assert.deepEqual(textOps(again)[0], { sid: SID, op: "text", at: 0, s: "One two three four" });
});

test("a refusal stops the sender for good; an ended stream is never sent again; stop is told at once", async () => {
  const c = fakeClock();
  const hub = fakeHub();
  let stops = 0;
  const live = new LiveSender(hub.post, owner, { clock: c.clock, onStop: () => stops++ });
  live.feed(ev.start());
  live.feed(ev.text(0));
  live.feed(ev.delta(0, "a"));
  await flush();
  hub.extra.ended = [SID];
  live.feed(ev.delta(0, "b"));
  await c.advance(75);
  hub.extra.ended = [];
  const n = hub.batches.length;
  live.feed(ev.delta(0, "c"));
  await c.advance(500);
  assert.equal(hub.batches.length, n, "an ended stream takes nothing more");
  // A second block: the hub says stop.
  hub.extra.stop = true;
  live.feed(ev.text(1));
  live.feed(ev.delta(1, "x"));
  await flush();
  assert.equal(stops, 1);
  live.feed(ev.delta(1, "y"));
  await c.advance(500);
  assert.equal(stops, 1);
  assert.equal(hub.batches.length, n + 1, "nothing sent after stop");

  const refused = fakeHub();
  refused.setStatus(403);
  const r = new LiveSender(refused.post, owner, { clock: c.clock });
  r.feed(ev.start());
  r.feed(ev.text(0));
  r.feed(ev.delta(0, "x"));
  await flush();
  r.feed(ev.delta(0, "y"));
  await c.advance(5000);
  assert.equal(refused.batches.length, 1, "refused once, never asked again");
});

test("thinking is shown only as a block; a tool call only by its size; the finished block claims its own stream", async () => {
  const c = fakeClock();
  const hub = fakeHub();
  const live = new LiveSender(hub.post, owner, { clock: c.clock });
  live.feed(ev.start("msg_b"));
  live.feed(ev.thinking(0));
  live.feed(ev.think(0, "secret reasoning"));
  live.feed(ev.stop(0));
  live.feed(ev.text(1));
  live.feed(ev.delta(1, "Editing now."));
  live.feed(ev.stop(1));
  live.feed(ev.tool(2, "Edit"));
  live.feed(ev.json(2, '{"file_path":"a'));
  live.feed(ev.json(2, '.ts"}'));
  live.feed(ev.stop(2));
  await live.settle();
  await c.advance(200);
  const all = JSON.stringify(hub.batches);
  assert.ok(!all.includes("secret reasoning"), "thinking text never leaves the runner");
  assert.ok(!all.includes("file_path"), "a tool's input never leaves the runner");
  const sid = (i: number) => `task:${owner.taskId}/msg_b/${i}`;
  const ops = hub.batches.flatMap((b) => b.ops);
  assert.ok(ops.some((o) => o.sid === sid(0) && o.op === "open" && o.kind === "thinking"));
  assert.ok(ops.some((o) => o.sid === sid(2) && o.op === "open" && o.kind === "tool" && o.name === "Edit"));
  assert.ok(ops.some((o) => o.sid === sid(2) && o.op === "tool" && o.bytes === Buffer.byteLength('{"file_path":"a.ts"}')));
  assert.equal(live.claim("msg_b", { type: "text", text: "Editing now." }), sid(1));
  assert.equal(live.claim("msg_b", { type: "text", text: "Editing now." }), null, "claimed once");
  assert.equal(live.claim("msg_b", { type: "tool_use", name: "Edit" }), sid(2));
  assert.equal(live.claim("msg_other", { type: "text", text: "x" }), null);
  assert.deepEqual(live.lastText(), { sid: sid(1), text: "Editing now." });
  await live.close();
});

test("a delta is never a sign of life, never billed and never stored; every other message is all three as before", () => {
  const fed: unknown[] = [];
  let signs = 0;
  const billed: unknown[] = [];
  const h = { live: { feed: (e: unknown) => fed.push(e) } as unknown as LiveSender, onMessage: () => signs++, usage: { message: (x: unknown) => billed.push(x) } };
  const delta = { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } }, parent_tool_use_id: null };
  assert.equal(intake(delta, h), false);
  assert.equal(intake({ ...delta, parent_tool_use_id: "toolu_sub" }, h), false);
  assert.deepEqual([fed.length, signs, billed.length], [1, 0, 0], "a subagent's delta isn't shown either");
  assert.equal(intake({ type: "assistant", message: { content: [] } }, h), true);
  assert.deepEqual([fed.length, signs, billed.length], [1, 1, 1]);
  // The session and orchestrator loops take every message through intake first: no other path to the idle timer or
  // usage reader, and nothing before it.
  for (const file of ["session.ts", "orchestrator.ts"]) {
    const src = readFileSync(join(import.meta.dirname, "..", "src", "runner", file), "utf8");
    let fed = 0;
    for (const loop of src.split("for await (const m of q as AsyncIterable<SDKMessage>) {").slice(1)) {
      const body = loop.slice(0, 600);
      if (!body.includes("intake(")) continue;
      fed++;
      const first = body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//"));
      assert.equal(first[0], "const x = m as any;", file);
      assert.match(first[1], /^if \(!intake\(x, /, `${file}: intake comes first`);
    }
    // Exactly the loops that ask for partial messages (the worker's, the orchestrator's turn) take them through intake.
    assert.equal(fed, (src.match(/includePartialMessages:/g) ?? []).length, file);
    assert.ok(!/opts\.onMessage\?\.\(\)/.test(src), `${file}: the idle timer is only reached through intake`);
    assert.ok(!/usage\.message\(x\)/.test(src), `${file}: usage is only read through intake`);
  }
});
