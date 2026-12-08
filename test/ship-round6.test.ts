// The ship scan after the sixth review: unquoted passwords in YAML, Makefile, TOML and INI files, and a
// one-letter prefix on a camelCase name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scanDiff, scanLine } from "../src/runner/ship-rules.ts";

const hard = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => !h.warn).map((h) => h.rule);
const warns = (s: string, file?: string) => scanLine(s, "x", { file }).filter((h) => h.warn).map((h) => h.rule);

test("YAML, Makefile, TOML and INI: an unquoted password-named value is a literal; references, anchors and tags aren't", () => {
  for (const f of ["docker-compose.yml", "ci/app.yaml"]) assert.ok(hard("  POSTGRES_PASSWORD: correcthorsebattery", f).length > 0, f);
  for (const [f, line] of [["Makefile", "DB_PASSWORD = correcthorsebattery"], ["Makefile", "DB_PASSWORD := correcthorsebattery"], ["build.mk", "API_SECRET=correcthorsebattery"], ["pyproject.toml", "password = correcthorsebattery"], ["app.ini", "password = correcthorsebattery"]] as const) {
    assert.ok(hard(line, f).length > 0, `${f}: ${line}`);
  }
  for (const v of ["$DB_PASSWORD", "${DB_PASSWORD}", "$(shell cat pw.txt)", "*db_secret_ref", "!secret postgres_password", "&anchor_password_x", "|", "changeme"]) {
    assert.deepEqual(hard(`  POSTGRES_PASSWORD: ${v}`, "docker-compose.yml"), [], v);
    assert.deepEqual(hard(`DB_PASSWORD = ${v}`, "Makefile"), [], v);
  }
  assert.deepEqual(hard("  POSTGRES_PASSWORD:", "docker-compose.yml"), [], "empty");
  // The colon form means nothing outside YAML.
  for (const f of ["app.conf", "settings.cfg"]) assert.ok(hard("api_secret: correcthorsebattery", f).length > 0, f);
  assert.deepEqual(hard("  password: correcthorsebattery", "src/app.ts"), []);
  assert.deepEqual(hard("  password: correcthorsebattery"), []);
});

test("a one-letter prefix on a camelCase name (kCFStream…) doesn't make it a key", () => {
  for (const n of ["kCFStreamNetworkServiceTypeBackground44Value", "gDefaultRequestTimeoutInSecondsValue2", "mViewModelForTheSettingsScreenNumber12"]) {
    assert.deepEqual([...hard(`let t = ${n}`), ...warns(`let t = ${n}`)], [], n);
  }
});

function b64(seed: number, n: number): string {
  let a = seed >>> 0;
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  return Array.from({ length: n }, () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return alpha[(a >>> 16) % 64];
  }).join("");
}
const j = (...p: string[]) => p.join("");
const diffOf = (lines: string[], file = "Tests/KeyTests.swift") => ["diff --git a/" + file + " b/" + file, "--- /dev/null", "+++ b/" + file, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
const hits = (lines: string[]) => scanDiff(diffOf(lines), "c");

test("public keys are refused too: a random value in or beside a PUBLIC KEY block is hard, with a note on how to fix it", () => {
  const BEGIN = j("-----BEGIN PUBLIC", " KEY-----");
  const END = j("-----END PUBLIC", " KEY-----");
  const hard = (lines: string[]) => hits(lines).filter((h) => !h.warn);
  const body = [b64(1, 64), b64(2, 60)];
  // A closed multi-line block.
  const block = ['    static let key = """', `    ${BEGIN}`, ...body.map((l) => `    ${l}`), `    ${END}`, '    """'];
  const got = hard(block);
  assert.ok(got.length >= 2, "both base64 lines refuse");
  assert.ok(got.every((h) => /public keys are refused too: split or generate test keys at run time/.test(h.masked)), "with the note");
  // The same block on one line (with \n), and a token after it on the same line and on the next line.
  const one = j('let k = "', BEGIN, "\\n", b64(3, 64), "\\n", b64(4, 60), "\\n", END, '\\n"');
  assert.ok(hard([one]).length >= 1, "a one-line block");
  assert.ok(hard([`${one}; let v = "${b64(8, 40)}"`]).length >= 3, "a token after the block on its own line is refused too");
  assert.ok(hard([one, `let v = "${b64(8, 40)}"`]).some((h) => h.where.endsWith(":2")), "a token on the line after a one-line block");
  // A token after the block closes, and after one that never closes.
  assert.ok(hard([...block, `let v = "${b64(11, 40)}"`]).some((h) => h.where.endsWith(`:${block.length + 1}`)), "after END PUBLIC KEY");
  assert.ok(hard([`// ${BEGIN}`, `let v = "${b64(8, 40)}"`]).some((h) => h.where.endsWith(":2")), "after an unterminated BEGIN");
  assert.ok(hard([`// BEGIN PUBLIC KEY----- ${b64(8, 40)}`]).length > 0, "not a real marker");
  // A known token shape on its own line between the markers.
  for (const t of [j("sk-ant-", b64(12, 40).replace(/[+/]/g, "x")), j("ghp_", "a1B2c3D4e5F6", "g7H8i9J0k1L2", "m3N4o5P6q7R8"), j("AKIA", "ABCDEFGHIJKLMNOP")]) {
    assert.ok(hard([BEGIN, t, END]).length > 0, t.slice(0, 5));
  }
  // A private key's block, and a state that doesn't leak to the next file.
  assert.ok(hard([j("-----BEGIN PRIVATE", " KEY-----"), b64(8, 64), j("-----END PRIVATE", " KEY-----")]).length > 0, "a private key");
  const two = [diffOf([BEGIN, b64(10, 64)], "a.swift"), diffOf([`let v = "${b64(11, 40)}"`], "b.swift")].join("\n");
  const next = scanDiff(two, "c").filter((h) => !h.warn && h.where.includes("b.swift"));
  assert.ok(next.length > 0 && next.every((h) => !/public keys/.test(h.masked)), "the next file is read normally, with no note");
});

test("a field's name proves nothing: a random value named cert, certificate, signature, publicKey or pubkey is still refused", () => {
  const forms = [
    `certificate = "${b64(8, 64)}"`,
    `let cert = "${b64(9, 48)}"`,
    `static let signatureBase64 = "${b64(10, 96)}"`,
    `let publicKey = "${b64(11, 88)}"`,
    `pubkey: ${b64(11, 64)}`,
    `signature: "${b64(10, 60)}"`,
  ];
  for (const f of forms) assert.ok(hits([f]).some((h) => !h.warn), f.slice(0, 30));
  assert.ok(hard(`certificate = "${b64(8, 64)}"`).length > 0, "by the line rules too");
  // A token and a private key's body placed in such a field.
  assert.ok(hits([`let cert = "${j("sk-ant-", b64(12, 40).replace(/[+/]/g, "x"))}"`]).some((h) => !h.warn), "an API key in a cert field");
  assert.ok(hits([`let certificate = "${j("-----BEGIN PRIVATE", " KEY-----")}"`]).some((h) => !h.warn), "a private key header in a field");
});
