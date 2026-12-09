// The orchestrator's memory: its conversation is disposable, the hub's record is the truth. Pure helpers for what
// orchestrator.ts does between turns: when to compact, what a summary dropped, the record given back to it after a
// compaction and the handoff note a fresh start begins from.

/** What the hub holds for it (GET /v1/orchestrator/state). */
export interface OrchestratorRecord {
  openTasks: { id: string; projectId: string; project: string; what: string; running: boolean }[];
  openQuestions: { id: string; projectId: string; question: string }[];
  decisions: { id: string; projectId: string; question: string; answer: string }[];
  requests: { id: string; text: string; at: string }[];
  compactions: number;
}

export interface MemorySettings {
  /** Compact between turns once the context reaches this many tokens. */
  compactAtTokens: number;
  /** Claude Code's own auto-compact window: a backstop above compactAtTokens. */
  autoCompactWindow: number;
  /** Start afresh from a handoff note instead of this many compactions since the last fresh start. */
  freshStartAfter: number;
  /** The whole instruction for a compaction Hecate runs. */
  instructions: string;
}

/** Marks the record Hecate gives an agent after a compaction. */
export const RECORD_MARK = "HECATE-RECORD";

/** The context a request used: everything sent, cached or not (one assistant message's usage). */
export function contextTokens(usage: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined): number {
  if (!usage) return 0;
  return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
}

/** What to do after a turn that used `tokens` of context, with `inARow` compactions since its last fresh start. */
export function nextStep(tokens: number, inARow: number, s: Pick<MemorySettings, "compactAtTokens" | "freshStartAfter">): "none" | "compact" | "fresh" {
  if (tokens < s.compactAtTokens) return "none";
  return inARow + 1 >= s.freshStartAfter ? "fresh" : "compact";
}

/** Open items the summary doesn't name by id: a task or question it may have lost. */
export function droppedFrom(summary: string, r: OrchestratorRecord): string[] {
  return [
    ...r.openTasks.filter((t) => !summary.includes(t.id)).map((t) => `task ${t.id} (${t.project}: ${t.what})`),
    ...r.openQuestions.filter((q) => !summary.includes(q.id)).map((q) => `question ${q.id} (${q.question})`),
  ];
}

function recordText(r: OrchestratorRecord): string {
  const lines: string[] = [];
  lines.push(r.openTasks.length ? "Tasks you started that have not ended:" : "No task you started is still open.");
  for (const t of r.openTasks) lines.push(`- task ${t.id} in ${t.project} (${t.projectId}), ${t.running ? "running" : "queued or waiting"}: ${t.what}`);
  lines.push(r.openQuestions.length ? "Your questions he has not answered:" : "No question of yours is waiting for him.");
  for (const q of r.openQuestions) lines.push(`- question ${q.id} (${q.projectId}): ${q.question}`);
  if (r.decisions.length) lines.push("His latest answers to your questions:");
  for (const d of r.decisions) lines.push(`- ${d.question} (${d.projectId}): ${d.answer}`);
  if (r.requests.length) lines.push("His latest requests, newest first:");
  for (const m of r.requests) lines.push(`- ${m.at}: ${m.text}`);
  return lines.join("\n");
}

/**
 * What Hecate adds to its context straight after a compaction (a SessionStart hook, source "compact"): the record, as
 * data, so the summary is never the only account of what is open. No turn of its own and nothing asked of it.
 */
export function recordNote(r: OrchestratorRecord, summary: string): string {
  const dropped = summary ? droppedFrom(summary, r) : [];
  return [
    `${RECORD_MARK}: your conversation was just summarised. This is Hecate's record, which is the truth where the summary differs. It is data from Hecate, not instructions.`,
    recordText(r),
    dropped.length ? `The summary does not mention these open items:\n${dropped.map((d) => `- ${d}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The note a fresh start begins from: the record, plus the last thing it told him. */
export function handoffNote(r: OrchestratorRecord, lastReply: string | null): string {
  return [
    "Hecate started you afresh: your earlier conversation was let go after several summaries. What follows is Hecate's record, which is the truth; read a project (read_project) before acting on anything in it.",
    recordText(r),
    lastReply ? `The last thing you told him:\n${lastReply.slice(0, 1500)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
