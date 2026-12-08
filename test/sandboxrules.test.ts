// The check sandbox's service rules (src/runner/sandboxrules.ts). Every probe here only asks: a Mach lookup (a send
// right from launchd; nothing is sent to the service), the sandbox's own yes or no for an operation (sandbox_check,
// which does nothing), exec of a launcher with arguments that do nothing even if it ran, and read-only launchctl
// outside. Nothing submits a job, opens anything or sends an Apple Event, with the rules or without them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { checkProfile, sandboxedExec } from "../src/runner/check.ts";
import { EXEC_DENY, MACH_ALLOW, MACH_ALLOW_PREFIXES, MACH_DENY, serviceRules } from "../src/runner/sandboxrules.ts";

const PROBE_C = `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <sys/types.h>
#include <sys/sysctl.h>
#include <libproc.h>
#include <mach/mach.h>
#include <servers/bootstrap.h>
extern int sandbox_check(pid_t pid, const char *operation, int type, ...);
int main(int argc, char **argv) {
  if (argc >= 3 && strcmp(argv[1], "look") == 0) {
    for (int i = 2; i < argc; i++) {
      mach_port_t port = MACH_PORT_NULL;
      kern_return_t kr = bootstrap_look_up(bootstrap_port, argv[i], &port);
      printf("%s %d\\n", argv[i], kr);
      if (port != MACH_PORT_NULL) mach_port_deallocate(mach_task_self(), port);
    }
    return 0;
  }
  if (argc >= 3 && strcmp(argv[1], "check") == 0) {
    int r = argc >= 5 ? sandbox_check(getpid(), argv[2], atoi(argv[3]) | 0x40000000, argv[4]) : sandbox_check(getpid(), argv[2], 0x40000000);
    printf("%s %d\\n", argv[2], r);
    return 0;
  }
  if (argc >= 3 && strcmp(argv[1], "procargs") == 0) {
    int mib[3] = { CTL_KERN, KERN_PROCARGS2, atoi(argv[2]) };
    size_t size = 0;
    if (sysctl(mib, 3, NULL, &size, NULL, 0) != 0) { printf("fail %d\\n", errno); return 0; }
    char *buf = malloc(size);
    if (sysctl(mib, 3, buf, &size, NULL, 0) != 0) { printf("fail %d\\n", errno); return 0; }
    printf("ok %zu\\n", size);
    fwrite(buf, 1, size, stdout);
    printf("\\n");
    return 0;
  }
  if (argc >= 3 && strcmp(argv[1], "plist") == 0) {
    // Whether a pid shows in the process list (KERN_PROC_ALL, proc_listallpids) and whether its entry reads (KERN_PROC_PID).
    pid_t want = atoi(argv[2]);
    int all[3] = { CTL_KERN, KERN_PROC, KERN_PROC_ALL };
    size_t len = 0;
    int listed = 0;
    if (sysctl(all, 3, NULL, &len, NULL, 0) == 0) {
      len += 64 * sizeof(struct kinfo_proc);
      struct kinfo_proc *kp = malloc(len);
      if (sysctl(all, 3, kp, &len, NULL, 0) == 0)
        for (size_t i = 0; i < len / sizeof(struct kinfo_proc); i++) if (kp[i].kp_proc.p_pid == want) listed = 1;
    }
    pid_t pids[16384];
    int n = proc_listallpids(pids, sizeof pids);
    for (int i = 0; i < n; i++) if (pids[i] == want) listed = 1;
    int one[4] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, want };
    struct kinfo_proc kp1;
    size_t l1 = sizeof kp1;
    memset(&kp1, 0, sizeof kp1);
    int entry = sysctl(one, 4, &kp1, &l1, NULL, 0) == 0 && kp1.kp_proc.p_pid == want;
    printf("listed %d\\nentry %d\\n", listed, entry);
    return 0;
  }
  return 2;
}
`;
// launchd's answers to a lookup.
const FOUND = 0;
const REFUSED = 1100; // BOOTSTRAP_NOT_PRIVILEGED: the sandbox said no
const UNKNOWN = 1102; // BOOTSTRAP_UNKNOWN_SERVICE

function scratch() {
  const base = mkdtempSync(join(tmpdir(), "hecate-svc-test-"));
  const project = join(base, "kiln");
  const home = join(base, "home");
  mkdirSync(project);
  mkdirSync(home);
  return { base, project, home, done: () => rmSync(base, { recursive: true, force: true }) };
}

