// A project's own app icon: found in its folder (an AppIcon.appiconset, else a top-level icon.png), refused when a link
// leads out of the folder, when the file is too big or not a PNG, and served to his devices only. Made-up projects and a
// tiny generated PNG; nothing of his.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { ICON_MAX_BYTES, MAX_DIRS, appIconInfo, clearAppIconCache, icoPngFrame, listedIcons, manifestPath, pngSize, readRegular, searchAppIcon, settleAppIcons } from "../src/hub/appicon.ts";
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

test("an appiconset in a project is found, and its largest listed PNG is the one served", async () => {
  const dir = folder();
  const small = png(2, [1, 2, 3]);
  const big = png(4, [9, 8, 7]);
  iconSet(join(dir, "app", "App", "Assets.xcassets"), [
    { name: "small.png", size: "60x60", scale: "2x", data: small },
    { name: "marketing.png", size: "1024x1024", data: big },
    { name: "mid.png", size: "60x60", scale: "3x", data: small },
  ]);
  const hit = await searchAppIcon(dir);
  assert.ok(hit);
  assert.deepEqual(hit.data, big);
  assert.deepEqual(listedIcons({ images: [{ filename: "a.png", size: "20x20", scale: "2x" }, { filename: "b.png", size: "20x20", scale: "3x" }, { filename: "../c.png", size: "9000x9000" }, { size: "1x1" }] }), ["b.png", "a.png"]);
});

