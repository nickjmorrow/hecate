// Builds design/proof/index.html: for each screen, the Juice design beside the built app, so the design pass can be
// signed off on one page. Re-runnable (after UI branches land): from the repo root,
//   node design/proof/make.ts            renders the built screens and the designs, then writes the page
//   node design/proof/make.ts --page     only rewrites the page from the images already there
//   node design/proof/make.ts --only=<id>[,<id>…]  re-shoots those designs and re-renders only the test files those screens
//                                       name (their built images; every other image is left as it is), then rewrites the page
//   node design/proof/weight.ts          re-measures the type weight (writes weight.json, which the page shows)
// Built screens: the Render*Tests (HECATE_RENDER_DIR) on the Mac, and RenderPhoneIOSTests in an iOS Simulator (the
// iPhone's Chats list and orchestrator chat exist only in the iOS build). Designs: headless Chrome, one element each.
import { execFileSync, execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const proof = dirname(fileURLToPath(import.meta.url));
const root = join(proof, "..", "..");
const juice = join(root, "design", "juice");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SIM = "hecate-proof";

type Design = { file: string; target: string; click?: string; hide?: string; css?: string };
type Screen = {
  id: string; // also the design PNG's name
  title: string;
  app: "Mac" | "iPhone";
  design?: Design;
  built?: string; // PNG name made by a render test
  test: string;
  note?: string;
};

const WBC = "work-board-costs.html";
const sec = (label: string, inner: string) => `section[aria-label="${label}"] ${inner}`;
const phone = (label: string) => sec(label, ".iphone-frame");
// The design's phone frame is 780 px tall and scrolls inside; this lets it grow to its whole page, so the sections below the
// first screen can be compared too (the bottom bar then sits under the page).
const PHONE_FULL = ".iphone-frame{height:auto!important}.iphone-screen{flex:none!important;overflow:visible!important}.iphone-scroll{flex:none!important;overflow:visible!important}";

const screens: Screen[] = [
  // Mac
  { id: "mac-work", title: "Work", app: "Mac", design: { file: WBC, target: sec("Mac: Work", ".main-col") }, built: "work-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-board", title: "Board", app: "Mac", design: { file: WBC, target: sec("Mac: Board", ".main-col") }, built: "board-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-costs", title: "Costs", app: "Mac", design: { file: WBC, target: sec("Mac: Costs", ".main-col") }, built: "costs-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-how", title: "Orchestrator: How it works", app: "Mac", design: { file: WBC, target: sec("Mac: How it works", ".main-col") }, built: "how-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-inbox", title: "Inbox", app: "Mac", design: { file: "updates.html", target: ".app-window" }, built: "inbox-mac", test: "RenderInboxTests", note: "the design also shows update notes (see Updates); the render has none" },
  { id: "mac-updates", title: "Updates (notes in the Inbox)", app: "Mac", design: { file: "updates.html", target: ".app-window" }, built: "updates-mac", test: "RenderScreensTests" },
  { id: "mac-settings", title: "Settings", app: "Mac", design: { file: "updates.html", target: ".settings-window" }, built: "settings-mac", test: "RenderScreensTests" },
  { id: "mac-result", title: "Result / ship", app: "Mac", design: { file: "result-ship.html", target: sec("Mac: Task result page", ".result-column") }, built: "fresh-mac", test: "RenderResultTests", note: "the result page only, in the design's state (900 pt wide as a sheet; the design's column is 1006 px)" },
  { id: "mac-ship-recipe", title: "Ship recipe (project settings)", app: "Mac", design: { file: "result-ship.html", target: sec("Mac: Project settings — Ship recipe", ".settings-window") }, built: "ship-recipe-mac", test: "RenderResultTests", note: "the sheet as the app shows it (600 by 560 pt, scrolling: its extra fields sit below the first screen)" },
  { id: "mac-sent-back", title: "Sent back", app: "Mac", design: { file: "sent-back.html", target: sec("Mac: Task result page after sending back", ".result-column") }, built: "sent-mac", test: "RenderResultTests", note: "the result page only" },
  { id: "mac-before-send", title: "Before sending (comments, Send back box)", app: "Mac", design: { file: "sent-back.html", target: sec("Mac: Before sending — comments, Send back box and failure state", ".settings-window") }, built: "before-mac", test: "RenderResultTests", note: "the render is the page only, not the window around it" },
  { id: "mac-send-box", title: "Send back box", app: "Mac", design: { file: "sent-back.html", target: sec("Mac: Before sending — comments, Send back box and failure state", "#send-back-box") }, built: "sendbox-comments", test: "RenderResultTests" },
  { id: "mac-schedules", title: "Schedules", app: "Mac", design: { file: "setup-schedules-phone.html", target: sec("Mac: Schedules screen and New schedule sheet", ".schedules-list-pane"), hide: "#new-schedule-form" }, built: "schedules-mac", test: "RenderSchedulesTests", note: "the list only" },
  { id: "mac-schedule-sheet", title: "New schedule sheet", app: "Mac", design: { file: "setup-schedules-phone.html", target: "#new-schedule-form" }, built: "schedules-sheet", test: "RenderSchedulesTests" },
  { id: "mac-talk", title: "Talk: a project's conversation", app: "Mac", design: { file: "orch-a.html", target: ".app-window", click: '[data-view="kiln"]' }, built: "talk-mac", test: "RenderScreensTests" },
  { id: "mac-talk-done", title: "Talk: a finished task", app: "Mac", design: { file: "orch-a.html", target: ".app-window", click: '[data-view="demo"]' }, built: "talk-done-mac", test: "RenderScreensTests" },
  { id: "mac-talk-atlas", title: "Talk: Atlas queued", app: "Mac", design: { file: "orch-a.html", target: ".app-window", click: '[data-view="atlas"]' }, built: "talk-atlas-mac", test: "RenderScreensTests" },
  { id: "mac-talk-orchard", title: "Talk: Orchard waiting on you", app: "Mac", design: { file: "orch-a.html", target: ".app-window", click: '[data-view="orchard"]' }, built: "talk-orchard-mac", test: "RenderScreensTests" },
  { id: "mac-talk-abacus", title: "Talk: Abacus failed", app: "Mac", design: { file: "orch-a.html", target: ".app-window", click: '[data-view="abacus"]' }, built: "talk-abacus-mac", test: "RenderScreensTests" },
  { id: "mac-orch-inbox", title: "Inbox as the orchestrator window draws it", app: "Mac", design: { file: "orch-a.html", target: ".app-window", click: '[data-view="inbox"]' }, built: "orch-inbox-mac", test: "RenderScreensTests", note: "the app's Inbox is the card screen of updates.html, not orch-a's task list" },
  { id: "mac-orchestrator", title: "Orchestrator chat", app: "Mac", design: { file: "orch-a.html", target: ".app-window", css: ".js-animate .msg-item{animation:none!important;opacity:1!important;transform:none!important}" }, built: "orchestrator-mac", test: "RenderScreensTests" },
  { id: "mac-status", title: "Status (suggested statuses, filters, archived)", app: "Mac", design: { file: "status.html", target: ".app-window" }, built: "status-mac", test: "RenderScreensTests" },
  { id: "mac-status-states", title: "Status: Reactivate banner, bulk-select bar, undo notice", app: "Mac", design: { file: "status.html", target: ".app-window" }, built: "status-states-mac", test: "RenderScreensTests", note: "built to an approved plan step, no design yet: \"Project status you set and rules keep up to date: archive or mark inactive in one step (several at once, with Undo), set-aside projects folded away…\". All three exist in the app; the bulk bar wraps its buttons where the design cuts \"Set status…\" off" },
  { id: "mac-sidebar", title: "Sidebar", app: "Mac", design: { file: "orch-a.html", target: ".sidebar", css: "@media all{.sidebar{display:flex!important;width:240px!important;padding:16px 14px!important}}" }, built: "sidebar-mac", test: "RenderScreensTests" },
  { id: "mac-picture-question", title: "Question with a picture for each answer", app: "Mac", built: "picture-question-mac", test: "RenderScreensTests" },
  { id: "mac-composer-attach", title: "Message box with attachments", app: "Mac", design: { file: "setup-schedules-phone.html", target: sec("Mac: Message composer with attachments", ".settings-window") }, test: "none", note: "the paperclip is built (see the Orchestrator chat and Talk); chips and drag-to-drop are built but not rendered here" },
  { id: "mac-tools", title: "Connected tools (project settings)", app: "Mac", design: { file: "setup-schedules-phone.html", target: sec("Mac: Connected tools and Your rules and skills", ".pair-row > aside:nth-of-type(1)") }, built: "tools-mac", test: "RenderToolsTests", note: "the Project Settings sheet (822 by 590 pt) with Connected tools above the Ship recipe; fixture servers are made up" },
  { id: "mac-rules", title: "Your rules and skills (Settings)", app: "Mac", design: { file: "setup-schedules-phone.html", target: sec("Mac: Connected tools and Your rules and skills", ".pair-row > aside:nth-of-type(2)") }, built: "rules-mac", test: "RenderToolsTests", note: "the Settings window (⌘,) without its title bar; the other Settings sections sit above and below" },
  { id: "mac-chats-list", title: "Claude Code chats: list", app: "Mac", built: "chats-list-mac", test: "RenderScreensTests" },
  { id: "mac-chat-sheet", title: "Claude Code chats: one chat", app: "Mac", built: "chat-sheet-mac", test: "RenderScreensTests" },
  // iPhone
  { id: "iphone-shell", title: "Shell and tab bar (More)", app: "iPhone", design: { file: WBC, target: phone("iPhone: More") }, built: "whole-more", test: "RenderPhoneWholeTests" },
  { id: "iphone-inbox", title: "Inbox", app: "iPhone", design: { file: WBC, target: phone("iPhone: Inbox") }, built: "whole-inbox", test: "RenderPhoneWholeTests" },
  { id: "iphone-costs", title: "Costs", app: "iPhone", design: { file: WBC, target: phone("iPhone: Costs") }, built: "whole-costs", test: "RenderPhoneWholeTests" },
  { id: "iphone-work", title: "Work", app: "iPhone", design: { file: WBC, target: phone("iPhone: Work") }, built: "whole-work", test: "RenderPhoneWholeTests" },
  { id: "iphone-board", title: "Board", app: "iPhone", design: { file: WBC, target: phone("iPhone: Board") }, built: "whole-board", test: "RenderPhoneWholeTests" },
  { id: "iphone-how", title: "How it works", app: "iPhone", design: { file: WBC, target: phone("iPhone: How it works") }, built: "whole-how", test: "RenderPhoneWholeTests" },
  { id: "iphone-chats", title: "Chats", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Project chat list") }, built: "chats-iphone", test: "RenderPhoneIOSTests", note: "drawn in the iOS Simulator. Tab bar: this design draws 3 tabs (Chats, Schedules, Inbox), so Schedules is in the design. The built bar has a 4th, More, which design/juice/work-board-costs.html draws" },
  { id: "iphone-orchestrator", title: "Orchestrator chat", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Orchestrator chat") }, built: "orchestrator-iphone", test: "RenderPhoneIOSTests", note: "drawn in the iOS Simulator" },
  { id: "iphone-project-chat", title: "Project chat", app: "iPhone", built: "project-chat-iphone", test: "RenderPhoneIOSTests", note: "drawn in the iOS Simulator" },
  { id: "iphone-layout-orchestrator-17", title: "Layout check: orchestrator chat, no tab bar under it (iPhone 17)", app: "iPhone", built: "shell-orchestrator-iphone17", test: "RenderPhoneIOSTests", note: "no design: this checks the message box sits at the screen's bottom, as the design draws it, with no tab bar under a pushed chat" },
  { id: "iphone-layout-orchestrator-se", title: "Layout check: orchestrator chat, no tab bar under it (iPhone SE)", app: "iPhone", built: "shell-orchestrator-iphoneSE", test: "RenderPhoneIOSTests" },
  { id: "iphone-tools", title: "Connected tools", app: "iPhone", design: { file: "setup-schedules-phone.html", target: sec("Mac: Connected tools and Your rules and skills", ".pair-row > aside:nth-of-type(1)") }, built: "whole-tools", test: "RenderPhoneWholeTests", note: "the Mac design's list (it has no iPhone design), built as a project chat's page from the hub's MCP server list; the line under each name says how the server runs, the only fact the hub holds. The select sits beside the name where it fits and under it where it does not (a held item); the page keeps the design's 22 pt padding and 16 pt gap" },
  { id: "iphone-rules", title: "Your rules and skills", app: "iPhone", design: { file: "setup-schedules-phone.html", target: sec("Mac: Connected tools and Your rules and skills", ".pair-row > aside:nth-of-type(2)") }, built: "more-rules-iphone", test: "RenderPhoneIOSTests", note: "the Mac design's card (it has no iPhone design), under Notifications on More, switched by the hub's own setting and counting the dry run's skills" },
  { id: "iphone-layout-project-17", title: "Layout check: project chat, no tab bar under it (iPhone 17)", app: "iPhone", built: "shell-project-iphone17", test: "RenderPhoneIOSTests", note: "the first message no longer meets the title row; the system back button is the bar above the header" },
  { id: "iphone-layout-project-se", title: "Layout check: project chat, no tab bar under it (iPhone SE)", app: "iPhone", built: "shell-project-iphoneSE", test: "RenderPhoneIOSTests" },
  { id: "iphone-layout-tools-17", title: "Layout check: Connected tools (iPhone 17)", app: "iPhone", built: "shell-tools-iphone17", test: "RenderPhoneIOSTests", note: "no design: this checks the page fits the screen and no name or line is cut" },
  { id: "iphone-layout-tools-se", title: "Layout check: Connected tools (iPhone SE)", app: "iPhone", built: "shell-tools-iphoneSE", test: "RenderPhoneIOSTests" },
  { id: "iphone-layout-result-17", title: "Layout check: Result page above the tab bar (iPhone 17)", app: "iPhone", built: "shell-result-iphone17", test: "RenderPhoneIOSTests", note: "the action bar ends above the tab bar" },
  { id: "iphone-layout-result-se", title: "Layout check: Result page above the tab bar (iPhone SE)", app: "iPhone", built: "shell-result-iphoneSE", test: "RenderPhoneIOSTests" },
  { id: "iphone-result", title: "Result", app: "iPhone", design: { file: "result-ship.html", target: phone("iPhone: Task result page"), css: PHONE_FULL }, built: "whole-result", test: "RenderPhoneWholeTests", note: "the whole screen on an iPhone 17 (header, page cut at the screen's bottom, action bar; no tab bar, as the design draws none), in the design's state, reached from a chat (no tab bar, the system's back button), with three made-up screenshots" },
  { id: "iphone-sent-back", title: "Result: sent back", app: "iPhone", design: { file: "sent-back.html", target: phone("iPhone: Task result page after sending back"), css: PHONE_FULL }, built: "whole-sent", test: "RenderPhoneWholeTests", note: "the whole screen on an iPhone 17, as for Result" },
  { id: "iphone-schedules", title: "Schedules", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Schedules list") }, built: "whole-schedules", test: "RenderPhoneWholeTests" },
  { id: "iphone-settings", title: "Settings (notifications switch, push off)", app: "iPhone", built: "phone-more-off", test: "RenderPhoneShellTests", note: "the iPhone has no settings screen of its own: the switch sits on More" },
  { id: "iphone-lock", title: "Lock-screen notification", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Lock-screen notification") }, test: "none", note: "system UI: not renderable from the app" },
];

const args = process.argv.slice(2);
const pageOnly = args.includes("--page");
const onlyIds = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
for (const id of onlyIds ?? []) if (!screens.some((s) => s.id === id)) throw new Error(`--only: no screen "${id}"`);
const builtDir = join(proof, "built");
const designDir = join(proof, "design");
mkdirSync(builtDir, { recursive: true });
mkdirSync(designDir, { recursive: true });

// The page's images are JPEGs (quality 65): the PNGs of these 60 screens came to 12 MB.
function toJpeg(png: string) {
  execFileSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "65", png, "--out", png.replace(/\.png$/, ".jpg")], { stdio: "ignore" });
  rmSync(png);
}

// 1. Built screens.
function renderBuilt(only?: Screen[]) {
  const tmp = mkdtempSync(join(tmpdir(), "hecate-render-"));
  // A subset re-runs just the test files its screens name (the iPhone Simulator one only if one of them is in it).
  const files = only ? [...new Set(only.filter((s) => s.built && s.test !== "none").map((s) => s.test))] : [];
  const simFiles = ["RenderPhoneIOSTests", "RenderPhoneWholeTests"];
  const mac = files.filter((t) => !simFiles.includes(t));
  const wantSim = !only || files.some((t) => simFiles.includes(t));
  if (!only || mac.length) {
    console.log("Mac renders…");
    execFileSync("swift", ["test", "--package-path", join(root, "app", "UI"), "--filter", only ? mac.join("|") : "Render"], {
      env: { ...process.env, HECATE_RENDER_DIR: tmp }, stdio: "inherit",
    });
  }
  // The iPhone renders run headless in an iOS Simulator (xcodebuild boots only that one device, never Simulator.app).
  // Chats and the orchestrator come from the first device; the screens with the tab bar under them run on two device
  // types (a tall iPhone 17 and a small iPhone SE) to show the layout holds on both.
  const devices: [string, string, string[]][] = [
    [SIM, "iPhone-17", ["renderPhoneChatsAndOrchestrator()", "renderPhoneShellOnDevice()", "RenderPhoneWholeTests/renderWholeScreens()"]],
    [`${SIM}-se`, "iPhone-SE-3rd-generation", ["renderPhoneShellOnDevice()"]],
  ];
  if (wantSim) console.log("iPhone renders (iOS Simulator, headless)…");
  for (const [name, type, tests] of wantSim ? devices : []) {
    let simId: string | undefined;
    try {
      const list = execFileSync("xcrun", ["simctl", "list", "devices"], { encoding: "utf8" });
      let id = list.split("\n").find((l) => l.includes(`${name} (`))?.match(/\(([0-9A-F-]{36})\)/)?.[1];
      id ??= execFileSync("xcrun", ["simctl", "create", name, `com.apple.CoreSimulator.SimDeviceType.${type}`, "com.apple.CoreSimulator.SimRuntime.iOS-27-0"], { encoding: "utf8" }).trim();
      simId = id;
      execFileSync("xcodebuild", ["test", "-scheme", "HecateUI", "-destination", `platform=iOS Simulator,id=${id}`,
        ...tests.map((t) => `-only-testing:HecateUITests/${t}`), "CODE_SIGNING_ALLOWED=NO"], {
        cwd: join(root, "app", "UI"), stdio: "ignore",
        env: { ...process.env, TEST_RUNNER_HECATE_RENDER_DIR: tmp, TEST_RUNNER_HECATE_RENDER_DEVICE: type === "iPhone-17" ? "iphone17" : "iphoneSE" },
      });
    } catch (e) {
      console.warn(`iPhone Simulator renders on ${name} failed; keeping the PNGs already in built/:`, (e as Error).message);
    } finally {
      // Only this device: other simulators may be in use by something else.
      if (simId) try { execFileSync("xcrun", ["simctl", "shutdown", simId], { stdio: "ignore" }); } catch { /* already off */ }
    }
  }
  const have = new Set(readdirSync(tmp));
  const wanted = new Set(screens.flatMap((s) => (s.built ? [`${s.built}.jpg`] : [])));
  if (!only) for (const f of readdirSync(builtDir)) if (!wanted.has(f)) rmSync(join(builtDir, f));
  for (const s of only ?? screens) {
    if (!s.built) continue;
    if (have.has(`${s.built}.png`)) copyFileSync(join(tmp, `${s.built}.png`), join(builtDir, `${s.built}.png`));
    else console.warn(`no render for ${s.built}`);
  }
  // The renders are 2x with blank rows under the screen: trim them and halve to 1x (the design shots are 1x).
  const fresh = readdirSync(builtDir).filter((f) => f.endsWith(".png")).map((f) => join(builtDir, f));
  if (fresh.length) execFileSync("swift", [join(proof, "shrink.swift"), ...fresh], { stdio: "inherit" });
  fresh.forEach(toJpeg);
  rmSync(tmp, { recursive: true, force: true });
}

// 2. Designs: Chrome loads a copy of the file with a script that (pass 1) reports the target's size, then (pass 2)
// pins the target at the page's top left over a plain cover, so a window of exactly that size shows only it.
const script = (d: Design, mode: "measure" | "shoot", w = 0, h = 0) => `<script>
addEventListener("load", async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await document.fonts.ready;
  ${d.css ? `document.head.insertAdjacentHTML("beforeend", "<style>" + ${JSON.stringify(d.css)} + "</style>");` : ""}
  ${d.hide ? `document.querySelectorAll(${JSON.stringify(d.hide)}).forEach((e) => (e.style.display = "none"));` : ""}
  ${d.click ? `document.querySelector(${JSON.stringify(d.click)})?.click(); await sleep(300);` : ""}
  const el = document.querySelector(${JSON.stringify(d.target)});
  if (!el) { document.title = "NOTFOUND"; return; }
  ${mode === "measure"
    ? `const r = el.getBoundingClientRect(); document.title = JSON.stringify([Math.ceil(r.width), Math.ceil(r.height)]);`
    : `const cover = document.createElement("div");
       cover.style.cssText = "position:fixed;inset:0;z-index:2147483646;background:" + getComputedStyle(document.body).backgroundColor;
       document.body.append(cover);
       el.style.cssText += ";position:fixed;left:0;top:0;margin:0;width:${w}px;height:${h}px;z-index:2147483647";
       document.documentElement.style.overflow = "hidden";`}
});
</script>`;

// Headless Chrome sometimes exits non-zero (a display-link warning) after doing its work: its output is used all the same.
async function chrome(extra: string[], profile: string) {
  const args = ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${profile}`, "--virtual-time-budget=6000", ...extra];
  try {
    return await run(CHROME, args, { maxBuffer: 1 << 26 });
  } catch (e) {
    const { stdout = "", stderr = "" } = e as { stdout?: string; stderr?: string };
    return { stdout, stderr };
  }
}

async function shootDesign(s: Screen, scratch: string) {
  const d = s.design!;
  const src = join(juice, d.file);
  const html = (await import("node:fs")).readFileSync(src, "utf8");
  const base = `<base href="${pathToFileURL(juice).href}/">`;
  const page = (mode: "measure" | "shoot", w = 0, h = 0) => {
    const f = join(scratch, `${s.id}-${mode}.html`);
    writeFileSync(f, html.replace("<head>", `<head>${base}`).replace("</body>", `${script(d, mode, w, h)}</body>`));
    return pathToFileURL(f).href;
  };
  const profile = join(scratch, `profile-${s.id}`);
  const { stdout } = await chrome(["--dump-dom", "--window-size=1440,1000", page("measure")], profile);
  const title = stdout.match(/<title>([^<]*)<\/title>/)?.[1].replaceAll("&quot;", '"') ?? "";
  if (!title.startsWith("[")) throw new Error(`${s.id}: target not found in ${d.file}`);
  const [w, h] = JSON.parse(title) as [number, number];
  await chrome([`--screenshot=${join(designDir, `${s.id}.png`)}`, "--force-device-scale-factor=1", `--window-size=${w},${h}`, page("shoot", w, h)], profile);
  if (!existsSync(join(designDir, `${s.id}.png`))) throw new Error(`${s.id}: Chrome wrote no screenshot`);
  toJpeg(join(designDir, `${s.id}.png`));
}

async function renderDesigns() {
  const scratch = mkdtempSync(join(tmpdir(), "hecate-design-"));
  const queue = screens.filter((s) => s.design && (!onlyIds || onlyIds.includes(s.id)));
  let failed = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      try { await shootDesign(s, scratch); console.log("design", s.id); } catch (e) { failed++; console.warn((e as Error).message); }
    }
  }));
  rmSync(scratch, { recursive: true, force: true });
  if (failed) console.warn(`${failed} design shots failed`);
}

// 3. The page.
// What still differs, biggest first (from the independent check of the first version, and what was read in the code).
// Edit this list when a lane fixes one.
const known: string[] = [
  "Mac Status: the suggestions card gap is fixed (the list is as tall as its rows, up to six). The Reactivate banner, bulk-select bar and undo notice are in the app (built to an approved plan step, no design yet: \"Project status you set and rules keep up to date: archive or mark inactive in one step (several at once, with Undo), set-aside projects folded away and left alone by the orchestrator, quiet ones suggested inactive, a first pass of suggestions for all your projects\") and are rendered in \"Status: Reactivate banner, bulk-select bar, undo notice\". Still different: the design shows the suggestions card on a project's page, the app puts it on the Orchestrator chat; the design's bulk bar cuts \"Set status…\" off, the app wraps its buttons; four suggestion rows in the design, two here (test-data count).",
  "Mac Orchestrator composer, built to an approved plan step, no design yet: the microphone beside the attach button and the hold-right-⌥ hint (\"Speak into the message box: hold a key to talk, recognised on your Mac (needs your Allow once)\"); the speaker toggle in the header (\"Replies read aloud, and you can cut them off\"); \"Automatic\" in place of a named model (\"The orchestrator's model and each task's model shown and pickable, chosen for you by default\"). Attach works in a project's message box (files go to the hub's task attachments); in the orchestrator's it sends them too (the hub keeps them with the message, the orchestrator sees their names and passes them to the tasks it starts). Stop shows only while the orchestrator is in a turn (the hub reports it) and stops that turn; idle shows Send, as the design's own script does.",
  "Not matched, feature not built: the composer's \"Ask before edits\" mode picker, \"/ commands\" and \"@ file mentions\" (the app has none of them; the hints in their place are the voice key and new line).",
  "Mac Orchestrator tool cards and task rows. Matched: the task rows read \"working · 3 min · $0.31\" (the time counts from when the runner took the task up, the hub's claimedAt; an older hub that doesn't send it falls back to when the task was made). Different, because the render shows only what the live app can produce: the tool cards carry the titles and detail lines the hub writes (\"Started agent in Kiln\" with the task's objective and acceptance, \"Read Kiln's progress\" with \"working: Fix failing parser tests\"), where the design's cards are richer (\"Read Kiln's progress: 2 failing → 0 failing\", \"session: kiln-04 · branch: fix/parser-edge-cases · model: sonnet-5.5\", \"pytest tests/parser — 48 passed in 1.42s (patched tokenizer.py:118)\"). The hub does not know test counts, branches or sessions, so those lines would be a new feature. The design's \"queued · waits for Kiln\" reads just \"queued\" here: it needs a dependency link between tasks that the hub doesn't record, and a dependency link would be a new feature (two independent tasks can queue behind a busy runner, so a guess from request order would sometimes be false). The model is not in the task row; it shows in the project's header and message box. Message times read 9:36 PM where the design says 13:27: allowed, a locale and clock format that follows the system 12/24-hour setting.",
  "Mac sidebar: Orchestrator reads \"now\" while it or a task works (or answered in the last minute), as the design does; project rows use orch-a's 8 pt dot and 9 pt gap (status.html's 7 pt dot and 8 pt gap while a checkbox shows); Inbox sits straight after the projects. The filter chips wrap onto more lines, as status.html's strip does. Added, built to approved plan steps, no design yet: the filter chips and the Archived fold (the project-status step: \"set-aside projects folded away and left alone by the orchestrator\"), Schedules (\"Schedules: run a task at a set time or on a repeat\"), Work (\"Work screen: each request, the tasks started for it and where each is, with stop, retry and change the plan in place\") and How it works (\"How it works screen: the loop and the harness from your live settings, each rule marked enforced or guidance\"); Board has its own design in work-board-costs.html. Costs reads $25.00 where the design says $25 (real value). The three window buttons at the top left are system window chrome: offscreen renders have no title bar, so they are not drawn here (true of every Mac render on this page).",
  "Mac Inbox: the header counts what is waiting (\"1 question · 3 approvals\"; updates.html says \"2 notices · 1 question\" because it also has update notes, shown when there are some) and a \"Questions\" divider sits above the first question, never above an approval. The iPhone Inbox has neither (the phone drawing has no subtitle or divider). \"Snooze 1h\" is back on questions, as updates.html draws it (POST /v1/inbox/:id/snooze; the hub hides a snoozed question for an hour from the list, the project's waiting count, stale items and the orchestrator's count). \"Use all suggestions\" stays: it answers open questions with their suggested answers, and is drawn in work-board-costs.html (iPhone Inbox) and b1-mac.html, not in updates.html. The \"Inbox as the orchestrator window draws it\" shot (orch-a.html) is a different screen, a short list of the waiting approvals inside the orchestrator window; the app has one Inbox, the card screen of updates.html, so the app shows that in both places and the orch-a list is not built.",
  "Talk (a project's conversation), matched to orch-a.html: the \"← Back to Orchestrator\" link, the agent's text, a finished tool call open with the design's tick and its result line, the approval card inline, and the header subtitle's parts (\"3 min · $0.31\" for a working task). Different: Orchard's approval reads \"Deny (suggested)\" where the design has a plain \"Deny\" (the hub always names a suggested answer), and a queued task's header says only \"Queued\" where the design adds \"· waits for Kiln\" (no dependency link in the hub, see the Orchestrator entry). The design omits these, which are real features or real information the app keeps: the task's brief as a bubble at the top (it shows what was asked; for Atlas the app shows the brief where the design shows made-up agent copy, \"Queued by Orchestrator. Waiting for Kiln's check…\", which the hub never writes); the \"Working…\" and \"Waiting on you\" line under the transcript; the Failed row and the header's Retry button on a failed task; the project's cost beside the model in the header when the task is not running; and, in the header, the Chats button, the Ship recipe button, the status pill and the microphone, each a request of his from the plan's step list (\"Your Claude Code chats both ways: …\", \"Ship it: a per-project recipe Hecate may run after a task passes …\", \"Project status you set and rules keep up to date: …\", \"Speak into the message box: hold a key to talk, recognised on your Mac (needs your Allow once)\"). The pill says the status word (\"Working\", \"Queued\", \"Failed\"), so the subtitle leaves it out where the design writes \"working · 3 min\" in full; the header's right side shows \"Automatic\" where the design shows a model name (\"The orchestrator's model and each task's model shown and pickable, chosen for you by default\"). The design's Kiln view has no approval card (it is in the orchestrator view); the app shows an open approval under the project it belongs to, and the render leaves it out for Kiln.",
];

// What differs between the designs and the built app. Four lists: what this pass fixed, what is allowed (each one of: a real
// hub value, a test data count, or system chrome), what is known (the Mac screens' notes) and what is open. Open holds three
// "Held for his decision" items; everything else is "Built to an approved plan step, no design yet: <step>" (a feature a
// dashboard plan step he approved asks for) or "Differs from design, <reason>". Edit them when a lane fixes or adds something.
const fixed: string[] = [
  "Type weight: the built text was heavier than the design's. Cause: the Mac's font smoothing (CoreGraphics thickens stems) against the designs' -webkit-font-smoothing: antialiased. Measured below; the app now draws with smoothing off (DesignTextRendering in LookAFonts.swift), and a stem at 13 px is 1.14 px, the design's.",
  "Result, Mac: the render's data shows what the design shows: 5 files, 3 screenshots (made-up pictures), a comment on line 15, the Ship history (a passed ship of 4 steps, Yesterday) and the red \"Refused: privacy check\" card (3 days ago). Result, iPhone: three files, three made-up screenshots and no comment, as the phone design draws; its Ship section lies below the screen's cut. All of these exist in the app; none was missing from it, only from the render's data.",
  "Result, Mac: the Close button is gone. The page is a sheet; Esc dismisses it (a hidden Esc button keeps that certain). There is no visible way to dismiss it: the design draws the result as a pane, which would be a change to the Mac shell (another lane's file).",
  "Result, iPhone: the header (project dot and name, age and commit, title) was already built and matches the design; checked in the render. Changed to match the design: no \"Verdict\" title over the card, and the diff's line reads \"Swipe →\".",
  "Result: each check shows how long it took (\"4.2s\"), as the design does. The runner times each check command, the hub passes it in the result (ms), and the fixture has the design's 4.2s and 11.8s. Results made before this show no time.",
  "Result, Mac and iPhone: Send back is now the design's dialog, inline under the header at the column's width (12 pt corner, hairline edge, no shadow), not a native popover. Cancel and a successful send close it; sending behaves as before.",
  "Ship recipe sheet: now rendered (it was not), from made-up data without the hub, at the design's 822 by 590 pt. The sheet's own Close button is gone: its header now draws the design's three window dots (the first closes the sheet, the others are only drawn, since a sheet has no window controls) and Esc closes it.",
  "Result, Mac: Esc with the Send back box open closes the box and keeps the note and the unsent comments; only Esc with no box open dismisses the sheet (the logic is tested; the key itself was not driven in a live window). The box stays on screen while a send is in flight, with Send disabled inside it.",
  "Result, Mac: with comments written the Diff section reads \"Diff · Unsent comments\" and \"N not sent yet\", as sent-back.html draws it.",
  "Refused card: the file path (docs/setup.md:14) is now set in the design's code chip (its .mono-sha: 11 px mono, #171918, a 1 px edge, 4 pt corner, 1 by 6 padding). The words wrap around it.",
  "iPhone Result: the render uses the design's phone strings (verdict text and four short checks), no \"Acceptance:\" prefix on the phone's checks (the Mac design keeps it, so the Mac keeps it), three files, a four-line diff with the design's hunk header, the three screenshot thumbnails, and no draft comment, as the phone design draws them.",
  "Mac \"Before sending\" is rendered with the Send back dialog open inline in the page, which is the design's state in context. The design's screen shows only the diff under the dialog; the app's page keeps its other sections.",
  "Render defect: the magenta border on the Send back box image. Cause: the test framed the box on LookA.window, a themed colour token that draws magenta where no theme is set; the earlier box filled its frame, so it never showed, and the padding I added exposed it. It now uses the fixed window colour.",
  "iPhone Orchestrator: the header is the design's (dot, left-aligned title and subtitle, the model at the right in the design's grey, a hairline below), not in the navigation bar, where the model name was dark on dark. The tasks it started are no longer a card under each request (setup-schedules-phone.html draws none); its steps are tool rows with the design's terminal and check icons, in the hub's own step titles (\"Started agent in Kiln\", \"Read Kiln's progress\").",
  "iPhone Orchestrator and Project chat: the message box has the design's attach button at the left and its send arrow; a short conversation starts at the top, as the design draws it; no tab bar under a pushed chat.",
  "iPhone Project chat header: only the task's model and a menu (Ship recipe, Connected tools) remain. The cost and Project details that were there have no design and no ask here. Retry is drawn in work-board-costs.html and stays reachable on iPhone from Board and Work (the Mac's Retry differs from design: the Mac design draws none; it is kept because of the approved plan step \"Start, stop and retry tasks in the app\"); Project details, an app-made page, is no longer reachable from a phone chat and no iPhone design draws a route to it.",
  "iPhone: Connected tools (a project's page) and Your rules and skills (a card on More) are built from the hub's own data (the MCP server list and each project's choices, and the rules switch with its dry run), read and written through the routes the hub already has.",
  "iPhone chat boxes keep their attached files in the store beside the text, so a refused send after the chat closed gives both back (tested).",
  "iPhone Chats: each row shows its time (the project's last activity), and the Orchestrator's dot is blue and pulsing while it thinks or has open tasks, as the design draws it.",
  "iPhone Project chat: the first message used to draw over the title row (it passed under the transparent navigation bar). The header is now a solid view above the transcript; the layout checks show it on an iPhone 17 and an iPhone SE.",
  "iPhone: the message boxes and the Result page's action bar were under the tab bar (an inset on the tab container does not reach pushed pages). The bar now has its own row (PhoneShellLayout), checked on an iPhone 17 and an iPhone SE.",
];

// [reason, what differs]
const allowed: [string, string][] = [
  ["real values", "Sidebar: Costs shows $25.00 where the design says $25."],
  ["real values", "How it works: card footers and copy are the hub's real values (the list is in design/juice/MANIFEST.md, under \"Differences from the design\")."],
  ["test data", "Result diff: the file bar counts (+8 -1) come from the short diff in the render's data; the design says +46 -6, which is the file list's count for that file."],
  ["test data", "iPhone Result: the design says Files changed (5) over three rows; the render has three files, so it says (3). The diff's rows are numbered as the design numbers them (the hunk -12,5 +12,9 with one context line). iPhone Sent back: the render has no Files changed list, as the design's frame draws none; the app shows the list when a task has files."],
  ["test data", "Mac Settings: 3 updates where the design has 5."],
  ["system chrome", "The iPhone design frames' status bar, island and home indicator are not drawn in the renders."],
  ["real hub value (type)", "iPhone Connected tools: the design's line under each name (\"Issues & cycles\") is the way the server runs (\"Runs on this Mac\" or \"Remote server\"), the only fact the hub holds about a server."],
  ["real hub value", "Mac Connected tools: the sub-line of each row is how the server runs (\"Runs on this Mac\", \"Remote server\"), where the design has a description; the hub has no description. Servers no longer in his setup are not listed (the hub keeps their choice, and it grants nothing). \"4 connected\" counts the servers in his setup, as the design does (Calendar is off and the count still says 4)."],
  ["test data", "Mac Connected tools: the list is as long as his setup; the render has four made-up servers (Orchard, Notebook, Atlas, Meridian), as the design draws four."],
  ["test data", "Mac Your rules and skills: the card's second line is the dry run's real counts, which the hub derives from the file list. The render's list has 2 skills and 1 rule, so it reads \"2 skills · 1 rule from your Claude setup\" where the design says \"12 skills · rules from your Claude setup\"."],
];

const open: string[] = [
  "Held for his decision: the stacked picker rows on iPhone. Connected tools has no iPhone design; on narrow widths (360 and 402 pt, with the design's 22 pt page padding) every row puts the select under the name; the side-by-side row is built but no render here shows it.",
  "Held for his decision: the rules warning on iPhone. Under the Your rules and skills card on More the app repeats the Mac's warning (the filter is a heuristic; the list of what is copied is on the Mac). The design draws neither the card on iPhone nor the warning.",
  "Held for his decision: the group of iPhone features with no drawn design: the Connected tools page reached from the project chat's menu, the Ship recipe entry in that menu, and the Ship section on the Result page (history, steps, refusals). Nearest plan steps (dashboard phases/hecate): \"Workers know your setup: your rules and skills, chosen connected tools, files and images attached to a task\" and \"Ship it: a per-project recipe Hecate may run after a task passes (build, install, deploy, push), a Ship button, auto-ship off by default and never to a public repo\"; neither says iPhone, and neither is his own words.",
  "Built to an approved plan step, no design yet: \"Work screen: each request, the tasks started for it and where each is, with stop, retry and change the plan in place\" and \"How it works screen: the loop and the harness from your live settings, each rule marked enforced or guidance\". The Mac sidebar has extra rows (Work, Board, How it works, Schedules) beyond the design's.",
  "Built to an approved plan step, no design yet: \"Project status you set and rules keep up to date: archive or mark inactive in one step (several at once, with Undo), set-aside projects folded away…\". Sidebar status filters, the Status screen's suggestions, filters and archive, and the status pill in Talk's header.",
  "Built to an approved plan step, no design yet: \"Your Claude Code chats both ways: your real projects in Hecate, a project's chats listed and continued there…\". Talk's header has a Chats button; the Claude Code chats list and chat have no design.",
  "Built to an approved plan step, no design yet: \"Speak into the message box: hold a key to talk, recognised on your Mac (needs your Allow once)\". Talk's message box has a microphone.",
  "Built to an approved plan step, no design yet: \"Ship it: a per-project recipe Hecate may run after a task passes (build, install, deploy, push), a Ship button, auto-ship off by default…\". Talk's header has a Ship recipe button; the recipe sheet has fields the design lacks (variables passed to steps, emails allowed, screenshot command) above the auto-ship switch.",
  "Built to an approved plan step, no design yet: \"Schedules: run a task at a set time or on a repeat\". The sheet has an extra Day picker and the rows show shorter last-run details.",
  "Built to an approved plan step, no design yet: \"A shortcuts list you can open in the app, and more shortcuts\". The shortcuts sheet (⌘/) has no design.",
  "Built to an approved plan step, no design yet: \"The orchestrator's model and each task's model shown and pickable, chosen for you by default\". iPhone Orchestrator: the model at the header's right is the real one (\"Automatic\" by default) with a chevron and a menu; the design draws a plain name (\"Sonnet 5.5\"). A project chat shows its task's model there too.",
  "Built to an approved plan step, no design yet: \"Workers know your setup: your rules and skills, chosen connected tools, files and images attached to a task (copying your rules and skills is off until you turn it on in Settings)\". On iPhone the attach button sends files (up to 6, 5 MB each, 15 MB in all) and the orchestrator passes them to the tasks it starts; the design draws the button only. The Your rules and skills card on More is the Mac's switch card.",
  "Built to an approved plan step, no design yet: \"Workers know your setup…\" (Mac). Navigation into Connected tools and Your rules and skills: the design places both (setup-schedules-phone.html:1893) but draws no button into Project Settings, so the project header's Ship recipe button opens the one Project Settings sheet with Connected tools at its top, and the rules section sits in Settings between Updates and Recent updates. Mac Your rules and skills keeps more than the design's switch card: the \"Off by default… every worker can read the copies\" statement, the amber note that the secret filter is a heuristic, and the lists of files copied and left out. Each tools change is saved at once; a refused save puts back the last list the hub confirmed.",
  "Built to an approved plan step, no design yet: \"Work screen: each request, the tasks started for it and where each is, with stop, retry and change the plan in place\". iPhone Work: the Passed and Failed pills on finished tasks and the \"Change the plan\" button under a request; the design draws a task's state by its dot, loop stepper and buttons only. A finished or failed task's row opens its result (a tap on the row; a failed task has no Result button).",
  "Built to an approved plan step, no design yet: \"Screenshots as proof on the result page, and comments on a screenshot or diff line that send the task back\". iPhone Sent back: the context row under \"Sent back\" (the task note and the diff comment, with the file and line) and the \"Sent ·\" stamp on each comment.",
  "Differs from design, back button and navigation bar (iPhone Orchestrator, project chat, Connected tools, Result and Sent back when reached from a chat, and the pages under More: Work, Board, Costs, How it works). The design draws only its own header and no way back (its chat is a tab's root). The app keeps the system's back button in a clear bar above the header, because a pushed page has no other way back; the header under it is drawn as the design draws it. The edge swipe goes back too.",
  "Differs from design, window title bars and traffic lights. The Mac Settings render has no title bar. The designs draw Settings and Project Settings with a centred title between window dots; the iPhone Connected tools page builds the title in the header under a system back button.",
  "Differs from design, Result note. Under Files changed the app adds \"Edits you make in this project while a task runs are included here and aren't marked.\" The hub cannot tell his edits from the agent's; the plan step \"A result page per task: … (edits you make during a task are included and stated as such, not detected)\" says so. The design does not draw the line.",
  "Differs from design, the two designs disagree. (1) Mac Result with a comment: result-ship.html draws the line-15 comment already sent (\"just now\") under the title Diff; sent-back.html draws unsent comments \"Not sent yet\" with a remove button under \"Diff · Unsent comments\" and \"2 not sent yet\". The app follows sent-back.html (the later one). (2) iPhone tab bar: setup-schedules-phone.html draws 3 tabs (Chats, Schedules, Inbox); work-board-costs.html draws 4 (More added, holding Work, Board, Costs, How it works and the notifications switch). The app builds 4.",
  "Differs from design, the placeholder wrench tile. The design draws a distinct icon per tool; the hub sends none, so every Connected tools row (Mac and iPhone) has the same neutral tile (a wrench on iPhone). A placeholder, not a hub value.",
  "Differs from design, lock-screen text. The push says only the project's name, a deliberate privacy choice; the lock-screen design (system UI, not renderable from the app) draws more.",
  "Differs from design, More's Notifications switch is off where the design draws it on (the render has no push permission).",
  "Differs from design, Result on the Mac: the page is 900 pt wide as a sheet; the design's column is 1006 px in a window beside the sidebar. Showing it as a pane waits for the Mac shell's merge.",
  "Differs from design, time: the renders use times relative to the moment of the run, so the \"x min ago\" texts hold still. Two things can't be held: the clock time on a message bubble follows the wall clock, and Updates notes read the real clock inside the views, so they cannot be given the fixed 2026-12-07 date the Inbox and Schedules renders use.",
  "Built to an approved plan step, no design yet: \"Chats and the orchestrator on iPhone, notifications there with answer buttons\". The iPhone project chat (header with the task's model and a menu, steps, approval cards, message box) and the iPhone's notifications switch, which sits on More, have no drawn screen of their own; they follow the Orchestrator chat's drawing.",
  "Built to an approved plan step, no design yet: \"Questions and choices with pictures answered inside Hecate, each with a default, so it can replace this dashboard\". The question card with pictures has no drawing.",
  "Differs from design, Schedules: the design's Atlas row says \"last passed\" in the meta line where the app says \"next in 20 hours\" (the hub's next run; the design repeats the status word, and its other two rows show the next run).",
];

// Directions Juice drew that were not picked, so no render exists for them (design/README.md, design/juice/MANIFEST.md).
const superseded: [string, string][] = [
  ["design/a.html", "Round one, direction A (\"Night console\"). Not picked."],
  ["design/b.html", "Round one, direction B (\"Plain iOS\"): picked on 6 Dec 2026 as the base, then taken further as b1, so b itself is superseded."],
  ["design/c.html", "Round one, direction C (\"Light with ink\"). Not picked."],
  ["design/juice/b1.html", "B taken further (the iPhone's first build). Superseded: the owner then picked look A (orch-a.html and the screens drawn \"in the same look as look A\"), which both apps now use."],
  ["design/juice/b2.html", "The same round as b1, plainer. Not picked."],
  ["design/juice/orch-b.html", "The second of three orchestrator-redesign directions. The owner picked A."],
  ["design/juice/orch-c.html", "The third of three orchestrator-redesign directions. The owner picked A."],
  ["design/juice/b1-mac.html, b1-mac-talk.html", "Not in the list given for this pass; the same case (B1 laid out for the Mac, replaced by look A's sidebar, orchestrator and conversation). Inferred from design/README.md, so marked as such."],
];


const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");

// The type-weight table, from weight.json (node design/proof/weight.ts), at 13 px: stem widths and ink in CSS px.
function weightTable() {
  const file = join(proof, "weight.json");
  if (!existsSync(file)) return "<p>Not measured yet: run <code>node design/proof/weight.ts</code>.</p>";
  const { rows } = JSON.parse(readFileSync(file, "utf8")) as { rows: { label: string; sample: Record<string, Record<string, number>> }[] };
  const line = (r: (typeof rows)[number]) => { const m = r.sample["13"]; return `<tr><td>${esc(r.label)}</td><td>${m.lStem.toFixed(2)}</td><td>${m.nStem.toFixed(2)}</td><td>${m.lInk.toFixed(1)}</td><td>${m.nInk.toFixed(1)}</td><td>${m.sentenceInk.toFixed(0)}</td></tr>`; };
  return `<p>The same Inter Regular lines at 13 px, light on the window colour, drawn in headless Chrome as the designs set them (antialiased) and by the app before and after the fix. Stem: width of the l and n stems (px). Ink: summed coverage of one glyph (px²) and of the sentence. The font file's own l stem is 180 of 2048 units (0.0879 em, read with CoreText), which is 1.14 px at 13 px.</p>
<table><tr><th></th><th>l stem</th><th>n stem</th><th>l ink</th><th>n ink</th><th>sentence ink</th></tr>${rows.map(line).join("")}</table>`;
}
function page() {
  const body = (app: Screen["app"]) => screens.filter((s) => s.app === app).map((s) => {
    const hasDesign = s.design && existsSync(join(designDir, `${s.id}.jpg`));
    const hasBuilt = s.built && existsSync(join(builtDir, `${s.built}.jpg`));
    const left = hasDesign ? `<img src="design/${s.id}.jpg" alt="Design: ${esc(s.title)}">` : `<div class="none">${s.design ? "design shot missing" : "no design"}</div>`;
    const right = hasBuilt ? `<img src="built/${s.built}.jpg" alt="Built: ${esc(s.title)}">` : `<div class="none">no built render</div>`;
    const line = `${s.design ? `Juice: design/juice/${esc(s.design.file)}` : "Juice: none"} · Built: ${s.built ? `${esc(s.test)} (${esc(s.built)})` : "none"}${s.note ? ` · ${esc(s.note)}` : ""}`;
    return `<section id="${s.id}"><h3>${esc(s.title)}</h3><div class="pair ${app === "iPhone" ? "phone" : ""}"><figure><figcaption>Design</figcaption>${left}</figure><figure><figcaption>Built</figcaption>${right}</figure></div><p>${line}</p></section>`;
  }).join("\n");
  const nav = screens.map((s) => `<a href="#${s.id}">${s.app === "Mac" ? "Mac" : "iPhone"} · ${esc(s.title)}</a>`).join("");
  writeFileSync(join(proof, "index.html"), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Hecate design proof</title>
<style>
body{margin:0;background:#0b0c0c;color:#e8e9e8;font:14px/1.45 -apple-system,system-ui,sans-serif}
header,main{max-width:1500px;margin:0 auto;padding:24px}
h1{font-size:22px;margin:0 0 6px}h2{font-size:18px;margin:36px 0 0;border-bottom:1px solid #2a2c2b;padding-bottom:8px}h3{font-size:15px;margin:28px 0 10px}
nav{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px}a{color:#8ab4f8;text-decoration:none}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}.pair.phone{grid-template-columns:repeat(2,minmax(0,380px));justify-content:start}
figure{margin:0}figcaption{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8b8f8d;margin-bottom:6px}
img{width:100%;height:auto;display:block;border:1px solid #2a2c2b;border-radius:8px;background:#111}
.none{border:1px dashed #3a3d3c;border-radius:8px;padding:48px 16px;text-align:center;color:#8b8f8d}
ol{font-size:13px;max-width:1100px;padding-left:22px}li{margin:6px 0}
p{font-size:12px;color:#8b8f8d;margin:8px 0 0}
</style></head><body>
<header><h1>Hecate design proof</h1><p>Juice design on the left, the built app on the right. Rebuilt by <code>node design/proof/make.ts</code>.</p><nav>${nav}</nav></header>
<main><h2>Type weight (measured)</h2>${weightTable()}
<h2>Fixed in this pass</h2><ol>${fixed.map((k) => `<li>${esc(k)}</li>`).join("")}</ol>
<h2>Allowed differences</h2><ol>${allowed.map(([why, k]) => `<li><b>${esc(why)}.</b> ${esc(k)}</li>`).join("")}</ol>
<h2>Mac orchestrator, sidebar, Inbox, Status and Talk: what differs and why (the plan-step features are built to approved dashboard steps, no design yet)</h2><ol>${known.map((k) => `<li>${esc(k)}</li>`).join("")}</ol>
<h2>Still open (the "Held for his decision" lines wait for him)</h2><ol>${open.map((k) => `<li>${esc(k)}</li>`).join("")}</ol>
<h2>Superseded directions (no render)</h2><p>Juice drew these as options; the owner picked look A (orch-a.html for the Mac; both apps are built in it), so the others are not built and have no render.</p><ul>${superseded.map(([f, k]) => `<li><code>${esc(f)}</code> ${esc(k)}</li>`).join("")}</ul>
<h2>Mac</h2>${body("Mac")}<h2>iPhone</h2>${body("iPhone")}</main></body></html>
`);
}

if (!pageOnly) {
  renderBuilt(onlyIds && screens.filter((s) => onlyIds.includes(s.id)));
  await renderDesigns();
}
page();
console.log("wrote design/proof/index.html");
