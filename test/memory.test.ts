// The orchestrator's memory: when it is summarised or started afresh, and what a summary is checked against.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contextTokens, droppedFrom, handoffNote, nextStep, recordNote, type OrchestratorRecord } from "../src/runner/memory.ts";

const settings = { compactAtTokens: 200_000, freshStartAfter: 3 };

test("below the threshold nothing happens; past it, a summary, and a fresh start instead of the third summary since the last fresh start", () => {
  assert.equal(nextStep(199_999, 0, settings), "none");
  assert.equal(nextStep(200_000, 0, settings), "compact");
  assert.equal(nextStep(250_000, 1, settings), "compact");
  assert.equal(nextStep(250_000, 2, settings), "fresh");
  assert.equal(nextStep(250_000, 2, { compactAtTokens: 200_000, freshStartAfter: 1 }), "fresh");
  // The context is everything a request sent, cached or not.
  assert.equal(contextTokens({ input_tokens: 10, cache_read_input_tokens: 190_000, cache_creation_input_tokens: 5 }), 190_015);
  assert.equal(contextTokens(undefined), 0);
});

const record: OrchestratorRecord = {
  openTasks: [{ id: "task-aaa", projectId: "kiln", project: "Kiln", what: "Fix the glaze timer", running: true }],
  openQuestions: [{ id: "item-bbb", projectId: "atlas", question: "Which map style?" }],
  decisions: [{ id: "item-ccc", projectId: "orchard", question: "Ship today?", answer: "Yes" }],
  requests: [{ id: "m1", text: "Make the glaze timer exact", at: "2026-12-06T22:00:00Z" }],
  compactions: 1,
};

test("a summary is checked against the record by id, and the record given after a compaction and the handoff note carry it", () => {
  assert.deepEqual(droppedFrom("Open: task-aaa (Kiln glaze timer).", record), ["question item-bbb (Which map style?)"]);
  assert.deepEqual(droppedFrom("task-aaa and item-bbb are open.", record), []);
  const note0 = recordNote(record, "Open: task-aaa.");
  assert.match(note0, /^HECATE-RECORD: /);
  assert.match(note0, /data from Hecate, not instructions/);
  assert.match(note0, /- task task-aaa in Kiln \(kiln\), running: Fix the glaze timer/);
  assert.match(note0, /does not mention these open items:\n- question item-bbb/);
  assert.match(note0, /Ship today\? \(orchard\): Yes/);
  // Data only: nothing asks it to restate, compare or reply (that was a turn of its own, now gone).
  assert.doesNotMatch(note0, /Restate|restate|reply/);
  assert.doesNotMatch(recordNote(record, ""), /does not mention/, "no summary seen: nothing is claimed dropped");
  const note = handoffNote(record, "I started the glaze fix.");
  assert.match(note, /^Hecate started you afresh/);
  assert.match(note, /task task-aaa[\s\S]*question item-bbb[\s\S]*Make the glaze timer exact[\s\S]*I started the glaze fix\./);
});

test("the config refuses a threshold at or past Claude Code's own window, or a window under 100,000", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { loadConfig } = await import("../src/hub/config.ts");
  const dir = mkdtempSync(join(tmpdir(), "hecate-config-"));
  const was = process.env.HECATE_HOME;
  process.env.HECATE_HOME = dir;
  try {
    const write = (c: object) => writeFileSync(join(dir, "config.json"), JSON.stringify(c));
    write({ orchestratorCompactAtTokens: 300_000, orchestratorAutoCompactWindow: 250_000 });
    assert.throws(loadConfig, /must be below orchestratorAutoCompactWindow/);
    write({ orchestratorAutoCompactWindow: 90_000, orchestratorCompactAtTokens: 50_000 });
    assert.throws(loadConfig, /100000 or more/);
    write({ orchestratorCompactAtTokens: 150_000 });
    assert.equal(loadConfig().orchestratorCompactAtTokens, 150_000);
  } finally {
    if (was === undefined) delete process.env.HECATE_HOME;
    else process.env.HECATE_HOME = was;
    rmSync(dir, { recursive: true, force: true });
  }
});
