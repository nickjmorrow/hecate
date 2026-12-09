// What setup creates must come out with the same owner and mode whatever the umask of the shell that runs it. The root
// one-liner sets `umask 077`, and a plain `cp` then makes a 0440 file 0400, which visudo refuses ("bad permissions, should
// be mode 0440"): the first real run failed there. Setup's real steps cannot run here (they need root), so these tests take
// the REAL TEXT of those steps out of checks-user/setup and run it as the person running the test, in a scratch folder,
// under umask 077 (and 022 and 0), with stand-ins only for the paths, for chown (to nobody) and for root:wheel (to the
// tester's own user and group). The modes asserted are what a real run must leave behind.
//
// HC_SETUP_FILE=<path> runs the same tests against another copy of setup (how they were shown to fail on the old code).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { SOURCE } from "./checksuser-rig.ts";

const SETUP = process.env.HC_SETUP_FILE ?? join(SOURCE, "setup");
const UNINSTALL = join(SOURCE, "uninstall");
const text = readFileSync(SETUP, "utf8");
const me = userInfo().username;
const grp = spawnSync("/usr/bin/id", ["-gn"], { encoding: "utf8" }).stdout.trim();

function scratch(): { dir: string; cleanup(): void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hecate-umask-")));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const sq = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** From the line holding `start` up to and including the line holding `end` (searched after it). */
function between(start: string, end: RegExp | string): string {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `setup has no "${start}"`);
  const rest = text.slice(a);
  const m = typeof end === "string" ? rest.indexOf(end) : rest.search(end);
  assert.ok(m >= 0, `no end for "${start}"`);
  const stop = rest.indexOf("\n", m);
  return rest.slice(0, stop < 0 ? undefined : stop);
}

const mode = (p: string) => (statSync(p).mode & 0o7777).toString(8).padStart(4, "0");

// ------------------------------------------------------------------ the sudoers file

/** Step 4's real text (staging, copying, the checks, the move), as a function, with the paths and root:wheel swapped. */
function sudoersScript(dir: string, umask: string, swap: (t: string) => string = (t) => t): string {
  const body = between("STAGE=$(/usr/bin/mktemp", /visudo -c >\/dev\/null \|\|/)
    .replaceAll("/private/var/root/hecate-sudoers", `${dir}/root/hecate-sudoers`)
    .replaceAll("/usr/sbin/visudo", `${dir}/visudo`)
    .replaceAll("root:wheel", `${me}:${grp}`);
  return [
    `umask ${umask}`,
    `SUDOERS_TEXT=${sq(`Defaults!/usr/local/libexec/hecate-check/run env_reset, !env_keep, !setenv, use_pty\n${me} ALL = (_hecatecheck) NOPASSWD: /usr/local/libexec/hecate-check/run ""`)}`,
    `SUDOERS_FILE=${dir}/etc/sudoers.d/hecate-check`,
    'act() { printf "run: %s\\n" "$*"; "$@" || exit 1; }',
    `install_sudoers() {`,
    swap(body),
    `}`,
    `install_sudoers`,
    // Setup's own EXIT guard would remove the file when this shell ends.
    `trap - EXIT INT TERM HUP`,
    `/usr/bin/stat -f 'FINAL %Su:%Sg %Mp%Lp' "$SUDOERS_FILE"`,
  ].join("\n");
}

