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
  | "capped" // the last task hit one of its limits (work time, silence, turns) before it finished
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
  "task_result",
  "task_interrupted",
  "task_waiting",
  "agent_nudged",
  "plan_limited",
  "ship_started",
  "ship_done",
  "ship_failed",
  "ship_refused",
  // A build chat's work and his folder (landing): waiting for his folder, landed, stopped to ask him.
  "land_waiting",
  "landed",
  "land_stopped",
  // A task's agent hit one of its limits (work time, silence, turns): an end of its own, not a failure.
  "task_capped",
  // A worker or the verifier reported a problem (report_problem): information for him, never a question.
  "agent_problem",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Events that end a task. */
/** Times a worker is turned back when it tries to finish with the check failing. */
export const DONE_CHECK_TRIES = 2;

export const TASK_ENDS: readonly EventKind[] = ["task_done", "task_failed", "budget_blocked", "task_stopped", "task_capped"];

/** The standing roles: the lead engineer and the product manager (src/hub/roles.ts). */
export const ROLE_NAMES = ["engineer", "pm"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];
/** What an idea takes, small to large. */
export const IDEA_SIZES = ["S", "M", "L"] as const;
export type IdeaSize = (typeof IDEA_SIZES)[number];
/** An idea's state: new (waiting for him), approved (a Next card), dismissed, or expired after 21 days unanswered. */
export const IDEA_STATES = ["new", "approved", "dismissed", "expired"] as const;
export type IdeaState = (typeof IDEA_STATES)[number];
/** A role run's state. */
export const ROLE_RUN_STATES = ["queued", "running", "done", "failed", "skipped"] as const;
export type RoleRunState = (typeof ROLE_RUN_STATES)[number];

/**
 * One piece of evidence for an idea, each checked by the hub itself: code (a file and line that exist at the run's
 * commit), history (an event of that kind in the project), web (an https address; never enough alone for a large idea).
 */
export type IdeaEvidence =
  | { kind: "code"; file: string; line: number }
  | { kind: "history"; seq: number; eventKind: string }
  | { kind: "web"; url: string };

/** An idea as the apps read it: the words are an agent's, shown as data. */
export interface Idea {
  id: string;
  role: RoleName;
  projectId: string;
  project: string | null;
  runId: string;
  title: string;
  why: string;
  evidence: IdeaEvidence[];
  size: IdeaSize;
  state: IdeaState;
  /** For an approved idea: whether a task tied to it is going ("in_work") or finished ("done"); "none" otherwise. */
  work: "none" | "in_work" | "done";
  createdAt: string;
  decidedAt: string | null;
}

/** What an agent's reported problem is about (report_problem). */
export const PROBLEM_KINDS = ["environment", "tool", "permissions", "brief", "other"] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];
/** Problems one task's agents may report in all; the hub refuses the rest. */
export const MAX_PROBLEMS_PER_TASK = 5;

/** A progress plan's events (src/hub/plans.ts): what marks a step done, each one the hub records itself. */
export const PLAN_DONE_KINDS = ["taskVerified", "taskLanded", "questionAnswered", "landingSeen", "workerLanded"] as const;
export type PlanDoneKind = (typeof PLAN_DONE_KINDS)[number];
/** The most steps a plan may have. */
export const PLAN_MAX_STEPS = 20;
/** A step as set_plan sends it: a name he'd recognise and exactly one event, `{ taskVerified: "<task id>" }`. */
export interface PlanStepInput {
  name: string;
  doneWhen: Partial<Record<PlanDoneKind, string>>;
}
/** The longest a reported problem's text may be (longer is cut). */
export const PROBLEM_TEXT_MAX = 600;

/** A problem an agent reported, as the board lists it: information, not a question. */
export interface BoardProblem {
  seq: number;
  at: string;
  projectId: string;
  project: string | null;
  taskId: string | null;
  role: "worker" | "verifier";
  kind: ProblemKind;
  text: string;
}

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
  /** A picture the hub keeps for this option (an id for GET /v1/pictures/:id). */
  image?: string;
}

/**
 * "information": something he should know, with nothing to answer: it is never counted (not in the badge, not in a
 * project's open items, not in what the orchestrators see waiting for him) and he dismisses it with one tap.
 */
