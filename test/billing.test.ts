// Paying from his Claude plan first and the API key after: which credential a session gets, how the plan's limit is
// recognised, the hub's record of who paid, and a task that falls back mid-run on the stand-in model.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Billing, PLAN_RETRY_MS, PlanUsageWatch, USAGE_ASK_MS, planLimitIn, planUsageFromEvent, planUsageFromUsage } from "../src/runner/billing.ts";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { RULES } from "../src/shared/models.ts";
import { monthStart } from "../src/hub/board.ts";
import { RUNNER, startHub, until } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-billing-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

const base = { PATH: "/usr/bin", HOME: "/tmp", ANTHROPIC_API_KEY: "key-1" };

test("the plan pays first, the API key after its limit, never both at once", () => {
  const tokenFile = join(scratch, "token");
  let now = 1_000_000;
  const states: string[] = [];
  const b = new Billing({ base, apiKey: "key-1", tokenFile, now: () => now, onState: (s) => states.push(s.plan) });

  // No token saved: the API key, as before.
  let c = b.pick();
  assert.equal(c.paidBy, "api");
  assert.equal(c.env.ANTHROPIC_API_KEY, "key-1");
  assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);

  // A token readable by others is not used, and the app is told why.
  writeFileSync(tokenFile, "tok-abc\n", { mode: 0o644 });
  chmodSync(tokenFile, 0o644);
  assert.equal(b.pick().paidBy, "api");
  assert.match(b.state().problem ?? "", /readable by others/);

  // Saved properly (no restart): the plan, and the API key is not in the session's environment.
  chmodSync(tokenFile, 0o600);
  c = b.pick();
  assert.equal(c.paidBy, "plan");
  assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, "tok-abc");
  assert.equal(c.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(c.env.PATH, "/usr/bin");

  // The plan's limit: the API key until it resets, then the plan again.
  b.planLimited(now + 5_000);
  assert.equal(b.pick().paidBy, "api");
  assert.equal(b.state().plan, "limited");
  now += 5_001;
  assert.equal(b.pick().paidBy, "plan");

  // A limit with no reset time sets the plan aside for an hour.
  b.planLimited(null);
  now += PLAN_RETRY_MS - 1;
  assert.equal(b.pick().paidBy, "api");
  now += 2;
  assert.equal(b.pick().paidBy, "plan");
  // The app is told each change: no token, the unusable one (with why), then the plan and its limits.
  assert.deepEqual(states, ["none", "none", "ready", "limited", "ready", "limited", "ready"]);

  // With no API key the plan is all there is, used up or not; with neither there is nothing to run on.
  const planOnly = new Billing({ base: { PATH: "/usr/bin" }, apiKey: null, tokenFile, now: () => now });
  planOnly.planLimited(now + 60_000);
  assert.equal(planOnly.pick().paidBy, "plan");
  assert.equal(planOnly.hasApiKey(), false);
  assert.throws(() => new Billing({ base, apiKey: null, tokenFile: join(scratch, "none") }).pick(), /no credential/);
});

