// Frontend performance benchmark, hub side: seeds a throwaway hub with a heavy, made-up dataset, then times the
// endpoints the app calls for its screens (launch, a project's conversation, a chat, a result page), counts what the
// app would fetch while the runner sits idle and while an agent works, and writes the responses out as fixtures for
// the Swift perf tests (app/UI/Tests/HecateUITests/PerfTests.swift).
//
// Usage: node bench/hub-bench.ts --dir <throwaway folder> [--port 8815] [--runs 30] [--seconds 10]
//
// Everything lives under --dir: HOME and HECATE_HOME point there for the hub it starts (never ~/.hecate or
// ~/.claude), its config.json sets the port, and the hub is stopped by its PID at the end. See bench/BASELINE.md.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

// ---------- arguments and the throwaway home ----------

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1] ?? "");
const dirArg = args.get("dir");
if (!dirArg || !isAbsolute(dirArg)) throw new Error("--dir <absolute path to a throwaway folder> is required");
const DIR = resolve(dirArg);
const PORT = Number(args.get("port") ?? 8815);
const RUNS = Number(args.get("runs") ?? 30);
const SECONDS = Number(args.get("seconds") ?? 10);
if (PORT === 8803) throw new Error("8803 is the real hub's port: pick another (8815 is the default)");
const realHome = homedir();
if (DIR === realHome || resolve(realHome, ".hecate").startsWith(DIR) || resolve(realHome, ".claude").startsWith(DIR)) {
  throw new Error("--dir must not contain the real ~/.hecate or ~/.claude");
}

const HOME = join(DIR, "home");
const HECATE_HOME = join(HOME, ".hecate");
const PROJECTS = join(HOME, "Projects");
const FIXTURES = join(DIR, "fixtures");
const MARK = join(DIR, ".hecate-bench");
// Start clean, but only remove a folder this script made.
if (existsSync(HOME)) {
  if (!existsSync(MARK)) throw new Error(`${HOME} exists and was not made by this bench; pick an empty --dir`);
  rmSync(HOME, { recursive: true, force: true });
}
mkdirSync(HECATE_HOME, { recursive: true, mode: 0o700 });
mkdirSync(FIXTURES, { recursive: true });
writeFileSync(MARK, "made by bench/hub-bench.ts\n");
writeFileSync(join(HECATE_HOME, "config.json"), JSON.stringify({ port: PORT, projectsDir: PROJECTS }, null, 2));

// Tokens are issued in this process, with its env pointed at the throwaway home first.
const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME, HECATE_HOME };
delete childEnv.CLAUDE_CONFIG_DIR;
process.env.HOME = HOME;
process.env.HECATE_HOME = HECATE_HOME;
delete process.env.CLAUDE_CONFIG_DIR;
const { issueToken } = await import("../src/hub/config.ts");
const APP = issueToken("bench-app", "app");
const RUNNER = issueToken("bench-runner", "runner");

// ---------- the dataset (sizes are the point; the words are made up) ----------

const BASE_NAMES = ["Kiln", "Atlas", "Orchard", "Demo", "Abacus", "Forge", "Lantern", "Quill", "Harbor"];
export const SIZES = {
  projects: 20,
  claudeChats: 300,
  kilnChats: 60,
  bigChatMessages: 400,
  kilnEvents: 0, // filled in as seeded
  otherTasksPerProject: 2,
  eventsPerOtherTask: 40,
  diffLines: 3000,
  diffFiles: 200,
  inboxAnswered: 150,
  inboxOpen: 8,
  schedules: 12,
  orchestratorMessages: 60,
  costs: 200,
};
const projects = Array.from({ length: SIZES.projects }, (_, i) => {
  const name = BASE_NAMES[i % BASE_NAMES.length] + (i >= BASE_NAMES.length ? ` ${Math.floor(i / BASE_NAMES.length) + 1}` : "");
  return { id: name.toLowerCase().replace(/\s+/g, "-"), name, path: join(PROJECTS, name.replace(/\s+/g, "-")) };
});
const KILN = projects[0];
const ATLAS = projects[1];

