// A hub with two made-up projects (Kiln, Orchard), each a real git repo, for the standing-roles tests
// (test/roles.test.ts and the "standing roles" classes in test/attack.test.ts). The clock is the test's: `at(hour)` is
// today at that hour in UTC, and the hub judges nights and weeks by it.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHub } from "./helpers.ts";
import type { Config } from "../src/hub/config.ts";

const scratch = mkdtempSync(join(tmpdir(), "hecate-roles-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" }).trim();

/** Twelve lines, so "src/kiln.ts line 7" exists and line 13 does not. */
export const KILN_SOURCE = Array.from({ length: 12 }, (_, i) => `export const tile${i + 1} = ${i + 1};`).join("\n") + "\n";

export type RolesHub = Awaited<ReturnType<typeof rolesHub>>;

export async function rolesHub(name: string, config: Partial<Config> = {}) {
  const projectsDir = join(scratch, name);
  mkdirSync(projectsDir, { recursive: true });
  const clock = { now: new Date() };
  const h = await startHub({ projectsDir, ...config }, { clock: () => clock.now, timeZone: "UTC" });
  const paths: Record<string, string> = {};
  for (const id of ["kiln", "orchard"]) {
    const path = join(projectsDir, id);
    mkdirSync(join(path, "src"), { recursive: true });
    writeFileSync(join(path, "src", "kiln.ts"), KILN_SOURCE);
    writeFileSync(join(path, "src", "other.ts"), "export const other = 1;\n");
    git(path, "init", "-q");
    git(path, "add", "-A");
    git(path, "commit", "-q", "-m", "start");
    h.store.upsertProject({ id, name: id === "kiln" ? "Kiln" : "Orchard", path, checkCommand: "true" });
    paths[id] = path;
  }
  const head = (id: string) => git(paths[id], "rev-parse", "HEAD");
  /** Today at this hour, UTC. Also moves the hub's clock there. */
  const at = (hour: number, minute = 0) => {
    const d = new Date();
    d.setUTCHours(hour, minute, 0, 0);
    clock.now = d;
    return d;
  };
  /** Moves the hub's clock a number of days from today at 02:00 UTC. */
  const daysFromNow = (days: number) => new Date(at(2).getTime() + days * 86_400_000);
  /** Commits a change to a project, so its HEAD moves. */
  const commit = (id: string, file = "src/other.ts") => {
    writeFileSync(join(paths[id], file), `export const other = ${Math.random()};\n`);
    git(paths[id], "add", "-A");
    git(paths[id], "commit", "-q", "-m", "change");
    return head(id);
  };
  const rows = (sql: string, ...args: (string | number)[]) => h.store.db.prepare(sql).all(...args) as Record<string, unknown>[];
  const count = (table: string) => Number((h.store.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  /** One idea, valid at Kiln's current commit, with anything overridden. */
  const idea = (over: Record<string, unknown> = {}) => ({
    title: "Name the kiln tiles in one place",
    why: "Each tile is declared on its own line, and nothing says what they are for.",
    evidence: [{ kind: "code", file: "src/kiln.ts", line: 7 }],
    size: "S",
    ...over,
  });
  /** Queues a run by his tap and returns its id. */
  const runNow = async (projectId = "kiln", role = "engineer") => {
    const r = await h.app("POST", `/v1/projects/${projectId}/roles/${role}/run-now`, {});
    return { status: r.status, id: r.body.runId as string, body: r.body };
  };
  /** Files findings for a run as the runner would. */
  const fileRaw = (runId: string, ideas: unknown[], over: Record<string, unknown> = {}, projectId = "kiln") =>
    h.runner("POST", `/v1/roles/runs/${runId}/findings`, { projectId, commit: head(projectId), ideas, ...over });
  /** Puts a run the hub closed as failed (a refused filing) back to queued, so one run can be tried with many bad filings. */
  const reopen = (runId: string) => h.store.db.prepare("UPDATE role_runs SET status = 'queued', held_usd = 1.5, ended_at = NULL, spent_usd = 0, note = NULL WHERE id = ? AND status = 'failed'").run(runId);
  /** Files findings as `fileRaw` does; a refused filing fails the run, which is then reopened (see `fileRaw` to keep it failed). */
  const file = async (runId: string, ideas: unknown[], over: Record<string, unknown> = {}, projectId = "kiln") => {
    const r = await fileRaw(runId, ideas, over, projectId);
    if (r.status !== 200) reopen(runId);
    return r;
  };
  /** A run and its filed ideas in one go: the ids of the ideas. */
  const filed = async (ideas: unknown[], projectId = "kiln", role = "engineer") => {
    const run = await runNow(projectId, role);
    const res = await file(run.id, ideas, {}, projectId);
    return { run, res, ids: ((res.body.ideas ?? []) as { id: string }[]).map((i) => i.id) };
  };
  const ideasOf = async () => (await h.app("GET", "/v1/ideas")).body.ideas as { id: string; state: string; title: string }[];
  /** A project's Next cards, as the board gives them. */
  const cards = async (projectId = "kiln") => ((await h.app("GET", "/v1/board")).body.projects.find((p: { id: string }) => p.id === projectId)?.next ?? []) as { key: string; kind: string; text: string; source: string }[];
  return { ...h, paths, head, at, daysFromNow, commit, rows, count, idea, runNow, file, fileRaw, reopen, filed, ideasOf, cards, clock };
}
