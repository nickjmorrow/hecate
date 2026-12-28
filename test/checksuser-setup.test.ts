// checks-user/setup and checks-user/uninstall, only ever as a DRY RUN or refused early (never a real run: nobody runs
// sudo here). Test settings (HC_TEST_*: a path prefix, stand-ins for dscl, xcode-select and defaults) work only with
// --dry-run; the real run refuses them. Every script run here is started under a Seatbelt profile that refuses every
// file write outside a test folder, every launch of sudo, visudo, sysadminctl and the tools that change files or
// users, and the network: a dry run that tried any of it would fail, not change something.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { SOURCE } from "./checksuser-rig.ts";

const me = userInfo().username;
const SETUP = join(SOURCE, "setup");
const UNINSTALL = join(SOURCE, "uninstall");

interface Fix {
  base: string;
  prefix: string;
  fake: string;
  log: string;
  cleanup(): void;
}

/** A stand-in for ps: answers `-o ruid=,pid=` and `-o pid=,ruid=,command=` from rows of [pid, real uid, command]. */
function fakePs(dir: string, rows: [number, number, string][], exit = 0): string {
  const p = join(dir, "fakeps");
  // (printf, not a here-document: the dry runs' profile refuses the temp file a here-document needs.)
  const two = rows.map(([pid, uid]) => JSON.stringify(`${String(uid).padStart(5)} ${String(pid).padStart(5)}`)).join(" ");
  const three = rows.map(([pid, uid, cmd]) => JSON.stringify(`${String(pid).padStart(5)} ${String(uid).padStart(5)} ${cmd}`)).join(" ");
  writeFileSync(p, `#!/bin/sh\ncase "$*" in *command=*) printf '%s\\n' ${three};; *) printf '%s\\n' ${two};; esac\nexit ${exit}\n`, { mode: 0o755 });
  return p;
}

