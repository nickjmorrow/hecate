// His connected tools: his MCP servers listed by name and kind only, switched on per project from his devices, and a
// worker given exactly those, with every call of an "ask" server put to him.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listTools, mcpFor, withoutCredential } from "../src/hub/tools.ts";
import { execFileSync } from "node:child_process";
import { classify } from "../src/runner/guard.ts";
import { startHub } from "./helpers.ts";

/** A stand-in ~/.claude.json: user-scope servers with secrets in their definitions, and a project's own server. */
function claudeJson() {
  const dir = mkdtempSync(join(tmpdir(), "hecate-tools-"));
  const file = join(dir, "claude.json");
  writeFileSync(
    file,
    JSON.stringify({
      mcpServers: {
        kiln: { command: "/opt/kiln/bin/kiln-mcp", args: ["--token", "SECRET-ARG"], env: { KILN_KEY: "SECRET-ENV" } },
        atlas: { type: "http", url: "https://atlas.example.com/mcp?key=SECRET-URL", headers: { Authorization: "Bearer SECRET-HEADER" } },
        orchard: { type: "sse", url: "https://orchard.example.com/sse" },
        "bad name": { command: "x" },
        // Never a server: "__" separates a server from its tool, so a__b could pass as server a's tool b.
        a__b: { command: "spoof" },
        // Nor one with "_" at either end: "a_" plus tool "b" reads as mcp__a___b.
        a_: { command: "spoof" },
        _a: { command: "spoof" },
        broken: { type: "http" },
      },
      projects: { "/somewhere": { mcpServers: { local: { command: "project-only" } } } },
    }),
  );
  return { file, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("his MCP servers are listed by name and kind, never with a command, args, env, headers or URL", async () => {
  const c = claudeJson();
  const was = process.env.HECATE_CLAUDE_JSON;
  process.env.HECATE_CLAUDE_JSON = c.file;
  const h = await startHub();
  try {
    assert.deepEqual(listTools(c.file), [
      { name: "atlas", type: "http" },
      { name: "kiln", type: "stdio" },
      { name: "orchard", type: "sse" },
    ]);
    for (const who of [h.app, h.runner]) {
      const r = await who("GET", "/v1/tools");
      assert.equal(r.status, 200);
      const text = JSON.stringify(r.body);
      assert.doesNotMatch(text, /SECRET|command|args|env|url|headers|kiln-mcp|example\.com|project-only/i);
      assert.deepEqual(r.body.tools.map((t: any) => Object.keys(t).sort()), [["name", "type"], ["name", "type"], ["name", "type"]]);
    }
    assert.equal((await h.orch("GET", "/v1/tools")).status, 403);
    assert.deepEqual(listTools(join(c.file, "missing")), [], "no config: no tools");
  } finally {
    await h.stop();
    process.env.HECATE_CLAUDE_JSON = was;
    c.done();
  }
});

test("a project's tools: none by default, set only from his devices, checked, and shown with whether each is still there", async () => {
  const c = claudeJson();
  const was = process.env.HECATE_CLAUDE_JSON;
  process.env.HECATE_CLAUDE_JSON = c.file;
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: "/tmp/kiln" });
    assert.deepEqual((await h.runner("GET", "/v1/projects/kiln/tools")).body, { tools: [] });
    const body = { tools: [{ name: "kiln", mode: "ask" }, { name: "atlas", mode: "allow" }] };
    assert.equal((await h.runner("PUT", "/v1/projects/kiln/tools", body)).status, 403);
    assert.equal((await h.orch("PUT", "/v1/projects/kiln/tools", body)).status, 403);
    for (const bad of [
      { tools: "kiln" },
      { tools: [{ name: "kiln", mode: "always" }] },
      { tools: [{ name: "nope", mode: "ask" }] },
      { tools: [{ name: "kiln", mode: "ask" }, { name: "kiln", mode: "allow" }] },
      { tools: [{ name: "../kiln", mode: "ask" }] },
    ]) assert.equal((await h.app("PUT", "/v1/projects/kiln/tools", bad)).status, 400, JSON.stringify(bad));
    assert.equal((await h.app("PUT", "/v1/projects/nope/tools", body)).status, 404);
    const set = await h.app("PUT", "/v1/projects/kiln/tools", body);
    assert.equal(set.status, 200);
    assert.deepEqual(set.body.tools, [
      { name: "kiln", mode: "ask", available: true, type: "stdio" },
      { name: "atlas", mode: "allow", available: true, type: "http" },
    ]);
    // He removes a server from Claude Code: the project still lists it, as gone.
    writeFileSync(c.file, JSON.stringify({ mcpServers: { atlas: { type: "http", url: "https://atlas.example.com/mcp" } } }));
    const now = (await h.app("GET", "/v1/projects/kiln/tools")).body.tools;
    assert.deepEqual(now.map((t: any) => [t.name, t.available]), [["kiln", false], ["atlas", true]]);
    assert.doesNotMatch(JSON.stringify(now), /example\.com/);
  } finally {
    await h.stop();
    process.env.HECATE_CLAUDE_JSON = was;
    c.done();
  }
});

