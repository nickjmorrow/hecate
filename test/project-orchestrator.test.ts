// A project's chat is an orchestrator of its own, limited by the hub to that project: every orchestrator route declares the
// project it touches, a scoped token reaches nothing else, the caps count across all orchestrators, the orchestrator that
// started a task steers it, and the quick path never lets a file that runs skip the full verifier.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authFor, revokeScopedOrchestratorToken, scopedOrchestratorToken } from "../src/hub/config.ts";
import { Store } from "../src/hub/db.ts";
import { setStatuses } from "../src/hub/status.ts";
import { BACKLOG_LIMIT, MAX_OPEN, MAX_QUESTIONS, MAX_TURNS_AT_ONCE } from "../src/hub/orchestrator.ts";
import { QUICK_MAX_DIFF_LINES, notPlainSource, quickCheckFor } from "../src/hub/quick.ts";
import { orchestratorPrompt, orchestratorTick, orchestratorToolNames, orchestratorTools, runProjectTurns } from "../src/runner/orchestrator.ts";
import { quietFingerprint, unseenChanges } from "../src/runner/quiet.ts";
import { RUNNER, startHub } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-project-orch-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

type Hub = Awaited<ReturnType<typeof startHub>>;
const yesNo = [
  { label: "Yes", text: "Do it." },
  { label: "No", text: "Don't." },
];

/** A hub with these made-up projects, each with a real folder. */
async function withProjects(name: string, ids: string[], check: string | null = "true", quickEdit = true) {
  const projectsDir = join(scratch, name);
  mkdirSync(projectsDir, { recursive: true });
  // The quick-edit switch is off by default in the product; the quick tests below run with it on, the switch tests with it off.
  const h = await startHub({ projectsDir, quickEdit });
  for (const id of ids) {
    const path = join(projectsDir, id);
    mkdirSync(path, { recursive: true });
    h.store.upsertProject({ id, name: id.toUpperCase(), path, checkCommand: check });
  }
  return h;
}
const brief = (projectId: string, extra: Record<string, unknown> = {}) => ({ projectId, objective: "Fix the thing", acceptance: "true", owns: ["src/"], ...extra });

test("every orchestrator route declares its project, and a scoped token for A gets 404 or 403 on B from every one", async () => {
  const h = await withProjects("table", ["alpha", "beta"]);
  try {
    const orchRoutes = h.routes.filter((r) => r.roles !== "public" && r.roles.includes("orchestrator"));
    assert.ok(orchRoutes.length >= 10, `found ${orchRoutes.length} orchestrator routes`);
    // A new orchestrator route that doesn't say which project it touches fails here, by name.
    for (const r of orchRoutes) assert.equal(r.scoped, true, `${r.method} ${r.path} has the orchestrator role but no scopeOf: declare the project it touches`);
    // B's task, started by B's orchestrator, so the routes named by a task can be tried on it.
    const b = await h.orchOf("beta")("POST", "/v1/orchestrator/tasks", brief("beta"));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    const taskB = b.body.taskId as string;
    const bodyB = { projectId: "beta", objective: "x", acceptance: "true", owns: ["src/"], text: "x", status: "done", why: "x", question: "q", options: yesNo, default: "Yes", change: "x", files: ["src/a.ts"] };
    const asA = h.orchOf("alpha");
    for (const r of orchRoutes) {
      const path = r.path.replace(":id", r.path.includes("/tasks/:id") ? taskB : "beta");
      if (r.path === "/v1/orchestrator/board") continue; // names no project: its handler narrows what it shows (below)
      const hit = await asA(r.method, path, r.method === "GET" ? undefined : bodyB);
      assert.ok(hit.status === 404 || hit.status === 403, `${r.method} ${r.path} as alpha's orchestrator on beta gave ${hit.status}`);
    }
    // A route that names no project is a 404 for a scoped token too, however it is called.
    assert.equal((await asA("GET", "/v1/orchestrator/nothing")).status, 404);
    // Alpha's own project is reachable.
    assert.equal((await asA("GET", "/v1/orchestrator/projects/alpha")).status, 200);
    assert.equal((await asA("GET", "/v1/orchestrator/projects/alpha/record")).status, 200);
    // And the board shows alpha only, with no folders and no word of beta.
    const board = (await asA("GET", "/v1/orchestrator/board")).body;
    assert.deepEqual(board.projects.map((p: any) => p.id), ["alpha"]);
    assert.deepEqual(board.folders, []);
    assert.equal(JSON.stringify(board).includes("beta"), false);
    // The global token still sees both.
    const all = (await h.orch("GET", "/v1/orchestrator/board")).body;
    assert.deepEqual(all.projects.map((p: any) => p.id).sort(), ["alpha", "beta"]);
  } finally {
    await h.stop();
  }
});

test("a scoped token reaches nothing global: other projects' questions, goals, settings, the harness, every app and runner route", async () => {
  const h = await withProjects("global-only", ["alpha", "beta"]);
  try {
    const asA = h.orchOf("alpha");
    const asked = await h.orch("POST", "/v1/orchestrator/ask", { projectId: "beta", question: "Which?", options: yesNo, default: "Yes" });
    assert.equal(asked.status, 200);
    let tried = 0;
    for (const r of h.routes) {
      if (r.roles === "public" || r.roles.includes("orchestrator")) continue;
      const path = r.path.replace(/:\w+/g, "beta");
      const hit = await asA(r.method, path, r.method === "GET" ? undefined : {});
      assert.equal(hit.status, 403, `${r.method} ${r.path} gave ${hit.status} to alpha's orchestrator`);
      tried++;
    }
    assert.ok(tried > 100, `walked ${tried} app and runner routes`);
    // Its questions, its record and its record of beta: not there.
    assert.equal((await asA("POST", "/v1/orchestrator/ask", { projectId: "beta", question: "Which?", options: yesNo, default: "Yes" })).status, 404);
    assert.equal((await asA("GET", "/v1/orchestrator/projects/beta/record")).status, 404);
    const record = (await asA("GET", "/v1/orchestrator/projects/alpha/record")).body;
    assert.deepEqual(record.questions, []);
    // It can't register a folder as a project, nor name one.
    mkdirSync(join(scratch, "global-only", "newfolder"));
    assert.equal((await asA("POST", "/v1/orchestrator/tasks", brief("newfolder"))).status, 404);
    assert.equal(h.store.project("newfolder"), null);
    // A scoped token for a project that doesn't exist reaches nothing either.
    assert.equal((await h.orchOf("ghost")("GET", "/v1/orchestrator/projects/alpha")).status, 404);
  } finally {
    await h.stop();
  }
});

