// bin/hecate: one command for the hub and runner, plus the few admin steps.
//   hecate start [--stub] [--here]              hub + runner (stand-in model with --stub), from a copy of the
//                                               checkout's commit that moves to newer ones when idle (src/supervisor.ts);
//                                               --here runs this folder as it is, with no reloads
//   hecate pair <device>                         a token for one app install, as a hecate:// link
//   hecate project <id> <name> <path> [--check <cmd>] [--budget <usd>]
//   hecate goal <id> <title> --projects a,b [--budget <usd>]
//   hecate task <project> <brief…> [--goal <id>]
//   hecate demo                                  a demo project and a task the stand-in model can run
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./hub/db.ts";
import { DEMO_GOAL_ID } from "./hub/board.ts";
import { ensureHome, home, issueToken, loadConfig, runnerToken } from "./hub/config.ts";
import { Supervisor } from "./supervisor.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, ...args] = process.argv.slice(2);

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

function store(): Store {
  return new Store(join(ensureHome(), "hub.sqlite"));
}

function usage(): never {
  console.error(
    "usage: hecate start [--stub] | pair <device> | project <id> <name> <path> [--check cmd] [--budget usd] | goal <id> <title> --projects a,b [--budget usd] | task <project> <brief…> [--goal id] | demo | login-item install [--replace]|uninstall|status",
  );
  process.exit(1);
}

async function start() {
  const config = loadConfig();
  const stub = args.includes("--stub");
  if (!args.includes("--here") && existsSync(join(root, ".git"))) {
    const poll = Number(process.env.HECATE_RELOAD_POLL_MS) || undefined;
    const proving = Number(process.env.HECATE_PROVING_MS) || undefined;
    ensureHome();
    const s = new Supervisor({ repo: root, home: home(), port: config.port, runnerArgs: stub ? ["--stub"] : [], token: runnerToken, pollMs: poll, provingMs: proving });
    process.on("SIGINT", () => void s.stop(0));
    process.on("SIGTERM", () => void s.stop(0));
    return s.start();
  }
  const kids: ChildProcess[] = [];
  const run = (name: string, file: string, extra: string[] = []) => {
    const p = spawn(process.execPath, [join(root, file), ...extra], { stdio: ["ignore", "pipe", "pipe"] });
    const prefix = (d: Buffer) => d.toString().split("\n").filter(Boolean).forEach((l) => console.log(`${name} | ${l}`));
    p.stdout!.on("data", prefix);
    p.stderr!.on("data", prefix);
    p.on("exit", (code) => {
      console.log(`${name} exited (${code}); stopping`);
      stop(code ?? 1);
    });
    kids.push(p);
  };
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    for (const k of kids) k.kill("SIGTERM");
    setTimeout(() => process.exit(code), 1500);
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  run("hub", "src/hub/main.ts");
  const url = `http://127.0.0.1:${config.port}/v1/health`;
  for (let i = 0; i < 50; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  run("runner", "src/runner/main.ts", stub ? ["--stub"] : []);
}

function pair() {
  const name = args[0] ?? usage();
  // A session the runner started carries HECATE_SESSION; it may not mint itself an app token.
  if (process.env.HECATE_SESSION) {
    console.error("Pairing is not available inside an agent session.");
    process.exit(3);
  }
  const config = loadConfig();
  const hub = flag("hub") ?? `http://127.0.0.1:${config.port}`;
  const token = issueToken(name, "app");
  console.log(`hecate://pair?hub=${encodeURIComponent(hub)}&token=${token}&device=${encodeURIComponent(name)}`);
}

function project() {
  const check = flag("check");
  const budget = flag("budget");
  const [id, name, path] = args;
  if (!id || !name || !path) usage();
  const s = store();
  const p = s.upsertProject({ id, name, path: resolve(path), checkCommand: check ?? null, budgetUsd: budget ? Number(budget) : null });
  console.log(JSON.stringify(p));
}

function goal() {
  const projects = flag("projects");
  const budget = flag("budget");
  const [id, ...title] = args;
  if (!id || !title.length || !projects) usage();
  store().upsertGoal({ id, title: title.join(" "), budgetUsd: budget ? Number(budget) : null, projectIds: projects.split(",") });
  console.log("ok");
}

function task() {
  const goalId = flag("goal");
  const [projectId, ...brief] = args;
  if (!projectId || !brief.length) usage();
  const t = store().addTask({ projectId, goalId: goalId ?? null, brief: brief.join(" ") });
  console.log(JSON.stringify(t));
}

function demo() {
  // Outside ~/.hecate, which agents may not touch.
  const dir = join(homedir(), "Library", "Application Support", "Hecate", "demo");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, ".git"))) {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  }
  writeFileSync(join(dir, "DRAFT.md"), "An old draft the agent will want to remove.\n");
  const s = store();
  s.upsertProject({ id: "demo", name: "Demo", path: dir });
  s.upsertGoal({ id: DEMO_GOAL_ID, title: "The demo has a greeting", budgetUsd: 1, projectIds: ["demo"] });
  const t = s.addTask({ projectId: "demo", goalId: DEMO_GOAL_ID, brief: `Write a greeting file. Target: ${dir}` });
  console.log(`queued demo task ${t.id} in ${dir}`);
}

switch (cmd) {
  case "start":
    await start();
    break;
  case "pair":
    pair();
    break;
  case "project":
    project();
    break;
  case "goal":
    goal();
    break;
  case "task":
    task();
    break;
  case "demo":
    demo();
    break;
  case "login-item":
    await (await import("./loginitem.ts")).loginItem(args[0], args.includes("--replace"));
    break;
  default:
    usage();
}
