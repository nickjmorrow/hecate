// A stand-in for the installed checks user, for tests that run as the person running them (no sudo, no other user, no
// system folder touched). The wrapper in checks-user/run reads nothing from its environment; a test gets a VARIANT of
// it whose PATHS block (the only block the file marks as replaceable) names temp folders and this user's own uid.
// The real install can't use any of it: the installed wrapper is the repo's file byte for byte (Hecate compares its
// sha256), and the repo's PATHS block holds the real values (a test checks that).
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checksProfile, type ChecksUserEnv } from "../src/runner/checksuser.ts";

export const SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "checks-user");
export const RUN_SOURCE = join(SOURCE, "run");
const BEGIN = "# --- BEGIN PATHS";
const END = "# --- END PATHS ---";

/** The wrapper's text with its PATHS block replaced. */
export function variantText(values: Record<string, string>): string {
  const src = readFileSync(RUN_SOURCE, "utf8");
  const a = src.indexOf(BEGIN);
  const b = src.indexOf(END) + END.length;
  const block = [`${BEGIN} (a test's variant) ---`, ...Object.entries(values).map(([k, v]) => `${k}=${v}`), END].join("\n");
  return src.slice(0, a) + block + src.slice(b);
}

export interface Rig {
  base: string;
  root: string;
  libexec: string;
  ownerHome: string;
  temp: string;
  cache: string;
  runPath: string;
  values: Record<string, string>;
  env: ChecksUserEnv;
  cleanup(): void;
}

const uid = process.getuid!();
const gid = process.getgid!();

