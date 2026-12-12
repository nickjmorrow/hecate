// Standing roles (src/hub/roles.ts): the lead engineer and the product manager share one mechanism. A role looks at one
// project a night, files at most three ideas with evidence the hub checks itself, and an idea becomes work only when he
// approves it (a Next card he then starts). The attacks on it are in test/attack.test.ts ("standing roles"). Made-up
// projects only (Kiln, Orchard); the nightly tick ships OFF (roleRuns) and a tap of his can always run a role now.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, loadConfig } from "../src/hub/config.ts";
import { orchestratorBudget, budgetFor } from "../src/hub/server.ts";
import { ROLE_RUN_CAP_USD, ROLE_WEEKLY_CAP_USD, pickProject } from "../src/hub/roles.ts";
import { rolesHub, type RolesHub } from "./roles-rig.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-roles-config-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const open = (h: RolesHub) => h.rows("SELECT * FROM role_runs");
/** A held task: queued and claimed, not ended. */
const hold = (h: RolesHub, projectId = "kiln") => {
  h.store.addTask({ projectId, brief: "Mend the kiln door" });
  assert.ok(h.store.claimTask(), "claimed");
};

test("roleRuns is off by default; missing means off, anything but true or false stops the hub", () => {
  assert.equal(DEFAULTS.roleRuns, false);
  const dir = mkdtempSync(join(scratch, "cfg-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    assert.equal(loadConfig().roleRuns, false);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ roleRuns: true }));
    assert.equal(loadConfig().roleRuns, true);
    for (const bad of ["yes", 1, null, {}]) {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ roleRuns: bad }));
      assert.throws(loadConfig, /roleRuns must be true or false/, JSON.stringify(bad));
    }
  } finally {
    process.env.HECATE_HOME = was;
  }
});

