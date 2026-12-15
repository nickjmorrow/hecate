// The content filter on his copied rules and skills is a heuristic: what it now also catches (URL credentials, Bearer
// lines, password and key assignments, long base64 blobs, binary files under a text name), what it still lets through
// as prose, and the preview that shows what would be copied before the switch is turned on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdsSecret, looksBinary, previewOwnerSetup } from "../src/runner/setup-sync.ts";
import { startHub } from "./helpers.ts";

test("the filter also catches URL passwords, Bearer lines, password and key assignments and long base64 blobs", () => {
  const p = (a: string, b: string) => a + b; // built in pieces so no scanner takes this file for one
  const blob = "Zm9vYmFyQmF6" + "QXV0aG9yaXplZFN0cmluZ1dp" + "dGhNaXhlZENhc2VB" + "bmREaWdpdHMxMjM0NTY3ODkw" + "YWJjZGVmZ2hpamtsbW5vcA==";
  const secret: [string, string][] = [
    ["db.md", "Connect with postgres://admin:s3cretpw@db.internal:5432/app"],
    ["curl.sh", "curl https://deploy:hunter2x@git.example.com/repo.git"],
    ["redis.txt", "REDIS=redis://:onlypassword@cache.local:6379"],
    ["auth.md", "curl -H 'Authorization: Bearer " + p("abcdefghijklmnop", "qrstuvwxyz012345") + "' https://api.example.com"],
    ["lettersonly.md", "Authorization: Bearer " + p("abcdefghijklmnop", "qrstuvwxyzabcdef")],
    ["pass.sh", "mysql -u root pass=hunter22"],
    ["password.md", "password=correcthorse"],
    ["short.sh", "export PGPASSWORD=abc123"],
    ["pg.sh", "PGPASSWORD=hunter psql -h db"],
    ["dbpass.env.txt", "db_pass = 'swordfish'"],
    ["key.md", p("API_KEY=", "abcdefghijklmnopqrstuvwxyz")],
    ["secret.md", p("client_secret = ", "qwertyuiopasdfghjklzxcvbnm")],
    ["blob.md", `The cert is ${blob} and that is that.`],
  ];
  for (const [n, t] of secret) assert.ok(holdsSecret(n, t), n);
  const ordinary: [string, string][] = [
    ["auth.md", "Send the header Authorization: Bearer $TOKEN or Bearer <token> or a Bearer token."],
    ["urls.md", "Open http://localhost:3000/ or https://example.com/a/b, or ssh://git@github.com/x/y.git, or https://user:<password>@host."],
    ["pass.md", "pass=false in dry runs; bypass=true skips it; passed=nothing."],
    ["code.py", "password = input()\ntokenCount = count_tokens(text)\nkey = os.environ['API_KEY']\npassword = getpass()\n"],
    ["hash.md", "sha256: " + "ab12".repeat(16)],
    ["path.md", "Look in /Users/me/Projects/some-long-folder-name/with/many/parts/and-more-parts-here/file.md"],
    ["env.sh", 'export PGPASSWORD="$DB_PASSWORD"\nAPI_KEY=${API_KEY}\npassword=<ask him>\n'],
  ];
  for (const [n, t] of ordinary) assert.ok(!holdsSecret(n, t), n);
});

