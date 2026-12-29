// The simulator tool's runner side: one test iPhone that Hecate owns, for an agent to see its app run. It runs in the
// runner, outside the agent's sandbox (the sandbox can't reach Apple's simulator service), so this file is the guard.
// Only Hecate's own device is ever touched: it is made once, named "Hecate", its id kept in Hecate's home, and every
// simctl call names that id. Each run is whole and leaves nothing behind: shut down, erase (so no project sees
// another's data), boot without a window, install the app, launch it, wait, take a screenshot, shut down. One run at a
// time; none when four simulators are already booted. The app must be a real .app folder inside the task's project,
// judged by its real path, case-folded, with no link anywhere in it. Any error is a refusal, and the device is shut
// down on every way out. The app then runs with the simulator's access to his Mac: he chose that on 2026-12-28.
import { execFile } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { promisify } from "node:util";

export const DEVICE_NAME = "Hecate";
export const MAX_BOOTED = 4;
export const MAX_WAIT_SECONDS = 30;
const MAX_APP_ENTRIES = 20_000;
export const MAX_APP_BYTES = 2 * 1024 ** 3;

export type Exec = (file: string, args: string[], opts?: { timeoutMs?: number }) => Promise<{ stdout: string }>;

const run = promisify(execFile);
const realExec: Exec = async (file, args, opts) => {
  const r = await run(file, args, { timeout: opts?.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" });
  return { stdout: r.stdout };
};

export interface SimulatorDeps {
  exec?: Exec;
  /** Hecate's home, where the device's id is kept. */
  hecateHome: string;
  sleep?: (ms: number) => Promise<void>;
}
export type RunResult = { ok: true; bundleId: string; screenshot: Buffer; device: string } | { ok: false; why: string };

class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

const fold = (p: string) => p.normalize("NFC").toLowerCase();

/**
 * The app's real path, if it is a plain .app folder inside the project with no link anywhere: none on the way to it,
 * none inside it (an iPhone app needs none, and a link's target is judged by the kernel, not by its text: ".." after a
 * link leads somewhere its text doesn't say). Real paths are asked of the kernel (realpathSync.native), never worked
 * out in JavaScript, which loops forever on some pairs of links. Anything else is Refused.
 */
export function judgeApp(projectDir: string, appPath: string): string {
  if (typeof appPath !== "string" || !appPath.trim()) refuse("name the .app folder to run");
  // eslint-disable-next-line no-control-regex
  if (/[^\x20-\x7e]/.test(appPath)) refuse("the app's path may hold only plain ASCII characters");
  const parts = appPath.split("/");
  if (appPath.startsWith("/") || parts.some((p) => p === ".." || p === "." || p === "")) refuse(`give the app's path inside the project, like build/Kiln.app, not ${appPath}`);
  let root: string;
  try {
    root = realpathSync.native(projectDir);
  } catch {
    return refuse("the project's folder can't be read");
  }
  // No link on the way: each component below the project must be what it says, before any path is resolved.
  let at = projectDir;
  for (const part of parts) {
    at = join(at, part);
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) refuse(`${appPath} doesn't exist`);
    if (st!.isSymbolicLink()) refuse(`${appPath} goes through a link`);
  }
  let real: string;
  try {
    real = realpathSync.native(at);
  } catch {
    return refuse(`${appPath} doesn't exist`);
  }
  if (!fold(real).startsWith(fold(root + sep))) refuse(`${appPath} is not inside the project`);
  if (!fold(real).endsWith(".app")) refuse(`${appPath} is not a .app folder`);
  const top = lstatSync(real);
  if (!top.isDirectory()) refuse(`${appPath} is not a .app folder`);
  if (!existsSync(join(real, "Info.plist"))) refuse(`${appPath} has no Info.plist: it is not a built simulator app`);
  let seen = 0;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (++seen > MAX_APP_ENTRIES) refuse(`${appPath} holds more than ${MAX_APP_ENTRIES} files`);
      if (e.isSymbolicLink()) refuse(`${appPath} holds a link (${e.name}); an iPhone app needs none, so none is run`);
      if (e.isDirectory()) walk(join(dir, e.name));
    }
  };
  walk(real);
  return real;
}