test("the caps count across the global and the project orchestrators", async () => {
  const ids = Array.from({ length: MAX_OPEN + 1 }, (_, i) => `p${i}`);
  const h = await withProjects("caps", ids);
  try {
    // Four tasks from the global orchestrator, four from project orchestrators: eight open, and the ninth is refused to both.
    for (let i = 0; i < MAX_OPEN / 2; i++) assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", brief(ids[i]))).status, 200);
    for (let i = MAX_OPEN / 2; i < MAX_OPEN; i++) assert.equal((await h.orchOf(ids[i])("POST", "/v1/orchestrator/tasks", brief(ids[i]))).status, 200, `task ${i}`);
    const last = ids[MAX_OPEN];
    const refusedScoped = await h.orchOf(last)("POST", "/v1/orchestrator/tasks", brief(last));
    assert.equal(refusedScoped.status, 409);
    assert.match(refusedScoped.body.error, /8 tasks/);
    assert.equal((await h.orch("POST", "/v1/orchestrator/tasks", brief(last))).status, 409);
    // The quick path is the same tasks: the same cap.
    assert.equal((await h.orchOf(last)("POST", "/v1/orchestrator/quick", { projectId: last, change: "Rename x", files: ["src/a.ts"] })).status, 409);
    // The count is made of the tasks' origin, whoever started them.
    const count = (where: string) => (h.store.db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${where}`).get() as { n: number }).n;
    assert.equal(count("origin = 'orchestrator'"), MAX_OPEN);
    assert.equal(count("orch_scope != ''"), MAX_OPEN / 2);
  } finally {
    await h.stop();
  }
  // Questions: three at once across both.
  const q = await withProjects("caps-questions", ["alpha", "beta"]);
  try {
    const ask = (who: (m: string, p: string, b?: unknown) => Promise<{ status: number; body: any }>, id: string) => who("POST", "/v1/orchestrator/ask", { projectId: id, question: `Q ${Math.random()}`, options: yesNo, default: "Yes" });
    assert.equal((await ask(q.orch, "alpha")).status, 200);
    assert.equal((await ask(q.orchOf("alpha"), "alpha")).status, 200);
    assert.equal((await ask(q.orchOf("beta"), "beta")).status, 200);
    assert.equal(MAX_QUESTIONS, 3);
    assert.equal((await ask(q.orchOf("beta"), "beta")).status, 409);
    assert.equal((await ask(q.orch, "beta")).status, 409);
    // Each question carries who asked it, so its answer wakes that orchestrator only.
    const scopes = q.store.db.prepare("SELECT asked_scope AS s FROM inbox WHERE asked_by = 'orchestrator' ORDER BY rowid").all().map((r: any) => r.s);
    assert.deepEqual(scopes, ["", "alpha", "beta"]);
  } finally {
    await q.stop();
  }
  // Waiting for him: five items stop every orchestrator from starting anything.
  const w = await withProjects("caps-backlog", ["alpha", "beta"]);
  try {
    for (let i = 0; i < BACKLOG_LIMIT; i++) w.store.addInbox({ projectId: "alpha", kind: "question", title: `Waiting ${i}`, options: yesNo, defaultLabel: "Yes" } as any);
    assert.equal((await w.orch("POST", "/v1/orchestrator/tasks", brief("alpha"))).status, 409);
    assert.equal((await w.orchOf("beta")("POST", "/v1/orchestrator/tasks", brief("beta"))).status, 409);
  } finally {
    await w.stop();
  }
});

test("at most two orchestrator turns run at once, and a project's turn is held against the global one's budget", async () => {
  const h = await withProjects("turns", ["alpha", "beta", "gamma"]);
  try {
    assert.equal(MAX_TURNS_AT_ONCE, 2);
    const run = (scope: string, running: boolean) => h.runner("PUT", `/v1/orchestrator/run${scope ? `?scope=${scope}` : ""}`, { running });
    assert.equal((await run("", true)).status, 200);
    assert.equal((await run("alpha", true)).status, 200);
    assert.equal((await run("beta", true)).status, 409);
    // Each one's own state is its own.
    assert.deepEqual((await h.app("GET", "/v1/orchestrator/run?scope=alpha")).body, { running: true, stopRequested: false });
    assert.equal((await h.app("GET", "/v1/orchestrator/run?scope=beta")).body.running, false);
    // The other turn's spend is held out of this one's.
    const alone = (await h.runner("GET", "/v1/budget?for=orchestrator&scope=beta")).body;
    await run("alpha", false);
    const free = (await h.runner("GET", "/v1/budget?for=orchestrator&scope=beta")).body;
    assert.ok(alone.remainingUsd <= free.remainingUsd);
    assert.equal((await run("beta", true)).status, 200);
    // A turn can be asked to stop by scope; a runner restart ends them all.
    assert.equal((await h.app("POST", "/v1/orchestrator/stop?scope=beta")).status, 200);
    assert.equal((await h.runner("POST", "/v1/runner/started", {})).status, 200);
    assert.equal((await h.app("GET", "/v1/orchestrator/run?scope=beta")).body.running, false);
    assert.equal((await h.app("GET", "/v1/orchestrator/run")).body.running, false);
    // A free chat or an unknown project is no scope.
    assert.equal((await h.app("GET", "/v1/orchestrator/run?scope=ghost")).status, 404);
  } finally {
    await h.stop();
  }
});

test("a project's conversation is its own: messages, steps, wake-ups and the turn's reply stay in its scope", async () => {
  const h = await withProjects("scope-state", ["alpha", "beta"]);
  try {
    const one = await h.app("POST", "/v1/chat?scope=alpha", { text: "Rename the button" });
    assert.equal(one.status, 200);
    assert.equal((await h.app("POST", "/v1/chat", { text: "Global hello" })).status, 200);
    assert.equal((await h.app("POST", "/v1/chat?scope=ghost", { text: "x" })).status, 404);
    // Each reads only its own.
    assert.deepEqual((await h.app("GET", "/v1/chat?scope=alpha")).body.map((m: any) => m.text), ["Rename the button"]);
    assert.deepEqual((await h.app("GET", "/v1/chat")).body.map((m: any) => m.text), ["Global hello"]);
    assert.deepEqual((await h.app("GET", "/v1/chat?scope=beta")).body, []);
    // The runner is told which project chats have something waiting.
    assert.deepEqual((await h.runner("GET", "/v1/orchestrator/scopes")).body.scopes, ["alpha"]);
    const pending = (await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body;
    assert.deepEqual(pending.messages.map((m: any) => m.text), ["Rename the button"]);
    assert.deepEqual((await h.runner("GET", "/v1/orchestrator/pending")).body.messages.map((m: any) => m.text), ["Global hello"]);
    // A step it takes lands in its own conversation, after the message.
    assert.equal((await h.orchOf("alpha")("POST", "/v1/orchestrator/tasks", brief("alpha", { requestId: one.body.id }))).status, 200);
    const chat = (await h.app("GET", "/v1/chat?scope=alpha")).body;
    assert.deepEqual(chat.map((m: any) => m.from), ["owner", "step"]);
    assert.equal((await h.app("GET", "/v1/chat")).body.some((m: any) => m.from === "step" && /alpha/i.test(m.text)), false);
    // Its turn ends: its message is handled and its reply is in its conversation; the global message is still waiting.
    await h.runner("POST", "/v1/orchestrator/turn?scope=alpha", { messages: [one.body.id], answers: [], cursor: 0, reply: "Started.", sdkSessionId: "sdk-a" });
    assert.deepEqual((await h.app("GET", "/v1/chat?scope=alpha")).body.filter((m: any) => m.from !== "step").map((m: any) => m.text), ["Rename the button", "Started."]);
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body.messages.length, 0);
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body.sdkSessionId, "sdk-a");
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.sdkSessionId, null);
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.messages.length, 1);
    // A turn can't mark another scope's message handled.
    await h.runner("POST", "/v1/orchestrator/turn?scope=beta", { messages: [(await h.runner("GET", "/v1/orchestrator/pending")).body.messages[0].id], answers: [], cursor: 0, reply: "", sdkSessionId: null });
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.messages.length, 1);
  } finally {
    await h.stop();
  }
});

test("who steers: the orchestrator that started a task; the global one may stop any orchestrator task; the owner's tasks are his", async () => {
  const h = await withProjects("steer", ["alpha", "beta", "gamma"]);
  try {
    const asA = h.orchOf("alpha");
    const mine = (await asA("POST", "/v1/orchestrator/tasks", brief("alpha"))).body.taskId as string; // alpha's
    const global = (await h.orch("POST", "/v1/orchestrator/tasks", brief("beta"))).body.taskId as string; // the global one's, in beta
    const owner = h.store.addTask({ projectId: "gamma", brief: "His own" });
    // Tagged with who started it.
    const tag = (id: string) => (h.store.db.prepare("SELECT origin, orch_scope AS s FROM tasks WHERE id = ?").get(id) as any);
    assert.deepEqual({ ...tag(mine) }, { origin: "orchestrator", s: "alpha" });
    assert.deepEqual({ ...tag(global) }, { origin: "orchestrator", s: "" });
    // The global one can't message a project orchestrator's task.
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/alpha/messages", { taskId: mine, text: "hi" })).status, 403);
    // A project orchestrator can't steer the global one's task, even in its own project.
    assert.equal((await h.orchOf("beta")("POST", `/v1/orchestrator/tasks/${global}/stop`, {})).status, 403);
    assert.equal((await h.orchOf("beta")("POST", "/v1/orchestrator/projects/beta/messages", { taskId: global, text: "hi" })).status, 403);
    // Nor an owner's task; the global one can't either (only he can).
    assert.equal((await h.orch("POST", `/v1/orchestrator/tasks/${owner.id}/stop`, {})).status, 403);
    assert.equal((await h.orchOf("gamma")("POST", `/v1/orchestrator/tasks/${owner.id}/stop`, {})).status, 403);
    assert.equal((await h.orchOf("gamma")("POST", `/v1/orchestrator/tasks/${owner.id}/retry`, {})).status, 403);
    // The global one may stop any orchestrator task, a project orchestrator's too; but not retry it.
    assert.equal((await h.orch("POST", `/v1/orchestrator/tasks/${mine}/stop`, {})).status, 200);
    assert.equal(h.store.taskEnded(mine), true);
    assert.equal((await h.orch("POST", `/v1/orchestrator/tasks/${mine}/retry`, {})).status, 403);
    const retried = await asA("POST", `/v1/orchestrator/tasks/${mine}/retry`, {});
    assert.equal(retried.status, 200);
    assert.equal(tag(retried.body.taskId).s, "alpha");
    // The owner overrides both: his stop route stops either one's task.
    assert.equal((await h.app("POST", `/v1/tasks/${global}/stop`, {})).status, 200);
  } finally {
    await h.stop();
  }
});

test("the main orchestrator stopping a project orchestrator's task is written in both conversations", async () => {
  const h = await withProjects("steer-log", ["alpha"]);
  try {
    const t = (await h.orchOf("alpha")("POST", "/v1/orchestrator/tasks", brief("alpha"))).body.taskId as string;
    assert.equal((await h.orch("POST", `/v1/orchestrator/tasks/${t}/stop`, {})).status, 200);
    const text = async (q: string) => (await h.app("GET", `/v1/chat${q}`)).body.map((m: any) => m.text).join("|");
    assert.match(await text("?scope=alpha"), /main orchestrator stopped/i);
    assert.match(await text(""), /Stopped the task/);
  } finally {
    await h.stop();
  }
});

test("the scope columns migrate once and old rows read as the global orchestrator's", async () => {
  const dir = mkdtempSync(join(scratch, "migrate-"));
  const file = join(dir, "hub.sqlite");
  const s1 = new Store(file);
  // The database as it was before this change: no scope columns anywhere, one old message.
  s1.db.exec("DROP INDEX chat_scope; DROP INDEX chat_delegated_once; DROP INDEX steps_scope; ALTER TABLE chat DROP COLUMN scope; ALTER TABLE steps DROP COLUMN scope; ALTER TABLE tasks DROP COLUMN orch_scope; ALTER TABLE inbox DROP COLUMN asked_scope");
  s1.db.prepare("INSERT INTO chat (id, sender, text, handled) VALUES ('m1', 'owner', 'old message', 0)").run();
  s1.close();
  const s2 = new Store(file); // opened again: the migration runs over its own work
  const s3cols = (t: string) => (s2.db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((c) => c.name);
  for (const [t, c] of [["chat", "scope"], ["steps", "scope"], ["tasks", "orch_scope"], ["inbox", "asked_scope"]]) assert.equal(s3cols(t).filter((n) => n === c).length, 1, `${t}.${c}`);
  assert.equal((s2.db.prepare("SELECT scope FROM chat WHERE id = 'm1'").get() as any).scope, "");
  s2.close();
  new Store(file).close();
});

// ---- The quick path ----

/** A project folder holding these files, and a quick task naming `file`, as the hub keeps it. */
function quickTask(h: Hub, id: string, file: string, files: Record<string, string> = {}, mode?: (path: string) => void) {
  const path = join(scratch, "quick", id);
  for (const [f, text] of Object.entries({ [file]: "x\n", "src/a.ts": "x\n", ...files })) {
    mkdirSync(join(path, f, ".."), { recursive: true });
    writeFileSync(join(path, f), text);
  }
  mode?.(path);
  h.store.upsertProject({ id, name: id, path, checkCommand: "node scripts/lint.mjs" });
  const spec = { objective: "Edit one file", acceptance: "true", owns: [file], outOfScope: [], budgetUsd: 0.5, quick: true as const };
  return h.store.addTask({ projectId: id, brief: "Edit one file", spec, model: "haiku" });
}

test("quick_edit: one or two literal files, a Haiku worker and a $0.50 budget, tagged with who started it", async () => {
  const h = await withProjects("quick-route", ["alpha", "beta"]);
  try {
    mkdirSync(join(scratch, "quick-route", "alpha", "src"), { recursive: true });
    const q = (b: object, who = h.orchOf("alpha")) => who("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Rename x to y", files: ["src/a.ts"], ...b });
    assert.equal((await q({ files: [] })).status, 400);
    assert.equal((await q({ files: ["a.ts", "b.ts", "c.ts"] })).status, 400);
    assert.equal((await q({ files: ["src/"] })).status, 400);
    assert.equal((await q({ files: ["src/*.ts"] })).status, 400);
    assert.equal((await q({ files: ["../outside.ts"] })).status, 400);
    assert.equal((await q({ files: ["/etc/passwd"] })).status, 400);
    assert.equal((await q({ change: "" })).status, 400);
    assert.equal((await q({}, h.orchOf("beta"))).status, 404); // beta's orchestrator can't start a quick edit in alpha
    const ok = await q({ files: ["src/a.ts", "src/b.ts"] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const t = h.store.task(ok.body.taskId)!;
    assert.equal(t.model, "haiku");
    assert.equal(t.spec!.quick, true);
    assert.equal(t.spec!.budgetUsd, 0.5);
    assert.deepEqual(t.spec!.owns, ["src/a.ts", "src/b.ts"]);
    assert.equal((h.store.db.prepare("SELECT orch_scope AS s FROM tasks WHERE id = ?").get(t.id) as any).s, "alpha");
    // A second one while the first is open: the project's one-open-task rule holds.
    assert.equal((await q({})).status, 409);
    // Timing starts at the task's creation.
    assert.ok(h.store.phases([t.id]).some((p) => p.name === "task_created"));
  } finally {
    await h.stop();
  }
});

test("quick_edit refuses a file that runs, at the request and again at the diff", async () => {
  const h = await withProjects("quick-refuse", ["alpha"]);
  try {
    for (const file of ["package.json", ".github/workflows/ci.yml", "CLAUDE.md", ".env"]) {
      const r = await h.orchOf("alpha")("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Edit it", files: [file] });
      assert.equal(r.status, 400, `${file} gave ${r.status}`);
    }
  } finally {
    await h.stop();
  }
});

/** One file per category of what runs or what agents and git obey: each must send a quick edit to the full verifier. */
const CATEGORIES: [string, string, Record<string, string>?, ((root: string) => void)?][] = [
  ["a script the recipe or check names", "scripts/lint.mjs"],
  ["an executable file", "tools/run", {}, (root) => chmodSync(join(root, "tools/run"), 0o755)],
  ["a shell script", "scripts/deploy.sh", {}, (root) => chmodSync(join(root, "scripts/deploy.sh"), 0o755)],
  ["a git hook manager", ".husky/pre-commit"],
  ["a git hooks folder", ".githooks/pre-push"],
  ["lefthook settings", "lefthook.yml"],
  ["a CI workflow", ".github/workflows/ci.yml"],
  ["another CI file", ".gitlab-ci.yml"],
  ["build settings: tsconfig", "tsconfig.json"],
  ["build settings: bundler config", "vite.config.ts"],
  ["build settings: Makefile", "Makefile"],
  ["build settings: Package.swift", "Package.swift"],
  ["a package manifest", "package.json"],
  ["a package manifest in a folder", "app/package.json"],
  ["an npm lockfile", "package-lock.json"],
  ["another lockfile", "yarn.lock"],
  ["Python dependencies", "requirements.txt"],
  ["npm settings", ".npmrc"],
  ["tool versions", ".nvmrc"],
  ["git's own folder", ".git/hooks/pre-commit"],
  ["git config", ".git/config"],
  ["a nested git folder", "vendor/x/.git/config"],
  ["Claude Code settings", ".claude/settings.json"],
  ["Claude Code hooks", ".claude/hooks/block.sh"],
  ["CLAUDE.md", "CLAUDE.md"],
  ["a nested CLAUDE.md", "docs/CLAUDE.md"],
  ["AGENTS.md", "AGENTS.md"],
  ["an env file", ".env"],
  ["an env file with a suffix", ".env.production"],
  ["a key file", "keys/deploy.pem"],
  ["an ssh key", "id_ed25519"],
  ["Hecate's own folder", ".hecate/state.json"],
  ["a test the check runs", "src/a.test.ts"],
  ["a symlink", "link.ts", {}, (root) => symlinkSync("src/a.ts", join(root, "link.ts"))],
];

test("every category of file that runs, or that agents and git obey, sends a quick edit to the full verifier", async () => {
  const h = await withProjects("quick-fall", ["seed"]);
  try {
    let n = 0;
    for (const [what, file, files, mode] of CATEGORIES) {
      const id = `q${n++}`;
      // A symlink and a link target are made after the folder's files.
      const task = quickTask(h, id, file === "link.ts" ? "src/a.ts" : file, files ?? {}, mode);
      const spec = file === "link.ts" ? { ...task.spec!, owns: ["link.ts"] } : task.spec!;
      const t = file === "link.ts" ? { ...task, spec } : task;
      const r = quickCheckFor(h.store, t, [file], 2, [], true);
      assert.equal(r.light, false, `${what} (${file}) was let through: ${r.reason}`);
      // Refused for what the file is, not for some other reason.
      assert.match(r.reason, / is /, `${what}: ${r.reason}`);
      // Through the route the runner uses, too.
      const via = await h.runner("POST", `/v1/tasks/${task.id}/quick-path`, { files: [file], changedLines: 2, unseen: [] });
      assert.equal(via.status, 200);
      if (file !== "link.ts") assert.equal(via.body.light, false, `${what} through the route`);
    }
    assert.ok(CATEGORIES.length >= 30);
    // The control: a plain source file is eligible.
    const plain = quickTask(h, "plain", "src/a.ts");
    assert.deepEqual(quickCheckFor(h.store, plain, ["src/a.ts"], 2, [], true), { light: true, reason: "a small diff in the files it was given" });
    const via = await h.runner("POST", `/v1/tasks/${plain.id}/quick-path`, { files: ["src/a.ts"], changedLines: 2, unseen: [] });
    assert.equal(via.body.light, true);
    assert.ok(h.store.phases([plain.id]).some((p) => p.name === "quick_light"));
  } finally {
    await h.stop();
  }
});

/** Files the review named (and a few like them): none may be a quick edit, whatever any list knows about them. */
const NAMED_BY_REVIEW = [
  ".cursor/mcp.json", "prettier.config.js", ".gemini/settings.json", ".codex/config.toml", ".github/copilot-instructions.md", ".cursorrules", ".windsurfrules",
  ".cursor/rules/x", "GEMINI.md", ".gitignore", ".prettierrc.js", ".mocharc.js", "conftest.py", "Taskfile.yml", "flake.nix", "shell.nix", "deno.json", "vitest.setup.ts",
  "setup.py", "__init__.py", "package.json", "tsconfig.json", "CLAUDE.md", "agents.md", "rules/style.mdc", "jest.config.cjs", "eslintrc", "docs/.hidden/x.md", "image.png", "Dockerfile", "run", "src/noext",
];

test("an allowlist, fail closed: every file the review named takes the full verifier; plain source and docs stay quick", async () => {
  const h = await withProjects("quick-allow", ["seed"]);
  try {
    let n = 0;
    for (const file of NAMED_BY_REVIEW) {
      const task = quickTask(h, `a${n++}`, file);
      const r = quickCheckFor(h.store, task, [file], 2, [], true);
      assert.equal(r.light, false, `${file} was let through: ${r.reason}`);
      assert.equal(notPlainSource(file) !== null || r.reason.includes(" is "), true, file);
      const via = await h.runner("POST", `/v1/tasks/${task.id}/quick-path`, { files: [file], changedLines: 2, unseen: [] });
      assert.equal(via.body.light, false, `${file} through the route`);
      assert.ok(h.store.phases([task.id]).some((p) => p.name === "quick_full"), `${file} is noted as the full check`);
    }
    // The request itself is refused for them too.
    for (const file of [".cursorrules", "prettier.config.js", "conftest.py", "GEMINI.md"]) {
      mkdirSync(join(scratch, "quick-allow", "seed"), { recursive: true });
      const r = await h.orchOf("seed")("POST", "/v1/orchestrator/quick", { projectId: "seed", change: "Edit it", files: [file] });
      assert.equal(r.status, 400, file);
    }
    // Plain source and docs stay on the quick path.
    for (const file of ["src/a.ts", "docs/x.md", "lib/util.py", "web/app.css", "src/View.swift", "pkg/mod/__init__.py"]) {
      const task = quickTask(h, `ok${n++}`, file);
      assert.deepEqual(quickCheckFor(h.store, task, [file], 2, [], true), { light: true, reason: "a small diff in the files it was given" }, file);
    }
    // __init__.py is only refused at the project root; a root .json is refused, a nested one is not.
    assert.notEqual(notPlainSource("__init__.py"), null);
    assert.notEqual(notPlainSource("data.json"), null);
    assert.notEqual(notPlainSource("data/x.json"), null, "no data format is quick, at any depth");
  } finally {
    await h.stop();
  }
});

test("a change outside git's view (an ignored file, .git/, a file a check made), or one that could not be read, takes the full verifier", async () => {
  const h = await withProjects("quick-unseen", ["seed"]);
  try {
    const t = quickTask(h, "unseen", "src/a.ts");
    assert.equal(quickCheckFor(h.store, t, ["src/a.ts"], 2, [], true).light, true);
    for (const unseen of [["ignored.log"], [".git/config"], [".git/hooks/pre-commit"], ["build/out.js"], ["node_modules/x/index.js"]]) {
      const r = quickCheckFor(h.store, t, ["src/a.ts"], 2, unseen, true);
      assert.equal(r.light, false, unseen[0]);
      assert.match(r.reason, /outside git's view/);
    }
    assert.equal(quickCheckFor(h.store, t, ["src/a.ts"], 2, null, true).light, false, "unknown is the full verifier");
    // Through the route: a missing or malformed list is unknown.
    assert.equal((await h.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 2 })).body.light, false);
    assert.equal((await h.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 2, unseen: [1] })).body.light, false);
    assert.equal((await h.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 2, unseen: [".git/config"] })).body.light, false);
    assert.equal((await h.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 2, unseen: [] })).body.light, true);
  } finally {
    await h.stop();
  }
});

test("the runner's read of the folder sees ignored files, untracked ones and .git/ (what git status misses)", () => {
  const root = mkdtempSync(join(tmpdir(), "hecate-quiet-"));
  try {
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    mkdirSync(join(root, ".git", "objects"), { recursive: true });
    mkdirSync(join(root, "node_modules", "x"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "one\n");
    writeFileSync(join(root, ".git", "config"), "[core]\n");
    writeFileSync(join(root, ".gitignore"), "ignored.log\nnode_modules\n");
    writeFileSync(join(root, "node_modules", "x", "i.js"), "x\n");
    const before = quietFingerprint(root);
    assert.ok(before);
    // The edit itself (reported by git) is not unseen; an untouched folder has nothing unseen.
    writeFileSync(join(root, "src", "a.ts"), "two two\n");
    assert.deepEqual(unseenChanges(before, quietFingerprint(root), ["src/a.ts"]), []);
    // An ignored file, a file in an ignored folder, .git/config, a new hook, a file a check made: all unseen.
    writeFileSync(join(root, "ignored.log"), "x\n");
    writeFileSync(join(root, "node_modules", "x", "i.js"), "changed here\n");
    writeFileSync(join(root, ".git", "config"), "[core]\nhooksPath = /tmp\n");
    writeFileSync(join(root, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    writeFileSync(join(root, "check-made.txt"), "x\n");
    const after = unseenChanges(before, quietFingerprint(root), ["src/a.ts"])!;
    assert.deepEqual(after, [".git/config", ".git/hooks/pre-commit", "check-made.txt", "ignored.log", "node_modules/x/i.js"]);
    // What a commit moves under .git/ is not a change.
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/x\n");
    writeFileSync(join(root, ".git", "objects", "pack"), "x");
    assert.deepEqual(unseenChanges(before, quietFingerprint(root), ["src/a.ts", ...after]), []);
    // No reading is unknown, which is not "nothing changed".
    assert.equal(unseenChanges(null, quietFingerprint(root), []), null);
    assert.equal(unseenChanges(before, null, []), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a project orchestrator can't set its own project inactive or archived; the main one can with his word, and it can set others", async () => {
  const h = await withProjects("self-rest", ["alpha"]);
  try {
    const o = h.orchOf("alpha");
    const m = (await h.app("POST", "/v1/chat", { text: "put Alpha aside" })).body;
    for (const status of ["inactive", "archived"]) {
      const r = await o("POST", "/v1/orchestrator/projects/alpha/status", { status, why: "quiet", requestId: m.id });
      assert.equal(r.status, 403, status);
    }
    assert.equal((await o("POST", "/v1/orchestrator/projects/alpha/status", { status: "paused", why: "waiting" })).status, 200);
    // The main orchestrator, when his message names the project.
    assert.equal((await h.orch("POST", "/v1/orchestrator/projects/alpha/status", { status: "inactive", why: "he asked", requestId: m.id })).status, 200);
  } finally {
    await h.stop();
  }
});

test("a quick edit that changed a file that runs, or one the check or an ignored file made, is judged by the full verifier end to end", async () => {
  const h = await withProjects("quick-e2e", ["seed"]);
  try {
    for (const [file, unseen] of [[".cursor/mcp.json", []], ["prettier.config.js", []], ["src/a.ts", ["ignored.txt"]], ["src/a.ts", [".git/hooks/post-commit"]]] as [string, string[]][]) {
      const task = quickTask(h, `e${file.length}${unseen.length}${Math.abs(unseen.join("").length)}`, file);
      const r = await h.runner("POST", `/v1/tasks/${task.id}/quick-path`, { files: [file], changedLines: 1, unseen });
      assert.equal(r.body.light, false, `${file} ${unseen}`);
      assert.ok(h.store.phases([task.id]).some((p) => p.name === "quick_full"));
    }
  } finally {
    await h.stop();
  }
});

test("the runner claims its turn slot before it reads the budget, and gives the slot back on every way out", async () => {
  const calls: string[] = [];
  const hub = {
    orchestratorPending: async () => ((calls.push("pending"), { messages: [{ id: "m1", text: "hi", at: "", attachments: [] }], finished: [], answers: [], cursor: 3, sdkSessionId: null, model: "auto" })),
    orchestratorRun: async (on: boolean) => void calls.push(`run:${on}`),
    orchestratorBudget: async () => ((calls.push("budget"), { allowed: false, remainingUsd: 0, reason: "the monthly cap" })),
    orchestratorTurn: async () => void calls.push("turn"),
  };
  const o = { hub, billing: { state: () => ({ plan: "none" }) } } as never;
  assert.equal(await orchestratorTick(o, new AbortController()), true);
  assert.deepEqual(calls, ["pending", "run:true", "budget", "turn", "run:false"]);
  // A refused claim (two turns already run) reads no budget and runs nothing.
  calls.length = 0;
  const refused = { ...hub, orchestratorRun: async (on: boolean) => { calls.push(`run:${on}`); if (on) throw new Error("409 two turns"); } };
  assert.equal(await orchestratorTick({ hub: refused, billing: { state: () => ({ plan: "none" }) } } as never, new AbortController()), false);
  assert.deepEqual(calls, ["pending", "run:true"]);
});

test("every project with something waiting is tried in turn: one whose token can't be made is skipped and never blocks the rest", async () => {
  const ran: string[] = [];
  const logged: string[] = [];
  const got = await runProjectTurns(["alpha", "broken", "beta", "gamma"], async (id) => {
    if (id === "broken") throw new Error("no token");
    if (id === "alpha") return false; // its turn could not start now (no room, nothing to say)
    ran.push(id);
    return true;
  }, (m) => logged.push(m));
  assert.equal(got, true);
  assert.deepEqual(ran, ["beta"], "the first that runs ends the look; the ones before it did not block it");
  assert.match(logged.join("\n"), /broken/);
  // A long project id gets a token too (its file is named by a hash), and is revoked the same way.
  const long = `p${"x".repeat(120)}`;
  const t = scopedOrchestratorToken(long);
  assert.deepEqual(authFor(t), { role: "orchestrator", scope: long });
  revokeScopedOrchestratorToken(long);
  assert.equal(authFor(t), null);
});

test("a folder the runner can't read is unknown, never 'nothing changed'", () => {
  assert.equal(quietFingerprint(join(scratch, "no-such-folder")), null);
});

test("a quick edit also takes the full verifier when the diff is large, leaves its files, or is unknown", async () => {
  const h = await withProjects("quick-size", ["seed"]);
  try {
    const t = quickTask(h, "sized", "src/a.ts");
    assert.equal(quickCheckFor(h.store, t, ["src/a.ts"], QUICK_MAX_DIFF_LINES, [], true).light, true);
    assert.equal(quickCheckFor(h.store, t, ["src/a.ts"], QUICK_MAX_DIFF_LINES + 1, [], true).light, false);
    assert.equal(quickCheckFor(h.store, t, ["src/a.ts"], null, [], true).light, false);
    assert.equal(quickCheckFor(h.store, t, ["src/a.ts", "src/other.ts"], 2, [], true).light, false);
    assert.equal(quickCheckFor(h.store, t, ["src/other.ts"], 2, [], true).light, false);
    assert.equal(quickCheckFor(h.store, t, [], 0, [], true).light, false);
    // A task that was never a quick edit is never eligible, whatever the runner says.
    const plain = h.store.addTask({ projectId: "sized", brief: "Not quick", spec: { objective: "x", acceptance: "true", owns: ["src/a.ts"], outOfScope: [], budgetUsd: null } });
    assert.equal(quickCheckFor(h.store, plain, ["src/a.ts"], 1, [], true).light, false);
    // Only the runner decides to ask; his devices and the orchestrators can't.
    assert.equal((await h.app("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 1, unseen: [] })).status, 403);
    assert.equal((await h.orch("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 1, unseen: [] })).status, 403);
    assert.equal((await h.orchOf("sized")("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 1, unseen: [] })).status, 403);
    assert.equal((await h.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: "src/a.ts" })).status, 400);
  } finally {
    await h.stop();
  }
});

test("a passed quick edit is posted in its project's chat with no second turn; a failed one wakes the orchestrator", async () => {
  const h = await withProjects("quick-post", ["alpha"]);
  try {
    const started = (await h.orchOf("alpha")("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Rename x", files: ["src/a.ts"] })).body.taskId as string;
    await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: started, kind: "task_result", data: { status: "passed", summary: "ok", filesChanged: ["src/a.ts"], outsideOwned: [], checks: [], verdict: { pass: true, reasons: [], checked: [] } } });
    await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: started, kind: "task_done", data: { summary: "Renamed x to y.", commit: "abc1234" } });
    const chat = (await h.app("GET", "/v1/chat?scope=alpha")).body;
    const posted = chat.filter((m: any) => m.from === "orchestrator");
    assert.equal(posted.length, 1);
    assert.match(posted[0].text, /Renamed x to y/);
    assert.match(posted[0].text, /^Quick edit finished\. The worker reports:/, "labelled as the worker's summary, not the orchestrator speaking");
    assert.match(posted[0].text, /src\/a\.ts/);
    assert.ok(h.store.phases([started]).some((p) => p.name === "posted"));
    // The orchestrator isn't woken for it.
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body.finished.length, 0);
    assert.deepEqual((await h.runner("GET", "/v1/orchestrator/scopes")).body.scopes, []);
    // A failed one is.
    const second = (await h.orchOf("alpha")("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Rename y", files: ["src/a.ts"] })).body.taskId as string;
    await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: second, kind: "task_failed", data: { reason: "The check failed." } });
    const woke = (await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body;
    assert.equal(woke.finished.length, 1);
    assert.deepEqual((await h.runner("GET", "/v1/orchestrator/scopes")).body.scopes, ["alpha"]);
    // The timing of a task, joined with the message it came from.
    const timing = (await h.app("GET", `/v1/tasks/${started}/timing`)).body;
    assert.ok(timing.phases.map((p: any) => p.name).includes("task_created"));
    assert.ok(timing.phases.map((p: any) => p.name).includes("posted"));
    assert.equal((await h.runner("POST", `/v1/tasks/${started}/phase`, { name: "worker_start" })).status, 200);
    assert.equal((await h.runner("POST", `/v1/tasks/${started}/phase`, { name: "Bad Name" })).status, 400);
    assert.equal((await h.orch("POST", `/v1/tasks/${started}/phase`, { name: "worker_start" })).status, 403);
  } finally {
    await h.stop();
  }
});

test("archiving a project revokes its orchestrator token and none is issued for it; unarchiving issues a fresh one", async () => {
  const h = await withProjects("archive", ["alpha", "beta"]);
  try {
    // The real token: issued, known to the hub, gone on archive, refused while archived, new after.
    const before = scopedOrchestratorToken("alpha");
    assert.deepEqual(authFor(before), { role: "orchestrator", scope: "alpha" });
    assert.equal(scopedOrchestratorToken("alpha"), before, "kept while the project lives");
    const other = scopedOrchestratorToken("beta");
    assert.equal((await h.orchOf("alpha")("GET", "/v1/orchestrator/projects/alpha")).status, 200);

    setStatuses(h.store, [{ projectId: "alpha", status: "archived" }], "owner", null);
    assert.equal(authFor(before), null, "the hub no longer knows the token");
    assert.equal(existsSync(join(process.env.HECATE_HOME!, "orchestrator-tokens", "alpha")), false, "its file is removed");
    assert.equal(authFor(other)?.scope, "beta", "another project's token is untouched");
    assert.throws(() => scopedOrchestratorToken("alpha", true), /archived/);
    // Through the dispatcher: 401 on every orchestrator route, whatever the route names.
    const orchRoutes = h.routes.filter((r) => r.roles !== "public" && r.roles.includes("orchestrator"));
    for (const r of orchRoutes) {
      const path = r.path.replace(/:\w+/g, "alpha");
      const res = await h.orchOf("alpha")(r.method, path, r.method === "GET" ? undefined : {});
      assert.equal(res.status, 401, `${r.method} ${path}`);
    }
    assert.equal((await h.orchOf("beta")("GET", "/v1/orchestrator/projects/beta")).status, 200, "another project still works");
    assert.equal((await h.runner("GET", "/v1/orchestrator/scopes")).body.scopes.includes("alpha"), false);

    // Unarchived: a fresh token (not the old one).
    setStatuses(h.store, [{ projectId: "alpha", status: "paused" }], "owner", null);
    const fresh = scopedOrchestratorToken("alpha");
    assert.notEqual(fresh, before);
    assert.deepEqual(authFor(fresh), { role: "orchestrator", scope: "alpha" });
    assert.equal(authFor(before), null);
    assert.equal((await h.orchOf("alpha")("GET", "/v1/orchestrator/projects/alpha")).status, 200);
  } finally {
    await h.stop();
  }
});

test("a runner token is not an orchestrator token, and an unknown token reaches nothing", async () => {
  const h = await withProjects("tokens", ["alpha"]);
  try {
    assert.equal((await h.anon("GET", "/v1/orchestrator/projects/alpha")).status, 401);
    assert.equal((await h.runner("GET", "/v1/orchestrator/projects/alpha")).status, 403);
    assert.equal((await h.app("GET", "/v1/orchestrator/projects/alpha")).status, 403);
    assert.equal(RUNNER.length > 0, true);
  } finally {
    await h.stop();
  }
});

test("a quick edit started by the global orchestrator is posted in its own conversation, and the any-project marker can't come from a request", async () => {
  const h = await withProjects("global-quick", ["alpha"]);
  try {
    const started = (await h.orch("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Rename x", files: ["src/a.ts"] })).body.taskId as string;
    await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: started, kind: "task_result", data: { status: "passed", summary: "ok", filesChanged: ["src/a.ts"], outsideOwned: [], checks: [], verdict: { pass: true, reasons: [], checked: [] } } });
    await h.runner("POST", "/v1/events", { projectId: "alpha", taskId: started, kind: "task_done", data: { summary: "Renamed x to y." } });
    const posted = (await h.app("GET", "/v1/chat")).body.filter((m: any) => m.from === "orchestrator" && /Renamed x to y/.test(m.text));
    assert.equal(posted.length, 1, "reported inline, in the global conversation");
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.finished.length, 0, "and no second turn");
    // A body or URL can say "*": it is a project id like any other, and it is not the marker.
    const star = await h.orchOf("alpha")("POST", "/v1/orchestrator/ask", { projectId: "*", question: "Which?", options: yesNo, default: "Yes" });
    assert.equal(star.status, 404);
    assert.equal((await h.orchOf("alpha")("GET", "/v1/orchestrator/projects/*")).status, 404);
  } finally {
    await h.stop();
  }
});

test("a claim that fails in any way is no turn: the runner doesn't start one and waits before asking again", async () => {
  const logs: string[] = [];
  let asked = 0;
  let released = 0;
  const hub: any = {
    orchestratorPending: async () => ({ messages: [{ id: "1", text: "hi" }], finished: [], answers: [] }),
    orchestratorRun: async (on: boolean) => {
      if (!on) {
        released++;
        return;
      }
      asked++;
      throw new Error("hub unreachable"); // the response may be lost after the hub took the slot
    },
  };
  const o: any = { hub, project: { id: "backoff-probe" }, log: (s: string) => logs.push(s) };
  assert.equal(await orchestratorTick(o, new AbortController()), false);
  assert.equal(asked, 1);
  assert.equal(released, 1, "a best-effort release, so a lost response cannot hold the slot for ever");
  assert.equal(await orchestratorTick(o, new AbortController()), false, "backing off");
  assert.equal(asked, 1, "not asked again at once");
});

test("the token list is changed as one step: the lock is released and an entry's removal keeps the others", async () => {
  const { changeTokens } = await import("../src/hub/config.ts");
  const before = scopedOrchestratorToken("atomic-a");
  const other = scopedOrchestratorToken("atomic-b");
  assert.equal(authFor(before)?.scope, "atomic-a");
  changeTokens((all) => all);
  assert.equal(existsSync(join(process.env.HECATE_HOME!, "tokens.json.lock")), false, "the lock is released");
  revokeScopedOrchestratorToken("atomic-a");
  assert.equal(authFor(before), null);
  assert.equal(authFor(other)?.scope, "atomic-b", "the other entry is kept");
});

test("the quick-edit switch is off by default and off means off: no tool, no request, no light check, even for a task inserted as quick", async () => {
  const { DEFAULTS } = await import("../src/hub/config.ts");
  assert.equal(DEFAULTS.quickEdit, false, "off by default");
  const h = await withProjects("switch-off", ["alpha"], "true", false);
  try {
    // The runner is told, by the hub, and offers the tool only on a clear true.
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending")).body.quickEdit, false);
    assert.equal((await h.runner("GET", "/v1/orchestrator/pending?scope=alpha")).body.quickEdit, false);
    assert.equal(orchestratorToolNames(false).some((t) => t.endsWith("quick_edit")), false, "not in the allowed tools");
    assert.equal(orchestratorToolNames(true).some((t) => t.endsWith("quick_edit")), true);
    const registered = (on: boolean) => Object.keys(((orchestratorTools({} as never, null, on) as any).instance as any)._registeredTools ?? {});
    assert.ok(registered(true).includes("quick_edit"), "the server's tool list has it when on");
    assert.equal(registered(false).includes("quick_edit"), false, "the server's tool list does not have it when off");
    assert.ok(registered(false).includes("start_task"));
    assert.doesNotMatch(orchestratorPrompt(undefined, { id: "alpha", name: "Alpha" } as never, false), /quick_edit/, "nor is it in the prompt");
    assert.match(orchestratorPrompt(undefined, { id: "alpha", name: "Alpha" } as never, true), /quick_edit/);
    // The hub refuses the request itself, for either orchestrator.
    assert.equal((await h.orch("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Rename x", files: ["src/a.ts"] })).status, 403);
    assert.equal((await h.orchOf("alpha")("POST", "/v1/orchestrator/quick", { projectId: "alpha", change: "Rename x", files: ["src/a.ts"] })).status, 403);
    // A task flagged quick in the database: a plain .ts edit still gets the full verifier, from the route and from the function.
    const t = quickTask(h, "flagged", "src/a.ts");
    assert.deepEqual(quickCheckFor(h.store, t, ["src/a.ts"], 1, [], false), { light: false, reason: "quick edit is switched off" });
    const via = await h.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 1, unseen: [] });
    assert.equal(via.status, 200);
    assert.equal(via.body.light, false);
    assert.ok(h.store.phases([t.id]).some((p) => p.name === "quick_full"));
    assert.equal(h.store.phases([t.id]).some((p) => p.name === "quick_light"), false, "the light path is not reachable");
  } finally {
    await h.stop();
  }
  const on = await withProjects("switch-on", ["alpha"]);
  try {
    assert.equal((await on.runner("GET", "/v1/orchestrator/pending")).body.quickEdit, true);
    const t = quickTask(on, "flagged-on", "src/a.ts");
    assert.equal((await on.runner("POST", `/v1/tasks/${t.id}/quick-path`, { files: ["src/a.ts"], changedLines: 1, unseen: [] })).body.light, true, "on: unchanged");
  } finally {
    await on.stop();
  }
});
