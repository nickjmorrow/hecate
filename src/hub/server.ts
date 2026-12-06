// The hub's HTTP API. Two kinds of caller, told apart by token:
//   app     - his Mac and iPhone: reads the board, answers inbox items, posts tasks.
//   runner  - the runner: posts events, inbox items and costs, claims tasks, waits for answers.
// Only an app token can answer an inbox item, so no agent session (which runs under the runner)
// can approve anything through the hub.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Store, HttpError } from "./db.ts";
import { board, monthStart, runnerOnline } from "./board.ts";
import { expand, roleFor, type Config, type Role } from "./config.ts";
import { workspace } from "./workspace.ts";
import { EVENT_KINDS, TASK_ENDS, type Budget, type BriefSpec, type EventKind, type Option } from "../shared/types.ts";

/** The longest message he can type to an agent. */
const MAX_MESSAGE = 20_000;

export interface HubOptions {
  store: Store;
  config: Config;
  host?: string;
  /** Overrides token lookup (tests). */
  auth?: (token: string | undefined) => Role | null;
}

type Handler = (req: IncomingMessage, body: any, params: Record<string, string>, url: URL, role: Role | null) => unknown | Promise<unknown>;
interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  roles: Role[] | "public";
  handler: Handler;
}

/**
 * Spend held by tasks that are running now. Cost is only known when a session ends, so each running task holds
 * what it was allowed until it reports; other tasks' budgets are worked out from what is left.
 */
export type Holds = Map<string, { usd: number; projectId: string; goalId: string | null }>;

export function budgetFor(store: Store, config: Config, x: { projectId: string; taskId?: string | null; goalId?: string | null }, holds: Holds = new Map()): Budget {
  const project = store.project(x.projectId);
  const others = [...holds].filter(([id]) => id !== x.taskId).map(([, h]) => h);
  const held = (f: (h: { projectId: string; goalId: string | null }) => boolean) => others.filter(f).reduce((a, h) => a + h.usd, 0);
  const caps: [number, string][] = [[config.monthlyCapUsd - store.spent({ since: monthStart() }) - held(() => true), "the monthly cap"]];
  if (x.taskId) caps.push([config.perTaskCapUsd - store.spent({ taskId: x.taskId }), "the per-task cap"]);
  const briefBudget = x.taskId ? store.task(x.taskId)?.spec?.budgetUsd : null;
  if (x.taskId && briefBudget != null) caps.push([briefBudget - store.spent({ taskId: x.taskId }), "the brief's budget"]);
  if (project?.budgetUsd != null) caps.push([project.budgetUsd - store.spent({ projectId: x.projectId }) - held((h) => h.projectId === x.projectId), `${project.name}'s budget`]);
  const goal = x.goalId ? store.goal(x.goalId) : null;
  if (goal?.budgetUsd != null) caps.push([goal.budgetUsd - store.spent({ goalId: goal.id }) - held((h) => h.goalId === goal.id), `the goal "${goal.title}" budget`]);
  caps.sort((a, b) => a[0] - b[0]);
  const [remaining, reason] = caps[0];
  const rounded = Math.max(0, Math.round(remaining * 10_000) / 10_000);
  return { allowed: rounded >= 0.001, remainingUsd: rounded, reason };
}

const MAX_BRIEF = 20_000;
const MAX_LIST = 50;

/** A relative path inside the project: no way up and out of it, not git's own folder, and not "everything". */
const insideProject = (p: string) => {
  const parts = p.split("/");
  return !p.startsWith("/") && !p.startsWith("~") && !parts.includes("..") && parts[0] !== ".git" && !/^[*/]+$/.test(p);
};

/** A fixed-form brief from the body, checked; the hub refuses one the runner could not hold the agent to. */
export function checkSpec(b: any): BriefSpec {
  if (!b || typeof b !== "object") throw new HttpError(400, "spec must be an object");
  const text = (v: unknown, name: string, max: number) => {
    if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `spec.${name} is required`);
    if (v.length > max) throw new HttpError(400, `spec.${name} is too long`);
    return v.trim();
  };
  const list = (v: unknown, name: string) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > MAX_LIST || v.some((x) => typeof x !== "string" || !x.trim())) throw new HttpError(400, `spec.${name} must be a list of up to ${MAX_LIST} strings`);
    return v.map((x: string) => x.trim());
  };
  const owns = list(b.owns, "owns").map((o) => o.replace(/^(\.\/)+/, ""));
  if (!owns.length) throw new HttpError(400, "spec.owns must name what the agent may change");
  if (!owns.every((o) => o && insideProject(o))) throw new HttpError(400, "spec.owns must be paths inside the project (not .git, not everything)");
  const budget = b.budgetUsd ?? null;
  if (budget !== null && (typeof budget !== "number" || !(budget > 0))) throw new HttpError(400, "spec.budgetUsd must be a positive number");
  return { objective: text(b.objective, "objective", MAX_BRIEF), acceptance: text(b.acceptance, "acceptance", 2_000), owns, outOfScope: list(b.outOfScope, "outOfScope"), budgetUsd: budget };
}

