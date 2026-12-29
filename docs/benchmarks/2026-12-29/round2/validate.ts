import { execSync } from "node:child_process";
import { TASKS } from "./tasks.ts";
const S = process.env.BENCH_REF_DIR ?? "ref";
const refs: Record<string, string> = { bug: `${S}/ref/py-bug`, audit: `${S}/ref/audit`, feature: `${S}/ref/py-feature`, "h1-crossfile": `${S}/ref-h1`, "h2-refactor": `${S}/ref-h2`, "h3-feature": `${S}/ref-h3` };
for (const t of TASKS) {
  for (const [label, dir] of [["reference", refs[t.key]], ["start", t.src]]) {
    let ok = true;
    try { execSync(t.check, { cwd: dir, stdio: "pipe", shell: "/bin/sh" }); } catch { ok = false; }
    console.log(t.key.padEnd(13), label.padEnd(9), ok ? "passes" : "fails");
  }
}
