// What workers know of his setup. His rules and skills (src/runner/setup-sync.ts copies them; here, whether that is
// on and what the runner last copied). His connected tools: the MCP servers in his Claude Code user config, listed by
// name and kind only, since a definition's command line, environment, headers or URL can hold a secret. Each project
// gets none of them unless he switches one on for it, as "ask" (every call comes to his inbox) or "allow".
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { HttpError, type Store } from "./db.ts";
import type { Config, Role } from "./config.ts";
import { claudeSource, previewOwnerSetup } from "../runner/setup-sync.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

export type ToolMode = "ask" | "allow";
export interface ToolChoice {
  name: string;
  mode: ToolMode;
}
/** A server as the app sees it: never its definition. */
export interface ToolInfo {
  name: string;
  type: "stdio" | "http" | "sse";
}

/**
 * Names Claude Code uses as they are in tool names (mcp__<name>__<tool>); others are not offered. No "__" in a name,
 * and no "_" at either end, so a server "a__b" or "a_" can never pass for server "a"'s tool.
 */
const NAME = /^(?!_)(?!.*_$)(?!.*__)[A-Za-z0-9_-]{1,64}$/;
const MAX_TOOLS = 50;

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

/** His Claude Code user config (HECATE_CLAUDE_JSON for tests). */
export function claudeJson(): string {
  return process.env.HECATE_CLAUDE_JSON ?? join(homedir(), ".claude.json");
}

