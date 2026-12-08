// His credential files in the home folder (MCP tokens in ~/.claude.json, keys in ~/.ssh ...) are closed to every
// session shell, check, proof and git call. All of it runs against a fake home folder, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, existsSync, symlinkSync, writeFileSync } from "node:fs";
import { loadConfig } from "../src/hub/config.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitIn, runCheck, sandboxedExec } from "../src/runner/check.ts";
import { HOME_SECRETS, configAllowPaths, configConfinement, configEntriesDenied, homePrivatePaths, validateConfigAllow, homeSecretMatches, userHome } from "../src/runner/private-paths.ts";
import { chatPrivatePaths, confinement } from "../src/runner/session.ts";

const EXPECTED = [
  ".claude.json", ".claude", ".ssh", ".aws", ".config/gh", ".netrc", ".gnupg", "Library/Keychains", ".zshrc.local", ".npmrc", ".pypirc", ".docker/config.json",
  ".zshrc", ".zprofile", ".zshenv", ".git-credentials", ".config/git/credentials", ".kube", ".config/gcloud", ".azure", ".cargo/credentials", ".cargo/credentials.toml", ".gem/credentials", "Library/Cookies",
  "Library/Application Support/Google/Chrome", "Library/Application Support/Firefox", "Library/Safari", "Library/Application Support/Arc", "Library/Application Support/BraveSoftware", "Library/Application Support/Microsoft Edge",
  ".bashrc", ".bash_profile", ".profile", ".zlogin", ".envrc", ".orbstack", ".colima", ".lima", ".config/personal-agent-harness", ".config",
];
// A file to read inside each private path (a folder gets one inside; a file is the path itself).
const FILES: Record<string, string> = {
  ".claude.json": ".claude.json",
  ".claude": ".claude/settings.json",
  ".ssh": ".ssh/id_ed25519",
  ".aws": ".aws/credentials",
  ".config/gh": ".config/gh/hosts.yml",
  ".netrc": ".netrc",
  ".gnupg": ".gnupg/secring.gpg",
  "Library/Keychains": "Library/Keychains/login.keychain-db",
  ".zshrc.local": ".zshrc.local",
  ".npmrc": ".npmrc",
  ".pypirc": ".pypirc",
  ".docker/config.json": ".docker/config.json",
  ".zshrc": ".zshrc",
  ".zprofile": ".zprofile",
  ".zshenv": ".zshenv",
  ".git-credentials": ".git-credentials",
  ".config/git/credentials": ".config/git/credentials",
  ".kube": ".kube/config",
  ".config/gcloud": ".config/gcloud/credentials.db",
  ".azure": ".azure/accessTokens.json",
  ".cargo/credentials": ".cargo/credentials",
  ".cargo/credentials.toml": ".cargo/credentials.toml",
  ".gem/credentials": ".gem/credentials",
  "Library/Cookies": "Library/Cookies/Cookies.binarycookies",
  "Library/Application Support/Google/Chrome": "Library/Application Support/Google/Chrome/Default/Login Data",
  "Library/Application Support/Firefox": "Library/Application Support/Firefox/Profiles/x.default/logins.json",
  "Library/Safari": "Library/Safari/History.db",
  "Library/Application Support/Arc": "Library/Application Support/Arc/User Data/Default/Cookies",
  "Library/Application Support/BraveSoftware": "Library/Application Support/BraveSoftware/Brave-Browser/Default/Login Data",
  "Library/Application Support/Microsoft Edge": "Library/Application Support/Microsoft Edge/Default/Cookies",
  ".bashrc": ".bashrc",
  ".bash_profile": ".bash_profile",
  ".profile": ".profile",
  ".zlogin": ".zlogin",
  ".envrc": ".envrc",
  ".orbstack": ".orbstack/ssh/id_ed25519",
  ".colima": ".colima/_lima/_config/user",
  ".lima": ".lima/_config/user",
  // A made-up file standing in for the harness's token folder; the real one is never opened.
  ".config/personal-agent-harness": ".config/personal-agent-harness/stand-in-token",
  // The rest of ~/.config: a made-up tool's folder, never a real one.
  ".config": ".config/stand-in-tool/settings.json",
};