test("a changed API key file is picked up for the next session without a restart, and the key never reaches a log", () => {
  const dir = mkdtempSync(join(scratch, "key-"));
  const keyFile = join(dir, "anthropic-api-key");
  writeFileSync(keyFile, "sk-first-key-111\n", { mode: 0o600 });
  const log: string[] = [];
  const b = new Billing({ base: { PATH: "/usr/bin" }, apiKey: null, apiKeyFile: keyFile, tokenFile: null, log: (l) => log.push(l) });

  // What the file held at the start is what is used, and nothing is announced for it.
  assert.equal(b.hasApiKey(), true);
  const first = b.pick();
  assert.equal(first.env.ANTHROPIC_API_KEY, "sk-first-key-111");
  assert.deepEqual(log, []);

  // Unchanged file: the same key, still nothing said.
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-first-key-111");
  assert.deepEqual(log, []);

  // Replaced (a different size, and a later time): the next pick has the new key; the session already started keeps its own.
  writeFileSync(keyFile, "sk-second-key-2222222\n", { mode: 0o600 });
  utimesSync(keyFile, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  const second = b.pick();
  assert.equal(second.env.ANTHROPIC_API_KEY, "sk-second-key-2222222");
  assert.equal(first.env.ANTHROPIC_API_KEY, "sk-first-key-111", "a credential already handed out is not changed");
  assert.equal(log.filter((l) => /re-read/.test(l)).length, 1, "said once that the key was re-read");

  // Same size, only the time changed: still noticed.
  writeFileSync(keyFile, "sk-third-key-3333333\n", { mode: 0o600 });
  utimesSync(keyFile, new Date(Date.now() + 9000), new Date(Date.now() + 9000));
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-third-key-3333333");

  // A file that is readable by others, empty or unprintable is not used: the key before stays, and the log says why.
  writeFileSync(keyFile, "sk-bad-mode-key-4\n", { mode: 0o644 });
  chmodSync(keyFile, 0o644);
  utimesSync(keyFile, new Date(Date.now() + 12000), new Date(Date.now() + 12000));
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-third-key-3333333");
  chmodSync(keyFile, 0o600);
  writeFileSync(keyFile, "\n", { mode: 0o600 });
  utimesSync(keyFile, new Date(Date.now() + 15000), new Date(Date.now() + 15000));
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-third-key-3333333");
  // Removed: the key it has stays.
  rmSync(keyFile);
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-third-key-3333333");
  assert.ok(log.some((l) => /readable by others/.test(l)));

  // A key saved where there was none is picked up too.
  const late = new Billing({ base: { PATH: "/usr/bin" }, apiKey: null, apiKeyFile: join(dir, "later"), tokenFile: null });
  assert.equal(late.hasApiKey(), false);
  assert.throws(() => late.pick(), /no credential/);
  writeFileSync(join(dir, "later"), "sk-later-key-5\n", { mode: 0o600 });
  utimesSync(join(dir, "later"), new Date(Date.now() - 5000), new Date(Date.now() - 5000));
  assert.equal(late.hasApiKey(), true);
  assert.equal(late.pick().env.ANTHROPIC_API_KEY, "sk-later-key-5");

  const everything = log.join("\n");
  for (const k of ["sk-first", "sk-second", "sk-third", "sk-bad", "sk-later"]) assert.ok(!everything.includes(k), `${k} is not in the log`);
});

test("a new API key saved world-readable is used once he chmods it, though only ctime and mode changed", () => {
  const dir = mkdtempSync(join(scratch, "key-"));
  const keyFile = join(dir, "anthropic-api-key");
  writeFileSync(keyFile, "sk-old-key-1\n", { mode: 0o600 });
  const log: string[] = [];
  const b = new Billing({ base: { PATH: "/usr/bin" }, apiKey: null, apiKeyFile: keyFile, tokenFile: null, log: (l) => log.push(l) });
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-old-key-1");
  writeFileSync(keyFile, "sk-new-key-22\n");
  utimesSync(keyFile, new Date(Date.now() - 5000), new Date(Date.now() - 5000));
  chmodSync(keyFile, 0o644);
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-old-key-1", "refused while readable by others");
  b.pick();
  assert.equal(log.filter((l) => /readable by others/.test(l)).length, 1, "said once");
  chmodSync(keyFile, 0o600);
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-new-key-22");
});

test("a key file caught mid-save is not used until it has stood still a moment", () => {
  const dir = mkdtempSync(join(scratch, "key-"));
  const keyFile = join(dir, "anthropic-api-key");
  writeFileSync(keyFile, "sk-old-key-1\n", { mode: 0o600 });
  const b = new Billing({ base: { PATH: "/usr/bin" }, apiKey: null, apiKeyFile: keyFile, tokenFile: null });
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-old-key-1");
  // A paste is truncate-then-write: caught halfway, the file holds part of the new key and was written just now.
  writeFileSync(keyFile, "sk-new-ha", { mode: 0o600 });
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-old-key-1", "a file written this instant is not taken");
  writeFileSync(keyFile, "sk-new-half-and-rest-333\n", { mode: 0o600 });
  utimesSync(keyFile, new Date(Date.now() - 5000), new Date(Date.now() - 5000));
  assert.equal(b.pick().env.ANTHROPIC_API_KEY, "sk-new-half-and-rest-333", "once still, the whole key is used");
});

test("a changed plan token file is picked up for the next session, and a token readable by others is refused again", () => {
  const tokenFile = join(scratch, "rotating-token");
  writeFileSync(tokenFile, "tok-one\n", { mode: 0o600 });
  const b = new Billing({ base: { PATH: "/usr/bin" }, apiKey: "key-1", tokenFile });
  assert.equal(b.pick().env.CLAUDE_CODE_OAUTH_TOKEN, "tok-one");
  writeFileSync(tokenFile, "tok-two-longer\n", { mode: 0o600 });
  assert.equal(b.pick().env.CLAUDE_CODE_OAUTH_TOKEN, "tok-two-longer");
  chmodSync(tokenFile, 0o644);
  const c = b.pick();
  assert.equal(c.paidBy, "api");
  assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
});

test("the plan's limit is recognised in what Claude Code reports, and nothing else is", () => {
  // As Claude Code sent them when the plan was refused (captured from a run against a stand-in server).
  assert.deepEqual(planLimitIn({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1796598384, rateLimitType: "five_hour", isUsingOverage: false } }), { resetsAt: 1796598384000, cutShort: true });
  assert.deepEqual(planLimitIn({ type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: "You've hit your 5-hour limit · resets 5:06pm" }] } }), { resetsAt: null, cutShort: true });
  assert.deepEqual(planLimitIn({ type: "result", subtype: "success", is_error: true, result: "You've hit your 5-hour limit · resets 5:06pm" }), { resetsAt: null, cutShort: true });
  // Extra usage: the next run goes to the API key, but this session carries on and is not resumed.
  assert.deepEqual(planLimitIn({ type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: true } }), { resetsAt: null, cutShort: false });
  // Not the limit: a warning, ordinary throttling, a normal reply.
  assert.equal(planLimitIn({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", utilization: 0.9 } }), null);
  assert.equal(planLimitIn({ type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: "Request rate limited, retrying" }] } }), null);
  assert.equal(planLimitIn({ type: "result", subtype: "success", is_error: false, result: "You've hit your stride." }), null);
});

