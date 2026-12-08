import { test } from "node:test";
import assert from "node:assert/strict";
import { startHub } from "./helpers.ts";
import { watchForStop } from "../src/runner/orchestrator.ts";
import { board } from "../src/hub/board.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a stop request aborts the turn and is remembered", async () => {
  const turn = new AbortController();
  const w = watchForStop({ orchestratorStopAsked: async () => ({ stopRequested: true }) }, turn, 5);
  await wait(40);
  w.end();
  assert.equal(turn.signal.aborted, true);
  assert.equal(w.stoppedByOwner(), true);
});

test("a stop answer that resolves after the turn's loop ended changes nothing", async () => {
  const turn = new AbortController();
  let release: (v: { stopRequested: boolean }) => void = () => {};
  const late = new Promise<{ stopRequested: boolean }>((r) => (release = r));
  const w = watchForStop({ orchestratorStopAsked: () => late }, turn, 5);
  await wait(30); // the look is in flight
  w.end(); // the reply is finished
  release({ stopRequested: true }); // the answer arrives too late
  await wait(20);
  assert.equal(turn.signal.aborted, false);
  assert.equal(w.stoppedByOwner(), false, 'a finished reply must not be replaced by "Stopped."');
});

test("a snoozed question is not a stale item on the board", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const opts = [{ label: "Allow", text: "" }, { label: "Deny", text: "" }];
    const q = (await h.runner("POST", "/v1/inbox", { projectId: "demo", kind: "question", title: "Q", options: opts, defaultLabel: "Allow" })).body;
    const later = Date.now() + 100 * 3_600_000; // 100 hours on: past the 72 h line
    const stale = () => board(h.store, 25, later).projects.find((p: any) => p.id === "demo")!.staleItems;
    assert.equal(stale(), 1);
    h.store.snooze(q.id, new Date(later + 3_600_000).toISOString());
    assert.equal(stale(), 0);
  } finally {
    await h.stop();
  }
});
