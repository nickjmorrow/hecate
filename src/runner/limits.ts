// What an agent is told about its own limits: once in its brief, then as a short status line with its tool results,
// and a warning as it nears each one. Pure, so the words are tested on their own. The limits themselves are enforced
// elsewhere (maxTurns and maxBudgetUsd by Claude Code, work time and silence by session.ts): nothing here changes one.

/** The share of a limit at which the agent is warned, once per limit. */
export const WARN_AT = 0.8;

/** Turns a worker and the verifier get in one run (Claude Code's maxTurns). */
export const WORKER_MAX_TURNS = 200;
export const VERIFIER_MAX_TURNS = 25;
/** A worker on the local model: fewer turns, and longer waits, as it writes about 35 tokens a second. */
export const LOCAL_WORKER_MAX_TURNS = 40;
export const LOCAL_WORKER_MIN_IDLE_MS = 10 * 60_000;
export const LOCAL_WORKER_MIN_WORK_MS = 45 * 60_000;

export type Cap = "turns" | "time" | "spend";

/** One session's limits; null where none applies (the verifier has no work-time limit; the plan has no spend cap). */
export interface Limits {
  maxTurns: number;
  workMs: number | null;
  idleMs: number | null;
  /** What it may spend on the API key in this run; null when his Claude plan pays (the plan's own limit applies). */
  spendUsd: number | null;
  /** The worker runs on the owner's local model: nothing is spent. */
  local?: boolean;
}

/** Where a session stands, as far as Hecate can see while it works. */
export interface Usage {
  turns: number;
  workedMs: number;
  /** Recorded spend in this run so far, as of the last finished turn. */
  spentUsd: number;
}

function mins(ms: number): string {
  const m = Math.floor(ms / 60_000);
  return m >= 1 ? `${m} min` : `${Math.round(ms / 1000)} s`;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The limits, said once in the brief: each one, and what happens at it. */
export function limitsBrief(role: "worker" | "verifier", l: Limits): string {
  const lines = [`Your limits in this run (Hecate stops you at each one; you get a warning at ${Math.round(WARN_AT * 100)}%):`];
  lines.push(`- ${l.maxTurns} turns (model calls).`);
  if (l.workMs !== null) lines.push(`- ${mins(l.workMs)} of work in all for this task (time waiting for the owner does not count).`);
  if (l.idleMs !== null) lines.push(`- ${mins(l.idleMs)} without any output: a single command or step that runs that long ends the task, so run long jobs with a timeout or in the background.`);
  lines.push(
    l.local
      ? "- Spend: none, this run is on the owner's local model."
      : l.spendUsd === null
      ? "- Spend: the owner's Claude plan pays for this run, so its own usage limit applies, not a dollar cap."
      : `- ${usd(l.spendUsd)} of spend left for this task (the per-task cap, worker and reviewer together).`,
  );
  lines.push(`A status line after your tool results shows where you stand. Hitting a limit stops the run, recorded as stopped at a limit rather than failed: if you see one coming, finish the most useful part${role === "worker" ? ", leave the work in a state that runs" : ""} and end with what is left.`);
  return lines.join("\n");
}

/** The status line added to a tool result: short, and only facts. */
export function statusLine(l: Limits, u: Usage): string {
  const parts = [`turn ${u.turns} of ${l.maxTurns}`];
  if (l.workMs !== null) parts.push(`${mins(u.workedMs)} of ${mins(l.workMs)} worked`);
  else parts.push(`${mins(u.workedMs)} elapsed`);
  parts.push(l.local ? "$0 (local model)" : l.spendUsd === null ? `${usd(u.spentUsd)} spent (plan)` : `${usd(u.spentUsd)} of ${usd(l.spendUsd)} spent`);
  return `[Hecate status: ${parts.join(", ")}]`;
}

/** The limits now at or past WARN_AT that have not been warned about yet, each with its warning. */
export function dueWarnings(l: Limits, u: Usage, warned: ReadonlySet<Cap>): { cap: Cap; text: string }[] {
  const out: { cap: Cap; text: string }[] = [];
  const near = (used: number, of: number | null) => of !== null && of > 0 && used >= WARN_AT * of;
  if (!warned.has("turns") && near(u.turns, l.maxTurns)) {
    out.push({ cap: "turns", text: `You have used ${u.turns} of your ${l.maxTurns} turns. At ${l.maxTurns} Hecate stops this run: wrap up now.` });
  }
  if (!warned.has("time") && near(u.workedMs, l.workMs)) {
    out.push({ cap: "time", text: `You have worked ${mins(u.workedMs)} of your ${mins(l.workMs!)}. At ${mins(l.workMs!)} Hecate stops this task: wrap up now.` });
  }
  if (!warned.has("spend") && near(u.spentUsd, l.spendUsd)) {
    out.push({ cap: "spend", text: `You have spent ${usd(u.spentUsd)} of the ${usd(l.spendUsd!)} this task may spend. At the cap Hecate stops it: wrap up now.` });
  }
  return out;
}