test("the hub records who paid; the caps count the API key's spend only", async () => {
  const h = await startHub({ monthlyCapUsd: 1 });
  try {
    await h.app("PUT", "/v1/projects/p1", { name: "Kiln", path: scratch });
    assert.equal((await h.runner("POST", "/v1/costs", { projectId: "p1", taskId: null, sessionId: null, role: "worker", usd: 5, paidBy: "plan" })).status, 200);
    assert.equal((await h.runner("POST", "/v1/costs", { projectId: "p1", taskId: null, sessionId: null, role: "worker", usd: 0.25 })).status, 200);
    assert.equal((await h.runner("POST", "/v1/costs", { projectId: "p1", usd: 1, role: "worker", paidBy: "gift" })).status, 400);
    const board = (await h.app("GET", "/v1/board")).body;
    assert.equal(board.spend.monthUsd, 0.25);
    assert.equal(board.spend.planMonthUsd, 5);
    // The month by day counts the API key only, and adds up to the month's figure.
    const apiDay = board.spend.recent.find((r: any) => r.paidBy === "api").at.slice(0, 10);
    assert.deepEqual(board.spend.byDay, [{ day: apiDay, usd: 0.25 }]);
    assert.deepEqual(board.spend.recent.map((r: any) => r.paidBy), ["api", "plan"]);
    // $5 of plan use leaves the $1 cap with $0.75.
    assert.equal((await h.app("GET", "/v1/budget?projectId=p1")).body.remainingUsd, 0.75);

    // Which credential pays, as the runner reports it; a limit that has passed reads as ready.
    assert.equal(board.spend.billing.plan, "none");
    const later = new Date(Date.now() + 3_600_000).toISOString();
    assert.equal((await h.runner("PUT", "/v1/runner/billing", { plan: "limited", until: later, problem: null })).status, 200);
    assert.deepEqual((await h.app("GET", "/v1/board")).body.spend.billing, { plan: "limited", until: later, problem: null });
    await h.runner("PUT", "/v1/runner/billing", { plan: "limited", until: new Date(Date.now() - 1000).toISOString(), problem: null });
    assert.equal((await h.app("GET", "/v1/board")).body.spend.billing.plan, "ready");
    assert.equal((await h.app("PUT", "/v1/runner/billing", { plan: "ready" })).status, 403);
    assert.equal((await h.runner("PUT", "/v1/runner/billing", { plan: "free" })).status, 400);
  } finally {
    await h.stop();
  }
});