export type InboxKind = "question" | "approval" | "harness" | "information";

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
  /** A picture for the whole question (an id for GET /v1/pictures/:id). */
  image: string | null;
  options: Option[];
  defaultLabel: string;
  status: "open" | "answered" | "cancelled";
  answer: string | null;
  usedDefault: boolean;
  createdAt: string;
  answeredAt: string | null;
  /** When set and in the future, his devices don't list the item (it is still open for the agent). */
  snoozedUntil: string | null;
  /** No answer is the usual one (a ship, a secret, a path outside the project, a delete...): the app shows no button as likely. */
  risky: boolean;
}

export interface Task {
  id: string;
  projectId: string;
  goalId: string | null;
  /** What the agent is given: his own words, or the fixed-form brief written out. */
  brief: string;
  /** The brief in fixed form, when the task came as one (from the orchestrator). */
  spec: BriefSpec | null;
  createdAt: string;
  claimedAt: string | null;
  /** What the runner keeps between runs of the task, so a resumed run carries on rather than starting over. */
  state: TaskState | null;
  /** The model chosen for it: "auto" (picked from the work when it runs) or a model id. */
  model: string;
  /** A turn of one of his Claude Code chats: its session id, resumed instead of a new session. */
  chat: string | null;
  /** The project chat this run is a turn of (chats.id); null only for a task an older hub wrote, until the next start links it. */
  chatId: string | null;
  /**
   * A git step the runner takes in the chat's clone before the agent: a catch-up merges his folder's branch in, an
   * Undo reverts a landing. Null for ordinary work.
   */
  gitStep: GitStep | null;
}

/**
 * catch_up: merge his branch's tip into the chat's branch. undo: revert a landing's merge commit (`git revert -m 1`).
 * `redo` on a catch-up: his answer "Redo it on top" to a conflict, a turn of his (it starts the catch-up count again);
 * the git step is the same merge into the chat's own branch, so every runner path for catch_up serves it unchanged.
 */
export type GitStep =
  | { op: "catch_up"; builder: string | null; redo?: true }
  | { op: "undo"; commit: string; landingId: string; builder: string | null };

/** build: changes and lands work; ask: questions only; artifact: makes a file to publish; folder: one of his Claude Code chats. */
export type ChatKind = "build" | "ask" | "artifact" | "folder";
export const CHAT_KINDS: readonly ChatKind[] = ["build", "ask", "artifact", "folder"];
/** What a chat is doing beyond its tasks (running and waiting show on its open task). */
export type ChatState = "open" | "ready" | "landing" | "catching_up" | "landed" | "closed";
export const CHAT_STATES: readonly ChatState[] = ["open", "ready", "landing", "catching_up", "landed", "closed"];
/** A chat that no longer counts toward the limits. */
export const CHAT_ENDS: readonly ChatState[] = ["landed", "closed"];

/**
 * Where an orchestrator's task runs: "clone", a worker in a clone of its own (a new build chat that lands when checked),
 * beside Main and other workers; "main", a turn of Main in his own folder. Each project takes one open task in Main and
 * workers up to chatsPerProject.
 */
export type WorkerPlace = "clone" | "main";

/** One of a project's chats: each task is a turn of one. */
export interface ProjectChat {
  id: string;
  projectId: string;
  kind: ChatKind;
  title: string;
  state: ChatState;
  branch: string | null;
  workDir: string | null;
  /** It works in his own folder, as every task did before chats: alone in its project. */
  inPlace: boolean;
  model: string;
  startedBy: "owner" | "orchestrator";
  createdAt: string;
  lastActiveAt: string;
  /** Files and folders ("src/") it owns, compared with other chats' before it starts. */
  owns: string[];
  /** The branch of his folder its clone was taken from: it lands only there. */
  baseBranch: string | null;
  /** The commit of his folder its work is on: its clone's start, moved on by each catch-up. */
  baseCommit: string | null;
  /** When it became ready to land (its place in the project's landing queue). */
  readyAt: string | null;
  /** The commit it lands: its branch's tip when its last turn passed. */
  readyCommit: string | null;
  /** Why it is waiting to land, or why it stopped, in words; null when nothing holds it. */
  landNote: string | null;
  /**
   * A live chat that owned some of the same paths when this one was made (shown in landNote). Whether a turn may start is
   * decided when it would start, from the owned paths of every open task then (Store.ownsBlocker), not from this.
   */
  waitingOn: string | null;
  /** For an Undo chat: the landing it undoes. */
  undoOf: string | null;
  /** The last commit Hecate made on its branch (its clone's start until then): where each turn starts. */
  headCommit: string | null;
  /** How much of its context window its latest turn used; null until the runner has reported one. */
  context: ChatContext | null;
}

