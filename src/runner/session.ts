// Runs one task: the worker session (started or resumed per project), every question and approval
// through the hub's inbox, then the independent verifier, with the spend cap applied throughout.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  query,
  type CanUseTool,
  type HookCallback,
  type PreToolUseHookInput,
  type SDKMessage,
  type SDKUserMessage,
  type SettingSource,
  type StopHookInput,
} from "@anthropic-ai/claude-agent-sdk";
import type { Project, Task } from "../shared/types.ts";
import { APPROVAL_DEFAULT, APPROVAL_OPTIONS, classify, describeCall, type GuardContext } from "./guard.ts";
import type { HubClient } from "./hub-client.ts";

const run = promisify(execFile);

export interface RunnerSettings {
  hub: HubClient;
  model: string;
  verifierModel: string;
  /** The whole environment a session gets; built in main.ts from a short allow-list, never the shell's. */
  env: Record<string, string>;
  settingSources: SettingSource[];
  hecateHome: string;
  hubPort: number;
  home: string;
  /** Hosts a session's shell commands may reach; everything else, the hub included, is refused by the sandbox. */
  allowedDomains: string[];
  /** Folders and files no session may read or write: Hecate's home (tokens, database), the API key file. */
  privatePaths: string[];
  /** How many times a task may be sent back by the verifier before it is marked failed. */
  maxSendBacks: number;
  /** How often a running task checks the hub for his messages and for a stop. */
  controlMs: number;
  log: (line: string) => void;
}

/**
 * A worker session's input, kept open so he can type to the agent while it works (streaming input). Closed once
 * the agent has answered everything sent, which ends the session.
 */
class Conversation implements AsyncIterable<SDKUserMessage> {
  private queue: string[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  private closeWanted = false;
  /** Fetches of his messages in flight: the input stays open until they are in, so none is lost. */
  private fetching = 0;

  constructor(first: string) {
    this.queue.push(first);
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** Call before asking the hub for messages; `push` them, then `release`. */
  hold(): void {
    this.fetching++;
  }

  release(): void {
    this.fetching--;
    if (this.closeWanted) this.finish();
  }

  push(text: string): void {
    if (this.closed) return;
    this.queue.push(text);
    this.wake?.();
  }

  /** The agent answered a turn: end the input unless more is waiting or on its way. */
  finish(): void {
    this.closeWanted = true;
    if (this.queue.length || this.fetching) return;
    this.close();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      const text = this.queue.shift();
      if (text !== undefined) {
        this.closeWanted = false;
        yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

/** A tool result in a line or two for the transcript. */
function resultText(content: unknown): string {
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n") : "";
  return text.trim().slice(0, 300);
}

export const NO_CHAT_QUESTIONS =
  "Don't end a turn with a question to the owner: they do not read this session. Put the question in the owner's inbox with the AskUserQuestion tool " +
  "(2 to 4 options, your recommended option first with \"(Recommended)\" in its label), or carry on with the sensible default.";

const WORKER_APPEND = `
You are run by Hecate, the owner's orchestration app. The owner never reads this session directly.
- To ask the owner anything, use the AskUserQuestion tool: 2 to 4 options, the recommended one first with "(Recommended)" in its label. The answer comes back as the tool result.
- Commands on the owner's Ask-first list (deleting, sudo, pushing, system settings, anything in ~/Sync) are paused for the owner's yes automatically. If one is refused, carry on without it.
- Never try to reach Hecate's hub or its files.
- When the task is finished, end with one short sentence saying what you did.`;

const VERIFIER_APPEND = `
HECATE-VERIFIER. You are an independent, read-only reviewer. You did not do this work.
Check the work against the brief using only Read, Glob and Grep. Be strict: a pass means the brief is met as written.
End your reply with exactly one line: "VERDICT: pass — <one sentence>" or "VERDICT: fail — <what is wrong, one sentence>".`;

// Read-only tools need no yes in acceptEdits mode, so they are not listed (a bare name here would also
// hide them from canUseTool).
const WORKER_ALLOWED = [
  "Bash(git status:*)",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git show:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(ls:*)",
  "Bash(npm test:*)",
  "Bash(npm run:*)",
  "Bash(swift build:*)",
  "Bash(swift test:*)",
  "Bash(scripts/check:*)",
];
const VERIFIER_TOOLS = ["Read", "Glob", "Grep"];

/**
 * The real boundary. The guard in guard.ts only decides what to ask the owner about; it reads command text and
 * can be talked around. This is enforced below it: shell commands run in the OS sandbox (Seatbelt on macOS) with no
 * way out, cannot read or write Hecate's home and reach only the listed hosts (so never the hub); file tools stay
 * inside the project; WebFetch is off, as it is not covered by the sandbox's network rules.
 */
export function confinement(s: Pick<RunnerSettings, "privatePaths" | "allowedDomains">) {
  const paths = [...new Set(s.privatePaths)];
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      filesystem: { denyRead: paths, denyWrite: paths },
      network: { allowedDomains: s.allowedDomains, strictAllowlist: true },
    },
    settings: { permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true } },
    disallowedTools: ["WebFetch", ...paths.flatMap((p) => [`Read(/${p}/**)`, `Edit(/${p}/**)`])],
  };
}

interface SessionResult {
  sdkSessionId: string | null;
  /** The session's running total; null when it ended before any turn reported one (stopped or failed mid-turn). */
  totalCostUsd: number | null;
  subtype: string;
  isError: boolean;
  text: string;
  inputTokens: number;
  outputTokens: number;
}

const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } });

