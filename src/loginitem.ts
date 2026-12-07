// `hecate login-item install [--replace]|uninstall|status`: a per-user LaunchAgent that starts the supervisor (`hecate start`) at
// login and starts it again if it stops, so the hub outlives whatever terminal or chat launched it. Nothing secret goes
// in the plist: the hub reads its key and token files from its home folder when it runs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const LABEL = "com.hecate.hub";
const PORT = 8803;

const plistPath = () => join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const logPath = () => join(homedir(), "Library", "Logs", "hecate.log");
const domain = () => `gui/${process.getuid?.() ?? 501}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The plist for this checkout and this Node, with a PATH launchd's bare environment lacks (node, git, gh). */
export function plist(repo: string, node: string, home: string): string {
  const path = [dirname(node), join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const log = join(home, "Library", "Logs", "hecate.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${esc(node)}</string><string>${esc(join(repo, "src", "cli.ts"))}</string><string>start</string></array>
  <key>WorkingDirectory</key><string>${esc(repo)}</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc([...new Set(path)].join(":"))}</string><key>LANG</key><string>en_US.UTF-8</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict></plist>
`;
}

/** The node on PATH (a symlink that survives upgrades), not the versioned binary this process runs from. */
function stableNode(): string {
  for (const d of (process.env.PATH ?? "").split(":")) if (d && existsSync(join(d, "node"))) return join(d, "node");
  return process.execPath;
}

function portInUse(): Promise<boolean> {
  return new Promise((res) => {
    const c = createConnection({ host: "127.0.0.1", port: PORT });
    c.once("connect", () => (c.destroy(), res(true)));
    c.once("error", () => res(false));
  });
}

function loaded(): boolean {
  try {
    execFileSync("launchctl", ["print", `${domain()}/${LABEL}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Stops a `hecate start` that holds the port (its supervisor, which stops hub and runner), and only that. */
async function stopRunningHub(): Promise<void> {
  const out = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
  const hub = out("lsof", ["-nP", `-iTCP:${PORT}`, "-sTCP:LISTEN", "-t"]).split("\n")[0];
  const parent = out("ps", ["-o", "ppid=", "-p", hub]);
  const what = out("ps", ["-o", "command=", "-p", parent]);
  if (!/cli\.ts start\b/.test(what)) throw new Error(`the process on ${PORT} wasn't started by \`hecate start\`; stop it yourself, then install`);
  process.kill(Number(parent), "SIGTERM");
  for (let i = 0; i < 60 && (await portInUse()); i++) await new Promise((r) => setTimeout(r, 500));
  if (await portInUse()) throw new Error(`the old hub didn't stop within 30 s; nothing was installed`);
  console.log(`stopped the hub that was running (supervisor ${parent})`);
}

export async function loginItem(action: string | undefined, replace = false): Promise<void> {
  if (action === "status") {
    console.log(`${LABEL}: ${existsSync(plistPath()) ? "installed" : "not installed"}, ${loaded() ? "loaded" : "not loaded"} (${plistPath()})`);
    return;
  }
  if (action === "uninstall") {
    if (loaded()) execFileSync("launchctl", ["bootout", `${domain()}/${LABEL}`], { stdio: "inherit" });
    rmSync(plistPath(), { force: true });
    console.log(`removed ${LABEL}; the hub stops now and no longer starts at login`);
    return;
  }
  if (action !== "install") throw new Error("usage: hecate login-item install [--replace] | uninstall | status");
  if (loaded()) {
    console.log(`${LABEL} is already loaded; uninstall it first to change it`);
    return;
  }
  // One hub per port and database: a hub started some other way must be stopped first (--replace does it).
  if (await portInUse()) {
    if (!replace) throw new Error(`something already listens on 127.0.0.1:${PORT}; stop that hub first, or install with --replace`);
    await stopRunningHub();
  }
  const repo = resolve(import.meta.dirname, "..");
  mkdirSync(dirname(plistPath()), { recursive: true });
  mkdirSync(dirname(logPath()), { recursive: true });
  writeFileSync(plistPath(), plist(repo, stableNode(), homedir()));
  execFileSync("launchctl", ["bootstrap", domain(), plistPath()], { stdio: "inherit" });
  console.log(`installed ${LABEL} (${plistPath()}); the hub starts now and at each login, logging to ${logPath()}`);
}