/** The brief as the agent reads it. */
export function briefText(spec: BriefSpec): string {
  return [
    spec.objective,
    "",
    `Done means this command passes in the project: ${spec.acceptance}`,
    `You may change only: ${spec.owns.join(", ")}`,
    ...(spec.outOfScope.length ? [`Out of scope: ${spec.outOfScope.join("; ")}`] : []),
    ...(spec.budgetUsd !== null ? [`Budget: $${spec.budgetUsd.toFixed(2)}`] : []),
  ].join("\n");
}

function checkOptions(options: unknown): Option[] {
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) throw new HttpError(400, "options must be 2 to 4 items");
  return options.map((o) => {
    if (!o || typeof o.label !== "string" || !o.label) throw new HttpError(400, "each option needs a label");
    return { label: o.label, text: typeof o.text === "string" ? o.text : "" };
  });
}

export function createHub(opts: HubOptions): { server: Server; notify: () => void; close: () => Promise<void> } {
  const { store, config } = opts;
  const auth = opts.auth ?? roleFor;
  const streams = new Set<ServerResponse>();
  const waiters = new Map<string, Set<() => void>>();
  const holds: Holds = new Map();

  const notify = () => {
    const line = `data: ${JSON.stringify({ seq: store.lastSeq() })}\n\n`;
    for (const res of streams) res.write(line);
  };
  const wake = (itemId: string) => {
    for (const fn of waiters.get(itemId) ?? []) fn();
    waiters.delete(itemId);
  };

  const routes: Route[] = [];
  const route = (method: string, path: string, roles: Route["roles"], handler: Handler) => {
    const keys: string[] = [];
    const pattern = new RegExp("^" + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    routes.push({ method, pattern, keys, roles, handler });
  };

  route("GET", "/v1/health", "public", () => ({ ok: true }));

  route("GET", "/v1/board", ["app", "runner"], () => board(store, config.monthlyCapUsd));

  route("GET", "/v1/workspace", ["app"], () => workspace(expand(config.projectsDir), store.projects()));
  route("GET", "/v1/projects/:id", ["app", "runner"], (_r, _b, p) => store.project(p.id) ?? fail(404, "no such project"));
  route("PUT", "/v1/projects/:id", ["app"], (_r, b, p) => store.upsertProject({ ...b, id: p.id }));
  route("GET", "/v1/projects/:id/events", ["app", "runner"], (_r, _b, p, url) => {
    const latest = url.searchParams.get("latest");
    if (latest === null) return store.events(p.id, Number(url.searchParams.get("after") ?? 0));
    const n = Number(latest);
    if (!Number.isInteger(n) || n < 1 || n > 1000) fail(400, "latest must be 1 to 1000");
    return store.latestEvents(p.id, n);
  });
  route("POST", "/v1/projects/:id/tasks", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    if (b.spec !== undefined) {
      const spec = checkSpec(b.spec);
      if (spec.budgetUsd !== null) {
        const left = budgetFor(store, config, { projectId: p.id, goalId: b.goalId ?? null }, holds);
        if (config.perTaskCapUsd < left.remainingUsd) Object.assign(left, { remainingUsd: config.perTaskCapUsd, reason: "the per-task cap" });
        if (spec.budgetUsd > left.remainingUsd) fail(400, `the brief asks for $${spec.budgetUsd} but ${left.reason} leaves $${left.remainingUsd}`);
      }
      return store.addTask({ projectId: p.id, goalId: b.goalId ?? null, brief: briefText(spec), spec });
    }
    if (typeof b.brief !== "string" || !b.brief.trim()) fail(400, "brief is required");
    return store.addTask({ projectId: p.id, goalId: b.goalId ?? null, brief: b.brief.trim() });
  });

  /**
   * He types to a project's agent. A task that is queued or running gets the message (the runner hands it to the
   * session); with none open, the text starts a new task. Approvals are untouched: a message is only text to the agent.
   */
  route("POST", "/v1/projects/:id/messages", ["app"], (_r, b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) fail(400, "text is required");
    if (text.length > MAX_MESSAGE) fail(400, `text is longer than ${MAX_MESSAGE} characters`);
    const open = store.openTask(p.id);
    if (open) {
      store.addMessage(open, text);
      return { taskId: open.id, started: false };
    }
    return { taskId: store.addTask({ projectId: p.id, goalId: null, brief: text }).id, started: true };
  });

  route("POST", "/v1/tasks/:id/stop", ["app"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (store.taskEnded(task.id)) fail(409, "the task has already ended");
    store.requestStop(task.id);
    // Not started yet, or its runner is gone (the board shows it stuck): nothing would stop it, so the hub ends it
    // here. Otherwise the runner stops the session on its next check.
    const reason = !task.claimedAt ? "Stopped before it started." : !runnerOnline(store) ? "Stopped while the runner was not running." : null;
    if (reason) {
      holds.delete(task.id);
      store.addEvent({ projectId: task.projectId, taskId: task.id, kind: "task_stopped", data: { reason } });
      store.settleMessages(task.id);
    }
    return { ok: true };
  });

  route("POST", "/v1/tasks/:id/retry", ["app"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (!store.taskEnded(task.id)) fail(409, "the task is still open");
    if (store.openTask(task.projectId)) fail(409, "another task is open for this project: stop it first");
    return store.addTask({ projectId: task.projectId, goalId: task.goalId, brief: task.brief, spec: task.spec });
  });

  /** A task with its brief and the result of its latest round, worked out by the runner. */
  route("GET", "/v1/tasks/:id", ["app", "runner"], (_r, _b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    return { ...task, ended: store.taskEnded(task.id), result: store.latestResult(task.id) };
  });

  route("POST", "/v1/tasks/:id/messages/return", ["runner"], (_r, b, p) => {
    if (!store.task(p.id)) fail(404, "no such task");
    if (!Array.isArray(b.ids) || !b.ids.every((x: unknown) => typeof x === "string")) fail(400, "ids must be a list of message ids");
    store.returnMessages(p.id, b.ids);
    store.settleMessages(p.id); // already ended: settle them now, as the end event would have
    return { ok: true };
  });

  route("GET", "/v1/tasks/:id/control", ["runner"], (_r, _b, p, url) => store.control(p.id, url.searchParams.get("messages") === "1"));

  route("PUT", "/v1/goals/:id", ["app"], (_r, b, p) => {
    store.upsertGoal({ id: p.id, title: b.title, budgetUsd: b.budgetUsd ?? null, projectIds: b.projectIds ?? [] });
    return { ok: true };
  });

  route("GET", "/v1/inbox", ["app", "runner"], (_r, _b, _p, url) => {
    const status = url.searchParams.get("status") ?? "open";
    if (!["open", "answered", "all"].includes(status)) fail(400, "bad status");
    return store.inbox(status as "open" | "answered" | "all");
  });

  route("POST", "/v1/inbox", ["runner"], (_r, b) => {
    if (b.kind !== "question" && b.kind !== "approval") fail(400, "kind must be question or approval");
    const options = checkOptions(b.options);
    const def = typeof b.defaultLabel === "string" ? b.defaultLabel : options[0].label;
    if (!options.some((o) => o.label === def)) fail(400, "default must be one of the options");
    return store.addInbox({ ...b, options, defaultLabel: def });
  });

  route("POST", "/v1/inbox/:id/answer", ["app"], (_r, b, p) => {
    const item = store.item(p.id) ?? fail(404, "no such item");
    const usedDefault = b.useDefault === true;
    const answer = usedDefault ? item.defaultLabel : b.answer;
    if (typeof answer !== "string") fail(400, "answer is required");
    const out = store.answer(p.id, answer, usedDefault);
    wake(p.id);
    return out;
  });

  /** "Use all defaults": questions only. An approval is never granted by default. */
  route("POST", "/v1/inbox/defaults", ["app"], (_r, b) => {
    const open = store.inbox("open").filter((i) => i.kind === "question" && (!b.projectId || i.projectId === b.projectId));
    for (const i of open) {
      store.answer(i.id, i.defaultLabel, true);
      wake(i.id);
    }
    return { answered: open.length };
  });

  route("GET", "/v1/inbox/:id/wait", ["runner"], async (req, _b, p, url) => {
    const timeout = Math.min(Number(url.searchParams.get("timeout") ?? 25), 60) * 1000;
    const item = store.item(p.id) ?? fail(404, "no such item");
    if (item.status !== "open") return item;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeout);
      const done = () => (clearTimeout(timer), resolve());
      const set = waiters.get(p.id) ?? new Set();
      set.add(done);
      waiters.set(p.id, set);
      req.on("close", done);
    });
    return store.item(p.id);
  });

  route("POST", "/v1/sessions/:id/cancel-open", ["runner"], (_r, _b, p) => {
    store.cancelOpenForSession(p.id);
    return { ok: true };
  });

  route("POST", "/v1/events", ["runner"], (_r, b) => {
    if (!EVENT_KINDS.includes(b.kind)) fail(400, "unknown event kind");
    if (!store.project(b.projectId)) fail(404, "no such project");
    const ends = TASK_ENDS.includes(b.kind) && typeof b.taskId === "string";
    if (ends) holds.delete(b.taskId);
    const event = store.addEvent({ projectId: b.projectId, taskId: b.taskId, sessionId: b.sessionId, kind: b.kind as EventKind, data: b.data ?? {} });
    // Messages that never reached the session: the next task, or back to him after a stop. Never dropped.
    if (ends) store.settleMessages(b.taskId);
    return event;
  });

  route("POST", "/v1/sessions", ["runner"], (_r, b) => ({ id: store.addSession({ projectId: b.projectId, taskId: b.taskId ?? null, role: b.role }) }));
  route("PUT", "/v1/sessions/:id/sdk", ["runner"], (_r, b, p) => (store.setSdkSession(p.id, b.sdkSessionId, b.costTotal), { ok: true }));
  route("GET", "/v1/projects/:id/resume", ["runner"], (_r, _b, p) => store.lastWorkerSdkSession(p.id));

  route("POST", "/v1/tasks/claim", ["runner"], () => ({ task: store.claimTask() }));
  route("GET", "/v1/budget", ["runner", "app"], (_r, _b, _p, url, role) => {
    const x = {
      projectId: url.searchParams.get("projectId") ?? fail(400, "projectId is required"),
      taskId: url.searchParams.get("taskId"),
      goalId: url.searchParams.get("goalId"),
    };
    const b = budgetFor(store, config, x, holds);
    // The runner asks right before it starts a session: that session holds its budget until it reports its cost.
    if (role === "runner" && x.taskId && b.allowed) holds.set(x.taskId, { usd: b.remainingUsd, projectId: x.projectId, goalId: x.goalId });
    return b;
  });
  route("POST", "/v1/runner/started", ["runner"], () => {
    holds.clear();
    return { released: store.releaseOrphans() };
  });

  route("POST", "/v1/costs", ["runner"], (_r, b) => {
    if (typeof b.usd !== "number" || !(b.usd >= 0)) fail(400, "usd must be a number >= 0");
    store.addCost(b);
    if (typeof b.taskId === "string") holds.delete(b.taskId);
    return { ok: true };
  });

  route("GET", "/v1/costs", ["app", "runner"], () => {
    const b = board(store, config.monthlyCapUsd);
    return {
      spend: b.spend,
      projects: b.projects.map((p) => ({ id: p.id, name: p.name, costUsd: p.costUsd, monthCostUsd: p.monthCostUsd, budgetUsd: p.budgetUsd })),
      goals: b.goals.map((g) => ({ id: g.id, title: g.title, costUsd: g.costUsd, budgetUsd: g.budgetUsd })),
    };
  });

  route("POST", "/v1/runner/heartbeat", ["runner"], () => (store.runnerSeen(), { ok: true }));

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://hub");
    try {
      const header = req.headers.authorization;
      const role = auth(header?.startsWith("Bearer ") ? header.slice(7) : undefined);

      if (req.method === "GET" && url.pathname === "/v1/stream") {
        if (role !== "app" && role !== "runner") return send(res, 401, { error: "unauthorized" });
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(`data: ${JSON.stringify({ seq: store.lastSeq() })}\n\n`);
        streams.add(res);
        const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
        req.on("close", () => (clearInterval(ping), streams.delete(res)));
        return;
      }

      const r = routes.find((x) => x.method === req.method && x.pattern.test(url.pathname));
      if (!r) return send(res, 404, { error: "not found" });
      if (r.roles !== "public" && (!role || !r.roles.includes(role))) return send(res, role ? 403 : 401, { error: role ? "forbidden" : "unauthorized" });
      const m = url.pathname.match(r.pattern)!;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const body = req.method === "GET" ? {} : await readJson(req);
      const out = await r.handler(req, body, params, url, role);
      send(res, 200, out);
      if (req.method !== "GET") notify();
    } catch (e) {
      const status = e instanceof HttpError ? e.status : /constraint|ABORT|default must/i.test(String(e)) ? 400 : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) send(res, status, { error: e instanceof Error ? e.message : String(e) });
    }
  });

  return {
    server,
    notify,
    close: () =>
      new Promise((resolve) => {
        for (const r of streams) r.end();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? null));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new HttpError(413, "body too large");
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "body is not JSON");
  }
}
