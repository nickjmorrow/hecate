// The board: each project's state worked out from its events, stamped with the hub's clock.
// Nothing here is typed by an agent; an agent's words only ever appear as "doing" and "last done".
import { agents, freeChats, originOf } from "./sidebar.ts";
import { appIconInfo } from "./appicon.ts";
import { CHAT_ENDS, PROBLEM_KINDS, TASK_ENDS as TASK_END_KINDS, type BoardProblem, type BoardQuestion, type HubEvent, type ProblemKind, type ProjectState } from "../shared/types.ts";
import type { Store } from "./db.ts";
import { statusOf, suggestions } from "./status.ts";
import { planView, strainHint } from "./plans.ts";
import { globalPlan, nextCards, normalise, nowLine, readsFor } from "./nownext.ts";

/** How long the runner may stay silent before live rows are shown as stuck. */
export const RUNNER_STALE_MS = 45_000;
/** Open questions the board lists (the inbox has them all). */
export const MAX_BOARD_QUESTIONS = 50;

export interface Derived {
  state: ProjectState;
  stateAt: string | null;
  doing: string | null;
  lastDone: string | null;
  lastDoneAt: string | null;
  verdict: { result: "pass" | "fail"; text: string; at: string } | null;
  /** The newest task, so the app can stop or retry it. */
  taskId: string | null;
  /** Why the last task ended without finishing (failed, stopped, capped). */
  endReason: string | null;
}

const LIVE: ProjectState[] = ["working", "waiting", "checking"];

/** Pure: replay a project's state events (oldest first). */
export function derive(events: HubEvent[], openItems: number, runnerOnline: boolean): Derived {
  let state = "idle" as ProjectState;
  let stateAt: string | null = null;
  let doing: string | null = null;
  let lastDone: string | null = null;
  let lastDoneAt: string | null = null;
  let verdict: Derived["verdict"] = null;
  let taskId: string | null = null;
  let endReason: string | null = null;
  const briefs = new Map<string, string>();

  const set = (next: ProjectState, at: string) => {
    if (next !== state) {
      state = next;
      stateAt = at;
    }
  };

  // Waiting with its run ended: once he has answered, it is queued for the runner until it is picked up again.
  let parked = false;
  for (const e of events) {
    if (e.taskId) taskId = e.taskId;
    if (e.kind === "task_waiting") parked = true;
    else if (e.kind === "task_claimed" || TASK_END_KINDS.includes(e.kind)) parked = false;
    switch (e.kind) {
      case "task_queued":
        if (e.taskId) briefs.set(e.taskId, String(e.data.brief ?? ""));
        if (!LIVE.includes(state)) set("queued", e.at);
        break;
      case "task_claimed":
        endReason = null;
        doing = (e.taskId && briefs.get(e.taskId)) || doing;
        set("working", e.at);
        break;
      case "session_started":
      case "inbox_answered":
      case "task_sent_back":
        set("working", e.at);
        break;
      case "inbox_opened":
      case "task_waiting":
        set("waiting", e.at);
        break;
      case "task_interrupted":
        set("queued", e.at);
        break;
      case "verify_started":
        set("checking", e.at);
        break;
      case "verdict":
        verdict = { result: e.data.result === "pass" ? "pass" : "fail", text: String(e.data.text ?? ""), at: e.at };
        break;
      case "task_done":
        lastDone = String(e.data.summary ?? doing ?? "");
        lastDoneAt = e.at;
        doing = null;
        set("done", e.at);
        break;
      case "task_failed":
        endReason = String(e.data.reason ?? "") || null;
        doing = null;
        set("failed", e.at);
        break;
      case "budget_blocked":
        endReason = String(e.data.reason ?? "") || null;
        doing = null;
        set("paused", e.at);
        break;
      case "task_stopped":
        endReason = String(e.data.reason ?? "") || null;
        doing = null;
        set("stopped", e.at);
        break;
      case "task_capped":
        endReason = String(e.data.reason ?? "") || null;
        doing = null;
        set("capped", e.at);
        break;
      default:
        break;
    }
  }

  // Open items decide "waiting" whatever order the events came in.
  if (openItems > 0 && state === "working") state = "waiting";
  if (openItems === 0 && state === "waiting") state = parked ? "queued" : "working";
  // Waiting needs only his answer (the run has ended), so a quiet runner makes only working and checking stuck.
  if (LIVE.includes(state) && state !== "waiting" && !runnerOnline) state = "stuck";

  return { state, stateAt, doing, lastDone, lastDoneAt, verdict, taskId, endReason };
}