const words = "the parser board check result diff schedule runner verifier task brief model project folder build test file line view store update".split(" ");
const sentence = (n: number, seed: number) => Array.from({ length: n }, (_, i) => words[(seed * 7 + i * 13) % words.length]).join(" ");
const markdown = (seed: number) => `I changed \`${words[seed % words.length]}.ts\` so the **${words[(seed + 3) % words.length]}** reads ${sentence(30, seed)}. See [the notes](https://example.com/${seed}).`;

/** Claude Code transcripts, as the Agent SDK reads them: one jsonl per session in ~/.claude/projects/<cwd slug>/. */
function writeChats(): string {
  const line = (o: object) => JSON.stringify(o) + "\n";
  let big = "";
  let made = 0;
  projects.forEach((p, pi) => {
    mkdirSync(p.path, { recursive: true });
    const folder = join(HOME, ".claude", "projects", p.path.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(folder, { recursive: true });
    const count = pi === 0 ? SIZES.kilnChats : Math.floor((SIZES.claudeChats - SIZES.kilnChats) / (projects.length - 1)) + (pi <= (SIZES.claudeChats - SIZES.kilnChats) % (projects.length - 1) ? 1 : 0);
    for (let c = 0; c < count; c++) {
      const sid = randomUUID();
      const messages = pi === 0 && c === 0 ? SIZES.bigChatMessages : 40;
      let body = "";
      let parent: string | null = null;
      for (let m = 0; m < messages; m++) {
        const uuid = randomUUID();
        const at = new Date(Date.UTC(2026, 10, 1) + made * 3_600_000 + m * 60_000).toISOString();
        const user = m % 2 === 0;
        body += line({
          type: user ? "user" : "assistant",
          cwd: p.path,
          sessionId: sid,
          uuid,
          parentUuid: parent,
          timestamp: at,
          message: user ? { role: "user", content: sentence(20, m + c) } : { role: "assistant", content: [{ type: "text", text: markdown(m + c) }] },
        });
        parent = uuid;
      }
      body += line({ type: "custom-title", customTitle: `${p.name}: ${sentence(4, c)}`, sessionId: sid });
      const f = join(folder, `${sid}.jsonl`);
      writeFileSync(f, body);
      const t = (Date.now() - (made + 1) * 3_600_000) / 1000; // all older than the "recently written" window
      utimesSync(f, t, t);
      if (pi === 0 && c === 0) big = sid;
      made++;
    }
  });
  SIZES.claudeChats = made;
  return big;
}

/** A unified diff of `files` files and `lines` changed lines in all, as the runner posts it. */
function bigDiff(files: number, lines: number) {
  const perFile = Math.floor(lines / files);
  let text = "";
  const list = [];
  for (let f = 0; f < files; f++) {
    const path = `src/${words[f % words.length]}/${words[(f * 3) % words.length]}-${f}.ts`;
    text += `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${f * 10 + 1},${perFile} +${f * 10 + 1},${perFile} @@ export function ${words[f % words.length]}()\n`;
    let added = 0;
    let removed = 0;
    for (let l = 0; l < perFile; l++) {
      const kind = l % 3 === 0 ? "-" : l % 3 === 1 ? "+" : " ";
      if (kind === "+") added++;
      if (kind === "-") removed++;
      text += `${kind}  const ${words[(l + f) % words.length]}${l} = ${words[(l * 5) % words.length]}(${l}, "${sentence(4, l + f)}");\n`;
    }
    list.push({ path, added, removed, outsideOwned: f % 50 === 49 });
  }
  return { base: "0a1b2c3d4e5f", text, truncated: false, files: list };
}

// ---------- the hub ----------

const URL_BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function portFree(): Promise<boolean> {
  return new Promise((ok) => {
    const s = createServer();
    s.once("error", () => ok(false));
    s.listen(PORT, "127.0.0.1", () => s.close(() => ok(true)));
  });
}

async function call(token: string, method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(URL_BASE + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const app = (m: string, p: string, b?: unknown) => call(APP, m, p, b);
const runner = (m: string, p: string, b?: unknown) => call(RUNNER, m, p, b);

let hub = null as ChildProcess | null;
async function startHub() {
  if (!(await portFree())) throw new Error(`port ${PORT} is in use`);
  hub = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "hub", "main.ts")], { env: childEnv, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(URL_BASE + "/v1/health")).ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error("the hub did not start");
}
async function stopHub() {
  if (!hub?.pid) return;
  const exited = new Promise((r) => hub!.once("exit", r));
  process.kill(hub.pid, "SIGTERM");
  await Promise.race([exited, sleep(5000)]);
  if (hub.exitCode === null && hub.signalCode === null) process.kill(hub.pid, "SIGKILL");
}

// ---------- seeding through the hub's own API ----------

let kilnEvents = 0;
const ev = async (projectId: string, taskId: string, kind: string, data: Record<string, unknown> = {}) => {
  if (projectId === KILN.id) kilnEvents++;
  return runner("POST", "/v1/events", { projectId, taskId, kind, data });
};

/** One task from brief to done (or left waiting), with `turns` rounds of words and tool calls. */
async function runTask(p: { id: string }, brief: string, turns: number, opts: { ask?: boolean; leaveOpen?: boolean; diff?: ReturnType<typeof bigDiff> } = {}) {
  const task = await app("POST", `/v1/projects/${p.id}/tasks`, { brief });
  if (p.id === KILN.id) kilnEvents++; // task_queued
  const claimed = (await runner("POST", "/v1/tasks/claim")).task;
  if (claimed?.id !== task.id) throw new Error("claimed a different task than the one just queued");
  if (p.id === KILN.id) kilnEvents++; // task_claimed
  await ev(p.id, task.id, "session_started");
  for (let t = 0; t < turns; t++) {
    await ev(p.id, task.id, "assistant_text", { text: markdown(t) });
    await ev(p.id, task.id, "tool_use", { name: "Bash", summary: `Ran npm test -- ${words[t % words.length]}` });
    await ev(p.id, task.id, "tool_result", { text: `ok ${t} tests\n${sentence(40, t)}`, isError: t % 17 === 5 });
    if (t % 25 === 10) await ev(p.id, task.id, "user_message", { text: sentence(15, t) });
  }
  let answered: string | null = null;
  if (opts.ask) {
    const item = await runner("POST", "/v1/inbox", { projectId: p.id, taskId: task.id, kind: "question", title: `Which ${words[turns % words.length]} should I keep?`, detail: sentence(30, turns), options: [{ label: "Keep it" }, { label: "Drop it" }] });
    if (p.id === KILN.id) kilnEvents++; // inbox_opened
    if (opts.leaveOpen) return task.id;
    await app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Keep it" });
    if (p.id === KILN.id) kilnEvents++; // inbox_answered
    answered = item.id;
  }
  if (opts.leaveOpen) return task.id;
  if (opts.diff) await runner("POST", `/v1/tasks/${task.id}/diff`, opts.diff);
  await ev(p.id, task.id, "verify_started");
  await ev(p.id, task.id, "verdict", { result: "pass", text: "The change does what the brief asked and the check passes." });
  await ev(p.id, task.id, "task_result", {
    verdict: { pass: true, reasons: ["The check passes.", "Nothing outside the owned paths changed."], checked: ["npm test", "the brief's acceptance command"] },
    checks: [{ name: "project check", command: "npm test", ok: true, output: `ok ${turns} tests\n${sentence(60, turns)}` }],
    filesChanged: opts.diff ? opts.diff.files.map((f) => f.path) : ["src/a.ts"],
    outsideOwned: [],
    screenshots: [],
  });
  await ev(p.id, task.id, "task_done", { summary: sentence(12, turns), commit: "3f9c2ab7d1e0" });
  await runner("POST", "/v1/costs", { projectId: p.id, taskId: task.id, role: "worker", usd: 0.12, inputTokens: 20_000, outputTokens: 3_000, model: "claude-sonnet" });
  return answered ? task.id : task.id;
}

async function seed() {
  for (const [i, p] of projects.entries()) await app("PUT", `/v1/projects/${p.id}`, { name: p.name, path: p.path, checkCommand: "npm test", sort: i });
  await runner("POST", "/v1/runner/heartbeat");
  // Kiln: the long conversation (several tasks, 500+ events) ending in the big result.
  let resultTask = "";
  for (let t = 0; t < 5; t++) await runTask(KILN, `Kiln task ${t}: ${sentence(25, t)}`, 34, { ask: true });
  resultTask = await runTask(KILN, `Kiln big change: ${sentence(25, 99)}`, 30, { ask: true, diff: bigDiff(SIZES.diffFiles, SIZES.diffLines) });
  // Every other project: a couple of finished tasks, enough answered questions to fill the answered list, some left open.
  let asked = 6;
  for (const p of projects.slice(1)) {
    for (let t = 0; t < SIZES.otherTasksPerProject; t++) {
      for (let q = 0; q < 3 && asked < SIZES.inboxAnswered; q++, asked++) {
        const item = await runner("POST", "/v1/inbox", { projectId: p.id, kind: "approval", title: `Run ${words[q]} in ${p.name}?`, command: `npm run ${words[q]}`, options: [{ label: "Allow" }, { label: "Deny" }] });
        await app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Allow" });
      }
      await runTask(p, `${p.name} task ${t}: ${sentence(20, t)}`, Math.floor(SIZES.eventsPerOtherTask / 3));
    }
  }
  while (asked < SIZES.inboxAnswered) {
    const p = projects[1 + (asked % (projects.length - 1))];
    const item = await runner("POST", "/v1/inbox", { projectId: p.id, kind: "question", title: `More ${asked}?`, options: [{ label: "Yes" }, { label: "No" }] });
    await app("POST", `/v1/inbox/${item.id}/answer`, { answer: "Yes" });
    asked++;
  }
  // Open questions left waiting in the last few projects (their tasks stay open).
  for (const p of projects.slice(-SIZES.inboxOpen)) await runTask(p, `${p.name} waiting task`, 3, { ask: true, leaveOpen: true });
  for (let s = 0; s < SIZES.schedules; s++) {
    const p = projects[s % projects.length];
    const body = s % 3 === 0 ? { repeat: "hours", everyHours: 6 } : s % 3 === 1 ? { repeat: "daily", at: "09:00" } : { repeat: "weekly", at: "08:30", weekday: 3 };
    await app("POST", "/v1/schedules", { projectId: p.id, brief: `Scheduled ${s}: ${sentence(12, s)}`, ...body });
  }
  for (let m = 0; m < SIZES.orchestratorMessages; m++) await app("POST", "/v1/chat", { text: sentence(25, m) });
  for (let c = 0; c < SIZES.costs; c++) await runner("POST", "/v1/costs", { projectId: projects[c % projects.length].id, role: c % 4 ? "worker" : "verifier", usd: 0.01 * (c % 9), model: c % 2 ? "claude-sonnet" : "claude-opus" });
  await runner("POST", "/v1/runner/heartbeat");
  SIZES.kilnEvents = kilnEvents;
  return resultTask;
}

// ---------- measuring ----------

interface Timing { label: string; path: string; p50: number; p95: number; bytes: number; }
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length - 1) * p))];
const round = (n: number) => Math.round(n * 100) / 100;