const hasCc = existsSync("/usr/bin/cc") && spawnSync("/usr/bin/xcrun", ["--find", "clang"], { stdio: "ignore" }).status === 0;

/** The probe, built into the project (it must sit where the sandbox may run it). */
function probe(dir: string): string {
  writeFileSync(join(dir, "probe.c"), PROBE_C);
  execFileSync("/usr/bin/cc", ["-o", join(dir, "probe"), join(dir, "probe.c")], { stdio: "pipe" });
  return join(dir, "probe");
}

const parse = (out: string) => Object.fromEntries(out.trim().split("\n").filter(Boolean).map((l) => [l.slice(0, l.lastIndexOf(" ")), Number(l.slice(l.lastIndexOf(" ") + 1))]));

/** The check profile as built for a run, with and without the service rules. */
function profiles(project: string, tmp: string) {
  const full = checkProfile({ projectPath: project, tmp, privatePaths: [], hubPort: 1 });
  return { full, without: full.replace("\n" + serviceRules(), "") };
}
const under = (profile: string, argv: string[], cwd: string) => {
  const r = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, ...argv], { cwd, encoding: "utf8" });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
};

test("the check profile ends with the service rules: lookups default-denied, then the allow-list, then the escape services by name", () => {
  const p = checkProfile({ projectPath: "/x/kiln", tmp: "/x/tmp", privatePaths: [], hubPort: 1 });
  assert.ok(p.endsWith("\n" + serviceRules()));
  const lines = p.split("\n");
  const at = (s: string) => lines.findIndex((l) => l.startsWith(s));
  assert.ok(at("(deny mach-lookup)") > at("(allow default)"));
  assert.ok(at("(allow mach-lookup") > at("(deny mach-lookup)"));
  assert.ok(at("(deny mach-lookup (global-name") > at("(allow mach-lookup"));
  for (const rule of ["(deny appleevent-send)", "(deny lsopen)", "(deny job-creation)", "(deny signal process-info* mach-priv-task-port mach-task-read mach-task-inspect mach-task-name)", "(allow signal process-info* mach-priv-task-port mach-task-read mach-task-inspect mach-task-name (target same-sandbox))"]) assert.ok(lines.includes(rule), rule);
  // Chromium's rendezvous servers by prefix, and never everyday Chrome's.
  assert.deepEqual(MACH_ALLOW_PREFIXES, ["org.chromium.Chromium.MachPortRendezvousServer."]);
  assert.ok(!p.includes("com.google.Chrome"));
  assert.ok(!MACH_ALLOW.includes("com.apple.diagnosticd"), "diagnosticd streams other processes' logs");
  assert.ok(lines.some((l) => l.startsWith("(deny process-exec") && l.includes('"/bin/launchctl"') && l.includes('"/usr/bin/open"') && l.includes('"/usr/bin/osascript"')));
  // Nothing that launches or opens is on the allow-list.
  for (const n of MACH_ALLOW) assert.ok(!MACH_DENY.includes(n) && !/launchservices|appleevents|coreservicesd|lsd\.|smd|cfprefsd|CoreSimulator/i.test(n), n);
  // sandbox-exec takes it (a typo in an operation name would stop every check).
  assert.equal(spawnSync("/usr/bin/sandbox-exec", ["-p", p.replaceAll("/x/", "/private/tmp/no-such-"), "/usr/bin/true"]).status, 0);
});

test("LaunchServices, the Apple Event server and the other escape services are refused at lookup inside, found outside", { skip: !hasCc && "no C compiler" }, async () => {
  const s = scratch();
  try {
    const bin = probe(s.project);
    const escape = ["com.apple.coreservices.launchservicesd", "com.apple.coreservices.appleevents", "com.apple.CoreServices.coreservicesd", "com.apple.xpc.smd", "com.apple.cfprefsd.agent", "com.apple.lsd.mapdb"];
    const names = [...escape, "com.apple.system.notification_center", "com.example.hecate.no-such-service"];
    // Outside: a bare lookup (a send right from launchd; nothing reaches the service).
    const outside = parse(execFileSync(bin, ["look", ...names], { encoding: "utf8" }));
    assert.equal(outside["com.apple.coreservices.launchservicesd"], FOUND);
    assert.equal(outside["com.apple.coreservices.appleevents"], FOUND);
    assert.equal(outside["com.example.hecate.no-such-service"], UNKNOWN);
    // Inside, through the runner's own sandboxedExec.
    const r = await sandboxedExec([bin, "look", ...names], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home });
    assert.ok(r.ok, r.out);
    const inside = parse(r.stdout);
    for (const n of escape) assert.equal(inside[n], REFUSED, n);
    assert.equal(inside["com.apple.system.notification_center"], FOUND);
    // Refused by the sandbox, not missing: a name that does not exist is refused the same way, before launchd looks.
    assert.equal(inside["com.example.hecate.no-such-service"], REFUSED);
    // And it is these rules that refuse it: the same profile without them finds LaunchServices.
    const tmp = mkdtempSync(join(s.base, "t-"));
    const { without } = profiles(s.project, tmp);
    assert.equal(parse(under(without, [bin, "look", "com.apple.coreservices.launchservicesd"], s.project).out)["com.apple.coreservices.launchservicesd"], FOUND);
  } finally {
    s.done();
  }
});

