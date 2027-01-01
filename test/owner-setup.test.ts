// His Claude Code setup for workers: what is copied from a stand-in ~/.claude (and what never is), the copies kept in
// step, the switch, and the settings a session is started with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { MANIFEST, syncOwnerSetup } from "../src/runner/setup-sync.ts";
import { HISTORY } from "../src/runner/owner-passages.ts";
import { sessionScope } from "../src/runner/session.ts";
import { startHub } from "./helpers.ts";

function files(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), base) : [relative(base, join(dir, e.name))])).sort();
}

/** A stand-in ~/.claude with his setup, Claude Code's own files beside it, and the things that must never be copied. */
function standIn() {
  const base = mkdtempSync(join(tmpdir(), "hecate-owner-"));
  const src = join(base, "claude");
  const elsewhere = join(base, "elsewhere");
  const dest = join(base, "worker-config");
  for (const d of [src, elsewhere, join(src, "rules", "kiln"), join(src, "skills", "atlas", "references"), join(src, "hooks"), join(src, "projects", "-x")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(src, "CLAUDE.md"), ["# Rules for Orchard", "@~/.claude/context.md", "Also @notes/style.md and see `@~/.claude/settings.json`.", "@~/.claude/settings.json", "@../elsewhere/outside.md", "Mail me at someone@example.com.", "```", "@~/.claude/context.md", "```", ""].join("\n"));
  // Imported through a link in his ~/.claude (as his is): the file he put there is his.
  writeFileSync(join(elsewhere, "CONTEXT.md"), "Context for Kiln.\n@~/.claude/deeper.md\n");
  symlinkSync(join(elsewhere, "CONTEXT.md"), join(src, "context.md"));
  mkdirSync(join(src, "notes"));
  writeFileSync(join(src, "notes", "style.md"), "Short sentences.\n");
  writeFileSync(join(src, "deeper.md"), "A second level.\n");
  writeFileSync(join(elsewhere, "outside.md"), "not his ~/.claude\n");
  writeFileSync(join(src, "rules", "kiln", "testing.md"), "Test first.\n");
  writeFileSync(join(src, "rules", "atlas.md"), "Keep it small.\n");
  writeFileSync(join(src, "skills", "atlas", "SKILL.md"), "---\nname: atlas\ndescription: maps\n---\nDo maps.\n");
  writeFileSync(join(src, "skills", "atlas", "references", "guide.md"), "A guide.\n");
  // A skill that is a link to a folder of skills elsewhere (as his are): followed, it is his.
  mkdirSync(join(elsewhere, "orchard"));
  writeFileSync(join(elsewhere, "orchard", "SKILL.md"), "---\nname: orchard\ndescription: trees\n---\n");
  symlinkSync(join(elsewhere, "orchard"), join(src, "skills", "orchard"));
  // Never copied: settings, hooks, credentials, transcripts, a link out of a skill, a secret-named file, a big file.
  writeFileSync(join(src, "settings.json"), '{"hooks":{}}');
  writeFileSync(join(src, "settings.local.json"), "{}");
  writeFileSync(join(src, ".credentials.json"), '{"token":"x"}');
  writeFileSync(join(src, "hooks", "pre.sh"), "echo hi\n");
  writeFileSync(join(src, "projects", "-x", "s.jsonl"), "{}\n");
  writeFileSync(join(elsewhere, "id_rsa"), "PRIVATE\n");
  symlinkSync(join(elsewhere, "id_rsa"), join(src, "skills", "atlas", "key-link"));
  symlinkSync(join(elsewhere, "outside.md"), join(src, "skills", "atlas", "out.md"));
  writeFileSync(join(src, "skills", "atlas", "api-token.txt"), "t0ken\n");
  writeFileSync(join(src, "skills", "atlas", ".env"), "A=1\n");
  writeFileSync(join(src, "skills", "atlas", "server.key"), "k\n");
  writeFileSync(join(src, "skills", "atlas", "big.bin"), Buffer.alloc((1 << 20) + 1));
  return { base, src, dest, elsewhere, done: () => rmSync(base, { recursive: true, force: true }) };
}

test("his CLAUDE.md, the files it imports from his ~/.claude, his rules and skills are copied, and nothing else", () => {
  const s = standIn();
  try {
    mkdirSync(s.dest);
    writeFileSync(join(s.dest, "settings.json"), '{"hecate":true}'); // Hecate's own: never touched
    const r = syncOwnerSetup({ source: s.src, dest: s.dest, on: true });
    // The history of passages copied (hashes only) sits beside the manifest.
    assert.deepEqual(files(s.dest), [
      HISTORY,
      MANIFEST,
      "CLAUDE.md",
      "imports/context.md",
      "imports/notes/style.md",
      "rules/atlas.md",
      "rules/kiln/testing.md",
      "settings.json",
      "skills/atlas/SKILL.md",
      "skills/atlas/references/guide.md",
      "skills/orchard/SKILL.md",
    ]);
    assert.deepEqual(r.skills, ["atlas", "orchard"]);
    assert.equal(r.rules, 2);
    assert.equal(r.claudeMd, true);
    assert.equal(readFileSync(join(s.dest, "settings.json"), "utf8"), '{"hecate":true}');
    // Imports point at the copies; ones outside his ~/.claude or at his settings lose their @; code blocks are left be.
    const md = readFileSync(join(s.dest, "CLAUDE.md"), "utf8").split("\n");
    assert.equal(md[1], "@imports/context.md");
    assert.equal(md[2], "Also @imports/notes/style.md and see `@~/.claude/settings.json`.");
    assert.equal(md[3], "~/.claude/settings.json");
    assert.equal(md[4], "../elsewhere/outside.md");
    assert.equal(md[5], "Mail me at someone@example.com.");
    assert.equal(md[7], "@~/.claude/context.md");
    // One level of imports: the imported file's own import is plain text.
    assert.equal(readFileSync(join(s.dest, "imports", "context.md"), "utf8"), "Context for Kiln.\n~/.claude/deeper.md\n");
    for (const f of files(s.dest)) assert.doesNotMatch(readFileSync(join(s.dest, f), "utf8"), /PRIVATE|t0ken|"token"/, f);
  } finally {
    s.done();
  }
});

test("copies are made again only when their source changed, and removed when it is gone or the setup is off", () => {
  const s = standIn();
  try {
    syncOwnerSetup({ source: s.src, dest: s.dest, on: true });
    // Unchanged: the copy is not rewritten (its own time stays as it was set here).
    const copy = join(s.dest, "rules", "atlas.md");
    utimesSync(copy, new Date(2000, 0, 1), new Date(2000, 0, 1));
    syncOwnerSetup({ source: s.src, dest: s.dest, on: true });
    assert.equal(statSync(copy).mtime.getFullYear(), 2000);
    // Changed: copied again.
    writeFileSync(join(s.src, "rules", "atlas.md"), "Keep it smaller.\n");
    utimesSync(join(s.src, "rules", "atlas.md"), new Date(), new Date(Date.now() + 5000));
    syncOwnerSetup({ source: s.src, dest: s.dest, on: true });
    assert.equal(readFileSync(copy, "utf8"), "Keep it smaller.\n");
    // Gone at the source: the copy goes, with the folder it leaves empty.
    rmSync(join(s.src, "rules", "kiln"), { recursive: true });
    rmSync(join(s.src, "skills", "orchard"));
    const r = syncOwnerSetup({ source: s.src, dest: s.dest, on: true });
    assert.ok(!existsSync(join(s.dest, "rules", "kiln")));
    assert.ok(!existsSync(join(s.dest, "skills", "orchard")));
    assert.deepEqual(r.skills, ["atlas"]);
    // A file Hecate didn't copy is never removed, even in a folder it copies into.
    writeFileSync(join(s.dest, "skills", "kept.md"), "not Hecate's copy\n");
    // Off: every copy goes; nothing else does.
    const off = syncOwnerSetup({ source: s.src, dest: s.dest, on: false });
    assert.deepEqual(files(s.dest), [HISTORY, MANIFEST, "skills/kept.md"]);
    assert.deepEqual([off.ownerSetup, off.skills, off.rules, off.claudeMd], [false, [], 0, false]);
  } finally {
    s.done();
  }
});

test("workers and the reviewer load his setup as user settings; his chat never does; only workers get MCP servers", () => {
  const base = { settingSources: ["project" as const], chat: false, ownerSetup: true, mcp: null };
  assert.deepEqual(sessionScope("worker", base).settingSources, ["project", "user"]);
  assert.deepEqual(sessionScope("verifier", base).settingSources, ["project", "user"]);
  assert.deepEqual(sessionScope("worker", { ...base, ownerSetup: false }).settingSources, ["project"]);
  assert.deepEqual(sessionScope("worker", { ...base, chat: true }).settingSources, ["project"]);
  // No tools switched on: no servers, and still strict, so a project's .mcp.json never loads; the verifier and a chat
  // get none of his servers.
  const plain = sessionScope("worker", base);
  assert.equal(plain.mcpServers, undefined);
  assert.equal(plain.strictMcpConfig, true);
  assert.equal(sessionScope("worker", { ...base, ownerSetup: false }).strictMcpConfig, true);
  const mcp = { servers: { kiln: { command: "kiln-mcp" }, atlas: { type: "http" as const, url: "http://127.0.0.1:9/mcp" } }, allow: ["atlas"] };
  const v = sessionScope("verifier", { ...base, mcp });
  assert.equal(v.mcpServers, undefined);
  assert.equal(v.strictMcpConfig, true);
  assert.deepEqual(v.tools, ["Read", "Glob", "Grep"]);
  assert.equal(sessionScope("worker", { ...base, chat: true, mcp }).mcpServers, undefined);
  const w = sessionScope("worker", { ...base, mcp });
  assert.deepEqual(Object.keys(w.mcpServers!).sort(), ["atlas", "kiln"]);
  assert.equal(w.strictMcpConfig, true);
  assert.ok(w.allowedTools.includes("mcp__atlas"));
  assert.ok(!w.allowedTools.some((t) => t.startsWith("mcp__atlas") && t !== "mcp__atlas"), "the exact server, not a prefix");
  assert.ok(!w.allowedTools.some((t) => t.startsWith("mcp__kiln")), "an ask server's tools come to his inbox");
});

test("GET /v1/setup says whether his setup is on and what was copied; only his devices switch it", async () => {
  const h = await startHub();
  try {
    let setup = (await h.runner("GET", "/v1/setup")).body;
    // Off until he turns it on: what is copied is readable by every worker.
    assert.deepEqual([setup.ownerSetup, setup.skills, setup.rules, setup.claudeMd, setup.syncedAt], [false, [], 0, false, null]);
    assert.equal((await h.app("PUT", "/v1/setup", { ownerSetup: true })).body.ownerSetup, true);
    assert.ok(setup.loop.length, "still the How it works view");
    assert.equal((await h.runner("PUT", "/v1/runner/setup", { ownerSetup: true, skills: ["atlas"], rules: 2, claudeMd: true, syncedAt: "2026-12-01T10:00:00Z" })).status, 200);
    setup = (await h.app("GET", "/v1/setup")).body;
    assert.deepEqual([setup.skills, setup.rules, setup.claudeMd, setup.syncedAt], [["atlas"], 2, true, "2026-12-01T10:00:00.000Z"]);
    assert.equal((await h.runner("PUT", "/v1/setup", { ownerSetup: false })).status, 403);
    assert.equal((await h.app("PUT", "/v1/setup", { ownerSetup: "no" })).status, 400);
    assert.equal((await h.app("PUT", "/v1/setup", { ownerSetup: false })).body.ownerSetup, false);
    assert.equal((await h.runner("GET", "/v1/setup")).body.ownerSetup, false, "the app's choice wins over the config");
  } finally {
    await h.stop();
  }
  const on = await startHub({ ownerSetup: true });
  try {
    assert.equal((await on.runner("GET", "/v1/setup")).body.ownerSetup, true, "a config that sets it keeps its value");
  } finally {
    await on.stop();
  }
});