/**
 * Copies a judged app into Hecate's own folder one entry at a time, so a folder swapped for a link while it runs can't
 * bring in anything from outside: each file is opened without following a final link, and what was opened must be the
 * file at that path now (its real path unchanged, the same device and inode), as orchestrator-files.ts reads. Byte and
 * entry caps; a link, or anything that is not a plain file or folder, is refused.
 */
export function copyApp(root: string, dest: string, maxBytes = MAX_APP_BYTES): void {
  let bytes = 0;
  let entries = 0;
  const same = (path: string, st: Stats) => {
    let real: string;
    try {
      real = realpathSync.native(path);
    } catch {
      return refuse("the app changed while it was being copied");
    }
    const now = statSync(real);
    if (real !== path || now.ino !== st.ino || now.dev !== st.dev) refuse("the app changed while it was being copied");
  };
  const buf = Buffer.alloc(1024 * 1024);
  const walk = (src: string, out: string) => {
    if (++entries > MAX_APP_ENTRIES) refuse(`the app holds more than ${MAX_APP_ENTRIES} files`);
    const st = lstatSync(src);
    if (st.isSymbolicLink()) refuse("the app holds a link; an iPhone app needs none, so none is run");
    if (st.isDirectory()) {
      same(src, st);
      mkdirSync(out, { mode: 0o700 });
      for (const name of readdirSync(src)) walk(join(src, name), join(out, name));
      return;
    }
    if (!st.isFile()) refuse("the app holds something that is not a file, folder or link");
    const fd = openSync(src, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile()) refuse("the app changed while it was being copied");
      same(src, opened);
      bytes += opened.size;
      if (bytes > maxBytes) refuse(`the app is larger than ${Math.round(maxBytes / 1024 ** 3)} GB`);
      const w = openSync(out, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, opened.mode & 0o755);
      try {
        for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0; ) writeSync(w, buf, 0, n);
      } finally {
        closeSync(w);
      }
    } finally {
      closeSync(fd);
    }
  };
  walk(root, dest);
}

/** The app's bundle id from its Info.plist, read by plutil; only a plain reverse-DNS id passes. */
async function bundleId(exec: Exec, app: string): Promise<string> {
  const { stdout } = await exec("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(app, "Info.plist")], { timeoutMs: 10_000 });
  const id = String(stdout).trim();
  if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(id) || id.length > 200) refuse("the app's bundle id can't be read");
  return id;
}

type Device = { udid: string; name: string; state: string; isAvailable?: boolean };
async function devices(exec: Exec): Promise<Device[]> {
  const { stdout } = await exec("/usr/bin/xcrun", ["simctl", "list", "devices", "-j"], { timeoutMs: 30_000 });
  const all = JSON.parse(String(stdout))?.devices;
  if (!all || typeof all !== "object") refuse("the simulator list can't be read");
  return Object.values(all as Record<string, Device[]>).flat();
}

const UDID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