/** A chat's work brought into his folder: one merge commit. */
export interface Landing {
  id: string;
  projectId: string;
  chatId: string;
  /** The chat's turn whose pass made it ready, and its result page. */
  taskId: string;
  title: string;
  /** The merge commit in his folder, its first parent (his branch before) and the chat's tip it merged. */
  mergeCommit: string;
  before: string;
  chatCommit: string;
  branch: string;
  files: string[];
  landedAt: string;
  /** The Undo chat started for it, and the landing that undid it. */
  undoChatId: string | null;
  undoneBy: string | null;
  /** For an Undo's own landing: the landing it undid. */
  undoes: string | null;
  /** Files on Ship's risky list that landed without waiting for his OK (his setting "land automatically"), each with why it is on the list. */
  autoLanded: { file: string; why: string }[];
  /** The landing's note for the row: names each of those files and why, or null when none landed that way. */
  note: string | null;
}

/** Who a task's commit is by, and how it is signed: the repo's own settings, read before the agent ran. */
export interface CommitIdentity {
  name: string | null;
  email: string | null;
  /** The repo's signing settings when it signs commits (commit.gpgsign), else null. */
  signing: { format: string; key: string | null; program: string | null } | null;
}

/**
 * Kept by the runner in the hub. A task's run ends when it needs his answer (it waits without holding a place or
 * money) or when the runner stops; the next run reads this to judge only the task's own work and to pick up where
 * it was.
 */
export interface TaskState {
  /**
   * Where the task started: the commit, the files already changed then (with a hash of each), and the repo's git
   * identity (missing in a task saved by an older runner).
   */
  start: { commit: string | null; dirty: [string, string][]; who?: CommitIdentity | null };
  /** The files that define the check, as they were at the start (or as he last accepted them). */
  checkFiles: { run: [string, string][]; tests: [string, string][] } | null;
  /** Check files the worker changed that he let the check run on (a check run that way doesn't count as having run). */
  checkFilesAccepted?: string[];
  /** Which round of the work this is (a send-back starts the next). */
  round: number;
  /** Set while the task waits for him: the inbox items, and for an approval the exact call he is asked about. */
  park: Park | null;
  /** Set when the runner stopped in the middle of the task: the next run is told so. */
  interrupted: boolean;
  /** Times in a row the runner stopped mid-task; reset once a run reaches the check. The hub fails the task at 3. */
  interrupts: number;
  /** Time the worker has spent working on the task so far (waiting for him does not count), for the time limit. */
  activeMs?: number;
  /** Each failed round's reason, oldest first: a repeat stops the task, and they go to him as the dead ends. */
  failures?: { hash: string; text: string }[];
  /** The model Automatic picked for the task, kept so every run of it uses the same one. */
  pick?: { model: string; why: string | null; engine: string };
  /** A git step's outcome in the clone (Task.gitStep): what it brought in, and whether git stopped on conflicts. */
  gitPrep?: { base: string; conflicts: string[] } | null;
}

export interface Park {
  kind: "question" | "approval";
  itemIds: string[];
  /** For an approval: the tool and the command shown to him (the hub copies it from the item). */
  tool: string | null;
  command: string | null;
  title: string | null;
  /** For an approval: a hash of the call's exact input. An Allow grants that one call, once. */
  inputHash: string | null;
}

/** A brief in fixed form: what to do, the command that proves it, what the agent may change, and what it may spend. */
export interface BriefSpec {
  objective: string;
  /** A command that must pass in the project for the task to count as done. Runs in the sandbox. */
  acceptance: string;
  /** Files or folders (relative to the project) the agent may change: a folder ends in "/", others are globs. */
  owns: string[];
  outOfScope: string[];
  /** The most this task may spend; the hub's caps still apply on top. */
  budgetUsd: number | null;
  /** A quick edit (one or two named files, a small budget): the hub decides from the diff whether it gets the light check. */
  quick?: true;
}