export function rig(over: { values?: Record<string, string>; config?: Record<string, string>; profile?: string } = {}): Rig {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hecate-cu-")));
  const root = join(base, "root");
  const libexec = join(base, "libexec");
  const ownerHome = join(base, "ownerhome");
  const temp = join(base, "T");
  const cache = join(base, "C");
  for (const d of [root, libexec, ownerHome, temp, cache, join(root, "inbox"), join(root, "home"), join(root, "home", "results"), join(root, "home", "work")]) mkdirSync(d, { mode: 0o755 });
  for (const d of [root, libexec, ownerHome, join(root, "inbox"), join(root, "home"), join(root, "home", "results"), join(root, "home", "work")]) chmodSync(d, 0o755);
  chmodSync(join(root, "inbox"), 0o750);
  for (const d of [temp, cache]) chmodSync(d, 0o700);
  const values = {
    HC_ROOT: root,
    HC_LIBEXEC: libexec,
    RUN_UID: String(uid),
    RUN_GID: String(gid),
    SWEEP_UID: "61999",
    ROOT_UID: String(uid),
    CHAIN_FROM: base,
    KILL: "/bin/kill",
    PS: "/bin/ps",
    LOCK_WAIT: "5",
    MAXPROC: "",
    OWNULIMIT: "",
    FIXED_T: temp,
    FIXED_C: cache,
    ...over.values,
  };
  const runPath = join(libexec, "run");
  writeFileSync(runPath, variantText(values), { mode: 0o755 });
  writeFileSync(join(libexec, "check.sb"), over.profile ?? checksProfile());
  const config = { OWNER_UID: String(uid), OWNER_HOME: ownerHome, RUN_PATH: "/usr/bin:/bin:/usr/sbin:/sbin", MAX_TIMEOUT: "60", MAX_TREE_KB: "100000", MAX_FILES: "1000", ...over.config };
  writeFileSync(join(libexec, "config"), Object.entries(config).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
  for (const f of ["check.sb", "config", "run"]) chmodSync(join(libexec, f), f === "run" ? 0o755 : 0o644);
  // A stand-in for sudo: Hecate calls `sudo -n -u <user> -- <wrapper>`; this runs the wrapper as the person running the test.
  const sudo = join(base, "sudo");
  writeFileSync(sudo, '#!/bin/sh\n[ "$1" = -n ] && [ "$2" = -u ] && [ "$4" = -- ] || exit 99\nshift 4\nexec /bin/sh "$@"\n', { mode: 0o755 });
  // What Hecate compares the installed wrapper with: its own copy, kept apart from the installed one.
  const expectedRun = join(base, "expected-run");
  writeFileSync(expectedRun, variantText(values));
  const env: ChecksUserEnv = { root, libexec, sudo, user: "_hecatecheck", rootUid: uid, ownerUid: uid, chainFrom: base, expectedRun };
  // A test may leave flags, ACLs and modes behind (the wrapper's own job is to clear them): clear them before removing.
  const cleanup = () => {
    // (Nested levels each need a pass: a locked folder hides what is under it until its own lock is cleared.)
    for (let i = 0; i < 25; i++) {
      spawnSync("/usr/bin/chflags", ["-R", "0", base]);
      spawnSync("/bin/chmod", ["-R", "u+rwX", base]);
      spawnSync("/bin/chmod", ["-R", "-N", base]);
    }
    rmSync(base, { recursive: true, force: true });
  };
  return { base, root, libexec, ownerHome, temp, cache, runPath, values, env, cleanup };
}

/** Installs a variant with other PATHS values, as both the installed wrapper and the one Hecate expects. */
export function reinstall(r: Rig, values: Record<string, string>): void {
  writeFileSync(r.runPath, variantText(values), { mode: 0o755 });
  writeFileSync(r.env.expectedRun!, variantText(values));
}

export interface JobOpts {
  command?: string;
  files?: Record<string, string>;
  /** Fields of job.json (merged over the defaults; null removes one). */
  job?: Record<string, unknown>;
  /** Raw text of job.json instead. */
  raw?: string;
  id?: string;
  links?: Record<string, string>;
}

/** An inbox folder as Hecate leaves it: tree/ and job.json, group-readable, not writable. */
export function mkJob(r: Rig, o: JobOpts = {}): string {
  const id = o.id ?? randomUUID();
  const j = join(r.root, "inbox", id);
  mkdirSync(join(j, "tree"), { recursive: true });
  for (const [name, text] of Object.entries(o.files ?? { "a.txt": "hello\n" })) {
    mkdirSync(dirname(join(j, "tree", name)), { recursive: true });
    writeFileSync(join(j, "tree", name), text);
  }
  for (const [name, target] of Object.entries(o.links ?? {})) symlinkSync(target, join(j, "tree", name));
  const job: Record<string, unknown> = { v: 1, command: o.command ?? "true", timeoutSec: 30, hubPort: 7777, shots: false, ...o.job };
  for (const k of Object.keys(job)) if (job[k] === null) delete job[k];
  writeFileSync(join(j, "job.json"), o.raw ?? JSON.stringify(job));
  chmodSync(j, 0o750);
  return id;
}

export const resultOf = (r: Rig, id: string): string | null => {
  try {
    return readFileSync(join(r.root, "home", "results", id), "utf8").trim();
  } catch {
    return null;
  }
};

/** Runs the wrapper variant with the job id on stdin (pipes, never a terminal). */
export function runWrapper(r: Rig, id: string | Buffer, extra: { args?: string[]; env?: Record<string, string>; path?: string } = {}) {
  const res = spawnSync("/bin/sh", [extra.path ?? r.runPath, ...(extra.args ?? [])], { input: id, encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...extra.env }, timeout: 90_000 });
  return { code: res.status, signal: res.signal, out: res.stdout, err: res.stderr };
}

/** The same, as a child the test can signal. */
export function startWrapper(r: Rig, id: string) {
  const child = spawn("/bin/sh", [r.runPath], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (out += c));
  child.stdin.end(id);
  const done = new Promise<number | null>((res) => child.on("exit", (c) => res(c)));
  return { child, done, output: () => out };
}

/** A `ps` stand-in that lists the processes whose command line holds `mark` (the sweep then reaches the test's own, harmless, children and nothing else). */
export function psStub(r: Rig, mark: string): string {
  const p = join(r.base, "ps-stub");
  writeFileSync(p, `#!/bin/sh\n/usr/bin/pgrep -f ${JSON.stringify(mark)}\nexit 0\n`, { mode: 0o755 });
  return p;
}