test("a file with NUL bytes or invalid UTF-8 is binary whatever its name, and a picture is not", () => {
  assert.ok(looksBinary(Buffer.from([0x23, 0x20, 0x68, 0x00, 0x69])));
  assert.ok(looksBinary(Buffer.from([0x68, 0xff, 0xfe, 0x69])));
  assert.ok(!looksBinary(Buffer.from("plain — with ünïcode\n")));
  assert.ok(holdsSecret("notes.md", Buffer.from([0x00, 0x01, 0x02, 0x03])), "a .md that is not text");
  assert.ok(holdsSecret("notes.txt", Buffer.from([0xc3, 0x28, 0xa0, 0xa1])), "invalid UTF-8");
  assert.ok(!holdsSecret("shot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff])), "pictures are pictures");
});

function standIn() {
  const base = mkdtempSync(join(tmpdir(), "hecate-preview-"));
  const src = join(base, "claude");
  for (const d of [join(src, "rules"), join(src, "skills", "atlas"), join(src, "skills", "bin")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(src, "CLAUDE.md"), "# Rules\n");
  writeFileSync(join(src, "rules", "style.md"), "Short sentences.\n");
  writeFileSync(join(src, "skills", "atlas", "SKILL.md"), "---\nname: atlas\ndescription: maps\n---\n");
  writeFileSync(join(src, "skills", "atlas", "db.md"), "use postgres://admin:s3cretpw@db.internal/app\n");
  writeFileSync(join(src, "skills", "bin", "SKILL.md"), Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]));
  return { base, src, done: () => rmSync(base, { recursive: true, force: true }) };
}

test("a binary file under a .md name is left out and listed as not text", () => {
  const s = standIn();
  try {
    const r = previewOwnerSetup(s.src);
    assert.ok(!r.files.includes("skills/bin/SKILL.md"));
    assert.deepEqual(r.skipped.find((x) => x.path === "skills/bin/SKILL.md")?.reason, "not text (binary content)");
  } finally {
    s.done();
  }
});

test("the preview lists what would be copied and what is left out, writes nothing, and the hub shows it only to his devices", async () => {
  const s = standIn();
  const was = process.env.HECATE_CLAUDE_SOURCE;
  process.env.HECATE_CLAUDE_SOURCE = s.src;
  const h = await startHub();
  try {
    const before = readdirSync(s.src).sort();
    const r = await h.app("GET", "/v1/setup/preview");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.files, ["CLAUDE.md", "rules/style.md", "skills/atlas/SKILL.md"]);
    assert.deepEqual(r.body.skills, ["atlas"]);
    assert.equal(r.body.rules, 1);
    assert.equal(r.body.claudeMd, true);
    assert.deepEqual(
      r.body.skipped.map((x: any) => [x.path, x.reason]),
      [
        ["skills/atlas/db.md", "looks like it holds a secret"],
        ["skills/bin/SKILL.md", "not text (binary content)"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(r.body), /s3cretpw/, "paths and reasons only, never contents");
    assert.deepEqual(readdirSync(s.src).sort(), before);
    assert.equal(existsSync(join(h.dir, "claude")), false);
    assert.equal((await h.runner("GET", "/v1/setup/preview")).status, 403);
    assert.equal((await h.anon("GET", "/v1/setup/preview")).status, 401);
    assert.equal((await h.app("GET", "/v1/setup")).body.ownerSetup, false, "looking at it never turns it on");
  } finally {
    if (was === undefined) delete process.env.HECATE_CLAUDE_SOURCE;
    else process.env.HECATE_CLAUDE_SOURCE = was;
    await h.stop();
    s.done();
  }
});

/**
 * Linear time, whatever the machine's load: a text four times the size may cost up to about 10 times as much (a linear
 * one costs 4, a quadratic one 16), each measured as the best of three runs. Other test files run beside this one, so
 * a busy moment can slow one run: when the bound is missed, up to three more rounds of both sizes are measured and the
 * best times so far compared again. Best times only fall with more runs, the small one's too, so a quadratic filter
 * (16 times, every run) still fails.
 */
function linear(file: string, name: string, big: string, small: string) {
  const best = (t: string, b: number) => {
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      holdsSecret(file, t);
      b = Math.min(b, performance.now() - t0);
    }
    return b;
  };
  let a = best(small, Infinity);
  let b = best(big, Infinity);
  for (let round = 0; round < 3 && !(b < Math.max(a, 15) * 10); round++) {
    a = best(small, a);
    b = best(big, b);
  }
  assert.ok(b < Math.max(a, 15) * 10, `${name} in ${file}: ${b.toFixed(0)} ms for 1 MB against ${a.toFixed(0)} ms for a quarter of it`);
}

test("the content filter takes linear time on adversarial text: 1 MB of a_a_, a.a. and plain runs cost no more than about 10 times what a quarter of it does", () => {
  const mk = (mb: number): Record<string, string> => ({
    "a_a_": "a_".repeat(mb / 2),
    "a.a.": "a.".repeat(mb / 2),
    "a-a-": "a-".repeat(mb / 2),
    alnum: "aB3".repeat(mb / 3),
    "key_key_": "key_".repeat(mb / 4),
    "pass pass": "pass ".repeat(mb / 5),
    "token=token=": "token=".repeat(mb / 6),
    "url": "http://a:".repeat(mb / 9),
    "bearer": "Bearer ".repeat(mb / 7),
    "export export": "export ".repeat(mb / 7),
  });
  const big = mk(1 << 20);
  const small = mk(1 << 18);
  for (const name of Object.keys(big)) for (const file of ["x.md", "x.json", "x.yaml"]) linear(file, name, big[name], small[name]);
});

test("the preview stops reading files at its time limit and says so", () => {
  const s = standIn();
  try {
    const r = previewOwnerSetup(s.src, -1);
    assert.deepEqual(r.files, ["CLAUDE.md"], "only CLAUDE.md, read before the limit applies, is in");
    assert.ok(r.skipped.length > 0 && r.skipped.every((x) => x.reason === "not checked (time limit)"), JSON.stringify(r.skipped));
    assert.ok(previewOwnerSetup(s.src).files.length > 0, "the default limit reads everything here");
  } finally {
    s.done();
  }
});

test("long values and tokens far along a long line are still caught", () => {
  const hex = "ab12cd34ef56".repeat(21); // 252 characters
  for (const [n, t] of [
    ["a.env", `SIGNING_KEY=${hex}\n`],
    ["b.yaml", `api_token: ${hex}\n`],
    ["c.toml", `private_key = "${hex}"\n`],
    ["d.md", `secret = ${hex} and more\n`],
  ] as const) assert.ok(holdsSecret(n, t), n);
  const pad = (n: number) => "x ".repeat(n / 2);
  assert.ok(holdsSecret("far.md", pad(2500) + "ghp_" + "a".repeat(36)), "a token past column 2000");
  assert.ok(holdsSecret("far2.sh", pad(2200) + "password=hunter" + "22"), "an assignment past column 2200");
  assert.ok(holdsSecret("far3.md", pad(2100) + "sk-" + "ant-api03-" + "ab-cd_ef".repeat(6)), "an sk-ant key with - and _ past column 2100");
  assert.ok(holdsSecret("far4.md", pad(5000) + "password=hunter" + "22" + pad(5000)), "in the middle of a long line");
  assert.ok(!holdsSecret("prose.md", pad(5000)), "and a long line of prose is still prose");
});

test("the filter takes linear time on many-line input too: 1 MB of lines of 1999 characters cost no more than about 10 times what a quarter of it does", () => {
  const line = (unit: string) => unit.repeat(Math.floor(1999 / unit.length)).slice(0, 1999) + "\n";
  const mk = (mb: number): Record<string, string> => ({
    "a_key_a_": line("a_key_a_").repeat(mb / 2000),
    "password=a(": line("password=a(").repeat(mb / 2000),
    "token=": line("token=").repeat(mb / 2000),
    "key=": line("key=").repeat(mb / 2000),
    "a_a_": line("a_").repeat(mb / 2000),
    "http://a:": line("http://a:").repeat(mb / 2000),
    "Bearer ": line("Bearer ").repeat(mb / 2000),
    "export pass=": line("export pass=").repeat(mb / 2000),
    "sk-ant-": line("sk-ant-").repeat(mb / 2000),
    "eyJ": line("eyJ").repeat(mb / 2000),
  });
  const big = mk(1 << 20);
  const small = mk(1 << 18);
  for (const name of Object.keys(big)) for (const file of ["x.md", "x.json", "x.yaml"]) linear(file, name, big[name], small[name]);
});
