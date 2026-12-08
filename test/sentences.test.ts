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

// The same cases are in the app's LiveFixesTests (verdictReasonsReadAsSentences); keep the two lists identical.
test("no stop after a colon, comma, semicolon or backtick; multi-line reasons get it at the end of the last line", () => {
  assert.equal(joinReasons(["It ran:", "ok"]), "It ran: ok");
  assert.equal(joinReasons(["One,", "two"]), "One, two");
  assert.equal(joinReasons(["One;", "two"]), "One; two");
  assert.equal(joinReasons(["Ran `npm test`", "next"]), "Ran `npm test` next");
  assert.equal(joinReasons(["It failed\nwith exit 1", "Next"]), "It failed\nwith exit 1. Next");
  assert.equal(joinReasons(["Output:\nline", "Next"]), "Output:\nline. Next");
});
