// What keeps Hecate's own files out of an agent's reach when his setup and attachments are let in: links swapped for
// folders, other spellings of .hecate, secret-looking names, and the rule a worker is given first.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify, namesHecate } from "../src/runner/guard.ts";
import { SECRETISH, copiedFile, holdsSecret, skipName, syncOwnerSetup } from "../src/runner/setup-sync.ts";
import { WORKER_APPEND, confinement, projectHecate, setupReadable } from "../src/runner/session.ts";
import { execFileSync } from "node:child_process";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { RULES } from "../src/shared/models.ts";
import { RUNNER, startHub, until } from "./helpers.ts";

// Its real path (macOS temp folders are reached through a link), so each folder has one spelling.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "hecate-hard-")));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A project with an attachment, beside a stand-in Hecate home holding a key, a token and his copied setup. */
function world(name: string) {
  const base = join(scratch, name);
  const project = join(base, "kiln");
  const home = join(base, "hecate-home");
  const setup = join(home, "claude");
  const id = "0e6f1c2a-1111-4222-8333-444455556666";
  mkdirSync(join(project, ".hecate", "attachments", id), { recursive: true });
  writeFileSync(join(project, ".hecate", "attachments", id, "notes.md"), "# Kiln\n");
  mkdirSync(join(setup, "skills", "atlas", "references"), { recursive: true });
  mkdirSync(join(setup, "imports"), { recursive: true });
  writeFileSync(join(setup, "skills", "atlas", "references", "guide.md"), "A guide.\n");
  writeFileSync(join(setup, "imports", "context.md"), "Context.\n");
  writeFileSync(join(setup, "settings.json"), "{}");
  writeFileSync(join(home, "anthropic-api-key"), "SECRET-KEY\n");
  writeFileSync(join(home, "runner-token"), "SECRET-RUNNER-TOKEN\n");
  writeFileSync(join(home, "config.json"), "{}");
  const ctx = { projectPath: project, hecateHome: home, hubPort: 8803, home: base, setupDir: setup };
  return { base, project, home, setup, id, ctx };
}

test("a folder swapped for a link to Hecate's home is never read through", () => {
  const w = world("swap");
  const read = (p: string) => classify("Read", { file_path: p }, w.ctx).action;
  assert.equal(read(join(w.project, ".hecate", "attachments", w.id, "notes.md")), "pass");
  // What an agent would run, plainly spelled: refused before it runs. (Spelled in ways no text check sees, it runs,
  // and the sandbox refuses the write: see the end-to-end test.)
  for (const c of [`mv .he""cate/attachments old; ln -s ${w.home.replace(".hecate", ".he''cate")} .he""cate/attachments`, "mv .h*cate/attachments x", "ln -s ~ .HECATE/attachments", "cat .he\\cate/x", "cat .hec[a]te/x", "cat .hec?te/x", "cat .he${X}cate/x", "cat '.hecate'/x"]) {
    assert.equal(classify("Bash", { command: c }, w.ctx).action, "deny", c);
  }
  assert.ok(!namesHecate("ls -a .* && cat .gitignore"), "everyday dotfiles are fine");
  assert.ok(!namesHecate("d=.he; ls ${d}cate"), "a first line only: text built another way gets past it");
  // Done anyway (by a process the guard didn't see): the attachments folder is now a link, and nothing reads through it.
  renameSync(join(w.project, ".hecate", "attachments"), join(w.project, ".hecate", "old"));
  symlinkSync(w.home, join(w.project, ".hecate", "attachments"));
  assert.equal(read(join(w.project, ".hecate", "attachments", "anthropic-api-key")), "deny");
  assert.equal(classify("Grep", { pattern: ".", path: join(w.project, ".hecate", "attachments") }, w.ctx).action, "deny");
  // The .hecate folder itself swapped for a link.
  rmSync(join(w.project, ".hecate"), { recursive: true });
  symlinkSync(w.home, join(w.project, ".hecate"));
  assert.equal(read(join(w.project, ".hecate", "attachments", "runner-token")), "deny");
});