test("without an appiconset, a top-level icon.png or AppIcon.png is used; an appiconset still wins", async () => {
  const a = folder();
  writeFileSync(join(a, "icon.png"), png(2));
  assert.ok(await searchAppIcon(a));
  const b = folder();
  writeFileSync(join(b, "AppIcon.png"), png(2, [5, 5, 5]));
  assert.ok(await searchAppIcon(b));
  const c = folder();
  writeFileSync(join(c, "icon.png"), png(2, [5, 5, 5]));
  const wanted = png(3, [7, 7, 7]);
  iconSet(join(c, "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: wanted }]);
  assert.deepEqual((await searchAppIcon(c))?.data, wanted);
  assert.equal(await searchAppIcon(folder()), null, "an empty project has none");
  assert.equal(await searchAppIcon(join(scratch, "no-such-folder")), null);
});

test("the search is bounded: too deep, node_modules, .git, build output and *.noindex are not looked in", async () => {
  const dir = folder();
  iconSet(join(dir, "a", "b", "c", "d", "e", "f"), [{ name: "i.png", size: "1x1", data: png(2) }]); // the set at level 7: too deep
  for (const skipped of ["node_modules/pkg", ".git/x", "build/out", "build-ios/out", "Derived.noindex/x", ".worktrees/kiln-2/app", ".claude/worktrees/x"]) iconSet(join(dir, skipped), [{ name: "i.png", size: "1x1", data: png(2) }]);
  assert.equal(await searchAppIcon(dir), null);
  const near = folder();
  iconSet(join(near, "a", "b", "c", "d", "e"), [{ name: "i.png", size: "1x1", data: png(2) }]); // the set itself at level 6: the deepest allowed
  assert.ok(await searchAppIcon(near));
});

test("the two real layouts, with the set at level 5, are found; a Mac or iOS set beats another; a worktree copy is skipped", async () => {
  const ios = folder();
  const want = png(3, [1, 1, 1]);
  iconSet(join(ios, "app", "App", "iOS", "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: want }]);
  assert.deepEqual((await searchAppIcon(ios))?.data, want);
  const mac = folder();
  iconSet(join(mac, "apple", "App", "Mac", "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: want }]);
  assert.deepEqual((await searchAppIcon(mac))?.data, want);

  const both = folder();
  iconSet(join(both, "Shared", "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: png(2, [9, 9, 9]) }]); // shallower, but not the app's own
  iconSet(join(both, "app", "App", "iOS", "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: want }]);
  assert.deepEqual((await searchAppIcon(both))?.data, want);

  const copy = folder();
  iconSet(join(copy, ".worktrees", "kiln-2", "App", "iOS", "Assets.xcassets"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  iconSet(join(copy, ".claude", "worktrees", "agent-1", "Assets.xcassets"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  assert.equal(await searchAppIcon(copy), null, "a worktree copy is not the project's icon");
});

test("a hard-linked icon file is refused (every reader), a PNG declaring over 4096 px is refused, and a capitalised Public/ is looked in", async () => {
  const outside = folder();
  writeFileSync(join(outside, "secret.png"), png(80));
  writeFileSync(join(outside, "secret.ico"), ico([png(96)]));
  writeFileSync(join(outside, "secret.json"), JSON.stringify({ images: [{ filename: "i.png", size: "1x1" }] }));
  const hard = (name: string, where: string, from: string) => linkSync(join(outside, from), join(where, name));

  const set = folder();
  const s = join(set, "AppIcon.appiconset");
  mkdirSync(s);
  hard("i.png", s, "secret.png");
  writeFileSync(join(s, "Contents.json"), JSON.stringify({ images: [{ filename: "i.png", size: "1x1" }] }));
  assert.equal(await searchAppIcon(set), null, "a hard-linked file named by Contents.json");
  const contents = folder();
  const cs = join(contents, "AppIcon.appiconset");
  mkdirSync(cs);
  writeFileSync(join(cs, "i.png"), png(2));
  hard("Contents.json", cs, "secret.json");
  assert.equal(await searchAppIcon(contents), null, "a hard-linked Contents.json");
  const top = folder();
  hard("icon.png", top, "secret.png");
  assert.equal(await searchAppIcon(top), null, "a hard-linked icon.png");
  const fav = folder();
  hard("favicon.png", fav, "secret.png");
  assert.equal(await searchAppIcon(fav), null, "a hard-linked favicon.png");
  const man = folder();
  writeFileSync(join(man, "manifest.json"), JSON.stringify({ icons: [{ src: "m.png" }] }));
  hard("m.png", man, "secret.png");
  assert.equal(await searchAppIcon(man), null, "a hard-linked manifest icon");
  const ic = folder();
  hard("favicon.ico", ic, "secret.ico");
  assert.equal(await searchAppIcon(ic), null, "a hard-linked favicon.ico");

  const wide = png(2);
  wide.writeUInt32BE(5000, 16);
  const big = folder();
  writeFileSync(join(big, "favicon.png"), wide);
  assert.equal(await searchAppIcon(big), null, "a web PNG declaring 5000 px");
  const bigSet = folder();
  iconSet(join(bigSet, "Assets.xcassets"), [{ name: "i.png", size: "1x1", data: wide }]);
  assert.equal(await searchAppIcon(bigSet), null, "an appiconset PNG declaring 5000 px");
  const bigIco = folder();
  writeFileSync(join(bigIco, "favicon.ico"), ico([wide]));
  assert.equal(await searchAppIcon(bigIco), null, "an ico frame declaring 5000 px");
  assert.equal(pngSize(png(70))?.w, 70);
  assert.equal(pngSize(wide), null);

  const cap = folder();
  mkdirSync(join(cap, "Public"));
  writeFileSync(join(cap, "Public", "favicon.ico"), ico([png(96)]));
  assert.equal(pngSizeOf((await searchAppIcon(cap))?.data), 96);
  const capPng = folder();
  mkdirSync(join(capPng, "Static"));
  writeFileSync(join(capPng, "Static", "apple-touch-icon.png"), png(66));
  assert.equal(pngSizeOf((await searchAppIcon(capPng))?.data), 66);
});

/** An .ico of the given frames: PNG bytes, or "bmp" for a BMP-style frame. */
function ico(frames: (Buffer | "bmp")[]): Buffer {
  const head = Buffer.alloc(6 + frames.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(frames.length, 4);
  let offset = head.length;
  const bodies = frames.map((f) => (f === "bmp" ? Buffer.concat([Buffer.from([40, 0, 0, 0]), Buffer.alloc(60, 7)]) : f));
  bodies.forEach((b, i) => {
    const at = 6 + i * 16;
    head.writeUInt8(0, at); // 0 means 256: the directory is not trusted
    head.writeUInt32LE(b.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += b.length;
  });
  return Buffer.concat([head, ...bodies]);
}

test("web icons: a PNG favicon or apple-touch-icon, the largest manifest PNG (inside the folder only), then a PNG frame in an .ico; SVG is not drawn", async () => {
  const touch = folder();
  mkdirSync(join(touch, "public"));
  writeFileSync(join(touch, "public", "apple-touch-icon.png"), png(70, [4, 4, 4]));
  writeFileSync(join(touch, "public", "favicon-16.png"), png(16));
  assert.deepEqual(pngSizeOf((await searchAppIcon(touch))?.data), 70);

  const fav = folder();
  writeFileSync(join(fav, "favicon.png"), png(20));
  assert.deepEqual(pngSizeOf((await searchAppIcon(fav))?.data), 20);

  const man = folder();
  mkdirSync(join(man, "static", "img"), { recursive: true });
  writeFileSync(join(man, "static", "img", "small.png"), png(30));
  writeFileSync(join(man, "static", "img", "big.png"), png(90));
  writeFileSync(join(man, "static", "site.webmanifest"), JSON.stringify({ icons: [{ src: "img/small.png", sizes: "30x30" }, { src: "./img/big.png", sizes: "90x90", type: "image/png" }, { src: "img/mark.svg" }] }));
  assert.equal(pngSizeOf((await searchAppIcon(man))?.data), 90);

  // A manifest src that is absolute, climbs out, is a URL or leads through a link is never read.
  const outside = folder();
  writeFileSync(join(outside, "secret.png"), png(80));
  const esc = folder();
  mkdirSync(join(esc, "public"));
  writeFileSync(join(esc, "public", "manifest.json"), JSON.stringify({
    icons: [{ src: "../../" + outside.split("/").slice(-1)[0] + "/secret.png" }, { src: join(outside, "secret.png") }, { src: "https://example.test/a.png" }, { src: "file://" + join(outside, "secret.png") }, { src: "link.png" }, { src: "linked/secret.png" }],
  }));
  symlinkSync(join(outside, "secret.png"), join(esc, "public", "link.png"));
  symlinkSync(outside, join(esc, "public", "linked"));
  assert.equal(await searchAppIcon(esc), null, "no src escapes the folder");
  assert.equal(manifestPath("/p", "/abs.png"), null);
  assert.equal(manifestPath("/p", "a/../../b.png"), null);
  assert.equal(manifestPath("/p", "img/a.png"), "/p/img/a.png");

  // A symlinked favicon.png is refused.
  const link = folder();
  symlinkSync(join(outside, "secret.png"), join(link, "favicon.png"));
  assert.equal(await searchAppIcon(link), null);

  // An SVG alone is not drawn.
  const svg = folder();
  writeFileSync(join(svg, "favicon.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  assert.equal(await searchAppIcon(svg), null);

  // The order: appiconset, then PNG web icons, then the .ico.
  const order = folder();
  writeFileSync(join(order, "favicon.ico"), ico([png(128, [1, 2, 3])]));
  assert.equal(pngSizeOf((await searchAppIcon(order))?.data), 128, "an ico alone");
  writeFileSync(join(order, "favicon.png"), png(40));
  assert.equal(pngSizeOf((await searchAppIcon(order))?.data), 40, "a PNG web icon before the ico");
  iconSet(join(order, "App", "iOS", "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: png(5) }]);
  assert.equal(pngSizeOf((await searchAppIcon(order))?.data), 5, "the appiconset before both");
});

function pngSizeOf(data: Buffer | undefined): number | null {
  return data ? (pngSize(data)?.w ?? null) : null;
}

test("an .ico: its largest PNG frame of 64 px or more is served; BMP-only and small frames fall back; lying or cut headers and a link are refused", async () => {
  const good = folder();
  mkdirSync(join(good, "public"));
  writeFileSync(join(good, "public", "favicon.ico"), ico(["bmp", png(32), png(96, [3, 3, 3]), png(64)]));
  const hit = await searchAppIcon(good);
  assert.equal(pngSizeOf(hit?.data), 96);
  assert.deepEqual(hit?.data.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const bmp = folder();
  writeFileSync(join(bmp, "favicon.ico"), ico(["bmp", "bmp"]));
  assert.equal(await searchAppIcon(bmp), null, "BMP frames only");
  const small = folder();
  writeFileSync(join(small, "favicon.ico"), ico([png(32), png(16)]));
  assert.equal(await searchAppIcon(small), null, "no frame of 64 px");

  const whole = ico([png(80)]);
  assert.equal(icoPngFrame(whole.subarray(0, 10)), null, "cut in the directory");
  assert.equal(icoPngFrame(whole.subarray(0, whole.length - 20)), null, "cut in the frame");
  const lyingCount = Buffer.from(whole);
  lyingCount.writeUInt16LE(60000, 4);
  assert.equal(icoPngFrame(lyingCount), null, "a count past the file");
  const lyingSize = Buffer.from(whole);
  lyingSize.writeUInt32LE(0xffffffff, 6 + 8);
  assert.equal(icoPngFrame(lyingSize), null, "a size past the file");
  const lyingOffset = Buffer.from(whole);
  lyingOffset.writeUInt32LE(2, 6 + 12);
  assert.equal(icoPngFrame(lyingOffset), null, "an offset inside the directory");
  const wrapOffset = Buffer.from(whole);
  wrapOffset.writeUInt32LE(0xfffffff0, 6 + 12);
  assert.equal(icoPngFrame(wrapOffset), null, "an offset that wraps");
  assert.equal(icoPngFrame(Buffer.alloc(0)), null);
  assert.equal(icoPngFrame(Buffer.from("not an icon at all, just text")), null);
  const lying = folder();
  writeFileSync(join(lying, "favicon.ico"), lyingSize);
  assert.equal(await searchAppIcon(lying), null, "refused through the search, without a crash");

  const outside = folder();
  writeFileSync(join(outside, "real.ico"), ico([png(96)]));
  const link = folder();
  symlinkSync(join(outside, "real.ico"), join(link, "favicon.ico"));
  assert.equal(await searchAppIcon(link), null, "a symlinked ico");

  // Only the three places are looked in.
  const elsewhere = folder();
  mkdirSync(join(elsewhere, "assets"));
  writeFileSync(join(elsewhere, "assets", "favicon.ico"), ico([png(96)]));
  assert.equal(await searchAppIcon(elsewhere), null);
});

test("a link pointing outside the project is refused, whether it is the file, the appiconset folder or the top-level icon", async () => {
  const outside = folder();
  writeFileSync(join(outside, "secret.png"), png(2));
  const outsideSet = iconSet(join(outside, "elsewhere"), [{ name: "i.png", size: "1x1", data: png(2) }]);

  const fileLink = folder();
  const set = iconSet(join(fileLink, "Assets.xcassets"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  rmSync(join(set, "i.png"));
  symlinkSync(join(outside, "secret.png"), join(set, "i.png"));
  assert.equal(await searchAppIcon(fileLink), null, "a file link out");

  const dirLink = folder();
  symlinkSync(outsideSet, join(dirLink, "AppIcon.appiconset"));
  assert.equal(await searchAppIcon(dirLink), null, "a folder link out");

  const folderAbove = folder();
  symlinkSync(join(outside, "elsewhere"), join(folderAbove, "assets"));
  assert.equal(await searchAppIcon(folderAbove), null, "a link to a folder holding an appiconset");

  const top = folder();
  symlinkSync(join(outside, "secret.png"), join(top, "icon.png"));
  assert.equal(await searchAppIcon(top), null, "a top-level link out");

  const contentsLink = folder();
  const cSet = join(contentsLink, "AppIcon.appiconset");
  mkdirSync(cSet);
  writeFileSync(join(cSet, "i.png"), png(2));
  writeFileSync(join(outside, "Contents.json"), JSON.stringify({ images: [{ filename: "i.png", size: "1x1" }] }));
  symlinkSync(join(outside, "Contents.json"), join(cSet, "Contents.json"));
  assert.equal(await searchAppIcon(contentsLink), null, "a Contents.json link out");

  // A link that stays inside the project is fine.
  const inside = folder();
  writeFileSync(join(inside, "real.png"), png(2));
  symlinkSync(join(inside, "real.png"), join(inside, "icon.png"));
  assert.ok(await searchAppIcon(inside));
});

test("a file over 2 MB, a file that is not a PNG and one with a PNG name but other bytes are refused", async () => {
  const big = folder();
  writeFileSync(join(big, "icon.png"), Buffer.concat([png(2), Buffer.alloc(ICON_MAX_BYTES)]));
  assert.equal(await searchAppIcon(big), null, "oversize");
  const jpeg = folder();
  writeFileSync(join(jpeg, "icon.png"), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
  assert.equal(await searchAppIcon(jpeg), null, "a JPEG named .png");
  const text = folder();
  iconSet(join(text, "x"), [{ name: "i.png", size: "1x1", data: Buffer.from("not an image at all") }]);
  assert.equal(await searchAppIcon(text), null, "text");
  const wrongType = folder();
  const set = iconSet(join(wrongType, "x"), [{ name: "i.png", size: "1x1", data: png(2) }]);
  writeFileSync(join(set, "Contents.json"), JSON.stringify({ images: [{ filename: "i.jpg", size: "1x1" }] }));
  writeFileSync(join(set, "i.jpg"), png(2));
  assert.equal(await searchAppIcon(wrongType), null, "only .png files are listed");
  // A refused largest file falls back to the next one listed.
  const next = folder();
  const good = png(3, [1, 1, 1]);
  iconSet(join(next, "x"), [{ name: "huge.png", size: "1024x1024", data: Buffer.from("nope") }, { name: "ok.png", size: "512x512", data: good }]);
  assert.deepEqual((await searchAppIcon(next))?.data, good);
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

const fifo = (path: string) => execFileSync("mkfifo", [path]);

test("a named pipe where a file should be is never opened: Contents.json, icon.png, or the PNG Contents.json names", async () => {
  const a = folder();
  const setA = join(a, "AppIcon.appiconset");
  mkdirSync(setA);
  fifo(join(setA, "Contents.json"));
  assert.equal(await searchAppIcon(a), null, "a pipe named Contents.json");

  const b = folder();
  fifo(join(b, "icon.png"));
  assert.equal(await searchAppIcon(b), null, "a pipe named icon.png");

  const c = folder();
  const setC = join(c, "AppIcon.appiconset");
  mkdirSync(setC);
  fifo(join(setC, "big.png"));
  writeFileSync(join(setC, "Contents.json"), JSON.stringify({ images: [{ filename: "big.png", size: "1024x1024" }] }));
  assert.equal(await searchAppIcon(c), null, "a pipe named in Contents.json");

  // The same through the hub: nothing stalls, the board and /v1/health answer at once, and none of them has an icon.
  clearAppIconCache();
  const h = await startHub({ projectsDir: join(scratch, "projects") });
  try {
    for (const [id, dir] of [["pa", a], ["pb", b], ["pc", c]]) assert.equal((await h.app("PUT", `/v1/projects/${id}`, { name: id, path: dir })).status, 200);
    const t = Date.now();
    for (const id of ["pa", "pb", "pc"]) {
      const res = await fetch(`${h.url}/v1/projects/${id}/icon.png`, { headers: { authorization: `Bearer ${APP}` } });
      assert.equal(res.status, 404);
      assert.equal((await fetch(`${h.url}/v1/health`)).status, 200);
    }
    const rows = (await h.app("GET", "/v1/board")).body.projects;
    assert.ok(rows.every((p: any) => p.appIcon === false));
    assert.equal((await fetch(`${h.url}/v1/health`)).status, 200);
    assert.ok(Date.now() - t < 1000, "the hub kept answering");
  } finally {
    await h.stop();
  }
});

test("readRegular refuses a link (even one inside the project), a pipe, a folder and a file that is not the one that was looked at", async () => {
  const dir = folder();
  writeFileSync(join(dir, "real.png"), png(2));
  symlinkSync(join(dir, "real.png"), join(dir, "link.png"));
  fifo(join(dir, "pipe.png"));
  assert.ok(await readRegular(join(dir, "real.png"), ICON_MAX_BYTES));
  assert.equal(await readRegular(join(dir, "link.png"), ICON_MAX_BYTES), null, "a link swapped in for the file");
  assert.equal(await readRegular(join(dir, "pipe.png"), ICON_MAX_BYTES), null);
  assert.equal(await readRegular(dir, ICON_MAX_BYTES), null);
  assert.equal(await readRegular(join(dir, "real.png"), 10), null, "over the cap");
  assert.equal(await readRegular(join(dir, "real.png"), ICON_MAX_BYTES, { dev: 1, ino: 1 }), null, "another file than the one looked at");
});

test("the board answers at once from the last result and searches beside the request, even in a huge tree", async () => {
  clearAppIconCache();
  const huge = folder();
  for (let i = 0; i < MAX_DIRS + 200; i++) mkdirSync(join(huge, `d${String(i).padStart(5, "0")}`));
  for (let i = 0; i < 1500; i++) writeFileSync(join(huge, `f${i}.txt`), "");
  const found = folder();
  iconSet(join(found, "Assets.xcassets"), [{ name: "i.png", size: "1024x1024", data: png(2) }]);

  const t = Date.now();
  assert.deepEqual(appIconInfo({ path: found, kind: "project" }), { appIcon: false, appIconAt: null }, "none known the first time");
  appIconInfo({ path: huge, kind: "project" });
  appIconInfo({ path: huge, kind: "project" }); // one search per project at a time
  assert.ok(Date.now() - t < 50, "the call itself never walks a folder");
  await settleAppIcons();
  assert.equal(appIconInfo({ path: found, kind: "project" }).appIcon, true, "the next look has it");
  assert.equal(appIconInfo({ path: huge, kind: "project" }).appIcon, false);
  await settleAppIcons();

  // Going past the folder limit still looks at the top-level files.
  writeFileSync(join(huge, "icon.png"), png(2));
  assert.ok(await searchAppIcon(huge), "a top-level icon.png in a tree too big to finish");

  // Through the hub, the board is quick while the search runs beside it.
  clearAppIconCache();
  const h = await startHub({ projectsDir: join(scratch, "projects") });
  try {
    assert.equal((await h.app("PUT", "/v1/projects/big", { name: "Big", path: huge })).status, 200);
    const start = Date.now();
    const rows = (await h.app("GET", "/v1/board")).body.projects;
    assert.ok(Date.now() - start < 1000);
    assert.equal(rows.find((p: any) => p.id === "big").appIcon, false, "first sight: none yet");
    await settleAppIcons();
    assert.equal((await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === "big").appIcon, true);
  } finally {
    await h.stop();
  }
});