function fakeHome() {
  const base = mkdtempSync(join(tmpdir(), "hecate-fakehome-"));
  const home = join(base, "home");
  const project = join(base, "project");
  mkdirSync(project, { recursive: true });
  for (const f of Object.values(FILES)) {
    mkdirSync(dirname(join(home, f)), { recursive: true });
    writeFileSync(join(home, f), "FAKE-SECRET\n");
  }
  writeFileSync(join(home, "notes.txt"), "plain\n");
  // What git keeps in ~/.config/git besides its credentials file, and a made-up folder a config may allow.
  writeFileSync(join(home, ".config/git/config"), "[user]\n\tname = Stand In\n");
  writeFileSync(join(home, ".config/git/ignore"), "*.stand-in\n");
  mkdirSync(join(home, ".config/stand-in-allowed"), { recursive: true });
  writeFileSync(join(home, ".config/stand-in-allowed/settings.json"), "ALLOWED\n");
  // Links in ~/.config that lead out of it: to a folder holding a file, to the home folder itself (an ancestor).
  mkdirSync(join(base, "outside"), { recursive: true });
  writeFileSync(join(base, "outside", "linked-secret"), "FAKE-SECRET\n");
  symlinkSync(join(base, "outside"), join(home, ".config/stand-in-link"));
  symlinkSync(home, join(home, ".config/stand-in-up"));
  return { base, home, project, done: () => rmSync(base, { recursive: true, force: true }) };
}

const run = (h: ReturnType<typeof fakeHome>, command: string) =>
  sandboxedExec(["/bin/sh", "-c", command], { projectPath: h.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: h.home });

test("the private path list names every credential file in the home folder", () => {
  assert.deepEqual(HOME_SECRETS, EXPECTED);
  assert.deepEqual(homePrivatePaths("/Users/me"), EXPECTED.map((p) => join("/Users/me", p)));
});

test("a passed HOME is kept, and the home to protect is injectable", async () => {
  const h = fakeHome();
  const was = process.env.HECATE_USER_HOME;
  try {
    const r = await run(h, 'echo "$HOME"');
    assert.equal(r.stdout.trim(), h.home, "sandboxedExec no longer swaps in the real HOME");
    process.env.HECATE_USER_HOME = h.home;
    assert.equal(userHome(), h.home);
  } finally {
    if (was === undefined) delete process.env.HECATE_USER_HOME;
    else process.env.HECATE_USER_HOME = was;
    h.done();
  }
});

for (const secret of EXPECTED) {
  test(`a sandboxed shell cannot read or write ~/${secret}, whatever privatePaths holds`, async () => {
    const h = fakeHome();
    try {
      const file = join(h.home, FILES[secret]);
      const read = await run(h, `cat "${file}"`);
      assert.equal(read.ok, false, read.out);
      assert.match(read.out, /Operation not permitted/);
      assert.doesNotMatch(read.out, /FAKE-SECRET/);
      const write = await run(h, `echo planted > "${file}"`);
      assert.equal(write.ok, false, "never written");
      assert.equal(readFileSync(file, "utf8"), "FAKE-SECRET\n");
      // A folder is closed whole: a new file in it is refused too.
      if (FILES[secret] !== secret) assert.equal((await run(h, `echo x > "${join(h.home, secret, "new")}"`)).ok, false);
      // Control: the rest of the home folder is not blocked, so the refusal above is this path's own.
      const other = await run(h, `cat "${join(h.home, "notes.txt")}"`);
      assert.equal(other.stdout, "plain\n");
    } finally {
      h.done();
    }
  });
}

test("the project check, and the git calls Hecate makes, run under the same refusals", async () => {
  const h = fakeHome();
  const was = process.env.HECATE_USER_HOME;
  process.env.HECATE_USER_HOME = h.home;
  try {
    writeFileSync(join(h.project, "check.sh"), EXPECTED.map((p) => `cat "${join(h.home, FILES[p])}" >/dev/null 2>&1 && echo "${p}=ESCAPED" || echo "${p}=blocked"`).join("\n") + "\n");
    const r = await runCheck({ command: "sh check.sh > out.txt; cat out.txt", projectPath: h.project, privatePaths: [], hubPort: 1, home: h.home });
    assert.equal(r.ok, true);
    const out = readFileSync(join(h.project, "out.txt"), "utf8");
    assert.doesNotMatch(out, /ESCAPED/, out);
    assert.equal(out.trim().split("\n").length, EXPECTED.length);
    // git reads files too (hash-object): its profile is the check's.
    const git = gitIn({ privatePaths: [], hubPort: 1 }, h.project);
    for (const p of [".ssh", ".claude.json", ".aws"]) {
      const hashed = await git(["hash-object", join(h.home, FILES[p])]);
      assert.equal(hashed.ok, false, p);
    }
    assert.equal((await git(["hash-object", join(h.home, "notes.txt")])).ok, true, "control: other files are readable");
    assert.ok(existsSync(join(h.home, ".ssh", "id_ed25519")));
  } finally {
    if (was === undefined) delete process.env.HECATE_USER_HOME;
    else process.env.HECATE_USER_HOME = was;
    h.done();
  }
});