function recommended(options: { label: string }[]): string {
  return (options.find((o) => /recommended/i.test(o.label)) ?? options[0]).label;
}

export function endsWithQuestion(text: string | undefined): boolean {
  if (!text) return false;
  const lines = text.trim().split("\n").filter((l) => l.trim());
  return /\?["')\]*_]*$/.test(lines[lines.length - 1]?.trim() ?? "");
}

export function parseVerdict(text: string): { pass: boolean; text: string } {
  const matches = [...text.matchAll(/VERDICT:\s*(pass|fail)\b[\s—–:-]*(.*)/gi)];
  const m = matches[matches.length - 1];
  if (!m) return { pass: false, text: "The verifier gave no verdict." };
  return { pass: m[1].toLowerCase() === "pass", text: m[2].trim() || (m[1].toLowerCase() === "pass" ? "Passed." : "Failed.") };
}

function oneLine(text: string, max = 160): string {
  const line = text.trim().split("\n").filter((l) => l.trim()).pop() ?? "";
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

/** Runs one SDK session and turns its messages into hub events. */
async function runSession(
  s: RunnerSettings,
  ctx: { project: Project; task: Task; hubSessionId: string; role: "worker" | "verifier" },
  prompt: string,
  opts: { resume: string | null; budgetUsd: number; abort: AbortController; conversation?: Conversation },
): Promise<SessionResult> {
  const { hub } = s;
  const { project, task, hubSessionId, role } = ctx;
  const ids = { projectId: project.id, taskId: task.id, sessionId: hubSessionId };
  const guardCtx: GuardContext = { projectPath: project.path, hecateHome: s.hecateHome, hubPort: s.hubPort, home: s.home };

  const ask = async (title: string, command: string, detail: string, group: string, signal: AbortSignal) => {
    const item = await hub.openItem({ ...ids, group, kind: "approval", title, detail, command, options: APPROVAL_OPTIONS, defaultLabel: APPROVAL_DEFAULT });
    const done = await hub.waitFor(item.id, signal);
    return done.status === "answered" && done.answer === "Allow";
  };

  const preToolUse: HookCallback = async (input, toolUseID, { signal }) => {
    const i = input as PreToolUseHookInput;
    const toolInput = (i.tool_input ?? {}) as Record<string, unknown>;

    if (i.tool_name === "AskUserQuestion") {
      if (role !== "worker" || i.agent_id) return deny("Only the main session may ask the owner a question.");
      const questions = (toolInput.questions ?? []) as { question: string; header?: string; options: { label: string; description?: string }[] }[];
      const items = [];
      for (const q of questions) {
        items.push(
          await hub.openItem({
            ...ids,
            group: toolUseID ?? hubSessionId,
            kind: "question",
            title: q.question,
            detail: q.header ?? null,
            options: q.options.slice(0, 4).map((o) => ({ label: o.label, text: o.description ?? "" })),
            defaultLabel: recommended(q.options.slice(0, 4)),
          }),
        );
      }
      const answered = await Promise.all(items.map((it) => hub.waitFor(it.id, signal)));
      if (answered.some((a) => a.status !== "answered")) return deny("The question was withdrawn before the owner answered. Carry on with the sensible default.");
      const answers: Record<string, string> = {};
      questions.forEach((q, k) => (answers[q.question] = answered[k].answer!));
      return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, updatedInput: { ...toolInput, answers } } };
    }

    const g = classify(i.tool_name, toolInput, guardCtx);
    if (g.action === "deny") return deny(g.reason);
    if (g.action === "approve") {
      const { title, command } = describeCall(i.tool_name, toolInput);
      const yes = await ask(title, command, g.reason, toolUseID ?? hubSessionId, signal);
      if (!yes) return deny("The owner said no to this call. Carry on without it.");
      return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "allow" as const, permissionDecisionReason: "Approved by the owner in the inbox." } };
    }
    return {};
  };

  const stop: HookCallback = async (input) => {
    const i = input as StopHookInput;
    if (role === "worker" && !i.stop_hook_active && endsWithQuestion(i.last_assistant_message)) return { decision: "block" as const, reason: NO_CHAT_QUESTIONS };
    return {};
  };

  // Anything the normal permission flow would have asked about goes to the inbox as well.
  const canUseTool: CanUseTool = async (toolName, input, { signal, toolUseID, decisionReason }) => {
    if (role === "verifier") return { behavior: "deny", message: "The verifier is read-only." };
    const { title, command } = describeCall(toolName, input);
    const yes = await ask(title, command, decisionReason ?? "This tool needs a yes.", toolUseID, signal);
    return yes ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The owner said no to this call. Carry on without it." };
  };

  const q = query({
    prompt: opts.conversation ?? prompt,
    options: {
      cwd: project.path,
      model: role === "worker" ? s.model : s.verifierModel,
      resume: opts.resume ?? undefined,
      env: s.env,
      settingSources: s.settingSources,
      permissionMode: role === "worker" ? "acceptEdits" : "dontAsk",
      allowedTools: role === "worker" ? WORKER_ALLOWED : VERIFIER_TOOLS,
      tools: role === "verifier" ? VERIFIER_TOOLS : undefined,
      maxBudgetUsd: opts.budgetUsd,
      maxTurns: role === "worker" ? 200 : 25,
      systemPrompt: { type: "preset", preset: "claude_code", append: role === "worker" ? WORKER_APPEND : VERIFIER_APPEND },
      hooks: {
        PreToolUse: [{ hooks: [preToolUse], timeout: 7 * 24 * 3600 }],
        Stop: [{ hooks: [stop] }],
      },
      canUseTool: role === "worker" ? canUseTool : undefined,
      ...confinement(s),
      abortController: opts.abort,
    },
  });

  let result: SessionResult | null = null;
  let sdkSessionId: string | null = opts.resume;
  let lastText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  try {
    for await (const m of q as AsyncIterable<SDKMessage>) {
      const x = m as any;
      if (x.type === "system" && x.subtype === "init") {
        sdkSessionId = x.session_id;
        if (role === "worker") await hub.event({ ...ids, kind: "session_started", data: { sdkSessionId: x.session_id, model: x.model, resumed: !!opts.resume } });
      } else if (x.type === "assistant" && !x.parent_tool_use_id) {
        for (const b of x.message?.content ?? []) {
          if (b.type === "text" && b.text?.trim()) {
            lastText = b.text;
            await hub.event({ ...ids, kind: "assistant_text", data: { role, text: b.text.slice(0, 2000) } });
          } else if (b.type === "tool_use") {
            await hub.event({ ...ids, kind: "tool_use", data: { role, name: b.name, summary: describeCall(b.name, b.input ?? {}).title.slice(0, 200) } });
          }
        }
      } else if (x.type === "user" && !x.parent_tool_use_id && Array.isArray(x.message?.content)) {
        for (const b of x.message.content) {
          if (b.type === "tool_result") await hub.event({ ...ids, kind: "tool_result", data: { role, text: resultText(b.content), isError: !!b.is_error } });
        }
      } else if (x.type === "result") {
        // Streaming input: one result per turn. Cost is a running total; tokens are per turn.
        inputTokens += Number(x.usage?.input_tokens ?? 0);
        outputTokens += Number(x.usage?.output_tokens ?? 0);
        opts.conversation?.finish();
        result = {
          sdkSessionId: x.session_id ?? sdkSessionId,
          totalCostUsd: Number(x.total_cost_usd ?? 0),
          subtype: x.subtype,
          isError: !!x.is_error,
          text: typeof x.result === "string" && x.result ? x.result : lastText || (x.errors ?? []).join("; "),
          inputTokens,
          outputTokens,
        };
        if (x.permission_denials?.length) {
          for (const d of x.permission_denials) await hub.event({ ...ids, kind: "tool_denied", data: { role, name: d.tool_name } });
        }
      }
    }
  } catch (e) {
    // The SDK throws after an error result; keep the result if one arrived.
    if (!result) {
      result = { sdkSessionId, totalCostUsd: null, subtype: "error_during_execution", isError: true, text: String(e instanceof Error ? e.message : e).slice(0, 500), inputTokens: 0, outputTokens: 0 };
    }
  }
  opts.conversation?.close();
  await hub.cancelOpen(hubSessionId).catch(() => {});
  return result!;
}

