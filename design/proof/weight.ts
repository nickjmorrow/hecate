// Measures whether the built text is as heavy as the design's. Re-runnable from the repo root:
//   node design/proof/weight.ts          writes design/proof/weight.json, which make.ts puts on the page
// The same lines (an "l" row, an "n" row and a sentence, Inter Regular, #EEE on the window colour) are drawn at 13 and 26 px
//   - in headless Chrome the way the designs set them (-webkit-font-smoothing: antialiased), from Google Fonts' Inter (what
//     the designs load) and from the bundled Inter-Regular.ttf, at 1x and 2x;
//   - by the app (renderTypeSamples): ImageRenderer at 2x and at 1x, then the 2x one halved to 1x as the proof renders are,
//     once with the Mac's font smoothing left on (HECATE_FONT_SMOOTHING=1) and once as the app now draws.
// design/proof/measure.swift turns each PNG into stem widths (px of the "l" and "n" stems, from the coverage along one row
// through them) and ink (summed coverage per glyph and for the sentence), all in CSS px so scales compare.
import { execFileSync, execFile } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const proof = dirname(fileURLToPath(import.meta.url));
const root = join(proof, "..", "..");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const FONT = join(root, "app", "UI", "Sources", "HecateUI", "Resources", "Fonts", "Inter-Regular.ttf");
const tmp = mkdtempSync(join(tmpdir(), "hecate-weight-"));

const measureBin = join(tmp, "measure");
execFileSync("swiftc", ["-O", join(proof, "measure.swift"), "-o", measureBin], { stdio: "inherit" });
const measure = (a: string, b: string, scale: number) => JSON.parse(execFileSync(measureBin, [a, b, String(scale)], { encoding: "utf8" }));

type Row = { label: string; sample: Record<string, Record<string, number>> };
const rows: Row[] = [];

// Chrome.
async function shoot(source: "google" | "bundled", size: number, scale: number) {
  const head = source === "google"
    ? `<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">`
    : `<style>@font-face{font-family:IB;src:url('${pathToFileURL(FONT).href}');font-weight:400}</style>`;
  const html = `<!doctype html><html><head><meta charset=utf-8>${head}<style>html,body{margin:0}body{background:#0B0E0D;color:#EEEEEE;padding:12px;width:640px;font-family:'${source === "google" ? "Inter" : "IB"}';font-weight:400;font-size:${size}px;-webkit-font-smoothing:antialiased}div{margin-bottom:6px;white-space:nowrap}</style></head><body><div>llllllllllllllll</div><div>nnnnnnnnnnnnnnnn</div><div>The dark mode toggle is wired cleanly</div></body></html>`;
  const page = join(tmp, `${source}-${size}.html`);
  writeFileSync(page, html);
  const out = join(tmp, `chrome-${source}-${size}-${scale}x.png`);
  const args = ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(tmp, "profile")}`, "--virtual-time-budget=6000",
    `--force-device-scale-factor=${scale}`, `--window-size=664,${size * 6 + 30}`, `--screenshot=${out}`, pathToFileURL(page).href];
  try { await run(CHROME, args); } catch { /* headless Chrome can exit non-zero after writing the shot */ }
  return out;
}
for (const source of ["google", "bundled"] as const) {
  for (const scale of [1, 2]) {
    rows.push({ label: `Design in Chrome (${source === "google" ? "Google Fonts Inter" : "bundled Inter-Regular.ttf"}, antialiased), ${scale}x`,
      sample: measure(await shoot(source, 13, scale), await shoot(source, 26, scale), scale) });
  }
}

// The app, with the Mac's smoothing on (before) and as it draws now (after).
for (const [state, env] of [["before: Mac font smoothing on", { HECATE_FONT_SMOOTHING: "1" }], ["after", {}]] as const) {
  const dir = mkdtempSync(join(tmp, "app-"));
  execFileSync("swift", ["test", "--package-path", join(root, "app", "UI"), "--filter", "renderTypeSamples"], {
    env: { ...process.env, ...env, HECATE_RENDER_DIR: dir }, stdio: "ignore",
  });
  for (const size of [13, 26]) copyFileSync(join(dir, `type-${size}-ir2.png`), join(dir, `half-${size}.png`));
  execFileSync("swift", [join(proof, "shrink.swift"), join(dir, "half-13.png"), join(dir, "half-26.png")], { stdio: "ignore" });
  rows.push({ label: `App, ${state}: ImageRenderer 2x`, sample: measure(join(dir, "type-13-ir2.png"), join(dir, "type-26-ir2.png"), 2) });
  rows.push({ label: `App, ${state}: ImageRenderer 2x halved to 1x (the proof renders)`, sample: measure(join(dir, "half-13.png"), join(dir, "half-26.png"), 1) });
  rows.push({ label: `App, ${state}: ImageRenderer 1x`, sample: measure(join(dir, "type-13-ir1.png"), join(dir, "type-26-ir1.png"), 1) });
}
rmSync(tmp, { recursive: true, force: true });

writeFileSync(join(proof, "weight.json"), JSON.stringify({ rows }, null, 1) + "\n");
for (const r of rows) console.log(r.label.padEnd(86), JSON.stringify(r.sample["13"]));
console.log("wrote design/proof/weight.json");
