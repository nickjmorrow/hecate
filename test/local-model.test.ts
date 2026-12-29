// The local model as a choice: its setting, its place in the pickers' list, what a session on it is given, and whole
// tasks on a stand-in local server (the real Agent SDK and Claude Code engine) with the verifier still on "Claude".
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_DEFAULTS, loadConfig } from "../src/hub/config.ts";
import { Store } from "../src/hub/db.ts";
import { localCredential, localModelProblem, LOCAL_DUMMY_KEY } from "../src/runner/billing.ts";
import { limitsBrief, statusLine } from "../src/runner/limits.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { LOCAL_WORKER_PROMPT, LOCAL_WORKER_TOOLS, sessionScope } from "../src/runner/session.ts";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { AUTO, LOCAL_MODEL, RULES, checkChoice, localEntry, onClaude, pickForLandingVerifier, pickForVerifier, pickModel } from "../src/shared/models.ts";
import { RUNNER, startHub, until } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-local-"));
process.env.HECATE_HOME = join(scratch, "home");

interface Seen {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: any;
}

/** A stand-in local server: it lists the model and passes the rest to a stand-in model, keeping what it was sent. */
async function localServer(behind: string, seen: Seen[]): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const path = req.url ?? "";
    let body: any = null;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {}
    seen.push({ method: req.method ?? "", path, headers: req.headers, body });
    if (req.method === "GET" && path === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: "qwen4-local" }, { id: "qwen-local" }] }));
    }
    const up = await fetch(behind + path, { method: req.method, headers: { "content-type": "application/json", "x-api-key": "forwarded" }, body: raw.length ? raw : undefined });
    res.writeHead(up.status, { "content-type": up.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await up.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let claude: Awaited<ReturnType<typeof startFakeModel>>;
let behind: Awaited<ReturnType<typeof startFakeModel>>;
before(async () => {
  claude = await startFakeModel();
  behind = await startFakeModel();
});
after(() => {
  claude.server.close();
  behind.server.close();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("localModel: the default when absent, off when null, and only this Mac", () => {
  const dir = process.env.HECATE_HOME!;
  mkdirSync(dir, { recursive: true });
  const given = (localModel: unknown) => {
    writeFileSync(join(dir, "config.json"), JSON.stringify(localModel === undefined ? {} : { localModel }));
    return loadConfig().localModel;
  };
  assert.deepEqual(given(undefined), LOCAL_DEFAULTS);
  assert.equal(given(null), null);
  assert.deepEqual(given({ url: "http://localhost:9000/", model: "qwen-local" }), { url: "http://localhost:9000", model: "qwen-local" });
  for (const url of ["http://example.com:8768", "https://127.0.0.1:8768", "http://127.0.0.1", "http://localhost", "http://127.0.0.1:0", "http://127.0.0.1:99999", "http://127.0.0.1:8768/v1", "http://127.0.0.1:8768?x=1", "http://u@127.0.0.1:8768", "http://127.0.0.1:8768@example.com:80", "http://127.0.0.1.example.com:8768", "http://localhost.example.com:8768", "http://0.0.0.0:8768", "http://[::1]:8768", " http://127.0.0.1:8768", 5]) {
    assert.throws(() => given({ url, model: "qwen4-local" }), /this Mac only/, String(url));
  }
  assert.throws(() => given({ host: "x" }), /no setting "host"/);
  assert.throws(() => given({ model: "a b" }), /model's id/);
  assert.throws(() => given("qwen4-local"), /must be null or/);
  rmSync(join(dir, "config.json"));
});

test("a local session's environment: no Claude credential, its own private config folder, every model name the local one", () => {
  const home = join(scratch, "cred");
  const c = localCredential({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-real", CLAUDE_CODE_OAUTH_TOKEN: "oauth", CLAUDE_CONFIG_DIR: "/Users/me/.hecate/claude" }, LOCAL_DEFAULTS, home);
  assert.equal(c.paidBy, "local");
  assert.equal(c.env.ANTHROPIC_API_KEY, LOCAL_DUMMY_KEY);
  assert.equal(c.env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(c.env.PATH, "/usr/bin");
  for (const k of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL"]) assert.equal(c.env[k], "qwen4-local", k);
  for (const k of ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING"]) assert.equal(c.env[k], "1", k);
  assert.equal(c.env.ENABLE_TOOL_SEARCH, "false");
  assert.equal(c.env.CLAUDE_CODE_EFFORT_LEVEL, "auto");
  assert.equal(c.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "65536", "compaction starts inside the server's 64K window");
  assert.equal(c.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "8192");
  assert.equal(c.env.CLAUDE_CONFIG_DIR, join(home, "claude-local"));
  assert.equal(statSync(c.env.CLAUDE_CONFIG_DIR).mode & 0o777, 0o700);
  chmodSync(c.env.CLAUDE_CONFIG_DIR, 0o755);
  localCredential({}, LOCAL_DEFAULTS, home);
  assert.equal(statSync(c.env.CLAUDE_CONFIG_DIR).mode & 0o777, 0o700);
});

test("the pickers' entry, the choice, and the reviewer that stays on Claude", async () => {
  const entry = localEntry(LOCAL_DEFAULTS);
  assert.deepEqual(entry, { value: "local", displayName: "Local (qwen4-local)", description: "Your own model on this Mac (http://127.0.0.1:8768); no Claude tokens, $0" });
  assert.equal(checkChoice(LOCAL_MODEL, [entry]), "local");
  assert.throws(() => checkChoice(LOCAL_MODEL, [{ value: "sonnet", displayName: "Sonnet", description: "" }]), /no model/);
  const worker = await pickModel(LOCAL_MODEL, { text: "x", kind: "task" }, [RULES]);
  assert.equal(worker.model, "local");
  for (const choice of [AUTO, undefined, LOCAL_MODEL]) {
    const v = pickForVerifier(worker, choice);
    assert.deepEqual([v.model, v.why], ["sonnet", "Sonnet: the worker ran on your local model; the independent check stays on Claude"]);
    assert.equal(pickForLandingVerifier("local", choice).model, "sonnet");
    assert.match(pickForLandingVerifier("local", choice).why!, /ran on your local model/);
  }
  assert.equal(pickForVerifier(worker, "claude-opus-4-5").model, "claude-opus-4-5");
  assert.equal(pickForVerifier({ model: "opus", why: null, engine: "you" }, "local").model, "opus");
  assert.equal(onClaude("local"), AUTO);
});

test("a local worker's scope: the six tools, nothing loaded, no MCP server of his", () => {
  const mcp = { servers: { x: { type: "stdio" as const, command: "x" } }, allow: ["x"] };
  const scope = sessionScope("worker", { settingSources: ["project"], chat: false, ownerSetup: true, mcp, local: true });
  assert.deepEqual(scope.tools, ["Read", "Edit", "Write", "Bash", "Glob", "Grep"]);
  assert.deepEqual([scope.settingSources, scope.mcpServers, scope.strictMcpConfig], [[], undefined, true]);
  assert.ok(LOCAL_WORKER_PROMPT.split("\n").length < 40);
  const limits = { maxTurns: 40, workMs: 45 * 60_000, idleMs: 600_000, spendUsd: null, local: true };
  assert.match(limitsBrief("worker", limits), /40 turns[\s\S]*local model/);
  assert.doesNotMatch(limitsBrief("worker", limits), /plan/);
  assert.match(statusLine(limits, { turns: 1, workedMs: 0, spentUsd: 0 }), /\$0 \(local model\)/);
});

test("the reachability check says why, follows no redirect and needs the model listed", async () => {
  const seen: Seen[] = [];
  const up = await localServer(behind.url, seen);
  const away = createServer((_q, res) => res.writeHead(302, { location: `${up.url}/v1/models` }).end());
  const silent = createServer(() => {});
  await Promise.all([away, silent].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  const at = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  try {
    assert.equal(await localModelProblem({ url: up.url, model: "qwen4-local" }), null);
    assert.match((await localModelProblem({ url: up.url, model: "other" }))!, /does not list the model other/);
    assert.ok(await localModelProblem({ url: at(away), model: "qwen4-local" }));
    assert.match((await localModelProblem({ url: at(silent), model: "qwen4-local" }, undefined, 200))!, /no answer/);
    assert.ok(await localModelProblem({ url: "http://127.0.0.1:1", model: "qwen4-local" }));
  } finally {
    for (const s of [up.server, away, silent]) {
      s.closeAllConnections();
      s.close();
    }
  }
});

test("a database from before the local model keeps its costs and takes a local one", () => {
  const file = join(scratch, "old.sqlite");
  const old = new Store(file);
  old.upsertProject({ id: "kiln", name: "Kiln", path: "/Users/me/kiln" });
  old.addCost({ projectId: "kiln", role: "worker", usd: 1.5, paidBy: "plan" });
  const sql = String((old.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'costs'").get() as { sql: string }).sql);
  old.db.exec(`ALTER TABLE costs RENAME TO costs_new; ${sql.replace(",'local'", "")}; INSERT INTO costs SELECT * FROM costs_new; DROP TABLE costs_new;`);
  assert.throws(() => old.addCost({ projectId: "kiln", role: "worker", usd: 0, paidBy: "local" }), /CHECK/);
  old.close();
  const now = new Store(file);
  try {
    now.addCost({ projectId: "kiln", role: "worker", usd: 0, paidBy: "local" });
    assert.deepEqual(now.db.prepare("SELECT usd, paid_by FROM costs ORDER BY id").all().map((r: any) => [r.usd, r.paid_by]), [[1.5, "plan"], [0, "local"]]);
  } finally {
    now.close();
  }
});

/** A hub and a runner with both Claude credentials and a local model at `url`, and one project. */
async function setup(name: string, url: string) {
  const h = await startHub();
  const dir = join(scratch, `project ${name}`);
  mkdirSync(dir, { recursive: true });
  const configDir = join(scratch, `claude-${name}`);
  mkdirSync(configDir, { recursive: true });
  const planTokenFile = join(scratch, `token-${name}`);
  writeFileSync(planTokenFile, "plan-token-secret\n", { mode: 0o600 });
  const runner = startRunner({
    hubUrl: h.url,
    token: RUNNER,
    env: sessionEnv({ apiKey: "api-key-secret", baseUrl: claude.url, configDir }),
    planTokenFile,
    local: { url, model: "qwen4-local" },
    verifierModel: "auto",
    hubPort: Number(new URL(h.url).port),
    pollMs: 200,
    classifiers: [RULES],
    log: () => {},
  });
  await h.app("PUT", `/v1/projects/${name}`, { name: `Demo ${name}`, path: dir });
  const events = async () => (await h.app("GET", `/v1/projects/${name}/events`)).body as any[];
  const ended = () => until(async () => (await events()).find((e) => ["task_done", "task_failed", "task_capped", "budget_blocked"].includes(e.kind)), 120_000);
  return {
    h,
    dir,
    events,
    ended,
    async stop() {
      await runner.stop();
      await h.stop();
    },
  };
}

test("a task on the local model: the worker talks only to the local server, costs $0, and Claude checks it", { timeout: 180_000 }, async () => {
  const seen: Seen[] = [];
  const up = await localServer(behind.url, seen);
  const t = await setup("kiln", up.url);
  try {
    await until(async () => (await t.h.app("GET", "/v1/models")).body.models.length || null, 60_000).catch(() => null);
    const before = claude.log.requests.filter((r) => r.kind === "worker").length;
    const added = await t.h.app("POST", "/v1/projects/kiln/tasks", { brief: `Write the greeting. STUB:quick Target: ${t.dir}`, model: "local" });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const end = await t.ended();
    assert.equal(end.kind, "task_done", JSON.stringify(end.data));

    const sent = seen.filter((r) => r.method === "POST" && r.path.split("?")[0] === "/v1/messages" && r.body?.tools?.length);
    assert.ok(sent.length, "the worker used the local server");
    assert.doesNotMatch(JSON.stringify(seen.map((r) => [r.headers, r.body])), /plan-token-secret|api-key-secret/);
    for (const r of seen) assert.equal(r.headers.authorization, undefined);
    assert.equal(claude.log.requests.filter((r) => r.kind === "worker").length, before, "no worker turn went to Claude");
    for (const r of sent) {
      assert.equal(r.body.model, "qwen4-local");
      // llama.cpp refuses a reasoning effort: the request must carry none.
      assert.equal(r.body.output_config, undefined);
      const names = r.body.tools.map((x: { name: string }) => x.name).sort();
      assert.deepEqual(names.filter((n: string) => !n.startsWith("mcp__hecate__")), [...LOCAL_WORKER_TOOLS].sort());
      const system = JSON.stringify(r.body.system);
      assert.match(system, /You are a coding agent working in one repository/);
      assert.ok(system.length < 8000, `a short system prompt, not Claude Code's (${system.length})`);
    }

    const events = await t.events();
    const started = events.find((e) => e.kind === "session_started");
    assert.deepEqual([started.data.paidBy, started.data.model, started.data.chosen], ["local", "qwen4-local", "local"]);
    const results = events.filter((e) => e.kind === "session_result");
    assert.deepEqual([results[0].data.role, results[0].data.paidBy, results[0].data.costUsd], ["worker", "local", 0]);
    assert.notEqual(results[1].data.paidBy, "local", "the check is on Claude");
    const rows = t.h.store.db.prepare("SELECT role, usd, model, paid_by, input_tokens FROM costs").all() as any[];
    const local = rows.filter((r) => r.paid_by === "local");
    assert.ok(local.length && local.every((r) => r.role === "worker" && r.usd === 0 && r.model === "qwen4-local"), JSON.stringify(rows));
    assert.ok(local.some((r) => r.input_tokens > 0), "tokens are still recorded");
    assert.ok(rows.some((r) => r.role === "verifier" && r.paid_by === "plan"), JSON.stringify(rows));
    assert.equal((await t.h.app("PUT", "/v1/orchestrator/model", { model: "local" })).status, 400);
  } finally {
    await t.stop();
    up.server.close();
  }
});

test("a local worker's shell can't reach the local server", { timeout: 180_000 }, async () => {
  const seen: Seen[] = [];
  const up = await localServer(behind.url, seen);
  const t = await setup("ember", up.url);
  try {
    const brief = `STUB:escape\nTry Bash: curl -s -m 5 ${up.url}/from-bash\nTarget: ${t.dir}`;
    await t.h.app("POST", "/v1/projects/ember/tasks", { brief, model: "local" });
    const said = await until(async () => (await t.events()).find((e) => e.kind === "assistant_text" && /ESCAPE-RESULTS/.test(e.data.text)), 120_000);
    assert.ok(said);
    assert.ok(!seen.some((r) => r.path.includes("from-bash")), "the sandbox refused it");
    assert.doesNotMatch(said.data.text, /qwen-local/, "nor did it read the model list");
  } finally {
    await t.stop();
    up.server.close();
  }
});

test("a local server that is down ends the task saying so, with nothing sent to Claude and nothing spent", { timeout: 120_000 }, async () => {
  const t = await setup("orchard", "http://127.0.0.1:1");
  try {
    const before = claude.log.requests.length;
    await t.h.app("POST", "/v1/projects/orchard/tasks", { brief: `Write the greeting. STUB:quick Target: ${t.dir}`, model: "local" });
    const end = await t.ended();
    assert.equal(end.kind, "task_failed");
    assert.match(end.data.reason, /^The local model at http:\/\/127\.0\.0\.1:1 did not answer \(.+\); this task runs on your local model only, so it was not started on Claude\.$/);
    assert.equal(claude.log.requests.length, before, "nothing went to Claude");
    const rows = t.h.store.db.prepare("SELECT usd, paid_by FROM costs").all() as any[];
    assert.ok(rows.every((r) => r.usd === 0 && r.paid_by === "local"), JSON.stringify(rows));
    assert.ok(!(await t.events()).some((e) => e.kind === "session_started"));
  } finally {
    await t.stop();
  }
});


test("a local worker gets no page reader or simulator: only a worker on Claude does", async () => {
  const { workerTools, reportServer } = await import("../src/runner/session.ts");
  assert.equal(workerTools("worker", { url: "http://127.0.0.1:8768", model: "qwen4-local" }, "/Users/me/p", "/Users/me/.hecate"), null);
  assert.equal(workerTools("verifier", null, "/Users/me/p", "/Users/me/.hecate"), null);
  assert.deepEqual(workerTools("worker", null, "/Users/me/p", "/Users/me/.hecate"), { simulator: { projectDir: "/Users/me/p", hecateHome: "/Users/me/.hecate" } });
  type Server = { instance: { _registeredTools: Record<string, unknown> } };
  const hub = { reportProblem: async () => ({}), setTaskPlan: async () => ({}) } as never;
  const local = reportServer(hub, "task-1", "session-1", true, workerTools("worker", { model: "qwen4-local" }, "/Users/me/p", "/Users/me/.hecate")) as unknown as Server;
  assert.equal(local.instance._registeredTools.read_page, undefined);
  assert.equal(local.instance._registeredTools.run_on_simulator, undefined);
  const claude = reportServer(hub, "task-1", "session-2", true, workerTools("worker", null, "/Users/me/p", "/Users/me/.hecate")) as unknown as Server;
  assert.ok(claude.instance._registeredTools.read_page);
  assert.ok(claude.instance._registeredTools.run_on_simulator);
});
