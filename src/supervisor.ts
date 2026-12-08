// Runs the hub and runner from a copy of one commit of the checkout (~/.hecate/versions/<sha>), and moves them onto a
// newer commit on its own once nothing is running: no task claimed, no session mid-turn, the orchestrator not in a
// turn (the runner says, over IPC, after it stops taking new work). The new version must come up (the hub answers
// /v1/health and the runner is taken) and then stay up for a while; if it doesn't, the version before it starts again
// and the hub gets a note saying so. The version before is kept on disk until the new one has proven itself. With
// automatic reload off (the app's setting) nothing moves until a restart by hand, as before.
//
// Hecate never builds or installs: a commit whose packages differ from the checkout's node_modules is not loaded, and
// the hub gets a note that it needs a restart by hand. Only forward: a commit that isn't a descendant of the running
// one (another branch, an older commit) is left alone, and said so once. History rewritten under it counts as forward:
// when the running commit is no longer in head's history but one of head's last commits has the same tree, the same
// files are what is running, so the newer commits on top are moved to all the same.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SupervisorOptions {
  /** The checkout watched for new commits. */
  repo: string;
  /** Hecate's home: the copies go in its versions/ folder. */
  home: string;
  port: number;
  /** Extra arguments for the runner (--stub). */
  runnerArgs?: string[];
  /** The runner's token, for asking the hub whether reload is on and posting notes. */
  token: () => string;
  log?: (s: string) => void;
  /** How often the checkout is looked at (default 30 s). */
  pollMs?: number;
  /** How long the hub and the runner get to come up (default 30 s each). */
  upMs?: number;
  /** How long a new version must stay up before it counts as good and the old copy may go (default 60 s). */
  provingMs?: number;
  /** How long after a version fails before it is tried once more (default 10 minutes); a second failure is final. */
  retryMs?: number;
  /** How long a call to the hub gets before it is given up on (default 10 s), so a hung hub can't stall a look. */
  hubTimeoutMs?: number;
  /** Ends this process once both children have stopped (default process.exit). */
  exit?: (code: number) => void;
}

interface State {
  /** The last version that proved itself. */
  good: string | null;
  /** Versions that failed twice: never tried again. */
  bad: string[];
  /** Versions that failed once (a slow start can be bad luck): when, to try once more after retryMs. */
  failed: Record<string, string>;
  /** Versions that can't load on their own (their packages changed): told once. */
  skipped: string[];
}

interface Version {
  sha: string;
  dir: string;
}

const TAIL = 20;
/** How many of head's latest commits are searched for the running commit's tree. */
const TREE_SCAN = 500;
/** How many commits of the running commit's same-files chain (no-op merges) are looked through. */
const SAME_TREE_CHAIN = 50;

export class Supervisor {
  private readonly o: Required<Omit<SupervisorOptions, "runnerArgs">> & { runnerArgs: string[] };
  private hub: ChildProcess | null = null;
  private runner: ChildProcess | null = null;
  private current: Version | null = null;
  /** running: a child ending stops everything (as before). proving / swapping: it means the new version failed. */
  private phaseNow: "starting" | "running" | "proving" | "swapping" | "stopping" = "starting";
  /** Once stopping, always stopping: a reload that is still under way must not put the phase back. */
  private get phase() {
    return this.phaseNow;
  }
  private set phase(p: "starting" | "running" | "proving" | "swapping" | "stopping") {
    if (this.phaseNow !== "stopping") this.phaseNow = p;
  }
  private timer: NodeJS.Timeout | null = null;
  private provingFailed: ((reason: string) => void) | null = null;
  private tail: string[] = [];
  private busyLogged = false;
  private stopping = () => this.phaseNow === "stopping";
  /** "good:head" pairs already told about, so a blocked newest commit is mentioned once per run. */
  private keptTold = new Set<string>();
  /** The head whose refusal was last logged, so a head that won't be moved to is said once, not at every look. */
  private refusedHead: string | null = null;