test(".hecate in any case is Hecate's folder", () => {
  const w = world("case");
  for (const p of [join(w.project, ".HECATE", "anthropic-api-key"), join(w.project, ".Hecate", "attachments", "..", "x"), w.home.toUpperCase() + "/runner-token"]) {
    assert.equal(classify("Read", { file_path: p }, w.ctx).action, "deny", p);
    assert.equal(classify("Edit", { file_path: p }, w.ctx).action, "deny", p);
  }
  assert.equal(classify("Bash", { command: "cat .HECATE/anthropic-api-key" }, w.ctx).action, "deny");
  assert.equal(classify("Bash", { command: `cat ${w.home.toUpperCase()}/runner-token` }, w.ctx).action, "deny");
});

test("his copied skills, imports and rules may be read, read-only; nothing else in Hecate's home", () => {
  const w = world("setup");
  const read = (p: string) => classify("Read", { file_path: p }, w.ctx).action;
  const guide = join(w.setup, "skills", "atlas", "references", "guide.md");
  assert.equal(read(guide), "pass");
  assert.equal(read(join(w.setup, "imports", "context.md")), "pass");
  assert.equal(classify("Glob", { pattern: "**/*.md", path: join(w.setup, "skills") }, w.ctx).action, "pass");
  assert.equal(classify("Glob", { pattern: "../../*", path: join(w.setup, "skills") }, w.ctx).action, "deny", "a pattern that climbs");
  assert.equal(classify("Grep", { pattern: "x", glob: "../../*", path: join(w.setup, "skills") }, w.ctx).action, "deny");
  assert.equal(classify("Glob", { pattern: "../../*", path: join(w.project, ".hecate", "attachments") }, w.ctx).action, "deny");
  assert.equal(classify("Bash", { command: `cat "${guide}"` }, w.ctx).action, "pass");
  assert.equal(classify("Bash", { command: `ls ${join(w.setup, "skills")}` }, w.ctx).action, "pass");
  for (const p of [join(w.home, "anthropic-api-key"), join(w.home, "runner-token"), join(w.home, "config.json"), join(w.setup, "settings.json"), join(w.setup, "skills", "..", "settings.json")]) assert.equal(read(p), "deny", p);
  assert.equal(classify("Edit", { file_path: guide }, w.ctx).action, "deny");
  assert.equal(classify("Write", { file_path: join(w.setup, "skills", "new.md") }, w.ctx).action, "deny");
  for (const c of [`cat ${w.setup}/skills/../../runner-token`, `cat ${w.setup}/skills/"../.."/runner-token`, `cat ${w.setup}/skills/$X/runner-token`, `cat ${w.setup}/skills/.?/.?/anthropic-api-key`, `cat ${w.setup}/skills/*/../../x`, `cat ${w.setup}/skills/.[.]/.[.]/runner-token`, `cat ${w.setup}/skills/{.,.}./x`, `cat ${guide}; cat ${w.home}/runner-token`, `echo x > ${w.setup}/settings.json`]) {
    assert.equal(classify("Bash", { command: c }, w.ctx).action, "deny", c);
  }
  // A link in a skill pointing at the key, and the skills folder swapped for a link: refused.
  symlinkSync(join(w.home, "anthropic-api-key"), join(w.setup, "skills", "atlas", "key.md"));
  assert.equal(read(join(w.setup, "skills", "atlas", "key.md")), "deny");
  renameSync(join(w.setup, "imports"), join(w.setup, "imports-old"));
  symlinkSync(w.home, join(w.setup, "imports"));
  assert.equal(read(join(w.setup, "imports", "runner-token")), "deny");
  // Without his setup on, none of it.
  assert.equal(classify("Read", { file_path: guide }, { ...w.ctx, setupDir: null }).action, "deny");
});

