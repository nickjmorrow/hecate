import { test } from "node:test";
import assert from "node:assert/strict";
import { startHub } from "./helpers.ts";

/** Opens the stream and counts the lines the hub sends after the first (which is the hello). */
async function watch(h: Awaited<ReturnType<typeof startHub>>) {
  const ac = new AbortController();
  const res = await fetch(h.url + "/v1/stream", { headers: { authorization: "Bearer app-token-for-tests" }, signal: ac.signal });
  const reader = res.body!.getReader();
  await reader.read();
  let lines = 0;
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        lines += (new TextDecoder().decode(value).match(/^data: /gm) ?? []).length;
      }
    } catch {}
  })();
  const settle = () => new Promise((r) => setTimeout(r, 60));
  return {
    /** Runs `act` and returns how many notices it caused. */
    async during(act: () => Promise<unknown>) {
      await settle();
      const before = lines;
      await act();
      await settle();
      return lines - before;
    },
    stop: () => ac.abort(),
  };
}

const question = (taskId: string, title: string) => ({ projectId: "demo", taskId, kind: "question", title, options: [{ label: "a" }, { label: "b" }], defaultOption: 0 });

test("claims that find nothing and a plain heartbeat leave the stream quiet", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    await h.runner("POST", "/v1/runner/heartbeat"); // now online
    const w = await watch(h);
    assert.equal(await w.during(() => h.runner("POST", "/v1/tasks/claim")), 0, "no task to claim");
    assert.equal(await w.during(() => h.runner("POST", "/v1/ships/claim")), 0, "no ship to claim");
    assert.equal(await w.during(() => h.runner("POST", "/v1/runner/heartbeat")), 0, "already online");
    assert.equal(await w.during(() => h.runner("GET", "/v1/board")), 0);
    w.stop();
  } finally {
    await h.stop();
  }
});

test("each kind of change still reaches the stream", async () => {
  const h = await startHub({}, { onlineCheckMs: 0 }); // the timeout look is tested below; here the row is aged by hand
  try {
    const w = await watch(h);
    assert.equal(await w.during(() => h.runner("POST", "/v1/runner/heartbeat")), 1, "runner online");
    assert.equal(await w.during(() => h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" })), 1, "a row written");
    const task = (await h.app("POST", "/v1/projects/demo/tasks", { brief: "x" })).body;
    assert.equal(await w.during(() => h.runner("POST", "/v1/tasks/claim")), 1, "a claimed task");
    assert.equal(await w.during(() => h.runner("POST", "/v1/events", { projectId: "demo", taskId: task.id, kind: "assistant_text", data: { text: "hi" } })), 1, "an event");
    const item = (await h.runner("POST", "/v1/inbox", question(task.id, "q"))).body;
    assert.ok(item.id, JSON.stringify(item));
    assert.equal(await w.during(() => h.app("POST", `/v1/inbox/${item.id}/answer`, { answer: "a" })), 1, "an answer");
    assert.equal(await w.during(() => h.app("POST", `/v1/tasks/${task.id}/stop`)), 1, "a stop");
    assert.equal(await w.during(() => h.runner("PUT", "/v1/runner/billing", { plan: "ready" })), 1, "a setting");
    // A cost landing moves the usage gauge the apps keep in view, so it is news too (they read the board again).
    assert.equal(await w.during(() => h.runner("POST", "/v1/costs", { projectId: "demo", taskId: task.id, role: "worker", usd: 0.25, final: false })), 1, "a cost");
    assert.equal(await w.during(() => h.runner("POST", "/v1/costs", { role: "orchestrator", usd: 0.1, paidBy: "plan" })), 1, "an orchestrator's cost on the plan");
    // The runner coming back after it went stale is a change too.
    h.store.db.prepare("UPDATE runner SET last_seen = '2000-01-01T00:00:00.000Z'").run();
    assert.equal(await w.during(() => h.runner("POST", "/v1/runner/heartbeat")), 1, "runner back online");
    w.stop();
  } finally {
    await h.stop();
  }
});

test("the answered inbox takes a limit; without one the list is as before", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    const task = (await h.app("POST", "/v1/projects/demo/tasks", { brief: "x" })).body;
    for (let i = 0; i < 5; i++) {
      const it = (await h.runner("POST", "/v1/inbox", question(task.id, `q${i}`))).body;
      await h.app("POST", `/v1/inbox/${it.id}/answer`, { answer: "a" });
    }
    const all = (await h.app("GET", "/v1/inbox?status=answered")).body;
    const some = (await h.app("GET", "/v1/inbox?status=answered&limit=2")).body;
    assert.equal(all.length, 5);
    assert.deepEqual(some.map((i: any) => i.id), all.slice(0, 2).map((i: any) => i.id));
    assert.equal((await h.app("GET", "/v1/inbox?limit=0")).status, 400);
    assert.equal((await h.app("GET", "/v1/inbox?limit=x")).status, 400);
  } finally {
    await h.stop();
  }
});

