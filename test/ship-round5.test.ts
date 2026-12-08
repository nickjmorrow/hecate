// The ship scan after the fifth review: personal details found in text inside binary-looking lines (and ANSI
// colour codes not counting as binary), random single-case keys no longer slipping through, unquoted passwords
// in .env, YAML and shell files, and street addresses with a direction letter.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanDiff, scanLine } from "../src/runner/ship-rules.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-shipr5-"));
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
  return { bytes: (n: number) => Buffer.from(Array.from({ length: n }, () => Math.floor(next() * 256))), next };
}
const j = (...p: string[]) => p.join("");
const pick = (rnd: ReturnType<typeof seeded>, alpha: string, n: number) => Array.from({ length: n }, () => alpha[Math.floor(rnd.next() * alpha.length)]).join("");
const hard = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => !h.warn).map((h) => h.rule);
const warns = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => h.warn).map((h) => h.rule);

/** A diff adding one line of the given text. */
const diffOf = (text: string, file = "p.bin") => ["diff --git a/" + file + " b/" + file, "--- /dev/null", "+++ b/" + file, "@@ -0,0 +1,1 @@", `+${text}`].join("\n");
const junk = (seed: number, n: number) => seeded(seed).bytes(n).toString("utf8").replace(/\n/g, "\u0001");
const refused = (text: string, file?: string) => scanDiff(diffOf(text, file), "c").filter((h) => !h.warn);

test("personal details in text inside binary-looking lines are found: a home path in a plist, one NUL in a text line, a Gmail address in ANSI-coloured output, a random key in bytes", () => {
  // xcuserstate-like: bytes around a printable path.
  const plist = `bplist00${junk(1, 120)}${j("/Users/js", "mith/Library/Developer/Xcode/DerivedData/Kiln-abc")}${junk(2, 120)}`;
  assert.ok(refused(plist).some((h) => /home folder/.test(h.rule)), "the home path in the plist line");
  // One NUL in a line of text: it is text.
  const nul = j("see /Users/js", "mith/Projects/kiln\0 and the rest of the line is plain text, ok");
  assert.ok(refused(nul).some((h) => /home folder/.test(h.rule)), "one NUL doesn't hide the text");
  // ANSI colours are not control characters for the binary test; the address is read.
  const esc = "\x1b";
  const ansi = `${esc}[31mERROR${esc}[0m ${esc}[1m${esc}[33msent${esc}[0m to ${esc}[36m${j("dana.reyes@gm", "ail.com")}${esc}[0m ${esc}[1m${esc}[32mdone${esc}[0m ${esc}[2mok${esc}[0m`;
  assert.ok(refused(ansi).some((h) => /Gmail/.test(h.rule)), "the Gmail address in a coloured log line");
  // A random 35-character key between bytes.
  const key = pick(seeded(77), "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 35);
  assert.ok(refused(`${junk(3, 150)}${key}${junk(4, 150)}`).length > 0, "the random key in bytes");
  // Bytes alone still aren't read as addresses.
  assert.deepEqual(refused(junk(5, 3000)), []);
});

test("random single-case alphanumeric keys are caught: under 2% missed at 35, 40, 48 and 64 characters", () => {
  const kinds: Record<string, string> = {
    "lower+digits": "abcdefghijklmnopqrstuvwxyz0123456789",
    "upper+digits": "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    base62: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  };
  const rnd = seeded(2024);
  for (const [kind, alpha] of Object.entries(kinds)) {
    for (const len of [35, 40, 48, 64]) {
      let miss = 0;
      for (let i = 0; i < 1000; i++) if (!hard(`const k = "${pick(rnd, alpha, len)}";`).length) miss++;
      assert.ok(miss <= 20, `${kind} ${len}: ${miss / 10}% missed`);
    }
  }
});

test("long camelCase names (words) aren't keys, but a random mixed-case token that happens to split is", () => {
  for (const name of ["func aSmallControlGrowsToAMinimumOf44AroundItsCentre() {", "func everyTabBarItemIsTappableOverTheBarsFullHeightAndTheBarIs44OrMore() {", "let theQuickBrownFoxJumpsOverTheLazyDog2024Again = 1"]) assert.deepEqual([...hard(name), ...warns(name)], [], name);
  const rnd = seeded(9);
  let miss = 0;
  for (let i = 0; i < 1000; i++) if (!hard(`const k = "${pick(rnd, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 40)}";`).length) miss++;
  assert.ok(miss <= 20, `${miss / 10}% of 40-character base62 missed`);
});

test("in .env, YAML and shell files an unquoted password-named value is a literal; elsewhere code-like values are still code", () => {
  const line = "DB_PASSWORD=correcthorsebattery";
  for (const f of [".env", ".env.production", "ci.yml", "deploy.yaml", "setup.sh", "config/app.yml"]) assert.ok(hard(line, f).length > 0, f);
  assert.deepEqual(hard(line, "src/app.ts"), [], "in code it reads as an identifier");
  assert.deepEqual(hard("password=getPassword()", "src/app.ts"), []);
  assert.deepEqual(hard("PASSWORD=$DB_PASSWORD", "setup.sh"), [], "a reference is a reference");
  assert.deepEqual(hard("PASSWORD=Password123!", ".env"), [], "a placeholder-prefix value may stay a warning");
});

test("a street address with a direction letter is found", () => {
  for (const a of ["5432 N Kiln Street", "10 S. Orchard Avenue", "221 NE Main Street", "10 Downing Street"]) assert.deepEqual(warns(`office at ${a} today`), ["a street address"], a);
});