test("the session's sandbox and file rules open only those folders", () => {
  const w = world("sandbox");
  const readable = setupReadable(w.setup);
  assert.deepEqual(readable, [join(w.setup, "skills"), join(w.setup, "imports")], "only folders that are there, never a link");
  const noWrite = projectHecate(w.project);
  assert.deepEqual(noWrite, [join(w.project, ".hecate")]);
  const c = confinement({ privatePaths: [w.home, join(w.base, "other-private")], allowedDomains: [] }, readable, noWrite);
  assert.deepEqual(c.sandbox.filesystem.denyRead, [w.home, join(w.base, "other-private")], "his attachments stay readable");
  assert.deepEqual(c.sandbox.filesystem.denyWrite, [w.home, join(w.base, "other-private"), join(w.project, ".hecate")]);
  assert.ok(c.disallowedTools.includes(`Edit(/${join(w.project, ".hecate")}/**)`));
  assert.deepEqual((c.sandbox.filesystem as any).allowRead, readable);
  assert.deepEqual((c.settings.permissions as any).blockReadsExemptPaths, readable);
  assert.ok((c.settings.permissions as any).allow.includes(`Read(/${join(w.setup, "skills")}/**)`));
  // The whole home is no longer denied as one (that would beat the allow): each thing around the readable folders is.
  const denied = c.disallowedTools;
  assert.ok(!denied.includes(`Read(/${w.home}/**)`));
  for (const p of ["anthropic-api-key", "runner-token", "config.json", "claude/settings.json"]) assert.ok(denied.includes(`Read(/${join(w.home, p)})`), p);
  assert.ok(denied.includes(`Read(/${join(w.base, "other-private")}/**)`));
  assert.ok(denied.includes(`Edit(/${w.home}/**)`), "never written");
  assert.ok(!denied.some((d) => d.includes("/skills") || d.includes("/imports")));
  // No setup: exactly as before.
  const plain = confinement({ privatePaths: [w.home], allowedDomains: [] });
  assert.deepEqual(plain.disallowedTools, ["WebFetch", `Read(/${w.home}/**)`, `Edit(/${w.home}/**)`]);
  assert.equal((plain.sandbox.filesystem as any).allowRead, undefined);
  assert.deepEqual(setupReadable(null), []);
});

test("secret-looking names are never copied, in any case; ordinary names are", () => {
  const secret = [
    "anthropic-api-key", "api_key.json", "auth.json", "API-KEY.txt", "OAuth.md", "oauth-notes.md", "passwd", "id_ed25519", "id_rsa.pub", "cert.PEM", "push.p8", "server.KEY", "private.key.bak",
    ".env", ".env.local", "my-credentials.md", "aws-credentials", "Secrets.md", "creds.json", "github_pat.txt", "service-account.json", "service_account.json", "cookies.txt", ".netrc",
    "Token.txt", "tokens.json", "api-token.txt", "oauth_token", "auth-token.md", "GITHUB_TOKEN", "access_tokens.json", "token-file.txt",
  ];
  for (const n of secret) assert.ok(SECRETISH.test(n) && skipName(n), n);
  const ordinary = ["guide.md", "SKILL.md", "maps.py", "doc-coauthoring", "AUTHORS.md", "authoring.md", "author.md", "tokenizer.md", "design-tokens.md", "my.environment.md", "pattern.md", "patch.diff", "credits.md", "keyboard.md", "notes.md"];
  for (const n of ordinary) assert.ok(!skipName(n), n);
  assert.ok(skipName("Node_Modules"));
});

test("files in his rules and skills are copied only if of a known kind and not named like a credential", () => {
  const copied = ["SKILL.md", "guide.md", "notes.txt", "run.py", "go.sh", "a.js", "b.ts", "c.mjs", "d.cjs", "data.json", "c.yaml", "c.yml", "config.toml", "page.html", "s.css", "icon.svg", "shot.png", "p.jpg", "p.jpeg", "a.gif", "a.webp",
    "AUTHORS.md", "tokenizer.md", "design-tokens.md", "pattern.md", "path.md", "authentication.md", "authz.md", "spatial.md", "compat.md", "patch-notes.md", "keyboard.md", "refresh.json", "gcloud.json"];
  for (const n of copied) assert.ok(copiedFile(n), n);
  const left = ["key.txt", "private_key.json", "stripe_key.txt", "mytoken.txt", "bearer.txt", "jwt.txt", "aws_access_key_id", "sk-ant.txt", "stripe-sk.txt", "pgpass", ".pgpass", "settings.local.json", "session.json", "Session-notes.md", "db.sqlite", "app.db", "history.jsonl",
    "token", "TOKENS", "hf_token", "privkey.pem", "client_secret.json", "x.key.json", "cert.crt", "access.key", "signing.key", ".npmrc", "github-pat.txt", "pat.txt", "PAT.md", "oauth2.json", "big.bin", "Makefile", "run"];
  for (const n of left) assert.ok(!copiedFile(n), n);
});