  constructor(o: SupervisorOptions) {
    this.o = { log: (s) => console.log(s), pollMs: 30_000, upMs: 30_000, provingMs: 60_000, retryMs: 600_000, hubTimeoutMs: 10_000, runnerArgs: [], exit: (c) => process.exit(c), ...o };
  }

  private get versions() {
    return join(this.o.home, "versions");
  }

  private state(): State {
    const f = join(this.versions, "state.json");
    const s = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Partial<State>) : {};
    return { good: s.good ?? null, bad: s.bad ?? [], failed: s.failed ?? {}, skipped: s.skipped ?? [] };
  }

  private save(change: Partial<State>) {
    mkdirSync(this.versions, { recursive: true });
    writeFileSync(join(this.versions, "state.json"), JSON.stringify({ ...this.state(), ...change }, null, 2) + "\n");
  }

  private git(...args: string[]): string | null {
    try {
      return execFileSync("git", ["-C", this.o.repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  }

  /** The checkout's current commit. */
  head(): string | null {
    return this.git("rev-parse", "HEAD");
  }

  private isAfter(older: string, newer: string): boolean {
    return this.git("merge-base", "--is-ancestor", older, newer) !== null;
  }

  /**
   * Whether head is a move forward from the running commit: null when it is, else why not in words. Forward is a
   * descendant, or, when the running commit was rewritten out of history, a head with an ancestor (or itself) whose
   * tree is the running commit's. A strict ancestor of the running commit is never forward.
   */
  private notForward(running: string, head: string): string | null {
    if (this.isAfter(running, head)) return null;
    if (this.isAfter(head, running)) return "head is behind the running version (an older commit)";
    const tree = this.git("rev-parse", `${running}^{tree}`);
    if (!tree) return "the running commit is not in the checkout any more, so its files can't be compared";
    if (this.git("rev-parse", `${head}^{tree}`) === tree) return "head is the running version's files under another commit (history was rewritten), so there is nothing new to load";
    // A running commit that changed nothing (a no-op merge) stands for its parents with the same files: head descending from one
    // of those is ahead. A revert is not that: its parent has other files, so the chain is the running commit alone.
    const chain = [running];
    for (let i = 0; i < chain.length && chain.length < SAME_TREE_CHAIN; i++) {
      const parents = this.git("rev-list", "--parents", "-n", "1", chain[i])?.split(" ").slice(1) ?? [];
      for (const p of parents) if (!chain.includes(p) && this.git("rev-parse", `${p}^{tree}`) === tree) chain.push(p);
    }
    if (chain.slice(1).some((c) => this.isAfter(c, head))) return null;
    // Only commits head has that the running one doesn't: an ancestor they share (a revert back to old files) proves nothing.
    const seen = this.git("rev-list", `--max-count=${TREE_SCAN}`, "--format=%T", head, "--not", running);
    if (seen?.split("\n").some((l) => l === tree)) return null;
    return `head is not a descendant of the running version, and none of its last ${TREE_SCAN} commits has the running files (another branch)`;
  }

  /**
   * A runnable copy of one commit: its files from git, with the checkout's node_modules when the commit's
   * package-lock.json is the checkout's (and, moving on from a running version, that version's too: a lock that
   * changed since means packages nobody has installed). A problem in words when it can't be made.
   */
  prepare(sha: string, from?: string): Version | { problem: string } {
    const dir = join(this.versions, sha);
    if (existsSync(join(dir, ".ready"))) return { sha, dir };
    const lockThen = this.git("show", `${sha}:package-lock.json`);
    const lockNow = existsSync(join(this.o.repo, "package-lock.json")) ? readFileSync(join(this.o.repo, "package-lock.json"), "utf8").trim() : null;
    const lockRunning = from ? this.git("show", `${from}:package-lock.json`) : lockNow;
    if (lockThen !== lockNow || lockThen !== lockRunning || !existsSync(join(this.o.repo, "node_modules"))) {
      return { problem: "Its packages changed, so they need installing in Hecate's folder first; then restart Hecate." };
    }
    const tmp = `${dir}.tmp`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    try {
      execFileSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", this.o.repo, sha, tmp], { stdio: "ignore" });
    } catch {
      rmSync(tmp, { recursive: true, force: true });
      return { problem: "Its files couldn't be copied out of the checkout." };
    }
    symlinkSync(join(this.o.repo, "node_modules"), join(tmp, "node_modules"));
    writeFileSync(join(tmp, ".ready"), sha + "\n");
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
    return { sha, dir };
  }

  /** Keeps the copies of the good version and the one it replaced; the rest go. */
  private prune(keep: string[]) {
    for (const name of readdirSync(this.versions)) {
      if (name === "state.json" || keep.includes(name)) continue;
      rmSync(join(this.versions, name), { recursive: true, force: true });
    }
  }

  private spawnChild(name: string, v: Version, file: string, args: string[], ipc: boolean): ChildProcess {
    const p = spawn(process.execPath, [join(v.dir, file), ...args], {
      cwd: v.dir,
      env: { ...process.env, HECATE_REPO: this.o.repo, HECATE_VERSION: v.sha },
      stdio: ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    });
    const out = (d: Buffer) =>
      d
        .toString()
        .split("\n")
        .filter(Boolean)
        .forEach((l) => {
          this.o.log(`${name} | ${l}`);
          this.tail = [...this.tail, `${name}: ${l}`].slice(-TAIL);
        });
    p.stdout!.on("data", out);
    p.stderr!.on("data", out);
    p.on("exit", (code, signal) => this.exited(name, p, code, signal));
    return p;
  }

  private exited(name: string, p: ChildProcess, code: number | null, signal: string | null) {
    if (p !== this.hub && p !== this.runner) return; // one this supervisor already let go
    const why = `the ${name} stopped (${signal ?? `exit ${code}`})`;
    this.o.log(`${why}`);
    if (this.phase === "proving" && this.provingFailed) return this.provingFailed(why);
    if (this.phase === "running") {
      this.o.log("stopping");
      void this.stop(code ?? 1);
    }
  }

  /** Starts the hub, waits for /v1/health, then the runner, and waits for it to be taken. Null when up, else why not. */
  private async launch(v: Version): Promise<string | null> {
    this.tail = [];
    this.o.log(`starting version ${v.sha.slice(0, 7)}`);
    if (this.stopping()) return "the supervisor is stopping";
    let gone: string | null = null;
    const hub = this.spawnChild("hub", v, "src/hub/main.ts", [], false);
    this.hub = hub;
    hub.once("exit", (c, s) => (gone ??= `the hub stopped as it started (${s ?? `exit ${c}`})`));
    const url = `http://127.0.0.1:${this.o.port}/v1/health`;
    const until = Date.now() + this.o.upMs;
    let up = false;
    while (!up && !gone && Date.now() < until) {
      up = await fetch(url).then((r) => r.ok, () => false);
      if (!up) await sleep(100);
    }
    if (gone) return this.withTail(gone);
    if (!up) return this.withTail("the hub didn't answer");
    if (this.stopping()) return "the supervisor is stopping";
    const runner = this.spawnChild("runner", v, "src/runner/main.ts", this.o.runnerArgs, true);
    this.runner = runner;
    const ready = await new Promise<string | null>((res) => {
      const t = setTimeout(() => res("the runner didn't come up"), this.o.upMs);
      runner.on("message", (m: { ready?: boolean }) => m?.ready && (clearTimeout(t), res(null)));
      runner.once("exit", (c, s) => (clearTimeout(t), res(`the runner stopped as it started (${s ?? `exit ${c}`})`)));
      hub.once("exit", (c, s) => (clearTimeout(t), res(`the hub stopped as the runner started (${s ?? `exit ${c}`})`)));
    });
    if (ready) return this.withTail(ready);
    this.current = v;
    return null;
  }

  /** Why, with the child's error line when it printed one (Node ends a crash with its version, not the error). */
  private withTail(why: string): string {
    const line = [...this.tail].reverse().find((l) => /\b\w*Error\b|error:/i.test(l)) ?? this.tail.at(-1);
    return line ? `${why}; ${line.slice(0, 160)}` : why;
  }

  /** Stops both children (the runner first, so it ends its sessions while the hub can still hear it). */
  private async stopChildren() {
    const end = async (p: ChildProcess | null) => {
      if (!p || p.exitCode !== null || p.signalCode !== null) return;
      const done = new Promise((r) => p.once("exit", r));
      p.kill("SIGTERM");
      const t = setTimeout(() => p.kill("SIGKILL"), 15_000);
      await done;
      clearTimeout(t);
    };
    const [hub, runner] = [this.hub, this.runner];
    this.hub = this.runner = null;
    await end(runner);
    await end(hub);
  }

  /** Asks the runner to hold new work (on) or let it go; with on, the number still mid-turn (Infinity if no answer). */
  private ask(on: boolean): Promise<number> {
    const r = this.runner;
    if (!r?.connected) return Promise.resolve(Infinity);
    return new Promise((res) => {
      const t = setTimeout(() => (r.off("message", h), res(Infinity)), 15_000);
      const h = (m: { busy?: number }) => {
        if (typeof m?.busy !== "number") return;
        clearTimeout(t);
        r.off("message", h);
        res(m.busy);
      };
      r.on("message", h);
      r.send({ drain: on });
    });
  }

  /** A first failure waits retryMs and is tried once more; a second one is final. */
  private markFailed(sha: string) {
    const s = this.state();
    if (s.failed[sha]) {
      const { [sha]: _, ...rest } = s.failed;
      this.save({ bad: [...new Set([...s.bad, sha])], failed: rest });
    } else this.save({ failed: { ...s.failed, [sha]: new Date().toISOString() } });
  }

  private blocked(s: State, sha: string): boolean {
    if (s.bad.includes(sha)) return true;
    const at = s.failed[sha];
    return !!at && Date.now() - Date.parse(at) < this.o.retryMs;
  }

  private async hubCall(method: string, path: string, body?: unknown): Promise<any> {
    const r = await fetch(`http://127.0.0.1:${this.o.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.o.token()}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.o.hubTimeoutMs),
    });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status}`);
    return r.json();
  }

  private note(x: { from: string | null; to: string; outcome: "updated" | "rolled_back" | "needs_restart"; reason?: string }) {
    return this.hubCall("POST", "/v1/updates", x).catch((e) => this.o.log(`could not leave the note: ${e instanceof Error ? e.message : e}`));
  }

  /** Waits out the proving time; null when the version stayed up, else why it didn't. */
  private prove(): Promise<string | null> {
    this.phase = "proving";
    return new Promise((res) => {
      const t = setTimeout(() => ((this.provingFailed = null), res(null)), this.o.provingMs);
      this.provingFailed = (why) => {
        clearTimeout(t);
        this.provingFailed = null;
        res(why);
      };
    });
  }

  /** The version came up and stayed up: it is the good one now; the hub hears what changed since the last good one. */
  private async proven(v: Version, before: string | null) {
    const { [v.sha]: _, ...failed } = this.state().failed; // a retry that worked is no longer a failure
    this.save({ good: v.sha, failed });
    this.prune([v.sha, ...(before && before !== v.sha ? [before] : [])]);
    this.phase = "running";
    if (before && before !== v.sha) await this.note({ from: before, to: v.sha, outcome: "updated" });
  }

  /** Back to `prev` after `failed` didn't come up or stay up. */
  private async rollBack(failed: Version, prev: Version, why: string) {
    if (this.stopping()) return;
    this.o.log(`version ${failed.sha.slice(0, 7)} failed (${why}); going back to ${prev.sha.slice(0, 7)}`);
    this.phase = "swapping";
    await this.stopChildren();
    this.markFailed(failed.sha);
    const again = await this.launch(prev);
    if (again) {
      this.o.log(`the version before failed too (${again}); stopping`);
      return this.stop(1);
    }
    this.phase = "running";
    await this.note({ from: prev.sha, to: failed.sha, outcome: "rolled_back", reason: why });
  }

  /** Starts the checkout's newest commit, or the last good version if that one won't come up. */
  async start() {
    const s = this.state();
    const head = this.head();
    const candidates = [head && !this.blocked(s, head) ? head : null, s.good].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
    let started: Version | null = null;
    let failed: { v: Version; why: string } | null = null;
    for (const sha of candidates) {
      const v = this.prepare(sha);
      if ("problem" in v) {
        this.o.log(`version ${sha.slice(0, 7)} can't load: ${v.problem}`);
        continue;
      }
      const why = await this.launch(v);
      if (!why) {
        started = v;
        break;
      }
      if (this.stopping()) return; // stopped while it came up: that is not the version failing
      this.o.log(`version ${sha.slice(0, 7)} didn't come up: ${why}`);
      failed ??= { v, why };
      await this.stopChildren();
      if (this.stopping()) return;
      this.markFailed(sha);
    }
    if (!started) {
      this.o.log("no version came up; stopping");
      return this.stop(1);
    }
    if (failed) {
      this.phase = "running";
      await this.note({ from: started.sha, to: failed.v.sha, outcome: "rolled_back", reason: failed.why });
    } else {
      // The newest commit was skipped without trying (blocked), so nothing else says why the older version runs.
      const key = `${started.sha}:${head}`;
      if (head && head !== started.sha && started.sha === s.good && this.blocked(s, head) && !this.keptTold.has(key)) {
        this.keptTold.add(key);
        const at = s.failed[head];
        const reason = s.bad.includes(head)
          ? "kept the version before: the newest one failed twice and won't be tried again"
          : `kept the version before: the newest one failed to start at ${at} and will be tried again later`;
        await this.note({ from: started.sha, to: head, outcome: "rolled_back", reason });
      }
      const why = await this.prove();
      if (why && s.good && s.good !== started.sha) {
        const prev = this.prepare(s.good);
        if (!("problem" in prev)) await this.rollBack(started, prev, why);
        else return this.stop(1);
      } else if (why) {
        this.o.log(`stopping: ${why}`);
        return this.stop(1);
      } else await this.proven(started, s.good);
    }
    this.timer = setInterval(() => void this.look(), this.o.pollMs);
  }

  private looking = false;

  /** Every pollMs: a newer commit, reload on, nothing mid-turn → move to it. */
  async look() {
    if (this.looking || this.phase !== "running" || !this.current) return;
    this.looking = true;
    try {
      const head = this.head();
      const s = this.state();
      if (!head || head === this.current.sha || this.blocked(s, head) || s.skipped.includes(head)) return;
      const refused = this.notForward(this.current.sha, head);
      if (refused) {
        if (this.refusedHead !== head) {
          this.refusedHead = head;
          this.o.log(`running ${this.current.sha.slice(0, 7)}; head is ${head.slice(0, 7)} and it won't move: ${refused}`);
        }
        return;
      }
      const on = await this.hubCall("GET", "/v1/updates?limit=1").then((r) => r.autoReload !== false, () => false);
      if (!on) return;
      const next = this.prepare(head, this.current.sha);
      if ("problem" in next) {
        this.save({ skipped: [...s.skipped, head] });
        await this.note({ from: this.current.sha, to: head, outcome: "needs_restart", reason: next.problem });
        return;
      }
      const busy = await this.ask(true);
      if (busy > 0) {
        await this.ask(false);
        if (!this.busyLogged) this.o.log(`version ${head.slice(0, 7)} is waiting: ${busy === Infinity ? "the runner didn't answer" : `${busy} session(s) mid-turn`}`);
        this.busyLogged = true;
        return;
      }
      this.busyLogged = false;
      const prev = this.current;
      this.o.log(`nothing running: moving from ${prev.sha.slice(0, 7)} to ${head.slice(0, 7)}`);
      this.phase = "swapping";
      await this.stopChildren();
      const why = (await this.launch(next)) ?? (await this.prove());
      if (why) await this.rollBack(next, prev, why);
      else await this.proven(next, prev.sha);
    } finally {
      this.looking = false;
    }
  }

  async stop(code = 0) {
    if (this.stopping()) return;
    this.phase = "stopping";
    if (this.timer) clearInterval(this.timer);
    await this.stopChildren();
    this.o.exit(code);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