test("the month by day: UTC days of this month only, each day summed, the API key's only, adding up to the month", async () => {
  const h = await startHub({ monthlyCapUsd: 100 });
  try {
    await h.app("PUT", "/v1/projects/p1", { name: "Kiln", path: scratch });
    const start = Date.parse(monthStart());
    const add = (ms: number, usd: number, paidBy = "api") =>
      h.store.db.prepare("INSERT INTO costs (project_id, role, usd, paid_by, at) VALUES ('p1', 'worker', ?, ?, ?)").run(usd, paidBy, new Date(ms).toISOString());
    add(start - 1000, 7); // 23:59:59Z on the last day of last month: left out
    add(start, 1.5); // the 1st at 00:00:00Z
    add(start + 13 * 3_600_000, 0.5); // the 1st again
    add(start + 86_400_000 + 60_000, 2); // the 2nd
    add(start + 86_400_000 + 120_000, 9, "plan"); // the plan's: not the cap's money
    const board = (await h.app("GET", "/v1/board")).body;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    assert.deepEqual(board.spend.byDay, [
      { day: day(start), usd: 2 },
      { day: day(start + 86_400_000), usd: 2 },
    ]);
    assert.equal(board.spend.monthUsd, 4);
    assert.equal(board.spend.byDay.reduce((a: number, d: any) => a + d.usd, 0), board.spend.monthUsd);
  } finally {
    await h.stop();
  }
});

test("the month by hour: UTC hours of this month only, each hour summed, the API key's only, adding up to the month", async () => {
  const h = await startHub({ monthlyCapUsd: 100 });
  try {
    await h.app("PUT", "/v1/projects/p1", { name: "Kiln", path: scratch });
    const start = Date.parse(monthStart());
    const add = (ms: number, usd: number, paidBy = "api") =>
      h.store.db.prepare("INSERT INTO costs (project_id, role, usd, paid_by, at) VALUES ('p1', 'worker', ?, ?, ?)").run(usd, paidBy, new Date(ms).toISOString());
    add(start - 1000, 7); // 23:59:59Z on the last day of last month: left out
    add(start, 1.5); // the 1st at 00:00:00Z
    add(start + 59 * 60_000 + 59_000, 0.25); // the 1st at 00:59:59Z: the same hour
    add(start + 2 * 3_600_000 + 30_000, 0.5); // the 1st at 02:00:30Z (evening of the day before, west of UTC)
    add(start + 86_400_000 + 23 * 3_600_000 + 60_000, 2); // the 2nd at 23:01Z
    add(start + 86_400_000 + 23 * 3_600_000 + 120_000, 9, "plan"); // the plan's: not the cap's money
    const board = (await h.app("GET", "/v1/board")).body;
    const hour = (ms: number) => new Date(ms).toISOString().slice(0, 13) + ":00:00Z";
    assert.deepEqual(board.spend.byHour, [
      { hour: hour(start), usd: 1.75 },
      { hour: hour(start + 2 * 3_600_000), usd: 0.5 },
      { hour: hour(start + 86_400_000 + 23 * 3_600_000), usd: 2 },
    ]);
    assert.match(board.spend.byHour[0].hour, /^\d{4}-\d{2}-01T00:00:00Z$/);
    assert.equal(board.spend.monthUsd, 4.25);
    assert.equal(board.spend.byHour.reduce((a: number, d: any) => a + d.usd, 0), board.spend.monthUsd);
    // The days are still sent, for apps that don't read the hours, and agree with them.
    assert.equal(board.spend.byDay.reduce((a: number, d: any) => a + d.usd, 0), board.spend.monthUsd);
  } finally {
    await h.stop();
  }
});

test("each project's sessions, all time: one per session started (worker, verifier, role run), not per cost row, none for a project that ran none", async () => {
  const h = await startHub({ monthlyCapUsd: 100 });
  try {
    await h.app("PUT", "/v1/projects/p1", { name: "Kiln", path: scratch });
    const moss = join(scratch, "moss");
    mkdirSync(moss, { recursive: true });
    assert.equal((await h.app("PUT", "/v1/projects/p2", { name: "Moss", path: moss })).status, 200);
    const a = h.store.addSession({ projectId: "p1", taskId: null, role: "worker" });
    h.store.addSession({ projectId: "p1", taskId: null, role: "verifier" });
    h.store.addSession({ projectId: "p1", taskId: null, role: "role" });
    const cost = (sessionId: string | null, paidBy = "api") =>
      h.store.db.prepare("INSERT INTO costs (project_id, session_id, role, usd, paid_by) VALUES ('p1', ?, 'worker', 0.1, ?)").run(sessionId, paidBy);
    cost(a);
    cost(a); // the same session, a second turn
    cost(a, "plan"); // the plan's: the same session still
    cost(null); // spend with no session (an auto-model decision, a role run's share): no session of its own
    h.store.db.prepare("INSERT INTO costs (project_id, session_id, role, usd) VALUES (NULL, 's-orch', 'orchestrator', 0.1)").run(); // no project
    const board = (await h.app("GET", "/v1/board")).body;
    const sessions = Object.fromEntries(board.projects.map((p: any) => [p.id, p.sessions]));
    assert.deepEqual(sessions, { p1: 3, p2: 0 });
  } finally {
    await h.stop();
  }
});

