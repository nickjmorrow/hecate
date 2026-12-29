// Makes a fresh copy of each task's starting repository per engine and repeat, registers it as a Hecate project with
// the task's check, and starts the task with the same brief on the given engine. Prints "engine key rep taskId".
import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../../../../src/hub/db.ts";
import { ensureHome } from "../../../../src/hub/config.ts";
import { TASKS } from "./tasks.ts";
const ROOT = process.env.BENCH3_DIR ?? "bench3";
const [engine, reps, ...keys] = process.argv.slice(2);
const s = new Store(join(ensureHome(), "hub.sqlite"));
for (const t of TASKS.filter((x) => keys.includes(x.key))) {
  for (let r = 1; r <= Number(reps); r++) {
    const id = `bench3-${t.key}-${engine}-${r}`;
    const dir = join(ROOT, `${t.key}-${engine}-${r}`);
    if (existsSync(dir)) throw new Error(`${dir} exists`);
    mkdirSync(ROOT, { recursive: true });
    const base = execFileSync("git", ["-C", t.src, "rev-list", "--max-parents=0", "HEAD"], { encoding: "utf8" }).trim();
    execFileSync("git", ["clone", "-q", t.src, dir]);
    execFileSync("git", ["-C", dir, "reset", "-q", "--hard", base]);
    execFileSync("git", ["-C", dir, "remote", "remove", "origin"]);
    s.upsertProject({ id, name: `Bench r2 (${engine}): ${t.key} #${r} (sample)`, path: dir, checkCommand: t.check, budgetUsd: 3, sort: 950 });
    const task = s.addTask({ projectId: id, brief: `(Benchmark task on a throwaway sample project; made-up data.) ${t.objective}`, spec: { objective: t.objective, acceptance: t.visible, owns: t.owns, outOfScope: [], budgetUsd: 3 }, model: engine === "claude" ? "sonnet" : "local" });
    console.log(engine, t.key, r, task.id);
  }
}