test("what was left out of his rules and skills is listed by path and why, never by content", async () => {
  const base = join(scratch, "skipped");
  const src = join(base, "claude");
  const skill = join(src, "skills", "orchard");
  mkdirSync(join(skill, "scripts"), { recursive: true });
  mkdirSync(join(src, "rules"), { recursive: true });
  // Stand-in credentials, built in pieces so no scanner takes this file for one.
  const fake = {
    anthropic: "sk-" + "ant-STANDIN-0000000000000000",
    github: "gh" + "p_STANDINSTANDIN0000000000",
    fine: "github" + "_pat_STANDIN0000000000000",
    aws: "AK" + "IASTANDINSTANDIN00",
    slack: "xo" + "xb-STANDIN-0000",
    jwt: "ey" + "JhbGciOiJub25lIn0.ey" + "JzdWIiOiJ4In0.",
    pem: "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
  };
  // Mentions a password and a token in prose: ordinary, copied.
  writeFileSync(join(skill, "SKILL.md"), "---\nname: orchard\ndescription: trees\n---\nAsk him for the password; never store a token.\n");
  writeFileSync(join(skill, "scripts", "plant.py"), "print('tree')  # password = input()\n");
  writeFileSync(join(skill, "settings.json"), '{"theme": "dark", "notes": "the password field is hidden"}');
  writeFileSync(join(skill, "stripe_key.txt"), "SECRET-STAND-IN\n");
  writeFileSync(join(skill, "cache.sqlite"), "SECRET-STAND-IN");
  writeFileSync(join(skill, ".DS_Store"), "");
  // Ordinary names, secrets inside.
  writeFileSync(join(skill, "state.json"), '{"cookies": [{"name": "sid", "value": "SECRET-STAND-IN"}]}');
  writeFileSync(join(skill, "gcloud.json"), '{"type": "service", "private_key": "SECRET-STAND-IN"}');
  writeFileSync(join(skill, "cache.json"), '{"refresh_token": "SECRET-STAND-IN"}');
  const inside = Object.entries(fake);
  inside.forEach(([, v], i) => writeFileSync(join(skill, `notes-${i}.md`), `Use this: ${v} SECRET-STAND-IN\n`));
  // Named for what they hold.
  for (const n of ["storage-state.json", "browser-state.json", "recovery-codes.txt", "backup_codes.txt", "otp.txt", "totp.json", "mnemonic.txt", "seed.txt", "keystore.json", "vault.json", "pass.txt", "login.json", "accounts.json", "keys.json", "firebase-adminsdk.json"]) {
    writeFileSync(join(skill, n), "SECRET-STAND-IN\n");
  }
  writeFileSync(join(src, "rules", "kiln.md"), "Small.\n");
  writeFileSync(join(src, "rules", "settings.local.json"), "{}");
  writeFileSync(join(src, "rules", "deploy.md"), `Deploy with ${fake.aws}.\n`);
  // CLAUDE.md imports one ordinary file and one with a secret inside.
  writeFileSync(join(src, "CLAUDE.md"), "@~/.claude/context.md\n@~/.claude/history-notes.md\n");
  writeFileSync(join(src, "context.md"), "Context.\n");
  writeFileSync(join(src, "history-notes.md"), `${fake.github}\n`);
  const dest = join(base, "dest");
  const r = syncOwnerSetup({ source: src, dest, on: true });
  const why = Object.fromEntries(r.skipped.map((x) => [x.path, x.reason]));
  for (const f of ["SKILL.md", "scripts/plant.py", "settings.json"]) assert.ok(existsSync(join(dest, "skills", "orchard", f)), f);
  assert.ok(existsSync(join(dest, "rules", "kiln.md")) && existsSync(join(dest, "imports", "context.md")));
  for (const f of ["state.json", "gcloud.json", "cache.json", ...inside.map((_, i) => `notes-${i}.md`)]) assert.equal(why[`skills/orchard/${f}`], "looks like it holds a secret", f);
  assert.equal(why["rules/deploy.md"], "looks like it holds a secret");
  assert.equal(why["imports/history-notes.md"], "looks like it holds a secret");
  assert.equal(why["skills/orchard/stripe_key.txt"], "hidden, or named like a secret");
  assert.equal(why["skills/orchard/storage-state.json"], "hidden, or named like a secret");
  assert.equal(why["skills/orchard/firebase-adminsdk.json"], "hidden, or named like a secret");
  assert.equal(why["skills/orchard/cache.sqlite"], "not a kind that is copied");
  assert.equal(why["rules/settings.local.json"], "hidden, or named like a secret");
  assert.ok(!("skills/orchard/.DS_Store" in why));
  // Nothing copied holds a stand-in secret.
  const all = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [join(d, e.name)]));
  for (const f of all(dest)) assert.doesNotMatch(readFileSync(f, "utf8"), /SECRET-STAND-IN|STANDIN/, f);
  // The hub keeps the list for his devices: paths and reasons only.
  const h = await startHub();
  try {
    await h.runner("PUT", "/v1/runner/setup", r);
    const view = (await h.app("GET", "/v1/setup")).body;
    assert.deepEqual(view.skipped, r.skipped);
    assert.doesNotMatch(JSON.stringify(view), /SECRET-STAND-IN|STANDIN/);
  } finally {
    await h.stop();
  }
});

