// A project's own app icon: found in its folder (an AppIcon.appiconset, else a top-level icon.png), refused when a link
// leads out of the folder, when the file is too big or not a PNG, and served to his devices only. Made-up projects and a
// tiny generated PNG; nothing of his.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { ICON_MAX_BYTES, appIconInfo, clearAppIconCache, listedIcons, searchAppIcon } from "../src/hub/appicon.ts";
import { APP, startHub } from "./helpers.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-appicon-"));
process.env.HECATE_HOME = join(scratch, "home");
after(() => rmSync(scratch, { recursive: true, force: true }));
before(() => clearAppIconCache());

/** A real, tiny PNG: `px` by `px`, one colour. */
function png(px: number, rgb: [number, number, number] = [200, 60, 90]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px, 0);
  ihdr.writeUInt32BE(px, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: px }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: px }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

let n = 0;
/** A fresh project folder (made-up name). */
function folder(): string {
  const dir = join(scratch, `proj-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}
/** An AppIcon.appiconset at `where` listing the given files (name, size, scale). */
function iconSet(where: string, files: { name: string; size: string; scale?: string; data: Buffer }[]): string {
  const set = join(where, "AppIcon.appiconset");
  mkdirSync(set, { recursive: true });
  for (const f of files) writeFileSync(join(set, f.name), f.data);
  writeFileSync(join(set, "Contents.json"), JSON.stringify({ images: files.map((f) => ({ filename: f.name, idiom: "universal", size: f.size, scale: f.scale ?? "1x" })), info: { version: 1, author: "xcode" } }));
  return set;
}

test("an appiconset in a project is found, and its largest listed PNG is the one served", () => {
  const dir = folder();
  const small = png(2, [1, 2, 3]);
  const big = png(4, [9, 8, 7]);
  iconSet(join(dir, "app", "App", "Assets.xcassets"), [
    { name: "small.png", size: "60x60", scale: "2x", data: small },
    { name: "marketing.png", size: "1024x1024", data: big },
    { name: "mid.png", size: "60x60", scale: "3x", data: small },
  ]);
  const hit = searchAppIcon(dir);
  assert.ok(hit);
  assert.deepEqual(hit.data, big);
  assert.deepEqual(listedIcons({ images: [{ filename: "a.png", size: "20x20", scale: "2x" }, { filename: "b.png", size: "20x20", scale: "3x" }, { filename: "../c.png", size: "9000x9000" }, { size: "1x1" }] }), ["b.png", "a.png"]);
});

test("without an appiconset, a top-level icon.png or AppIcon.png is used; an appiconset still wins", () => {
  const a = folder();
  writeFileSync(join(a, "icon.png"), png(2));
  assert.ok(searchAppIcon(a));
  const b = folder();
  writeFileSync(join(b, "AppIcon.png"), png(2, [5, 5, 5]));
  assert.ok(searchAppIcon(b));
  const c = folder();
  writeFileSync(join(c, "icon.png"), png(2, [5, 5, 5]));
  const wanted = png(3, [7, 7, 7]);
  iconSet(join(c, "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: wanted }]);
  assert.deepEqual(searchAppIcon(c)?.data, wanted);
  assert.equal(searchAppIcon(folder()), null, "an empty project has none");
  assert.equal(searchAppIcon(join(scratch, "no-such-folder")), null);
});

test("the search is bounded: too deep, node_modules, .git, build output and *.noindex are not looked in", () => {
  const dir = folder();
  iconSet(join(dir, "a", "b", "c", "d", "e"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  for (const skipped of ["node_modules/pkg", ".git/x", "build/out", "build-ios/out", "Derived.noindex/x"]) iconSet(join(dir, skipped), [{ name: "i.png", size: "1x1", data: png(2) }]);
  assert.equal(searchAppIcon(dir), null);
  const near = folder();
  iconSet(join(near, "a", "b", "c"), [{ name: "i.png", size: "1x1", data: png(2) }]); // the set itself at level 4: the deepest allowed
  assert.ok(searchAppIcon(near));
});

test("a link pointing outside the project is refused, whether it is the file, the appiconset folder or the top-level icon", () => {
  const outside = folder();
  writeFileSync(join(outside, "secret.png"), png(2));
  const outsideSet = iconSet(join(outside, "elsewhere"), [{ name: "i.png", size: "1x1", data: png(2) }]);

  const fileLink = folder();
  const set = iconSet(join(fileLink, "Assets.xcassets"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  rmSync(join(set, "i.png"));
  symlinkSync(join(outside, "secret.png"), join(set, "i.png"));
  assert.equal(searchAppIcon(fileLink), null, "a file link out");

  const dirLink = folder();
  symlinkSync(outsideSet, join(dirLink, "AppIcon.appiconset"));
  assert.equal(searchAppIcon(dirLink), null, "a folder link out");

  const folderAbove = folder();
  symlinkSync(join(outside, "elsewhere"), join(folderAbove, "assets"));
  assert.equal(searchAppIcon(folderAbove), null, "a link to a folder holding an appiconset");

  const top = folder();
  symlinkSync(join(outside, "secret.png"), join(top, "icon.png"));
  assert.equal(searchAppIcon(top), null, "a top-level link out");

  const contentsLink = folder();
  const cSet = join(contentsLink, "AppIcon.appiconset");
  mkdirSync(cSet);
  writeFileSync(join(cSet, "i.png"), png(2));
  writeFileSync(join(outside, "Contents.json"), JSON.stringify({ images: [{ filename: "i.png", size: "1x1" }] }));
  symlinkSync(join(outside, "Contents.json"), join(cSet, "Contents.json"));
  assert.equal(searchAppIcon(contentsLink), null, "a Contents.json link out");

  // A link that stays inside the project is fine.
  const inside = folder();
  writeFileSync(join(inside, "real.png"), png(2));
  symlinkSync(join(inside, "real.png"), join(inside, "icon.png"));
  assert.ok(searchAppIcon(inside));
});

test("a file over 2 MB, a file that is not a PNG and one with a PNG name but other bytes are refused", () => {
  const big = folder();
  writeFileSync(join(big, "icon.png"), Buffer.concat([png(2), Buffer.alloc(ICON_MAX_BYTES)]));
  assert.equal(searchAppIcon(big), null, "oversize");
  const jpeg = folder();
  writeFileSync(join(jpeg, "icon.png"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
  assert.equal(searchAppIcon(jpeg), null, "a JPEG named .png");
  const text = folder();
  iconSet(join(text, "x"), [{ name: "i.png", size: "1x1", data: Buffer.from("not an image at all") }]);
  assert.equal(searchAppIcon(text), null, "text");
  const wrongType = folder();
  const set = iconSet(join(wrongType, "x"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  writeFileSync(join(set, "Contents.json"), JSON.stringify({ images: [{ filename: "i.jpg", size: "1x1" }] }));
  writeFileSync(join(set, "i.jpg"), png(2));
  assert.equal(searchAppIcon(wrongType), null, "only .png files are listed");
  // A refused largest file falls back to the next one listed.
  const next = folder();
  const good = png(3, [1, 1, 1]);
  iconSet(join(next, "x"), [{ name: "huge.png", size: "1024x1024", data: Buffer.from("nope") }, { name: "ok.png", size: "512x512", data: good }]);
  assert.deepEqual(searchAppIcon(next)?.data, good);
});

test("the route: his devices get the PNG, the runner and orchestrator 403, no token 401, none 404, the hidden home 404; a replaced file shows at once", async () => {
  clearAppIconCache();
  const h = await startHub({ projectsDir: join(scratch, "projects") });
  try {
    const dir = folder();
    const first = png(2, [10, 20, 30]);
    iconSet(join(dir, "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: first }]);
    const bare = folder();
    assert.equal((await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: dir })).status, 200);
    assert.equal((await h.app("PUT", "/v1/projects/orchard", { name: "Orchard", path: bare })).status, 200);

    const get = (path: string, token: string | null) => fetch(h.url + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    const ok = await get("/v1/projects/kiln/icon.png", APP);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), first);
    assert.equal((await get("/v1/projects/kiln/icon.png", null)).status, 401);
    assert.equal((await h.runner("GET", "/v1/projects/kiln/icon.png")).status, 403);
    assert.equal((await h.orch("GET", "/v1/projects/kiln/icon.png")).status, 403);
    assert.equal((await get("/v1/projects/orchard/icon.png", APP)).status, 404, "no icon in the folder");
    assert.equal((await get("/v1/projects/nothing/icon.png", APP)).status, 404, "no such project");

    // The board says which projects have one, and when it changed.
    const rows = (await h.app("GET", "/v1/board")).body.projects;
    const kiln = rows.find((p: any) => p.id === "kiln");
    const orchard = rows.find((p: any) => p.id === "orchard");
    assert.equal(kiln.appIcon, true);
    assert.equal(typeof kiln.appIconAt, "number");
    assert.equal(orchard.appIcon, false);
    assert.equal(orchard.appIconAt, null);

    // A replaced file (new time) is served without waiting for the cache to expire.
    const second = png(3, [40, 50, 60]);
    const file = join(dir, "Assets.xcassets", "AppIcon.appiconset", "i.png");
    writeFileSync(file, second);
    utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    assert.deepEqual(Buffer.from(await (await get("/v1/projects/kiln/icon.png", APP)).arrayBuffer()), second);

    // The hidden home project has none, even with a file that looks like one in its folder.
    const made = await h.app("POST", "/v1/chats", { kind: "ask", title: "Research" });
    assert.equal(made.status, 200);
    const home = h.store.homeProject()!;
    writeFileSync(join(home.path, "icon.png"), png(2));
    assert.equal((await get(`/v1/projects/${home.id}/icon.png`, APP)).status, 404);
    assert.deepEqual(appIconInfo({ path: home.path, kind: "home" }), { appIcon: false, appIconAt: null });
    assert.equal((await h.app("GET", "/v1/board")).body.projects.some((p: any) => p.id === home.id), false);
  } finally {
    await h.stop();
  }
});