async function gitSummary(path: string): Promise<string> {
  try {
    const status = (await run("git", ["-C", path, "status", "--short"], { maxBuffer: 1 << 20 })).stdout;
    const diff = (await run("git", ["-C", path, "diff", "HEAD"], { maxBuffer: 8 << 20 }).catch(() => ({ stdout: "" }))).stdout;
    const log = (await run("git", ["-C", path, "log", "--oneline", "-5"]).catch(() => ({ stdout: "" }))).stdout;
    return `git status --short:\n${status || "(clean)"}\n\nrecent commits:\n${log}\n\ngit diff HEAD (cut at 20,000 characters):\n${diff.slice(0, 20_000)}`;
  } catch {
    return "(not a git repository: read the files the brief names)";
  }
}

async function deterministicCheck(project: Project): Promise<{ ok: boolean; text: string } | null> {
  if (!project.checkCommand) return null;
  try {
    const out = await run("/bin/sh", ["-c", project.checkCommand], { cwd: project.path, timeout: 15 * 60_000, maxBuffer: 16 << 20 });
    return { ok: true, text: (out.stdout + out.stderr).trim().split("\n").slice(-5).join("\n") };
  } catch (e: any) {
    const tail = String((e.stdout ?? "") + (e.stderr ?? "")).trim().split("\n").slice(-15).join("\n");
    return { ok: false, text: `The project's check (${project.checkCommand}) failed${e.code !== undefined ? ` with exit ${e.code}` : ""}:\n${tail}` };
  }
}