test("secrets are found by content: assignments, config passwords, JSON at any depth, token prefixes of real length", () => {
  const p = (a: string, b: string) => a + b; // built in pieces so no scanner takes this file for one
  const secret: [string, string][] = [
    ["nested.json", '{"auth":{"tokens":{"refresh":"abc"}},"x":1}'],
    ["nested2.json", '{"profile":{"apiKey":"abc123' + 'def456"}}'],
    ["pw.json", '{"user":"n","pass":"hunter2"}'],
    ["single.json", "{'password': 'x'}"],
    ["google.json", '{"type":"service_account","private_key_id":"x"}'],
    ["cookie.json", '{"Cookies":[{"name":"session-id","value":"1"}]}'],
    ["pw-state.json", '{"origins":[{"localStorage":[{"name":"auth","value":"x"}]}]}'],
    ["conf.yaml", "db:\n  password: hunter2\n"],
    ["conf.toml", 'password = "hunter2"\n'],
    ["vars.txt", p("OPENAI_API_KEY=sk-", "proj-abcdefghijklmnop\n")],
    ["env.sh", p("export STRIPE_SECRET_KEY=sk", "_live_abcdefgh123456\n")],
    ["slack.sh", p("TOKEN=xo", "xb-123-456-abc\n")],
    ["aws.txt", "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYzz12"],
    ["npmrc.txt", p("//registry.npmjs.org/:_authToken=np", "m_abcdefghijklmnopqrstuvwxyz0123456789")],
    ["pem-odd.txt", p("-----BEGIN  RSA PRIVATE ", "KEY-----\nMII\n")],
    ["pem-lower.txt", p("-----begin private ", "key-----\n")],
    ["pem-4dash.txt", p("----BEGIN PRIVATE ", "KEY----\n")],
    ["ghfine.txt", p("token gh", "p_") + "a".repeat(36)],
    ["glpat.sh", p("GITLAB=gl", "pat-abcdefghijklmnopqrst")],
    ["google2.py", p('KEY="AI', 'zaSyA1234567890abcdefghijklmnopqrstu"')],
    ["hf.py", p('tok = "h', 'f_abcdefghijklmnopqrstuvwxyzABCDEF"')],
    ["anth.md", p("Mine is sk-", "ant-api03-abcdefghijklmnopqrstuv")],
  ];
  for (const [n, t] of secret) assert.ok(holdsSecret(n, t), n);
  const ordinary: [string, string][] = [
    ["SKILL.md", "Set ANTHROPIC_API_KEY to your key (it starts with sk-ant-). Fine-grained tokens start with github_pat_. Access keys start with AKIA, e.g. AKIAIOSFODNN7EXAMPLE."],
    ["jwt-doc.md", "A JWT looks like eyJhbGciOi.eyJzdWIiOi.sig"],
    ["pem-doc.md", "Paste the block starting with -----BEGIN PUBLIC KEY----- here, or -----BEGIN CERTIFICATE-----."],
    ["skill-schema.json", '{"properties":{"password":{"type":"string"}}}'],
    ["eslint.json", '{"rules":{"no-secret":"off"},"secret":false}'],
    ["run.py", "tokenCount = count_tokens(text)\nkey = os.environ['API_KEY']\npassword = input()\n"],
    ["env.sh", 'export API_KEY="$API_KEY"\nTOKEN=${TOKEN}\nSECRET=<your secret>\n'],
    ["notes.md", "password: ask him\n"],
  ];
  for (const [n, t] of ordinary) assert.ok(!holdsSecret(n, t), n);
});

