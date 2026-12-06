// Types shared by the hub, the runner and the tests. The app mirrors the JSON shapes in Swift.

/** What a project is doing, worked out from its events. Never stored, never typed by an agent. */
export type ProjectState =
  | "idle" // nothing has happened yet
  | "queued" // a task is waiting for the runner
  | "working" // a session is running
  | "waiting" // a session is paused on an open inbox item
  | "checking" // the verifier is running
  | "done" // the verifier passed the last task
  | "failed" // the last task ended in an error or was sent back too often
  | "paused" // a spend cap stopped the task
  | "stopped" // he stopped the last task
  | "stuck"; // the board says a session is live but the runner has gone quiet

export const EVENT_KINDS = [
  "task_queued",
  "task_claimed",
  "session_started",
  "assistant_text",
  "tool_use",
  "inbox_opened",
  "inbox_answered",
  "tool_denied",
  "session_result",
  "verify_started",
  "verdict",
  "task_sent_back",
  "task_done",
  "task_failed",
  "budget_blocked",
  "user_message",
  "tool_result",
  "task_stopped",
  "message_unsent",
  "check_files_changed",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Events that end a task. */
export const TASK_ENDS: readonly EventKind[] = ["task_done", "task_failed", "budget_blocked", "task_stopped"];

export interface HubEvent {
  seq: number;
  at: string; // hub clock, ISO 8601
  projectId: string;
  taskId: string | null;
  sessionId: string | null;
  kind: EventKind;
  data: Record<string, unknown>;
}

export interface Option {
  label: string;
  text: string;
}

export type InboxKind = "question" | "approval";

export interface InboxItem {
  id: string;
  projectId: string;
  taskId: string | null;
  sessionId: string | null;
  group: string | null; // items raised by one tool call share a group
  kind: InboxKind;
  title: string;
  detail: string | null;
  command: string | null; // approvals: the exact call being asked about
  options: Option[];
  defaultLabel: string;
  status: "open" | "answered" | "cancelled";
  answer: string | null;
  usedDefault: boolean;
  createdAt: string;
  answeredAt: string | null;
}

export interface Task {
  id: string;
  projectId: string;
  goalId: string | null;
  brief: string;
  createdAt: string;
  claimedAt: string | null;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  checkCommand: string | null;
  budgetUsd: number | null;
  sort: number;
}

export interface Budget {
  allowed: boolean;
  remainingUsd: number;
  reason: string; // which cap is the tightest, in plain words
}