test("a worker gets the full definitions of exactly the servers switched on, read from his config as it starts", () => {
  const c = claudeJson();
  try {
    const m = mcpFor([{ name: "kiln", mode: "ask" }, { name: "atlas", mode: "allow" }, { name: "gone", mode: "allow" }], c.file);
    assert.deepEqual(Object.keys(m.servers).sort(), ["atlas", "kiln"]);
    // Started through env -u, so it never inherits the session's API key or plan token.
    assert.deepEqual(m.servers.kiln, {
      command: "/usr/bin/env",
      args: ["-u", "ANTHROPIC_API_KEY", "-u", "ANTHROPIC_AUTH_TOKEN", "-u", "CLAUDE_CODE_OAUTH_TOKEN", "/opt/kiln/bin/kiln-mcp", "--token", "SECRET-ARG"],
      env: { KILN_KEY: "SECRET-ENV" },
    });
    assert.equal((m.servers.atlas as any).command, undefined, "an http server is not started here");
    assert.deepEqual(mcpFor([{ name: "a__b", mode: "allow" }], c.file), { servers: {}, allow: [] }, "a name with __ is never a server");
    assert.deepEqual(m.allow, ["atlas"]);
    assert.deepEqual(mcpFor([], c.file), { servers: {}, allow: [] });
  } finally {
    c.done();
  }
});

test("a call to an ask-mode server (or any server not set to allow) goes to his inbox; an allow-mode server's runs", () => {
  const ctx = { projectPath: "/tmp/kiln", hecateHome: "/tmp/hecate-home", hubPort: 8803, home: "/tmp/home", allowedMcp: ["atlas"] };
  assert.equal(classify("mcp__kiln__fire", {}, ctx).action, "approve");
  assert.equal(classify("mcp__atlas__map", {}, ctx).action, "pass");
  assert.equal(classify("mcp__atlas2__map", {}, ctx).action, "approve", "a prefix of an allowed name is not allowed");
  assert.equal(classify("mcp__other__x", {}, { ...ctx, allowedMcp: undefined }).action, "approve");
  assert.match(classify("mcp__kiln__fire", {}, ctx).reason, /connected tools/);
  // The server is the part before the first "__", matched exactly: a__b is never a server name (refused when listed
  // or set), so mcp__a__b__x is server a's tool b__x, and an allowed "a" never lets a server called "a_" or "ab" through.
  const a = { ...ctx, allowedMcp: ["a"] };
  assert.equal(classify("mcp__a__x", {}, a).action, "pass");
  assert.equal(classify("mcp__a_b__x", {}, a).action, "approve");
  assert.equal(classify("mcp__ab__x", {}, a).action, "approve");
  assert.equal(classify("mcp__a", {}, a).action, "approve", "no tool part");
  assert.equal(classify("mcp__a___b", {}, a).action, "approve", "server a_'s tool b, not a's");
  assert.equal(classify("mcp__b__x", {}, { ...ctx, allowedMcp: ["a__b"] }).action, "approve");
});

test("a name with __, or _ at either end, is never listed or switched on", async () => {
  const c = claudeJson();
  const was = process.env.HECATE_CLAUDE_JSON;
  process.env.HECATE_CLAUDE_JSON = c.file;
  const h = await startHub();
  try {
    const odd = (n: string) => n.includes("__") || n.startsWith("_") || n.endsWith("_");
    assert.ok(!listTools(c.file).some((t) => odd(t.name)));
    assert.ok(!(await h.app("GET", "/v1/tools")).body.tools.some((t: any) => odd(t.name)));
    assert.deepEqual(mcpFor([{ name: "a_", mode: "allow" }], c.file), { servers: {}, allow: [] });
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: "/tmp/kiln" });
    assert.equal((await h.app("PUT", "/v1/projects/kiln/tools", { tools: [{ name: "a__b", mode: "allow" }] })).status, 400);
    for (const name of ["a_", "_a"]) assert.equal((await h.app("PUT", "/v1/projects/kiln/tools", { tools: [{ name, mode: "allow" }] })).status, 400, name);
  } finally {
    await h.stop();
    process.env.HECATE_CLAUDE_JSON = was;
    c.done();
  }
});

test("a stdio server started by a worker sees none of the session's credentials, only its own env", () => {
  const dir = mkdtempSync(join(tmpdir(), "hecate-mcpenv-"));
  try {
    // Stands in for the server: prints the names of what it was started with.
    const probe = join(dir, "probe.sh");
    writeFileSync(probe, "#!/bin/sh\nenv | cut -d= -f1 | sort > \"$1\"\n");
    chmodSync(probe, 0o755);
    const out = join(dir, "env.txt");
    const def = withoutCredential({ command: probe, args: [out], env: { KILN_KEY: "k" } }) as { command: string; args: string[]; env: Record<string, string> };
    // As Claude Code starts it: the session's environment plus the server's own env.
    execFileSync(def.command, def.args, { env: { PATH: "/usr/bin:/bin", ANTHROPIC_API_KEY: "sk-stand-in", CLAUDE_CODE_OAUTH_TOKEN: "plan-stand-in", ANTHROPIC_AUTH_TOKEN: "x", ...def.env } });
    const names = readFileSync(out, "utf8").split("\n");
    assert.ok(names.includes("KILN_KEY"));
    for (const k of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"]) assert.ok(!names.includes(k), k);
    // A credential his own definition sets on purpose is his to pass.
    assert.ok(!(withoutCredential({ command: "x", env: { ANTHROPIC_API_KEY: "his" } }) as any).args.includes("ANTHROPIC_API_KEY"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