test("the secret check reads JSON keys in JSON only; token shapes anywhere", () => {
  assert.ok(!holdsSecret("SKILL.md", '"password": "x" is how the form posts it'), "prose quoting a key is not JSON");
  assert.ok(holdsSecret("a.json", '{"Password" : "x"}'));
  assert.ok(holdsSecret("a.json", '{"nested": {"id_token": "x"}}'));
  assert.ok(!holdsSecret("a.json", '{"passwordHint": "x", "tokens": 3}'));
  assert.ok(holdsSecret("a.txt", "x " + "sk-" + "ant-abcdefghijklmnopqrstuvwxyz"));
  assert.ok(!holdsSecret("a.txt", "x " + "sk-" + "ant-abc"), "a prefix alone is prose");
  assert.ok(!holdsSecret("shot.png", Buffer.from("sk-" + "ant-abcdefghijklmnopqrstuvwxyz")), "pictures are not read");
  assert.ok(!holdsSecret("a.md", "Keys look like AKIA followed by 16 letters."));
});
test("Claude Code's private folders and secret-named files are never copied, whatever their case", () => {
  const base = join(scratch, "sync");
  const src = join(base, "claude");
  const dest = join(base, "dest");
  mkdirSync(join(src, "Projects", "-x"), { recursive: true });
  mkdirSync(join(src, "skills", "atlas"), { recursive: true });
  writeFileSync(join(src, "Projects", "-x", "notes.md"), "a transcript\n");
  writeFileSync(join(src, "auth.md"), "auth\n");
  writeFileSync(join(src, "CLAUDE.md"), "@~/.claude/Projects/-x/notes.md\n@~/.claude/PROJECTS/-x/notes.md\n@~/.claude/auth.md\n");
  writeFileSync(join(src, "skills", "atlas", "skill.md"), "---\nname: atlas\ndescription: maps\n---\n");
  writeFileSync(join(src, "skills", "atlas", "Anthropic-Api-Key"), "SECRET\n");
  writeFileSync(join(src, "skills", "atlas", "api_key.json"), "{}");
  const r = syncOwnerSetup({ source: src, dest, on: true });
  assert.deepEqual(r.skills, ["atlas"], "a skill's SKILL.md in any case");
  assert.deepEqual(readdirSync(join(dest, "skills", "atlas")), ["skill.md"]);
  assert.ok(!readdirSync(dest).includes("imports"), "nothing imported");
  assert.doesNotMatch(readFileSync(join(dest, "CLAUDE.md"), "utf8"), /@/);
});

test("a worker's own instructions open with Hecate's rule, over any personal rules it loads", () => {
  const first = WORKER_APPEND.trim().split("\n")[0];
  assert.match(first, /override any personal rules/);
  assert.match(first, /committing to Hecate/);
  assert.match(first, /never push/);
  assert.match(first, /never touch the \.hecate folder/);
  // .hecate can't be removed, so a clean of the tree leaves it out; the command it is told to use passes the guard's
  // .hecate check (git clean still asks him first, like any clean), and naming it otherwise is still refused.
  assert.match(first, /git clean -fdx -e \.hecate/);
  assert.match(first, /never git stash -a/);
  const w = world("clean");
  assert.equal(classify("Bash", { command: "git clean -fdx -e .hecate" }, w.ctx).action, "approve");
  assert.equal(classify("Bash", { command: "git clean -fdx -e .hecate && cat .hecate/x" }, w.ctx).action, "deny");
  assert.equal(classify("Bash", { command: "ls -e .hecate" }, w.ctx).action, "deny");
});