export function runnerOnline(store: Store, now = Date.now()): boolean {
  const seen = store.runnerLastSeen();
  return seen !== null && now - Date.parse(seen) < RUNNER_STALE_MS;
}

export function monthStart(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export function board(store: Store, monthlyCapUsd: number, now = Date.now(), staleAfterHours = 72) {
  const staleBefore = now - staleAfterHours * 3_600_000;
  const openItems = store.inbox("open").filter((i) => !i.snoozedUntil || Date.parse(i.snoozedUntil) <= now);
  const online = runnerOnline(store, now);
  const since = monthStart(new Date(now));
  const proposed = suggestions(store);
  const global = globalPlan(store); // the main plan, read once for every project's Now and Next
  const sessions = store.sessionsByProject();
  const projects = store.projects().map((p) => {
    const open = store.openCount(p.id);
    const d = derive(store.stateEvents(p.id), open, online);
    const chats = agents(store, p.id);
    const main = chats.find((a) => a.kind === "build" && a.inPlace);
    const reads = readsFor(store, p.id, global); // what Now and Next both read, once
    const line = nowLine(store, p.id, d.state, reads);
    // The sidebar leaves the Now line out when the only active worker below it has the same title.
    const active = chats.filter((a) => a !== main && !CHAT_ENDS.includes(a.chatState) && a.state !== "done");
    const repeats = line.kind === "now" && active.length === 1 && normalise(active[0].title) === normalise(line.text);
    return {
      id: p.id,
      name: p.name,
      /** Its sidebar icon (an SF Symbol name), or null. */
      icon: p.icon,
      /** Whether its folder holds an app icon (served at GET /v1/projects/:id/icon.png), and the file's mtime in ms as the app's cache key. */
      ...appIconInfo(p),
      /** How full its Main chat's context window is, as the runner last reported it. */
      context: main?.context ?? null,
      /** Its orchestrator's plan (done/total and the steps), or null when it has none: the row then shows no number. */
      plan: planView(store, { kind: "project", projectId: p.id }),
      /** A quiet hint when its orchestrator keeps starting afresh (a limit compaction can't help with), else null. */
      strain: strainHint(store, p.id, now),
      /** What it is on (src/hub/nownext.ts): Now, or Last, or "No work yet", with the task or worker it comes from. */
      now: { ...line, repeatsOnlyWorker: repeats },
      /** At most three next steps he could start, only while nothing is live or waits on him; else []. Never counted. */
      next: nextCards(store, p.id, now, reads),
      /** Its other chats that are not over, each an agent with its own state (Main is the project row itself). */
      agents: chats.filter((a) => a !== main && !CHAT_ENDS.includes(a.chatState)),
      ...d,
      /** Its kept status (who set it, which rule, why, when), and a status Hecate proposes for him to accept. */
      status: statusOf(store, p.id),
      suggestion: proposed.find((x) => x.projectId === p.id) ?? null,
      needsYou: open > 0,
      /** Questions and approvals he has left for more than staleAfterHours. */
      staleItems: openItems.filter((i) => i.projectId === p.id && Date.parse(i.createdAt) < staleBefore).length,
      openItems: open,
      costUsd: store.spent({ projectId: p.id }),
      monthCostUsd: store.spent({ projectId: p.id, since }),
      /** How many sessions it has run, all time, whoever paid: the Costs page's By project list (the chart has the dollars). */
      sessions: sessions.get(p.id) ?? 0,
      budgetUsd: p.budgetUsd,
      /** The model its new tasks start on ("auto" or an id); its latest task's choice and the model it really ran on. */
      model: p.model,
      taskModel: d.taskId ? (store.task(d.taskId)?.model ?? null) : null,
      taskModelUsed: d.taskId ? store.modelUsed(d.taskId) : null,
    };
  });

  // His open questions, oldest first, whichever project (or free-standing chat) asked: the card count above says how
  // many items wait, this says what they ask. Approvals are counted there, not listed; a snoozed question is left out.
  const questions: BoardQuestion[] = openItems
    .filter((i) => i.kind === "question")
    .slice(0, MAX_BOARD_QUESTIONS)
    .map((i) => ({
      id: i.id,
      ...originOf(store, i),
      project: store.place(i.projectId)?.name ?? null, // place(): a one-off chat's question is named "Chats"
      title: i.title,
      options: i.options.map((o) => o.label),
      defaultLabel: i.defaultLabel,
      risky: i.risky,
      createdAt: i.createdAt,
      stale: Date.parse(i.createdAt) < staleBefore,
    }));

  // Problems agents reported in the last PROBLEMS_SHOWN_HOURS, newest first: information for him, never a question.
  const problems = recentProblems(store, now);

  const doneIn = store.db.prepare(
    `SELECT 1 FROM events e JOIN tasks t ON t.id = e.task_id
     WHERE t.goal_id = ? AND t.project_id = ? AND e.kind = 'task_done' LIMIT 1`,
  );
  // The goal `hecate demo` makes is for trying Hecate once, not his work: never on the board (its row stays).
  const goals = store.goals().filter((g) => g.id !== DEMO_GOAL_ID).map((g) => {
    const members = g.projectIds.map((pid) => ({ projectId: pid, done: doneIn.get(g.id, pid) !== undefined }));
    const doneCount = members.filter((m) => m.done).length;
    return {
      id: g.id,
      title: g.title,
      budgetUsd: g.budgetUsd,
      costUsd: store.spent({ goalId: g.id }),
      projects: members,
      // One progress bar, and only for a goal that spans projects.
      progress: members.length > 1 ? doneCount / members.length : null,
    };
  });

  return {
    at: new Date(now).toISOString(),
    seq: store.lastSeq(),
    epoch: store.setting("hubEpoch"),
    runner: { online, lastSeen: store.runnerLastSeen() },
    /** Whether the orchestrator is in a turn now (the Stop button shows only then). */
    orchestrator: { running: store.orchestratorRunning(), plan: planView(store, { kind: "global" }), strain: strainHint(store, "", now) },
    spend: {
      monthUsd: store.spent({ since }),
      monthCapUsd: monthlyCapUsd,
      totalUsd: store.spent({}),
      // What his Claude plan covered, valued at API prices: never counted against the caps.
      planMonthUsd: store.spent({ since, paidBy: "plan" }),
      /** What Hecate measured of his plan this month (tokens and sessions), for when the plan's own windows are not known. */
      planMonth: store.planMonth(since),
      /** How full his plan's 5-hour and 7-day windows are, as Claude Code last reported them, or null. */
      plan: store.planUsage(now),
      byModel: store.usageByModel(since),
      /** The API key's spend per UTC day this month (days with none left out); they add up to monthUsd. */
      byDay: store.spendByDay(since),
      /** The same spend per UTC hour (hours with none left out), adding up to monthUsd: the apps group it into local days. */
      byHour: store.spendByHour(since),
      recent: store.recentSessions(),
      billing: store.billing(),
    },
    projects,
    /** Free-standing chats that are not over (chats of no project). */
    chats: freeChats(store).filter((a) => !CHAT_ENDS.includes(a.chatState)),
    questions,
    problems,
    goals,
  };
}

/** The goal `hecate demo` makes (src/cli.ts). */
export const DEMO_GOAL_ID = "demo-greeting";

/** How far back the board lists problems agents reported, and how many at most. */
export const PROBLEMS_SHOWN_HOURS = 24;
export const MAX_BOARD_PROBLEMS = 20;

/** Problems agents reported recently (report_problem), newest first. */
export function recentProblems(store: Store, now = Date.now()): BoardProblem[] {
  const since = new Date(now - PROBLEMS_SHOWN_HOURS * 3_600_000).toISOString();
  const rows = store.db
    .prepare("SELECT seq, at, project_id, task_id, data FROM events WHERE kind = 'agent_problem' AND at >= ? ORDER BY seq DESC LIMIT ?")
    .all(since, MAX_BOARD_PROBLEMS) as Record<string, unknown>[];
  return rows.map((r) => {
    const d = JSON.parse(String(r.data)) as Record<string, unknown>;
    const projectId = String(r.project_id);
    return {
      seq: Number(r.seq),
      at: String(r.at),
      projectId,
      project: store.place(projectId)?.name ?? null,
      taskId: r.task_id == null ? null : String(r.task_id),
      role: d.role === "verifier" ? "verifier" : "worker",
      kind: (PROBLEM_KINDS as readonly string[]).includes(String(d.kind)) ? (d.kind as ProblemKind) : "other",
      text: String(d.text ?? ""),
    };
  });
}