/** The user-scope servers' definitions, by name; empty when the file is missing or unreadable. */
function servers(file: string): Record<string, Record<string, unknown>> {
  try {
    const all = JSON.parse(readFileSync(file, "utf8"))?.mcpServers;
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

function kind(def: unknown): ToolInfo["type"] | null {
  if (!def || typeof def !== "object") return null;
  const d = def as Record<string, unknown>;
  if ((d.type === undefined || d.type === "stdio") && typeof d.command === "string") return "stdio";
  if ((d.type === "http" || d.type === "sse") && typeof d.url === "string") return d.type;
  return null;
}

/** His servers by name and kind only. */
export function listTools(file = claudeJson()): ToolInfo[] {
  return Object.entries(servers(file))
    .flatMap(([name, def]) => {
      const type = kind(def);
      return NAME.test(name) && type ? [{ name, type }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * For a worker session: the full definitions of exactly the servers switched on, read from his config now (a
 * server he has since removed is left out), and the ones in "allow" mode.
 */
export function mcpFor(enabled: ToolChoice[], file = claudeJson()): { servers: Record<string, McpServerConfig>; allow: string[] } {
  const defs = servers(file);
  const out: Record<string, McpServerConfig> = {};
  const allow: string[] = [];
  for (const t of enabled) {
    if (!NAME.test(t.name) || !Object.hasOwn(defs, t.name) || !kind(defs[t.name])) continue;
    out[t.name] = withoutCredential(defs[t.name]);
    if (t.mode === "allow") allow.push(t.name);
  }
  return { servers: out, allow };
}

/** The credentials a session runs with, which Claude Code would hand on to a server it starts. */
const SESSION_SECRETS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * A stdio server started through `env -u`, so it doesn't inherit Hecate's API key or plan token: Claude Code starts
 * it with the session's environment plus its own `env`, and has no way to leave variables out. A value his own
 * definition sets is kept.
 */
export function withoutCredential(def: Record<string, unknown>): McpServerConfig {
  if (kind(def) !== "stdio") return def as McpServerConfig;
  const own = def.env && typeof def.env === "object" ? (def.env as Record<string, string>) : {};
  const unset = SESSION_SECRETS.filter((k) => !Object.hasOwn(own, k)).flatMap((k) => ["-u", k]);
  const args = Array.isArray(def.args) ? (def.args as string[]) : [];
  return { ...def, command: "/usr/bin/env", args: [...unset, def.command as string, ...args] } as McpServerConfig;
}

export function projectTools(store: Store, projectId: string): ToolChoice[] {
  try {
    const v = JSON.parse(store.setting(`tools:${projectId}`) ?? "[]");
    return Array.isArray(v) ? v.filter((t) => typeof t?.name === "string" && (t.mode === "ask" || t.mode === "allow")) : [];
  } catch {
    return [];
  }
}

/** Whether workers load his setup: his choice in the app, else the config's. */
export function ownerSetupOn(store: Store, config: Config): boolean {
  const v = store.setting("ownerSetup");
  return v === null ? config.ownerSetup === true : v === "true";
}

/** His setup as the runner last copied it, for GET /v1/setup. */
export function ownerSetupView(store: Store, config: Config): { ownerSetup: boolean; skills: string[]; rules: number; claudeMd: boolean; skipped: { path: string; reason: string }[]; syncedAt: string | null } {
  const s = JSON.parse(store.setting("ownerSetupSynced") ?? "null") as { skills?: string[]; rules?: number; claudeMd?: boolean; skipped?: { path: string; reason: string }[]; syncedAt?: string } | null;
  return { ownerSetup: ownerSetupOn(store, config), skills: s?.skills ?? [], rules: s?.rules ?? 0, claudeMd: s?.claudeMd ?? false, skipped: s?.skipped ?? [], syncedAt: s?.syncedAt ?? null };
}

export function toolRoutes(route: RouteFn, store: Store, config: Config): void {
  route("PUT", "/v1/setup", ["app"], (_r, b) => {
    if (typeof b.ownerSetup !== "boolean") fail(400, "ownerSetup must be true or false");
    store.setSetting("ownerSetup", String(b.ownerSetup));
    return ownerSetupView(store, config);
  });
  // What would be copied from his Claude Code setup, and what would be left out: a dry run, for before he turns it on.
  route("GET", "/v1/setup/preview", ["app"], () => previewOwnerSetup(claudeSource()));
  // What the runner copied, as names and counts.
  route("PUT", "/v1/runner/setup", ["runner"], (_r, b) => {
    const skills = Array.isArray(b.skills) ? b.skills.filter((s: unknown): s is string => typeof s === "string").slice(0, 500).map((s: string) => s.slice(0, 100)) : [];
    const rules = Number.isInteger(b.rules) && b.rules >= 0 ? b.rules : 0;
    // What was left out, by path and why only.
    const skipped = Array.isArray(b.skipped)
      ? b.skipped
          .filter((s: any) => typeof s?.path === "string" && typeof s?.reason === "string")
          .slice(0, 200)
          .map((s: { path: string; reason: string }) => ({ path: s.path.slice(0, 300), reason: s.reason.slice(0, 100) }))
      : [];
    const syncedAt = typeof b.syncedAt === "string" && !Number.isNaN(Date.parse(b.syncedAt)) ? new Date(b.syncedAt).toISOString() : new Date().toISOString();
    store.setSetting("ownerSetupSynced", JSON.stringify({ skills, rules, claudeMd: b.claudeMd === true, skipped, syncedAt }));
    return { ok: true };
  });

  route("GET", "/v1/tools", ["app", "runner"], () => ({ tools: listTools() }));
  const project = (id: string) => store.project(id) ?? fail(404, "no such project");
  const view = (projectId: string) => {
    const known = new Map(listTools().map((t) => [t.name, t]));
    return { tools: projectTools(store, projectId).map((t) => ({ ...t, available: known.has(t.name), type: known.get(t.name)?.type ?? null })) };
  };
  route("GET", "/v1/projects/:id/tools", ["app", "runner"], (_r, _b, p) => view(project(p.id).id));
  route("PUT", "/v1/projects/:id/tools", ["app"], (_r, b, p) => {
    const { id } = project(p.id);
    if (!Array.isArray(b.tools) || b.tools.length > MAX_TOOLS) fail(400, `tools must be a list of up to ${MAX_TOOLS} {name, mode}`);
    const known = new Set(listTools().map((t) => t.name));
    const seen = new Set<string>();
    const tools: ToolChoice[] = b.tools.map((t: any) => {
      if (typeof t?.name !== "string" || !NAME.test(t.name)) fail(400, "each tool needs the name of one of his MCP servers");
      if (t.mode !== "ask" && t.mode !== "allow") fail(400, `${t.name}: mode must be ask or allow`);
      if (!known.has(t.name)) fail(400, `${t.name}: no such MCP server in his Claude Code config`);
      if (seen.has(t.name)) fail(400, `${t.name} is listed twice`);
      seen.add(t.name);
      return { name: t.name, mode: t.mode };
    });
    store.setSetting(`tools:${id}`, JSON.stringify(tools));
    return view(id);
  });
}
