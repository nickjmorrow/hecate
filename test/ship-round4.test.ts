// The ship scan after the fourth review: his own details stay hard everywhere (test files too), password-named
// assignments refuse unless they are plainly stand-ins, special characters in a secret don't hide it, no warning
// is dropped silently, and URL slugs and binary bytes aren't mistaken for secrets.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanDiff, scanLine } from "../src/runner/ship-rules.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-shipr4-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { bytes: (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(next() * 256))) };
}
const token = (seed: number, n: number) => seeded(seed).bytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);
const hex = (seed: number, n: number) => seeded(seed).bytes(n).toString("hex").slice(0, n);

const hard = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => !h.warn).map((h) => h.rule);
const warns = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => h.warn).map((h) => h.rule);
const T = "test/some.test.ts";
/** Joins pieces when the test runs, so no personal-looking literal sits in the repo (the scan reads this file too). */
const j = (...p: string[]) => p.join("");

test("his own details refuse in a test file too: a real home path, a tailnet host or address, a personal email, a bearer token, a random key", () => {
  assert.ok(hard(j("const p = '/Users/js", "mith/Projects/kiln';"), T).length > 0, "a home path");
  assert.ok(hard(j("ssh://box.tail1a2b3.ts", ".net/x"), T).length > 0, "a tailnet host");
  assert.ok(hard(j("connect 100.101.", "102.103"), T).length > 0, "a tailnet address");
  assert.ok(hard(j("write to dana.reyes@fast", "mail.org"), T).length > 0, "a personal email");
  assert.ok(hard(j("mail dana.reyes@gm", "ail.com"), T).length > 0, "a Gmail address");
  assert.ok(hard(`Authorization: Bearer ${token(1, 40)}`, T).length > 0, "a bearer token");
  assert.ok(hard(`const k = "${token(2, 44)}";`, T).length > 0, "a random key with no keyword");
  // The stand-ins stay allowed.
  for (const ok of ["/Users/me/Projects/x", "/Users/x/y", "mail t@example.com", "ssh kiln.local", "at 192.0.2.5 and 203.0.113.9 and 198.51.100.7", "http://[2001:db8::1]/", "the box 10.0.0.7"]) {
    assert.deepEqual(hard(ok, T), [], ok);
  }
});

test("a password, secret or key assignment refuses with any value of 8 or more characters that isn't plainly a stand-in", () => {
  for (const v of ["Tr0ub4dor&3", "correcthorsebattery", "Summer-2024-Harbor", "hunter2hunter2"]) {
    for (const line of [`password = "${v}"`, `"secret": "${v}"`, `api_key: '${v}'`, `const o = { passwd: "${v}" };`]) assert.ok(hard(line).length > 0, line);
    assert.ok(hard(`password = "${v}"`, T).length > 0, `${v} in a test file`);
  }
  for (const v of ["CHANGEME", "changeme-now", "xxxxxxxx", "<your-password>", "${PASSWORD}", "example-password", "test-password-1", "dummy-value-here", "fake_secret_key", "placeholder1", "SENTINEL-SHELL-KEY"]) {
    assert.deepEqual(hard(`password = "${v}"`), [], v);
    assert.deepEqual(hard(`ANTHROPIC_API_KEY: "${v}"`), [], v);
  }
  assert.ok(warns('ANTHROPIC_API_KEY: "SENTINEL-SHELL-KEY"').length > 0, "a stand-in warns, by the placeholder rule");
  assert.deepEqual(hard('token: "abcdefgh"'), [], "a plain word under a token name is only a warning");
});

test("in a test file a 32-hex key under a key or token name refuses unless it is plainly fake", () => {
  assert.ok(hard(`api_key = "${hex(3, 32)}"`, T).length > 0);
  assert.ok(hard(`TOKEN=${hex(4, 32)}`, T).length > 0);
  for (const fake of ["a".repeat(32), "0123456789abcdef".repeat(2), "abababababababababababababababab", "1111111122222222"]) {
    assert.deepEqual(hard(`api_key = "${fake}"`, T), [], fake);
  }
});

