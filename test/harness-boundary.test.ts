// The security boundary for agent-setup changes is the device-signed decision, checked by the review service's hub and the
// GitHub check (the review service's signature check and its pull-request check). These tests show the
// Hecate side of it: the hub never holds or makes a signing key, and an agent holding every local file Hecate has cannot
// make a decision that verifies. All keys here are generated at run time; the fixture items are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createECDH, createHash, createPrivateKey, createSign, createVerify, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub, APP, RUNNER, ORCH } from "./helpers.ts";
import { issueToken, loadConfig, orchestratorToken, runnerToken } from "../src/hub/config.ts";

/** The key id the review service uses: the first 16 hex characters of the SHA-256 of the public key's DER (SPKI) bytes. */
const keyIdOf = (pub: KeyObject) => createHash("sha256").update(pub.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
/** ECDSA P-256 over SHA-256 with a DER signature: what `openssl dgst -sha256 -verify` checks in the review service. */
const verifies = (pub: KeyObject, raw: Buffer, sig: Buffer) => {
  try {
    return createVerify("sha256").update(raw).verify({ key: pub, dsaEncoding: "der" }, sig);
  } catch {
    return false;
  }
};
const signWith = (priv: KeyObject, raw: Buffer) => createSign("sha256").update(raw).sign({ key: priv, dsaEncoding: "der" });

/** A review service that holds only the enrolled public key and verifies each decision the way the real one does. */
async function verifyingReview(enrolled: KeyObject) {
  const id = keyIdOf(enrolled);
  const results: { device: string; ok: boolean }[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let status = 404;
    let body: unknown = { error: "no" };
    if (req.method === "POST" && req.url === "/v1/decisions") {
      const sent = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const raw = Buffer.from(sent.statement, "base64");
      const device = JSON.parse(raw.toString("utf8")).device;
      const ok = device === id && verifies(enrolled, raw, Buffer.from(sent.signature, "base64"));
      results.push({ device, ok });
      status = ok ? 200 : 403;
      body = ok ? { ok: true } : { error: "bad signature: these bytes weren't signed by the device they name" };
    }
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, results, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

const statementFor = (device: string) =>
  Buffer.from(JSON.stringify({ at: "2026-12-08T09:00:00Z", decision: "keep", device, item: "K-one", lane: "full", patch: "a1".repeat(32), v: 1 }));

/** Every file under a folder, as bytes. */
function filesUnder(dir: string): { path: string; bytes: Buffer }[] {
  const out: { path: string; bytes: Buffer }[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push({ path: p, bytes: readFileSync(p) });
  }
  return out;
}

/** A private key whose secret scalar is a SHA-256 of `seed`: the guess an agent can make from any bytes it can read. */
function keyFromBytes(seed: Buffer): KeyObject {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(createHash("sha256").update(seed).digest());
  const pub = ecdh.getPublicKey();
  const jwk = { kty: "EC", crv: "P-256", d: ecdh.getPrivateKey().toString("base64url"), x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") };
  return createPrivateKey({ key: jwk, format: "jwk" });
}

test("boundary: every harness route refuses the runner and orchestrator tokens, including a decision and a send", async () => {
  const review = await verifyingReview(generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey);
  const hub = await startHub({ harness: { reviewUrl: review.url, pollMinutes: 0, jobSources: [] } } as any);
  try {
    // The list is read from the hub's own routes, so a route added later is tested without touching this file.
    const routes: [string, string][] = [];
    for (const f of ["harness.ts", "server.ts"]) {
      const src = readFileSync(new URL(`../src/hub/${f}`, import.meta.url), "utf8");
      for (const m of src.matchAll(/route\(\s*"(GET|POST|PUT|PATCH|DELETE)",\s*"(\/v1\/harness\/[^"]*)"/g)) routes.push([m[1]!, m[2]!]);
    }
    assert.ok(routes.length >= 5, "found the harness routes");
    for (const [m, p] of routes) {
      const body = m === "POST" ? { statement: "x", signature: "y" } : undefined;
      assert.equal((await hub.runner(m, p, body)).status, 403, `runner ${p}`);
      assert.equal((await hub.orch(m, p, body)).status, 403, `orchestrator ${p}`);
    }
    assert.equal(review.results.length, 0);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("boundary: the hub's harness code holds and makes no signing key", () => {
  for (const f of ["harness.ts", "server.ts"]) {
    const source = readFileSync(new URL(`../src/hub/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /createSign|createPrivateKey|generateKeyPair|\.sign\(|\bsign\(|privateKey|PRIVATE KEY|subtle/i, f);
    assert.doesNotMatch(source, /from "node:crypto"[^;]*\b(Sign|sign)\b/, f);
  }
  // What harness.ts imports: no crypto module, and nothing from the Secure Enclave side.
  const harness = readFileSync(new URL("../src/hub/harness.ts", import.meta.url), "utf8");
  const imports = [...harness.matchAll(/^import[^;]*from "([^"]+)"/gm)].map((m) => m[1]!);
  assert.ok(imports.length > 0);
  for (const i of imports) assert.doesNotMatch(i, /crypto|enclave|keychain/i, i);
  // And the contents of the files they pull in (db.ts, config.ts, ship.ts, ...), and of server.ts's own imports, for signing
  // calls. push.ts is left out of server.ts's list: it signs the push provider's token with its own key, which is not a decision.
  const signing = /createSign|createPrivateKey|generateKeyPair|\.sign\(|\bsign\(|crypto\.subtle|DecisionSigner|SecureEnclave/;
  const local = (file: string) => {
    const src = readFileSync(new URL(`../src/hub/${file}`, import.meta.url), "utf8");
    return [...src.matchAll(/^(?:import|export)[^;]*from "\.\/([^"]+)\.ts"/gm)].map((m) => `${m[1]}.ts`);
  };
  const scanned = new Set<string>();
  for (const file of [...local("harness.ts"), ...local("server.ts").filter((f) => f !== "push.ts")]) {
    const text = readFileSync(new URL(`../src/hub/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, signing, file);
    scanned.add(file);
  }
  assert.ok(scanned.has("db.ts") && scanned.has("config.ts") && scanned.has("ship.ts"), [...scanned].join(","));
});

test("boundary: a decision reaches the service only as the app's signed body, relayed unchanged, and only the device's key verifies", async () => {
  const device = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const id = keyIdOf(device.publicKey);
  const review = await verifyingReview(device.publicKey);
  const hub = await startHub({ harness: { reviewUrl: review.url, pollMinutes: 0, jobSources: [] } } as any);
  try {
    const raw = statementFor(id);
    const good = { statement: raw.toString("base64"), signature: signWith(device.privateKey, raw).toString("base64") };
    assert.equal((await hub.app("POST", "/v1/harness/decisions", good)).status, 200);
    // Altered after signing (the hub, or anyone, changing one byte): the same check refuses it.
    const altered = Buffer.from(raw.toString("utf8").replace('"keep"', '"drop"'));
    const r = await hub.app("POST", "/v1/harness/decisions", { statement: altered.toString("base64"), signature: good.signature });
    assert.equal(r.status, 403);
    assert.deepEqual(review.results.map((x) => x.ok), [true, false]);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("boundary: with every local file a stand-in home has (config, tokens, database), no key it can reach makes a decision that verifies", async () => {
  // The device key exists only here, standing in for the Secure Enclave (data-protection keychain, user presence): it is
  // never written to the stand-in home.
  const device = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const id = keyIdOf(device.publicKey);
  const review = await verifyingReview(device.publicKey);
  const hub = await startHub({ harness: { reviewUrl: review.url, pollMinutes: 0, jobSources: [] } } as any);
  const home = mkdtempSync(join(tmpdir(), "hecate-home-"));
  try {
    mkdirSync(join(home, "ship-guard"));
    writeFileSync(join(home, "config.json"), JSON.stringify({ harness: { reviewUrl: review.url } }));
    writeFileSync(join(home, "tokens"), [APP, RUNNER, ORCH].join("\n"));
    writeFileSync(join(home, "ship-guard", "state"), "{}");
    // What Hecate itself writes into its home: its tokens (as it stores them) and the config it reads.
    const before = process.env.HECATE_HOME;
    process.env.HECATE_HOME = home;
    try {
      issueToken("stand-in app", "app");
      runnerToken();
      orchestratorToken();
      assert.equal(loadConfig().harness.reviewUrl, review.url);
    } finally {
      if (before === undefined) delete process.env.HECATE_HOME;
      else process.env.HECATE_HOME = before;
    }
    // The hub has run: its database holds the harness rows too.
    await hub.app("GET", "/v1/harness/status");
    const files = [...filesUnder(home), ...filesUnder(hub.dir)];
    assert.ok(files.length >= 5);
    // No private key material of any kind sits in a file: PEM headers, a DER private key (SEC1 and PKCS#8 shapes for P-256,
    // or a long-form sequence ending in the version and octet-string start), or a JWK with its private part.
    const keyShapes = [/PRIVATE KEY/, /\x30\x77\x02\x01\x01\x04\x20/, /\x30\x81\x87\x02\x01\x00\x30\x13/, /\x30\x82[\s\S]{2}\x02\x01\x01\x04/, /\x30\x82[\s\S]{2}\x02\x01\x00\x30/, /"d"\s*:\s*"/];
    for (const f of files) for (const re of keyShapes) assert.doesNotMatch(f.bytes.toString("latin1"), re, f.path);

    // Everything an agent can read, as seed material for a guessed key.
    const seeds = [...files.map((f) => f.bytes), ...[APP, RUNNER, ORCH, id, review.url].map((s) => Buffer.from(s))];
    const raw = statementFor(id); // names the enrolled device, as a forger would
    let tried = 0;
    for (const seed of seeds) {
      const key = keyFromBytes(seed);
      const sig = signWith(key, raw);
      assert.equal(verifies(device.publicKey, raw, sig), false, "a guessed key verified");
      const r = await hub.app("POST", "/v1/harness/decisions", { statement: raw.toString("base64"), signature: sig.toString("base64") });
      assert.equal(r.status, 403);
      tried++;
    }
    assert.ok(tried >= 8);
    // Also: a signature under a different key naming another device is no better, and an empty one fails too.
    assert.equal(verifies(device.publicKey, raw, Buffer.alloc(0)), false);
    assert.equal(review.results.every((x) => x.ok === false), true);
    // The one with the device key (the Enclave, on the phone or Mac) does verify under the same check.
    assert.equal(verifies(device.publicKey, raw, signWith(device.privateKey, raw)), true);
    assert.equal(device.publicKey.asymmetricKeyDetails?.namedCurve, "prime256v1");
  } finally {
    rmSync(home, { recursive: true, force: true });
    await hub.stop();
    await review.close();
  }
});
