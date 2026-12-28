// The runner's side of the hub API. It holds the runner token, which can post events and inbox
// items and wait for answers, but cannot answer anything.
import type { ModelEntry } from "../shared/models.ts";
import type { LiveBatch } from "../shared/live.ts";
import type { Budget, EventKind, InboxItem, Option, PlanStepInput, Project, Task, TaskState, WorkerPlace } from "../shared/types.ts";
import type { Pending } from "./orchestrator.ts";
import type { OrchestratorRecord } from "./memory.ts";

/** A standing-role run the runner has claimed: the hub read the commit itself, and capUsd is what the run holds. */
export interface ClaimedRoleRun {
  id: string;
  role: "engineer" | "pm";
  projectId: string;
  commit: string;
  capUsd: number;
  /** The ideas still open in the project (titles and where they point), so the session doesn't repeat them. */
  openIdeas?: { title: string; at: string[] }[];
}

export class HubClient {
  readonly url: string;
  private readonly token: string;

  /** A project's chat (its own orchestrator): the runner's orchestrator calls then name this project. '' is the global one. */
  readonly scope: string;

  constructor(url: string, token: string, scope = "") {
    this.url = url.replace(/\/$/, "");
    this.token = token;
    this.scope = scope;
  }

  /** The same client, asking the hub about one project's orchestrator (its conversation, its cursor, its turn). */
  scoped(scope: string): HubClient {
    return new HubClient(this.url, this.token, scope);
  }

  async call<T = any>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    if (this.scope && /^\/v1\/(?:orchestrator\/|budget\?for=orchestrator)/.test(path)) path += `${path.includes("?") ? "&" : "?"}scope=${encodeURIComponent(this.scope)}`;
    const res = await fetch(this.url + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const out = (await res.json()) as any;
    if (!res.ok) throw new Error(`hub ${method} ${path}: ${res.status} ${out?.error ?? ""}`);
    return out as T;
  }

