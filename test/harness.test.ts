// The agent-setup review in the hub, against a fake review service (an in-process HTTP server with made-up cards about
// the fixture projects Kiln and Atlas). Nothing here is, or is copied from, anyone's real setup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { LEGACY_REVIEW_NAME } from "../src/legacy.ts";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub } from "./helpers.ts";
import { Store } from "../src/hub/db.ts";
import { payloadFor } from "../src/hub/push.ts";
import { harnessTitle } from "../src/hub/harness.ts";
import { harnessUrlOk, loadConfig } from "../src/hub/config.ts";

/** Config for a hub whose review service is at `url`, with its own look off unless asked. */
const on = (url: string, more: Record<string, unknown> = {}) => ({ harness: { reviewUrl: url, pollMinutes: 0, jobSources: [], ...more } }) as any;

const H1 = "a1".repeat(32);
const H2 = "b2".repeat(32);
const H3 = "c3".repeat(32);
// Card text that must never reach the hub's database or logs.
const TEXT = ["Kiln jobs fire after midnight, per KILN-PHRASE-7731", "Atlas modules are reviewed twice, per ATLAS-PHRASE-4402", "ORCHARD-PHRASE-9915 only"];

const card = (id: string, hash: string, before: string | null, after: string | null, extra: Record<string, unknown> = {}) => ({
  id, item: `K-${id}`, kind: "rule", lane: "full", path: "RULES.md", title: `K-${id}`, before, after, patch: `--- a\n+++ b\n${after}`,
  change_hash: hash, origin: { source: "chat", quote: "", untrusted: false }, group: null, reviewable: true, ...extra,
});
const CHANGES = {
  base: "0badc0de",
  cards: [card("one", H1, `- ${TEXT[0]}\n`, `- ${TEXT[0]} (twice)\n`), card("two", H2, null, `- ${TEXT[1]}\n`)],
  decided: {} as Record<string, string>,
};

interface Seen {
  method: string;
  url: string;
  body: Buffer;
  headers: IncomingMessage["headers"];
}