let limited: Awaited<ReturnType<typeof startFakeModel>>;
let roomy: Awaited<ReturnType<typeof startFakeModel>>;
before(async () => {
  limited = await startFakeModel(0, { planLimited: true });
  roomy = await startFakeModel();
});
after(() => {
  limited.server.close();
  roomy.server.close();
});

/** A project with a greeting task, run by a runner with a plan token and the API key. */
async function run(name: string, fake: typeof limited, config: Record<string, number> = {}) {
  const h = await startHub(config);
  const dir = join(scratch, `project ${name}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "DRAFT.md"), "old draft\n");
  const configDir = join(scratch, `claude-${name}`);
  mkdirSync(configDir, { recursive: true });
  const tokenFile = join(scratch, `token-${name}`);
  writeFileSync(tokenFile, "stub-plan-token\n", { mode: 0o600 });
  const runner = startRunner({
    hubUrl: h.url,
    token: RUNNER,
    env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
    planTokenFile: tokenFile,
    verifierModel: "claude-sonnet-5-5",
    hubPort: Number(new URL(h.url).port),
    pollMs: 200,
    classifiers: [RULES],
    log: () => {},
  });
  await h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: dir });
  await h.app("POST", `/v1/projects/${name}/tasks`, { brief: `Write a greeting file. Target: ${dir}` });
  // Answer the question and the approval with their defaults until the task ends.
  const answered = new Set<string>();
  const row = await until(async () => {
    for (const i of (await h.app("GET", "/v1/inbox")).body) {
      if (i.projectId !== name || answered.has(i.id)) continue;
      answered.add(i.id);
      await h.app("POST", `/v1/inbox/${i.id}/answer`, { answer: i.kind === "approval" ? "Allow" : i.defaultLabel });
    }
    const r = (await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === name);
    return ["done", "failed", "stopped"].includes(r?.state) ? r : null;
  }, 150_000);
  const events = (await h.app("GET", `/v1/projects/${name}/events`)).body;
  const board = (await h.app("GET", "/v1/board")).body;
  await runner.stop();
  await h.stop();
  return { row, events, board };
}

test("the plan's limit mid-task: the same session carries on with the API key", { timeout: 180_000 }, async () => {
  const before = limited.log.credentials.length;
  const { row, events, board } = await run("fallback", limited);
  assert.equal(row.state, "done", JSON.stringify(row));
  const sent = limited.log.credentials.slice(before);
  // The first request went on the plan and was refused; everything after on the API key; never both at once.
  assert.equal(sent[0], "plan");
  assert.ok(sent.slice(1).every((c) => c === "api"), sent.join(","));
  assert.ok(!sent.includes("both"));
  const limits = events.filter((e: any) => e.kind === "plan_limited");
  assert.equal(limits.length, 1);
  assert.equal(limits[0].data.fallback, true);
  const started = events.filter((e: any) => e.kind === "session_started" && e.data.paidBy);
  assert.equal(started[0].data.paidBy, "plan");
  assert.ok(started.slice(1).every((e: any) => e.data.paidBy === "api"));
  // The resumed session is the one the plan started.
  assert.ok(started.slice(1).every((e: any) => e.data.sdkSessionId === started[0].data.sdkSessionId));
  assert.equal(board.spend.billing.plan, "limited");
  assert.ok(board.spend.monthUsd > 0, "the API key's spend is counted");
  // Each session's end names who paid for it: the last ends on the API key, and every one names a credential.
  const ends = events.filter((e: any) => e.kind === "session_result");
  assert.ok(ends.length > 0 && ends.every((e: any) => e.data.paidBy === "plan" || e.data.paidBy === "api"), JSON.stringify(ends.map((e: any) => e.data)));
  assert.equal(ends.filter((e: any) => e.data.role === "worker").at(-1).data.paidBy, "api");
});

test("with room on the plan, it pays for the whole task, past a spent cap", { timeout: 180_000 }, async () => {
  const before = roomy.log.credentials.length;
  // A cap of nothing: the API key could not start this task, the plan can.
  const { row, board, events } = await run("plan", roomy, { monthlyCapUsd: 0 });
  assert.equal(row.state, "done", JSON.stringify(row));
  const sent = roomy.log.credentials.slice(before);
  assert.ok(sent.length > 0 && sent.every((c) => c === "plan"), sent.join(","));
  assert.equal(board.spend.monthUsd, 0);
  assert.ok(board.spend.planMonthUsd > 0);
  assert.ok(board.spend.recent.every((r: any) => r.paidBy === "plan"));
  assert.equal(board.spend.billing.plan, "ready");
  const ends = events.filter((e: any) => e.kind === "session_result");
  assert.ok(ends.length > 0 && ends.every((e: any) => e.data.paidBy === "plan" && !e.data.planLimited), JSON.stringify(ends.map((e: any) => e.data)));
});

test("plan usage: read from a rate_limit_event or the SDK's usage request, kept by the watch, and null for an API key", async () => {
  const t0 = Date.parse("2026-12-08T12:00:00Z");
  const five = { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.23, resetsAt: Math.floor(t0 / 1000) + 3600 } };
  const week = { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "seven_day", utilization: 41, resetsAt: Math.floor(t0 / 1000) + 86_400 } };
  const a = planUsageFromEvent(five, null, t0)!;
  assert.equal(a.fiveHourPct, 23);
  assert.equal(a.sevenDayPct, null);
  assert.equal(a.fiveHourResetsAt, new Date(t0 + 3_600_000).toISOString());
  const b = planUsageFromEvent(week, a, t0)!;
  assert.deepEqual([b.fiveHourPct, b.sevenDayPct], [23, 41], "a percent above 1 is taken as it is; the other window is kept");
  assert.equal(planUsageFromEvent({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "overage", utilization: 0.5 } }, null, t0), null);
  assert.equal(planUsageFromEvent({ type: "assistant" }, null, t0), null);
  assert.equal(planUsageFromEvent({ type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", utilization: "x" } }, null, t0), null);

  const reply = { rate_limits_available: true, rate_limits: { five_hour: { utilization: 20, utilization_precise: 20.4, resets_at: "2026-12-08T15:00:00Z" }, seven_day: { utilization: 55, resets_at: "2026-12-12T00:00:00Z" }, seven_day_opus: null } };
  const c = planUsageFromUsage(reply, t0)!;
  assert.deepEqual([c.fiveHourPct, c.sevenDayPct, c.fiveHourResetsAt], [20.4, 55, "2026-12-08T15:00:00.000Z"]);
  assert.equal(planUsageFromUsage({ rate_limits_available: false, rate_limits: null }, t0), null, "an API key has no plan limits");
  assert.equal(planUsageFromUsage({ rate_limits_available: true, rate_limits: { five_hour: null } }, t0), null);

  // The watch: tells of a change only, asks the SDK at most once a minute, and survives a missing or failing call.
  let now = t0;
  const told: (number | null)[] = [];
  const logs: string[] = [];
  const w = new PlanUsageWatch({ onUsage: (u) => told.push(u.fiveHourPct), now: () => now, log: (s) => logs.push(s) });
  w.message(five);
  w.message(five);
  assert.deepEqual(told, [23]);
  let asked = 0;
  const q = { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => (asked++, reply) };
  await w.ask(q);
  await w.ask(q);
  assert.equal(asked, 1);
  assert.deepEqual(told, [23, 20.4]);
  now += USAGE_ASK_MS;
  await w.ask({ usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => { throw new Error("gone"); } });
  assert.match(logs[0], /usage request failed: gone/);
  now += USAGE_ASK_MS;
  await w.ask({}); // an SDK without the call: nothing happens
  assert.deepEqual(told, [23, 20.4]);
});

test("a bad event or reply never throws or fails a session: out-of-range reset times are dropped, and a wild resetsAt is not waited on", async () => {
  const t0 = Date.parse("2026-12-08T12:00:00Z");
  const ev = (resetsAt: unknown) => ({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.5, resetsAt } });
  for (const bad of [1e13, -1e13, 1e300, Number.MAX_SAFE_INTEGER, Infinity, NaN, "soon", null, Math.floor(t0 / 1000) + 90 * 86_400, Math.floor(t0 / 1000) - 3 * 86_400]) {
    const u = planUsageFromEvent(ev(bad), null, t0);
    assert.equal(u?.fiveHourPct, 50, `the percentage stands for ${String(bad)}`);
    assert.equal(u?.fiveHourResetsAt, null, `the reset time is dropped for ${String(bad)}`);
  }
  assert.equal(planUsageFromEvent(ev(Math.floor(t0 / 1000) + 59 * 86_400), null, t0)?.fiveHourResetsAt, new Date(t0 + 59 * 86_400_000).toISOString());
  for (const bad of ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00Z", "2026-12-08T11:00:00Z".replace("2026-12-08", "2026-10-01"), "garbage"]) {
    const u = planUsageFromUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 10, resets_at: bad } } }, t0);
    assert.equal(u?.fiveHourPct, 10);
    assert.equal(u?.fiveHourResetsAt, null, bad);
  }
  // The watch swallows an event that makes the callback throw, and the session's own 1e13 limit gives the hour's wait.
  const logs: string[] = [];
  const w = new PlanUsageWatch({ onUsage: () => { throw new Error("boom"); }, now: () => t0, log: (s) => logs.push(s) });
  assert.doesNotThrow(() => w.message(ev(1e13)));
  assert.doesNotThrow(() => w.message(undefined));
  assert.doesNotThrow(() => w.message({ type: "rate_limit_event", rate_limit_info: 7 }));
  assert.match(logs[0], /ignored: boom/);
  let now = t0;
  const b = new Billing({ base, apiKey: "key-1", tokenFile: null, now: () => now });
  assert.doesNotThrow(() => b.planLimited(planLimitIn({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1e13 } })!.resetsAt));
  assert.equal(b.state().plan, "none"); // no token saved here: the state is reported without a throw
});

test("the board's spend.plan: null until the runner reports, the values after, a passed window dropped; the app token may not write it", async () => {
  const h = await startHub();
  try {
    assert.equal((await h.app("GET", "/v1/board")).body.spend.plan, null);
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    const week = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal((await h.runner("PUT", "/v1/runner/plan-usage", { fiveHourPct: 23, sevenDayPct: 41, fiveHourResetsAt: soon, sevenDayResetsAt: week, at: "x" })).status, 200);
    const plan = (await h.app("GET", "/v1/board")).body.spend.plan;
    assert.deepEqual([plan.fiveHourPct, plan.sevenDayPct, plan.fiveHourResetsAt, plan.sevenDayResetsAt], [23, 41, soon, week]);
    assert.equal(typeof plan.at, "string");
    assert.equal((await h.runner("PUT", "/v1/runner/plan-usage", { fiveHourPct: null, sevenDayPct: null })).status, 400);
    assert.equal((await h.app("PUT", "/v1/runner/plan-usage", { fiveHourPct: 1 })).status, 403);
    // A body that is not an object is a 400, never a 500; a reset time the app could not read is dropped.
    for (const body of [null, 7, "x", [1]]) assert.equal((await h.runner("PUT", "/v1/runner/plan-usage", body as any)).status, 400, JSON.stringify(body));
    assert.equal((await h.runner("PUT", "/v1/runner/plan-usage", { fiveHourPct: 12, sevenDayPct: 30, fiveHourResetsAt: "+275760-09-13T00:00:00.000Z", sevenDayResetsAt: new Date(Date.now() + 90 * 86_400_000).toISOString() })).status, 200);
    const wild = (await h.app("GET", "/v1/board")).body.spend.plan;
    assert.deepEqual([wild.fiveHourPct, wild.sevenDayPct, wild.fiveHourResetsAt, wild.sevenDayResetsAt], [12, 30, null, null]);
    // A window that has reset no longer says how full it is.
    await h.runner("PUT", "/v1/runner/plan-usage", { fiveHourPct: 90, sevenDayPct: 41, fiveHourResetsAt: new Date(Date.now() - 1000).toISOString(), sevenDayResetsAt: week });
    const after = (await h.app("GET", "/v1/board")).body.spend.plan;
    assert.deepEqual([after.fiveHourPct, after.sevenDayPct], [null, 41]);
    assert.deepEqual((await h.app("GET", "/v1/board")).body.spend.planMonth, { tokens: 0, sessions: 0 });
  } finally {
    await h.stop();
  }
});
