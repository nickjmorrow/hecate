// His connected tools: his MCP servers listed by name and kind only, switched on per project from his devices, and a
// worker given exactly those, with every call of an "ask" server put to him.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listTools, mcpFor } from "../src/hub/tools.ts";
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
    assert.deepEqual(m.servers.kiln, { command: "/opt/kiln/bin/kiln-mcp", args: ["--token", "SECRET-ARG"], env: { KILN_KEY: "SECRET-ENV" } });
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
});
