// The app's graph of work: each thing he asked the orchestrator for, the tasks it started for it, and where each
// task is in the loop (brief, work, check, done). Worked out from events like the board; nothing here is typed by an
// agent except the brief's objective and his own request.
import { TASK_ENDS, type HubEvent } from "../shared/types.ts";
import type { Store } from "./db.ts";

type Row = Record<string, unknown>;

export type StageStatus = "pending" | "active" | "waiting" | "done" | "failed" | "halted";

export interface Stage {
  key: "brief" | "work" | "check" | "done";
  status: StageStatus;
  /** One short line on what happened there, when there is one. */
  note: string | null;
}

export interface GraphTask {
  id: string;
  projectId: string;
  project: string;
  objective: string;
  origin: "owner" | "orchestrator";
  createdAt: string;
  /** When the runner took it up (null while it still waits its turn): the clock for "working for 3 min". */
  claimedAt: string | null;
  ended: boolean;
  /** Which round of the work it is on (a send-back starts the next). */
  round: number;
  stages: Stage[];
  costUsd: number;
  /** The model chosen for it ("auto" or an id), and the one it really ran on (null before it has run). */
  model: string;
  modelUsed: string | null;
}

export interface GraphRequest {
  id: string;
  at: string;
  text: string;
  tasks: GraphTask[];
}

export interface Graph {
  /** His requests to the orchestrator, newest first, each with the tasks it started for it. */
  requests: GraphRequest[];
  /** Tasks the orchestrator started on its own (after a task ended, or for an answer he gave). */
  unprompted: GraphTask[];
  /** Tasks he started himself from a project's page. */
  yours: GraphTask[];
}

/** How many requests and tasks of each kind the graph shows. */
export const GRAPH_LIMIT = 12;

const line = (v: unknown, max = 160) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** Pure: a task's four stages and its round, from its events (oldest first). */
export function stagesFor(events: HubEvent[]): { stages: Stage[]; round: number } {
  const st: Record<Stage["key"], Stage> = {
    brief: { key: "brief", status: "done", note: null },
    work: { key: "work", status: "pending", note: null },
    check: { key: "check", status: "pending", note: null },
    done: { key: "done", status: "pending", note: null },
  };
  let round = 1;
  let openItems = 0;
  const end = (status: StageStatus, note: string | null) => {
    if (st.done.status !== "pending") return; // the first ending stands
    for (const s of [st.work, st.check]) if (s.status === "active" || s.status === "waiting") s.status = "halted";
    st.done.status = status;
    st.done.note = note;
  };
  for (const e of events) {
    switch (e.kind) {
      case "task_claimed":
      case "session_started":
        // A new run: questions left from an earlier one were withdrawn (with no event), so none are open now.
        openItems = 0;
        if (st.work.status !== "done") st.work = { key: "work", status: "active", note: null };
        break;
      case "inbox_opened":
        openItems += 1;
        st.work = { key: "work", status: "waiting", note: "Waiting for your answer" };
        break;
      case "task_waiting":
        st.work = { key: "work", status: "waiting", note: "Waiting for your answer" };
        break;
      case "inbox_answered":
        openItems = Math.max(0, openItems - 1);
        // Answered: it carries on once the runner picks it up again; another open question still waits on him.
        if (openItems === 0 && st.work.status !== "done") st.work = { key: "work", status: "active", note: "Answered: carrying on" };
        break;
      case "task_interrupted":
        openItems = 0;
        st.work = { key: "work", status: "active", note: "The runner stopped; it carries on when the runner is back" };
        break;
      case "verify_started":
        st.work = { key: "work", status: "done", note: null };
        st.check = { key: "check", status: "active", note: null };
        break;
      case "verdict":
        st.check = { key: "check", status: e.data.result === "pass" ? "done" : "failed", note: line(e.data.text) || null };
        break;
      case "task_sent_back":
        round += 1;
        st.work = { key: "work", status: "active", note: `Sent back: ${line(e.data.reason, 120)}` };
        st.check = { key: "check", status: "pending", note: null };
        break;
      case "task_done": {
        const commit = typeof e.data.commit === "string" && e.data.commit
          ? `Committed ${e.data.commit.slice(0, 7)}`
          : typeof e.data.commitProblem === "string" ? `Passed. ${line(e.data.commitProblem, 140)}` : "Passed";
        end("done", commit);
        break;
      }
      case "task_failed":
        end("failed", line(e.data.reason) || "Failed");
        break;
      case "task_stopped":
        end("halted", "Stopped");
        break;
      case "budget_blocked":
        end("halted", line(e.data.reason) || "A spend cap stopped it");
        break;
      case "task_capped":
        end("halted", line(e.data.reason) || "It hit a limit");
        break;
    }
  }
  return { stages: [st.brief, st.work, st.check, st.done], round };
}

/** The event kinds that move a stage (tool calls and text, the bulk of the events, never do). */
const STAGE_KINDS = [
  "task_claimed", "session_started", "inbox_opened", "inbox_answered", "task_waiting", "task_interrupted",
  "verify_started", "verdict", "task_sent_back", ...TASK_ENDS,
].map((k) => `'${k}'`).join(",");

export function graphView(store: Store): Graph {
  const db = store.db;
  const ends = TASK_ENDS.map((k) => `'${k}'`).join(",");
  const names = new Map(store.projects().map((p) => [p.id, p.name]));
  const toTask = (r: Row): GraphTask => {
    const id = String(r.id);
    const events = (db.prepare(`SELECT kind, data FROM events WHERE task_id = ? AND kind IN (${STAGE_KINDS}) ORDER BY seq`).all(id) as Row[]).map((e) => ({
      kind: e.kind,
      data: JSON.parse(String(e.data ?? "{}")),
    })) as HubEvent[];
    const spec = r.spec ? (JSON.parse(String(r.spec)) as { objective?: string }) : null;
    return {
      id,
      projectId: String(r.project_id),
      project: names.get(String(r.project_id)) ?? String(r.project_id),
      objective: line(spec?.objective ?? r.brief, 200),
      origin: r.origin === "orchestrator" ? "orchestrator" : "owner",
      createdAt: String(r.created_at),
      claimedAt: r.claimed_at ? String(r.claimed_at) : null,
      ended: events.some((e) => TASK_ENDS.includes(e.kind)),
      ...stagesFor(events),
      costUsd: store.spent({ taskId: id }),
      model: String(r.model ?? "auto"),
      modelUsed: store.modelUsed(id),
    };
  };
  const tasks = (where: string, ...args: (string | number)[]) =>
    (db.prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY rowid DESC LIMIT ${GRAPH_LIMIT}`).all(...args) as Row[]).map(toTask);

  // His latest requests, and any older one that still has a task open.
  const requests = (
    db
      .prepare(
        `SELECT id, at, text FROM chat c WHERE sender IN ('owner','suggestion') AND (
           rowid IN (SELECT rowid FROM chat WHERE sender IN ('owner','suggestion') ORDER BY rowid DESC LIMIT ${GRAPH_LIMIT})
           OR EXISTS (SELECT 1 FROM tasks t WHERE t.request_id = c.id
             AND NOT EXISTS (SELECT 1 FROM events e WHERE e.task_id = t.id AND e.kind IN (${ends}))))
         ORDER BY rowid DESC`,
      )
      .all() as Row[]
  ).map((r) => ({ id: String(r.id), at: String(r.at), text: line(r.text, 400), tasks: tasks("request_id = ?", String(r.id)).reverse() }));
  return {
    requests,
    unprompted: tasks("origin = 'orchestrator' AND request_id IS NULL"),
    yours: tasks("origin = 'owner'"),
  };
}
