import { settleAutoShips } from "../src/hub/ship.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Store } from "../src/hub/db.ts";
import { createHub } from "../src/hub/server.ts";
import { DEFAULTS, type Role } from "../src/hub/config.ts";
import { nextRun } from "../src/hub/schedules.ts";
import { APP, ORCH, RUNNER } from "./helpers.ts";

// A US Central zone (UTC-6, UTC-5 in summer) on the US federal clock changes, so the DST cases test DST. Not Winnipeg:
// tzdata 2026e put Manitoba on UTC-5 all year from 31 Oct 2026, so the answer depended on the Node build's tzdata.
const TZ = "America/Indiana/Knox";
const at = (iso: string) => Date.parse(iso);

/** A hub on a clock the test moves, with a US Central time zone and two made-up projects. */
async function start(now = "2026-12-07T15:00:00Z", config: Partial<typeof DEFAULTS> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hecate-sched-"));
  const store = new Store(join(dir, "hub.sqlite"));
  let t = new Date(now);
  const auth = (k: string | undefined): Role | null => (k === APP ? "app" : k === RUNNER ? "runner" : k === ORCH ? "orchestrator" : null);
  const hub = createHub({ store, config: { ...DEFAULTS, ...config }, auth, clock: () => t, timeZone: TZ, shipSeedRepo: null });
  await new Promise<void>((r) => hub.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  const call = async (token: string, method: string, path: string, body?: unknown) => {
    await settleAutoShips(); // an auto-ship starts after the reply that causes it
    const res = await fetch(url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const out = { status: res.status, body: (await res.json()) as any };
    await settleAutoShips();
    return out;
  };
  const extra: { close: () => Promise<void> }[] = [];
  const made = <H extends { close: () => Promise<void> }>(x: H): H => {
    const close = x.close;
    let closing: Promise<void> | undefined;
    x.close = () => (closing ??= close()); // once, whoever asks first
    extra.push(x);
    return x;
  };
  store.upsertProject({ id: "kiln", name: "Kiln", path: dir });
  mkdirSync(join(dir, "atlas")); // one folder, one project
  store.upsertProject({ id: "atlas", name: "Atlas", path: join(dir, "atlas") });
  return {
    store,
    app: (m: string, p: string, b?: unknown) => call(APP, m, p, b),
    runner: (m: string, p: string, b?: unknown) => call(RUNNER, m, p, b),
    orch: (m: string, p: string, b?: unknown) => call(ORCH, m, p, b),
    set: (iso: string) => void (t = new Date(iso)),
    tick: () => hub.tick(),
    /** A second hub on the same database (a restart, or two ticking at once). */
    another: (timeZone = TZ) => made(createHub({ store, config: { ...DEFAULTS, ...config }, auth, clock: () => t, timeZone, shipSeedRepo: null })),
    /** A hub with its own connection to the same file, as an old and a new process have in a reload. */
    separate: () => {
      const other = new Store(join(dir, "hub.sqlite"));
      return { store: other, hub: made(createHub({ store: other, config: { ...DEFAULTS, ...config }, auth, clock: () => t, timeZone: TZ, shipSeedRepo: null })) };
    },
    async stop() {
      // The extra hubs too: each looks at the database every second, which must end before it is closed.
      for (const x of extra) await x.close();
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const daily = { projectId: "kiln", brief: "Check the dependencies and report.", repeat: "daily", at: "09:00" };

test("next-run math: daily across the spring-forward change, weekdays over a weekend, weekly, hours, once", () => {
  const d = { at: "09:00", weekday: null, everyHours: null, onceAt: null };
  // 9:00 in the test zone is 15:00Z in winter and 14:00Z once clocks have gone forward on 8 March 2026.
  assert.equal(nextRun({ ...d, repeat: "daily" }, at("2026-03-06T20:00:00Z"), TZ), "2026-03-07T15:00:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "daily" }, at("2026-03-07T20:00:00Z"), TZ), "2026-03-08T14:00:00.000Z");
  // Today's time still ahead counts for today; once passed, tomorrow.
  assert.equal(nextRun({ ...d, repeat: "daily" }, at("2026-12-07T14:00:00Z"), TZ), "2026-12-07T15:00:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "daily" }, at("2026-12-07T15:00:00Z"), TZ), "2026-12-08T15:00:00.000Z");
  // And the fall-back change on 1 November 2026: 9:00 is 14:00Z before it, 15:00Z after.
  assert.equal(nextRun({ ...d, repeat: "daily" }, at("2026-10-31T20:00:00Z"), TZ), "2026-11-01T15:00:00.000Z");
  // Friday 10:00 local: weekdays goes to Monday; Saturday goes to Monday too.
  assert.equal(nextRun({ ...d, repeat: "weekdays" }, at("2026-12-04T16:00:00Z"), TZ), "2026-12-07T15:00:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "weekdays" }, at("2026-12-05T16:00:00Z"), TZ), "2026-12-07T15:00:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "weekdays" }, at("2026-12-07T16:00:00Z"), TZ), "2026-12-08T15:00:00.000Z");
  // Weekly on Wednesday (3) at 08:30, from a Monday, and from the Wednesday after the time.
  const w = { ...d, repeat: "weekly" as const, at: "08:30", weekday: 3 };
  assert.equal(nextRun(w, at("2026-12-07T15:00:00Z"), TZ), "2026-12-09T14:30:00.000Z");
  assert.equal(nextRun(w, at("2026-12-09T15:00:00Z"), TZ), "2026-12-16T14:30:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "hours", everyHours: 6 }, at("2026-12-07T15:00:00Z"), TZ), "2026-12-07T21:00:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "once", onceAt: "2026-12-08T12:00:00Z" }, at("2026-12-07T15:00:00Z"), TZ), "2026-12-08T12:00:00.000Z");
  assert.equal(nextRun({ ...d, repeat: "once", onceAt: "2026-12-06T12:00:00Z" }, at("2026-12-07T15:00:00Z"), TZ), null);
});

test("create, list, edit, run now and delete a schedule", async () => {
  const h = await start();
  try {
    const made = await h.app("POST", "/v1/schedules", daily);
    assert.equal(made.status, 201);
    assert.equal(made.body.projectName, "Kiln");
    assert.equal(made.body.model, "auto");
    assert.equal(made.body.enabled, true);
    assert.equal(made.body.nextRunAt, "2026-12-08T15:00:00.000Z");
    assert.equal(made.body.lastRun, null);
    const id = made.body.id;

    // Both the app and the runner read; the list holds the project's name.
    for (const who of [h.app, h.runner]) {
      const list = await who("GET", "/v1/schedules");
      assert.equal(list.status, 200);
      assert.deepEqual(list.body.schedules.map((s: any) => [s.id, s.projectName]), [[id, "Kiln"]]);
    }

    // Editing the time moves the next run; editing only the brief leaves it.
    const moved = await h.app("PUT", `/v1/schedules/${id}`, { at: "07:15" });
    assert.equal(moved.body.nextRunAt, "2026-12-08T13:15:00.000Z");
    const reworded = await h.app("PUT", `/v1/schedules/${id}`, { brief: "Different words." });
    assert.equal(reworded.body.brief, "Different words.");
    assert.equal(reworded.body.nextRunAt, "2026-12-08T13:15:00.000Z");
    const off = await h.app("PUT", `/v1/schedules/${id}`, { enabled: false });
    assert.equal(off.body.nextRunAt, null);
    const on = await h.app("PUT", `/v1/schedules/${id}`, { enabled: true, repeat: "weekly", weekday: 5 });
    assert.equal(on.body.nextRunAt, "2026-12-11T13:15:00.000Z");

    // Run now starts a task with the schedule named in its queued event and leaves the timetable alone.
    const ran = await h.app("POST", `/v1/schedules/${id}/run`);
    assert.equal(ran.status, 201);
    assert.equal(ran.body.schedule.nextRunAt, "2026-12-11T13:15:00.000Z");
    assert.equal(ran.body.schedule.lastTaskId, ran.body.task.id);
    assert.deepEqual(ran.body.schedule.lastRun, { taskId: ran.body.task.id, state: "queued", finishedAt: null });
    const queued = h.store.events("kiln", 0).find((e) => e.kind === "task_queued")!;
    assert.equal((queued.data as any).schedule, id);
    assert.equal(h.store.task(ran.body.task.id)!.brief, "Different words.");
    assert.equal((await h.app("POST", `/v1/schedules/${id}/run`)).status, 409); // its task is still open

    assert.equal((await h.app("DELETE", `/v1/schedules/${id}`)).status, 200);
    assert.equal((await h.app("GET", "/v1/schedules")).body.schedules.length, 0);
    for (const [m, p] of [["PUT", `/v1/schedules/${id}`], ["DELETE", `/v1/schedules/${id}`], ["POST", `/v1/schedules/${id}/run`]]) {
      assert.equal((await h.app(m, p, {})).status, 404, `${m} ${p}`);
    }
  } finally {
    await h.stop();
  }
});

test("a schedule can carry a fixed-form spec; the task is made from it", async () => {
  const h = await start();
  try {
    const spec = { objective: "Tidy the Atlas notes.", acceptance: "npm test", owns: ["docs/"] };
    const made = await h.app("POST", "/v1/schedules", { projectId: "atlas", spec, repeat: "hours", everyHours: 4 });
    assert.equal(made.status, 201);
    assert.equal(made.body.spec.owns[0], "docs/");
    assert.match(made.body.brief, /Done means this command passes/);
    const ran = await h.app("POST", `/v1/schedules/${made.body.id}/run`);
    assert.equal(h.store.task(ran.body.task.id)!.spec!.acceptance, "npm test");
    assert.equal((await h.app("POST", "/v1/schedules", { projectId: "atlas", spec: { objective: "x" }, repeat: "daily", at: "09:00" })).status, 400);
  } finally {
    await h.stop();
  }
});

test("a schedule is refused in plain words when something is wrong with it", async () => {
  const h = await start();
  try {
    const bad = async (body: object, words: RegExp) => {
      const r = await h.app("POST", "/v1/schedules", { ...daily, ...body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match(r.body.error, words);
    };
    await bad({ brief: "" }, /brief/);
    await bad({ brief: "x".repeat(20_001) }, /longer than 20000/);
    await bad({ repeat: "monthly" }, /repeat must be one of/);
    await bad({ at: "9am" }, /time of day/);
    await bad({ at: "25:00" }, /time of day/);
    await bad({ repeat: "weekly", weekday: 7 }, /weekday/);
    await bad({ repeat: "weekly", at: "09:00" }, /weekday/);
    await bad({ repeat: "hours", everyHours: 0 }, /everyHours/);
    await bad({ repeat: "hours", everyHours: 169 }, /everyHours/);
    await bad({ repeat: "hours", everyHours: 1.5 }, /everyHours/);
    await bad({ repeat: "once", onceAt: "2026-12-01T00:00:00Z" }, /future/);
    await bad({ repeat: "once", onceAt: "soon" }, /onceAt/);
    await bad({ model: "not a model!" }, /model/);
    const gone = await h.app("POST", "/v1/schedules", { ...daily, projectId: "nope" });
    assert.equal(gone.status, 404);
    await h.app("POST", "/v1/projects/status", { projectIds: ["atlas"], status: "archived" });
    await bad({ projectId: "atlas" }, /archived/);
  } finally {
    await h.stop();
  }
});

test("the orchestrator cannot create or edit schedules, and an anonymous caller is refused", async () => {
  const h = await start();
  try {
    const made = await h.app("POST", "/v1/schedules", daily);
    assert.equal((await h.orch("POST", "/v1/schedules", daily)).status, 403);
    assert.equal((await h.orch("PUT", `/v1/schedules/${made.body.id}`, { at: "10:00" })).status, 403);
    assert.equal((await h.orch("DELETE", `/v1/schedules/${made.body.id}`)).status, 403);
    assert.equal((await h.orch("POST", `/v1/schedules/${made.body.id}/run`)).status, 403);
    assert.equal((await h.runner("POST", "/v1/schedules", daily)).status, 403);
    assert.equal((await h.app("GET", "/v1/schedules")).body.schedules[0].at, "09:00");
  } finally {
    await h.stop();
  }
});

test("a tick starts what is due as a task and sets the next time", async () => {
  const h = await start();
  try {
    const made = (await h.app("POST", "/v1/schedules", daily)).body; // next: 8 Dec 09:00 local
    assert.equal(h.tick(), 0);
    h.set("2026-12-08T15:00:30Z");
    assert.equal(h.tick(), 1);
    const s = (await h.app("GET", "/v1/schedules")).body.schedules[0];
    assert.equal(s.nextRunAt, "2026-12-09T15:00:00.000Z");
    assert.equal(s.lastRunAt, "2026-12-08T15:00:30.000Z");
    assert.equal(s.lastNote, null);
    const task = h.store.task(s.lastTaskId)!;
    assert.equal(task.projectId, "kiln");
    assert.equal(task.brief, made.brief);
    assert.equal(h.store.db.prepare("SELECT origin FROM tasks WHERE id = ?").get(task.id)!.origin, "owner");
    assert.equal(h.tick(), 0); // not again until the next time
  } finally {
    await h.stop();
  }
});

test("a once schedule runs once and then switches itself off", async () => {
  const h = await start();
  try {
    const made = (await h.app("POST", "/v1/schedules", { projectId: "kiln", brief: "One-off.", repeat: "once", onceAt: "2026-12-07T18:00:00Z" })).body;
    assert.equal(made.nextRunAt, "2026-12-07T18:00:00.000Z");
    h.set("2026-12-07T18:00:10Z");
    assert.equal(h.tick(), 1);
    const s = (await h.app("GET", "/v1/schedules")).body.schedules[0];
    assert.equal(s.enabled, false);
    assert.equal(s.nextRunAt, null);
    assert.ok(s.lastTaskId);
    assert.equal(h.tick(), 0);
  } finally {
    await h.stop();
  }
});

test("a project with a task open is skipped with a note, not piled onto", async () => {
  const h = await start();
  try {
    await h.app("POST", "/v1/schedules", daily);
    h.store.addTask({ projectId: "kiln", brief: "Already working." });
    h.set("2026-12-08T15:01:00Z");
    assert.equal(h.tick(), 0);
    const s = (await h.app("GET", "/v1/schedules")).body.schedules[0];
    assert.equal(s.lastNote, "skipped: Kiln was busy");
    assert.equal(s.lastTaskId, null);
    assert.equal(s.nextRunAt, "2026-12-09T15:00:00.000Z");
    assert.equal((h.store.db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n, 1);
  } finally {
    await h.stop();
  }
});

test("archived and inactive projects are skipped with a note", async () => {
  const h = await start();
  try {
    await h.app("POST", "/v1/schedules", daily);
    await h.app("POST", "/v1/schedules", { ...daily, projectId: "atlas" });
    await h.app("POST", "/v1/projects/status", { projectIds: ["kiln"], status: "archived" });
    await h.app("POST", "/v1/projects/status", { projectIds: ["atlas"], status: "inactive" });
    h.set("2026-12-08T15:01:00Z");
    assert.equal(h.tick(), 0);
    const notes = (await h.app("GET", "/v1/schedules")).body.schedules.map((s: any) => s.lastNote).sort();
    assert.deepEqual(notes, ["skipped: Atlas is inactive", "skipped: Kiln is archived"]);
    assert.equal((h.store.db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n, 0);
  } finally {
    await h.stop();
  }
});

test("runs missed while the hub was down: one run if within 12 hours, none (and no burst) beyond", async () => {
  const h = await start();
  try {
    await h.app("POST", "/v1/schedules", { ...daily, repeat: "hours", everyHours: 1 }); // next 16:00Z
    // Down for 5 hours: the hourly schedule missed five times and makes up one run.
    h.set("2026-12-07T21:00:00Z");
    assert.equal(h.tick(), 1);
    assert.equal((h.store.db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n, 1);
    let s = (await h.app("GET", "/v1/schedules")).body.schedules[0];
    assert.equal(s.nextRunAt, "2026-12-07T22:00:00.000Z");

    // Down for 13 hours: skipped with a note, next time in the future.
    h.store.db.prepare("UPDATE tasks SET claimed_at = NULL").run();
    h.store.addEvent({ projectId: "kiln", taskId: s.lastTaskId, kind: "task_stopped", data: { reason: "test" } });
    h.set("2026-12-08T11:00:00Z");
    assert.equal(h.tick(), 0);
    s = (await h.app("GET", "/v1/schedules")).body.schedules[0];
    assert.match(s.lastNote, /^skipped: missed/);
    assert.equal(s.nextRunAt, "2026-12-08T12:00:00.000Z");
    assert.equal(s.lastRun.state, "stopped");
    assert.ok(s.lastRun.finishedAt);
  } finally {
    await h.stop();
  }
});

const count = (h: { store: Store }) => (h.store.db.prepare("SELECT COUNT(*) AS n FROM tasks").get() as any).n;

test("a time the clocks skip moves to the first valid time after it; one they repeat fires once, at the first", () => {
  const d = { repeat: "daily" as const, weekday: null, everyHours: null, onceAt: null };
  // 02:30 does not exist on 8 March 2026 in the test zone: 03:00 CDT is 08:00Z. Other days are plain.
  assert.equal(nextRun({ ...d, at: "02:30" }, at("2026-03-07T20:00:00Z"), TZ), "2026-03-08T08:00:00.000Z");
  assert.equal(nextRun({ ...d, at: "02:30" }, at("2026-03-08T08:00:00Z"), TZ), "2026-03-09T07:30:00.000Z");
  assert.equal(nextRun({ ...d, at: "02:30" }, at("2026-03-06T20:00:00Z"), TZ), "2026-03-07T08:30:00.000Z");
  // 01:30 happens twice on 1 November 2026: the first (CDT) is 06:30Z; once it has fired the next is the next day's.
  assert.equal(nextRun({ ...d, at: "01:30" }, at("2026-10-31T20:00:00Z"), TZ), "2026-11-01T06:30:00.000Z");
  assert.equal(nextRun({ ...d, at: "01:30" }, at("2026-11-01T06:30:00Z"), TZ), "2026-11-02T07:30:00.000Z");
  assert.equal(nextRun({ ...d, at: "01:30" }, at("2026-11-01T07:30:00Z"), TZ), "2026-11-02T07:30:00.000Z");
});

test("an hourly schedule stays on its grid however late the ticks are", async () => {
  const h = await start(); // made at 15:00Z, so due at 16:00Z, 17:00Z, ...
  try {
    await h.app("POST", "/v1/schedules", { projectId: "kiln", brief: "Hourly.", repeat: "hours", everyHours: 1 });
    const next = async () => (await h.app("GET", "/v1/schedules")).body.schedules[0].nextRunAt;
    for (const [now, want] of [["16:07", "17:00"], ["17:20", "18:00"], ["18:59", "19:00"], ["19:00", "20:00"]]) {
      h.set(`2026-12-07T${now}:00Z`);
      for (const t of h.store.db.prepare("SELECT id FROM tasks").all() as any[]) {
        if (!h.store.taskEnded(t.id)) h.store.addEvent({ projectId: "kiln", taskId: t.id, kind: "task_stopped", data: {} });
      }
      assert.equal(h.tick(), 1, now);
      assert.equal(await next(), `2026-12-07T${want}:00.000Z`);
    }
  } finally {
    await h.stop();
  }
});

test("a brief's budget is held to the caps at fire time, as a new task's is", async () => {
  const h = await start("2026-12-07T15:00:00Z", { perTaskCapUsd: 1 });
  try {
    const spec = { objective: "Tidy.", acceptance: "npm test", owns: ["docs/"], budgetUsd: 2 };
    const made = (await h.app("POST", "/v1/schedules", { projectId: "kiln", spec, repeat: "daily", at: "09:00" })).body;
    // The same spec is refused as a task, run now is refused, and a tick skips it with a note and moves on.
    assert.equal((await h.app("POST", "/v1/projects/kiln/tasks", { spec })).status, 400);
    assert.equal((await h.app("POST", `/v1/schedules/${made.id}/run`)).status, 400);
    h.set("2026-12-08T15:00:10Z");
    assert.equal(h.tick(), 0);
    const s = (await h.app("GET", "/v1/schedules")).body.schedules[0];
    assert.match(s.lastNote, /^skipped: the brief asks for \$2 but the per-task cap leaves \$1/);
    assert.equal(s.nextRunAt, "2026-12-09T15:00:00.000Z");
    assert.equal(count(h), 0);
  } finally {
    await h.stop();
  }
});

test("a row whose start throws is noted and moved on, and the others still run", async () => {
  const h = await start();
  try {
    await h.app("POST", "/v1/schedules", daily);
    await h.app("POST", "/v1/schedules", { ...daily, projectId: "atlas" });
    h.set("2026-12-08T15:00:10Z");
    const real = h.store.addTask.bind(h.store);
    h.store.addTask = ((t: any) => {
      if (t.projectId === "kiln") throw new Error("disk full");
      return real(t);
    }) as typeof h.store.addTask;
    const quiet = console.error;
    console.error = () => {};
    try {
      assert.equal(h.tick(), 1);
    } finally {
      console.error = quiet;
    }
    const list = (await h.app("GET", "/v1/schedules")).body.schedules;
    const kiln = list.find((s: any) => s.projectName === "Kiln");
    assert.equal(kiln.lastNote, "skipped: something went wrong starting it");
    assert.equal(kiln.nextRunAt, "2026-12-09T15:00:00.000Z");
    assert.equal(kiln.lastTaskId, null);
    assert.ok(list.find((s: any) => s.projectName === "Atlas").lastTaskId);
  } finally {
    await h.stop();
  }
});

test("a due schedule makes one task however it is ticked: twice, or from a fresh hub on the same database", async () => {
  const h = await start();
  try {
    await h.app("POST", "/v1/schedules", daily);
    h.set("2026-12-08T15:00:10Z");
    assert.equal(h.tick(), 1);
    assert.equal(h.tick(), 0);
    assert.equal(h.another().tick(), 0);
    assert.equal(count(h), 1);
    // A restart: a new hub at the same time starts what is due once, and the old one does not start it again.
    await h.app("POST", "/v1/schedules", { ...daily, projectId: "atlas" });
    h.set("2026-12-09T15:00:10Z");
    assert.equal(h.another().tick(), 1);
    assert.equal(h.tick(), 0);
    assert.equal(count(h), 2);
  } finally {
    await h.stop();
  }
});

test("moving a schedule that is already due means the next tick does not start it", async () => {
  const h = await start();
  try {
    const made = (await h.app("POST", "/v1/schedules", daily)).body; // due 8 Dec 15:00Z
    h.set("2026-12-08T15:00:10Z");
    const moved = await h.app("PUT", `/v1/schedules/${made.id}`, { at: "18:00" });
    assert.equal(moved.body.nextRunAt, "2026-12-09T00:00:00.000Z");
    assert.equal(h.tick(), 0);
    assert.equal(count(h), 0);
    h.set("2026-12-09T00:00:10Z");
    assert.equal(h.tick(), 1);
  } finally {
    await h.stop();
  }
});

test("two hubs with their own connections to one file, ticking at the same moment, start one task", async () => {
  const h = await start();
  try {
    await h.app("POST", "/v1/schedules", daily);
    const b = h.separate();
    h.set("2026-12-08T15:00:10Z");
    // The other hub has read the due row and is about to start it when the first hub ticks: its claim finds the row taken.
    const real = b.store.tx.bind(b.store);
    let raced = 0;
    b.store.tx = ((fn: () => unknown) => {
      if (!raced++) assert.equal(h.tick(), 1);
      return real(fn);
    }) as typeof b.store.tx;
    assert.equal(b.hub.tick(), 0);
    assert.equal(raced, 1);
    assert.equal(count(h), 1);
    assert.equal(h.tick(), 0);
    assert.equal(b.hub.tick(), 0);
    assert.equal(count(h), 1);
    await b.hub.close();
    b.store.close();
  } finally {
    await h.stop();
  }
});

test("a repeating run whose start hits a locked database is left due for the next tick, not skipped", async () => {
  const h = await start();
  try {
    const made = (await h.app("POST", "/v1/schedules", daily)).body;
    h.set("2026-12-08T15:00:10Z");
    const real = h.store.tx.bind(h.store);
    let locked = 0;
    h.store.tx = ((fn: () => unknown) => {
      if (!locked++) throw Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 });
      return real(fn);
    }) as typeof h.store.tx;
    assert.equal(h.tick(), 0);
    const s = (await h.app("GET", "/v1/schedules")).body.schedules.find((x: any) => x.id === made.id);
    assert.deepEqual([s.nextRunAt, s.lastNote ?? null], [made.nextRunAt, made.lastNote ?? null]);
    assert.equal(count(h), 0);
    assert.equal(h.tick(), 1);
    assert.equal(count(h), 1);
  } finally {
    await h.stop();
  }
});

test("a once schedule whose project is busy stays on and retries; past the 12-hour window it is marked missed", async () => {
  const h = await start();
  try {
    const once = (projectId: string) => h.app("POST", "/v1/schedules", { projectId, brief: "One-off.", repeat: "once", onceAt: "2026-12-07T18:00:00Z" });
    const kiln = (await once("kiln")).body;
    const atlas = (await once("atlas")).body;
    const busy = h.store.addTask({ projectId: "kiln", brief: "Already working." });
    h.store.addTask({ projectId: "atlas", brief: "Also working." });
    const get = async (id: string) => (await h.app("GET", "/v1/schedules")).body.schedules.find((s: any) => s.id === id);
    h.set("2026-12-07T18:00:10Z");
    assert.equal(h.tick(), 0);
    let s = await get(kiln.id);
    assert.deepEqual([s.enabled, s.nextRunAt, s.lastNote], [true, "2026-12-07T18:00:00.000Z", "skipped: Kiln was busy"]);
    h.set("2026-12-07T18:01:00Z");
    assert.equal(h.tick(), 0);
    assert.equal((await get(kiln.id)).enabled, true);
    // Kiln frees up: the next tick runs it, once, and it switches off.
    h.store.addEvent({ projectId: "kiln", taskId: busy.id, kind: "task_stopped", data: {} });
    h.set("2026-12-07T18:02:00Z");
    assert.equal(h.tick(), 1);
    s = await get(kiln.id);
    assert.deepEqual([s.enabled, s.nextRunAt, s.lastNote], [false, null, null]);
    assert.ok(s.lastTaskId);
    // Atlas stays busy past the window: marked missed in plain sight, and off.
    h.set("2026-12-08T06:01:00Z");
    assert.equal(h.tick(), 0);
    s = await get(atlas.id);
    assert.equal(s.enabled, false);
    assert.equal(s.lastNote, "missed: Atlas was busy until 2026-12-08T06:01:00.000Z");
    assert.equal(s.lastTaskId, null);
  } finally {
    await h.stop();
  }
});

test("a once schedule made repeating is turned back on, unless the same edit says it stays off", async () => {
  const h = await start();
  try {
    const once = async () => (await h.app("POST", "/v1/schedules", { projectId: "kiln", brief: "One-off.", repeat: "once", onceAt: "2026-12-07T18:00:00Z" })).body;
    const a = await once();
    h.set("2026-12-07T18:00:10Z");
    assert.equal(h.tick(), 1);
    assert.equal((await h.app("GET", "/v1/schedules")).body.schedules[0].enabled, false);
    const again = await h.app("PUT", `/v1/schedules/${a.id}`, { repeat: "daily", at: "09:00" });
    assert.equal(again.body.enabled, true);
    assert.equal(again.body.nextRunAt, "2026-12-08T15:00:00.000Z");
    h.set("2026-12-07T15:00:00Z");
    const b = await once();
    h.set("2026-12-07T18:00:10Z");
    h.store.db.prepare("UPDATE schedules SET enabled = 0 WHERE id = ?").run(b.id);
    const off = await h.app("PUT", `/v1/schedules/${b.id}`, { repeat: "weekly", weekday: 2, at: "09:00", enabled: false });
    assert.equal(off.body.enabled, false);
    assert.equal(off.body.nextRunAt, null);
  } finally {
    await h.stop();
  }
});

test("a task a schedule started is never auto-shipped; his Ship button still works", async () => {
  const h = await start();
  try {
    await h.app("PUT", "/v1/projects/kiln/ship", { steps: ["true"], autoShip: true, privacyCheck: null });
    const made = (await h.app("POST", "/v1/schedules", daily)).body;
    const finish = async (taskId: string) => {
      const ev = (kind: string, data: object) => h.runner("POST", "/v1/events", { projectId: "kiln", taskId, kind, data });
      await ev("task_result", { status: "passed", summary: "", filesChanged: [], outsideOwned: [], checks: [], verdict: null });
      await ev("verdict", { result: "pass", text: "ok" });
      await ev("task_done", { summary: "Done.", commit: "abcdef1234567" });
    };
    const scheduled = (await h.app("POST", `/v1/schedules/${made.id}/run`)).body.task.id;
    await finish(scheduled);
    const [s] = (await h.app("GET", `/v1/tasks/${scheduled}/ships`)).body.ships;
    assert.equal(s.state, "refused");
    assert.match(s.note, /Auto-ship skipped: started by a schedule/);
    assert.equal((await h.app("POST", `/v1/tasks/${scheduled}/ship`)).status, 201);
    // A task he started himself still ships on its own.
    const manual = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "By hand" })).body.id;
    await h.runner("POST", "/v1/ships/claim").then((c) => h.runner("POST", `/v1/ships/${c.body.ship.id}/finish`, { state: "passed" }));
    await finish(manual);
    assert.equal((await h.app("GET", `/v1/tasks/${manual}/ships`)).body.ships[0].trigger, "auto");
  } finally {
    await h.stop();
  }
});

test("stored times are put right at start and when far out: a time-zone change, a wild value, a changed once time", async () => {
  const h = await start();
  try {
    const daily9 = (await h.app("POST", "/v1/schedules", daily)).body; // 09:00 in the test zone = 15:00Z
    const hourly = (await h.app("POST", "/v1/schedules", { projectId: "atlas", brief: "Hourly.", repeat: "hours", everyHours: 2 })).body;
    const once = (await h.app("POST", "/v1/schedules", { projectId: "atlas", brief: "One.", repeat: "once", onceAt: "2026-12-10T12:00:00Z" })).body;
    const next = (id: string) => (h.store.db.prepare("SELECT next_run_at FROM schedules WHERE id = ?").get(id) as any).next_run_at;
    // The Mac moved to New York: a new hub at start works the time of day out again (09:00 there is 14:00Z).
    h.another("America/New_York");
    assert.equal(next(daily9.id), "2026-12-08T14:00:00.000Z");
    assert.equal(next(hourly.id), "2026-12-07T17:00:00.000Z"); // an hourly grid is left alone
    // A wild stored time (more than the period and a day ahead) is worked out again by the next tick, in this hub's zone.
    h.store.db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run("2027-03-01T00:00:00.000Z", daily9.id);
    h.store.db.prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?").run("2026-12-30T00:00:00.000Z", hourly.id);
    h.tick();
    assert.equal(next(daily9.id), "2026-12-08T15:00:00.000Z");
    assert.equal(next(hourly.id), "2026-12-07T17:00:00.000Z");
    // A once schedule follows its onceAt.
    h.store.db.prepare("UPDATE schedules SET once_at = ? WHERE id = ?").run("2026-12-11T12:00:00.000Z", once.id);
    h.tick();
    assert.equal(next(once.id), "2026-12-11T12:00:00.000Z");
    // A time already due is left for the tick (the 12-hour rule), not recomputed at start.
    h.set("2026-12-08T15:05:00Z");
    h.another();
    assert.equal(next(daily9.id), "2026-12-08T15:00:00.000Z");
    assert.equal(h.tick(), 1);
  } finally {
    await h.stop();
  }
});
