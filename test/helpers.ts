import { execFileSync } from "node:child_process";
import { settleAutoShips } from "../src/hub/ship.ts";

/** The commit a stand-in task "made": the folder's HEAD when it is a git repo (the Ship warning reads it), else a stand-in id. */
export function taskCommit(path: string): string {
  try {
    return execFileSync("git", ["-C", path, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "abcdef1234567";
  }
}
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Store } from "../src/hub/db.ts";
import { createHub, type HubOptions } from "../src/hub/server.ts";
import { DEFAULTS, type Auth, type Config, type Role } from "../src/hub/config.ts";

// Tests never read his own Claude Code setup or MCP servers: empty stand-ins, unless a test points at its own.
const standIn = mkdtempSync(join(tmpdir(), "hecate-claude-"));
process.env.HECATE_CLAUDE_SOURCE ??= join(standIn, "claude");
process.env.HECATE_CLAUDE_JSON ??= join(standIn, "claude.json");
process.env.HECATE_USER_HOME ||= join(standIn, "home"); // never his real home folder
process.on("exit", () => rmSync(standIn, { recursive: true, force: true }));

export const APP = "app-token-for-tests";
export const RUNNER = "runner-token-for-tests";
export const ORCH = "orchestrator-token-for-tests";
/** Prefix of a project orchestrator's test token: the rest is the project it is limited to. */
export const SCOPED = "project-orchestrator-token-for-tests:";

export async function startHub(config: Partial<Config> = {}, hubOptions: Omit<Partial<HubOptions>, "store" | "config" | "auth"> = {}, reuseDir?: string) {
  // reuseDir: start again on a database a stopped hub left there (the folder is then kept on stop).
  const dir = reuseDir ?? mkdtempSync(join(tmpdir(), "hecate-test-"));
  const store = new Store(join(dir, "hub.sqlite"));
  const cfg = { ...DEFAULTS, ...config };
  const auth = (t: string | undefined): Role | Auth | null =>
    t === APP ? "app" : t === RUNNER ? "runner" : t === ORCH ? "orchestrator" : t?.startsWith(SCOPED) ? { role: "orchestrator", scope: t.slice(SCOPED.length) } : null;
  const hub = createHub({ store, config: cfg, auth, ...hubOptions });
  await new Promise<void>((r) => hub.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    // Auto-ships start after the reply that causes them: a test sees them done, as it did when the reply waited.
    await settleAutoShips();
    const res = await fetch(url + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const out = { status: res.status, body: (await res.json()) as any };
    await settleAutoShips();
    return out;
  };
  return {
    dir,
    store,
    url,
    routes: hub.routes,
    /** The hub's 30 s tick, run by hand at a time of the test's choosing. */
    tick: (now?: Date) => hub.tick(now),
    /** What the hub holds for live replies (streams, their text, the ids it remembers as gone). */
    liveHeld: hub.liveHeld,
    config: cfg,
    app: (m: string, p: string, b?: unknown) => call(APP, m, p, b),
    runner: (m: string, p: string, b?: unknown) => call(RUNNER, m, p, b),
    orch: (m: string, p: string, b?: unknown) => call(ORCH, m, p, b),
    /** A project chat's orchestrator: the hub limits this token to the one project. */
    orchOf: (project: string) => (m: string, p: string, b?: unknown) => call(SCOPED + project, m, p, b),
    anon: (m: string, p: string, b?: unknown) => call(null, m, p, b),
    async stop() {
      await hub.close();
      store.close();
      if (!reuseDir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function until<T>(fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 20_000, every = 100): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, every));
  }
}

/** One frame read off the hub's event stream: `event:` (or "message" for a plain `data:` line) and its parsed data. */
export interface StreamFrame {
  event: string;
  data: any;
}

/**
 * Opens the hub's event stream as a client would (`query` is e.g. "?live=alpha") and collects every frame it sends.
 * `close()` ends it.
 */
export async function listen(url: string, token: string | null, query = "") {
  const ac = new AbortController();
  const res = await fetch(`${url}/v1/stream${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: ac.signal });
  const frames: StreamFrame[] = [];
  let buf = "";
  const reading = (async () => {
    if (!res.body || res.status !== 200) return;
    try {
      for await (const chunk of res.body) {
        buf += Buffer.from(chunk as Uint8Array).toString("utf8");
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (data !== undefined) frames.push({ event: /^event: (.+)$/m.exec(block)?.[1] ?? "message", data: JSON.parse(data) });
        }
      }
    } catch {
      // closed
    }
  })();
  return {
    status: res.status,
    frames,
    live: () => frames.filter((f) => f.event === "live").map((f) => f.data),
    close: async () => {
      ac.abort();
      await reading;
    },
  };
}

/** Waits a moment for anything still on its way (to show that nothing came). */
export const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

/** A PNG header with a real IHDR (width x height) followed by filler: what the hub's picture checks read. */
export const pngOf = (width = 1, height = 1, extra = 0) => {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "latin1");
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, Buffer.alloc(extra)]);
};