test("special characters in a secret don't hide it: ! ? * + $ | ( ) [ ] { } and a backtick", () => {
  for (const v of ["Kestrel2019!", "Pa$$w0rd!x", "ab*cd+ef1234", "abc|def|ghi123", "x?y?zq91827", "p`w`d12345", "(Tr0ub4dor&3)x", "[Tr0ub4dor&3]x"]) {
    assert.ok(hard(`DB_PASSWORD=${v}`).length > 0, v);
  }
  for (const code of ["password=getPassword()", "password=process.env.PASSWORD", "PASSWORD=$DB_PASSWORD", "token=${TOKEN}", "secret=$(cat /run/secret)", "password=opts.password"]) {
    assert.deepEqual(hard(code), [], code);
  }
});

test("no warning is dropped silently: past the cap an item says how many more, and distinct warnings across windows are all kept", () => {
  const phones = Array.from({ length: 600 }, (_, i) => `555-234-${String(1000 + i)}`).join(" ");
  const hits = scanLine(phones, "x", { file: "a.txt" });
  const more = hits.filter((h) => h.warn && /more warnings/.test(h.rule));
  assert.equal(more.length, 1);
  assert.match(more[0].masked, /\d+ more/);
  assert.equal(more[0].file, "a.txt");
  // Two different phone numbers far apart in one long line: both are kept.
  const long = `call 555-234-5678 ${"word ".repeat(9000)} call 555-876-5432`;
  const digests = new Set(scanLine(long, "x", { file: "a.txt" }).filter((h) => h.warn).map((h) => h.digest));
  assert.equal(digests.size, 2);
});

test("URL path slugs aren't random keys", () => {
  for (const url of ["https://example.test/blog/feedback-loops-background-coding-agents-part-3", "https://example.test/2024/how-we-migrated-postgres-in-2024", "see /posts/why-we-moved-our-queue-to-postgres-in-2024-and-what-broke"]) {
    assert.deepEqual([...hard(url), ...warns(url)], [], url);
  }
  assert.ok(hard(`https://hooks.example.test/services/T0${token(5, 40)}`).length > 0, "a token as a path part still refuses");
});

test("bytes of a binary file aren't read as addresses; a long clearly textual run and a key shape in it still are", () => {
  const bin = (extra: string) => {
    const junk = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), seeded(9).bytes(200), Buffer.from(extra), seeded(10).bytes(200)]).toString("utf8");
    return ["diff --git a/p.jpg b/p.jpg", "--- /dev/null", "+++ b/p.jpg", "@@ -0,0 +1,1 @@", `+${junk}`].join("\n");
  };
  // Text of 16 or more printable characters is read for his own details (an email); an IP address or phone number is not, in bytes.
  assert.deepEqual(scanDiff(bin(j("see 10.20.30.40 or 555-234-5678 ok")), "c").filter((h) => !h.warn), [], "an address and a number in the bytes");
  assert.ok(scanDiff(bin(j("write to jo@abc", ".io for it")), "c").some((h) => /email/.test(h.rule)), "an email in a run of 16 characters");
  const xmp = j("<x:xmpmeta><dc:creator>Dana Reyes</dc:creator><dc:rights>Copyright Dana Reyes, contact dana.reyes@fast", "mail.org for the original photograph and licensing terms</dc:rights></x:xmpmeta>");
  assert.ok(scanDiff(bin(xmp), "c").some((h) => /email/.test(h.rule)), "the email in an XMP block");
  assert.ok(scanDiff(bin(`sk-ant-${token(6, 40)}`), "c").some((h) => !h.warn), "a key shape inside the bytes");
});

test("a long camelCase name (a Swift test function) isn't a random key, and random tokens are still caught", () => {
  for (const name of ["func aSmallControlGrowsToAMinimumOf44AroundItsCentre() {", "func everyTabBarItemIsTappableOverTheBarsFullHeightAndTheBarIs44OrMore() {"]) assert.deepEqual([...hard(name), ...warns(name)], [], name);
  let caught = 0;
  for (let i = 0; i < 60; i++) caught += hard(`const k = "${token(300 + i, 32 + (i % 20))}";`).length ? 1 : 0;
  assert.ok(caught >= 58, `caught ${caught} of 60`);
});