  event(e: { projectId: string; taskId?: string | null; sessionId?: string | null; kind: EventKind; data?: Record<string, unknown> }) {
    return this.call("POST", "/v1/events", e);
  }
  /** Live reply ops (src/runner/live.ts): the status as well as the body, so a refusal is told apart from a hub that didn't answer. */
  async live(b: LiveBatch): Promise<{ status: number; body: unknown }> {
    // A hub that never answers frees the sender's one POST after 10 s (it is sent again from what the hub holds).
    const res = await fetch(this.url + "/v1/live", { method: "POST", headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" }, body: JSON.stringify(b), signal: AbortSignal.timeout(10_000) });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  heartbeat() {
    return this.call("POST", "/v1/runner/heartbeat");
  }
  claim(): Promise<{ task: Task | null }> {
    return this.call("POST", "/v1/tasks/claim");
  }
  /** The oldest queued standing-role run, now running (null when none): what to look at, and the most the run may spend. */
  roleClaim(): Promise<{ run: ClaimedRoleRun | null }> {
    return this.call("POST", "/v1/roles/runs/claim", {});
  }
  /** Files a role run's ideas (the hub checks every piece of evidence itself and refuses the whole filing on one bad one). */
  roleFindings(runId: string, f: { projectId: string; commit: string; ideas: unknown[]; spentUsd?: number; paidBy?: "api" | "plan"; note?: string }): Promise<{ runId: string; ideas: { id: string; title: string }[] }> {
    return this.call("POST", `/v1/roles/runs/${encodeURIComponent(runId)}/findings`, f);
  }
  /** Closes a role run that could not finish: failed, its hold let go, what it spent recorded. */
  roleFail(runId: string, f: { note: string; spentUsd?: number; paidBy?: "api" | "plan" }): Promise<{ ok: true }> {
    return this.call("POST", `/v1/roles/runs/${encodeURIComponent(runId)}/fail`, f);
  }
  /** The row a task works in: a project, or the private home of free chats (the hub's /v1/places, runner only). */
  project(id: string): Promise<Project> {
    return this.call("GET", `/v1/places/${encodeURIComponent(id)}`);
  }
  /** Tells the hub the runner (re)started, so tasks the last run left half-done are released. */
  started(): Promise<{ released: number }> {
    return this.call("POST", "/v1/runner/started", {});
  }

  budget(projectId: string, taskId: string, goalId: string | null): Promise<Budget> {
    const q = new URLSearchParams({ projectId, taskId, ...(goalId ? { goalId } : {}) });
    return this.call("GET", `/v1/budget?${q}`);
  }
  newSession(projectId: string, taskId: string, role: "worker" | "verifier"): Promise<{ id: string }> {
    return this.call("POST", "/v1/sessions", { projectId, taskId, role });
  }
  setSdkSession(id: string, sdkSessionId: string, costTotal?: number) {
    return this.call("PUT", `/v1/sessions/${id}/sdk`, { sdkSessionId, costTotal });
  }
  /** For a turn of one of his chats: its session, where his chats live, and whether someone else has it now. */
  chat(taskId: string): Promise<{ sessionId: string; configDir: string; size: number; busy: string | null }> {
    return this.call("GET", `/v1/tasks/${encodeURIComponent(taskId)}/chat`);
  }
  /** After a chat's turn begun at fromSize: what Hecate wrote is its own; how many lines someone else wrote meanwhile. */
  chatSeen(taskId: string, fromSize: number): Promise<{ outside: number }> {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/chat/seen`, { fromSize });
  }
  /** The task's full diff for its result page. */
  diff(taskId: string, d: { base: string; text: string; truncated: boolean; files: { path: string; added: number | null; removed: number | null; outsideOwned: boolean; hadOwnerEdits: boolean }[] }): Promise<unknown> {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/diff`, d);
  }
  /** The project's screenshot command, or null when it takes none. */
  proof(projectId: string): Promise<{ command: string | null }> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/proof`);
  }
  /** How the project's chats are judged: his ignored files copied into the judged checkout, and its install command. */
  judging(projectId: string): Promise<{ checkFiles: string[]; installCommand: string | null }> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/judging`);
  }
  /** Has the hub keep the images in a check run's shots folder; the ids come back with the names. */
  shots(taskId: string, dir: string): Promise<{ screenshots: { picture: string; name: string }[]; skipped: number }> {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/shots`, { dir });
  }
  /** The task's own last worker session, for a run that picks it up again. */
  resume(taskId: string): Promise<{ sdkSessionId: string | null; costTotal: number }> {
    return this.call("GET", `/v1/tasks/${encodeURIComponent(taskId)}/resume`);
  }
  /** What the task is told about the project's last task. */
  handoff(taskId: string): Promise<{ text: string | null }> {
    return this.call("GET", `/v1/tasks/${encodeURIComponent(taskId)}/handoff`);
  }
  /** `final: false` for a turn's share while the session goes on (it is taken off the hold); the last one releases it. */
  cost(c: { projectId: string | null; taskId: string | null; sessionId: string | null; role: "worker" | "verifier" | "orchestrator"; usd: number; inputTokens?: number; outputTokens?: number; model?: string | null; paidBy?: string; final?: boolean; contextTokens?: number; contextWindow?: number }) {
    return this.call("POST", "/v1/costs", c);
  }
  setState(taskId: string, state: TaskState) {
    return this.call("PUT", `/v1/tasks/${encodeURIComponent(taskId)}/state`, state);
  }
  /** Ends this run without ending the task: it waits for his answer, or the runner is stopping. */
  release(taskId: string, how: "waiting" | "interrupted", state?: TaskState): Promise<{ outcome: "released" | "stopped" | "failed" }> {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/release`, { how, state });
  }
  /** An inbox item as it is now. */
  item(itemId: string): Promise<InboxItem> {
    return this.call("GET", `/v1/inbox/${itemId}/wait?timeout=0`);
  }
  /** Whether he asked to stop the task and, with `messages`, what he typed to it since the last call. */
  control(taskId: string, messages: boolean): Promise<{ stop: boolean; messages: { id: string; text: string }[] }> {
    return this.call("GET", `/v1/tasks/${encodeURIComponent(taskId)}/control${messages ? "?messages=1" : ""}`);
  }
  /** Messages taken for a session that had ended before they reached it: the hub keeps them. */
  returnMessages(taskId: string, ids: string[]) {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/messages/return`, { ids });
  }
  /** Files a problem an agent reported for its own task and session; the hub refuses it past the task's cap (429). */
  reportProblem(taskId: string, p: { sessionId: string; kind: string; text: string }): Promise<{ ok: true; seq: number; left: number }> {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/problems`, p);
  }
  cancelOpen(sessionId: string) {
    return this.call("POST", `/v1/sessions/${sessionId}/cancel-open`);
  }
  openItem(x: {
    projectId: string;
    taskId: string;
    sessionId: string;
    group: string;
    kind: "question" | "approval";
    title: string;
    detail?: string | null;
    command?: string | null;
    options: (Option & { picture?: string })[];
    defaultLabel: string;
    /** A picture for the whole question: an image file's path in the project's folder. */
    picture?: string;
    /** For an approval: the tool and a hash of the exact call, so his Allow can grant that call and no other. */
    callTool?: string | null;
    callHash?: string | null;
    /** For an approval: the call's input, cut for judging (src/shared/risky.ts forRisk), and whether it was cut short. */
    callInput?: Record<string, unknown> | null;
    callTruncated?: boolean;
  }): Promise<InboxItem> {
    return this.call("POST", "/v1/inbox", x);
  }

  // The orchestrator: what wakes it and its reply (runner token)...
  orchestratorBudget(): Promise<Budget> {
    return this.call("GET", "/v1/budget?for=orchestrator");
  }
  /** What the orchestrator's model was for its latest wake-up, and what decided it. */
  orchestratorPicked(p: { model: string; why: string | null; engine: string }) {
    return this.call("PUT", "/v1/orchestrator/picked", p);
  }
  /** Which credential pays now (never the credential itself). */
  putBilling(b: { plan: string; until: string | null; problem: string | null }) {
    return this.call("PUT", "/v1/runner/billing", b);
  }
  /** How full the plan's windows are (percentages and reset times, never a credential). */
  putPlanUsage(u: { fiveHourPct: number | null; sevenDayPct: number | null; fiveHourResetsAt: string | null; sevenDayResetsAt: string | null; at: string }) {
    return this.call("PUT", "/v1/runner/plan-usage", u);
  }
  putModels(models: ModelEntry[]) {
    return this.call("PUT", "/v1/runner/models", { models });
  }
  /** The project chats with something waiting for their orchestrator, oldest first. */
  orchestratorScopes(): Promise<{ scopes: string[] }> {
    return this.call("GET", "/v1/orchestrator/scopes");
  }
  /** Notes a stage of a task (worker_start, check_end, verifier_start, ...) for timing a request end to end. */
  phase(taskId: string, name: string) {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/phase`, { name });
  }
  /** Asks whether a finished quick edit may have the light check: the hub decides, from the files the diff touched. */
  /** `unseen`: what changed on disk that git did not list (ignored files, .git/, files a check made); null when that could not be read. */
  quickPath(taskId: string, files: string[], changedLines: number | null, unseen: string[] | null): Promise<{ light: boolean; reason: string }> {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/quick-path`, { files, changedLines, unseen });
  }
  orchestratorPending(): Promise<Pending> {
    return this.call("GET", "/v1/orchestrator/pending");
  }
  /** `sid`: the live stream the reply was streamed as, so the stored row takes its place. */
  orchestratorTurn(t: { messages: string[]; answers: string[]; cursor: number; reply: string; sdkSessionId: string | null; sid?: string | null }) {
    return this.call("POST", "/v1/orchestrator/turn", t);
  }
  /** Tells the hub a turn has started or ended; the answer to the next look says whether he asked to stop it. */
  orchestratorRun(running: boolean) {
    return this.call("PUT", "/v1/orchestrator/run", { running });
  }
  orchestratorStopAsked(): Promise<{ running: boolean; stopRequested: boolean }> {
    return this.call("GET", "/v1/orchestrator/run");
  }
  orchestratorState(): Promise<OrchestratorRecord> {
    return this.call("GET", "/v1/orchestrator/state");
  }
  orchestratorMemory(m: { event: "compacted" | "restarted"; detail?: string; dropped?: string[]; handoff?: string }) {
    return this.call("POST", "/v1/orchestrator/memory", m);
  }
  // ...and its tools (orchestrator token).
  orchestratorBoard(all = false) {
    return this.call("GET", `/v1/orchestrator/board${all ? "?all=1" : ""}`);
  }
  orchestratorSetStatus(projectId: string, status: string, why: string, requestId?: string | null) {
    return this.call("POST", `/v1/orchestrator/projects/${encodeURIComponent(projectId)}/status`, { status, why, requestId });
  }
  orchestratorProject(projectId: string) {
    return this.call("GET", `/v1/orchestrator/projects/${encodeURIComponent(projectId)}`);
  }
  /** `where`: "clone" (the default: a worker in a clone of its own) or "main" (a turn of Main, in his folder). */
  orchestratorStart(brief: { projectId: string; objective: string; acceptance: string; owns: string[]; outOfScope?: string[]; budgetUsd?: number; attachments?: string[]; model?: string; where?: WorkerPlace; requestId?: string | null }) {
    return this.call("POST", "/v1/orchestrator/tasks", brief);
  }
  /** The global orchestrator hands his message (by id) to a project's orchestrator, with a one-line note of its own. */
  orchestratorDelegate(d: { projectId: string; requestId: string; note?: string }) {
    return this.call("POST", "/v1/orchestrator/delegate", d);
  }
  orchestratorQuick(q: { projectId: string; change: string; files: string[]; acceptance?: string; requestId?: string | null }) {
    return this.call("POST", "/v1/orchestrator/quick", q);
  }
  orchestratorRecord(projectId: string) {
    return this.call("GET", `/v1/orchestrator/projects/${encodeURIComponent(projectId)}/record`);
  }
  orchestratorMessage(projectId: string, taskId: string, text: string) {
    return this.call("POST", `/v1/orchestrator/projects/${encodeURIComponent(projectId)}/messages`, { taskId, text });
  }
  orchestratorStop(taskId: string) {
    return this.call("POST", `/v1/orchestrator/tasks/${encodeURIComponent(taskId)}/stop`, {});
  }
  orchestratorCloseWorker(chatId: string) {
    return this.call("POST", `/v1/orchestrator/chats/${encodeURIComponent(chatId)}/close`, {});
  }
  orchestratorRetry(taskId: string) {
    return this.call("POST", `/v1/orchestrator/tasks/${encodeURIComponent(taskId)}/retry`, {});
  }
  /** Its plan: the global one, or (projectId) its own project's. The hub numbers the version and marks steps done. */
  orchestratorPlan(steps: PlanStepInput[], projectId?: string) {
    return this.call("POST", "/v1/orchestrator/plan", projectId ? { projectId, steps } : { steps });
  }
  /** A worker's plan for its own task (the runner's set_plan tool names the task and session, never the agent). */
  setTaskPlan(taskId: string, p: { sessionId: string; steps: PlanStepInput[] }): Promise<{ version: number; done: number; total: number }> {
    return this.call("PUT", `/v1/tasks/${encodeURIComponent(taskId)}/plan`, p);
  }
  orchestratorAsk(q: { projectId: string; question: string; picture?: string; options: (Option & { picture?: string })[]; default: string; goAheadAfterHours?: number }) {
    return this.call("POST", "/v1/orchestrator/ask", q);
  }

  /** Waits, for as long as it takes, until he answers the item or it is cancelled. */
  async waitFor(itemId: string, signal?: AbortSignal): Promise<InboxItem> {
    for (;;) {
      if (signal?.aborted) throw new Error("aborted while waiting for an answer");
      try {
        const item = await this.call<InboxItem>("GET", `/v1/inbox/${itemId}/wait?timeout=25`, undefined, signal);
        if (item.status !== "open") return item;
      } catch (e) {
        if (signal?.aborted) throw e;
        await new Promise((r) => setTimeout(r, 2000)); // hub restarting: keep waiting
      }
    }
  }
}
