import { test } from "node:test";
import assert from "node:assert/strict";
import { takePicture } from "../src/runner/session.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/hub/db.ts";
import { PICTURE_MAX_SIDE, pictureSize, pictureType, storePicture } from "../src/hub/pictures.ts";
import { pngOf } from "./helpers.ts";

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

// Real headers, built by hand, for what the hub reads before it keeps a picture.
const jpeg = (width: number, height: number) => {
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(17, 0);
  sof[2] = 8;
  sof.writeUInt16BE(height, 3);
  sof.writeUInt16BE(width, 5);
  sof[7] = 3;
  // SOI, an APP0 segment to skip, then the frame header (SOF2, progressive).
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc2]), sof]);
};

function stored(name: string, data: Buffer): { ok: boolean; error?: string } {
  const dir = mkdtempSync(join(tmpdir(), "hecate-picsize-"));
  const store = new Store(join(dir, "hub.sqlite"));
  try {
    writeFileSync(join(dir, name), data);
    storePicture(store, dir, name);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("pictures are kept only with a well-formed header and a size within the caps", () => {
  assert.deepEqual(pictureSize(pngOf(640, 480), "image/png"), { width: 640, height: 480 });
  assert.deepEqual(pictureSize(jpeg(300, 200), "image/jpeg"), { width: 300, height: 200 });
  assert.deepEqual(pictureSize(Buffer.from("GIF89a\x10\x00\x20\x00"), "image/gif"), { width: 16, height: 32 });
  const webpL = Buffer.alloc(30);
  webpL.write("RIFF", 0);
  webpL.write("WEBPVP8L", 8);
  webpL[20] = 0x2f;
  webpL.writeUInt32LE(99 | (49 << 14), 21);
  assert.deepEqual(pictureSize(webpL, "image/webp"), { width: 100, height: 50 });
  const webpX = Buffer.alloc(30);
  webpX.write("RIFF", 0);
  webpX.write("WEBPVP8X", 8);
  webpX.writeUIntLE(1023, 24, 3);
  webpX.writeUIntLE(511, 27, 3);
  assert.deepEqual(pictureSize(webpX, "image/webp"), { width: 1024, height: 512 });

  assert.equal(stored("a.png", pngOf(800, 600)).ok, true);
  assert.equal(stored("a.jpg", jpeg(800, 600)).ok, true);
  assert.equal(stored("big.png", pngOf(PICTURE_MAX_SIDE, 4000)).ok, true, "8192 x 4000 is 32.7 megapixels: within both caps");

  for (const [name, data, why] of [
    ["trunc.png", pngOf(10, 10).subarray(0, 20), "PNG cut inside the header"],
    ["sigonly.png", pngOf(10, 10).subarray(0, 8), "PNG signature alone"],
    ["noihdr.png", Buffer.concat([pngOf(10, 10).subarray(0, 12), Buffer.from("junk"), Buffer.alloc(20)]), "first chunk is not IHDR"],
    ["zero.png", pngOf(0, 10), "zero width"],
    ["trunc.jpg", jpeg(10, 10).subarray(0, 14), "JPEG cut before its frame header"],
    ["nosof.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xda, 0, 2]), "JPEG scan before any frame header"],
    ["trunc.gif", Buffer.from("GIF89a\x10"), "GIF cut in its screen size"],
    ["trunc.webp", Buffer.from("RIFF\0\0\0\0WEBPVP8 "), "WebP with no frame header"],
  ] as [string, Buffer, string][]) {
    const r = stored(name, data);
    assert.equal(r.ok, false, why);
    assert.match(r.error!, /header is malformed/, why);
  }
  for (const [name, data, why] of [
    ["wide.png", pngOf(PICTURE_MAX_SIDE + 1, 10), "one side over the cap"],
    ["tall.jpg", jpeg(10, PICTURE_MAX_SIDE + 1), "one side over the cap"],
    ["huge.png", pngOf(0xffffffff, 0xffffffff), "a 4-billion-pixel claim in a few bytes"],
    ["area.png", pngOf(8000, 5001), "each side fine, 40.008 megapixels in all"],
  ] as [string, Buffer, string][]) {
    const r = stored(name, data);
    assert.equal(r.ok, false, why);
    assert.match(r.error!, /larger than 8192x8192 pixels or 40 megapixels/, why);
  }
});