test("Apple Events and LaunchServices opens are denied as operations: the sandbox's own answer, with and without the rules", { skip: !hasCc && "no C compiler" }, () => {
  const s = scratch();
  try {
    const bin = probe(s.project);
    const tmp = mkdtempSync(join(s.base, "t-"));
    const { full, without } = profiles(s.project, tmp);
    // sandbox_check only asks; 1 is "denied". APPLEEVENT_DESTINATION is filter type 4.
    const ask = (profile: string | null, args: string[]) => parse(profile ? under(profile, [bin, "check", ...args], s.project).out : execFileSync(bin, ["check", ...args], { encoding: "utf8" }));
    for (const [args, op] of [[["appleevent-send", "4", "com.apple.systemevents"], "appleevent-send"], [["appleevent-send"], "appleevent-send"], [["lsopen"], "lsopen"]] as const) {
      assert.equal(ask(null, [...args])[op], 0, `outside: ${args.join(" ")}`);
      assert.equal(ask(without, [...args])[op], 0, `without the rules: ${args.join(" ")}`);
      assert.equal(ask(full, [...args])[op], 1, `with the rules: ${args.join(" ")}`);
    }
    // job-creation is no proof of the rule: the sandbox answers "denied" for it under a plain `(allow default)` too,
    // so with and without the rules look the same here. That the rule is in the profile is checked in the first test.
    assert.equal(ask(full, ["job-creation"])["job-creation"], ask(without, ["job-creation"])["job-creation"]);
  } finally {
    s.done();
  }
});

test("other processes cannot be signalled, inspected or given a task port; the run's own processes can", { skip: !hasCc && "no C compiler" }, async () => {
  const s = scratch();
  // A process started outside the sandbox: a stand-in for the hub and the runner. kill -0 only asks whether a
  // signal would be allowed; nothing is sent.
  const outside = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  try {
    const bin = probe(s.project);
    const tmp = mkdtempSync(join(s.base, "t-"));
    const { full, without } = profiles(s.project, tmp);
    const ask = (profile: string | null, op: string) => parse(profile ? under(profile, [bin, "check", op], s.project).out : execFileSync(bin, ["check", op], { encoding: "utf8" }))[op];
    for (const op of ["signal", "process-info-pidinfo", "mach-priv-task-port", "mach-task-read", "mach-task-inspect", "mach-task-name"]) {
      assert.equal(ask(null, op), 0, `outside: ${op}`);
      assert.equal(ask(without, op), 0, `without the rules: ${op}`);
      assert.equal(ask(full, op), 1, `with the rules: ${op}`);
    }
    // The real call, against the outside process: refused only with the rules.
    const probeKill = `kill -0 ${outside.pid} && echo reachable`;
    assert.match(under(without, ["/bin/sh", "-c", probeKill], s.project).out, /reachable/);
    const r = await sandboxedExec(["/bin/sh", "-c", probeKill], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home });
    assert.equal(r.ok, false, r.out);
    assert.match(r.out, /Operation not permitted/);
    assert.equal(outside.exitCode, null, "still running");
    // Its own children: a shell's background job and node's child_process are signalled as before.
    const own = await sandboxedExec(
      ["/bin/sh", "-c", `sleep 30 & kill $! ; wait $! ; echo "sh $?" ; node -e "const c = require('node:child_process').spawn('sleep', ['30']); c.on('exit', (code, sig) => console.log('node', sig)); setTimeout(() => console.log('kill', c.kill('SIGTERM')), 50)"`],
      { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home },
    );
    assert.ok(own.ok, own.out);
    assert.match(own.stdout, /sh 143/);
    assert.match(own.stdout, /kill true/);
    assert.match(own.stdout, /node SIGTERM/);
  } finally {
    outside.kill();
    s.done();
  }
});