/** The reviewer's verdict, as structured output. */
export interface Verdict {
  pass: boolean;
  /** Why, one sentence each. */
  reasons: string[];
  /** What it looked at. */
  checked: string[];
  /**
   * On a pass, at most three next steps the brief left out that it saw (short phrases). The hub keeps those that pass
   * checkStepName as Next cards (src/hub/nownext.ts): an agent's words, shown and handed on as data.
   */
  followUps?: string[];
}

/** What one round of a task produced, put together by the runner from what it can check, not from the agent's say-so. */
export interface TaskResult {
  status: "passed" | "failed";
  /** The agent's own last words, as data. */
  summary: string;
  /** Files changed since the task started (committed or not); empty outside a git repository. */
  filesChanged: string[];
  /** Changed files the brief did not give the agent. */
  outsideOwned: string[];
  /** `ms`: how long the command ran. */
  checks: { name: "project check" | "acceptance"; command: string; ok: boolean; output: string; ms?: number }[];
  verdict: Verdict | null;
  /** What of the check (or the acceptance command) didn't run here, each in full; `checks` holds only what ran. */
  notRun?: string[];
  /** Images the project's screenshot command left (ids of stored pictures; the name is the file's, without extension). */
  screenshots?: { picture: string; name: string }[];
  /** Why there are none, when the screenshot command failed or made nothing. It never fails the task. */
  screenshotNote?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  checkCommand: string | null;
  budgetUsd: number | null;
  sort: number;
  /** The model its new tasks start on: "auto" or a model id. */
  model: string;
  /** An SF Symbol name for the sidebar (see ICON_SHAPE), set from his devices only; null until he picks one. */
  icon: string | null;
  /** "home" is the built-in home of free-standing chats: not a project he made, and left out of the project lists. */
  kind: "project" | "home";
}

/** What an SF Symbol name looks like: lower-case words and digits joined by dots ("folder.fill", "3.square"). */
export const ICON_SHAPE = /^[a-z0-9]+(\.[a-z0-9]+)*$/;
export const ICON_MAX = 64;

/** How much of a chat's context window its latest turn used, as the runner last reported it. */
export interface ChatContext {
  usedTokens: number;
  /** The model's window, when the runner reported it (null until it has). */
  windowTokens: number | null;
  at: string;
}

/** What one chat (an agent) is doing now: working (a turn is queued or running), waiting (on him) or done (nothing open). */
export type AgentState = "working" | "waiting" | "done";

/** One chat of a project (or a free-standing chat) as the sidebar lists it. */
export interface ChatAgent {
  chatId: string;
  projectId: string;
  title: string;
  kind: ChatKind;
  state: AgentState;
  /** Working, but its turn has not started: the runner has not picked it up, or it waits behind another chat. */
  queued: boolean;
  /** The chat's own state (open, ready, landed, closed...). */
  chatState: ChatState;
  inPlace: boolean;
  startedBy: "owner" | "orchestrator";
  /** The first line of the turn that is open, if any. */
  task: { id: string; brief: string } | null;
  lastActiveAt: string;
  context: ChatContext | null;
  /** The files and folders it owns (several workers: what each may change). */
  owns: string[];
  /** Why it waits or what it is doing about its landing ("Waiting for B · both change a.ts", "Merging with A: both changed a.ts"), else null. */
  landNote: string | null;
  /** Its worker's plan for its newest planned turn (done/total and the steps), or null: the row then shows no number. */
  plan?: PlanProgress | null;
}

/** A plan as the apps show it (src/hub/plans.ts): done/total, the steps with ticks, and when it last changed. */
export interface PlanProgress {
  version: number;
  done: number;
  total: number;
  steps: { name: string; done: boolean }[];
  at: string;
  /** When a re-plan made this version; null for a first plan. */
  changedAt: string | null;
  /** Steps of the version before that this one left out unfinished: the row shows a quiet "changed" mark. */
  dropped: string[];
}

/**
 * A one-off chat as the apps see it: no project, no folder, nothing to ship or land. Reached only through /v1/chats
 * (its turns through /v1/chats/:id/messages); the private row it is stored in is not named.
 */
export interface FreeChat {
  chatId: string;
  title: string;
  /** Only the kinds that need no project: a question, or a file to publish. */
  kind: ChatKind;
  state: AgentState;
  queued: boolean;
  chatState: ChatState;
  startedBy: "owner" | "orchestrator";
  task: { id: string; brief: string } | null;
  lastActiveAt: string;
  context: ChatContext | null;
}