/** A stand-in review service. `answer` decides each reply; every request it gets is recorded. */
async function fakeReview(answer: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })) {
  const seen: Seen[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const s = { method: req.method!, url: req.url!, body: Buffer.concat(chunks), headers: req.headers };
    seen.push(s);
    const out = answer(s);
    res.writeHead(out.status, { "content-type": "application/json" });
    res.end(typeof out.body === "string" ? out.body : JSON.stringify(out.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) };
}

function answerSet(): (s: Seen) => { status: number; body: unknown } {
  return (s) => {
    if (s.method === "GET" && s.url === "/v1/changes") return { status: 200, body: CHANGES };
    if (s.method === "GET" && s.url === "/v1/log") return { status: 200, body: { cards: [card("old", H3, "- a\n", null, { lane: "log" })] } };
    if (s.method === "GET" && s.url === "/v1/status") return { status: 200, body: { kept_waiting: 1, next_batch: "Friday", sending: false, jobs: [] } };
    if (s.method === "POST" && s.url === "/v1/decisions") return { status: 200, body: { ok: true } };
    if (s.method === "POST" && s.url === "/v1/send") return { status: 202, body: { started: true } };
    return { status: 404, body: { error: "no" } };
  };
}

const PATHS: [string, string][] = [
  ["GET", "/v1/harness/changes"],
  ["GET", "/v1/harness/log"],
  ["GET", "/v1/harness/status"],
  ["POST", "/v1/harness/decisions"],
  ["POST", "/v1/harness/send"],
];

test("with harness.reviewUrl unset the feature is off: 404, nothing stored, nothing opened", async () => {
  const hub = await startHub();
  try {
    for (const [m, p] of PATHS) {
      const r = await hub.app(m, p, m === "POST" ? { statement: "x", signature: "y" } : undefined);
      assert.equal(r.status, 404, p);
      assert.match(r.body.error, /not set up/);
    }
    assert.equal(hub.store.inbox("all", 200, true).length, 0);
    assert.equal((hub.store.db.prepare("SELECT COUNT(*) AS n FROM harness_cards").get() as { n: number }).n, 0);
    // An empty address in config.json is the same as none.
    assert.equal(loadConfig().harness.reviewUrl, "");
  } finally {
    await hub.stop();
  }
});

test("only the app role may use the harness routes: runner and orchestrator tokens get 403, no token 401, and nothing reaches the service", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url));
  try {
    for (const [m, p] of PATHS) {
      const body = m === "POST" ? { statement: "x", signature: "y" } : undefined;
      assert.equal((await hub.runner(m, p, body)).status, 403, `runner ${p}`);
      assert.equal((await hub.orch(m, p, body)).status, 403, `orchestrator ${p}`);
      assert.equal((await hub.anon(m, p, body)).status, 401, `no token ${p}`);
    }
    assert.equal(review.seen.length, 0);
    assert.equal((await hub.app("GET", "/v1/harness/status")).status, 200); // the app token does
    assert.equal(review.seen.length, 1);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("changes, log and status are passed through; the hub sends the service no credentials", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url + "/"));
  try {
    assert.deepEqual((await hub.app("GET", "/v1/harness/changes")).body, CHANGES);
    assert.equal((await hub.app("GET", "/v1/harness/log")).body.cards[0].change_hash, H3);
    assert.deepEqual((await hub.app("GET", "/v1/harness/status")).body, { kept_waiting: 1, next_batch: "Friday", sending: false, jobs: [], hecateJobSources: [] });
    assert.deepEqual(review.seen.map((s) => `${s.method} ${s.url}`), ["GET /v1/changes", "GET /v1/log", "GET /v1/status"]);
    for (const s of review.seen) assert.equal(s.headers.authorization, undefined);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("a decision is relayed byte for byte: the same two fields, never read, never signed, nothing added", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url));
  try {
    const statement = Buffer.from(JSON.stringify({ at: "2026-12-08T09:00:00Z", decision: "reword", device: "feedfacefeedface", item: "K-one", lane: "full", note: "say \"please\" — nicely / slowly", patch: H1, v: 1 })).toString("base64");
    const signature = Buffer.from([0x30, 0x45, 0x02, 0x21, 0x00, 0xff, 0x80, 0x01]).toString("base64");
    const r = await hub.app("POST", "/v1/harness/decisions", { statement, signature, extra: "dropped", signed: "no" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
    const got = review.seen.find((s) => s.url === "/v1/decisions")!;
    const sent = JSON.parse(got.body.toString("utf8"));
    assert.deepEqual(Object.keys(sent).sort(), ["signature", "statement"]);
    assert.equal(sent.statement, statement);
    assert.equal(sent.signature, signature);
    assert.deepEqual(Buffer.from(sent.statement, "base64"), Buffer.from(statement, "base64"));
    assert.deepEqual(Buffer.from(sent.signature, "base64"), Buffer.from(signature, "base64"));
    // Not text: refused before it goes anywhere.
    assert.equal((await hub.app("POST", "/v1/harness/decisions", { statement, signature: 5 })).status, 400);
    assert.equal((await hub.app("POST", "/v1/harness/decisions", { signature })).status, 400);
    assert.equal(review.seen.filter((s) => s.url === "/v1/decisions").length, 1);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("409 and 403 from the service reach the app unchanged, for a decision and for a send", async () => {
  const replies: Record<string, { status: number; body: unknown }> = {
    "/v1/decisions": { status: 409, body: { error: "the change moved on" } },
    "/v1/send": { status: 409, body: { error: "a batch is already going" } },
  };
  const review = await fakeReview((s) => replies[s.url] ?? answerSet()(s));
  const hub = await startHub(on(review.url));
  try {
    const decision = { statement: Buffer.from("s").toString("base64"), signature: Buffer.from("g").toString("base64") };
    assert.deepEqual(await hub.app("POST", "/v1/harness/decisions", decision), { status: 409, body: { error: "the change moved on" } });
    assert.deepEqual(await hub.app("POST", "/v1/harness/send", {}), { status: 409, body: { error: "a batch is already going" } });
    replies["/v1/decisions"] = { status: 403, body: { error: "unknown key" } };
    assert.deepEqual(await hub.app("POST", "/v1/harness/decisions", decision), { status: 403, body: { error: "unknown key" } });
    replies["/v1/send"] = { status: 202, body: { started: true } };
    assert.deepEqual(await hub.app("POST", "/v1/harness/send", {}), { status: 202, body: { started: true } });
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("a service that is down or answers with something unreadable is a 502 in fixed words", async () => {
  const review = await fakeReview(() => ({ status: 200, body: "<html>not json" }));
  const hub = await startHub(on(review.url));
  try {
    const bad = await hub.app("GET", "/v1/harness/changes");
    assert.equal(bad.status, 502);
    assert.match(bad.body.error, /can't read/);
    await review.close();
    const down = await hub.app("GET", "/v1/harness/changes");
    assert.equal(down.status, 502);
    assert.equal(down.body.error, "the agent-setup review can't be reached");
    assert.doesNotMatch(JSON.stringify(down.body), /127\.0\.0\.1/); // not the address either
  } finally {
    await hub.stop();
  }
});

test("the inbox gets one harness row with a count only, kept current, and it can't be answered", async () => {
  const state = { cards: [...CHANGES.cards], decided: {} as Record<string, string> };
  const review = await fakeReview((s) => (s.url === "/v1/changes" ? { status: 200, body: { base: "x", ...state } } : answerSet()(s)));
  const hub = await startHub(on(review.url));
  try {
    await hub.app("GET", "/v1/harness/changes");
    let open = hub.store.inbox("open", 200, true);
    assert.equal(open.length, 1);
    assert.equal(open[0].kind, "harness");
    assert.equal(open[0].title, "2 agent-setup changes to review");
    assert.equal(open[0].projectId, "");
    assert.equal(open[0].detail, "2");
    // The same answer again changes nothing.
    await hub.app("GET", "/v1/harness/changes");
    assert.equal(hub.store.inbox("open", 200, true).length, 1);
    assert.equal(hub.store.inbox("open", 200, true)[0].id, open[0].id);
    // One decided: the count falls and the row is rewritten.
    state.decided = { one: "keep" };
    await hub.app("GET", "/v1/harness/changes");
    open = hub.store.inbox("open", 200, true);
    assert.deepEqual(open.map((i) => i.title), ["1 agent-setup change to review"]);
    assert.deepEqual((hub.store.db.prepare("SELECT change_hash, state FROM harness_cards ORDER BY change_hash").all() as any[]).map((r) => [r.change_hash, r.state]), [[H1, "keep"], [H2, "pending"]]);
    // The row can't be answered from the generic route.
    assert.equal((await hub.app("POST", `/v1/inbox/${open[0].id}/answer`, { answer: "Later" })).status, 400);
    assert.equal(hub.store.inbox("open", 200, true).length, 1);
    // A new card opens a fresh row (announced again).
    state.cards = [...state.cards, card("three", H3, null, `- ${TEXT[2]}\n`)];
    await hub.app("GET", "/v1/harness/changes");
    assert.deepEqual(hub.store.inbox("open", 200, true).map((i) => i.title), ["2 agent-setup changes to review"]);
    assert.notEqual(hub.store.inbox("open", 200, true)[0].id, open[0].id);
    // Everything landed (by any route): no row, and the hashes are marked gone.
    state.cards = [];
    await hub.app("GET", "/v1/harness/changes");
    assert.equal(hub.store.inbox("open", 200, true).length, 0);
    assert.deepEqual((hub.store.db.prepare("SELECT DISTINCT state FROM harness_cards").all() as any[]).map((r) => r.state), ["gone"]);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("a card with a bad hash is never stored, and a log card is not counted as waiting", async () => {
  const cards = [card("one", H1, "- a\n", "- b\n"), card("bad", "'); DROP TABLE inbox; --", "- a\n", "- c\n"), card("log", H3, "- a\n", "- d\n", { lane: "log" })];
  const review = await fakeReview((s) => (s.url === "/v1/changes" ? { status: 200, body: { base: "x", cards, decided: {} } } : answerSet()(s)));
  const hub = await startHub(on(review.url));
  try {
    // startHub doesn't expose the harness handle: a request is the same look.
    await hub.app("GET", "/v1/harness/changes");
    assert.deepEqual(hub.store.inbox("open", 200, true).map((i) => i.title), ["1 agent-setup change to review"]); // the log card isn't waiting on him
    assert.deepEqual((hub.store.db.prepare("SELECT change_hash FROM harness_cards ORDER BY change_hash").all() as any[]).map((r) => r.change_hash), [H1, H3]);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("the push for a harness item is a count and nothing else", () => {
  const item = { id: "i1", projectId: "", taskId: null, sessionId: null, group: null, kind: "harness", title: harnessTitle(3), detail: "3", command: null, image: null, options: [], defaultLabel: "Later", status: "open", answer: null, usedDefault: false, createdAt: "", answeredAt: null } as any;
  const p = payloadFor(item, null);
  assert.equal(p.aps.alert.body, "3 agent-setup changes to review");
  assert.equal(p.inboxId, "i1");
  assert.deepEqual(Object.keys(p.aps).sort(), ["alert", "thread-id"]);
  assert.equal(harnessTitle(1), "1 agent-setup change to review");
});

test("no card text is stored in the database or logged", async () => {
  const logged: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, out: process.stdout.write, err: process.stderr.write };
  const grab = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  // The service answers a decision with an error that echoes card text, and a send with a server error doing the same.
  const review = await fakeReview((s) => {
    if (s.url === "/v1/decisions") return { status: 500, body: { error: `could not apply: ${TEXT[0]}` } };
    if (s.url === "/v1/send") return { status: 409, body: { error: TEXT[1] } };
    return answerSet()(s);
  });
  const hub = await startHub(on(review.url));
  console.log = console.error = console.warn = console.info = grab;
  process.stdout.write = ((c: unknown) => (logged.push(String(c)), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: unknown) => (logged.push(String(c)), true)) as typeof process.stderr.write;
  try {
    await hub.app("GET", "/v1/harness/changes");
    await hub.app("GET", "/v1/harness/log");
    await hub.app("GET", "/v1/harness/status");
    await hub.app("POST", "/v1/harness/decisions", { statement: Buffer.from(TEXT[2]).toString("base64"), signature: Buffer.from("sig").toString("base64") });
    await hub.app("POST", "/v1/harness/send", {});
    await hub.app("GET", "/v1/inbox");
  } finally {
    Object.assign(console, { log: saved.log, error: saved.error, warn: saved.warn, info: saved.info });
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
  }
  try {
    const markers = ["KILN-PHRASE-7731", "ATLAS-PHRASE-4402", "ORCHARD-PHRASE-9915", Buffer.from(TEXT[2]).toString("base64"), "Kiln jobs", "Atlas modules"];
    // Every table's every value, then the file's own bytes (the log file and the write-ahead log too).
    hub.store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const tables = (hub.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    let dump = "";
    for (const t of tables) dump += JSON.stringify(hub.store.db.prepare(`SELECT * FROM "${t}"`).all(), (_k, v) => (typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v));
    const files = readdirSync(hub.dir).filter((f) => f.startsWith("hub.sqlite")).map((f) => readFileSync(join(hub.dir, f)).toString("latin1"));
    assert.ok(files.length >= 1 && files[0].length > 0);
    for (const m of markers) {
      assert.ok(!dump.includes(m), `a table holds ${m}`);
      for (const f of files) assert.ok(!f.includes(m), `the database file holds ${m}`);
      for (const l of logged) assert.ok(!l.includes(m), `a log line holds ${m}`);
    }
    // What is kept: hashes, states and times.
    assert.ok(dump.includes(H1) && dump.includes(H2));
    assert.equal(hub.store.inbox("open", 200, true)[0].title, "2 agent-setup changes to review");
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("the inbox migration is idempotent and keeps what was there", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-migrate-"));
  const file = join(dir, "hub.sqlite");
  try {
    // A database as an earlier version made it: the inbox only knows questions and approvals, and needs a project.
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, check_command TEXT, budget_usd REAL, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), model TEXT NOT NULL DEFAULT 'auto');
      INSERT INTO projects (id, name, path) VALUES ('kiln', 'Kiln', '/Users/x/kiln');
      CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), brief TEXT NOT NULL DEFAULT '');
      CREATE TABLE inbox (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), task_id TEXT, session_id TEXT, grp TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('question','approval')), title TEXT NOT NULL CHECK (length(title) > 0), detail TEXT, command TEXT,
        options TEXT NOT NULL CHECK (json_valid(options) AND json_array_length(options) BETWEEN 2 AND 4), default_label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','cancelled')), answer TEXT, used_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), answered_at TEXT, call_tool TEXT, call_hash TEXT,
        waited_on INTEGER NOT NULL DEFAULT 0, asked_by TEXT, seen INTEGER NOT NULL DEFAULT 0, image TEXT,
        CHECK (kind = 'question' OR command IS NOT NULL));
      INSERT INTO inbox (id, project_id, kind, title, options, default_label) VALUES ('q1', 'kiln', 'question', 'Fire at cone 6?', '[{"label":"Yes","text":""},{"label":"No","text":""}]', 'Yes');`);
    old.close();
    for (let start = 0; start < 3; start++) {
      const store = new Store(file); // each start migrates; the second and third find nothing to do
      const rows = store.inbox("all", 200, true);
      assert.deepEqual(rows.filter((r) => r.kind === "question").map((r) => [r.id, r.title, r.projectId]), [["q1", "Fire at cone 6?", "kiln"]]);
      assert.equal(rows.length, start === 0 ? 1 : 2); // the harness row added on the first start survives the next ones
      assert.ok(String((store.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'inbox'").get() as { sql: string }).sql).includes("'harness'"));
      assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('inbox_old','inbox_open','inbox_default_is_an_option')").get()!.n, 2); // the index and the trigger, once each
      if (start === 0) {
        const item = store.addInbox({ projectId: null, kind: "harness", title: harnessTitle(2), options: [{ label: "Review", text: "" }, { label: "Later", text: "" }], defaultLabel: "Later" });
        assert.equal(item.kind, "harness");
        // Only a harness item may have no project; the other kinds still need one, and an approval its command.
        assert.throws(() => store.addInbox({ projectId: null, kind: "question", title: "x", options: [{ label: "A", text: "" }, { label: "B", text: "" }], defaultLabel: "A" }), /constraint/i);
        assert.throws(() => store.addInbox({ projectId: "kiln", kind: "approval", title: "x", options: [{ label: "A", text: "" }, { label: "B", text: "" }], defaultLabel: "A" }), /constraint/i);
      }
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("harness settings in config.json are checked", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-config-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  const write = (v: unknown) => import("node:fs").then((fs) => fs.writeFileSync(join(dir, "config.json"), JSON.stringify(v)));
  return (async () => {
    try {
      await write({ harness: { reviewUrl: "http://127.0.0.1:9" } });
      assert.equal(loadConfig().harness.reviewUrl, "http://127.0.0.1:9");
      assert.equal(loadConfig().harness.pollMinutes, 5);
      assert.deepEqual(loadConfig().harness.jobSources, []);
      await write({ harness: { jobSources: ["kiln-nightly"] } });
      assert.deepEqual(loadConfig().harness.jobSources, ["kiln-nightly"]);
      for (const bad of [{ harness: { reviewUrl: "ftp://x" } }, { harness: { reviewUrl: "http://example.com" } }, { harness: { reviewUrl: 5 } }, { harness: { nope: 1 } }, { harness: [] }, { harness: { pollMinutes: -1 } }, { harness: { jobSources: [3] } }, { harness: { jobSources: "x" } }]) {
        await write(bad);
        assert.throws(() => loadConfig(), /harness/, JSON.stringify(bad));
      }
    } finally {
      if (was === undefined) delete process.env.HECATE_HOME;
      else process.env.HECATE_HOME = was;
      rmSync(dir, { recursive: true, force: true });
    }
  })();
});


test("the old config key still works as a fallback, and reviewUrl wins when both are set", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-config-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  const old = `${LEGACY_REVIEW_NAME}Url`;
  const write = (v: unknown) => writeFileSync(join(dir, "config.json"), JSON.stringify(v));
  try {
    write({ harness: { reviewUrl: "http://127.0.0.1:11" } });
    assert.equal(loadConfig().harness.reviewUrl, "http://127.0.0.1:11");
    write({ harness: { [old]: "http://127.0.0.1:12", pollMinutes: 7 } });
    assert.equal(loadConfig().harness.reviewUrl, "http://127.0.0.1:12");
    assert.equal(loadConfig().harness.pollMinutes, 7);
    assert.equal((loadConfig().harness as unknown as Record<string, unknown>)[old], undefined);
    write({ harness: { [old]: "http://127.0.0.1:12", reviewUrl: "http://127.0.0.1:11" } });
    assert.equal(loadConfig().harness.reviewUrl, "http://127.0.0.1:11");
    write({ harness: { [old]: "ftp://x" } });
    assert.throws(() => loadConfig(), /harness\.reviewUrl/);
  } finally {
    if (was === undefined) delete process.env.HECATE_HOME;
    else process.env.HECATE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plain http is allowed only on this Mac, a private network or a tailnet; https anywhere; no credentials in the address", () => {
  // Addresses are built from parts: the point is the ranges, and no literal here should read as a real host.
  const ip = (...n: number[]) => n.join(".");
  const tail = (name: string) => name + [".ts", "net"].join(".");
  for (const ok of ["http://127.0.0.1:9", "http://localhost:3", "http://[::1]:3", `http://${ip(10, 1, 2, 3)}`, `http://${ip(172, 16, 0, 1)}`, `http://${ip(172, 31, 255, 1)}`, `http://${ip(192, 168, 1, 5)}:80`, `http://${ip(100, 64, 0, 1)}`, `http://${ip(100, 127, 9, 9)}`, `http://${tail("kiln-box.example")}:8460`, "https://review.example.com", "https://203.0.113.9"]) {
    assert.ok(harnessUrlOk(ok), ok);
  }
  for (const bad of ["http://example.com", "http://203.0.113.9", `http://${ip(172, 32, 0, 1)}`, `http://${ip(172, 15, 0, 1)}`, `http://${ip(100, 63, 0, 1)}`, `http://${ip(100, 128, 0, 1)}`, `http://${ip(192, 169, 1, 1)}`, `http://${ip(11, 0, 0, 1)}`, `http://evil${[".ts", "net"].join(".").slice(1)}`, `http://${tail("kiln")}.example.com`, "ftp://127.0.0.1", "https://user:pw@review.example.com", "http://user@127.0.0.1", "127.0.0.1:80", "", "http://"]) {
    assert.ok(!harnessUrlOk(bad), bad);
  }
});

test("a redirect from the service is never followed", async () => {
  const other = await fakeReview(() => ({ status: 200, body: CHANGES }));
  const review = await fakeReview(() => ({ status: 200, body: {} }));
  // A service that answers every request with a redirect to somewhere else.
  const redirecting = createServer((_req, res) => (res.writeHead(307, { location: other.url + "/v1/changes" }), res.end()));
  await new Promise<void>((r) => redirecting.listen(0, "127.0.0.1", r));
  const hub = await startHub(on(`http://127.0.0.1:${(redirecting.address() as { port: number }).port}`));
  try {
    for (const [m, p] of [["GET", "/v1/harness/changes"], ["POST", "/v1/harness/decisions"], ["POST", "/v1/harness/send"]]) {
      const r = await hub.app(m, p, m === "POST" ? { statement: "c3Q=", signature: "c2ln" } : undefined);
      assert.equal(r.status, 502, p);
    }
    assert.equal(other.seen.length, 0);
  } finally {
    await hub.stop();
    await new Promise<void>((r) => (redirecting.closeAllConnections(), redirecting.close(() => r())));
    await other.close();
    await review.close();
  }
});

test("an answer over the read cap is a 502, not read into memory", async () => {
  const review = await fakeReview(() => ({ status: 200, body: JSON.stringify({ filler: "x".repeat(4_200_000) }) }));
  const hub = await startHub(on(review.url));
  try {
    const r = await hub.app("GET", "/v1/harness/changes");
    assert.equal(r.status, 502);
    assert.match(r.body.error, /more than the hub will read/);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("the service's own host guard (403 forbidden) is a 502 and never settles a queued decision; a signature 403 passes as 403", async () => {
  let reply: { status: number; body: unknown } = { status: 403, body: { error: "forbidden" } };
  const review = await fakeReview((s) => (s.url === "/v1/decisions" || s.url === "/v1/send" ? reply : answerSet()(s)));
  const hub = await startHub(on(review.url));
  try {
    const decision = { statement: "c3Q=", signature: "c2ln" };
    for (const [p, b] of [["/v1/harness/decisions", decision], ["/v1/harness/send", {}]] as const) {
      const r = await hub.app("POST", p, b);
      assert.equal(r.status, 502, p);
      assert.match(r.body.error, /host or origin/);
    }
    reply = { status: 403, body: { error: "bad signature: these bytes weren't signed by the device they name" } };
    assert.equal((await hub.app("POST", "/v1/harness/decisions", decision)).status, 403);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("a decision over the service's 64 KB body limit is refused with a plain 400 and never relayed", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url));
  try {
    const big = await hub.app("POST", "/v1/harness/decisions", { statement: "A".repeat(70_000), signature: "c2ln" });
    assert.equal(big.status, 400);
    assert.match(big.body.error, /64 KB/);
    assert.equal((await hub.app("POST", "/v1/harness/decisions", { statement: "A".repeat(60_000), signature: "c2ln" })).status, 200);
    assert.equal(review.seen.filter((s) => s.url === "/v1/decisions").length, 1);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("harness.jobSources from config.json is served with the status, the rest of it untouched", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url, { jobSources: ["kiln-nightly", "atlas-weekly"] }));
  try {
    const r = await hub.app("GET", "/v1/harness/status");
    assert.deepEqual(r.body, { kept_waiting: 1, next_batch: "Friday", sending: false, jobs: [], hecateJobSources: ["kiln-nightly", "atlas-weekly"] });
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("the harness row reaches only an app that asks for it, and never the runner or the counts the orchestrator reads", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url));
  try {
    await hub.app("GET", "/v1/harness/changes");
    assert.equal(hub.store.inbox("open").length, 0); // what the hub itself counts (board, orchestrator backlog and waiting) leaves it out
    assert.equal(hub.store.inbox("open", 200, true).length, 1);
    assert.deepEqual((await hub.app("GET", "/v1/inbox")).body, []);
    assert.deepEqual((await hub.app("GET", "/v1/inbox?status=all")).body, []);
    assert.deepEqual((await hub.runner("GET", "/v1/inbox?harness=1")).body, []);
    const listed = (await hub.app("GET", "/v1/inbox?harness=1")).body;
    assert.deepEqual(listed.map((i: any) => [i.kind, i.title]), [["harness", "2 agent-setup changes to review"]]);
    assert.equal((await hub.app("GET", "/v1/inbox?harness=1&status=all")).body.length, 1);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("with its own look on, the hub reads the service at start and the inbox is right without an app", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url, { pollMinutes: 5 }));
  try {
    const { until } = await import("./helpers.ts");
    await until(() => hub.store.inbox("open", 200, true).length === 1);
    assert.equal(hub.store.inbox("open", 200, true)[0].title, "2 agent-setup changes to review");
  } finally {
    await hub.stop();
    await review.close();
  }
});

/** An older database with the inbox as another change left it: a snoozed_until column with values, an index and a trigger of its own. */
function oldInbox(file: string, extra: string) {
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL, check_command TEXT, budget_usd REAL, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), model TEXT NOT NULL DEFAULT 'auto');
    INSERT INTO projects (id, name, path) VALUES ('kiln', 'Kiln', '/Users/x/kiln');
    CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), brief TEXT NOT NULL DEFAULT '');
    CREATE TABLE inbox (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), task_id TEXT, session_id TEXT, grp TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('question','approval')), title TEXT NOT NULL CHECK (length(title) > 0), detail TEXT, command TEXT,
      options TEXT NOT NULL CHECK (json_valid(options) AND json_array_length(options) BETWEEN 2 AND 4), default_label TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','cancelled')), answer TEXT, used_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), answered_at TEXT, call_tool TEXT, call_hash TEXT,
      waited_on INTEGER NOT NULL DEFAULT 0, asked_by TEXT, seen INTEGER NOT NULL DEFAULT 0, image TEXT${extra},
      CHECK (kind = 'question' OR command IS NOT NULL));
    CREATE INDEX inbox_by_project ON inbox(project_id, status);
    CREATE TRIGGER inbox_title_trimmed BEFORE INSERT ON inbox WHEN NEW.title != trim(NEW.title) BEGIN SELECT RAISE(ABORT, 'title must be trimmed'); END;
    INSERT INTO inbox (id, project_id, kind, title, options, default_label${extra ? ", snoozed_until" : ""}) VALUES ('q1', 'kiln', 'question', 'Fire at cone 6?', '[{"label":"Yes","text":""},{"label":"No","text":""}]', 'Yes'${extra ? ", '2026-12-24T09:00:00.000Z'" : ""});
    INSERT INTO inbox (id, project_id, kind, title, options, default_label${extra ? ", snoozed_until" : ""}) VALUES ('q2', 'kiln', 'question', 'Glaze first?', '[{"label":"Yes","text":""},{"label":"No","text":""}]', 'No'${extra ? ", NULL" : ""});`);
  return old;
}

test("the inbox rebuild keeps every column another change added (snoozed_until, with its values), and the indexes and triggers", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-migrate-"));
  const file = join(dir, "hub.sqlite");
  try {
    oldInbox(file, ", snoozed_until TEXT").close();
    for (let start = 0; start < 2; start++) {
      const store = new Store(file);
      const rows = store.db.prepare("SELECT id, snoozed_until FROM inbox WHERE kind = 'question' ORDER BY id").all() as any[];
      assert.deepEqual(rows.map((r) => [r.id, r.snoozed_until]), [["q1", "2026-12-24T09:00:00.000Z"], ["q2", null]]);
      assert.ok(String((store.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'inbox'").get() as { sql: string }).sql).includes("'harness'"));
      const names = (store.db.prepare("SELECT name FROM sqlite_master WHERE tbl_name = 'inbox' AND type IN ('index','trigger') ORDER BY name").all() as any[]).map((r) => r.name);
      assert.ok(["inbox_by_project", "inbox_title_trimmed", "inbox_open", "inbox_default_is_an_option"].every((n) => names.includes(n)), names.join());
      assert.throws(() => store.db.prepare("INSERT INTO inbox (id, project_id, kind, title, options, default_label) VALUES ('t', 'kiln', 'question', ' x ', '[{\"label\":\"A\"},{\"label\":\"B\"}]', 'A')").run(), /trimmed/);
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a database that already breaks foreign keys is left as it is, with a clear log line, and still starts", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-migrate-"));
  const file = join(dir, "hub.sqlite");
  const logged: string[] = [];
  const was = console.error;
  try {
    const old = oldInbox(file, "");
    old.exec("PRAGMA foreign_keys = OFF; INSERT INTO inbox (id, project_id, kind, title, options, default_label) VALUES ('orphan', 'gone', 'question', 'Lost', '[{\"label\":\"A\",\"text\":\"\"},{\"label\":\"B\",\"text\":\"\"}]', 'A');");
    old.close();
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    const store = new Store(file);
    console.error = was;
    assert.ok(logged.some((l) => /inbox was not widened.*foreign keys/.test(l)), logged.join("|"));
    assert.equal(store.inbox("all", 200, true).length, 3);
    assert.ok(!String((store.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'inbox'").get() as { sql: string }).sql).includes("'harness'"));
    store.close();
  } finally {
    console.error = was;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("waitingCount (what the orchestrator reads) leaves the harness row out", async () => {
  const review = await fakeReview(answerSet());
  const hub = await startHub(on(review.url));
  try {
    await hub.app("GET", "/v1/harness/changes");
    assert.equal(hub.store.inbox("open", 200, true).length, 1);
    assert.equal(hub.store.waitingCount(), 0);
  } finally {
    await hub.stop();
    await review.close();
  }
});

test("when the inbox couldn't be widened, the harness routes still pass cards through, with one log line, not a 500", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-trouble-"));
  const review = await fakeReview(answerSet());
  const logged: string[] = [];
  const was = console.error;
  try {
    const old = oldInbox(join(dir, "hub.sqlite"), "");
    old.exec("PRAGMA foreign_keys = OFF; INSERT INTO inbox (id, project_id, kind, title, options, default_label) VALUES ('orphan', 'gone', 'question', 'Lost', '[{\"label\":\"A\",\"text\":\"\"},{\"label\":\"B\",\"text\":\"\"}]', 'A');");
    old.close();
    console.error = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    const store = new Store(join(dir, "hub.sqlite"));
    const { createHub } = await import("../src/hub/server.ts");
    const { DEFAULTS } = await import("../src/hub/config.ts");
    const hub = createHub({ store, config: { ...DEFAULTS, ...on(review.url) }, auth: (t) => (t === "tok" ? "app" : null) });
    await new Promise<void>((r) => hub.server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(hub.server.address() as { port: number }).port}/v1/harness/changes`;
    for (let i = 0; i < 2; i++) {
      const res = await fetch(url, { headers: { authorization: "Bearer tok" } });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as any).cards.length, 2);
    }
    await hub.close();
    store.close();
    assert.equal(logged.filter((l) => /inbox row could not be kept/.test(l)).length, 1, logged.join("|"));
  } finally {
    console.error = was;
    await review.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