// ~/.config for workers: closed whole, except git's settings and the folders a config allows.
const run2 = (h: ReturnType<typeof fakeHome>, command: string, configAllow?: string[]) =>
  sandboxedExec(["/bin/sh", "-c", command], { projectPath: h.project, privatePaths: [], hubPort: 1, timeoutMs: 20_000, maxBuffer: 1 << 20, home: h.home, configAllow });

test("git still reads ~/.config/git/config in the check's profile, and not its credentials file", async () => {
  const h = fakeHome();
  try {
    const name = await run2(h, "/usr/bin/git config --global --get user.name");
    assert.equal(name.ok, true, name.out);
    assert.equal(name.stdout.trim(), "Stand In");
    assert.equal((await run2(h, `cat "${join(h.home, ".config/git/ignore")}"`)).stdout, "*.stand-in\n");
    const creds = await run2(h, `cat "${join(h.home, ".config/git/credentials")}"`);
    assert.equal(creds.ok, false);
    assert.doesNotMatch(creds.out, /FAKE-SECRET/);
    assert.equal((await run2(h, `echo x > "${join(h.home, ".config/git/credentials")}"`)).ok, false);
    assert.equal((await run2(h, `echo x > "${join(h.home, ".config/git/config")}"`)).ok, false, "git's settings are read, never written");
    // A credential-named file made in git's folder is closed too.
    writeFileSync(join(h.home, ".config/git/stand-in-api-key"), "FAKE-SECRET\n");
    assert.equal((await run2(h, `cat "${join(h.home, ".config/git/stand-in-api-key")}"`)).ok, false);
    // And through the real path of the home folder.
    assert.equal((await run2(h, `cat "${join(realpathSync(h.home), ".config/git/credentials")}"`)).ok, false);
  } finally {
    h.done();
  }
});

test("a folder named in worker.configAllow is readable (never writable), and a credential inside it is not", async () => {
  const h = fakeHome();
  try {
    const file = join(h.home, ".config/stand-in-allowed/settings.json");
    assert.equal((await run2(h, `cat "${file}"`)).ok, false, "closed by default");
    const open = await run2(h, `cat "${file}"`, ["stand-in-allowed"]);
    assert.equal(open.stdout, "ALLOWED\n", open.out);
    assert.equal((await run2(h, `echo x > "${file}"`, ["stand-in-allowed"])).ok, false);
    writeFileSync(join(h.home, ".config/stand-in-allowed/api-key"), "FAKE-SECRET\n");
    assert.equal((await run2(h, `cat "${join(h.home, ".config/stand-in-allowed/api-key")}"`, ["stand-in-allowed"])).ok, false);
    // The other folders stay closed.
    assert.equal((await run2(h, `cat "${join(h.home, FILES[".config"])}"`, ["stand-in-allowed"])).ok, false);
    assert.equal((await run2(h, `cat "${join(h.home, FILES[".config/gh"])}"`, ["stand-in-allowed"])).ok, false);
  } finally {
    h.done();
  }
});

test("a link in ~/.config that leads out of it is closed where it leads, in the check's profile and the session sandbox", async () => {
  const h = fakeHome();
  try {
    const through = join(h.home, ".config/stand-in-link/linked-secret");
    const direct = join(h.base, "outside", "linked-secret");
    for (const allow of [undefined, ["stand-in-allowed"]]) {
      for (const f of [through, direct]) {
        const r = await run2(h, `cat "${f}"`, allow);
        assert.equal(r.ok, false, r.out);
        assert.doesNotMatch(r.out, /FAKE-SECRET/);
      }
      // A link to the home folder (above ~/.config) is not denied at its target, which would shut the whole home;
      // what is read through it meets the target's own rules.
      assert.equal((await run2(h, `cat "${join(h.home, ".config/stand-in-up/.ssh/id_ed25519")}"`, allow)).ok, false);
      assert.equal((await run2(h, `cat "${join(h.home, "notes.txt")}"`, allow)).stdout, "plain\n", "control: the home folder still reads");
    }
    assert.ok(configEntriesDenied(h.home, []).includes(realpathSync(join(h.base, "outside"))));
    const c = configConfinement(h.home, []);
    assert.ok(c.dirs.includes(realpathSync(join(h.base, "outside"))), "the session sandbox closes where the link leads");
    assert.ok(!c.dirs.includes(realpathSync(h.home)), "never the folder above ~/.config");
  } finally {
    h.done();
  }
});

