// The runner's side of the hub API. It holds the runner token, which can post events and inbox
// items and wait for answers, but cannot answer anything.
import type { Budget, EventKind, InboxItem, Option, Project, Task } from "../shared/types.ts";

export class HubClient {
  readonly url: string;
  private readonly token: string;

  constructor(url: string, token: string) {
    this.url = url.replace(/\/$/, "");
    this.token = token;
  }

  async call<T = any>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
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
  heartbeat() {
    return this.call("POST", "/v1/runner/heartbeat");
  }
  claim(): Promise<{ task: Task | null }> {
    return this.call("POST", "/v1/tasks/claim");
  }
  project(id: string): Promise<Project> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(id)}`);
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
  resume(projectId: string): Promise<{ sdkSessionId: string | null; costTotal: number }> {
    return this.call("GET", `/v1/projects/${encodeURIComponent(projectId)}/resume`);
  }
  cost(c: { projectId: string; taskId: string; sessionId: string; role: "worker" | "verifier"; usd: number; inputTokens?: number; outputTokens?: number; model?: string | null }) {
    return this.call("POST", "/v1/costs", c);
  }
  /** Whether he asked to stop the task and, with `messages`, what he typed to it since the last call. */
  control(taskId: string, messages: boolean): Promise<{ stop: boolean; messages: { id: string; text: string }[] }> {
    return this.call("GET", `/v1/tasks/${encodeURIComponent(taskId)}/control${messages ? "?messages=1" : ""}`);
  }
  /** Messages taken for a session that had ended before they reached it: the hub keeps them. */
  returnMessages(taskId: string, ids: string[]) {
    return this.call("POST", `/v1/tasks/${encodeURIComponent(taskId)}/messages/return`, { ids });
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
    options: Option[];
    defaultLabel: string;
  }): Promise<InboxItem> {
    return this.call("POST", "/v1/inbox", x);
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