test("launchctl, open and osascript are refused exec inside (a second line), with arguments that would do nothing anyway", async () => {
  const s = scratch();
  try {
    const uid = process.getuid!();
    // Outside, read-only: launchctl answers.
    assert.equal(spawnSync("/bin/launchctl", ["print", `gui/${uid}`], { stdio: "ignore" }).status, 0);
    const run = (command: string) => sandboxedExec(["/bin/sh", "-c", command], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home });
    for (const command of [`/bin/launchctl print gui/${uid}`, "/usr/bin/open --hecate-no-such-flag", "/usr/bin/osascript -e 'return 1'"]) {
      const r = await run(command);
      assert.equal(r.code, 126, `${command}: ${r.out}`);
      assert.match(r.out, /Operation not permitted/, command);
    }
    assert.deepEqual(EXEC_DENY.slice(0, 3), ["/bin/launchctl", "/usr/bin/open", "/usr/bin/osascript"]);
  } finally {
    s.done();
  }
});

test("the work a check does still runs under the rules: node, npm pack and an offline install, npm test, git, the shell tools", async () => {
  const s = scratch();
  try {
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "kiln", version: "1.0.0", type: "module", scripts: { test: "node --test" } }),
      "test/a.test.js": "import { test } from 'node:test'; import assert from 'node:assert'; test('adds', () => assert.equal(1 + 1, 2));\n",
      "wick/package.json": JSON.stringify({ name: "wick", version: "1.0.0", main: "index.js" }),
      "wick/index.js": "module.exports = 7;\n",
    };
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(join(s.project, rel, ".."), { recursive: true });
      writeFileSync(join(s.project, rel), body);
    }
    const run = (command: string) => sandboxedExec(["/bin/sh", "-c", command], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 120_000, maxBuffer: 4 << 20, home: s.home });
    const steps: [string, RegExp][] = [
      ["node -e \"console.log('node', require('node:os').userInfo().username.length > 0)\"", /node true/],
      ['mkdir -p vendor && npm pack ./wick --pack-destination vendor --cache "$TMPDIR/c" >/dev/null 2>&1 && npm install --offline --no-audit --no-fund --cache "$TMPDIR/c" ./vendor/wick-1.0.0.tgz >/dev/null 2>&1 && node -e "console.log(\'wick\', require(\'wick\'))"', /wick 7/],
      ["npm test 2>&1", /pass 1/],
      ["git init -q && git -c user.name=A -c user.email=a@example.com add -A && git -c user.name=A -c user.email=a@example.com commit -qm one && git log --oneline | wc -l | tr -d ' '", /^1$/m],
      ["id -un >/dev/null && whoami >/dev/null && ls -la | grep -c package.json && sed -n 1p package.json | grep -c kiln && awk 'END{print \"awk\"}' /dev/null && date >/dev/null && echo shok", /shok/],
    ];
    for (const [command, want] of steps) {
      const r = await run(command);
      assert.ok(r.ok, `${command}\n${r.out}`);
      assert.match(r.stdout, want, command);
    }
  } finally {
    s.done();
  }
});

/** A headless Chromium already on this Mac (Playwright's chrome-headless-shell); null if there is none. */
function headlessChromium(): string | null {
  // The account's own home (preload points HOME at a stand-in); only the browser cache is looked at.
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(userInfo().homedir, "Library/Caches/ms-playwright");
  try {
    for (const d of readdirSync(cache).filter((n) => n.startsWith("chromium_headless_shell-")).sort().reverse()) {
      for (const arch of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"]) {
        const bin = join(cache, d, arch, "chrome-headless-shell");
        if (existsSync(bin)) return bin;
      }
    }
  } catch {
    // no cache
  }
  return null;
}
const chromium = headlessChromium();

test("a headless Chromium screenshot of a page still works under the rules (its children reach its rendezvous server)", { skip: !chromium && "no headless Chromium installed" }, async () => {
  const s = scratch();
  try {
    const r = await sandboxedExec(
      ["/bin/sh", "-c", `"$0" --headless --no-sandbox --no-first-run --user-data-dir="$TMPDIR/profile" --screenshot="$TMPDIR/page.png" --window-size=200,100 'data:text/html,<h1>Kiln</h1>' >/dev/null 2>&1; test -s "$TMPDIR/page.png" && echo shot`, chromium!],
      { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 60_000, maxBuffer: 1 << 20, home: s.home },
    );
    assert.equal(r.stdout.trim(), "shot", r.out);
  } finally {
    s.done();
  }
});