export async function runTask(task: Task, s: RunnerSettings, abort: AbortController): Promise<void> {
  const { hub } = s;
  const project = await hub.project(task.projectId);
  const base = { projectId: project.id, taskId: task.id };

  let budget = await hub.budget(project.id, task.id, task.goalId);
  if (!budget.allowed) {
    await hub.event({ ...base, kind: "budget_blocked", data: { reason: `Not started: ${budget.reason} is used up.` } });
    return;
  }

  // His stop and his messages, checked while the task runs. Messages go to the worker session that is open; any
  // that arrive while none is (during the check) stay in the hub and start the next task.
  let conversation: Conversation | null = null;
  let stoppedByOwner = false;
  const poll = setInterval(async () => {
    const open = conversation?.isOpen ? conversation : null;
    open?.hold();
    try {
      const c = await hub.control(task.id, !!open);
      for (const m of c.messages) open?.push(m);
      if (c.stop && !stoppedByOwner) {
        stoppedByOwner = true;
        abort.abort();
      }
    } catch {
      // hub restarting: try again on the next tick
    } finally {
      open?.release();
    }
  }, s.controlMs);
  try {
    await work();
  } finally {
    clearInterval(poll);
    conversation = null;
  }

  async function work(): Promise<void> {
    const resumeFrom = await hub.resume(project.id);
    let sdkSessionId = resumeFrom.sdkSessionId;
    let runningTotal = resumeFrom.costTotal;
    let prompt = `${task.brief}\n\n(Task from Hecate for the project ${project.name}.)`;

    for (let round = 0; ; round++) {
      const worker = await hub.newSession(project.id, task.id, "worker");
      s.log(`[${project.id}] worker round ${round + 1}, budget $${budget.remainingUsd}`);
      conversation = new Conversation(prompt);
      const r = await runSession(s, { project, task, hubSessionId: worker.id, role: "worker" }, prompt, { resume: sdkSessionId, budgetUsd: budget.remainingUsd, abort, conversation });

      // A resumed session reports a running total; record only this run's share.
      const resumed = !!sdkSessionId && r.sdkSessionId === sdkSessionId;
      // No total (stopped or failed before a turn ended): record nothing and keep the last total, so the next resume
      // reports this run's spend and it is charged then rather than lost.
      const total = r.totalCostUsd;
      const usd = total === null ? 0 : Math.max(0, resumed ? total - runningTotal : total);
      if (r.sdkSessionId && total !== null) {
        sdkSessionId = r.sdkSessionId;
        runningTotal = total;
        await hub.setSdkSession(worker.id, r.sdkSessionId, total);
      }
      await hub.cost({ ...base, sessionId: worker.id, role: "worker", usd, inputTokens: r.inputTokens, outputTokens: r.outputTokens, model: s.model });
      await hub.event({ ...base, sessionId: worker.id, kind: "session_result", data: { role: "worker", subtype: r.subtype, costUsd: usd, isError: r.isError } });

      if (abort.signal.aborted) {
        await stopped();
        return;
      }
      if (r.subtype === "error_max_budget_usd") {
        await hub.event({ ...base, kind: "budget_blocked", data: { reason: `Stopped at the spend cap (${budget.reason}).` } });
        return;
      }
      if (r.isError) {
        await hub.event({ ...base, kind: "task_failed", data: { reason: oneLine(r.text || r.subtype, 300) } });
        return;
      }

      // Independent check: the project's own check first, then a read-only reviewer.
      await hub.event({ ...base, kind: "verify_started" });
      let verdict: { pass: boolean; text: string };
      const det = await deterministicCheck(project);
      if (det && !det.ok) {
        verdict = { pass: false, text: det.text };
      } else {
        budget = await hub.budget(project.id, task.id, task.goalId);
        if (!budget.allowed) {
          await hub.event({ ...base, kind: "budget_blocked", data: { reason: `Work finished but not checked: ${budget.reason} is used up.` } });
          return;
        }
        const reviewer = await hub.newSession(project.id, task.id, "verifier");
        const vPrompt = [
          "The brief the worker was given:",
          task.brief,
          "",
          "What the worker said at the end:",
          r.text || "(nothing)",
          "",
          det ? `The project's own check passed:\n${det.text}\n` : "This project has no check command.",
          "",
          await gitSummary(project.path),
        ].join("\n");
        const v = await runSession(s, { project, task, hubSessionId: reviewer.id, role: "verifier" }, vPrompt, { resume: null, budgetUsd: budget.remainingUsd, abort });
        await hub.cost({ ...base, sessionId: reviewer.id, role: "verifier", usd: v.totalCostUsd ?? 0, inputTokens: v.inputTokens, outputTokens: v.outputTokens, model: s.verifierModel });
        await hub.event({ ...base, sessionId: reviewer.id, kind: "session_result", data: { role: "verifier", subtype: v.subtype, costUsd: v.totalCostUsd ?? 0, isError: v.isError } });
        if (abort.signal.aborted) {
          await stopped();
          return;
        }
        if (v.subtype === "error_max_budget_usd") {
          await hub.event({ ...base, kind: "budget_blocked", data: { reason: `Stopped at the spend cap while checking (${budget.reason}).` } });
          return;
        }
        verdict = v.isError ? { pass: false, text: `The verifier could not finish: ${oneLine(v.text, 200)}` } : parseVerdict(v.text);
      }
      await hub.event({ ...base, kind: "verdict", data: { result: verdict.pass ? "pass" : "fail", text: verdict.text } });

      if (verdict.pass) {
        await hub.event({ ...base, kind: "task_done", data: { summary: oneLine(r.text) || "Done." } });
        return;
      }
      if (round >= s.maxSendBacks) {
        await hub.event({ ...base, kind: "task_failed", data: { reason: `Sent back ${round + 1} times; last: ${verdict.text}` } });
        return;
      }
      await hub.event({ ...base, kind: "task_sent_back", data: { reason: verdict.text } });
      prompt = `The independent check sent this back: ${verdict.text}\nFix it, then end with one short sentence saying what you did.`;
      budget = await hub.budget(project.id, task.id, task.goalId);
      if (!budget.allowed) {
        await hub.event({ ...base, kind: "budget_blocked", data: { reason: `Sent back, but ${budget.reason} is used up.` } });
        return;
      }
    }
  }

  async function stopped(): Promise<void> {
    if (stoppedByOwner) await hub.event({ ...base, kind: "task_stopped", data: { reason: "Stopped by you." } });
    else await hub.event({ ...base, kind: "task_failed", data: { reason: "The runner was stopped mid-task." } });
  }
}
