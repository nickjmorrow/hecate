// The guide to Hecate's screen (app/UI/screen-guide.md) is what the orchestrator answers label questions from, so it
// must not go stale: every Swift file and name a line points at must still exist, and the labels he has asked about
// must be in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const guide = readFileSync(join(root, "app", "UI", "screen-guide.md"), "utf8");
const swift = (file: string) => join(root, "app", "UI", "Sources", "HecateUI", file);

test("the screen guide: every line names the Swift file and name that draw it, and each still exists there", () => {
  const anchors = [...guide.matchAll(/\[([A-Za-z]+\.swift): ([A-Za-z_][A-Za-z0-9_]*)\]/g)].map((m) => ({ file: m[1], name: m[2] }));
  assert.ok(anchors.length >= 50, `only ${anchors.length} anchors`);
  for (const { file, name } of anchors) {
    assert.ok(existsSync(swift(file)), `${file} is gone: update the screen guide`);
    assert.match(readFileSync(swift(file), "utf8"), new RegExp(`\\b${name}\\b`), `${name} is no longer in ${file}: update the screen guide`);
  }
  // Every entry (a line starting "- ") carries at least one anchor, apart from the "more, if he asks" details under one.
  for (const line of guide.split("\n").filter((l) => l.startsWith("- "))) assert.match(line, /\[[A-Za-z]+\.swift: /, `no anchor: ${line.slice(0, 80)}`);
});

test("the screen guide explains the labels he asks about, and what the plan count is not", () => {
  assert.match(guide, /"Orchestrator 0\/1"[^\n]*steps done of all steps in the main orchestrator's current plan \(not tasks or workers\)/);
  for (const label of ["3 working · 1 waiting", "62% · 124k / 200k", "Plan · 5h 23% · week 41%", "Board row badge", "Inbox row badge", "catching up"]) {
    assert.ok(guide.includes(label), label);
  }
  // The code that draws the plan count is what the guide says it is.
  assert.match(readFileSync(swift("SidebarA.swift"), "utf8"), /PlanCountA\(plan: store\.board\?\.orchestrator\?\.plan/);
  assert.match(readFileSync(swift("SidebarModels.swift"), "utf8"), /public var short: String \{ "\\\(done\)\/\\\(total\)" \}/);
});
