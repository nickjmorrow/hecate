// The ship scan after the third review: no false refusal for Hecate's own repo (worktree branch names, fixtures in
// tests, quoted assignments, generated ids in paths), a secret that can't hide behind many warnings, patterns that
// stay linear (also for scrub and the log reader), tag messages and package.json read without holding the hub,
// and a confirmation that is bound to the content it was given for.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanDiff, scanLine, scanRefName, scrub } from "../src/runner/ship-rules.ts";
import { analyzeLog } from "../src/runner/ship-analyze.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-shipr3-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));

const RULES_TS = new URL("../src/runner/ship-rules.ts", import.meta.url).pathname;

/** A seeded generator (mulberry32): the same bytes every run. */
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
/** A random-looking token made when the test runs, so no such literal sits in the repo. */
const token = (seed: number, n: number) => seeded(seed).bytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n);

const hard = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => !h.warn).map((h) => h.rule);
const warns = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => h.warn).map((h) => h.rule);

test("a worktree branch name warns at most, in a ref name and in a merge message; a key prefix in a ref name still refuses", () => {
  assert.deepEqual(scanRefName("refs/heads/worktree-agent-" + "afbbb0f9dbcc058d7").filter((h) => !h.warn), []);
  assert.deepEqual(scanRefName("refs/heads/feature-" + "0123456789abcdef" + "0123456789abcdef01234567").filter((h) => !h.warn), []);
  assert.deepEqual(hard("Merge branch 'worktree-agent-" + "afbbb0f9dbcc058d7' into main"), []);
  assert.ok(scanRefName(`refs/heads/sk-ant-${token(3, 30)}`).some((h) => !h.warn), "a key in a branch name refuses");
  assert.ok(scanRefName(`refs/heads/ghp_${token(4, 36)}`).some((h) => !h.warn));
});

test("quoted assignments are judged like unquoted ones: placeholders and plain words don't refuse, a real value does", () => {
  assert.deepEqual(hard('ANTHROPIC_API_KEY: "SENTINEL-SHELL-KEY"'), []);
  assert.deepEqual(hard('token: "abcdefgh"'), []);
  assert.ok(hard('const o = { password: "correct' + 'horse" }').length > 0, "a password-named value refuses (round 4)");
  assert.ok(warns('token: "abcdefgh"').length > 0, "a plain quoted literal still warns");
  assert.ok(hard(`api_key = "${token(5, 24)}"`).length > 0, "a random quoted value refuses");
  assert.ok(hard(`"password": "${token(6, 16)}"`).length > 0);
});

test("in a test file, a fixture value (low entropy, all caps) warns; a known key prefix, a private key and a random value still refuse", () => {
  const f = "test/some.test.ts";
  assert.deepEqual(hard('const env = { ANTHROPIC_API_KEY: "SENTINEL-ANTHROPIC-KEY-4412" };', f), []);
  assert.deepEqual(hard('token = "aaaa1111bbbb2222"', f), []);
  assert.deepEqual(hard("DB_PASSWORD=SENTINEL_DB_PASSWORD_77", f), []);
  assert.ok(warns('token = "aaaa1111bbbb2222"', f).length > 0);
  assert.ok(hard(`password = "${token(12, 20)}"`, "src/app.ts").length > 0, "outside a test it refuses");
  assert.ok(hard(`const k = "sk-ant-${token(7, 40)}";`, f).length > 0);
  assert.ok(hard(`const k = "AKIA${"Q7ZXMW3LNB5RTVHC".slice(0, 16)}";`, f).length > 0);
  assert.ok(hard(`${"-".repeat(5)}BEGIN RSA PRIVATE KEY${"-".repeat(5)}`, f).length > 0);
  assert.ok(hard(`api_key = "${token(8, 28)}"`, f).length > 0, "a random value in a test refuses");
});

test("a UUID in an absolute path and a Vite hashed asset don't refuse; a token as a path part still does", () => {
  const u = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
  assert.deepEqual(hard(`wrote /Users/me/.cache/run/${u}/out.json`), []);
  assert.deepEqual(hard(`see /assets/SettingsPanel-Bx9K3dQ2.js and /assets/vendor-react-DkL02mZ4.js`), []);
  assert.deepEqual(hard(`<script src="/assets/index-Dk3Lq9Zx.js"></script>`), []);
  assert.ok(hard(`https://hooks.example.test/services/T0${token(9, 40)}`).length > 0);
});

