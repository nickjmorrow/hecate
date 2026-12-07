import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Store } from "../src/hub/db.ts";
import { createHub } from "../src/hub/server.ts";
import { DEFAULTS, type Config, type Role } from "../src/hub/config.ts";

// Tests never read his own Claude Code setup or MCP servers: empty stand-ins, unless a test points at its own.
const standIn = mkdtempSync(join(tmpdir(), "hecate-claude-"));
process.env.HECATE_CLAUDE_SOURCE ??= join(standIn, "claude");
process.env.HECATE_CLAUDE_JSON ??= join(standIn, "claude.json");
process.on("exit", () => rmSync(standIn, { recursive: true, force: true }));

export const APP = "app-token-for-tests";
export const RUNNER = "runner-token-for-tests";
export const ORCH = "orchestrator-token-for-tests";

export async function startHub(config: Partial<Config> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hecate-test-"));
  const store = new Store(join(dir, "hub.sqlite"));
  const cfg = { ...DEFAULTS, ...config };
  const auth = (t: string | undefined): Role | null => (t === APP ? "app" : t === RUNNER ? "runner" : t === ORCH ? "orchestrator" : null);
  const hub = createHub({ store, config: cfg, auth });
  await new Promise<void>((r) => hub.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    const res = await fetch(url + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return {
    dir,
    store,
    url,
    config: cfg,
    app: (m: string, p: string, b?: unknown) => call(APP, m, p, b),
    runner: (m: string, p: string, b?: unknown) => call(RUNNER, m, p, b),
    orch: (m: string, p: string, b?: unknown) => call(ORCH, m, p, b),
    anon: (m: string, p: string, b?: unknown) => call(null, m, p, b),
    async stop() {
      await hub.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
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
