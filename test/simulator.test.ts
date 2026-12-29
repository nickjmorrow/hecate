// The simulator tool's run, against a stand-in simctl: only Hecate's own device is touched, every run is whole and
// clean (erase, boot without a window, install, launch, screenshot, shut down), the device is shut down on every way
// out, and none starts when four simulators are already running.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_NAME, runOnSimulator, type Exec } from "../src/runner/simulator.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-sim-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const OWN = "11111111-2222-3333-4444-555555555555";
const OTHER = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function rig(o: { booted?: string[]; kept?: string | null; failAt?: string; bundle?: string } = {}) {
  const home = mkdtempSync(join(scratch, "home-"));
  const project = mkdtempSync(join(scratch, "kiln-"));
  mkdirSync(join(project, "build", "Kiln.app"), { recursive: true });
  writeFileSync(join(project, "build", "Kiln.app", "Info.plist"), "<plist/>");
  if (o.kept !== undefined && o.kept !== null) writeFileSync(join(home, "simulator.json"), JSON.stringify({ udid: o.kept }));
  const calls: string[][] = [];
  let created = false;
  const exec: Exec = async (file, args) => {
    calls.push([file, ...args]);
    const sub = args[1];
    if (o.failAt && sub === o.failAt) throw new Error(`simctl ${sub} failed\nmore detail`);
    if (file === "/usr/bin/plutil") return { stdout: `${o.bundle ?? "com.example.kiln"}\n` };
    if (sub === "list" && args[2] === "devices") {
      const own = created || o.kept === OWN ? [{ udid: OWN, name: DEVICE_NAME, state: "Shutdown", isAvailable: true }] : [];
      const others = (o.booted ?? []).map((udid) => ({ udid, name: "his iPhone", state: "Booted", isAvailable: true }));
      return { stdout: JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [...own, ...others] } }) };
    }
    if (sub === "list" && args[2] === "runtimes")
      return { stdout: JSON.stringify({ runtimes: [{ identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-0", version: "27.0", isAvailable: true, supportedDeviceTypes: [{ identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17" }] }] }) };
    if (sub === "create") {
      created = true;
      return { stdout: `${OWN}\n` };
    }
    if (sub === "io") writeFileSync(args.at(-1)!, PNG);
    return { stdout: "" };
  };
  return { home, project, calls, exec, sleep: async () => {} };
}

const simctlCalls = (calls: string[][]) => calls.filter((c) => c[0] === "/usr/bin/xcrun").map((c) => c.slice(2));

test("a run makes Hecate's device once, then erases, boots, installs, launches, screenshots and shuts down only that device", async () => {
  const r = rig();
  const first = await runOnSimulator({ hecateHome: r.home, exec: r.exec, sleep: r.sleep }, r.project, "build/Kiln.app", 3);
  assert.equal(first.ok, true);
  assert.ok(first.ok && first.screenshot.equals(PNG));
  assert.deepEqual(JSON.parse(readFileSync(join(r.home, "simulator.json"), "utf8")), { udid: OWN });
  const steps = simctlCalls(r.calls).map((c) => c[0]);
  assert.deepEqual(steps, ["list", "list", "create", "shutdown", "erase", "boot", "bootstatus", "install", "launch", "io", "shutdown"]);
  assert.deepEqual(simctlCalls(r.calls).find((c) => c[0] === "create"), ["create", DEVICE_NAME, "com.apple.CoreSimulator.SimDeviceType.iPhone-17", "com.apple.CoreSimulator.SimRuntime.iOS-27-0"]);
  for (const c of simctlCalls(r.calls).filter((c) => !["list", "create"].includes(c[0]))) assert.ok(c.includes(OWN) && !c.includes(OTHER), c.join(" "));
  assert.ok(simctlCalls(r.calls).find((c) => c[0] === "launch")!.includes("com.example.kiln"));
  // What is installed is Hecate's own copy, judged again, never the project's folder (which the agent could swap).
  const installed = simctlCalls(r.calls).find((c) => c[0] === "install")!.at(-1)!;
  assert.match(installed, /hecate-sim-[^/]+\/app\/Kiln\.app$/);
  assert.ok(!installed.startsWith(r.project));

  // The next run reuses the kept device.
  r.calls.length = 0;
  const again = await runOnSimulator({ hecateHome: r.home, exec: r.exec, sleep: r.sleep }, r.project, "build/Kiln.app");
  assert.equal(again.ok, true);
  assert.ok(!simctlCalls(r.calls).some((c) => c[0] === "create"));
});