test("an allowed folder must really lie inside ~/.config, and a credential-named file at any depth in one stays closed", async () => {
  const h = fakeHome();
  try {
    // Links out of ~/.config, or to it or above it, are never allowed back.
    assert.deepEqual(configAllowPaths(h.home, ["stand-in-allowed", "stand-in-link", "stand-in-up"]).map((p) => p.slice(join(h.home, ".config").length + 1)), ["git", "stand-in-allowed"]);
    assert.equal((await run2(h, `cat "${join(h.home, ".config/stand-in-link/linked-secret")}"`, ["stand-in-link"])).ok, false);
    assert.equal((await run2(h, `cat "${join(h.home, ".config/stand-in-up/.ssh/id_ed25519")}"`, ["stand-in-up"])).ok, false);
    // An allowed name that links to a sibling folder gives no allowRead entry (it would open the sibling).
    symlinkSync(join(h.home, ".config/gh"), join(h.home, ".config/stand-in-alias"));
    assert.ok(!configAllowPaths(h.home, ["stand-in-alias"]).some((p) => p.endsWith("stand-in-alias")));
    const al = configConfinement(h.home, ["stand-in-alias"]);
    assert.ok(!al.allowRead.some((p) => p.includes("stand-in-alias") || p.endsWith("/.config/gh")), "no allowRead for the link or its target");
    assert.equal((await run2(h, `cat "${join(h.home, FILES[".config/gh"])}"`, ["stand-in-alias"])).ok, false);
    assert.equal((await run2(h, `cat "${join(h.home, ".config/stand-in-alias/hosts.yml")}"`, ["stand-in-alias"])).ok, false);
    // A credential-named file deep inside an allowed folder, and one under git.
    for (const f of [".config/stand-in-allowed/deep/er/stand-in-secret", ".config/git/sub/stand-in-api-key"]) {
      mkdirSync(dirname(join(h.home, f)), { recursive: true });
      writeFileSync(join(h.home, f), "FAKE-SECRET\n");
      const r = await run2(h, `cat "${join(h.home, f)}"`, ["stand-in-allowed"]);
      assert.equal(r.ok, false, f);
      assert.doesNotMatch(r.out, /FAKE-SECRET/);
    }
    writeFileSync(join(h.home, ".config/stand-in-allowed/deep/er/plain.txt"), "ALLOWED\n");
    assert.equal((await run2(h, `cat "${join(h.home, ".config/stand-in-allowed/deep/er/plain.txt")}"`, ["stand-in-allowed"])).stdout, "ALLOWED\n", "control");
    // How the session sandbox gets it: the folder closed whole (read and write), the allowed ones back, credentials as such.
    const c = configConfinement(h.home, ["stand-in-allowed"]);
    assert.ok(c.dirs.includes(join(h.home, ".config")));
    assert.ok(c.allowRead.includes(join(h.home, ".config/git")) && c.allowRead.includes(join(h.home, ".config/stand-in-allowed")));
    assert.ok(!c.allowRead.some((p) => p.includes("stand-in-link") || p.includes("stand-in-up") || p.includes("stand-in-tool")));
    for (const f of [".config/git/credentials", ".config/stand-in-allowed/deep/er/stand-in-secret", ".config/git/sub/stand-in-api-key"]) assert.ok(c.denyFiles.includes(join(h.home, f)), f);
    const s = confinement({ privatePaths: [], allowedDomains: [] }, [], [], c);
    assert.ok(s.sandbox.filesystem.denyWrite.includes(join(h.home, ".config")), "~/.config itself is in denyWrite");
    assert.ok(s.sandbox.filesystem.denyRead.includes(join(h.home, ".config")));
    assert.ok(((s.sandbox.filesystem as any).allowRead as string[]).includes(join(h.home, ".config/git")));
    assert.deepEqual((s.sandbox.credentials as any).files.map((f: any) => f.mode), c.denyFiles.map(() => "deny"));
    // A chat gets none of it: confinement without it closes only what it is given.
    const chat = confinement({ privatePaths: [], allowedDomains: [] });
    assert.ok(!chat.sandbox.filesystem.denyRead.includes(join(h.home, ".config")));
    assert.equal((chat.sandbox.credentials as any).files, undefined);
  } finally {
    h.done();
  }
});