/** Hecate's own device: the one whose id it kept, made when there is none (or it was deleted). */
async function ownDevice(exec: Exec, hecateHome: string, list: Device[]): Promise<string> {
  const file = join(hecateHome, "simulator.json");
  let kept: string | null = null;
  try {
    const v = JSON.parse(readFileSync(file, "utf8"))?.udid;
    kept = typeof v === "string" && UDID.test(v) ? v : null;
  } catch {
    kept = null;
  }
  // Only a device that is still Hecate's by name too: a kept id that now names another device is never used.
  if (kept && list.some((d) => d.udid === kept && d.name === DEVICE_NAME && d.isAvailable !== false)) return kept;
  const { stdout: rt } = await exec("/usr/bin/xcrun", ["simctl", "list", "runtimes", "-j"], { timeoutMs: 30_000 });
  const runtime = (JSON.parse(String(rt))?.runtimes ?? [])
    .filter((r: any) => r?.isAvailable && typeof r.identifier === "string" && r.identifier.includes(".iOS-"))
    .sort((a: any, b: any) => String(b.version).localeCompare(String(a.version), "en", { numeric: true }))[0];
  if (!runtime) refuse("no iOS simulator runtime is installed");
  const type = (runtime.supportedDeviceTypes ?? []).filter((t: any) => typeof t?.identifier === "string" && /\.iPhone-\d+$/.test(t.identifier)).at(-1)?.identifier;
  if (!type) refuse("no iPhone model is available for the simulator");
  const { stdout } = await exec("/usr/bin/xcrun", ["simctl", "create", DEVICE_NAME, type, runtime.identifier], { timeoutMs: 60_000 });
  const udid = String(stdout).trim();
  if (!UDID.test(udid)) refuse("the simulator could not be made");
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ udid })}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return udid;
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs an app once on Hecate's simulator and hands back a screenshot. Never throws. One run at a time. */
export function runOnSimulator(deps: SimulatorDeps, projectDir: string, appPath: string, waitSeconds = 5): Promise<RunResult> {
  const next = queue.then(() => runOnce(deps, projectDir, appPath, waitSeconds));
  queue = next.catch(() => undefined);
  return next;
}

async function runOnce(deps: SimulatorDeps, projectDir: string, appPath: string, waitSeconds: number): Promise<RunResult> {
  const exec = deps.exec ?? realExec;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let udid: string | null = null;
  const simctl = (args: string[], timeoutMs = 120_000) => exec("/usr/bin/xcrun", ["simctl", ...args], { timeoutMs });
  const scratch = mkdtempSync(join(tmpdir(), "hecate-sim-"));
  const shutdown = async () => {
    if (!udid) return;
    await simctl(["shutdown", udid], 60_000).catch(() => undefined);
  };
  try {
    if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > MAX_WAIT_SECONDS) refuse(`wait a whole number of seconds from 0 to ${MAX_WAIT_SECONDS}`);
    // Judged, then copied into Hecate's own scratch folder without following any link, and the copy judged again and
    // installed: the agent's background commands keep running, so the project's folder could be swapped for a link
    // after it was judged; the copy can't be.
    const judged = judgeApp(projectDir, appPath);
    const own = join(scratch, "app");
    mkdirSync(own);
    copyApp(judged, join(own, basename(judged)));
    const app = judgeApp(own, basename(judged));
    const id = await bundleId(exec, app);
    const list = await devices(exec);
    udid = await ownDevice(exec, deps.hecateHome, list);
    const booted = list.filter((d) => d.state === "Booted");
    if (!booted.some((d) => d.udid === udid) && booted.length >= MAX_BOOTED) refuse(`${booted.length} simulators are already running, the most allowed; try again later`);
    // A clean device every run: nothing from an earlier project's app is left on it.
    await shutdown();
    await simctl(["erase", udid], 120_000);
    // Booted without a window: no Simulator app opens and nothing takes his screen.
    await simctl(["boot", udid], 120_000);
    await simctl(["bootstatus", udid, "-b"], 300_000);
    await simctl(["install", udid, app], 300_000);
    await simctl(["launch", "--terminate-running-process", udid, id], 60_000);
    await sleep(waitSeconds * 1000);
    const file = join(scratch, "screen.png");
    await simctl(["io", udid, "screenshot", "--type=png", file], 60_000);
    let shot: Buffer;
    try {
      shot = readFileSync(file);
    } catch {
      return refuse("the screenshot could not be taken");
    }
    if (shot.length < 8 || shot.readUInt32BE(0) !== 0x89504e47) refuse("the screenshot could not be taken");
    return { ok: true, bundleId: id, screenshot: shot, device: udid };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, why: e.message };
    return { ok: false, why: `the simulator run failed: ${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 300)}` };
  } finally {
    await shutdown();
    rmSync(scratch, { recursive: true, force: true });
  }
}