test("a check cannot read another process's arguments or environment (KERN_PROCARGS2, ps -E), only its own", { skip: !hasCc && "no C compiler" }, async () => {
  const s = scratch();
  const marker = "made-up-value-123";
  // A throwaway process started outside the sandbox with a made-up marker in its environment and its arguments.
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", `arg-${marker}`], { env: { PATH: "/usr/bin:/bin", HECATE_PROBE_MARKER: marker }, stdio: "ignore" });
  try {
    const pid = sleeper.pid!;
    await new Promise((r) => setTimeout(r, 300));
    const bin = probe(s.project);
    const tmp = mkdtempSync(join(s.base, "t-"));
    const { without } = profiles(s.project, tmp);
    const run = (argv: string[]) => sandboxedExec(argv, { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home });
    const ps = ["/bin/ps", "eww", "-p", String(pid), "-o", "command"];
    const psE = ["/bin/ps", "-E", "-p", String(pid), "-o", "command"];
    // Outside: the probe and ps both read it (the test is real).
    const outProbe = execFileSync(bin, ["procargs", String(pid)], { encoding: "utf8" });
    assert.match(outProbe, /^ok /);
    assert.ok(outProbe.includes(marker));
    assert.ok(spawnSync(ps[0]!, ps.slice(1), { encoding: "utf8" }).stdout.includes(marker));
    assert.ok(spawnSync(psE[0]!, psE.slice(1), { encoding: "utf8" }).stdout.includes(marker));
    // The rules in two halves. The sysctl half: both prefix lines ("kern.procargs" and the wider process-list
    // "kern.proc"). The pidinfo half: the procargs rule's own pidinfo lines and the process-info* in the
    // other-processes pair, which covers pidinfo too (so it is taken out here, the rest of that pair kept).
    const lines = serviceRules().split("\n");
    const isPrefix = (l: string) => l.includes('"kern.proc');
    const noPidinfo = (ls: string[]) => ls.filter((l) => !l.includes("process-info-pidinfo")).map((l) => l.replace("process-info* ", ""));
    const withLines = (ls: string[]) => without + "\n" + ls.join("\n");
    // Without either half, inside the profile, they read it too.
    const noRule = withLines(noPidinfo(lines.filter((l) => !isPrefix(l))));
    assert.ok(!noRule.includes("kern.proc") && !noRule.includes("process-info"));
    assert.ok(under(noRule, [bin, "procargs", String(pid)], s.project).out.includes(marker));
    // (/bin/ps itself is already refused exec by the base profile, so the probe is the real check; ps is asserted below as well.)
    assert.match(under(noRule, ps, s.project).out, /Operation not permitted/);
    // Each half alone leaves the read open: both are needed.
    const onlyPidinfo = withLines(lines.filter((l) => !isPrefix(l)));
    const onlyPrefix = withLines(noPidinfo(lines));
    assert.ok(onlyPidinfo.includes("(deny process-info-pidinfo)") && onlyPidinfo.includes("(deny signal process-info* ") && !onlyPidinfo.includes("kern.proc"));
    assert.ok(onlyPrefix.includes("kern.procargs") && onlyPrefix.includes('"kern.proc"') && !onlyPrefix.includes("process-info"));
    assert.ok(under(onlyPidinfo, [bin, "procargs", String(pid)], s.project).out.includes(marker), "pidinfo deny alone");
    assert.ok(under(onlyPrefix, [bin, "procargs", String(pid)], s.project).out.includes(marker), "prefix deny alone");
    // Inside, through the runner's own sandboxedExec: refused (EPERM = 1), and no marker anywhere.
    const p = await run([bin, "procargs", String(pid)]);
    assert.match(p.stdout, /^fail 1$/m, p.out);
    assert.ok(!p.out.includes(marker));
    for (const argv of [ps, psE]) {
      const r = await run(argv);
      assert.ok(!r.out.includes(marker), argv.join(" "));
    }
    // Its own arguments stay readable: exec keeps the shell's pid for the probe.
    const own = await run(["/bin/sh", "-c", `exec ${JSON.stringify(bin)} procargs $$`]);
    assert.match(own.stdout, /^ok \d+$/m, own.out);
    assert.ok(own.stdout.includes("procargs"));
    // So do its children's, and a sibling's (same sandbox): a node child it started, read by a second child.
    const kids = await run(["/bin/sh", "-c", `${JSON.stringify(process.execPath)} -e 'setTimeout(() => {}, 5000)' sibling-arg & k=$!; sleep 0.3; ${JSON.stringify(bin)} procargs $k; kill $k`]);
    assert.match(kids.stdout, /^ok \d+$/m, kids.out);
    assert.ok(kids.stdout.includes("sibling-arg"));
  } finally {
    sleeper.kill("SIGKILL");
    s.done();
  }
});