/** A stand-in for visudo that is as strict as the real one about the mode of what is in the includedir. */
function fakeVisudo(dir: string): void {
  writeFileSync(
    join(dir, "visudo"),
    [
      "#!/bin/sh",
      `SD=${dir}/etc/sudoers.d`,
      'if [ "$1" = -c ]; then',
      '  for f in "$SD"/*; do',
      '    [ -e "$f" ] || continue',
      '    case "${f##*/}" in *.*) continue;; esac',
      '    m=$(/usr/bin/stat -f %Lp "$f")',
      '    [ "$m" = 440 ] || { echo "$f: bad permissions, should be mode 0440" >&2; exit 1; }',
      "  done",
      "fi",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

function runSudoers(umask: string, swap?: (t: string) => string) {
  const s = scratch();
  try {
    mkdirSync(join(s.dir, "etc/sudoers.d"), { recursive: true });
    mkdirSync(join(s.dir, "root"), { mode: 0o700 });
    fakeVisudo(s.dir);
    const r = spawnSync("/bin/sh", ["-c", sudoersScript(s.dir, umask, swap)], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 30_000 });
    const file = join(s.dir, "etc/sudoers.d/hecate-check");
    return {
      code: r.status,
      out: r.stdout + r.stderr,
      final: r.stdout.match(/FINAL (\S+) (\d+)/)?.slice(1, 3).join(" ") ?? null,
      exists: existsSync(file),
      leftovers: readdirSync(join(s.dir, "etc/sudoers.d")).filter((n) => n !== "hecate-check").concat(readdirSync(join(s.dir, "root"))),
    };
  } finally {
    s.cleanup();
  }
}

test("the sudoers file is root:wheel 0440 whatever the umask (the first real run left 0400 under umask 077 and visudo -c refused it)", () => {
  for (const umask of ["077", "027", "022", "0"]) {
    const r = runSudoers(umask);
    assert.equal(r.code, 0, `umask ${umask}: ${r.out}`);
    assert.equal(r.final, `${me}:${grp} 0440`, `umask ${umask}: ${r.out}`);
    assert.deepEqual(r.leftovers, [], `umask ${umask}: the staged file and the .new file are gone`);
  }
});

test("a new sudoers file that is not root:wheel 0440 is never moved into place: the step stops, and nothing is installed", () => {
  // A chmod that does nothing on the new file stands in for any way the mode could come out wrong.
  const r = runSudoers("077", (body) => body.replace('act /bin/chmod 0440 "$SUDOERS_FILE.new"', "true"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the new sudoers file is .* not '.* 0440'; nothing was moved into place/);
  assert.equal(r.exists, false, "nothing was moved into the includedir");
});

test("a new sudoers file that carries an ACL is never moved into place, and the stage and .new files are removed", () => {
  // An ACL entry added to the new file stands in for anything that could widen who may write or read it.
  const r = runSudoers("077", (body) => body.replace('act /bin/chmod 0440 "$SUDOERS_FILE.new"', `act /bin/chmod 0440 "$SUDOERS_FILE.new"; /bin/chmod +a "user:${me} allow write" "$SUDOERS_FILE.new"`));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the new sudoers file has an ACL/);
  assert.equal(r.exists, false);
  assert.deepEqual(r.leftovers, [], "the stage file and the .new file are gone");
});

test("the ACL check fails closed: an ls that fails, or a mode field ending in +, refuses the new sudoers file", () => {
  const stub = (dir: string, body: string) => {
    writeFileSync(join(dir, "ls"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return join(dir, "ls");
  };
  const s = scratch();
  try {
    const failing = stub(s.dir, "echo 'ls: cannot read' >&2; exit 1");
    const r1 = runSudoers("077", (body) => body.replace("/bin/ls ", `${failing} `));
    assert.equal(r1.code, 1, r1.out);
    assert.match(r1.out, /ls could not read the new sudoers file/);
    assert.equal(r1.exists, false);
    assert.deepEqual(r1.leftovers, []);
    const plus = stub(s.dir, "echo '-r--r-----+ 1 root wheel 100 Jan  1 00:00 hecate-check.new'");
    const r2 = runSudoers("077", (body) => body.replace("/bin/ls ", `${plus} `));
    assert.equal(r2.code, 1, r2.out);
    assert.match(r2.out, /has an ACL/);
    assert.equal(r2.exists, false);
    assert.deepEqual(r2.leftovers, []);
  } finally {
    s.cleanup();
  }
});

// ------------------------------------------------------------------ everything else setup creates

/** Steps 2 and 3 as one script, run for real in a scratch prefix under the given umask. */
function foldersAndFiles(umask: string) {
  const s = scratch();
  try {
    const P = join(s.dir, "root");
    mkdirSync(join(P, "private/var"), { recursive: true });
    mkdirSync(join(s.dir, "src"));
    // The repo's files, at modes that are not the ones setup must produce.
    writeFileSync(join(s.dir, "src/run"), "#!/bin/sh\n:\n", { mode: 0o600 });
    writeFileSync(join(s.dir, "src/check.sb"), "(version 1)\n", { mode: 0o600 });
    writeFileSync(join(s.dir, "chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const putFile = between("put_file() {", /^}$/m);
    const steps = between('echo "2. The checks user\'s folders"', /^if \[ "\$DRY" = 0 \]; then\n {2}# BEGIN REAL-ONLY \(reached only when DRY is 0\)\n {2}lock_must_hold/m);
    // (`between` stops at the line holding the end; cut the trailing part of that line off again.)
    const stepsText = steps.slice(0, steps.lastIndexOf('if [ "$DRY" = 0 ]; then'));
    const script = [
      `umask ${umask}`,
      `P=${P}; DRY=0; CHANGES=0; OWNER=${me}; USER_NAME=_hecatecheck`,
      'HC_ROOT=$P/private/var/hecate-check; LIBEXEC=$P/usr/local/libexec/hecate-check; LIBEXEC_PARENT=$P/usr/local/libexec',
      `SRC_RUN=${s.dir}/src/run; SRC_PROFILE=${s.dir}/src/check.sb`,
      `CONFIG_TEXT=${sq("# Written by checks-user/setup.\nOWNER_UID=1\nOWNER_HOME=/Users/x")}`,
      "ROOT_STATE=missing; INBOX_STATE=missing; HOME_STATE=missing; HOME_ACL=0; RESULTS_STATE=missing; WORK_STATE=missing; PARENT_STATE=missing; LIBEXEC_STATE=missing",
      'act() { "$@" || { echo "failed: $*" >&2; exit 1; }; }',
      putFile,
      stepsText,
    ]
      .join("\n")
      .replaceAll("/usr/sbin/chown", `${s.dir}/chown`)
      .replaceAll("-o root -g wheel", `-o ${me} -g ${grp}`)
      .replaceAll("root:wheel", `${me}:${grp}`);
    const r = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, timeout: 30_000 });
    const rel = (p: string) => join(P, p);
    const paths = [
      "usr/local",
      "usr/local/libexec",
      "usr/local/libexec/hecate-check",
      "usr/local/libexec/hecate-check/run",
      "usr/local/libexec/hecate-check/check.sb",
      "usr/local/libexec/hecate-check/config",
      "usr/local/libexec/hecate-check/created-parent",
      "private/var/hecate-check",
      "private/var/hecate-check/inbox",
      "private/var/hecate-check/home",
      "private/var/hecate-check/home/results",
      "private/var/hecate-check/home/work",
    ];
    const modes: Record<string, string> = {};
    for (const p of paths) modes[p] = existsSync(rel(p)) ? mode(rel(p)) : "missing";
    const acl = spawnSync("/bin/ls", ["-lde", rel("private/var/hecate-check/home")], { encoding: "utf8" }).stdout;
    const names = existsSync(rel("usr/local/libexec/hecate-check")) ? readdirSync(rel("usr/local/libexec/hecate-check")).sort() : [];
    return { code: r.status, out: r.stdout + r.stderr, modes, acl, names };
  } finally {
    s.cleanup();
  }
}

const EXPECTED = {
  "usr/local": "0755",
  "usr/local/libexec": "0755",
  "usr/local/libexec/hecate-check": "0755",
  "usr/local/libexec/hecate-check/run": "0755",
  "usr/local/libexec/hecate-check/check.sb": "0644",
  "usr/local/libexec/hecate-check/config": "0644",
  "usr/local/libexec/hecate-check/created-parent": "0644",
  "private/var/hecate-check": "0755",
  "private/var/hecate-check/inbox": "2750",
  "private/var/hecate-check/home": "0700",
  "private/var/hecate-check/home/results": "0700",
  "private/var/hecate-check/home/work": "0700",
};

test("every folder and file steps 2 and 3 make has the mode setup promises, under umask 077, 027, 022 and 0", () => {
  for (const umask of ["077", "027", "022", "0"]) {
    const r = foldersAndFiles(umask);
    assert.equal(r.code, 0, `umask ${umask}: ${r.out}`);
    assert.deepEqual(r.modes, EXPECTED, `umask ${umask}`);
    assert.deepEqual(r.names, ["check.sb", "config", "created-parent", "run"], "no staged file is left behind");
    assert.match(r.acl, new RegExp(`user:${me} allow`), "the ACL on the checks user's home is there");
  }
});

test("uninstall creates no file or folder of its own (it only removes), so no umask can change what it leaves", () => {
  const creating = /(\b(mkdir|install|cp|mktemp|touch|tee|ln)\b|[^0-9&>]>>?\s*[^&/\s]|\b[0-9]>>?\s*[^&/\s])/;
  for (const [i, raw] of readFileSync(UNINSTALL, "utf8").split("\n").entries()) {
    const line = raw.trim();
    if (line.startsWith("#") || line.startsWith("echo") || line.startsWith("RUN_FROM_COPY=")) continue;
    assert.ok(!creating.test(line.replace(/'[^']*'/g, "''").replace(/>\s*\/dev\/null|[0-9]?>&[0-9]|2>\s*\/dev\/null/g, "")), `uninstall:${i + 1}: ${line}`);
  }
});

// ------------------------------------------------------------------ the groups of the checks user

test("setup's id check: machine-added groups (everyone, localaccounts, a sharing, a printing and an app's group) pass; groups that grant something do not", (t) => {
  const prelude = between("DENIED_NAMES=", /^}$/m);
  const idLine = between('  case "$idout" in', "esac");
  const s = scratch();
  // A dscl that knows the numbers of a few groups, as the Mac the test runs on would.
  writeFileSync(join(s.dir, "dscl"), '#!/bin/sh\ncase "$3" in /Groups/access_bpf) echo "PrimaryGroupID: 500";; /Groups/kmem) echo "PrimaryGroupID: 2";; /Groups/tty) echo "PrimaryGroupID: 4";; *) exit 56;; esac\n', { mode: 0o755 });
  const verdict = (idout: string) => {
    const script = ["ID=460; USER_NAME=_hecatecheck", `DSCL=${s.dir}/dscl`, 'ok() { echo PASS; }; bad() { echo FAIL; }', prelude, `idout=${sq(idout)}`, idLine.trim(), 'd=$(denied_groups "$idout"); echo "DENIED:$d"'].join("\n");
    const r = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    return r.stdout.trim().split("\n");
  };
  t.after(() => s.cleanup());
  const head = "uid=460(_hecatecheck) gid=460(_hecatecheck) groups=460(_hecatecheck)";
  // What a real Mac showed: the system and an installed app added these. Names are generic here.
  assert.deepEqual(verdict(`${head},12(everyone),61(localaccounts),333(someapp),778(someprinting),777(somesharing)`), ["PASS", "DENIED:"]);
  assert.deepEqual(verdict(head), ["PASS", "DENIED:"]);
  for (const g of ["80(admin)", "20(staff)", "0(wheel)", "98(_lpadmin)", "204(_developer)", "398(com.apple.access_screensharing)"]) {
    const name = g.slice(g.indexOf("(") + 1, -1);
    const [first, second] = verdict(`${head},12(everyone),${g}`);
    assert.equal(first, "PASS", "the id line itself only checks the first group");
    assert.equal(second, `DENIED:${name}`, g);
  }
  // The names added in round 2, and a group matched by NUMBER under another name: 0, 20, 80 and 204 are fixed, 500, 2 and 4 are what this Mac's dscl says access_bpf, kmem and tty are.
  for (const g of ["500(access_bpf)", "2(kmem)", "4(tty)", "5(operator)", "3(sys)", "0(renamedroot)", "20(renamedstaff)", "80(renamedadmin)", "204(renameddev)", "500(renamedbpf)", "2(renamedkmem)", "4(renamedtty)"]) {
    const name = g.slice(g.indexOf("(") + 1, -1);
    assert.equal(verdict(`${head},12(everyone),${g}`)[1], `DENIED:${name}`, g);
  }
  // A group that merely contains a denied name is not one.
  assert.deepEqual(verdict(`${head},600(notadmin),601(admin2)`), ["PASS", "DENIED:"]);
  // The wrong first group fails the id line.
  assert.equal(verdict("uid=460(_hecatecheck) gid=20(staff) groups=20(staff)")[0], "FAIL");
  // Setup runs the check and fails on it.
  assert.match(text, /_denied=\$\(denied_groups "\$idout"\)\n\s+if \[ -z "\$_denied" \]; then ok .*; else bad ".*in a group that grants something/);
});

// ------------------------------------------------------------------ the dry run and the chain

test("the chain check refuses a folder on the way that other users cannot enter (what install -d leaves above its last folder under umask 077)", () => {
  assert.match(text, /d\?\?\?\?\?\?\?\?\[-T\]\) problem "\$_p cannot be entered by other users/);
  assert.match(text, /\[ -e "\$P\/usr\/local" \] \|\| \[ -L "\$P\/usr\/local" \] \|\| act \/usr\/bin\/install -d -o root -g wheel -m 0755 "\$P\/usr\/local"/);

});
