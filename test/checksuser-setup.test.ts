// checks-user/setup and checks-user/uninstall, only ever as a DRY RUN or refused early (never a real run: nobody runs
// sudo here). Test settings (HC_TEST_*: a path prefix, stand-ins for dscl, xcode-select and defaults) work only with
// --dry-run; the real run refuses them. Every script run here is started under a Seatbelt profile that refuses every
// file write outside a test folder, every launch of sudo, visudo, sysadminctl and the tools that change files or
// users, and the network: a dry run that tried any of it would fail, not change something.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
      '  if [ -n "${4:-}" ]; then awk -v a="$4:" \'index($0,a)==1{p=1;print;next} p&&/^ /{print;next} {p=0}\' "$D/$rec"; else cat "$D/$rec"; fi',
      "  exit 0",
      "fi",
      'echo "dscl: unexpected call: $*" >&2; exit 99',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  writeFileSync(join(fake, "xcode-select"), "#!/bin/sh\necho /Applications/Xcode.app/Contents/Developer\n", { mode: 0o755 });
  writeFileSync(join(fake, "defaults"), "#!/bin/sh\necho 27.0\n", { mode: 0o755 });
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
      : { HC_TEST_PREFIX: f.prefix, HC_TEST_DSCL: join(f.fake, "dscl"), HC_TEST_XCODE_SELECT: join(f.fake, "xcode-select"), HC_TEST_DEFAULTS: join(f.fake, "defaults"), HC_TEST_USER: me };
  const r = spawnSync("/usr/bin/sandbox-exec", ["-f", profilePath, "/bin/sh", script, ...args], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", ...hooks, ...env }, timeout: 60_000 });
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}

const record = (f: Fix, kind: "Users" | "Groups", name: string, lines: string[]) => writeFileSync(join(f.fake, `${kind}__${name}`), lines.join("\n") + "\n");
const goodUser = ["RecordName: _hecatecheck", "UniqueID: 460", "PrimaryGroupID: 460", "UserShell: /usr/bin/false", "NFSHomeDirectory: /private/var/hecate-check/home", "RealName:", " Hecate checks", "Password: *", "IsHidden: 1", "GeneratedUID: ABC"];
const goodGroup = ["RecordName: _hecatecheck", "PrimaryGroupID: 460", "Password: *", "RealName:", " Hecate checks"];

test("the setup dry run prints the plan and the two sudoers lines verbatim, and the digest of what would run as root", () => {
  const f = fix();
  try {
    const r = run(f, SETUP, ["--dry-run"]);
    assert.equal(r.code, 0, r.out);
    // The two lines, character for character (the first has no !use_pty: sudo's default stays; the wrapper refuses a terminal itself).
    assert.ok(r.out.includes("      | Defaults!/usr/local/libexec/hecate-check/run env_reset, !env_keep, !setenv\n"), r.out);
    assert.ok(r.out.includes(`      | ${me} ALL = (_hecatecheck : _hecatecheck) NOPASSWD: /usr/local/libexec/hecate-check/run ""\n`), r.out);
    // Every step, in order.
    const order = ["1. The group and the user", "2. The checks user's folders", "3. The wrapper", "4. The sudoers rule", "5. Checks afterwards"].map((s) => r.out.indexOf(s));
    assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), r.out);
    for (const s of [
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck UniqueID 460",
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck PrimaryGroupID 460",
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck UserShell /usr/bin/false",
      "would run: /usr/bin/dscl . -create /Users/_hecatecheck IsHidden 1",
      "would run: /usr/bin/dscl . -create /Groups/_hecatecheck PrimaryGroupID 460",
      `would run: /usr/sbin/chown ${me}:_hecatecheck /private/var/hecate-check/inbox`,
      "/bin/chmod 2750 /private/var/hecate-check/inbox",
      "would run: /bin/chmod +a 'user:" + me + " allow list,search,read,readattr,readextattr,readsecurity,delete,delete_child,file_inherit,directory_inherit' /private/var/hecate-check/home",
      "OWNER_UID=" + userInfo().uid,
    ]) assert.ok(r.out.includes(s), s);
    assert.ok(!/NFSHomeDirectory \/Users/.test(r.out) && !r.out.includes("sysadminctl "), "dscl, not sysadminctl; the home is the checks user's own");
    const digest = createHash("sha256").update(readFileSync(join(SOURCE, "run"))).update(readFileSync(join(SOURCE, "check.sb"))).update(readFileSync(SETUP)).digest("hex");
    assert.ok(r.out.includes(`--expect ${digest}`), "the digest is of run, check.sb and setup");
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
      const ok = /\bact\b/.test(line) || /^(echo|printf)\b/.test(line) || /\bthen echo\b/.test(line) || /^\[.*\].*&&.*echo/.test(line);
      assert.ok(ok, `${file}:${i + 1}: ${line}`);
    }
    assert.equal(inReal, false);
  }
  // The real-only blocks sit in the branch where DRY is 0.
  const setup = readFileSync(SETUP, "utf8");
  assert.equal((setup.match(/# BEGIN REAL-ONLY/g) ?? []).length, 3);
  assert.equal((setup.match(/# END REAL-ONLY/g) ?? []).length, 3);
});

test("a real run needs root, and the test settings work only in a dry run: both refuse before doing anything", () => {
  const f = fix();
  try {
    for (const script of [SETUP, UNINSTALL]) {
      const plain = run(f, script, [], {}, { hooks: false });
      assert.equal(plain.code, 2, plain.out);
      assert.match(plain.out, /needs root/);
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
    ["the group has members", (f) => record(f, "Groups", "_hecatecheck", [...goodGroup, "GroupMembership: nick"]), /attribute setup did not set: GroupMembership/],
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
    for (const d of ["private/etc/sudoers.d", "usr/local/libexec/hecate-check", "private/var/hecate-check/home"]) mkdirSync(join(f.prefix, d), { recursive: true });
    writeFileSync(join(f.prefix, "private/etc/sudoers.d/hecate-check"), "x\n");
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
      at("would run: /bin/rm -f /private/etc/sudoers.d/hecate-check"),
      at("2. Every process"),
      at("3. The wrapper folder"),
      at("would run: /bin/rm -rf /usr/local/libexec/hecate-check"),
      at("would run: /bin/rmdir /usr/local/libexec"),
      at("4. The checks user's root folder"),
      at("would run: /bin/rm -rf /private/var/hecate-check"),
      at("5. The folders"),
      at("-delete /Users/_hecatecheck"),
      at("-delete /Groups/_hecatecheck"),
    ];
    assert.deepEqual([...steps].sort((a, b) => a - b), steps, "in the design's order");
    assert.ok(r.out.includes(`--expect ${createHash("sha256").update(readFileSync(UNINSTALL)).digest("hex")}`));
  } finally {
    f.cleanup();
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
