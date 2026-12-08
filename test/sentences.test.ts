// Verdict reasons are one sentence each but the verifier often leaves off the full stop; joined with a space they ran together.
import { test } from "node:test";
import assert from "node:assert/strict";
import { joinReasons } from "../src/shared/sentences.ts";

test("reasons without a full stop get one before the next joins on", () => {
  assert.equal(joinReasons(["The path uses a backslash", "New tests cover it"]), "The path uses a backslash. New tests cover it");
});
test("reasons that already end a sentence are left alone", () => {
  assert.equal(joinReasons(["It works.", "Really?", "Yes!"]), "It works. Really? Yes!");
});
test("blank reasons are dropped, trailing space trimmed, and a lone reason is untouched", () => {
  assert.equal(joinReasons(["  ", "Only one  "]), "Only one");
  assert.equal(joinReasons([]), "");
});
test("a reason ending in a closing quote after a stop counts as ended", () => {
  assert.equal(joinReasons(['It said "done."', "Next"]), 'It said "done." Next');
});