test("the process list is hidden: a process outside is neither listed nor readable, the check's own children still are readable", { skip: !hasCc && "no C compiler" }, async () => {
  const s = scratch();
  const outside = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  try {
    const bin = probe(s.project);
    const tmp = mkdtempSync(join(s.base, "t-"));
    const { without } = profiles(s.project, tmp);
    const pid = String(outside.pid);
    // Outside, and inside without the rules: listed and readable.
    assert.deepEqual(parse(execFileSync(bin, ["plist", pid], { encoding: "utf8" })), { listed: 1, entry: 1 });
    assert.deepEqual(parse(under(without, [bin, "plist", pid], s.project).out), { listed: 1, entry: 1 });
    // Inside, through the runner's own sandboxedExec: neither.
    const run = (command: string) => sandboxedExec(["/bin/sh", "-c", command], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home });
    const r = await run(`${JSON.stringify(bin)} plist ${pid}`);
    assert.deepEqual(parse(r.stdout), { listed: 0, entry: 0 }, r.out);
    // Its own child: the entry reads. (The whole list is refused, so even its own children are not listed.)
    const own = await run(`sleep 5 & k=$!; ${JSON.stringify(bin)} plist $k; kill $k`);
    assert.deepEqual(parse(own.stdout), { listed: 0, entry: 1 }, own.out);
  } finally {
    outside.kill();
    s.done();
  }
});

test("OrbStack's group container is closed to a check, whatever its team id", async () => {
  const s = scratch();
  try {
    const box = join(s.home, "Library/Group Containers/AB12CD34EF.dev.orbstack/data");
    const other = join(s.home, "Library/Group Containers/AB12CD34EF.example.notes");
    for (const d of [box, other]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "file"), "STAND-IN\n");
    }
    const run = (command: string) => sandboxedExec(["/bin/sh", "-c", command], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: s.home });
    const read = await run(`cat "${join(box, "file")}"`);
    assert.equal(read.ok, false, read.out);
    assert.match(read.out, /Operation not permitted/);
    assert.equal((await run(`ls "${join(box, "..")}"`)).ok, false, "the folder itself is closed");
    // Control: another app's group container next to it is still readable, so the refusal is this pattern's own.
    assert.equal((await run(`cat "${join(other, "file")}"`)).stdout, "STAND-IN\n");
  } finally {
    s.done();
  }
});

test("node --test, npm and git still run under the profile with the procargs rule", async () => {
  const s = scratch();
  try {
    writeFileSync(join(s.project, "a.test.js"), "import { test } from 'node:test'; import assert from 'node:assert'; test('adds', () => assert.equal(1 + 1, 2));\n");
    for (const n of ["b", "c", "d"]) writeFileSync(join(s.project, `${n}.test.js`), `import { test } from 'node:test'; import assert from 'node:assert'; test('${n}', async () => { await new Promise((r) => setTimeout(r, 50)); assert.ok(true); });\n`);
    writeFileSync(join(s.project, "package.json"), JSON.stringify({ name: "kiln", version: "1.0.0", type: "module", scripts: { test: "node --test", postversion: "node -e \"console.log('lifecycle-ran')\"" } }));
    const run = (command: string) => sandboxedExec(["/bin/sh", "-c", command], { projectPath: s.project, privatePaths: [], hubPort: 1, timeoutMs: 60_000, maxBuffer: 1 << 20, home: s.home });
    for (const [command, want] of [["node --test a.test.js b.test.js c.test.js d.test.js 2>&1", /pass 4/], ["npm test 2>&1", /pass 4/], ["npm run postversion 2>&1", /lifecycle-ran/], ["node --test a.test.js 2>&1", /pass 1/], ["npm --version", /^\d+\.\d+/m], ["git --version", /git version/]] as const) {
      const r = await run(command);
      assert.ok(r.ok, `${command}\n${r.out}`);
      assert.match(r.stdout, want, command);
    }
  } finally {
    s.done();
  }
});