/** An open question, as the board lists it. */
export interface BoardQuestion {
  id: string;
  /** The project that asked; null for a one-off chat (see chatId). */
  projectId: string | null;
  /** The one-off chat that asked (null for a project's question). */
  chatId: string | null;
  /** The project's name (the home's name for a free-standing chat). */
  project: string | null;
  title: string;
  options: string[];
  defaultLabel: string;
  /** No answer is the usual one (the inbox item's `risky`). */
  risky: boolean;
  createdAt: string;
  /** Open longer than the hub's stale-after hours. */
  stale: boolean;
}

export interface Budget {
  allowed: boolean;
  remainingUsd: number;
  reason: string; // which cap is the tightest, in plain words
}

/** A project's ship recipe: his own commands, run after a task passes (on his Ship button, or on its own with autoShip). */
export interface ShipRecipe {
  steps: string[];
  autoShip: boolean;
  /** A command run before a push to a public repo; a non-zero exit refuses the push. */
  privacyCheck: string | null;
  /** Variables from the runner's environment a step gets (steps otherwise get only an allow-list). */
  passEnv: string[];
  /** Emails (or @domains) the privacy scan lets through, besides GitHub's noreply addresses. */
  allowEmails: string[];
  updatedAt: string | null;
}

/** One step of a ship as it ran: the command, its exit (null: killed or timed out), the last lines of its output. */
export interface ShipStep {
  run: string;
  exit: number | null;
  tail: string;
  ms: number;
}

export type ShipState = "queued" | "running" | "passed" | "failed" | "refused";

export interface Ship {
  id: string;
  taskId: string;
  projectId: string;
  trigger: "button" | "auto";
  state: ShipState;
  /** The steps it runs, copied from the recipe when it was asked for. */
  plan: string[];
  /** The steps that ran, in order. */
  steps: ShipStep[];
  /** Why it failed or was refused, in words (anything secret it found is masked). */
  note: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** What the runner needs to run a ship it claimed. */
export interface ShipRun {
  path: string;
  steps: string[];
  privacyCheck: string | null;
  /** HECATE_TASK, HECATE_COMMIT, HECATE_BRANCH, HECATE_PROJECT. */
  env: Record<string, string>;
  /** The files the task changed (its result's), so a privacy check it rewrote is refused. */
  changed?: string[];
  /** The recipe's passEnv and allowEmails. */
  passEnv?: string[];
  allowEmails?: string[];
  /**
   * The project's .git as he last approved it (name and hash of each setting and hook), or false when it never was.
   * The runner reads .git again before the first step and refuses when it differs. Left out: not checked (tests).
   */
  gitBaseline?: [string, string][] | null | false;
  /**
   * The files of the Ship warning he confirmed for this ship (the warned names, as the warning listed them). A push
   * that holds a warning-level match in a file not in this list is refused by the runner. Left out: none confirmed.
   */
  confirmed?: string[];
  /**
   * What each confirmed file held when he confirmed it, hashed, by file ("file:<sha-256>" for a changed file, a hash
   * per warned match otherwise). The runner refuses when a file or a warning's value differs. Left out: names only.
   */
  confirmedDigests?: Record<string, string[]>;
}

export const SCHEDULE_REPEATS = ["once", "daily", "weekdays", "weekly", "hours"] as const;
export type ScheduleRepeat = (typeof SCHEDULE_REPEATS)[number];

/** A task the hub starts on a timetable. Times of day are in the Mac's local time zone; next-run times are UTC. */
export interface Schedule {
  id: string;
  projectId: string;
  projectName: string;
  /** The brief the agent reads (made from `spec` when there is one). */
  brief: string;
  spec: BriefSpec | null;
  /** A model choice, or "auto" to leave it to the project's default. */
  model: string;
  repeat: ScheduleRepeat;
  /** HH:MM local time (daily, weekdays, weekly). */
  at: string | null;
  /** 0 (Sunday) to 6 (weekly). */
  weekday: number | null;
  /** 1 to 168 (hours). */
  everyHours: number | null;
  /** ISO time (once). */
  onceAt: string | null;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastTaskId: string | null;
  /** Why the last time it came round did not start a task ("skipped: ..."), else null. */
  lastNote: string | null;
  lastRun: { taskId: string; state: "queued" | "running" | "done" | "failed" | "blocked" | "stopped" | "capped"; finishedAt: string | null } | null;
  createdAt: string;
  updatedAt: string;
}
