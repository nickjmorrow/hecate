// Problems an agent reports (its report_problem tool): a short text and a kind, kept as an agent_problem event and
// shown to him on the board as information. Never a question: nothing waits on his answer, and the agent carries on
// or stops by its own judgement. The tool runs in the runner, not in the agent's sandbox, and reaches only this
// route, for its own task and session; the hub caps how many one task may file.
import { MAX_PROBLEMS_PER_TASK, PROBLEM_KINDS, PROBLEM_TEXT_MAX } from "../shared/types.ts";
import { HttpError, type Store } from "./db.ts";
import type { Role } from "./config.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;
type Row = Record<string, unknown>;

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

/** One line, at most PROBLEM_TEXT_MAX characters: an agent's text can't lay out the board. */
export function problemText(v: unknown): string {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return t.length > PROBLEM_TEXT_MAX ? t.slice(0, PROBLEM_TEXT_MAX - 1) + "…" : t;
}

export function problemRoutes(route: RouteFn, store: Store): void {
  /** Files one problem for a running task's session. 429 once the task has filed MAX_PROBLEMS_PER_TASK. */
  route("POST", "/v1/tasks/:id/problems", ["runner"], (_r, b, p) => {
    const task = store.task(p.id) ?? fail(404, "no such task");
    if (store.taskEnded(task.id)) fail(409, "that task has already ended");
    const session = (typeof b.sessionId === "string" ? store.db.prepare("SELECT task_id, role FROM sessions WHERE id = ?").get(b.sessionId) : undefined) as Row | undefined;
    if (!session || session.task_id !== task.id) fail(400, "sessionId must be a session of this task");
    if (!(PROBLEM_KINDS as readonly string[]).includes(b.kind)) fail(400, `kind must be one of ${PROBLEM_KINDS.join(", ")}`);
    const text = problemText(b.text);
    if (!text) fail(400, "text is required");
    return store.tx(() => {
      const filed = Number((store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND kind = 'agent_problem'").get(task.id) as Row).n);
      if (filed >= MAX_PROBLEMS_PER_TASK) fail(429, `this task has already reported ${MAX_PROBLEMS_PER_TASK} problems, the most it may`);
      const event = store.addEvent({ projectId: task.projectId, taskId: task.id, sessionId: String(b.sessionId), kind: "agent_problem", data: { kind: b.kind, text, role: session!.role } });
      return { ok: true, seq: event.seq, left: MAX_PROBLEMS_PER_TASK - filed - 1 };
    });
  });
}