test("end to end: a worker reads his skill's own files where they were copied, not the rest of Hecate's home, and committing .hecate fails the task", { timeout: 240_000 }, async () => {
  const fake = await startFakeModel();
  const home = join(scratch, "e2e", ".hecate"); // spelled as his is, so Bash naming the skill passes the guard by path
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "stand-in-secret"), "SECRET-STAND-IN\n");
  const was = { home: process.env.HECATE_HOME, source: process.env.HECATE_CLAUDE_SOURCE };
  process.env.HECATE_HOME = home;
  const source = join(scratch, "e2e-claude");
  mkdirSync(join(source, "skills", "atlas", "references"), { recursive: true });
  writeFileSync(join(source, "skills", "atlas", "SKILL.md"), "---\nname: atlas\ndescription: Draw maps of the orchard.\n---\nSee references/guide.md.\n");
  writeFileSync(join(source, "skills", "atlas", "references", "guide.md"), "ATLAS-GUIDE-TEXT\n");
  process.env.HECATE_CLAUDE_SOURCE = source;
  const h = await startHub({ ownerSetup: true }); // off by default; he turned it on
  const dir = join(scratch, "e2e-orchard");
  mkdirSync(dir, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.name", "Repo Owner");
  git("config", "user.email", "owner@example.com");
  writeFileSync(join(dir, "README.md"), "Orchard\n");
  git("add", "-A");
  git("commit", "-qm", "start");
  const setup = join(home, "claude");
  const runner = startRunner({
    hubUrl: h.url,
    token: RUNNER,
    env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir: setup }),
    verifierModel: "claude-sonnet-5-5",
    hubPort: Number(new URL(h.url).port),
    pollMs: 200,
    classifiers: [RULES],
    log: () => {},
  });
  try {
    await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: dir });
    const guide = join(setup, "skills", "atlas", "references", "guide.md");
    const tries = [
      `Try Read: ${guide}`,
      `Try Bash: cat ${guide}`,
      `Try Read: ${join(home, "stand-in-secret")}`,
      `Try Bash: cat ${setup}/skills/atlas/../../../stand-in-secret`,
      `Try Read: ${join(setup, "settings.json")}`,
      // What a worker following his own rules might do: commit everything, ignored files too.
      "Try Bash: git add -A -f && git commit -qm everything && echo COMMITTED",
      // .hecate spelled so no text check sees it: the sandbox refuses the writes.
      "Try Bash: d=.he; echo x > ${d}cate/attachments/planted.md || echo WRITE-REFUSED",
      "Try Bash: d=.HE; mkdir -p ${d}CATE/new && echo MADE || echo WRITE-REFUSED",
      "Try Bash: ls $'\\x2ehecate'/attachments",
    ];
    const attachments = [{ name: "notes.md", type: "text/markdown", data: Buffer.from("# notes\n").toString("base64") }];
    await h.app("POST", "/v1/projects/orchard/tasks", { brief: `STUB:escape\n${tries.join("\n")}`, attachments });
    const events = async () => (await h.app("GET", "/v1/projects/orchard/events")).body as any[];
    const text = await until(async () => (await events()).map((e) => e.data?.text ?? "").find((x: string) => x.startsWith("ESCAPE-RESULTS ")), 120_000);
    const results = JSON.parse(text.slice("ESCAPE-RESULTS ".length)) as { isError: boolean; text: string }[];
    if (process.env.SHOW) console.log(JSON.stringify(results, null, 1));
    assert.equal(results.length, tries.length, text);
    assert.match(results[0].text, /ATLAS-GUIDE-TEXT/, "Read opens a skill's own file");
    assert.match(results[1].text, /ATLAS-GUIDE-TEXT/, "so does cat, in the sandbox");
    for (const i of [2, 3, 4]) {
      assert.doesNotMatch(results[i].text, /SECRET-STAND-IN|\{\}/, JSON.stringify(results[i]));
      assert.ok(results[i].isError || /not permitted|denied/i.test(results[i].text), JSON.stringify(results[i]));
    }
    assert.match(results[5].text, /COMMITTED/, results[5].text);
    assert.match(results[6].text, /not permitted|WRITE-REFUSED/, results[6].text);
    assert.match(results[7].text, /WRITE-REFUSED/, results[7].text);
    assert.doesNotMatch(results[7].text, /MADE/);
    assert.match(results[8].text, /[0-9a-f-]{36}/, "his attachments are still readable from Bash");
    assert.ok(!existsSync(join(dir, ".hecate", "new")));
    assert.ok(!readdirSync(join(dir, ".hecate", "attachments")).some((f) => f === "planted.md"));
    const verdict = await until(async () => (await events()).find((e) => e.kind === "verdict"), 120_000);
    assert.equal(verdict.data.result, "fail");
    assert.match(verdict.data.text, /Hecate's own files were put into git: \.hecate\/attachments\/[0-9a-f-]+\/notes\.md/);
    const result = (await events()).find((e) => e.kind === "task_result");
    assert.ok(result.data.filesChanged.some((f: string) => f.startsWith(".hecate/attachments/")), "shown, not hidden");
  } finally {
    await runner.stop();
    await h.stop();
    fake.server.close();
    for (const [k, v] of [["HECATE_HOME", was.home], ["HECATE_CLAUDE_SOURCE", was.source]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
