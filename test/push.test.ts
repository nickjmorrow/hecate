import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { createServer as createH2, type Http2Server, type Http2Session, type ServerHttp2Stream } from "node:http2";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Store } from "../src/hub/db.ts";
import { createHub } from "../src/hub/server.ts";
import { DEFAULTS, type Config, type Role } from "../src/hub/config.ts";
import { makeJwt, payloadFor, pushProblems } from "../src/hub/push.ts";
import { PUSH_DEFAULTS, loadConfig } from "../src/hub/config.ts";
import { setStatuses } from "../src/hub/status.ts";
import { APP, RUNNER, until } from "./helpers.ts";
import { rmSync } from "node:fs";

const TOKEN = "ab".repeat(32);

/** A local stand-in for APNs: records each request it gets and answers 200. */
async function fakeApns(status = 200, reply: unknown = {}) {
  const calls: { path: string; headers: Record<string, any>; body: any }[] = [];
  const server: Http2Server = createH2();
  const sessions = new Set<Http2Session>();
  server.on("session", (s) => (sessions.add(s), s.on("close", () => sessions.delete(s))));
  server.on("stream", (stream: ServerHttp2Stream, headers) => {
    let text = "";
    stream.setEncoding("utf8");
    stream.on("data", (c) => (text += c));
    stream.on("end", () => {
      calls.push({ path: String(headers[":path"]), headers, body: JSON.parse(text) });
      stream.respond({ ":status": status });
      stream.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { calls, url, close: () => new Promise<void>((r) => (server.close(() => r()), sessions.forEach((x) => x.destroy()))) };
}

async function hub(push: Partial<Config["push"]>, apnsUrl = "http://127.0.0.1:1") {
  const dir = mkdtempSync(join(tmpdir(), "hecate-push-"));
  const keyFile = join(dir, "key.p8");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const store = new Store(join(dir, "hub.sqlite"));
  const config: Config = { ...DEFAULTS, push: { enabled: true, keyFile, keyId: "KEYID12345", teamId: "TEAMID1234", topic: "com.example.kiln", ...push } };
  const auth = (t: string | undefined): Role | null => (t === APP ? "app" : t === RUNNER ? "runner" : null);
  const h = createHub({ store, config, auth, shipSeedRepo: null, push: { authority: () => apnsUrl } });
  await new Promise<void>((r) => h.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(h.server.address() as AddressInfo).port}`;
  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  store.upsertProject({ id: "kiln", name: "Kiln", path: dir });
  return {
    store,
    publicKey,
    app: (m: string, p: string, b?: unknown) => call(APP, m, p, b),
    runner: (m: string, p: string, b?: unknown) => call(RUNNER, m, p, b),
    anon: (m: string, p: string, b?: unknown) => call(null, m, p, b),
    async stop() {
      await h.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const ask = (h: Awaited<ReturnType<typeof hub>>, kind: "question" | "approval") =>
  h.runner("POST", "/v1/inbox", {
    projectId: "kiln",
    kind,
    ...(kind === "approval" ? { command: "rm -rf build" } : {}),
    title: kind === "approval" ? "Run rm on the old build?" : "Use the system setting as default?",
    options: kind === "approval" ? [{ label: "Allow", text: "" }, { label: "Deny", text: "" }] : [{ label: "Yes", text: "" }, { label: "No", text: "" }],
    defaultLabel: kind === "approval" ? "Deny" : "Yes",
  });

test("the device token route is for the app only and checks what it is given", async () => {
  const h = await hub({ enabled: false });
  try {
    const ok = { token: TOKEN, platform: "ios", env: "sandbox" };
    assert.equal((await h.anon("POST", "/v1/devices/push", ok)).status, 401);
    assert.equal((await h.runner("POST", "/v1/devices/push", ok)).status, 403);
    assert.equal((await h.runner("DELETE", "/v1/devices/push")).status, 403);
    assert.equal((await h.app("POST", "/v1/devices/push", { ...ok, token: "not hex!" })).status, 400);
    assert.equal((await h.app("POST", "/v1/devices/push", { ...ok, token: "ab" })).status, 400);
    assert.equal((await h.app("POST", "/v1/devices/push", { ...ok, platform: "android" })).status, 400);
    assert.equal((await h.app("POST", "/v1/devices/push", { ...ok, env: "dev" })).status, 400);
    assert.equal((await h.app("POST", "/v1/devices/push", ok)).status, 200);
    assert.equal((await h.app("POST", "/v1/devices/push", { ...ok, token: "cd".repeat(32), env: "production" })).status, 200, "one device per app token: replaced");
    const rows = h.store.db.prepare("SELECT device_token, env FROM push_devices").all();
    assert.deepEqual(rows.map((r: any) => [r.device_token, r.env]), [["cd".repeat(32), "production"]]);
    assert.equal((await h.app("DELETE", "/v1/devices/push")).status, 200);
    assert.equal(h.store.db.prepare("SELECT COUNT(*) AS n FROM push_devices").get()!.n, 0);
  } finally {
    await h.stop();
  }
});

test("with push off nothing is sent, and no connection is made", async () => {
  const apns = await fakeApns();
  const h = await hub({ enabled: false }, apns.url);
  try {
    await h.app("POST", "/v1/devices/push", { token: TOKEN, platform: "ios", env: "sandbox" });
    assert.equal((await ask(h, "approval")).status, 200);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(apns.calls.length, 0);
  } finally {
    await h.stop();
    await apns.close();
  }
});

test("an approval and a question each go out once, with the alert's words, category and headers", async () => {
  const apns = await fakeApns();
  const h = await hub({}, apns.url);
  try {
    await h.app("POST", "/v1/devices/push", { token: TOKEN, platform: "ios", env: "sandbox" });
    const approval = (await ask(h, "approval")).body;
    const question = (await ask(h, "question")).body;
    await until(() => apns.calls.length === 2);
    const [a, q] = apns.calls;
    assert.equal(a.path, `/3/device/${TOKEN}`);
    assert.equal(a.headers["apns-push-type"], "alert");
    assert.equal(a.headers["apns-topic"], "com.example.kiln");
    assert.equal(a.headers["apns-collapse-id"], approval.id);
    assert.match(a.headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.deepEqual(a.body, { aps: { alert: { title: "Kiln needs your OK", body: "Run rm on the old build?" }, category: "hecate.approval", "thread-id": "kiln" }, inboxId: approval.id });
    assert.equal(q.body.aps.category, "hecate.question");
    assert.equal(q.body.aps.alert.title, "Kiln asks");
    assert.equal(q.body.aps.sound, undefined, "silent");
    assert.equal(q.headers["apns-collapse-id"], question.id);
    // The provider token is reused between the two sends.
    assert.equal(a.headers.authorization, q.headers.authorization);
  } finally {
    await h.stop();
    await apns.close();
  }
});

test("a token Apple says is dead is forgotten", async () => {
  const apns = await fakeApns(410, { reason: "Unregistered" });
  const h = await hub({}, apns.url);
  try {
    await h.app("POST", "/v1/devices/push", { token: TOKEN, platform: "ios", env: "sandbox" });
    await ask(h, "question");
    await until(() => (h.store.db.prepare("SELECT COUNT(*) AS n FROM push_devices").get() as any).n === 0);
  } finally {
    await h.stop();
    await apns.close();
  }
});

test("a key that is missing, or on without a key id, sends nothing", async () => {
  const apns = await fakeApns();
  for (const push of [{ keyFile: "/nonexistent/key.p8" }, { keyId: "" }]) {
    const h = await hub(push, apns.url);
    try {
      await h.app("POST", "/v1/devices/push", { token: TOKEN, platform: "ios", env: "sandbox" });
      await ask(h, "question");
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      await h.stop();
    }
  }
  assert.equal(apns.calls.length, 0);
  await apns.close();
});

test("the provider token is ES256 with the key id and team id, and verifies against the key", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwt = makeJwt(privateKey, "KEYID12345", "TEAMID1234", 1_700_000_000);
  const [h, c, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "ES256", kid: "KEYID12345" });
  assert.deepEqual(JSON.parse(Buffer.from(c, "base64url").toString()), { iss: "TEAMID1234", iat: 1_700_000_000 });
  const sig = Buffer.from(s, "base64url");
  assert.equal(sig.length, 64, "raw r||s, not DER");
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, sig));
});

test("the alert's shape for an approval and for a question", () => {
  const item: any = { id: "i1", projectId: "atlas", kind: "question", title: "Which layout?" };
  assert.deepEqual(payloadFor(item, "Atlas"), { aps: { alert: { title: "Atlas asks", body: "Which layout?" }, category: "hecate.question", "thread-id": "atlas" }, inboxId: "i1" });
  assert.equal(payloadFor({ ...item, kind: "approval" }, null).aps.alert.title, "atlas needs your OK");
  assert.equal(payloadFor({ ...item, kind: "approval" }, null).aps.category, "hecate.approval");
});

test("no alert for an item from an inactive or archived project", async () => {
  const apns = await fakeApns();
  const h = await hub({}, apns.url);
  try {
    await h.app("POST", "/v1/devices/push", { token: TOKEN, platform: "ios", env: "sandbox" });
    setStatuses(h.store, [{ projectId: "kiln", status: "inactive" }], "owner", null);
    await ask(h, "question");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(apns.calls.length, 0);
    setStatuses(h.store, [{ projectId: "kiln", status: null }], "owner", null);
    await ask(h, "question");
    await until(() => apns.calls.length === 1);
  } finally {
    await h.stop();
    await apns.close();
  }
});

test("the config refuses a push setting that isn't an object or names an unknown key", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-config-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    const write = (c: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify(c));
    for (const bad of [true, null, "yes", ["enabled"], 3]) {
      write({ push: bad });
      assert.throws(loadConfig, /push must be an object/, JSON.stringify(bad));
    }
    write({ push: { enable: true } });
    assert.throws(loadConfig, /no setting "enable"/);
    write({ push: { enabled: "yes" } });
    assert.throws(loadConfig, /push must be/);
    write({ push: { keyId: "K" } });
    assert.deepEqual(loadConfig().push, { ...PUSH_DEFAULTS, keyId: "K" });
    write({});
    assert.equal(loadConfig().push.enabled, false);
  } finally {
    if (was === undefined) delete process.env.HECATE_HOME;
    else process.env.HECATE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push on without what it needs is named at start, and off says nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-push-"));
  try {
    assert.deepEqual(pushProblems({ ...PUSH_DEFAULTS, keyFile: join(dir, "none") }), []);
    const on = { ...PUSH_DEFAULTS, enabled: true, keyFile: join(dir, "none") };
    assert.deepEqual(pushProblems(on), ["keyId", "teamId", "topic", "a readable key file at push.keyFile"]);
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const key = join(dir, "k.p8");
    writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o644 });
    assert.deepEqual(pushProblems({ ...on, keyFile: key, keyId: "K", teamId: "T", topic: "x" }), ["a key file readable by you only (mode 600)"]);
    chmodSync(key, 0o600);
    assert.deepEqual(pushProblems({ ...on, keyFile: key, keyId: "K", teamId: "T", topic: "x" }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