test("a kept id for a device that is gone makes a new one; a kept id that isn't an id is ignored", async () => {
  for (const kept of ["99999999-9999-9999-9999-999999999999", "../../etc", OTHER.toLowerCase()]) {
    const r = rig({ kept });
    const res = await runOnSimulator({ hecateHome: r.home, exec: r.exec, sleep: r.sleep }, r.project, "build/Kiln.app");
    assert.equal(res.ok, true, kept);
    assert.ok(simctlCalls(r.calls).some((c) => c[0] === "create"), kept);
  }
});

test("a kept id that names a device not called Hecate is never erased or booted: Hecate makes its own", async () => {
  const r = rig({ kept: OTHER, booted: [] });
  const exec: Exec = async (file, args) => {
    if (args[1] === "list" && args[2] === "devices") {
      const made = r.calls.some((c) => c[2] === "create");
      return { stdout: JSON.stringify({ devices: { ios: [{ udid: OTHER, name: "his iPhone", state: "Shutdown", isAvailable: true }, ...(made ? [{ udid: OWN, name: DEVICE_NAME, state: "Shutdown", isAvailable: true }] : [])] } }) };
    }
    return r.exec(file, args);
  };
  const res = await runOnSimulator({ hecateHome: r.home, exec, sleep: r.sleep }, r.project, "build/Kiln.app");
  assert.equal(res.ok, true);
  for (const c of simctlCalls(r.calls)) assert.ok(!c.includes(OTHER), c.join(" "));
});

test("with four simulators running none starts, and nothing is erased or booted", async () => {
  const r = rig({ kept: OWN, booted: [OTHER, "BBBBBBBB-BBBB-CCCC-DDDD-EEEEEEEEEEEE", "CCCCCCCC-BBBB-CCCC-DDDD-EEEEEEEEEEEE", "DDDDDDDD-BBBB-CCCC-DDDD-EEEEEEEEEEEE"] });
  const res = await runOnSimulator({ hecateHome: r.home, exec: r.exec, sleep: r.sleep }, r.project, "build/Kiln.app");
  assert.equal(res.ok, false);
  assert.match(!res.ok ? res.why : "", /4 simulators are already running/);
  assert.ok(!simctlCalls(r.calls).some((c) => ["erase", "boot", "install"].includes(c[0])));
});

test("a step that fails is a refusal with its first line, and the device is still shut down", async () => {
  for (const failAt of ["install", "launch", "io", "boot"]) {
    const r = rig({ kept: OWN, failAt });
    const res = await runOnSimulator({ hecateHome: r.home, exec: r.exec, sleep: r.sleep }, r.project, "build/Kiln.app");
    assert.equal(res.ok, false, failAt);
    assert.match(!res.ok ? res.why : "", new RegExp(`simctl ${failAt} failed$`));
    assert.deepEqual(simctlCalls(r.calls).at(-1), ["shutdown", OWN], failAt);
  }
});

test("a bad wait, an unreadable bundle id or an app outside the project never reaches the simulator", async () => {
  for (const [wait, app, bundle] of [[31, "build/Kiln.app", undefined], [-1, "build/Kiln.app", undefined], [1.5, "build/Kiln.app", undefined], [2, "build/Kiln.app", "com.example.kiln; rm -rf ~"], [2, "../elsewhere/Kiln.app", undefined]] as const) {
    const r = rig({ kept: OWN, bundle });
    const res = await runOnSimulator({ hecateHome: r.home, exec: r.exec, sleep: r.sleep }, r.project, app, wait);
    assert.equal(res.ok, false, `${wait} ${app} ${bundle}`);
    assert.ok(!simctlCalls(r.calls).some((c) => ["erase", "boot", "install", "launch"].includes(c[0])), `${wait} ${app}`);
  }
});

test("two runs at once take turns: the second starts only after the first has shut down", async () => {
  const r = rig({ kept: OWN });
  const deps = { hecateHome: r.home, exec: r.exec, sleep: () => new Promise<void>((res) => setTimeout(res, 20)) };
  const [a, b] = await Promise.all([runOnSimulator(deps, r.project, "build/Kiln.app", 1), runOnSimulator(deps, r.project, "build/Kiln.app", 1)]);
  assert.equal(a.ok && b.ok, true);
  const steps = simctlCalls(r.calls).map((c) => c[0]).filter((s) => s !== "list");
  const firstEnd = steps.indexOf("io") + 1;
  assert.equal(steps[firstEnd], "shutdown");
  assert.equal(steps.indexOf("erase", firstEnd) > firstEnd, true, "the second erase comes after the first run's shutdown");
});