test("the runner timing out reaches the stream within the check interval, once", async () => {
  const h = await startHub({}, { onlineCheckMs: 50 });
  try {
    await h.runner("POST", "/v1/runner/heartbeat");
    const w = await watch(h);
    assert.equal(await w.during(() => new Promise((r) => setTimeout(r, 300))), 0, "still online: quiet");
    const lines = await w.during(async () => {
      h.store.db.prepare("UPDATE runner SET last_seen = '2000-01-01T00:00:00.000Z'").run();
      await new Promise((r) => setTimeout(r, 300));
    });
    assert.equal(lines, 1, "went offline: one notice, not one per look");
    assert.equal((await h.app("GET", "/v1/board")).body.runner.online, false);
    w.stop();
  } finally {
    await h.stop();
  }
});

test("the hello and the board carry an id that stays with the database and is new for a new one", async () => {
  const h = await startHub();
  try {
    const ac = new AbortController();
    const res = await fetch(h.url + "/v1/stream", { headers: { authorization: "Bearer app-token-for-tests" }, signal: ac.signal });
    const hello = JSON.parse(new TextDecoder().decode((await res.body!.getReader().read()).value).replace(/^data: /, ""));
    ac.abort();
    const board = (await h.app("GET", "/v1/board")).body;
    assert.ok(typeof board.epoch === "string" && board.epoch.length >= 8, JSON.stringify(board.epoch));
    assert.equal(hello.epoch, board.epoch);
    assert.equal((await h.app("GET", "/v1/board")).body.epoch, board.epoch, "unchanged by reads and writes");
    await h.app("PUT", "/v1/projects/demo", { name: "Demo", path: "/tmp/demo" });
    assert.equal((await h.app("GET", "/v1/board")).body.epoch, board.epoch);
    const other = await startHub();
    try {
      assert.notEqual((await other.app("GET", "/v1/board")).body.epoch, board.epoch);
    } finally {
      await other.stop();
    }
  } finally {
    await h.stop();
  }
});

test("a flip a request already reported is not reported again by the timer", async () => {
  const h = await startHub({}, { onlineCheckMs: 50 });
  try {
    await h.runner("POST", "/v1/runner/heartbeat");
    const w = await watch(h);
    await w.during(async () => {
      h.store.db.prepare("UPDATE runner SET last_seen = '2000-01-01T00:00:00.000Z'").run();
      await new Promise((r) => setTimeout(r, 250)); // the timer reports it going offline
    });
    // The heartbeat brings it back: one notice from the request, and none from the timer's next looks.
    const lines = await w.during(async () => {
      await h.runner("POST", "/v1/runner/heartbeat");
      await new Promise((r) => setTimeout(r, 300));
    });
    assert.equal(lines, 1);
    w.stop();
  } finally {
    await h.stop();
  }
});