test("the tables exist: role_runs, ideas, a dismissed-fingerprint memory, tasks.idea_id, and the 'role' kind in sessions and costs", async () => {
  const h = await rolesHub("tables");
  try {
    for (const t of ["role_runs", "ideas", "idea_dismissed"]) assert.equal(h.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", t).length, 1, t);
    assert.ok(h.rows("PRAGMA table_info(tasks)").some((c) => c.name === "idea_id"));
    h.store.addSession({ projectId: "kiln", taskId: null, role: "role" });
    h.store.addCost({ projectId: "kiln", role: "role", usd: 0.1 });
    assert.equal(h.count("sessions"), 1);
  } finally {
    await h.stop();
  }
});

test("an older database gains the tables and the 'role' kind without losing a row", async () => {
  const { Store } = await import("../src/hub/db.ts");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = mkdtempSync(join(scratch, "old-"));
  const file = join(dir, "hub.sqlite");
  const first = new Store(file);
  first.upsertProject({ id: "kiln", name: "Kiln", path: dir, checkCommand: "true" });
  first.addCost({ projectId: "kiln", role: "worker", usd: 0.25 });
  first.close();
  // Put the older CHECKs back by hand: costs and sessions that know no 'role', and no role tables.
  const raw = new DatabaseSync(file);
  raw.exec("PRAGMA foreign_keys = OFF");
  const costs = String((raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'costs'").get() as { sql: string }).sql);
  raw.exec(`ALTER TABLE costs RENAME TO costs_new; ${costs.replace(",'role')", ")")}; INSERT INTO costs SELECT * FROM costs_new; DROP TABLE costs_new;`);
  raw.exec("DROP TABLE role_runs; DROP TABLE ideas; DROP TABLE idea_dismissed");
  raw.close();
  const again = new Store(file);
  try {
    again.addCost({ projectId: "kiln", role: "role", usd: 0.5 });
    assert.equal(again.spent({ projectId: "kiln" }), 0.75);
    assert.equal(Number((again.db.prepare("SELECT COUNT(*) AS n FROM role_runs").get() as { n: number }).n), 0);
  } finally {
    again.close();
  }
});

test("rotation: a project whose HEAD moved first, then the oldest look; an unchanged one looked at in the last 21 days is skipped", async () => {
  const h = await rolesHub("rotation");
  try {
    const now = h.at(2);
    // Never looked at: both qualify, kiln first by its order.
    assert.equal(pickProject(h.store, "engineer", now)?.projectId, "kiln");
    // Kiln was looked at 3 days ago and has not moved: skipped; Orchard is next.
    const look = (id: string, daysAgo: number, role = "engineer") =>
      h.store.db
        .prepare("INSERT INTO role_runs (id, role, project_id, commit_sha, status, created_at, ended_at) VALUES (?, ?, ?, ?, 'done', ?, ?)")
        .run(`r-${id}-${daysAgo}-${role}`, role, id, h.head(id), new Date(now.getTime() - daysAgo * 86_400_000).toISOString(), new Date(now.getTime() - daysAgo * 86_400_000).toISOString());
    look("kiln", 3);
    assert.equal(pickProject(h.store, "engineer", now)?.projectId, "orchard");
    // Orchard looked at 10 days ago, unchanged: both skipped.
    look("orchard", 10);
    assert.equal(pickProject(h.store, "engineer", now), null);
    // Orchard's HEAD moves: it comes back, ahead of the older look.
    h.commit("orchard");
    assert.equal(pickProject(h.store, "engineer", now)?.projectId, "orchard");
    // Both moved: the oldest look first.
    h.commit("kiln");
    assert.equal(pickProject(h.store, "engineer", now)?.projectId, "orchard");
    // Unchanged for 21 days is looked at again, oldest first.
    h.store.db.prepare("DELETE FROM role_runs").run();
    look("kiln", 30);
    look("orchard", 25);
    h.store.db.prepare("UPDATE role_runs SET commit_sha = 'old'").run();
    assert.equal(pickProject(h.store, "engineer", now)?.projectId, "kiln");
    // The other role's looks don't count.
    assert.equal(pickProject(h.store, "pm", now)?.projectId, "kiln");
  } finally {
    await h.stop();
  }
});

test("rotation: paused, inactive and archived projects are not looked at", async () => {
  const h = await rolesHub("rotation-status");
  try {
    const { setStatuses } = await import("../src/hub/status.ts");
    setStatuses(h.store, [{ projectId: "kiln", status: "paused" }], "owner", null);
    const now = h.at(2);
    assert.equal(pickProject(h.store, "engineer", now)?.projectId, "orchard");
    setStatuses(h.store, [{ projectId: "orchard", status: "archived" }], "owner", null);
    assert.equal(pickProject(h.store, "engineer", now), null);
  } finally {
    await h.stop();
  }
});

test("the nightly tick, with roleRuns on: 02:00 on an idle hub queues one run, held at the per-run cap", async () => {
  const h = await rolesHub("tick-on", { roleRuns: true });
  try {
    h.tick(h.at(2));
    const runs = open(h);
    assert.equal(runs.length, 1, JSON.stringify(runs));
    assert.equal(runs[0].status, "queued");
    assert.equal(runs[0].role, "engineer");
    assert.equal(runs[0].held_usd, ROLE_RUN_CAP_USD);
    assert.equal(runs[0].commit_sha, h.head(String(runs[0].project_id)), "the hub reads the project's HEAD itself");
    // The next tick does not stack another while one is open.
    h.tick(h.at(2, 1));
    assert.equal(open(h).length, 1);
  } finally {
    await h.stop();
  }
});

test("the nightly tick: only 01:00 to 06:00, only idle, never while Ideas has gone unopened for 14 days", async () => {
  const h = await rolesHub("tick-gates", { roleRuns: true });
  try {
    for (const hour of [0, 6, 7, 12, 23]) {
      h.tick(h.at(hour, 30));
      assert.equal(open(h).length, 0, `hour ${hour}`);
    }
    h.tick(h.at(1, 0));
    assert.equal(open(h).length, 1, "01:00 is in");
    h.store.db.prepare("DELETE FROM role_runs").run();
    h.tick(h.at(5, 59));
    assert.equal(open(h).length, 1, "05:59 is in");
    h.store.db.prepare("DELETE FROM role_runs").run();

    // Busy: a held task, then a project orchestrator running, then the main one, then an open ship.
    hold(h);
    h.tick(h.at(2));
    assert.equal(open(h).length, 0, "a held task");
    h.store.addEvent({ projectId: "kiln", taskId: String(h.rows("SELECT id FROM tasks")[0].id), kind: "task_done", data: {} });
    h.store.setSetting("running", "1");
    h.tick(h.at(2));
    assert.equal(open(h).length, 0, "the orchestrator running");
    h.store.setSetting("running", "0");
    h.store.setSetting("s:orchard:running", "1");
    h.tick(h.at(2));
    assert.equal(open(h).length, 0, "a project orchestrator running");
    h.store.setSetting("s:orchard:running", "0");
    const task = String(h.rows("SELECT id FROM tasks")[0].id);
    h.store.db.prepare("INSERT INTO ships (id, task_id, project_id, via, state, plan) VALUES ('s1', ?, 'kiln', 'button', 'running', '[]')").run(task);
    h.tick(h.at(2));
    assert.equal(open(h).length, 0, "an open ship");
    h.store.db.prepare("UPDATE ships SET state = 'passed'").run();
    h.tick(h.at(2));
    assert.equal(open(h).length, 1, "idle again");
  } finally {
    await h.stop();
  }
});

test("away pause: no run when Ideas has not been opened for 14 days; opening it resumes", async () => {
  const h = await rolesHub("away", { roleRuns: true });
  try {
    h.tick(h.at(2)); // the first look at the switch starts the count
    h.store.db.prepare("DELETE FROM role_runs").run();
    h.tick(h.daysFromNow(13));
    assert.equal(open(h).length, 1, "13 days on, still within 14");
    h.store.db.prepare("DELETE FROM role_runs").run();
    h.tick(h.daysFromNow(15));
    assert.equal(open(h).length, 0, "15 days with Ideas never opened: paused");
    h.clock.now = h.daysFromNow(15);
    assert.equal((await h.app("GET", "/v1/ideas")).body.paused, false);
    assert.equal(h.store.setting("ideasOpenedAt"), h.clock.now.toISOString());
    h.tick(h.clock.now);
    assert.equal(open(h).length, 1, "opened: resumes");
  } finally {
    await h.stop();
  }
});

test("run now: queues a run whatever the switch and the hour, once per project and role", async () => {
  const h = await rolesHub("run-now");
  try {
    h.at(14); // mid-afternoon, roleRuns off
    const a = await h.runNow("kiln", "pm");
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.status, "queued");
    const row = h.rows("SELECT * FROM role_runs WHERE id = ?", a.id)[0];
    assert.equal(row.role, "pm");
    assert.equal(row.project_id, "kiln");
    assert.equal(row.status, "queued");
    assert.equal(row.commit_sha, h.head("kiln"));
    assert.equal((await h.runNow("kiln", "pm")).status, 409, "two taps, one run");
    assert.equal((await h.runNow("kiln", "engineer")).status, 200, "the other role is its own run");
    assert.equal((await h.runNow("orchard", "pm")).status, 200);
    assert.equal((await h.app("POST", "/v1/projects/nope/roles/pm/run-now", {})).status, 404);
    assert.equal((await h.app("POST", "/v1/projects/kiln/roles/janitor/run-now", {})).status, 400);
  } finally {
    await h.stop();
  }
});

test("budget: a role run's hold counts toward the monthly cap, and only there", async () => {
  const h = await rolesHub("budget-hold", { monthlyCapUsd: 25 });
  try {
    h.store.addCost({ projectId: "kiln", role: "worker", usd: 14 });
    const task = { projectId: "kiln" };
    assert.equal(budgetFor(h.store, h.config, task).remainingUsd, 11);
    assert.equal((await h.runNow("kiln", "engineer")).status, 200);
    assert.equal(h.rows("SELECT held_usd FROM role_runs")[0].held_usd, ROLE_RUN_CAP_USD);
    assert.equal(budgetFor(h.store, h.config, task).remainingUsd, 9.5, "tasks no longer see the money the role holds");
    // Not on the project's own line: a project budget below the monthly room is unchanged by it.
    h.store.upsertProject({ id: "orchard", name: "Orchard", path: h.paths.orchard, checkCommand: "true", budgetUsd: 1 });
    assert.equal(budgetFor(h.store, h.config, { projectId: "orchard" }).remainingUsd, 1);
    assert.equal((await h.runNow("orchard", "engineer")).status, 409, "a project whose own budget can't hold $1.50 is not looked at");
    assert.equal(h.rows("SELECT * FROM role_runs WHERE project_id = 'orchard'").length, 0);
    assert.equal(budgetFor(h.store, h.config, { projectId: "orchard" }).remainingUsd, 1, "and nothing was held on its line");
  } finally {
    await h.stop();
  }
});

test("budget: the nightly run needs 40% of the month's cap left and its role's $5 week; run now keeps the same limits", async () => {
  const h = await rolesHub("budget-gates", { roleRuns: true, monthlyCapUsd: 10 });
  try {
    // 7 of 10 spent on tasks leaves 30%: below the 40% floor.
    h.store.addCost({ projectId: "kiln", role: "worker", usd: 7 });
    h.tick(h.at(2));
    assert.equal(open(h).length, 0, "below 40% left");
    assert.equal((await h.runNow("kiln", "engineer")).status, 409, "run now keeps the floor");
  } finally {
    await h.stop();
  }
  const g = await rolesHub("budget-week", { roleRuns: true });
  try {
    // The engineer has used $4.50 of its $5 this week: a $1.50 run would pass it. The product manager has its own.
    g.store.db.prepare("INSERT INTO role_runs (id, role, project_id, commit_sha, status, created_at, spent_usd, paid_by) VALUES ('old', 'engineer', 'kiln', 'x', 'done', ?, 4.5, 'api')").run(new Date(g.at(2).getTime() - 2 * 86_400_000).toISOString());
    assert.ok(ROLE_WEEKLY_CAP_USD - 4.5 < ROLE_RUN_CAP_USD);
    g.tick(g.at(2));
    const runs = g.rows("SELECT * FROM role_runs WHERE id != 'old'");
    assert.deepEqual(runs.map((r) => r.role), ["pm"], "the engineer is over its week, the product manager is not");
  } finally {
    await g.stop();
  }
});

test("filing: ideas are stored as new, with the run's role, the hub's fingerprint, and the run is done; spend becomes a role cost", async () => {
  const h = await rolesHub("filing");
  try {
    const run = await h.runNow("kiln", "pm");
    const res = await h.file(run.id, [h.idea(), h.idea({ title: "Show the tile count", evidence: [{ kind: "code", file: "src/kiln.ts", line: 12 }], size: "M" })], { spentUsd: 0.42, paidBy: "api", note: "Looked at the tiles" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const ideas = h.rows("SELECT * FROM ideas ORDER BY created_at, rowid");
    assert.equal(ideas.length, 2);
    assert.ok(ideas.every((i) => i.state === "new" && i.role === "pm" && i.project_id === "kiln" && i.run_id === run.id));
    assert.ok(ideas.every((i) => /^[0-9a-f]{64}$/.test(String(i.fingerprint))));
    const done = h.rows("SELECT * FROM role_runs WHERE id = ?", run.id)[0];
    assert.equal(done.status, "done");
    assert.equal(done.spent_usd, 0.42);
    assert.equal(done.held_usd, 0, "the hold is released");
    assert.equal(h.rows("SELECT * FROM costs WHERE role = 'role'")[0].usd, 0.42);
    assert.equal((await h.file(run.id, [h.idea()])).status, 409, "a run files once");
  } finally {
    await h.stop();
  }
});

test("filing: evidence is checked against the run's commit, not the working tree", async () => {
  const h = await rolesHub("filing-commit");
  try {
    const run = await h.runNow("kiln");
    // A line added after the run's commit exists in the folder and in a later commit, never at the run's commit.
    writeFileSync(join(h.paths.kiln, "src", "later.ts"), "export const later = 1;\n");
    const { git } = await import("./roles-rig.ts");
    git(h.paths.kiln, "add", "-A");
    git(h.paths.kiln, "commit", "-q", "-m", "later");
    const res = await h.file(run.id, [h.idea({ evidence: [{ kind: "code", file: "src/later.ts", line: 1 }] })], { commit: h.rows("SELECT commit_sha FROM role_runs")[0].commit_sha });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(h.count("ideas"), 0);
    assert.equal(h.rows("SELECT status FROM role_runs")[0].status, "queued", "a refused filing leaves the run as it was");
  } finally {
    await h.stop();
  }
});

test("filing: history evidence names an event of the project; web evidence is allowed but never alone for a large idea", async () => {
  const h = await rolesHub("filing-kinds");
  try {
    const run = await h.runNow("kiln");
    const seq = h.store.addEvent({ projectId: "kiln", kind: "agent_problem", data: { role: "worker", kind: "tool", text: "made up" } }).seq;
    const other = h.store.addEvent({ projectId: "orchard", kind: "agent_problem", data: { role: "worker", kind: "tool", text: "made up" } }).seq;
    const web = { kind: "web", url: "https://example.com/kilns" };
    const refused: [unknown[], string][] = [
      [[{ kind: "history", seq, eventKind: "task_done" }], "S"], // not the kind it claims
      [[{ kind: "history", seq: 999999, eventKind: "agent_problem" }], "S"], // no such event
      [[{ kind: "history", seq: other, eventKind: "agent_problem" }], "S"], // another project's event
      [[web], "L"], // web alone can't carry an L idea
      [[{ kind: "web", url: "http://example.com/kilns" }], "S"], // https only
      [[{ kind: "usage", name: "opens" }], "S"], // no such evidence yet
      [[], "S"], // no evidence at all
    ];
    for (const [evidence, size] of refused) assert.equal((await h.file(run.id, [h.idea({ evidence, size })])).status, 400, JSON.stringify(evidence));
    assert.equal(h.count("ideas"), 0);
    const ok = await h.file(run.id, [h.idea({ evidence: [{ kind: "history", seq, eventKind: "agent_problem" }, web], size: "M" })]);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  } finally {
    await h.stop();
  }
});

test("approve makes a Next card of kind idea, with its source; dismiss makes it a dismissed fingerprint; Ideas shows both", async () => {
  const h = await rolesHub("approve");
  try {
    const a = await h.filed([h.idea(), h.idea({ title: "Show the tile count", evidence: [{ kind: "code", file: "src/kiln.ts", line: 3 }] })], "kiln", "engineer");
    assert.equal(a.res.status, 200, JSON.stringify(a.res.body));
    const [one, two] = a.ids;
    assert.deepEqual(await h.cards(), [], "a new idea is not a card until he approves it");
    assert.equal((await h.app("POST", `/v1/ideas/${one}/approve`, {})).status, 200);
    const cards = await h.cards();
    assert.equal(cards.length, 1);
    assert.equal(cards[0].kind, "idea");
    assert.equal(cards[0].key, `idea:${one}`);
    assert.equal(cards[0].source, "Approved idea · Engineer");
    assert.equal(cards[0].text, "Name the kiln tiles in one place");
    assert.equal((await h.app("POST", `/v1/ideas/${two}/dismiss`, {})).status, 200);
    assert.equal(h.rows("SELECT * FROM idea_dismissed").length, 1);
    const states = Object.fromEntries((await h.ideasOf()).map((i) => [i.id, i.state]));
    assert.deepEqual(states, { [one]: "approved", [two]: "dismissed" });
    // A product idea is labelled so.
    const p = await h.filed([h.idea({ title: "Add a tile picker", evidence: [{ kind: "code", file: "src/other.ts", line: 1 }] })], "orchard", "pm");
    assert.equal((await h.app("POST", `/v1/ideas/${p.ids[0]}/approve`, {})).status, 200);
    assert.equal((await h.cards("orchard"))[0].source, "Approved idea · Product");
  } finally {
    await h.stop();
  }
});

test("starting an approved idea goes through the Next Start route and ties the task to it (tasks.idea_id)", async () => {
  const h = await rolesHub("start");
  try {
    const { ids } = await h.filed([h.idea()]);
    await h.app("POST", `/v1/ideas/${ids[0]}/approve`, {});
    const key = `idea:${ids[0]}`;
    const started = await h.app("POST", `/v1/projects/kiln/next/${encodeURIComponent(key)}/start`, {});
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const message = h.rows("SELECT * FROM chat WHERE sender = 'suggestion'");
    assert.equal(message.length, 1);
    assert.equal(message[0].text, `Pick up "Name the kiln tiles in one place" (an idea he approved)`, "composed by the hub from the title alone");
    assert.deepEqual(await h.cards(), [], "taken");
    // The project's orchestrator starts the task for that request.
    const t = await h.orchOf("kiln")("POST", "/v1/orchestrator/tasks", { projectId: "kiln", objective: "Name the kiln tiles", acceptance: "true", owns: ["src/kiln.ts"], requestId: started.body.messageId });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(h.rows("SELECT idea_id FROM tasks WHERE id = ?", t.body.taskId)[0].idea_id, ids[0]);
    // A task for any other request has no idea.
    const other = await h.orch("POST", "/v1/orchestrator/tasks", { projectId: "orchard", objective: "Other", acceptance: "true", owns: ["src/other.ts"] });
    assert.equal(h.rows("SELECT idea_id FROM tasks WHERE id = ?", other.body.taskId)[0].idea_id, null);
  } finally {
    await h.stop();
  }
});

test("Ideas: opening it records the time; an idea unanswered for 21 days expires on its own", async () => {
  const h = await rolesHub("opened");
  try {
    const { ids } = await h.filed([h.idea()]);
    assert.equal(h.store.setting("ideasOpenedAt"), null);
    const first = await h.app("GET", "/v1/ideas");
    assert.equal(first.status, 200);
    assert.ok(h.store.setting("ideasOpenedAt"), "recorded");
    h.store.db.prepare("UPDATE ideas SET created_at = ?").run(new Date(Date.now() - 22 * 86_400_000).toISOString());
    h.tick(h.at(14));
    assert.equal(h.rows("SELECT state FROM ideas WHERE id = ?", ids[0])[0].state, "expired");
  } finally {
    await h.stop();
  }
});

test("a role's page makes no task, no inbox item and no push: nothing but an idea row", async () => {
  const h = await rolesHub("quiet");
  try {
    const tasks = h.count("tasks");
    const inbox = h.count("inbox");
    await h.filed([h.idea()]);
    assert.equal(h.count("tasks"), tasks);
    assert.equal(h.count("inbox"), inbox);
    void mkdirSync;
  } finally {
    await h.stop();
  }
});