test("the session sandbox gets every entry of ~/.config but git's and the allowed ones, by name, and never a file's contents", () => {
  const h = fakeHome();
  try {
    const denied = configEntriesDenied(h.home, []);
    for (const n of ["stand-in-tool", "stand-in-allowed", "gh", "gcloud", "personal-agent-harness"]) assert.ok(denied.includes(join(h.home, ".config", n)), n);
    assert.ok(!denied.includes(join(h.home, ".config", "git")), "git's settings stay readable");
    assert.ok(denied.includes(join(h.home, ".config/git/credentials")), "its credentials stay closed");
    const allowed = configEntriesDenied(h.home, ["stand-in-allowed"]);
    assert.ok(!allowed.includes(join(h.home, ".config", "stand-in-allowed")));
    assert.ok(allowed.includes(join(h.home, ".config", "stand-in-tool")));
    assert.deepEqual(configEntriesDenied(join(h.home, "nowhere"), []), []);
    // In the sandbox's settings they land in denyRead and denyWrite, and the guard's Read and Edit denies.
    const c = confinement({ privatePaths: [...homePrivatePaths(h.home).filter((p) => p !== join(h.home, ".config")), ...denied], allowedDomains: [] });
    const stand = join(h.home, ".config", "stand-in-tool");
    assert.ok(c.sandbox.filesystem.denyRead.includes(stand));
    assert.ok(c.sandbox.filesystem.denyWrite.includes(stand));
    assert.ok(c.disallowedTools.includes(`Read(/${stand}/**)`));
    assert.ok(c.disallowedTools.includes(`Edit(/${stand}/**)`));
    assert.ok(!c.sandbox.filesystem.denyRead.includes(join(h.home, ".config", "git")));
  } finally {
    h.done();
  }
});