test("past 500 warnings in a line a secret after them is still refused, and the warnings listed are capped", () => {
  const phones = Array.from({ length: 510 }, (_, i) => `555-234-${String(1000 + i)}`).join(" ");
  const line = `${phones} ${token(10, 35)}`;
  assert.ok(hard(line).length >= 1, "the random key after 510 phone numbers refuses");
  assert.ok(warns(line).length <= 501, "the 500 listed and one item for the rest");
  const keys = Array.from({ length: 400 }, (_, i) => token(100 + i, 36)).join(" ");
  assert.equal(hard(keys).length, 400, "every hard hit is found, none dropped");
});

test("the assignment patterns are linear: 16 times the adversarial input (64 KB to 1 MB) takes well under 256 times as long, for the scan and for scrub", () => {
  // Judged by growth, not by a wall-clock budget: other test files run beside this one, so a fixed number of ms fails on
  // a busy machine. Linear work grows 16 times (up to about twice that, measured, from caches and the collector); a
  // pattern that backtracks grows 256 times or more (and takes seconds).
  const script = `
    import { scanLine, scrub } from ${JSON.stringify(RULES_TS)};
    const inputs = (size) => ({
      "secret-secret": "secret-secret-".repeat(size / 14),
      "token_": "my_token_".repeat(size / 9),
      "secret=": "secret=".repeat(size / 7),
      "quoted": "'secret' ".repeat(size / 9),
      "api-key-spaces": "api_key" + " ".repeat(size),
      "mixed": "passwd-token-secret-key=".repeat(size / 24),
    });
    const small = inputs(1 << 16);
    const large = inputs(1 << 20);
    // Best of five each, the small and large runs taken in turn, so a busy moment slows both alike.
    const pair = (fn, a, b) => {
      let x = Infinity;
      let y = Infinity;
      for (let i = 0; i < 5; i++) {
        let t = performance.now();
        fn(a);
        x = Math.min(x, performance.now() - t);
        t = performance.now();
        fn(b);
        y = Math.min(y, performance.now() - t);
      }
      return [x, y];
    };
    const out = {};
    for (const k of Object.keys(small)) {
      out[k] = { scan: pair((s) => scanLine(s, "x"), small[k], large[k]), scrub: pair((s) => scrub(s), small[k], large[k]) };
    }
    console.log(JSON.stringify(out));
  `;
  const r = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 120_000 })) as Record<string, Record<string, [number, number]>>;
  const MAX_GROWTH = 64; // linear is 16; quadratic is 256
  const FLOOR_MS = 1; // a small run faster than this is timer noise, not a base to divide by
  for (const [k, fns] of Object.entries(r)) {
    for (const [fn, [smallMs, largeMs]] of Object.entries(fns)) {
      const growth = largeMs / Math.max(smallMs, FLOOR_MS);
      assert.ok(growth < MAX_GROWTH, `${fn} on ${k}: 64 KB took ${smallMs.toFixed(1)} ms, 1 MB took ${largeMs.toFixed(1)} ms (${growth.toFixed(1)} times)`);
    }
  }
});

test("scrub still masks a secret in a long text, also across a window boundary", () => {
  const key = `sk-ant-${token(11, 40)}`;
  const pad = "word ".repeat(4000);
  const text = `${pad}${key} ${pad}${pad}${pad}${key}`;
  const out = scrub(text);
  assert.ok(!out.includes(key));
  assert.equal(out.split("[").length - 1, 2);
});

test("the log reader fails closed past its time bound", () => {
  const COMMIT = "\x1eC\x1e";
  const SEP = "\x1fS\x1f";
  const diff = ["diff --git a/f b/f", "--- /dev/null", "+++ b/f", "@@ -0,0 +1,3 @@", "+a", "+b", "+c"].join("\n");
  const commit = `${COMMIT}${["a".repeat(40), "aaaaaaa", "A", "a@users.noreply.github.com", "A", "a@users.noreply.github.com", "msg"].join(SEP)}${SEP}${diff}`;
  assert.equal(analyzeLog(commit, COMMIT, SEP, {}).commits, 1);
  assert.throws(() => analyzeLog(commit.repeat(50), COMMIT, SEP, { deadline: Date.now() - 1 }), /took longer/);
  assert.throws(() => scanDiff(diff, "c", { deadline: Date.now() - 1 }), /took longer/);
});