async function get(path: string): Promise<{ ms: number; bytes: number; text: string }> {
  const t0 = performance.now();
  const res = await fetch(URL_BASE + path, { headers: { authorization: `Bearer ${APP}` } });
  const text = await res.text();
  const ms = performance.now() - t0;
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${text.slice(0, 200)}`);
  return { ms, bytes: Buffer.byteLength(text), text };
}

async function timeEndpoint(label: string, path: string): Promise<Timing> {
  for (let i = 0; i < 3; i++) await get(path); // warm
  const ms: number[] = [];
  let bytes = 0;
  for (let i = 0; i < RUNS; i++) {
    const r = await get(path);
    ms.push(r.ms);
    bytes = r.bytes;
  }
  return { label, path, p50: round(pct(ms, 0.5)), p95: round(pct(ms, 0.95)), bytes };
}

/** HubStore.refresh() as the app runs it: four reads at once, then schedules, then updates (graph only while shown). */
const REFRESH = ["/v1/board", "/v1/inbox?status=open", "/v1/inbox?status=answered", "/v1/chat"];
async function refreshOnce(): Promise<{ ms: number; bytes: number; requests: number; board: string }> {
  const t0 = performance.now();
  const first = await Promise.all(REFRESH.map(get));
  const s = await get("/v1/schedules");
  const u = await get("/v1/updates?limit=10");
  const all = [...first, s, u];
  return { ms: performance.now() - t0, bytes: all.reduce((n, r) => n + r.bytes, 0), requests: all.length, board: first[0].text };
}

async function timeComposite(label: string, fn: () => Promise<{ ms: number; bytes: number; requests: number }>) {
  for (let i = 0; i < 3; i++) await fn();
  const ms: number[] = [];
  let bytes = 0;
  let requests = 0;
  for (let i = 0; i < RUNS; i++) {
    const r = await fn();
    ms.push(r.ms);
    bytes = r.bytes;
    requests = r.requests;
  }
  return { label, requests, p50: round(pct(ms, 0.5)), p95: round(pct(ms, 0.95)), bytes };
}

/**
 * The app's stream loop, simulated: each `data:` line from /v1/stream runs a full refresh, one after another, and an
 * open project conversation asks for what is new whenever the board's seq moved (ConversationPane's
 * .task(id: board.seq); BENCH_CONVO=latest replays the old behaviour, the whole latest 300 each time). Meanwhile `produce` plays the runner. Counts what the app would do.
 */
const OLD_CONVO = process.env.BENCH_CONVO === "latest";

async function streamScenario(produce: (stop: () => boolean) => Promise<void>) {
  const ac = new AbortController();
  const res = await fetch(URL_BASE + "/v1/stream", { headers: { authorization: `Bearer ${APP}` }, signal: ac.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let pending = 0;
  let notifications = -1; // the first line is the hello
  const waker: { fn: (() => void) | null } = { fn: null };
  const pump = (async () => {
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (chunk.startsWith("data:")) {
            notifications++;
            if (notifications > 0) {
              pending++;
              waker.fn?.();
            }
          }
        }
      }
    } catch {}
  })();
  let refreshes = 0;
  let conversationReads = 0;
  let conversationChanged = 0;
  let convoBytes = 0;
  let kilnLast = (JSON.parse((await get(`/v1/projects/${KILN.id}/events?latest=300`)).text) as { seq: number }[]).at(-1)!.seq;
  let requests = 0;
  let bytes = 0;
  let boardChanged = 0;
  let boardChangedIgnoringClock = 0;
  let lastBoard = (await get("/v1/board")).text;
  let lastSeq = JSON.parse(lastBoard).seq as number;
  let stopped = false;
  const t0 = performance.now();
  const producer = produce(() => stopped).then(() => (stopped = true));
  const consumer = (async () => {
    for (;;) {
      if (pending === 0) {
        if (stopped) return;
        await new Promise<void>((r) => {
          waker.fn = r;
          setTimeout(r, 200);
        });
        waker.fn = null;
        continue;
      }
      pending--;
      const r = await refreshOnce();
      refreshes++;
      requests += r.requests;
      bytes += r.bytes;
      const strip = (s: string) => s.replace(/"at":"[^"]*",/, "").replace(/"lastSeen":"[^"]*"/, "");
      if (r.board !== lastBoard) boardChanged++;
      if (strip(r.board) !== strip(lastBoard)) boardChangedIgnoringClock++;
      lastBoard = r.board;
      const seq = JSON.parse(r.board).seq as number;
      if (seq !== lastSeq) {
        lastSeq = seq;
        // BENCH_CONVO=latest: the app before the fix (the latest 300 again). Default: ConversationFeed, which asks only
        // for what came after the last seq it holds and appends it.
        const c = OLD_CONVO
          ? await get(`/v1/projects/${KILN.id}/events?latest=300`)
          : await get(`/v1/projects/${KILN.id}/events?after=${kilnLast}`);
        conversationReads++;
        requests++;
        bytes += c.bytes;
        convoBytes += c.bytes;
        if (!OLD_CONVO) {
          const fresh = JSON.parse(c.text) as { seq: number }[];
          if (fresh.length) {
            conversationChanged++;
            kilnLast = fresh[fresh.length - 1].seq;
          }
        }
      }
    }
  })();
  await producer;
  const producedFor = (performance.now() - t0) / 1000;
  await consumer;
  const drainedAfter = (performance.now() - t0) / 1000 - producedFor;
  ac.abort();
  await pump;
  return {
    seconds: round(producedFor),
    notifications,
    refreshes,
    conversationReads,
    conversationChanged,
    conversationBytes: convoBytes,
    requests,
    requestsPerSecond: round(requests / producedFor),
    kbPerSecond: round(bytes / 1024 / producedFor),
    boardChanged,
    boardChangedIgnoringClock,
    backlogDrainSeconds: round(drainedAfter),
  };
}

// ---------- run ----------

const t0 = performance.now();
const bigChat = writeChats();
await startHub();
console.error(`hub pid ${hub!.pid} on ${PORT}; seeding…`);
let report: Record<string, unknown> = {};
try {
  const resultTask = await seed();
  console.error(`seeded in ${round((performance.now() - t0) / 1000)} s; measuring…`);
  await sleep(6000); // let the hub's first status sweep (5 s after start) pass
  await runner("POST", "/v1/runner/heartbeat");

  const endpoints: Timing[] = [];
  const add = async (label: string, path: string) => endpoints.push(await timeEndpoint(label, path));
  await add("board", "/v1/board");
  await add("inbox open", "/v1/inbox?status=open");
  await add("inbox answered", "/v1/inbox?status=answered");
  await add("orchestrator chat", "/v1/chat");
  await add("schedules", "/v1/schedules");
  await add("updates", "/v1/updates?limit=10");
  await add("graph", "/v1/graph");
  await add("models", "/v1/models");
  await add("setup", "/v1/setup");
  await add("costs", "/v1/costs");
  await add("workspace", "/v1/workspace");
  await add("Kiln events latest 300", `/v1/projects/${KILN.id}/events?latest=300`);
  await add("Kiln events (all, BoardView)", `/v1/projects/${KILN.id}/events`);
  await add("Kiln Claude Code chats", `/v1/projects/${KILN.id}/chats`);
  await add("one chat (400 messages)", `/v1/projects/${KILN.id}/chats/${bigChat}`);
  await add("result (3000-line diff)", `/v1/tasks/${resultTask}/result`);
  await add("ships", `/v1/tasks/${resultTask}/ships`);

  const composites = [
    await timeComposite("launch / every refresh (HubStore.refresh)", refreshOnce),
    await timeComposite("open a project conversation", async () => {
      const r = await get(`/v1/projects/${KILN.id}/events?latest=300`);
      return { ms: r.ms, bytes: r.bytes, requests: 1 };
    }),
    await timeComposite("open a result page", async () => {
      const s = performance.now();
      const a = await get(`/v1/tasks/${resultTask}/result`);
      const b = await get(`/v1/tasks/${resultTask}/ships`);
      return { ms: performance.now() - s, bytes: a.bytes + b.bytes, requests: 2 };
    }),
  ];

  // Idle runner: it asks for work and for ships every second (POSTs, so the hub notifies), and beats every 10 s.
  const idle = await streamScenario(async (stop) => {
    const end = Date.now() + SECONDS * 1000;
    let n = 0;
    while (Date.now() < end && !stop()) {
      await runner("POST", "/v1/tasks/claim");
      await runner("POST", "/v1/ships/claim", {});
      if (n++ % 10 === 0) await runner("POST", "/v1/runner/heartbeat");
      await sleep(1000);
    }
  });
  // An agent working in Atlas (4 events a second) while Kiln's conversation is open, the idle polls going on as well.
  const atlasTask = (await app("POST", `/v1/projects/${ATLAS.id}/tasks`, { brief: "Atlas busy task" })).id;
  await runner("POST", "/v1/tasks/claim");
  const busy = await streamScenario(async (stop) => {
    const end = Date.now() + SECONDS * 1000;
    let n = 0;
    while (Date.now() < end && !stop()) {
      await runner("POST", "/v1/events", { projectId: ATLAS.id, taskId: atlasTask, kind: n % 2 ? "tool_use" : "assistant_text", data: { text: markdown(n), name: "Bash", summary: "Ran a thing" } });
      if (n % 4 === 0) {
        await runner("POST", "/v1/tasks/claim");
        await runner("POST", "/v1/ships/claim", {});
      }
      n++;
      await sleep(250);
    }
  });

  // Fixtures for the Swift perf tests.
  const dump = async (name: string, path: string) => writeFileSync(join(FIXTURES, name), (await get(path)).text);
  await dump("board.json", "/v1/board");
  await sleep(1100);
  await dump("board-later.json", "/v1/board");
  await dump("inbox-open.json", "/v1/inbox?status=open");
  await dump("inbox-answered.json", "/v1/inbox?status=answered");
  await dump("chat.json", "/v1/chat");
  await dump("schedules.json", "/v1/schedules");
  await dump("events-kiln-300.json", `/v1/projects/${KILN.id}/events?latest=300`);
  await dump("result.json", `/v1/tasks/${resultTask}/result`);
  await dump("ships.json", `/v1/tasks/${resultTask}/ships`);

  report = { port: PORT, runs: RUNS, sizes: SIZES, endpoints, composites, idle, busy, fixtures: FIXTURES };

  // --then: a command run while this hub is still up (bench/run uses it for the Swift perf tests).
  const then = args.get("then");
  if (then) {
    await runner("POST", "/v1/runner/heartbeat");
    const env = { ...process.env, HECATE_PERF_HUB: URL_BASE, HECATE_PERF_TOKEN: APP, HECATE_PERF_FIXTURES: FIXTURES };
    const r = spawnSync("/bin/sh", ["-c", then], { env, stdio: "inherit" });
    (report as any).thenExit = r.status;
  }
} finally {
  await stopHub();
}
const free = await portFree();
(report as any).portFreeAfter = free;
writeFileSync(join(DIR, "results.json"), JSON.stringify(report, null, 2));

// A markdown summary for BASELINE.md.
const kb = (b: number) => (b / 1024).toFixed(1);
const out: string[] = [];
out.push(`Dataset: ${JSON.stringify(SIZES)}`, "");
out.push("| Endpoint | p50 ms | p95 ms | KB |", "|---|---:|---:|---:|");
for (const e of (report as any).endpoints as Timing[]) out.push(`| ${e.label} | ${e.p50} | ${e.p95} | ${kb(e.bytes)} |`);
out.push("", "| Screen (as the app fetches it) | requests | p50 ms | p95 ms | KB |", "|---|---:|---:|---:|---:|");
for (const c of (report as any).composites) out.push(`| ${c.label} | ${c.requests} | ${c.p50} | ${c.p95} | ${kb(c.bytes)} |`);
out.push("", "| Stream scenario | seconds | notifications | refreshes | conversation reads | conversation reads that brought events | conversation bytes | requests/s | KB/s | board changed | board changed (ignoring clock) | backlog drain s |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const [name, s] of [["idle runner", (report as any).idle], ["agent working in another project", (report as any).busy]] as const) {
  out.push(`| ${name} | ${s.seconds} | ${s.notifications} | ${s.refreshes} | ${s.conversationReads} | ${s.conversationChanged} | ${s.conversationBytes} | ${s.requestsPerSecond} | ${s.kbPerSecond} | ${s.boardChanged} | ${s.boardChangedIgnoringClock} | ${s.backlogDrainSeconds} |`);
}
out.push("", `Hub stopped (pid ${(hub as ChildProcess | null)?.pid}); port ${PORT} free: ${free}. Fixtures in ${FIXTURES}.`);
writeFileSync(join(DIR, "results.md"), out.join("\n") + "\n");
console.log(out.join("\n"));