test("worker.configAllow takes plain folder names only, and the config refuses the rest", () => {
  assert.deepEqual(validateConfigAllow([]), []);
  assert.deepEqual(validateConfigAllow(["stand-in-allowed", "stand-in-allowed", "other-tool"]), ["stand-in-allowed", "other-tool"]);
  assert.deepEqual(validateConfigAllow(["Stand-In-Allowed", "stand-in-allowed"]), ["Stand-In-Allowed"], "names compare in lower case");
  for (const bad of ["a/b", "/etc", "..", "../x", "x/..", ".", "", " x", "x ", "~/x", "a\\b", "x\0", "stand-in/", ".config/x", "git", "Git", "GIT", "gh", "GH", "Gcloud", "gcloud", "personal-agent-harness", "Personal-Agent-Harness", "CREDENTIALS", "credentials", "my-api-key", "oauth", "auth-token", "stand-in-secret", 3, null, { a: 1 }]) {
    assert.throws(() => validateConfigAllow([bad]), /worker\.configAllow/, JSON.stringify(bad));
  }
  assert.throws(() => validateConfigAllow("stand-in"), /list of folder names/);
  const dir = mkdtempSync(join(tmpdir(), "hecate-config-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    const write = (c: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify(c));
    write({});
    assert.deepEqual(loadConfig().worker, { configAllow: [] });
    write({ worker: { configAllow: ["stand-in-allowed"] } });
    assert.deepEqual(loadConfig().worker.configAllow, ["stand-in-allowed"]);
    for (const bad of [{ configAllow: ["../x"] }, { configAllow: ["/abs"] }, { configAllow: ["."] }, { configAllow: ["a/b"] }, { configAllow: ["my-credentials"] }, { configAllow: "x" }]) {
      write({ worker: bad });
      assert.throws(loadConfig, /worker\.configAllow/, JSON.stringify(bad));
    }
    write({ worker: { configAllows: [] } });
    assert.throws(loadConfig, /no setting "configAllows"/);
    write({ worker: [] });
    assert.throws(loadConfig, /worker must be an object/);
  } finally {
    if (was === undefined) delete process.env.HECATE_HOME;
    else process.env.HECATE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the session sandbox's denyRead lists them all, and ~/.claude stays open only where his copies are", () => {
  const h = fakeHome();
  try {
    const priv = homePrivatePaths(h.home);
    const c = confinement({ privatePaths: priv, allowedDomains: [] });
    for (const p of priv) {
      assert.ok(c.sandbox.filesystem.denyRead.includes(p), p);
      assert.ok(c.sandbox.filesystem.denyWrite.includes(p), p);
      assert.ok(c.disallowedTools.includes(`Read(/${p}/**)`), p);
    }
    // The copied folders inside a private folder are the only holes; everything around them is still refused.
    const copies = [join(h.home, ".claude", "skills")];
    mkdirSync(copies[0], { recursive: true });
    const c2 = confinement({ privatePaths: priv, allowedDomains: [] }, copies);
    assert.deepEqual((c2.sandbox.filesystem as any).allowRead, copies);
    assert.ok(c2.disallowedTools.includes(`Read(/${join(h.home, ".claude", "settings.json")})`));
    assert.ok(!c2.disallowedTools.some((d) => d.includes(`${join(h.home, ".claude", "skills")}`)));
    assert.ok(c2.sandbox.filesystem.denyRead.includes(join(h.home, ".ssh")));
  } finally {
    h.done();
  }
});

test("under npm test, ~ is a stand-in folder: nothing resolves to the real home", async () => {
  const { homedir, tmpdir: tmp } = await import("node:os");
  assert.equal(homedir(), process.env.HECATE_USER_HOME);
  assert.equal(userHome(), homedir());
  assert.ok(homedir().startsWith(tmp()) || homedir().includes("hecate-testhome"), homedir());
});

// Names that start with a private file's name: backups and rotations of ~/.claude.json hold the same MCP tokens.
const BACKUPS = [".claude.json.backup", ".claude.json.bak-2026-12-01", ".claude.json.corrupted.1700000000000", ".claude.json~"];

for (const name of BACKUPS) {
  test(`a sandboxed shell cannot read or write ~/${name}`, async () => {
    const h = fakeHome();
    try {
      writeFileSync(join(h.home, name), "FAKE-SECRET\n");
      const read = await run(h, `cat "${join(h.home, name)}"`);
      assert.equal(read.ok, false, read.out);
      assert.match(read.out, /Operation not permitted/);
      assert.equal((await run(h, `echo x > "${join(h.home, name)}"`)).ok, false);
      // A backup made after the run started is closed too (no list was read ahead of time).
      assert.equal((await run(h, `echo x > "${join(h.home, ".claude.json.new")}"`)).ok, false);
      assert.equal((await run(h, `cat "${join(h.home, "notes.txt")}"`)).stdout, "plain\n", "control");
    } finally {
      h.done();
    }
  });
}

test("the session sandbox lists the backups that exist, and the check's profile matches any suffix", () => {
  const h = fakeHome();
  try {
    for (const name of BACKUPS) writeFileSync(join(h.home, name), "x\n");
    const found = homeSecretMatches(h.home);
    for (const name of BACKUPS) assert.ok(found.includes(join(h.home, name)), name);
    assert.ok(!found.includes(join(h.home, ".claude.json")), "the file itself is in the fixed list");
    assert.deepEqual(homeSecretMatches(join(h.home, "nowhere")), []);
  } finally {
    h.done();
  }
});

test("zsh and bash still start with their startup files closed", async () => {
  const h = fakeHome();
  try {
    for (const argv of ["zsh -c 'echo started'", "zsh -l -c 'echo started'", "bash -c 'echo started'", "bash -l -c 'echo started'", "sh -c 'echo started'"]) {
      const r = await run(h, argv);
      assert.equal(r.ok, true, `${argv}: ${r.out}`);
      assert.match(r.stdout, /started/, argv);
    }
  } finally {
    h.done();
  }
});

test("a chat in his ~/.claude closes settings backups, backups/ and session-env/, and leaves skills and snapshots open", () => {
  const h = fakeHome();
  try {
    const dir = join(h.home, ".claude");
    for (const f of ["settings.json", "settings.json.bak-1", "settings.local.json", "settings.local.json.old", "settings.backup.json", "skills/a/SKILL.md", "shell-snapshots/s.sh", "backups/x", "session-env/y"]) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "x\n");
    }
    const denied = chatPrivatePaths(homePrivatePaths(h.home), dir);
    for (const f of [".credentials.json", "settings.json", "settings.json.bak-1", "settings.local.json", "settings.local.json.old", "settings.backup.json", "backups", "session-env", ".claude.json"]) assert.ok(denied.includes(join(dir, f)), f);
    for (const f of ["skills", "shell-snapshots"]) assert.ok(!denied.some((d) => d === join(dir, f) || d.startsWith(join(dir, f) + "/")), f);
    assert.ok(!denied.includes(dir), "not the whole folder");
    assert.ok(denied.includes(join(h.home, ".ssh")), "the rest is as it was");
  } finally {
    h.done();
  }
});
