// Builds design/proof/index.html: for each screen, the Juice design beside the built app, so the design pass can be
// signed off on one page. Re-runnable (after UI branches land): from the repo root,
//   node design/proof/make.ts            renders the built screens and the designs, then writes the page
//   node design/proof/make.ts --page     only rewrites the page from the images already there
//   node design/proof/make.ts --only=<screen id>   re-shoots one design (no built renders), then rewrites the page
// Built screens: the Render*Tests (HECATE_RENDER_DIR) on the Mac, and RenderPhoneIOSTests in an iOS Simulator (the
// iPhone's Chats list and orchestrator chat exist only in the iOS build). Designs: headless Chrome, one element each.
import { execFileSync, execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

const screens: Screen[] = [
  // Mac
  { id: "mac-work", title: "Work", app: "Mac", design: { file: WBC, target: sec("Mac: Work", ".main-col") }, built: "work-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-board", title: "Board", app: "Mac", design: { file: WBC, target: sec("Mac: Board", ".main-col") }, built: "board-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-costs", title: "Costs", app: "Mac", design: { file: WBC, target: sec("Mac: Costs", ".main-col") }, built: "costs-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-how", title: "Orchestrator: How it works", app: "Mac", design: { file: WBC, target: sec("Mac: How it works", ".main-col") }, built: "how-mac", test: "RenderWorkBoardTests", note: "the main pane only" },
  { id: "mac-inbox", title: "Inbox", app: "Mac", design: { file: "updates.html", target: ".app-window" }, built: "inbox-mac", test: "RenderInboxTests", note: "the design also shows update notes (see Updates); the render has none" },
  { id: "mac-updates", title: "Updates (notes in the Inbox)", app: "Mac", design: { file: "updates.html", target: ".app-window" }, built: "updates-mac", test: "RenderScreensTests" },
  { id: "mac-settings", title: "Settings", app: "Mac", design: { file: "updates.html", target: ".settings-window" }, built: "settings-mac", test: "RenderScreensTests" },
  { id: "mac-result", title: "Result / ship", app: "Mac", design: { file: "result-ship.html", target: sec("Mac: Task result page", ".result-column") }, built: "fresh-mac", test: "RenderResultTests", note: "the result page only, in its fresh state" },
  { id: "mac-ship-recipe", title: "Ship recipe (project settings)", app: "Mac", design: { file: "result-ship.html", target: sec("Mac: Project settings — Ship recipe", ".settings-window") }, test: "none", note: "no render test: the sheet needs the hub" },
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
  { id: "mac-orchestrator", title: "Orchestrator chat", app: "Mac", design: { file: "orch-a.html", target: ".app-window" }, built: "orchestrator-mac", test: "RenderScreensTests" },
  { id: "mac-status", title: "Status (suggested statuses, filters, archived)", app: "Mac", design: { file: "status.html", target: ".app-window" }, built: "status-mac", test: "RenderScreensTests" },
  { id: "mac-status-states", title: "Status: Reactivate banner, bulk-select bar, undo notice", app: "Mac", design: { file: "status.html", target: ".app-window" }, built: "status-states-mac", test: "RenderScreensTests", note: "project status (his ask): all three exist in the app; the bulk bar wraps its buttons where the design cuts \"Set status…\" off" },
  { id: "mac-sidebar", title: "Sidebar", app: "Mac", design: { file: "orch-a.html", target: ".sidebar", css: "@media all{.sidebar{display:flex!important;width:240px!important;padding:16px 14px!important}}" }, built: "sidebar-mac", test: "RenderScreensTests" },
  { id: "mac-picture-question", title: "Question with a picture for each answer", app: "Mac", built: "picture-question-mac", test: "RenderScreensTests" },
  { id: "mac-composer-attach", title: "Message box with attachments", app: "Mac", design: { file: "setup-schedules-phone.html", target: sec("Mac: Message composer with attachments", ".settings-window") }, test: "none", note: "the paperclip is built (see the Orchestrator chat and Talk); chips and drag-to-drop are built but not rendered here" },
  { id: "mac-tools-rules", title: "Connected tools and Your rules and skills", app: "Mac", design: { file: "setup-schedules-phone.html", target: sec("Mac: Connected tools and Your rules and skills", ".pair-row") }, test: "none", note: "not built: the app has no such screens yet" },
  { id: "mac-chats-list", title: "Claude Code chats: list", app: "Mac", built: "chats-list-mac", test: "RenderScreensTests" },
  { id: "mac-chat-sheet", title: "Claude Code chats: one chat", app: "Mac", built: "chat-sheet-mac", test: "RenderScreensTests" },
  // iPhone
  { id: "iphone-shell", title: "Shell and tab bar (More)", app: "iPhone", design: { file: WBC, target: phone("iPhone: More") }, built: "phone-more", test: "RenderPhoneShellTests" },
  { id: "iphone-inbox", title: "Inbox", app: "iPhone", design: { file: WBC, target: phone("iPhone: Inbox") }, built: "inbox-iphone", test: "RenderInboxTests" },
  { id: "iphone-costs", title: "Costs", app: "iPhone", design: { file: WBC, target: phone("iPhone: Costs") }, built: "costs-iphone", test: "RenderWorkBoardTests" },
  { id: "iphone-work", title: "Work", app: "iPhone", design: { file: WBC, target: phone("iPhone: Work") }, built: "work-iphone", test: "RenderWorkBoardTests" },
  { id: "iphone-board", title: "Board", app: "iPhone", design: { file: WBC, target: phone("iPhone: Board") }, built: "board-iphone", test: "RenderWorkBoardTests" },
  { id: "iphone-how", title: "How it works", app: "iPhone", design: { file: WBC, target: phone("iPhone: How it works") }, built: "how-iphone", test: "RenderWorkBoardTests" },
  { id: "iphone-chats", title: "Chats", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Project chat list") }, built: "chats-iphone", test: "RenderPhoneIOSTests", note: "drawn in the iOS Simulator" },
  { id: "iphone-orchestrator", title: "Orchestrator chat", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Orchestrator chat") }, built: "orchestrator-iphone", test: "RenderPhoneIOSTests", note: "drawn in the iOS Simulator" },
  { id: "iphone-project-chat", title: "Project chat", app: "iPhone", built: "project-chat-iphone", test: "RenderPhoneIOSTests", note: "drawn in the iOS Simulator" },
  { id: "iphone-result", title: "Result", app: "iPhone", design: { file: "result-ship.html", target: phone("iPhone: Task result page") }, built: "fresh-iphone-hosted", test: "RenderResultTests", note: "the page as the app shows it, in its fresh state" },
  { id: "iphone-sent-back", title: "Result: sent back", app: "iPhone", design: { file: "sent-back.html", target: phone("iPhone: Task result page after sending back") }, built: "sent-iphone-hosted", test: "RenderResultTests", note: "the page as the app shows it" },
  { id: "iphone-schedules", title: "Schedules", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Schedules list") }, built: "schedules-iphone", test: "RenderSchedulesTests" },
  { id: "iphone-settings", title: "Settings (notifications switch, push off)", app: "iPhone", built: "phone-more-off", test: "RenderPhoneShellTests", note: "the iPhone has no settings screen of its own: the switch sits on More" },
  { id: "iphone-lock", title: "Lock-screen notification", app: "iPhone", design: { file: "setup-schedules-phone.html", target: phone("iPhone: Lock-screen notification") }, test: "none", note: "system UI: not renderable from the app" },
];

const args = process.argv.slice(2);
const pageOnly = args.includes("--page");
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
function renderBuilt() {
  const tmp = mkdtempSync(join(tmpdir(), "hecate-render-"));
  console.log("Mac renders…");
  execFileSync("swift", ["test", "--package-path", join(root, "app", "UI"), "--filter", "Render"], {
    env: { ...process.env, HECATE_RENDER_DIR: tmp }, stdio: "inherit",
  });
  let simId: string | undefined;
  try {
    console.log("iPhone renders (iOS Simulator, headless)…");
    const list = execFileSync("xcrun", ["simctl", "list", "devices"], { encoding: "utf8" });
    let id = list.split("\n").find((l) => l.includes(`${SIM} (`))?.match(/\(([0-9A-F-]{36})\)/)?.[1];
    id ??= execFileSync("xcrun", ["simctl", "create", SIM, "com.apple.CoreSimulator.SimDeviceType.iPhone-17", "com.apple.CoreSimulator.SimRuntime.iOS-27-0"], { encoding: "utf8" }).trim();
    simId = id;
    execFileSync("xcodebuild", ["test", "-scheme", "HecateUI", "-destination", `platform=iOS Simulator,id=${id}`,
      "-only-testing:HecateUITests/renderPhoneChatsAndOrchestrator()", "CODE_SIGNING_ALLOWED=NO"], {
      cwd: join(root, "app", "UI"), env: { ...process.env, TEST_RUNNER_HECATE_RENDER_DIR: tmp }, stdio: "ignore",
    });
  } catch (e) {
    console.warn("iPhone Simulator renders failed; keeping the PNGs already in built/:", (e as Error).message);
  } finally {
    // xcodebuild boots only that one device (never Simulator.app); put it back to sleep.
    if (simId) try { execFileSync("xcrun", ["simctl", "shutdown", simId], { stdio: "ignore" }); } catch { /* already off */ }
  }
  const have = new Set(readdirSync(tmp));
  const wanted = new Set(screens.flatMap((s) => (s.built ? [`${s.built}.jpg`] : [])));
  for (const f of readdirSync(builtDir)) if (!wanted.has(f)) rmSync(join(builtDir, f));
  for (const s of screens) {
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
  const only = args.find((a) => a.startsWith("--only="))?.slice(7);
  const queue = screens.filter((s) => s.design && (!only || s.id === only));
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
  "Mac Status: the suggestions card gap is fixed (the list is as tall as its rows, up to six). The Reactivate banner, bulk-select bar and undo notice are in the app (his ask, from the plan's step list: \"Project status you set and rules keep up to date: archive or mark inactive in one step (several at once, with Undo), set-aside projects folded away and left alone by the orchestrator, quiet ones suggested inactive, a first pass of suggestions for all your projects\") and are rendered in \"Status: Reactivate banner, bulk-select bar, undo notice\". Still different: the design shows the suggestions card on a project's page, the app puts it on the Orchestrator chat; the design's bulk bar cuts \"Set status…\" off, the app wraps its buttons; four suggestion rows in the design, two here (test-data count).",
  "Mac Orchestrator composer, allowed: his requests, from the plan's step list: the microphone beside the attach button and the hold-right-⌥ hint (\"Speak into the message box: hold a key to talk, recognised on your Mac (needs your Allow once)\"); the speaker toggle in the header (\"Replies read aloud, and you can cut them off\"); \"Automatic\" in place of a named model (\"The orchestrator's model and each task's model shown and pickable, chosen for you by default\"). Attach works in a project's message box (files go to the hub's task attachments); in the orchestrator's it picks and shows files, but sending them is a TODO until the hub's chat attachments (iPhone lane) merge: a message with files is held back with a warning, never sent without them. Stop shows only while the orchestrator is in a turn (the hub reports it) and stops that turn; idle shows Send, as the design's own script does.",
  "Not matched, feature not built: the composer's \"Ask before edits\" mode picker, \"/ commands\" and \"@ file mentions\" (the app has none of them; the hints in their place are the voice key and new line).",
  "Mac Orchestrator tool cards: titles are the hub's own (\"Started agent in Kiln\", \"Read Kiln's progress\"). The design adds \": 2 failing -> 0 failing\" and a detail line of real values the hub does not write; task rows show the model where the design shows minutes (\"working · 3 min\"), and \"waits for Kiln\" has no hub data. Message times read 8:24 PM where the design says 13:27: allowed, a locale and clock format that follows the system 12/24-hour setting.",
  "Mac sidebar: now says queued, waiting and failed as the design does, with matching dots, and the Orchestrator dot is blue while tasks run. Inbox sits where the design puts it, straight after the projects. Added, his requests from the plan's step list: the filter chips (one line, scrolling sideways when they outnumber the width) and the Archived fold (the project-status step: \"set-aside projects folded away and left alone by the orchestrator\"), Schedules (\"Schedules: run a task at a set time or on a repeat\"), Work (\"Work screen: each request, the tasks started for it and where each is, with stop, retry and change the plan in place\") and How it works (\"How it works screen: the loop and the harness from your live settings, each rule marked enforced or guidance\"); Board has its own design in work-board-costs.html. The three window buttons at the top left are system window chrome: offscreen renders have no title bar, so they are not drawn here (true of every Mac render on this page). Costs reads $25.00 where the design says $25 (real value). The time beside the Orchestrator reads \"2 min ago\" and, under a minute, \"Just now\", where the design says \"now\": the app has no \"now\" wording for under a minute (Juice's own status.html and updates.html write \"Just now\"), so the wording differs.",
  "Mac Inbox: the header counts what is waiting (\"1 question\", where updates.html says \"2 notices · 1 question\": update notes are not in the app) and a \"Questions\" divider sits above the cards. The \"Inbox as the orchestrator window draws it\" shot (orch-a.html) is a different screen: a short list of waiting approvals inside the orchestrator window. The app has one Inbox, the card screen of updates.html, so the app shows that in both places, and the orch-a list is not built. \"Snooze 1h\" is back on questions, as updates.html draws it (the hub got POST /v1/inbox/:id/snooze, which hides the question from his list for an hour). \"Use all suggestions\" stays: it answers open questions with their suggested answers (not the project-status suggestions), and is drawn in work-board-costs.html (iPhone Inbox) and b1-mac.html, but not in updates.html, the Mac's latest Inbox design.",
  "iPhone Orchestrator: the model name (\"Automatic\") in the navigation bar is dark on dark, the title is centred where the design has it left-aligned, and there is no model picker or attach button.",
  "Talk (a project's conversation): the header and the message box differ from the design (the design has a model name and a mode picker, which the app has not; the app adds, his requests from the plan's step list: Chats (\"Your Claude Code chats both ways: …\"), Ship recipe (\"Ship it: a per-project recipe Hecate may run after a task passes …\"), the status pill (the project-status step) and the microphone (\"Speak into the message box: hold a key to talk …\"). The Back to Orchestrator link, the failed pill and Retry, the inline approval card and the Waiting line follow the design; the design omits the project cost and Chats / Ship recipe buttons in the header, which are real features the app keeps.)",
  "iPhone Chats: the tab bar has 4 tabs where the design shows 3, and the rows carry no times.",
  "iPhone panes (Costs, Board, Work and the rest) are drawn without the design's header and tab bar.",
  "Type weight: the built text can look heavier than the design's. The mapping is right in the code (regular text uses Inter Regular, a test checks the faces register), so the weight is not mislabelled; the extra heaviness is probably the Mac's text smoothing and the 2x-to-1x downscale of the renders. Not verified further.",
  "iPhone Project chat render: the first message bubble draws over the title row. Inferred to be an artifact of drawing a scrolling view in the simulator render, not checked in the running app.",
  "The design's Result has a Screenshots section with three thumbnails; the built fresh Result has none.",
  "Result content comes from test data: the design shows 5 files, a ship history (\"Shipped by you · 4 steps\") and a red \"Refused: privacy check\" card; the built side shows 2 files and \"Not shipped yet\", and the Mac adds a Close button.",
  "Mac How it works: the card footers and copy differ from the design on purpose (the hub's real values). The list is in design/juice/MANIFEST.md, under \"Differences from the design\".",
  "Mac Settings: the render has no title bar, and shows 3 updates where the design has 5.",
  "Mac Schedules: the app has an extra Day picker in the sheet, and the last-run details are shorter than the design's.",
  "\"Before sending\": the Send back box has its own section here instead of sitting inside the page render. The app's box is about 400 pt wide; the design's is 776 px wide, so the render shows it centred in a 776 px frame.",
  "Time: the renders use times relative to the moment of the run, so the \"x min ago\" texts hold still. Two things can't be held: the clock time on a message bubble (for example \"8:01 PM\" on the orchestrator's first message) follows the wall clock, and Updates notes read the real clock inside the views, so they cannot be given the fixed 2026-12-07 date the Inbox and Schedules renders use.",
  "Not built at all: Connected tools, Your rules and skills (all in setup-schedules-phone.html), the Ship recipe sheet and the lock-screen notification (system UI).",
  "No design for: the Claude Code chats list and chat, the question with pictures, the iPhone project chat, and the iPhone Settings (the switch sits on More).",
];


const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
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
<main><h2>Known differences</h2><ol>${known.map((k) => `<li>${esc(k)}</li>`).join("")}</ol><h2>Mac</h2>${body("Mac")}<h2>iPhone</h2>${body("iPhone")}</main></body></html>
`);
}

if (!pageOnly) {
  if (!args.some((a) => a.startsWith("--only="))) renderBuilt();
  await renderDesigns();
}
page();
console.log("wrote design/proof/index.html");