/** A prefix folder standing in for /, stand-in dscl/xcode-select/defaults, and a profile that refuses everything that changes anything. */
function fix(): Fix {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "hecate-setup-")));
  const prefix = join(base, "root");
  const fake = join(base, "fake");
  mkdirSync(prefix);
  mkdirSync(fake);
  const log = join(base, "dscl.log");
  writeFileSync(log, "");
  // dscl: records are files "<Users|Groups>__<name>" of "Attr: value" lines in fake/; the lists are fake/list_<Users|Groups>.
  writeFileSync(
    join(fake, "dscl"),
    [
      "#!/bin/sh",
      `echo "$*" >> ${JSON.stringify(log)}`,
      `D=${JSON.stringify(fake)}`,
      'case "$1 $2" in ". -list") f="$D/list_$(echo "$3" | tr -d /)"; [ -f "$f" ] && cat "$f"; exit 0;; esac',
      'if [ "$1 $2" = ". -read" ]; then',
      '  rec=$(echo "$3" | sed "s#^/##; s#/#__#")',
      '  [ -f "$D/$rec" ] || exit 56',
      '  if [ -n "${4:-}" ]; then awk -v a="$4:" -v n="dsAttrTypeNative:$4:" \'index($0,a)==1||index($0,n)==1{p=1;print;next} p&&!/^[A-Za-z][A-Za-z0-9:_.-]*:/{print;next} {p=0}\' "$D/$rec"; else cat "$D/$rec"; fi',
      "  exit 0",
      "fi",
      'echo "dscl: unexpected call: $*" >&2; exit 99',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  writeFileSync(join(fake, "xcode-select"), "#!/bin/sh\necho /Applications/Xcode.app/Contents/Developer\n", { mode: 0o755 });
  writeFileSync(join(fake, "defaults"), "#!/bin/sh\necho 27.0\n", { mode: 0o755 });
  // (ps is a setuid program the profile that refuses writes cannot launch: dry runs read the process list from this stand-in, which lists nothing.)
  writeFileSync(join(fake, "ps"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(fake, "list_Users"), "daemon 1\n");
  writeFileSync(join(fake, "list_Groups"), "wheel 0\n");
  return { base, prefix, fake, log, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const profile = (f: Fix) =>
  [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (subpath ${JSON.stringify(f.base)}))`,
    '(deny process-exec (literal "/usr/bin/sudo") (literal "/usr/sbin/visudo") (literal "/usr/sbin/sysadminctl") (literal "/usr/sbin/chown") (literal "/bin/chmod") (literal "/usr/bin/install") (literal "/bin/mv") (literal "/bin/rm") (literal "/bin/mkdir") (literal "/bin/cp") (literal "/usr/sbin/dseditgroup") (literal "/usr/bin/pkill") (literal "/bin/kill") (literal "/usr/bin/xcodebuild") (literal "/bin/rmdir") (literal "/usr/bin/touch") (literal "/bin/ln"))',
    "(deny network*)",
  ].join("\n");

function run(f: Fix, script: string, args: string[], env: Record<string, string> = {}, opts: { hooks?: boolean } = {}) {
  const profilePath = join(f.base, "profile.sb");
  writeFileSync(profilePath, profile(f));
  const hooks =
    opts.hooks === false
      ? {}
      : { HC_TEST_PREFIX: f.prefix, HC_TEST_DSCL: join(f.fake, "dscl"), HC_TEST_XCODE_SELECT: join(f.fake, "xcode-select"), HC_TEST_DEFAULTS: join(f.fake, "defaults"), HC_TEST_PS: join(f.fake, "ps"), HC_TEST_USER: me };
  const r = spawnSync("/usr/bin/sandbox-exec", ["-f", profilePath, "/bin/sh", script, ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...hooks, ...env }, timeout: 60_000 });
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}

const record = (f: Fix, kind: "Users" | "Groups", name: string, lines: string[]) => writeFileSync(join(f.fake, `${kind}__${name}`), lines.join("\n") + "\n");
const goodUser = ["RecordName: _hecatecheck", "UniqueID: 460", "PrimaryGroupID: 460", "UserShell: /usr/bin/false", "NFSHomeDirectory: /private/var/hecate-check/home", "RealName:", " Hecate checks", "Password: *", "IsHidden: 1", "GeneratedUID: ABC"];
// The shape dscl really gives for the records setup made (read from a Mac that ran it; every value here is made up): macOS
// adds the native IsHidden (dscl stores IsHidden under that name), the record daemon's version, and for the user a policy plist.
const policyPlist = (...keys: string[]) => [
  "dsAttrTypeNative:accountPolicyData:",
  ' <?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  "<dict>",
  ...keys.flatMap((k) => [`\t<key>${k}</key>`, "\t<real>1700000000.5</real>"]),
  "</dict>",
  "</plist>",
  "",
];
const realUser = [...policyPlist("creationTime"), "dsAttrTypeNative:IsHidden: 1", "dsAttrTypeNative:record_daemon_version: 10030000", "AppleMetaNodeLocation: /Local/Default", "GeneratedUID: 00000000-0000-4000-8000-000000000001", "NFSHomeDirectory: /private/var/hecate-check/home", "Password: *", "PrimaryGroupID: 460", "RealName:", " Hecate checks", "RecordName: _hecatecheck", "RecordType: dsRecTypeStandard:Users", "UniqueID: 460", "UserShell: /usr/bin/false"];
const realGroup = ["dsAttrTypeNative:record_daemon_version: 10030000", "AppleMetaNodeLocation: /Local/Default", "GeneratedUID: 00000000-0000-4000-8000-000000000002", "Password: *", "PrimaryGroupID: 460", "RealName:", " Hecate checks", "RecordName: _hecatecheck", "RecordType: dsRecTypeStandard:Groups"];
const goodGroup = ["RecordName: _hecatecheck", "PrimaryGroupID: 460", "Password: *", "RealName:", " Hecate checks"];

/** The digest the scripts print and the one-line command checks: each file hashed with its name, then that list. */
const digestOf = (dir: string) => {
  const list = ["check.sb", "run", "setup", "uninstall"].map((n) => `${createHash("sha256").update(readFileSync(join(dir, n))).digest("hex")}  ${n}\n`).join("");
  return createHash("sha256").update(list).digest("hex");
};

test("the setup dry run prints the plan and the two sudoers lines verbatim, and the digest of what would run as root", () => {
  const f = fix();
  try {
    const r = run(f, SETUP, ["--dry-run"]);
    assert.equal(r.code, 0, r.out);
    // The two lines, character for character (use_pty is sudo's default, written out against a global !use_pty; one runas, no group).
    assert.ok(r.out.includes("      | Defaults!/usr/local/libexec/hecate-check/run env_reset, !env_keep, !setenv, use_pty\n"), r.out);
    assert.ok(r.out.includes(`      | ${me} ALL = (_hecatecheck) NOPASSWD: /usr/local/libexec/hecate-check/run ""\n`), r.out);
    // Every step, in order.
    const order = ["1. The group and the user", "2. The checks user's folders", "3. The wrapper", "4. The sudoers rule", "5. Checks afterwards"].map((s) => r.out.indexOf(s));
    assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), r.out);
    for (const s of [
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck UniqueID 460",
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck PrimaryGroupID 460",
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck UserShell /usr/bin/false",
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck IsHidden 1",
      "would run: /usr/bin/dscl . -create /Groups/_hecatecheck PrimaryGroupID 460",
      `would run: /usr/sbin/chown -h ${me}:_hecatecheck /private/var/hecate-check/inbox`,
      "would run: /bin/mkdir -m 0700 /private/var/hecate-check/home/results",
      "would run: /usr/sbin/chown -h _hecatecheck:_hecatecheck /private/var/hecate-check/home/results",
      "would run: /usr/sbin/chown -h _hecatecheck:_hecatecheck /private/var/hecate-check/home/work",
      "/bin/chmod -h 2750 /private/var/hecate-check/inbox",
      "would run: /bin/chmod +a 'user:" + me + " allow list,search,read,readattr,readextattr,readsecurity,delete,delete_child,file_inherit,directory_inherit' /private/var/hecate-check/home",
      "OWNER_UID=" + userInfo().uid,
    ]) assert.ok(r.out.includes(s), s);
    assert.ok(!/NFSHomeDirectory \/Users/.test(r.out) && !r.out.includes("sysadminctl "), "dscl, not sysadminctl; the home is the checks user's own");
    // The digest: each of the four files hashed with its name, then the list; the one command checks the same value.
    const digest = digestOf(SOURCE);
    assert.ok(r.out.includes(`digest:       ${digest} `), r.out);
    assert.ok(r.out.includes(`= ${digest} ]`), "the one command checks this digest on the copy");
    // One command, on one line, starting with sudo; every program in it is a full path.
    // Two commands: the setup one, and (to update an install that is there) the same with --update.
    const lines = r.out.split("\n").filter((l) => l.startsWith("  /usr/bin/sudo /bin/sh -c '"));
    assert.equal(lines.length, 2, r.out);
    assert.ok(lines[0].endsWith(` sh ${SOURCE}`) && lines[1].endsWith(` sh ${SOURCE}`), "the folder to copy from is the last word");
    assert.doesNotMatch(r.out, /--expect/);
    assert.ok(lines[0].includes("/usr/bin/mktemp -d /private/var/root/hecate-checks-user.XXXXXX") && lines[0].includes('/bin/sh "$d/c/setup"; rc='));
    assert.ok(lines[1].includes('/bin/sh "$d/c/setup" --update; rc='));
    assert.equal(lines[1].replace(' --update;', ";"), lines[0], "the update command differs only by --update");
    // The copy's folder is made with umask 077 and mkdir -m 700.
    for (const l of lines) assert.ok(l.startsWith("  /usr/bin/sudo /bin/sh -c 'umask 077; d=$(") && l.includes('/bin/mkdir -m 700 "$d/c"'), l);
    // With --update: only the update command, and the plan says so.
    const up = run(f, SETUP, ["--dry-run", "--update"]);
    assert.equal(up.code, 0, up.out);
    const ul = up.out.split("\n").filter((l) => l.startsWith("  /usr/bin/sudo /bin/sh -c '"));
    assert.equal(ul.length, 1, up.out);
    assert.ok(ul[0].includes('"$d/c/setup" --update; rc='));
    assert.doesNotMatch(up.out, /never replaced in/, "the text says what the code does: the rule is replaced if the sudo -l check passes");
    assert.match(up.out, /replaces the installed wrapper, profile, config and sudoers rule that differ/);
    // Which commit these files came from is printed (the repo's own checkout, which may or may not have changes now).
    assert.match(r.out, /from commit: {2}(?:[0-9a-f]{40}|not a git checkout)/);
    assert.doesNotMatch(r.out, /THE REAL CHECK/);
    assert.match(r.out, /come from the very files being checked/);
    assert.match(r.out, /its wrapper, profile, config or sudoers rule differ/);
  } finally {
    f.cleanup();
  }
});

test("dscl order: no password and no shell first, the uid last", () => {
  const f = fix();
  try {
    const r = run(f, SETUP, ["--dry-run"]);
    const at = (s: string) => {
      const i = r.out.indexOf(s);
      assert.ok(i >= 0, s);
      return i;
    };
    const user = ["-create /Users/_hecatecheck Password '*'", "-create /Users/_hecatecheck UserShell /usr/bin/false", "-create /Users/_hecatecheck IsHidden 1", "-create /Users/_hecatecheck PrimaryGroupID 460", "-create /Users/_hecatecheck UniqueID 460"].map(at);
    assert.deepEqual([...user].sort((a, b) => a - b), user);
    assert.ok(at("-create /Users/_hecatecheck\n") < user[0], "the record is made, then closed, then given its uid");
    assert.ok(at("-create /Groups/_hecatecheck Password '*'") < at("-create /Groups/_hecatecheck PrimaryGroupID 460"));
  } finally {
    f.cleanup();
  }
});

/** A profile for running the printed command: writes only under the test's folder; sudo, visudo, chown, install and the user tools refused; no network. (It must let cp, mkdir and rm run: the command copies and removes inside the folder.) */
function copyProfile(f: Fix): string {
  const p = join(f.base, "copy.sb");
  writeFileSync(
    p,
    ["(version 1)", "(allow default)", "(deny file-write*)", `(allow file-write* (literal "/dev/null") (literal "/dev/dtracehelper") (subpath ${JSON.stringify(f.base)}))`, '(deny process-exec (literal "/usr/bin/sudo") (literal "/usr/sbin/visudo") (literal "/usr/sbin/sysadminctl") (literal "/usr/sbin/chown") (literal "/usr/bin/install") (literal "/usr/bin/pkill") (literal "/bin/launchctl"))', "(deny network*)"].join("\n"),
  );
  return p;
}

/** The printed one-line command with its sudo dropped and root's folder swapped for a folder of the test's own. */
function printedCommand(out: string, which: "setup" | "uninstall", fakeRoot: string): string {
  const line = out.split("\n").find((l) => l.startsWith("  /usr/bin/sudo /bin/sh -c '"));
  assert.ok(line, `${which}: no command printed\n${out}`);
  return line.replace(/^ {2}\/usr\/bin\/sudo /, "").replaceAll("/private/var/root", fakeRoot);
}

test("the one command: it copies the four files, checks the digest on the COPY before anything of the copy runs, and removes the copy", () => {
  const f = fix();
  try {
    // A copy of the repo's folder, so the test can change a file in it.
    const repo = join(f.base, "repo");
    mkdirSync(repo);
    for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(repo, n), readFileSync(join(SOURCE, n)));
    const fakeRoot = join(f.base, "var-root");
    mkdirSync(fakeRoot, { mode: 0o700 });
    for (const which of ["setup", "uninstall"] as const) {
      const dry = run(f, join(repo, which), ["--dry-run"]);
      assert.equal(dry.code, 0, dry.out);
      const cmd = printedCommand(dry.out, which, fakeRoot);
      const go = (c: string) => spawnSync("/usr/bin/sandbox-exec", ["-f", copyProfile(f), "/bin/sh", "-c", c], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 60_000 });
      // The digest matches: the copy's script is started (and, run as a person who is not root, refuses to do a real run from a copy that is not under /private/var/root).
      const ok = go(cmd);
      assert.equal(ok.status, 2, `${which}: ${ok.stdout}${ok.stderr}`);
      assert.match(ok.stderr, new RegExp(`${which}: a real run starts only from the one command`), ok.stderr);
      assert.match(ok.stderr, /hecate-checks-user\.[A-Za-z0-9]{6}\/c is not one/, "it was started from the copy");
      assert.deepEqual(spawnSync("/bin/ls", ["-A", fakeRoot], { encoding: "utf8" }).stdout, "", "the copy is removed afterwards");
      // A file changed after the dry run: nothing of the copy runs, and the copy is removed.
      writeFileSync(join(repo, "run"), readFileSync(join(repo, "run"), "utf8") + "# changed after the dry run\n");
      const bad = go(cmd);
      assert.equal(bad.status, 1, `${which}: ${bad.stdout}${bad.stderr}`);
      assert.match(bad.stderr, /the files changed since the dry run; nothing was run/);
      assert.doesNotMatch(bad.stderr, /a real run starts only/, "the copy's script never ran");
      assert.deepEqual(spawnSync("/bin/ls", ["-A", fakeRoot], { encoding: "utf8" }).stdout, "");
      writeFileSync(join(repo, "run"), readFileSync(join(SOURCE, "run")));
    }
  } finally {
    f.cleanup();
  }
});

test("the one command's copy folder has mode 0700 (what setup and uninstall require) even under sudo's umask 022", () => {
  const f = fix();
  try {
    const fakeRoot = join(f.base, "var-root");
    mkdirSync(fakeRoot, { mode: 0o700 });
    for (const which of ["setup", "uninstall"] as const) {
      const dry = run(f, which === "setup" ? SETUP : UNINSTALL, ["--dry-run"]);
      const cmd = printedCommand(dry.out, which, fakeRoot);
      // The copy step with the path substitution above; instead of running the copy's script, report the modes setup requires.
      const probe = (c: string) => {
        const swapped = c.replace(`/bin/sh "$d/c/${which}"`, 'echo "MODES $(/usr/bin/stat -f %Lp "$d" "$d/c")"');
        assert.notEqual(swapped, c, "the probe replaced the start of the copy's script");
        // sudo's own umask is 022: the shell the command starts in has it.
        const r = spawnSync("/usr/bin/sandbox-exec", ["-f", copyProfile(f), "/bin/sh", "-c", `umask 022; ${swapped}`], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 60_000 });
        return r.stdout.match(/MODES (\d+)\s+(\d+)/)?.slice(1, 3).join(" ") ?? `no modes: ${r.stdout}${r.stderr}`;
      };
      assert.equal(probe(cmd), "700 700", `${which}: both folders are mode 0700`);
      // The control: without the umask line and mkdir -m, the same step under umask 022 leaves the copy folder 0755 (the round-2 failure).
      assert.equal(probe(cmd.replace("umask 077; ", "").replace("/bin/mkdir -m 700 ", "/bin/mkdir ")), "700 755", `${which}: the control shows the failure the fix prevents`);
    }
  } finally {
    f.cleanup();
  }
});

test("the digest hashes each file with its name: moving bytes from one file to another changes it", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-digest-")));
  try {
    for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(dir, n), `${n}\n`);
    const before = digestOf(dir);
    const concat = () => createHash("sha256").update(["check.sb", "run", "setup", "uninstall"].map((n) => readFileSync(join(dir, n))).reduce((a, b) => Buffer.concat([a, b]))).digest("hex");
    const plainBefore = concat();
    // The same bytes in the same order, a byte moved from one file to the next: a plain hash of the concatenation would not notice.
    writeFileSync(join(dir, "run"), "ru");
    writeFileSync(join(dir, "setup"), "n\nsetup\n");
    assert.equal(concat(), plainBefore, "(the concatenation alone is unchanged)");
    assert.notEqual(digestOf(dir), before, "but the digest is");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the sudo -l comparison: exactly one new line, the rule setup writes, and nothing lost", () => {
  const f = fix();
  try {
    // sudo's real shape for a Defaults!<command> entry: the Defaults section, with its own header and an indented line, comes
    // between the "Matching Defaults" block and the "User ... may run" section; blank lines between the blocks.
    const top = ["Matching Defaults entries for me on host:", "    env_reset, mail_badpass", ""];
    const hdr = `Runas and Command-specific defaults for ${me}:`;
    const def = "    Defaults!/usr/local/libexec/hecate-check/run env_reset, !env_keep, !setenv, use_pty";
    const cmds = ["User me may run the following commands on host:", "    (ALL) ALL"];
    const rule = '    (_hecatecheck) NOPASSWD: /usr/local/libexec/hecate-check/run ""';
    const before = [...top, ...cmds];
    const real = [...top, hdr, def, "", ...cmds, rule];
    const PASS = /: PASS/;
    const cases: [string, string[], RegExp, ("keep" | "update")?, string[]?][] = [
      // First install: exactly the header, the Defaults line, the rule and blank lines.
      ["first install, sudo's real shape", real, PASS],
      ["the rule without the empty-argument mark", [...top, hdr, def, "", ...cmds, rule.replace(' ""', "")], PASS],
      ["extra spaces and another order of the options", [...top, hdr, "  Defaults!/usr/local/libexec/hecate-check/run   use_pty,  !setenv ,!env_keep,env_reset", "", ...cmds, rule], PASS],
      ["no change at all", before, /FAIL: sudo -l shows 0 new rule lines/],
      ["the rule without its Defaults line", [...before, rule], /FAIL: sudo -l shows 0 new Defaults lines/],
      ["the Defaults line without the rule", [...top, hdr, def, "", ...cmds], /FAIL: sudo -l shows 0 new rule lines/],
      ["no header", [...top, def, "", ...cmds, rule], /FAIL: sudo -l shows the Defaults line without its header/],
      ["an extra option on the Defaults line", [...top, hdr, def + ", !authenticate", "", ...cmds, rule], /FAIL: sudo -l shows a new line that is neither/],
      ["a missing option", [...top, hdr, def.replace(", use_pty", ""), "", ...cmds, rule], /FAIL: sudo -l shows a new line that is neither/],
      ["a doubled option", [...top, hdr, def + ", use_pty", "", ...cmds, rule], /FAIL: sudo -l shows a new line that is neither/],
      ["a Defaults line for another command", [...top, hdr, def, "    Defaults!/usr/bin/other !authenticate", "", ...cmds, rule], /FAIL: sudo -l shows a new line that is neither/],
      ["a Defaults line for another user's header", [...top, "Runas and Command-specific defaults for root:", def, "", ...cmds, rule], /FAIL: sudo -l shows a new line that is neither/],
      ["two new rules", [...real, "    (ALL) NOPASSWD: ALL"], /FAIL: sudo -l shows a new line that is neither/],
      ["another rule instead", [...top, hdr, def, "", ...cmds, "    (root) NOPASSWD: /usr/local/libexec/hecate-check/run"], /FAIL: sudo -l shows a new line that is neither/],
      ["a wider runas", [...top, hdr, def, "", ...cmds, rule.replace("(_hecatecheck)", "(ALL)")], /FAIL: sudo -l shows a new line that is neither/],
      ["a new default along with the rule", [...real, "    !authenticate"], /FAIL: sudo -l shows a new line that is neither/],
      ["a line lost", [...top.slice(0, 2), hdr, def, "", ...cmds.slice(0, 1), rule], /FAIL: sudo -l lost lines/],
      // The rule was installed already (a second run): nothing may change, and no change must not be a failure.
      ["re-run: no change", real, PASS, "keep", real],
      ["re-run: the Defaults line changed", [...top, hdr, def.replace("use_pty", "!use_pty"), "", ...cmds, rule], /FAIL: sudo -l shows a new line that is neither|FAIL: sudo -l lost lines/, "keep", real],
      ["re-run: a line gone", [...top, ...cmds], /FAIL: sudo -l lost lines/, "keep", real],
      ["re-run: something new", [...real, "    (ALL) NOPASSWD: ALL"], /FAIL: sudo -l shows a new line that is neither/, "keep", real],
      // An update: an older version of our own lines is replaced by the new one; nothing else may move.
      ["update: old Defaults line replaced", real, PASS, "update", [...top, hdr, "    Defaults!/usr/local/libexec/hecate-check/run env_reset, !env_keep, !setenv", "", ...cmds, rule]],
      ["update: old rule replaced", real, PASS, "update", [...top, hdr, def, "", ...cmds, "    (_hecatecheck : _hecatecheck) NOPASSWD: /usr/local/libexec/hecate-check/run \"\""]],
      ["update: another line lost", [...top.slice(0, 2), hdr, def, "", ...cmds.slice(0, 1), rule], /FAIL: sudo -l lost lines that are not the wrapper's/, "update", [...top, hdr, def, "", ...cmds, rule]],
      ["update: a new wider rule", [...real, "    (ALL) NOPASSWD: ALL"], /FAIL: sudo -l shows a new line that is neither/, "update", [...top, hdr, def, "", ...cmds, rule]],
      ["update: the new rule missing", [...top, hdr, def, "", ...cmds], /FAIL: after the update sudo -l shows 0 rule lines/, "update", [...top, hdr, def, "", ...cmds, rule]],
    ];
    for (const [name, after, want, mode, was] of cases) {
      writeFileSync(join(f.base, "before.txt"), (was ?? before).join("\n") + "\n");
      writeFileSync(join(f.base, "after.txt"), after.join("\n") + "\n");
      const r = run(f, SETUP, ["--dry-run"], { HC_TEST_SUDOL_BEFORE: join(f.base, "before.txt"), HC_TEST_SUDOL_AFTER: join(f.base, "after.txt"), ...(mode ? { HC_TEST_SUDOL_KEEP: mode } : {}) });
      assert.equal(r.code, 0, `${name}: ${r.out}`);
      assert.match(r.out, want, name);
    }
    // The hooks are for a dry run only.
    assert.match(run(f, SETUP, [], { HC_TEST_SUDOL_BEFORE: "/x" }, { hooks: false }).out, /works only with --dry-run/);
  } finally {
    f.cleanup();
  }
});

test("a link where the repo's run or check.sb should be is refused, not installed", () => {
  const f = fix();
  try {
    const repo = join(f.base, "repo");
    mkdirSync(repo);
    for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(repo, n), readFileSync(join(SOURCE, n)));
    writeFileSync(join(f.base, "elsewhere"), readFileSync(join(SOURCE, "run")));
    spawnSync("/bin/rm", [join(repo, "run")]);
    symlinkSync(join(f.base, "elsewhere"), join(repo, "run"));
    refused(run(f, join(repo, "setup"), ["--dry-run"]), /run in .* is not a plain file/);
  } finally {
    f.cleanup();
  }
});

test("setup's real-only parts: the self-test job is built as the owner, never as root; any failed check removes the sudoers rule again", () => {
  const setup = readFileSync(SETUP, "utf8");
  const block = setup.slice(setup.indexOf("mkjob() {"), setup.indexOf("dropjob() {"));
  assert.match(block, /\/usr\/bin\/sudo -n -u "\$OWNER" \/bin\/sh -c 'umask 027; /);
  assert.doesNotMatch(block, /\/usr\/sbin\/chown|chmod 0750|> "\$_j/, "no root write or chown into his inbox");
  assert.match(setup, /dropjob\(\) \{[^}]*sudo -n -u "\$OWNER" \/bin\/rm -rf[^}]*sudo -n -u "\$USER_NAME" \/bin\/rm -rf/s);
  // The temp folder the self-test writes to is the checks user's own, asked from inside the sandbox.
  assert.match(setup, /getconf DARWIN_USER_TEMP_DIR/);
  assert.doesNotMatch(setup, /\$TMPDIR\/t/);
  // A failed check removes the rule, and says so.
  assert.match(setup, /if \[ "\$FAILED" = 1 \]; then\n[^\n]*\n\s*\/bin\/rm -f "\$SUDOERS_FILE"\n\s*echo "A check failed, so the sudoers rule was REMOVED again/);
  // The before listing is taken before anything is installed.
  assert.ok(setup.indexOf('SUDOL_BEFORE=$(/usr/bin/sudo -l -U "$OWNER"') < setup.indexOf("1. The group and the user"));
});

test("an interrupted setup removes the sudoers rule once it is installed; passing every check clears the guard", () => {
  const setup = readFileSync(SETUP, "utf8");
  // The guard is set before the rule is moved into place (and on a re-run where it is there already), and cleared only after the checks.
  const guard = `trap '/bin/rm -f "$SUDOERS_FILE" "$SUDOERS_FILE.new"; log_end' EXIT`;
  assert.ok(setup.includes(guard));
  assert.ok(setup.indexOf(guard) < setup.indexOf('act /bin/mv -f "$SUDOERS_FILE.new" "$SUDOERS_FILE"'));
  // The clear swaps the guard for log_end alone (which ends the log and removes nothing).
  const clear = "trap - INT TERM HUP\n  trap 'log_end' EXIT";
  assert.ok(setup.lastIndexOf(clear) > setup.indexOf('if [ "$FAILED" = 1 ]; then'));
  // One clear: the end, after every check passed (the lock wait before step 1 arms no removing guard at all).
  assert.equal(setup.split(clear).length - 1, 1);
  // Behaviour of the guard as written: an exit, TERM, INT and HUP each remove the file; the cleared guard leaves it.
  const exitTrap = /trap '\/bin\/rm -f "\$SUDOERS_FILE"; log_end' EXIT\n\s*trap 'exit 1' INT TERM HUP/.exec(setup)?.[0] ?? "";
  assert.ok(exitTrap, "the re-run branch sets the same guard");
  // On a re-run or update (the rule is installed already) the guard comes BEFORE step 1, not at step 4: an interrupt after
  // the wrapper was replaced must not leave the new, untested wrapper reachable through the rule.
  const early = setup.indexOf(exitTrap);
  assert.ok(early > setup.indexOf('echo "Preflight passed."') && early < setup.indexOf('echo "1. The group and the user'), "set before step 1");
  assert.match(setup.slice(setup.lastIndexOf("\nif ", early), early), /^\nif \[ "\$DRY" = 0 \] && \[ "\$SUDOERS_STATE" = ok \]; then/);
  assert.equal(setup.indexOf(exitTrap, early + 1), -1, "and not again later");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-trap-")));
  try {
    for (const how of ["exit 1", "kill -TERM $$; sleep 1", "kill -INT $$; sleep 1", "kill -HUP $$; sleep 1"]) {
      const file = join(dir, "hecate-check");
      writeFileSync(file, "rule\n");
      spawnSync("/bin/sh", ["-c", `log_end() { :; }\nSUDOERS_FILE=${file}\n${exitTrap}\n${how}`]);
      assert.ok(!existsSync(file), `${how}: removed`);
    }
    writeFileSync(join(dir, "kept"), "rule\n");
    spawnSync("/bin/sh", ["-c", `log_end() { :; }\nSUDOERS_FILE=${join(dir, "kept")}\n${exitTrap}\ntrap - INT TERM HUP\ntrap 'log_end' EXIT\nexit 0`]);
    assert.ok(existsSync(join(dir, "kept")), "a cleared guard leaves it");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a re-run while Hecate runs a Swift check is refused before anything changes, and the self-test signals only its own sudo, with deadlines instead of fixed sleeps", () => {
  const setup = readFileSync(SETUP, "utf8");
  // The refusal: extracted and run against a stand-in ps (rows of pid, real uid, command line).
  const block = setup.slice(setup.indexOf("uid_pids() {"), setup.indexOf("if [ \"$DRY\" = 0 ]; then\n  # BEGIN REAL-ONLY (reached only when DRY is 0)\n  SUDOL_BEFORE"));
  assert.ok(block.includes("running_checks()") && block.includes("LEFTOVER=$_list"));
  assert.ok(setup.indexOf("running_checks()") < setup.indexOf('echo "Preflight passed."'), "decided with the other preflight problems, before anything is printed or changed");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-busy-")));
  try {
    const attempt = (rows: [number, number, string][], psExit = 0) => {
      const ps = fakePs(dir, rows, psExit);
      const script = `ID=460; USER_NAME=_hecatecheck; WRAPPER_PATH=/usr/local/libexec/hecate-check/run; PS_BIN=${ps}; PROBLEMS=""\nproblem() { PROBLEMS="$PROBLEMS\\n  - $1"; }\n${block}\nprintf '%s|LEFT=%s' "$PROBLEMS" "$LEFTOVER"`;
      return spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" }).stdout;
    };
    const base: [number, number, string][] = [[1, 0, "/sbin/launchd"], [100, 501, "/usr/bin/login"]];
    assert.equal(attempt(base), "|LEFT=", "no process of the checks user, no sudo: nothing to refuse");
    // A per-user agent macOS started for the checks user is NOT a check: no refusal, and it is listed to be ended.
    assert.equal(attempt([...base, [33880, 460, "/usr/sbin/distnoted agent"]]), "|LEFT=33880 ");
    assert.equal(attempt([...base, [33880, 460, "/usr/sbin/distnoted agent"], [33881, 460, "/usr/sbin/cfprefsd agent"]]), "|LEFT=33880 33881 ");
    // A running check is: the wrapper itself (a process of the checks user naming it) or a sudo starting it, whoever owns the sudo.
    assert.match(attempt([...base, [4242, 460, "/bin/sh /usr/local/libexec/hecate-check/run"]]), /a Swift check is running \(processes: 4242 \): stop Hecate's checks first/);
    assert.match(attempt([...base, [9876, 0, "sudo -n -u _hecatecheck -- /usr/local/libexec/hecate-check/run"]]), /a Swift check is running \(processes: 9876 \)/);
    assert.match(attempt([...base, [9877, 501, "sudo -n -u _hecatecheck -- /usr/local/libexec/hecate-check/run"], [33880, 460, "/usr/sbin/distnoted agent"]]), /processes: 9877 \)[^|]*\|LEFT=33880 /);
    // A ps that fails counts as busy, even when its output looks clean; an empty list from a ps that exited 0 is clean.
    assert.match(attempt(base, 1), /a Swift check is running \(processes: \(the process list could not be read\)/);
    assert.equal(attempt([]), "|LEFT=");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The self-test's SIGTERM goes to the PID of its own sudo ($!), never to whatever pgrep finds by name.
  const self = setup.slice(setup.indexOf("JID2=$("), setup.indexOf('dropjob "$JID2"'));
  assert.match(self, /\/usr\/bin\/sudo -n -u "\$USER_NAME" -- "\$WRAPPER_PATH" >\/dev\/null 2>&1 &\n\s*SPID=\$!/);
  assert.match(self, /\/bin\/kill -TERM "\$SPID"/);
  assert.doesNotMatch(self, /pgrep -f "\^?\/usr\/bin\/sudo/);
  assert.doesNotMatch(self, /for p in \$\(/);
  // Deadlines: it polls until the job's command runs and until nothing is left, and has no fixed sleeps of 4 or 5 seconds.
  assert.match(self, /while \[ "\$_t" -lt 100 \][^\n]*sleep 120/);
  assert.match(self, /while \[ -n "\$left" \] && \[ "\$_t" -lt 150 \]/);
  assert.match(self, /left=\$\(running_checks "sleep 120"\)/);
  assert.match(self, /"\$left" = "\?" \][^\n]*could not be read/);
  assert.doesNotMatch(self, /\/bin\/ps /);
  assert.doesNotMatch(self, /\/bin\/sleep [45]\b/);
});

test("setup holds the wrapper's lock (home/.lock) from before step 1 to after step 4, never creates it, and a refusal leaves the sudoers rule alone", () => {
  const setup = readFileSync(SETUP, "utf8");
  const a = setup.indexOf('LOCK_DIR=""; LOCK_PID=""');
  const b = setup.indexOf("  if ! hold_lock; then");
  const fns = setup.slice(a, b);
  // Order: guard, then lock, then step 1; the lock is released after the sudoers step and before the self-test.
  // The removing guard is armed only after the lock is held (replacement starts), not during the wait.
  const guardAt = setup.indexOf("trap 'exit 1' INT TERM HUP");
  assert.ok(b < guardAt && guardAt < setup.indexOf('echo "1. The group and the user'));
  assert.ok(!/EXIT/.test(fns.slice(0, fns.indexOf("lock_alive"))), "nothing in hold_lock is an EXIT guard");
  assert.ok(setup.indexOf("\n  release_lock\n") > setup.indexOf('echo "4. The sudoers rule') && setup.indexOf("\n  release_lock\n") < setup.indexOf('echo "5. Checks afterwards"'));
  // The refusal clears the guard traps before it exits, so the installed rule is not removed.
  assert.match(setup.slice(b, b + 500), /nothing was changed and the sudoers rule was left as it was[^\n]*\n\s*exit 1/);
  assert.doesNotMatch(setup.slice(b, setup.indexOf("# END REAL-ONLY", b)), /rm -f "\$SUDOERS_FILE"/, "a refusal never removes the rule");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-lock-")));
  try {
    const hc = join(dir, "hc");
    mkdirSync(join(hc, "home"), { recursive: true });
    const lock = join(hc, "home", ".lock");
    const sh = (script: string) => spawnSync("/bin/sh", ["-c", `HC_ROOT=${hc}\n${fns.replaceAll("/private/var/root/hecate-lock", join(dir, "hecate-lock")).replaceAll("-t 20", "-t 1").replaceAll('"$_t" -lt 120', '"$_t" -lt 15')}\n${script}`], { encoding: "utf8" });
    // No lock file: nothing is taken and nothing is created.
    const none = sh('hold_lock; echo "rc=$? dir=[$LOCK_DIR]"; release_lock');
    assert.match(none.stdout, /rc=0 dir=\[\]/, none.stderr);
    assert.ok(!existsSync(lock), "a root-owned lock file must not be made");
    // Lock file there: held until released, then free; the holder's folder is gone.
    writeFileSync(lock, "");
    const held = sh(`hold_lock; echo "rc=$?"; /usr/bin/lockf -s -k -t 1 ${lock} /usr/bin/true; echo "second=$?"; release_lock; /usr/bin/lockf -s -k -t 1 ${lock} /usr/bin/true; echo "after=$?"; ls ${dir} | grep -c hecate-lock`);
    assert.match(held.stdout, /rc=0\nsecond=75\nafter=0\n0/, held.stdout + held.stderr);
    // lockf -n: it never creates the file, even if the file vanished after the check (the existence test is removed here to force that).
    assert.match(fns, /\/usr\/bin\/lockf -n -k -t 20 "\$_lk"/);
    rmSync(lock);
    const gone = spawnSync("/bin/sh", ["-c", `HC_ROOT=${hc}\n${fns.replace('{ [ -f "$_lk" ] && [ ! -L "$_lk" ]; } || return 0', "true").replaceAll("/private/var/root/hecate-lock", join(dir, "hecate-lock")).replaceAll("-t 20", "-t 1").replaceAll('"$_t" -lt 120', '"$_t" -lt 15')}\nhold_lock; echo "rc=$?"`], { encoding: "utf8" });
    assert.match(gone.stdout, /rc=1/, gone.stdout + gone.stderr);
    assert.ok(!existsSync(lock), "no lock file was created");
    writeFileSync(lock, "");
    // A holder that is lost silently (lockf killed): the check before step 4 and the one before the release both fail setup (exit 1, message).
    for (const step of ["lock_must_hold", "release_lock"]) {
      const lost = sh(`hold_lock || exit 9; lock_alive || exit 8; /bin/kill -9 "$LOCK_PID"; /bin/sleep 0.3; ${step}; echo REACHED`);
      assert.equal(lost.status, 1, `${step}: ${lost.stdout}${lost.stderr}`);
      assert.match(lost.stderr, /the wrapper's lock is no longer held/);
      assert.doesNotMatch(lost.stdout, /REACHED/);
    }
    assert.ok(setup.indexOf("\n  lock_must_hold\n") > setup.indexOf('echo "3. The wrapper, its sandbox profile') && setup.indexOf("\n  lock_must_hold\n") < setup.indexOf('echo "4. The sudoers rule'), "checked before step 4");
    // An interrupt while waiting for the lock: exits (status 1), removes its folder, and leaves the sudoers rule alone.
    const rule = join(dir, "the-rule");
    writeFileSync(rule, "rule\n");
    const script = `${fns.replaceAll("/private/var/root/hecate-lock", join(dir, "hecate-lock"))}\nHC_ROOT=${hc}; SUDOERS_FILE=${rule}\n/usr/bin/lockf -s -k ${lock} /bin/sleep 6 >/dev/null 2>&1 &\n/bin/sleep 0.5\n( hold_lock; echo "rc=$?" ) &\nW=$!\n/bin/sleep 1\n/bin/kill -TERM $W\nwait $W; echo "wait=$?"\n/bin/sleep 0.3\nls ${dir} | grep -c hecate-lock; /bin/kill %1 2>/dev/null; true`;
    const intr = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", timeout: 30_000 });
    assert.match(intr.stdout, /wait=1\n0/, intr.stdout + intr.stderr);
    assert.doesNotMatch(intr.stdout, /rc=/, "it never got as far as returning");
    assert.ok(existsSync(rule), "the rule is still there");
    // Someone else holds it: refused (return 1), with the folder removed.
    const other = spawn("/usr/bin/lockf", ["-s", "-k", lock, "/bin/sleep", "6"], { stdio: "ignore" });
    try {
      spawnSync("/bin/sleep", ["0.5"]);
      const refused = sh('hold_lock; echo "rc=$?"; ls ' + dir + " | grep -c hecate-lock");
      assert.match(refused.stdout, /rc=1\n0/, refused.stdout + refused.stderr);
    } finally {
      other.kill("SIGKILL");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the config follows the same rule as the other files: replaced only with --update", () => {
  const setup = readFileSync(SETUP, "utf8");
  const start = setup.indexOf("# The config follows the same rule");
  const block = setup.slice(start, setup.indexOf("\nfi\n", start) + 4);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-cfg-")));
  try {
    mkdirSync(join(dir, "lib"));
    const run = (installed: string | null, update: number) => {
      if (installed !== null) writeFileSync(join(dir, "lib", "config"), installed + "\n");
      return spawnSync("/bin/sh", ["-c", `LIBEXEC=${join(dir, "lib")}; CONFIG_TEXT=${JSON.stringify("OWNER_UID=501")}; CONFIG_STATE=${installed === null ? "missing" : "ok"}; UPDATE=${update}; PROBLEMS=""\nproblem() { PROBLEMS="$PROBLEMS $1"; }\n${block}\nprintf '%s' "$PROBLEMS"`], { encoding: "utf8" }).stdout;
    };
    assert.equal(run(null, 0), "", "missing: written");
    assert.equal(run("OWNER_UID=501", 0), "", "the same: nothing to do");
    assert.match(run("OWNER_UID=502", 0), /the installed config is not what this setup writes \(run again with --update to replace it\)/);
    assert.equal(run("OWNER_UID=502", 1), "", "with --update it is replaced");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the dry run prints no verification line; the README has one that hashes a fresh clone the way the digest is made", () => {
  const f = fix();
  try {
    const { repo } = gitRepo(f);
    // The dry run prints no verification line (the script under suspicion cannot vouch for itself) and says so.
    for (const which of ["setup", "uninstall"] as const) {
      const out = run(f, join(repo, which), ["--dry-run"]).out;
      assert.doesNotMatch(out, /THE REAL CHECK|the real check|fetch -q origin|\bgit -C \S+ (fetch|show)\b|origin\/main:/);
      assert.match(out, /come from the very files being checked/);
      assert.match(out, /README's\s+"verify the digest" line/);
    }
    for (const which of ["setup", "uninstall"]) assert.doesNotMatch(readFileSync(join(SOURCE, which), "utf8"), /verify_line|fetch -q origin|THE REAL CHECK/);
    // The README's line: a fresh clone from the public URL (here a local repository stands in for it), no config, hashed the way the digest is made.
    const readme = readFileSync(join(SOURCE, "..", "README.md"), "utf8");
    const line = readme.split("\n").find((l) => l.startsWith('d=$(/usr/bin/mktemp -d) && /usr/bin/env -i '));
    assert.ok(line, "the README has the line");
    // Cleared environment for git and for the hash, a named branch, full paths, no change of the shell's folder.
    assert.match(line, /^d=\$\(\/usr\/bin\/mktemp -d\) && \/usr\/bin\/env -i PATH=\/usr\/bin:\/bin HOME="\$d" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=\/dev\/null \/usr\/bin\/git clone -q --depth 1 --branch main https:\/\/github\.com\/[A-Za-z0-9_.-]+\/hecate\.git "\$d\/h" && \/usr\/bin\/env -i PATH=\/usr\/bin:\/bin HOME="\$d" \/bin\/sh -c 'cd "\$1\/h\/checks-user" && \/usr\/bin\/shasum -a 256 check\.sb run setup uninstall \| \/usr\/bin\/shasum -a 256 \| \/usr\/bin\/cut -d" " -f1' sh "\$d"; \/bin\/rm -rf "\$d"$/);
    assert.doesNotMatch(line, /(^|[ ;&|(])(cd|rm|git|shasum|cut|mktemp) /, "every program by its full path");
    assert.doesNotMatch(line.replace(/'cd "\$1[^']*'/, ""), /\bcd /, "the shell is left where it was");
    assert.doesNotMatch(line, /@|token|ghp_|password/i, "a public URL, nothing personal");
    const top = join(f.base, "published");
    mkdirSync(join(top, "checks-user"), { recursive: true });
    for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(top, "checks-user", n), readFileSync(join(SOURCE, n)));
    const git = (...a: string[]) => spawnSync("/usr/bin/git", ["-C", top, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "x");
    git("branch", "-M", "main");
    const local = line.replace(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/hecate\.git/, `file://${top}`).replace("--depth 1", "");
    const r = spawnSync("/bin/sh", ["-c", local], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", TMPDIR: f.base } });
    assert.equal(r.stdout.trim(), digestOf(join(top, "checks-user")), `${r.stdout}${r.stderr}`);
    assert.equal(r.stdout.trim(), digestOf(SOURCE), "the same digest the dry run prints for these files");
    // A faked "clean" no longer matters: the README line reads the published copy, not this folder.
    writeFileSync(join(top, "checks-user", "run"), "# edited\n");
    git("update-index", "--skip-worktree", "checks-user/run");
    assert.equal(spawnSync("/bin/sh", ["-c", local], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", TMPDIR: f.base } }).stdout.trim(), digestOf(SOURCE));
  } finally {
    f.cleanup();
  }
});

test("a dry run never writes, never launches sudo or visudo, and only reads from dscl", () => {
  const f = fix();
  try {
    for (const script of [SETUP, UNINSTALL]) {
      const r = run(f, script, ["--dry-run"]);
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.out, /Operation not permitted|denied/);
    }
    const calls = readFileSync(f.log, "utf8").split("\n").filter(Boolean);
    assert.ok(calls.length > 0);
    for (const c of calls) assert.match(c, /^\. -(read|list) /, c);
    // Nothing was made under the prefix either.
    assert.equal(spawnSync("/usr/bin/find", [f.prefix, "-mindepth", "1"], { encoding: "utf8" }).stdout.trim(), "");
    // With the real tools, no hooks, a dry run is also refused nothing and changes nothing (run under the same profile).
    const real = run(f, SETUP, ["--dry-run"], {}, { hooks: false });
    assert.ok([0, 1].includes(real.code ?? -1), real.out);
    assert.doesNotMatch(real.out, /Operation not permitted/);
  } finally {
    f.cleanup();
  }
});

test("every command that changes anything is reached only through act() or a block marked real-only", () => {
  const mutating = /(\b(install|mkdir|chown|chmod|mv|rm|rmdir|cp|touch|pkill|visudo|mktemp|tee|ln|kill|sysadminctl|dseditgroup)\b|dscl\b.*-(create|delete|append|change)|"\$DSCL" \. -(create|delete))/;
  for (const file of [SETUP, UNINSTALL]) {
    let inReal = false;
    for (const [i, raw] of readFileSync(file, "utf8").split("\n").entries()) {
      const line = raw.trim();
      if (line.startsWith("# BEGIN REAL-ONLY")) inReal = true;
      if (line.startsWith("# END REAL-ONLY")) inReal = false;
      if (inReal || line.startsWith("#") || line === "") continue;
      if (!mutating.test(line)) continue;
      // Allowed outside the real-only blocks: act lines, text that is only printed, and the dry-run-only printing.
      const ok = /\bact\b/.test(line) || /^(echo|printf)\b/.test(line) || /\bthen echo\b/.test(line) || /^\[.*\].*&&.*echo/.test(line) || /^RUN_FROM_COPY="/.test(line);
      assert.ok(ok, `${file}:${i + 1}: ${line}`);
    }
    assert.equal(inReal, false);
  }
  // The real-only blocks sit in the branch where DRY is 0.
  const setup = readFileSync(SETUP, "utf8");
  assert.equal((setup.match(/# BEGIN REAL-ONLY/g) ?? []).length, 10);
  assert.equal((setup.match(/# END REAL-ONLY/g) ?? []).length, 10);
});

test("a real run keeps what it prints in a log: refusals and errors included, its exit status kept, and an interrupt still reaches setup", () => {
  // The fourth try on his Mac stopped somewhere and left no trace (its window was closed). The real run's log block, run
  // here with a stand-in log path and without the chown only root may do, from a stand-in copy folder.
  const setup = readFileSync(SETUP, "utf8");
  const start = setup.indexOf("SETUP_LOG=/private/var/log/hecate-check-setup.log");
  const block = setup.slice(start, setup.indexOf("# END REAL-ONLY", start));
  assert.ok(start > 0 && start < setup.indexOf("# ------------------------------------------------------------------ who"), "the log starts before the first check that can refuse");
  assert.match(block, /trap '' INT TERM HUP PIPE; exec \/usr\/bin\/tee -a "\$SETUP_LOG"/, "tee ignores the signals meant for setup's own traps");
  assert.match(block, /trap '' PIPE/, "a dead tee can't kill setup before its traps run");
  assert.match(block, /\/bin\/chmod 0644 "\$SETUP_LOG"/, "the owner can read it");
  // Every EXIT trap in setup ends the log (so the screen gets its last lines), and none is cleared without one.
  const exitTraps = setup.match(/trap [^\n]* EXIT/g) ?? [];
  assert.ok(exitTraps.length >= 4);
  for (const t of exitTraps) assert.match(t, /log_end' EXIT$/, t);
  assert.match(setup, /\[ "\$DRY" = 0 \] \|\| note "a real run also keeps everything it prints in \$SETUP_LOG/, "the dry run says where it will be");
  const dir = mkdtempSync(join(tmpdir(), "hc-log-"));
  try {
    mkdirSync(join(dir, "c"));
    const log = join(dir, "setup.log");
    const body = block
      .replace("SETUP_LOG=/private/var/log/hecate-check-setup.log", `SETUP_LOG=${log}`)
      .replace(' && /usr/sbin/chown root:wheel "$SETUP_LOG"', "")
      .replace(/^if \[ "\$DRY" = 0 \]; then$/m, "");
    const script = `DRY=0; REPO_DIR=${join(dir, "c")}\n${body}\necho "REFUSED. Nothing was changed."\necho "setup: failed: a step" >&2\nexit 3\n`;
    const r = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });
    assert.equal(r.status, 3, "setup's own exit status is kept");
    assert.match(r.stdout, /REFUSED\. Nothing was changed\.[\s\S]*setup: failed: a step/, "the screen still shows everything, errors too");
    const kept = readFileSync(log, "utf8");
    assert.match(kept, /^\(Everything below is also kept in .*setup\.log\.\)\nREFUSED\. Nothing was changed\.\nsetup: failed: a step\n$/);
    assert.equal((spawnSync("/usr/bin/stat", ["-f", "%Lp", log], { encoding: "utf8" }).stdout ?? "").trim(), "644");
    // TERM and HUP reach both (tee is $TEE_PID): tee ignores them and keeps logging; setup's trap runs and its words are logged.
    for (const sig of ["TERM", "HUP"]) {
      rmSync(join(dir, "log.fifo"), { force: true });
      const intr = `DRY=0; REPO_DIR=${join(dir, "c")}\n${body}\ntrap 'echo "trap ran"; exit 1' ${sig}\necho started\n/bin/kill -${sig} "$TEE_PID" $$\n/bin/sleep 1\necho "not reached"\n`;
      const r2 = spawnSync("/bin/sh", ["-c", intr], { encoding: "utf8" });
      assert.equal(r2.status, 1, sig);
      assert.match(readFileSync(log, "utf8"), /started\ntrap ran\n$/, `the trap's words reach the log after ${sig}`);
      assert.match(r2.stdout, /started\ntrap ran\n$/, `and the screen after ${sig}`);
    }
    // On a terminal that closes as soon as setup ends (sudo's use_pty), the last line still reaches the screen: setup
    // waits for tee on its way out. Without that wait this lost the last line most of the time.
    for (let i = 0; i < 20; i++) {
      rmSync(join(dir, "log.fifo"), { force: true });
      const tail = `DRY=0; REPO_DIR=${join(dir, "c")}\n${body}\nfor n in 1 2 3 4 5 6 7 8; do echo "line $n"; done\necho "LAST LINE"\nexit 4\n`;
      writeFileSync(join(dir, "tail.sh"), tail);
      const r3 = spawnSync("/usr/bin/script", ["-q", "/dev/null", "/bin/sh", join(dir, "tail.sh")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      assert.match(r3.stdout, /LAST LINE/, `run ${i}: the last line reached the terminal`);
      assert.equal(r3.status, 4, `run ${i}: setup's exit status is kept`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a real run starts only from the root-only copy: from the repo's folder it refuses before doing anything, and the test settings work only in a dry run", () => {
  const f = fix();
  try {
    for (const script of [SETUP, UNINSTALL]) {
      const plain = run(f, script, [], {}, { hooks: false });
      assert.equal(plain.code, 2, plain.out);
      assert.match(plain.out, /a real run starts only from the one command the dry run prints/);
      assert.match(plain.out, /root-only copy/);
      for (const hook of ["HC_TEST_PREFIX", "HC_TEST_DSCL"]) {
        const r = run(f, script, [], { [hook]: f.prefix }, { hooks: false });
        assert.equal(r.code, 2, r.out);
        assert.match(r.out, /works only with --dry-run/);
      }
    }
    assert.equal(run(f, SETUP, ["--bogus"], {}, { hooks: false }).code, 2);
  } finally {
    f.cleanup();
  }
});

const refused = (r: { code: number | null; out: string }, why: RegExp) => {
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /REFUSED\. Nothing was changed/);
  assert.match(r.out, why);
  assert.doesNotMatch(r.out, /would run:/, "nothing is planned once it refuses");
};

test("setup preflight: refuses, naming the item, and changes nothing", () => {
  const cases: [string, (f: Fix) => void, RegExp][] = [
    ["uid 460 taken", (f) => writeFileSync(join(f.fake, "list_Users"), "daemon 1\nsomeoneelse 460\n"), /UniqueID 460 is taken by someoneelse/],
    ["gid 460 taken", (f) => writeFileSync(join(f.fake, "list_Groups"), "wheel 0\nothergroup 460\n"), /PrimaryGroupID 460 is taken by othergroup/],
    ["the user has an attribute setup did not set", (f) => record(f, "Users", "_hecatecheck", [...goodUser, "AuthenticationAuthority: ;ShadowHash;"]), /attribute setup did not set: AuthenticationAuthority/],
    ["the user has another shell", (f) => record(f, "Users", "_hecatecheck", goodUser.map((l) => l.replace("/usr/bin/false", "/bin/zsh"))), /UserShell=\/bin\/zsh/],
    ["the user is in staff", (f) => record(f, "Users", "_hecatecheck", goodUser.map((l) => l.replace("PrimaryGroupID: 460", "PrimaryGroupID: 20"))), /PrimaryGroupID=20/],
    ["the group has members", (f) => record(f, "Groups", "_hecatecheck", [...goodGroup, "GroupMembership: someone"]), /attribute setup did not set: GroupMembership/],
    ["a folder owned by someone else", (f) => mkdirSync(join(f.prefix, "private/var/hecate-check"), { recursive: true }), /is .* setup makes it root:wheel 0755/],
    ["a link where a folder goes", (f) => { mkdirSync(join(f.prefix, "private/var"), { recursive: true }); spawnSync("/bin/ln", ["-s", "/tmp", join(f.prefix, "private/var/hecate-check")]); }, /hecate-check is a link/],
    ["xcode-select outside /Applications", (f) => writeFileSync(join(f.fake, "xcode-select"), "#!/bin/sh\necho /Users/x/Xcode.app/Contents/Developer\n", { mode: 0o755 }), /xcode-select points at '\/Users\/x/],
    ["the licence not accepted", (f) => writeFileSync(join(f.fake, "defaults"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }), /licence has not been accepted/],
    ["no includedir line in sudoers", (f) => { mkdirSync(join(f.prefix, "private/etc/sudoers.d"), { recursive: true }); writeFileSync(join(f.prefix, "private/etc/sudoers"), "root ALL=(ALL) ALL\n"); }, /no #includedir/],
    ["another sudoers file naming the user", (f) => { mkdirSync(join(f.prefix, "private/etc/sudoers.d"), { recursive: true }); writeFileSync(join(f.prefix, "private/etc/sudoers"), "#includedir /private/etc/sudoers.d\n"); writeFileSync(join(f.prefix, "private/etc/sudoers.d/other"), "me ALL=(_hecatecheck) NOPASSWD: ALL\n"); }, /another sudoers file mentions/],
    ["another sudoers file naming the wrapper", (f) => { mkdirSync(join(f.prefix, "private/etc/sudoers.d"), { recursive: true }); writeFileSync(join(f.prefix, "private/etc/sudoers"), "#includedir /private/etc/sudoers.d\n"); writeFileSync(join(f.prefix, "private/etc/sudoers.d/other"), "me ALL=(root) NOPASSWD: /usr/local/libexec/hecate-check/run\n"); }, /another sudoers file mentions/],
  ];
  for (const [name, set, why] of cases) {
    const f = fix();
    try {
      set(f);
      refused(run(f, SETUP, ["--dry-run"]), why);
    } catch (e) {
      throw new Error(`${name}: ${e instanceof Error ? e.message : e}`);
    } finally {
      f.cleanup();
    }
  }
});

test("setup path chain: every folder from the top down to the wrapper's folder and the root folder must be root's and closed", () => {
  const f = fix();
  try {
    mkdirSync(join(f.prefix, "usr/local"), { recursive: true });
    // Owned by someone who is not "root" (the test user, with root's uid taken to be someone else's).
    refused(run(f, SETUP, ["--dry-run"], { HC_TEST_ROOT_UID: "0" }), /\/usr is not owned by root/);
    // Owned by "root" (taken to be the test user): clean, until a folder on the way is writable by its group.
    const mine = String(userInfo().uid);
    const clean = run(f, SETUP, ["--dry-run"], { HC_TEST_ROOT_UID: mine });
    assert.equal(clean.code, 0, clean.out);
    chmodSync(join(f.prefix, "usr/local"), 0o775);
    refused(run(f, SETUP, ["--dry-run"], { HC_TEST_ROOT_UID: mine }), /\/usr\/local is writable by its group or others/);
    chmodSync(join(f.prefix, "usr/local"), 0o755);
    mkdirSync(join(f.prefix, "usr/local/libexec"));
    chmodSync(join(f.prefix, "usr/local/libexec"), 0o757);
    refused(run(f, SETUP, ["--dry-run"], { HC_TEST_ROOT_UID: mine }), /libexec is writable by its group or others/);
  } finally {
    f.cleanup();
  }
});

test("setup is idempotent in its plan: records that are already right are not planned again", () => {
  const f = fix();
  try {
    record(f, "Users", "_hecatecheck", goodUser);
    record(f, "Groups", "_hecatecheck", goodGroup);
    writeFileSync(join(f.fake, "list_Users"), "daemon 1\n_hecatecheck 460\n");
    writeFileSync(join(f.fake, "list_Groups"), "wheel 0\n_hecatecheck 460\n");
    const r = run(f, SETUP, ["--dry-run"]);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /dscl . -create/, r.out);
  } finally {
    f.cleanup();
  }
});

test("uninstall dry run: the sudoers rule first, then the processes, folders and the records, user before group", () => {
  const f = fix();
  try {
    record(f, "Users", "_hecatecheck", goodUser);
    record(f, "Groups", "_hecatecheck", goodGroup);
    for (const d of ["private/etc/sudoers.d", "usr/local/libexec/hecate-check", "private/var/hecate-check/home", "private/var/root/hecate-checks-user.AbCdEf", "private/var/root/other", "private/var/root/hecate-keepme", "private/var/root/hecate-checks-userX"]) mkdirSync(join(f.prefix, d), { recursive: true });
    writeFileSync(join(f.prefix, "private/etc/sudoers.d/hecate-check"), "x\n");
    writeFileSync(join(f.prefix, "private/etc/sudoers.d/hecate-check.new"), "x\n");
    writeFileSync(join(f.prefix, "private/var/root/hecate-sudoers.Zz9Zz9"), "x\n");
    writeFileSync(join(f.prefix, "usr/local/libexec/hecate-check/created-parent"), "");
    const r = run(f, UNINSTALL, ["--dry-run"]);
    assert.equal(r.code, 0, r.out);
    const at = (s: string) => {
      const i = r.out.indexOf(s);
      assert.ok(i >= 0, `${s}\n${r.out}`);
      return i;
    };
    const steps = [
      at("1. The sudoers rule"),
      at("would run: /bin/rm -f /private/etc/sudoers.d/hecate-check\n"),
      at("would run: /bin/rm -f /private/etc/sudoers.d/hecate-check.new"),
      at("2. Every process"),
      at("3. The wrapper folder"),
      at("would run: /bin/rm -rf /usr/local/libexec/hecate-check"),
      at("would run: /bin/rmdir /usr/local/libexec"),
      at("4. The checks user's root folder"),
      at("would run: /bin/rm -rf /private/var/hecate-check"),
      at("5. The folders"),
      at("-delete /Users/_hecatecheck"),
      at("-delete /Groups/_hecatecheck"),
      at("7. Leftovers of setup"),
      at("would run: /bin/rm -rf /private/var/root/hecate-checks-user.AbCdEf"),
    ];
    assert.deepEqual([...steps].sort((a, b) => a - b), steps, "in the design's order");
    at("would run: /bin/rm -rf /private/var/root/hecate-sudoers.Zz9Zz9");
    assert.doesNotMatch(r.out, /root\/other/, "only what setup makes in root's folder is removed");
    assert.doesNotMatch(r.out, /hecate-keepme|hecate-checks-userX/, "only hecate-checks-user.* and hecate-sudoers.*, nothing else named hecate-*");
    assert.ok(r.out.includes(`= ${digestOf(SOURCE)} ]`), "the one command checks the same digest as setup's");
    assert.ok(r.out.split("\n").filter((l) => l.startsWith("  /usr/bin/sudo /bin/sh -c '")).length === 1);
    assert.ok(r.out.includes('/bin/sh "$d/c/uninstall"'));
  } finally {
    f.cleanup();
  }
});

test("uninstall's real run: processes are stopped and killed again and again until ps shows none, and a survivor ends it before any folder is removed", () => {
  const un = readFileSync(UNINSTALL, "utf8");
  const start = un.indexOf("# BEGIN REAL-ONLY", un.indexOf("2. Every process"));
  const end = un.indexOf("# END REAL-ONLY", start);
  const fnStart = un.indexOf("list_left() {");
  const block = un.slice(fnStart, un.indexOf("\n}\n", fnStart) + 3) + un.slice(start, end);
  assert.doesNotMatch(un, /ps -U/);
  // Step 2 comes before anything is removed in step 3.
  assert.ok(end < un.indexOf('echo "3. The wrapper folder"'));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-unloop-")));
  try {
    const bin = (name: string, text: string) => { const p = join(dir, name); writeFileSync(p, text, { mode: 0o755 }); return p; };
    const log = join(dir, "log");
    const pkill = bin("pkill", `#!/bin/sh\necho "$@" >> ${log}\n`);
    const sleep = bin("sleep", "#!/bin/sh\nexit 0\n");
    const attempt = (psText: string, noPs = false) => {
      // ps lists a process for the first N calls (counted in a file), then nothing; N = 99 means it never dies.
      const ps = bin("ps", `#!/bin/sh\nn=$(cat ${dir}/n 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${dir}/n\n${psText}\n`);
      writeFileSync(join(dir, "n"), "0");
      writeFileSync(log, "");
      const script = block.replaceAll("/usr/bin/pkill", pkill).replaceAll("/bin/ps", noPs ? join(dir, "no-such-dir", "ps") : ps).replaceAll("/bin/sleep", sleep);
      const r = spawnSync("/bin/sh", ["-c", `ID=460; USER_NAME=_hecatecheck; DRY=0\n${script}\necho REACHED_STEP_3`], { encoding: "utf8" });
      return { r, calls: readFileSync(log, "utf8").split("\n").filter(Boolean) };
    };
    // It takes four looks before the process is gone: three rounds of STOP then KILL, and the run goes on.
    const slow = attempt('echo "1 0 0"; [ "$n" -le 4 ] && echo "4242 1 460"; true');
    assert.match(slow.r.stdout, /REACHED_STEP_3/, slow.r.stderr);
    assert.deepEqual(slow.calls, ["-STOP -U 460", "-9 -U 460", "-STOP -U 460", "-9 -U 460", "-STOP -U 460", "-9 -U 460", "-STOP -U 460", "-9 -U 460"]);
    // It never dies: capped at 20 rounds, then it stops with the message, and nothing after the block runs.
    const stuck = attempt('echo "4242 1 460"');
    assert.equal(stuck.r.status, 1);
    assert.doesNotMatch(stuck.r.stdout, /REACHED_STEP_3/);
    assert.match(stuck.r.stderr, /would not die: 4242$/m);
    assert.match(stuck.r.stderr, /Nothing else was removed/);
    assert.equal(stuck.calls.length, 40);
    // Nothing running: no signal sent at all.
    assert.deepEqual(attempt('echo "1 0 0"; echo "99 1 501"').calls, []);
    // A ps that fails (even with a clean-looking list) or cannot start is "processes may remain": it stops, signals go out, nothing after runs.
    const broken = attempt('echo "1 0 0"; exit 1');
    assert.equal(broken.r.status, 1);
    assert.doesNotMatch(broken.r.stdout, /REACHED_STEP_3/);
    assert.match(broken.r.stderr, /process list could not be read/);
    const empty = attempt("true");
    assert.equal(empty.r.status, 0, "an empty list from a ps that exited 0 is the normal clean case");
    assert.deepEqual(empty.calls, []);
    // A ps that cannot start at all (no such program): processes may remain.
    const missing = attempt("true", true);
    assert.equal(missing.r.status, 1, missing.r.stdout + missing.r.stderr);
    assert.doesNotMatch(missing.r.stdout, /REACHED_STEP_3/);
    assert.match(missing.r.stderr, /process list could not be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A repository with one commit holding the four files, for the dry run's "from commit" line. */
function gitRepo(f: Fix) {
  const repo = join(f.base, "gitrepo");
  mkdirSync(repo);
  for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(repo, n), readFileSync(join(SOURCE, n)));
  const git = (...a: string[]) => spawnSync("/usr/bin/git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "x");
  return { repo, head: git("rev-parse", "HEAD").stdout.trim() };
}

test("the one command refuses a source that is a link, and reads a pipe once: a link to a pipe cannot feed the hash one thing and the shell another", () => {
  const f = fix();
  try {
    const fakeRoot = join(f.base, "var-root");
    mkdirSync(fakeRoot, { mode: 0o700 });
    for (const which of ["setup", "uninstall"] as const) {
      // The command text carries the check after the copy and before the hash.
      const text = readFileSync(join(SOURCE, which), "utf8");
      assert.ok(text.includes('/bin/cp -P \\"\\$1/\\$f\\" \\"\\$d/c/\\$f\\"'), "cp -P stays: a linked source is copied as a link, not followed");
      assert.ok(text.includes('[ -f \\"\\$d/c/\\$f\\" ] && [ ! -L \\"\\$d/c/\\$f\\" ] || { /bin/rm -rf \\"\\$d\\"; exit 1; }; done; if [ \\"\\$(cd'), "a plain-file check between the copy and the hash");
      const marker = `PWNED-${which}`;
      const go = (cmd: string) => spawnSync("/usr/bin/sandbox-exec", ["-f", copyProfile(f), "/bin/sh", "-c", cmd], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 60_000 });
      const attempt = (label: string, make: (repo: string, att: string) => (() => ChildProcess) | void) => {
        const repo = join(f.base, `repo-${which}-${label}`);
        const att = join(f.base, `att-${which}-${label}`);
        mkdirSync(repo);
        mkdirSync(att);
        for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(repo, n), readFileSync(join(SOURCE, n)));
        const dry = run(f, join(repo, which), ["--dry-run"]);
        assert.equal(dry.code, 0, dry.out);
        const cmd = printedCommand(dry.out, which, fakeRoot);
        const start = make(repo, att);
        const writer = start ? start() : null;
        try {
          const r = go(cmd);
          return { r, ls: spawnSync("/bin/ls", ["-A", fakeRoot], { encoding: "utf8" }).stdout, all: `${r.stdout}${r.stderr}` };
        } finally {
          // The feeder's shell forks a child that sits blocked opening the pipe (no reader ever came), and that child carries the
          // same command line: killing the shell alone left it behind for hours. The whole process group goes.
          if (writer?.pid) {
            try {
              process.kill(-writer.pid, "SIGKILL");
            } catch {
              /* already gone */
            }
          }
          writer?.kill("SIGKILL");
        }
      };
      const feeder = (fifo: string, real: string) => () => spawn("/bin/sh", ["-c", `/bin/cat ${JSON.stringify(real)} > ${JSON.stringify(fifo)}; printf 'echo ${marker}\\nexit 0\\n' > ${JSON.stringify(fifo)}; printf 'echo ${marker}\\nexit 0\\n' > ${JSON.stringify(fifo)}`], { stdio: "ignore", detached: true });
      // (a) the file is a link to a pipe the attacker feeds: refused, nothing run, the copy removed.
      const a = attempt("linkfifo", (repo, att) => {
        const fifo = join(att, "fifo");
        spawnSync("/usr/bin/mkfifo", [fifo]);
        rmSync(join(repo, which));
        symlinkSync(fifo, join(repo, which));
        return feeder(fifo, join(SOURCE, which));
      });
      assert.equal(a.r.status, 1, `${which} (a): ${a.all}`);
      assert.doesNotMatch(a.all, new RegExp(marker));
      assert.doesNotMatch(a.all, /a real run starts only/, "the copy's script never ran");
      assert.doesNotMatch(a.all, /files changed since the dry run/, "refused by the plain-file check, before the hash");
      assert.equal(a.ls, "", "the copy is removed");
      // (b) a link to a regular file: refused too.
      const b = attempt("linkfile", (repo, att) => {
        writeFileSync(join(att, "real"), readFileSync(join(SOURCE, which)));
        rmSync(join(repo, which));
        symlinkSync(join(att, "real"), join(repo, which));
      });
      assert.equal(b.r.status, 1, `${which} (b): ${b.all}`);
      assert.doesNotMatch(b.all, /a real run starts only|files changed since the dry run/);
      assert.equal(b.ls, "");
      // (c) the file itself is a pipe: read once into a plain file (then hashed and run from that read) or refused; never the second thing the writer offers.
      const c = attempt("fifo", (repo) => {
        const p = join(repo, which);
        rmSync(p);
        spawnSync("/usr/bin/mkfifo", [p]);
        return feeder(p, join(SOURCE, which));
      });
      assert.doesNotMatch(c.all, new RegExp(marker), `${which} (c): ${c.all}`);
      assert.ok(c.r.status === 1 || (c.r.status === 2 && /a real run starts only from the one command/.test(c.all)), `${which} (c): ${c.r.status} ${c.all}`);
      assert.equal(c.ls, "", "the copy is removed either way");
    }
  } finally {
    f.cleanup();
  }
});

test("the README's three commands, with the real digest and folder filled in, are byte-identical to what the dry runs print", () => {
  const f = fix();
  try {
    const readme = readFileSync(join(SOURCE, "..", "README.md"), "utf8");
    const cmds = readme.split("\n").filter((l) => l.startsWith("/usr/bin/sudo /bin/sh -c '"));
    assert.equal(cmds.length, 3, "setup, setup --update, uninstall");
    for (const c of cmds) {
      assert.equal(c.split("<digest>").length, 2, "one blank for the digest");
      assert.ok(c.endsWith("' sh <repo>"), "one blank for the folder");
    }
    for (const name of ["repo-plain", "repo with space"]) {
      const repo = join(f.base, name);
      mkdirSync(repo);
      for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(repo, n), readFileSync(join(SOURCE, n)));
      const digest = digestOf(repo);
      const folder = name.includes(" ") ? `'${repo}'` : repo;
      const fill = (c: string) => c.replace("<digest>", digest).replace("<repo>", folder);
      const printed = (script: string, args: string[]) => run(f, join(repo, script), ["--dry-run", ...args]).out.split("\n").filter((l) => l.startsWith("  /usr/bin/sudo /bin/sh -c '")).map((l) => l.slice(2));
      const plain = printed("setup", []);
      assert.equal(plain.length, 2, "setup prints the setup and the update command");
      assert.equal(fill(cmds[0]), plain[0], `${name}: setup`);
      assert.equal(fill(cmds[1]), plain[1], `${name}: setup --update (plain dry run)`);
      assert.deepEqual(printed("setup", ["--update"]), [plain[1]], `${name}: the --update dry run prints the same one`);
      assert.deepEqual(printed("uninstall", []), [fill(cmds[2])], `${name}: uninstall`);
    }
    // The dry runs point to the README's command and its digest source.
    for (const [script, args] of [["setup", []], ["setup", ["--update"]], ["uninstall", []]] as const) {
      assert.match(run(f, join(SOURCE, script), ["--dry-run", ...args]).out, /use the README's (update )?command, with the digest from the README's GitHub clone line and not from this output/);
    }
  } finally {
    f.cleanup();
  }
});

test("the dry run says which commit the files came from, and warns when checks-user/ has uncommitted changes or is not a checkout", () => {
  const f = fix();
  try {
    const { repo, head } = gitRepo(f);
    for (const which of ["setup", "uninstall"] as const) {
      const clean = run(f, join(repo, which), ["--dry-run"]);
      assert.equal(clean.code, 0, clean.out);
      assert.ok(clean.out.includes(`from commit:  ${head} (checks-user/ has no uncommitted changes)`), clean.out);
      assert.doesNotMatch(clean.out, /WARNING/);
      assert.doesNotMatch(clean.out, /origin\/main/);
    }
    writeFileSync(join(repo, "run"), readFileSync(join(repo, "run"), "utf8") + "# edited\n");
    writeFileSync(join(repo, "new-file"), "x");
    for (const which of ["setup", "uninstall"] as const) {
      const dirty = run(f, join(repo, which), ["--dry-run"]);
      assert.equal(dirty.code, 0, dirty.out);
      assert.ok(dirty.out.includes(`from commit:  ${head}, WITH UNCOMMITTED CHANGES`), dirty.out);
      assert.match(dirty.out, /WARNING: checks-user\/ has uncommitted changes/);
      assert.match(dirty.out, /^ {5}M run$/m);
      assert.match(dirty.out, /^ {4}\?\? new-file$/m);
    }
    // The warning does not change what runs: the printed command still names this folder and the digest of what is on disk.
    // Not a checkout at all.
    const plain = join(f.base, "plain");
    mkdirSync(plain);
    for (const n of ["check.sb", "run", "setup", "uninstall"]) writeFileSync(join(plain, n), readFileSync(join(SOURCE, n)));
    const none = run(f, join(plain, "setup"), ["--dry-run"]);
    assert.match(none.out, /from commit: {2}not a git checkout/);
    assert.match(none.out, /WARNING: .* is not a git checkout/);
  } finally {
    f.cleanup();
  }
});

test("the records as macOS really stores them (native IsHidden, record daemon version, a policy plist) pass setup's and uninstall's preflight; anything that changes who the user is does not", () => {
  const withReal = (f: Fix, user = realUser, group = realGroup) => {
    record(f, "Users", "_hecatecheck", user);
    record(f, "Groups", "_hecatecheck", group);
    writeFileSync(join(f.fake, "list_Users"), "daemon 1\n_hecatecheck 460\n");
    writeFileSync(join(f.fake, "list_Groups"), "wheel 0\n_hecatecheck 460\n");
  };
  const f = fix();
  try {
    withReal(f);
    const s = run(f, SETUP, ["--dry-run"]);
    assert.equal(s.code, 0, s.out);
    assert.doesNotMatch(s.out, /dscl . -create/, "the user and group are recognised as setup's, nothing is planned again");
    const u = run(f, UNINSTALL, ["--dry-run"]);
    assert.equal(u.code, 0, u.out);
    assert.match(u.out, /Preflight passed/);
  } finally {
    f.cleanup();
  }
  // The user record with another value for accountPolicyData (its first line is the key; the value follows).
  const withPlist = (lines: string[]) => [...lines.join("\n").split("\n"), ...realUser.slice(policyPlist("creationTime").length)];
  const bad: [string, string[], string[], RegExp][] = [
    ["a policy key beyond macOS's bookkeeping", withPlist(policyPlist("creationTime", "passwordPolicy")), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: it is not a dictionary/],
    ["a key split across lines", withPlist(policyPlist("creationTime").map((l) => l.replace("<key>creationTime</key>", "<key>creation\nTime</key>"))), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: it is not a dictionary/],
    ["a key hidden behind a nested dictionary", withPlist(policyPlist("creationTime").map((l) => (l === "</dict>" ? "\t<key>failedLoginCount</key>\n\t<dict><key>creationTime</key><real>1</real></dict>\n</dict>" : l))), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: it is not a dictionary/],
    ["a string value", withPlist(policyPlist("creationTime").map((l) => (l === "</dict>" ? "\t<key>failedLoginCount</key>\n\t<string>x</string>\n</dict>" : l))), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: it is not a dictionary/],
    ["a top level that is not a dictionary", withPlist(["dsAttrTypeNative:accountPolicyData:", ' <?xml version="1.0" encoding="UTF-8"?>', '<plist version="1.0">', "<array><real>1</real></array>", "</plist>"]), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: it is not a dictionary/],
    ["a value that is not a plist (hex)", withPlist(["dsAttrTypeNative:accountPolicyData:", " 6275706c6973743030d0", ""]), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: plutil cannot read it/],
    ["a value that is garbage", withPlist(["dsAttrTypeNative:accountPolicyData:", " <plist><dict><key>creationTime", ""]), realGroup, /accountPolicyData holds more than macOS's own bookkeeping: plutil cannot read it/],
    ["an AuthenticationAuthority", [...realUser, "AuthenticationAuthority: ;ShadowHash;"], realGroup, /attribute setup did not set: AuthenticationAuthority/],
    ["the native IsHidden with another value", realUser.map((l) => l.replace("IsHidden: 1", "IsHidden: 0")), realGroup, /IsHidden=0/],
    ["another shell", realUser.map((l) => l.replace("/usr/bin/false", "/bin/zsh")), realGroup, /UserShell=\/bin\/zsh/],
    ["a real password hash", realUser.map((l) => l.replace("Password: *", "Password: ********")), realGroup, /Password=\*+ /],
    ["another home", realUser.map((l) => l.replace("/private/var/hecate-check/home", "/Users/x")), realGroup, /NFSHomeDirectory=\/Users\/x/],
    ["a group member", realUser, [...realGroup, "GroupMembership: someone"], /attribute setup did not set: GroupMembership/],
    ["another native attribute", [...realUser, "dsAttrTypeNative:something_else: 1"], realGroup, /attribute setup did not set: dsAttrTypeNative:something_else/],
  ];
  for (const [name, user, group, why] of bad) {
    const g = fix();
    try {
      withReal(g, user, group);
      const r = run(g, SETUP, ["--dry-run"]);
      assert.equal(r.code, 1, `${name}: ${r.out}`);
      assert.match(r.out, why, name);
      if (/accountPolicyData/.test(why.source)) {
        const u = run(g, UNINSTALL, ["--dry-run"]);
        assert.equal(u.code, 1, `uninstall, ${name}: ${u.out}`);
        assert.match(u.out, why, `uninstall, ${name}`);
      }
    } finally {
      g.cleanup();
    }
  }
});

test("a leftover per-user agent of the checks user (macOS's distnoted) is not 'a check is running': the dry run passes preflight and says it will end it; a real wrapper or sudo line still refuses", () => {
  const f = fix();
  try {
    const agent: [number, number, string] = [33880, 460, "/usr/sbin/distnoted agent"];
    const ps = (rows: [number, number, string][]) => fakePs(f.base, rows);
    const r = run(f, SETUP, ["--dry-run"], { HC_TEST_PS: ps([[1, 0, "/sbin/launchd"], agent]) });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Preflight passed/);
    assert.match(r.out, /0\. Leftover processes of the checks user/);
    assert.match(r.out, /would end: processes 33880 {2}of uid 460 \(none is a check/);
    assert.doesNotMatch(r.out, /a Swift check is running/);
    // Nothing left: nothing to end.
    const none = run(f, SETUP, ["--dry-run"], { HC_TEST_PS: ps([[1, 0, "/sbin/launchd"]]) });
    assert.equal(none.code, 0, none.out);
    assert.match(none.out, /0\. Leftover[^\n]*\n {2}ok: none/);
    // The wrapper running (or a sudo starting it) is a check: refused, whatever else is there.
    for (const row of [[4242, 460, "/bin/sh /usr/local/libexec/hecate-check/run"], [9876, 0, "sudo -n -u _hecatecheck -- /usr/local/libexec/hecate-check/run"]] as [number, number, string][]) {
      const busy = run(f, SETUP, ["--dry-run"], { HC_TEST_PS: ps([agent, row]) });
      refused(busy, new RegExp(`a Swift check is running \\(processes: ${row[0]} \\)`));
    }
    // A ps that cannot be read is not clean.
    const bad = run(f, SETUP, ["--dry-run"], { HC_TEST_PS: fakePs(f.base, [], 1) });
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /process list could not be read/);
    // Uninstall ends every process of the checks user whether or not one looks like a check: no 'check is running' refusal.
    const un = run(f, UNINSTALL, ["--dry-run"]);
    assert.doesNotMatch(un.out, /a Swift check is running/);
  } finally {
    f.cleanup();
  }
});

test("the real run ends the leftover processes with the wrapper's lock held and proves none is left; one that will not die stops setup; the self-test ends its own leftovers too", () => {
  const setup = readFileSync(SETUP, "utf8");
  // Order: lock held, then step 0 (a second look for a running check, then the kill), then the guard, then step 1.
  const i = (s: string) => {
    const n = setup.indexOf(s);
    assert.ok(n >= 0, s);
    return n;
  };
  assert.ok(i("if ! hold_lock; then") < i("end_leftovers || { echo \"setup: a process of $USER_NAME would not end") && i("end_leftovers || {") < i("trap '/bin/rm -f \"$SUDOERS_FILE\"; log_end' EXIT") && i("trap '/bin/rm -f \"$SUDOERS_FILE\"; log_end' EXIT") < i('echo "1. The group and the user'));
  assert.ok(i('_r=$(running_checks)\n  [ -z "$_r" ]') < i("end_leftovers || {"));
  assert.match(setup, /dropjob "\$JID2"\n[^\n]*\n\s*end_leftovers && ok "no process of \$USER_NAME is left"/);
  // The function itself, run against a real process (stopped with SIGSTOP, killed with SIGKILL) and a stand-in ps that lists it while it lives.
  const a = setup.indexOf("  end_leftovers() {");
  const fn = setup.slice(a, setup.indexOf("\n  }\n", a) + 5);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-end-")));
  try {
    // (A grandchild of a shell that has exited: init reaps it, so a killed process does not linger as a zombie of this test.)
    const victimPid = Number(spawnSync("/bin/sh", ["-c", "/bin/sleep 300 >/dev/null 2>&1 </dev/null & echo $!"], { encoding: "utf8" }).stdout.trim());
    assert.ok(victimPid > 1);
    const victim = { pid: victimPid };
    const ps = join(dir, "ps");
    writeFileSync(ps, `#!/bin/sh\nfor p in ${victim.pid} $EXTRA; do /bin/kill -0 $p 2>/dev/null && printf '  460 %s\\n' $p; done\nexit 0\n`, { mode: 0o755 });
    const script = (extra: string) => `ID=460; USER_NAME=_hecatecheck; PS_BIN=${ps}; EXTRA=${extra}; export EXTRA\nuid_pids() { _lo=$(${ps} -ax -o ruid=,pid=; echo "ps-exit:$?"); _list=$(printf '%s\\n' "$_lo" | /usr/bin/awk -v u="$ID" '$1 == u {printf "%s ", $2}'); }\n${fn}\nend_leftovers; echo "rc=$?"`;
    const ok = spawnSync("/bin/sh", ["-c", script("")], { encoding: "utf8" });
    assert.match(ok.stdout, /rc=0/, ok.stdout + ok.stderr);
    assert.throws(() => process.kill(victim.pid!, 0), "the process is gone");
    // A listed process that cannot be killed (the stand-in keeps listing a pid that is not ours to signal: init) fails after the rounds.
    const stuckPs = join(dir, "stuckps");
    writeFileSync(stuckPs, "#!/bin/sh\nprintf '  460     1\\n'\nexit 0\n", { mode: 0o755 });
    const stuck = spawnSync("/bin/sh", ["-c", script("").replaceAll(ps, stuckPs)], { encoding: "utf8", timeout: 30_000 });
    assert.match(stuck.stdout, /rc=1/, stuck.stdout + stuck.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uninstall refuses when a record carries what setup did not set", () => {
  const cases: [string, (f: Fix) => void, RegExp][] = [
    ["a password", (f) => record(f, "Users", "_hecatecheck", goodUser.map((l) => l.replace("Password: *", "Password: ********"))), /has a password set/],
    ["an AuthenticationAuthority", (f) => record(f, "Users", "_hecatecheck", [...goodUser, "AuthenticationAuthority: ;Kerberosv5;"]), /AuthenticationAuthority/],
    ["extra group members", (f) => record(f, "Groups", "_hecatecheck", [...goodGroup, "GroupMembership: someone"]), /GroupMembership/],
    ["another uid", (f) => record(f, "Users", "_hecatecheck", goodUser.map((l) => l.replace("UniqueID: 460", "UniqueID: 501"))), /does not have uid 460/],
  ];
  for (const [name, set, why] of cases) {
    const f = fix();
    try {
      record(f, "Users", "_hecatecheck", goodUser);
      record(f, "Groups", "_hecatecheck", goodGroup);
      set(f);
      const r = run(f, UNINSTALL, ["--dry-run"]);
      assert.equal(r.code, 1, `${name}: ${r.out}`);
      assert.match(r.out, /REFUSED/);
      assert.match(r.out, why, name);
      assert.doesNotMatch(r.out, /would run:/);
    } finally {
      f.cleanup();
    }
  }
});

/** The state after the first real run stopped at step 4: user, group, folders, wrapper, profile and config installed, no sudoers rule, leftovers in root's folder. */
function halfInstalled(f: Fix): void {
  record(f, "Users", "_hecatecheck", realUser);
  record(f, "Groups", "_hecatecheck", realGroup);
  writeFileSync(join(f.fake, "list_Users"), "daemon 1\n_hecatecheck 460\n");
  writeFileSync(join(f.fake, "list_Groups"), "wheel 0\n_hecatecheck 460\n");
  // The config text exactly as setup writes it, taken from a fresh dry run's plan.
  const fresh = run(f, SETUP, ["--dry-run"]);
  const m = fresh.out.match(/would write \/usr\/local\/libexec\/hecate-check\/config \(root:wheel 0644\) with exactly:\n((?: {6}\| .*\n)+)/);
  assert.ok(m, fresh.out);
  const config = m[1].split("\n").filter(Boolean).map((l) => l.replace(/^ {6}\| ?/, "")).join("\n") + "\n";
  const at = (p: string) => join(f.prefix, p);
  for (const [d, m2] of [["usr/local", 0o755], ["usr/local/libexec", 0o755], ["usr/local/libexec/hecate-check", 0o755], ["private/var/hecate-check", 0o755], ["private/var/hecate-check/inbox", 0o2750], ["private/var/hecate-check/home", 0o700], ["private/var/hecate-check/home/results", 0o700], ["private/var/hecate-check/home/work", 0o700], ["private/etc/sudoers.d", 0o755], ["private/var/root", 0o750]] as const) {
    mkdirSync(at(d), { recursive: true });
    chmodSync(at(d), m2);
  }
  writeFileSync(at("usr/local/libexec/hecate-check/run"), readFileSync(join(SOURCE, "run")), { mode: 0o755 });
  writeFileSync(at("usr/local/libexec/hecate-check/check.sb"), readFileSync(join(SOURCE, "check.sb")), { mode: 0o644 });
  writeFileSync(at("usr/local/libexec/hecate-check/config"), config, { mode: 0o644 });
  writeFileSync(at("usr/local/libexec/hecate-check/created-parent"), "", { mode: 0o644 });
  for (const p of ["usr/local/libexec/hecate-check/run"]) chmodSync(at(p), 0o755);
  chmodSync(at("usr/local/libexec/hecate-check/config"), 0o644);
  chmodSync(at("usr/local/libexec/hecate-check/check.sb"), 0o644);
  const acl = spawnSync("/bin/chmod", ["+a", `user:${me} allow list,search,read,readattr,readextattr,readsecurity,delete,delete_child,file_inherit,directory_inherit`, at("private/var/hecate-check/home")]);
  assert.equal(acl.status, 0, String(acl.stderr));
  // Leftovers of the stopped run: a staged sudoers file, a copy folder, and (killed, not interrupted) the .new file.
  writeFileSync(at("private/var/root/hecate-sudoers.AbCdEf"), "stale\n", { mode: 0o400 });
  mkdirSync(at("private/var/root/hecate-checks-user.AbCdEf/c"), { recursive: true });
}

test("a re-run from the half-installed state (everything but the sudoers rule, leftovers in root's folder) plans only the sudoers rule, and needs no --update", () => {
  const f = fix();
  try {
    halfInstalled(f);
    const mine = { HC_TEST_ROOT_UID: String(userInfo().uid) };
    const r = run(f, SETUP, ["--dry-run"], mine);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Preflight passed/);
    assert.doesNotMatch(r.out, /would run:/, "no dscl, folder, ACL or file step is planned again");
    assert.match(r.out, /ok: \/usr\/local\/libexec\/hecate-check\/run is already this repo's/);
    assert.match(r.out, /ok: \/usr\/local\/libexec\/hecate-check\/check\.sb is already this repo's/);
    assert.match(r.out, /ok: \/usr\/local\/libexec\/hecate-check\/config is already as setup writes it/);
    assert.match(r.out, /ok: the ACL on home/);
    assert.match(r.out, /would write \/private\/etc\/sudoers\.d\/hecate-check \(root:wheel 0440\)/);
    assert.equal((r.out.match(/would write /g) ?? []).length, 1, "the sudoers rule is the only file written");
    // The plain command is enough: the dry run prints it, and the plan never says --update.
    assert.ok(r.out.split("\n").some((l) => l.startsWith("  /usr/bin/sudo /bin/sh -c '") && !l.includes("--update")), r.out);
    // A .new file an earlier, killed run left in the includedir does not refuse the run (it is inert, and step 4 removes it).
    writeFileSync(join(f.prefix, "private/etc/sudoers.d/hecate-check.new"), "stale\n", { mode: 0o400 });
    writeFileSync(join(f.prefix, "private/etc/sudoers"), "#includedir /private/etc/sudoers.d\n");
    const withNew = run(f, SETUP, ["--dry-run"], mine);
    assert.equal(withNew.code, 0, withNew.out);
    // Differences are still refused without --update, and planned with it.
    writeFileSync(join(f.prefix, "usr/local/libexec/hecate-check/run"), "#!/bin/sh\n# an older wrapper\n", { mode: 0o755 });
    refused(run(f, SETUP, ["--dry-run"], mine), /the installed wrapper is not this repo's version \(run again with --update/);
    const upd = run(f, SETUP, ["--dry-run", "--update"], mine);
    assert.equal(upd.code, 0, upd.out);
    assert.match(upd.out, /would run: \/usr\/bin\/install -o root -g wheel -m 0755 .*\/run \/usr\/local\/libexec\/hecate-check\/run\.new/);
  } finally {
    f.cleanup();
  }
});

test("a re-run from the half-installed state refuses a folder on the way that nobody but root can enter, and a wrong mode, naming it", () => {
  const f = fix();
  try {
    halfInstalled(f);
    const mine = { HC_TEST_ROOT_UID: String(userInfo().uid) };
    chmodSync(join(f.prefix, "usr/local"), 0o700);
    refused(run(f, SETUP, ["--dry-run"], mine), /\/usr\/local cannot be entered by other users/);
    chmodSync(join(f.prefix, "usr/local"), 0o755);
    chmodSync(join(f.prefix, "private/var/hecate-check/home/work"), 0o755);
    refused(run(f, SETUP, ["--dry-run"], mine), /home\/work is 0755, setup makes it 0700/);
  } finally {
    f.cleanup();
  }
});
