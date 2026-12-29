// One row per benchmark task: the outcome by Hecate's own record (the project check, the verifier, landed or not),
// wall time from claim to end, the worker's tool calls and model turns, tokens and dollars by role. Read-only.
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
const db = new DatabaseSync(`${homedir()}/.hecate/hub.sqlite`, { readOnly: true });
const ids = process.argv.slice(2);
const rows = [];
for (const id of ids) {
  const t = db.prepare("SELECT id, project_id, model, created_at, claimed_at FROM tasks WHERE id LIKE ?").get(id + "%") as any;
  if (!t) continue;
  const ev = db.prepare("SELECT at, kind, data FROM events WHERE task_id = ? ORDER BY seq").all(t.id) as any[];
  const first = (k: string) => ev.find((e) => e.kind === k);
  const last = (k: string) => [...ev].reverse().find((e) => e.kind === k);
  const end = last("landed") ?? last("land_stopped") ?? last("task_failed") ?? last("task_done") ?? last("task_stopped");
  const claimed = first("session_started")?.at ?? first("task_claimed")?.at ?? t.claimed_at;
  const waitedS = ev.filter((e) => e.kind === "task_waiting").length;
  let parkedMs = 0;
  // Time a check waited in-session on his answer (inbox_opened until inbox_answered) is not work either.
  for (let k = 0; k < ev.length; k++) if (ev[k].kind === "inbox_opened") { const id = JSON.parse(ev[k].data).itemId; const back = ev.slice(k + 1).find((e) => e.kind === "inbox_answered" && JSON.parse(e.data).itemId === id); const parkedAfter = ev.slice(k + 1).find((e) => e.kind === "task_waiting"); if (back && !(parkedAfter && Date.parse(parkedAfter.at) < Date.parse(back.at))) parkedMs += Date.parse(back.at) - Date.parse(ev[k].at); }
  // Time parked on an answer (task_waiting until the task is claimed again) is not work.
  for (let k = 0; k < ev.length; k++) if (ev[k].kind === "task_waiting") { const back = ev.slice(k + 1).find((e) => e.kind === "task_claimed"); if (back) parkedMs += Date.parse(back.at) - Date.parse(ev[k].at); }
  const workerTools = ev.filter((e) => e.kind === "tool_use" && JSON.parse(e.data).role === "worker").length;
  const turns = ev.filter((e) => e.kind === "assistant_text" && JSON.parse(e.data).role === "worker").length;
  const verdicts = ev.filter((e) => e.kind === "verdict").map((e) => JSON.parse(e.data).result);
  const sent = ev.filter((e) => e.kind === "task_sent_back").length;
  const costs = db.prepare("SELECT role, model, paid_by, SUM(usd) usd, SUM(input_tokens) i, SUM(output_tokens) o FROM costs WHERE task_id = ? GROUP BY role, model, paid_by").all(t.id) as any[];
  const started = ev.filter((e) => e.kind === "session_started").map((e) => JSON.parse(e.data)).map((d) => `${d.role ?? "?"}:${d.model ?? "?"}`);
  rows.push({ task: t.id.slice(0, 8), project: t.project_id, choice: t.model, end: end?.kind ?? "running", endNote: end ? String(JSON.parse(end.data).reason ?? JSON.parse(end.data).checkNotRun ?? JSON.parse(end.data).summary ?? "").slice(0, 160) : "", seconds: end && claimed ? Math.round((Date.parse(end.at) - Date.parse(claimed)) / 1000) : null, workSeconds: end && claimed ? Math.round((Date.parse(end.at) - Date.parse(claimed) - parkedMs) / 1000) : null, workerSessions: ev.filter((e) => e.kind === "session_started" && JSON.parse(e.data).role !== "verifier").length, verdicts: verdicts.join(","), sentBack: sent, waits: waitedS, landed: ev.some((e) => e.kind === "landed"), workerToolCalls: workerTools, workerTexts: turns, sessions: started.join(" "), costs });
}
console.log(JSON.stringify(rows, null, 1));
