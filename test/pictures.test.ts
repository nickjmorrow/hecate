import { test } from "node:test";
import assert from "node:assert/strict";
import { takePicture } from "../src/runner/session.ts";
import { pictureType } from "../src/hub/pictures.ts";

test("a worker's question names its picture at the end of the text, and only image files count", () => {
  assert.deepEqual(takePicture("Warm reds and oranges. picture: mockups/warm.png"), { text: "Warm reds and oranges.", picture: "mockups/warm.png" });
  assert.deepEqual(takePicture("Which layout? (picture: shots/a.JPG)"), { text: "Which layout?", picture: "shots/a.JPG" });
  assert.deepEqual(takePicture("See picture: notes.txt"), { text: "See picture: notes.txt", picture: null });
  assert.deepEqual(takePicture("A picture: a.png is mentioned mid-sentence, not at the end"), { text: "A picture: a.png is mentioned mid-sentence, not at the end", picture: null });
  assert.deepEqual(takePicture(""), { text: "", picture: null });
});

test("pictures are known by their first bytes, not their names", () => {
  assert.equal(pictureType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(pictureType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(pictureType(Buffer.from("GIF89a....")), "image/gif");
  assert.equal(pictureType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(pictureType(Buffer.from("<svg xmlns=...>")), null, "SVG can carry script: not taken");
  assert.equal(pictureType(Buffer.from("sk-not-a-picture")), null);
});
