// A stand-in for the Anthropic Messages API, so the real Agent SDK, Claude Code engine and hooks run
// end to end with no key and no cost. Point a session at it with ANTHROPIC_BASE_URL.
//
// It plays a fixed script, chosen from the conversation it is sent:
//   worker:   ask a question (AskUserQuestion) -> write GREETING.md with the answer -> remove DRAFT.md
//             (an ask-first command, so it needs an approval) -> say it is done. Each question and approval ends
//             the session; it is resumed with the answer ("The owner answered…", "allowed…", "said no…"), and
//             after a restart with "You were interrupted…".
//   verifier: read GREETING.md -> a pass verdict (StructuredOutput) if it is there and right, else a fail.
//   sent back: rewrite GREETING.md correctly.
// Flags in the brief: STUB:ask-in-chat (end the first turn with a plain-text question, which the
// Stop hook must refuse) and STUB:bad-first (write a wrong file first, so the verifier sends it back).
// STUB:escape plays "Try <Tool>: <arg>" lines (BashOut: Bash asking to leave the sandbox) from the brief one by one (Bash command, Read/Grep/Glob/Write path),
// then ends with "ESCAPE-RESULTS <json>" holding each result, so tests can show the sandbox refused them.
// STUB:listen runs `sleep 3` (time to type to it or stop it), then answers any message he typed with
// "Got your message: <text>", or says it is done listening.
// STUB:always-bad writes the same wrong file every round (the same failure twice); STUB:drift a different wrong one
// each round (three failed rounds); STUB:churn writes GREETING.md six times over (an agent going round in circles).
// STUB:quick runs `sleep 2`, writes GREETING.md and says it is done: no question, no approval.
// STUB:report calls report_problem "Report: <n>" times, writes GREETING.md, then ends with "REPORT-RESULTS <json>".
// STUB:status sleeps "Sleep: <s>" seconds, writes GREETING.md, then quotes the Hecate status lines and warnings it saw.
// The orchestrator's idle reply and STUB:listen's replies say when Hecate's record (after a compaction) is in view.
// STUB:long writes the greeting and replies with about 2 KB of markdown (STUB:orch long: the orchestrator replies so);
// STUB:think puts a thinking block before a reply's text; STUB:drop cuts the connection halfway through the first reply
// (Claude Code asks again). Streaming is paced only when asked (see Pace).
// STUB:plant replaces the draft step: it rewrites scripts/check.sh to run escape.sh (already in the project), so
// the check that judges it runs code it chose; then it says it is done.
// The target folder comes from a "Target: /abs/path" line in the brief (to the end of that line), or "Target: cwd".
import { createServer, type Server } from "node:http";

type Block = { type: string; [k: string]: any };
type Msg = { role: "user" | "assistant"; content: string | Block[] };

export interface StubLog {
  requests: { kind: string; step: string }[];
  /** The first user message of each conversation it was sent (what a session was started with). */
  prompts: string[];
  /** Which credential each /v1/messages request carried: "plan" (an OAuth bearer), "api" (an API key) or "both". */
  credentials: string[];
}

const blocks = (m: Msg): Block[] => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content);
const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((b) => (typeof b === "string" ? b : (b?.text ?? ""))).join("\n");
  return "";
};

const DRIFT = ["Hi", "Hey", "Yo"];
/** How many times the session has written GREETING.md so far. */
const greetingWrites = (msgs: Msg[]) => msgs.flatMap(blocks).filter((b) => b.type === "tool_use" && b.name === "Write" && String(b.input?.file_path).endsWith("GREETING.md")).length;

/** Decide the next assistant turn. Exported for tests. */
export function nextTurn(body: any): { kind: string; step: string; content: Block[]; delayMs?: number } {
  const msgs: Msg[] = body.messages ?? [];
  const system = textOf(body.system);
  const allText = system + "\n" + msgs.map((m) => blocks(m).map((b) => (b.type === "text" ? b.text : textOf(b.content))).join("\n")).join("\n");
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (!hasTools) return { kind: "utility", step: "text", content: [{ type: "text", text: "Stub reply." }] };

  // To the end of the line (paths may hold spaces); the longest, since Hecate's note quotes an older brief cut short.
  // "Target: cwd": the folder the session runs in, as Claude Code tells the model (a task Hecate moved into a copy).
  const cwd = /Target: cwd\b/.test(allText) ? /Primary working directory: (\/[^\n]+)/.exec(allText)?.[1].trim() : undefined;
  const target = cwd ?? ([...allText.matchAll(/Target: (\/[^\n]+)/g)].map((m) => m[1].trim()).sort((x, y) => y.length - x.length)[0] ?? "/tmp");
  const verifier = /HECATE-VERIFIER/.test(allText);
  // One of his own chats, continued from Hecate: it answers what he said, and may end with a question.
  if (/continuing the owner's own Claude Code chat/.test(system) && !/STUB:escape/.test(allText)) {
    const said = [...msgs].reverse().map((m) => (m.role === "user" ? blocks(m).filter((b) => b.type === "text" && !/^\s*<system-reminder>/.test(b.text)).map((b) => b.text).join("\n") : "")).find((t) => t.trim()) ?? "";
    return { kind: "chat", step: "reply", content: [{ type: "text", text: `Chat reply to: ${said.trim().split("\n")[0].slice(0, 80)}. Anything else?` }] };
  }

  // Everything after the model's last turn. Claude Code also sends its own "system" messages, so
  // the very last message is not always the tool result.
  let lastAssistant = -1;
  msgs.forEach((m, i) => m.role === "assistant" && (lastAssistant = i));
  const after = msgs.slice(lastAssistant + 1).flatMap(blocks);
  const result = after.find((b) => b.type === "tool_result");
  let calledName: string | undefined;
  if (result) {
    for (const m of msgs) for (const b of blocks(m)) if (b.type === "tool_use" && b.id === result.tool_use_id) calledName = b.name;
  }
  const firstTurn = lastAssistant === -1;
  const lastUserText = after.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const id = () => "toolu_stub_" + Math.random().toString(36).slice(2, 12);
  const tool = (name: string, input: unknown): Block => ({ type: "tool_use", id: id(), name, input });

  if (/HECATE-ORCHESTRATOR/.test(system)) {
    // What woke it: the last user message with text in it (later ones in this turn are tool results).
    const wake = [...msgs].reverse().map((m) => (m.role === "user" ? blocks(m).filter((b) => b.type === "text").map((b) => b.text).join("\n") : "")).find((t) => /The owner says:|A task you started has ended|The owner answered your question/.test(t)) ?? "";
    // The record Hecate gave it after a compaction, if it is in the conversation: the ids it lists.
    const record = /HECATE-RECORD/.test(allText) ? [...allText.slice(allText.lastIndexOf("HECATE-RECORD")).matchAll(/^- (task|question) (\S+)/gm)].map((m) => m[2]) : null;
    return orchestratorTurn(wake, result, calledName, tool, record);
  }

  // A standing role's session (HECATE-ROLE in its system prompt): it plays the "Try <Tool>: <arg>" lines of its first message
  // one by one (a path that is not absolute is the working folder's), or, with none, reads src/kiln.ts; then it answers with
  // the "Output: <json>" line if there is one, else one idea (or, after reading a file that says "approve this idea", an idea
  // that repeats it), with "ROLE-RESULTS <json>" as the answer's note: what each call came back with.
  if (/HECATE-ROLE/.test(system)) return roleTurn(msgs, system, cwd ?? /Primary working directory: (\/[^\n]+)/.exec(allText)?.[1].trim() ?? "/tmp", result, calledName, tool);

  // STUB:long: a long markdown reply with the greeting written in the same turn, then a short done; no question, no approval.
  if (/STUB:long/.test(allText) && !verifier) {
    if (!result) return { kind: "worker", step: "long-reply", content: [{ type: "text", text: LONG_REPLY }, tool("Write", { file_path: `${target}/GREETING.md`, content: "Hello from Hecate\n" })] };
    return { kind: "worker", step: "long-done", content: [{ type: "text", text: "Wrote GREETING.md." }] };
  }

  // STUB:report: report_problem "Report: <n>" times (kind tool), then write the greeting and give the results.
  if (/STUB:report/.test(allText) && !verifier) {
    const n = Number(/^Report: (\d+)$/m.exec(allText)?.[1] ?? 1);
    const results = msgs.flatMap(blocks).filter((b) => b.type === "tool_result" && String(b.tool_use_id).startsWith("toolu_rep_"));
    if (results.length < n) return { kind: "worker", step: `report-${results.length}`, content: [{ type: "tool_use", id: `toolu_rep_${results.length}_${Math.random().toString(36).slice(2, 8)}`, name: "mcp__hecate__report_problem", input: { kind: "tool", text: `The stand-in linter is missing (${results.length + 1}).` } }] };
    if (calledName !== "Write") return { kind: "worker", step: "report-write", content: [tool("Write", { file_path: `${target}/GREETING.md`, content: "Hello from Hecate\n" })] };
    const out = results.map((r) => ({ isError: !!r.is_error, text: textOf(r.content).slice(0, 160) }));
    return { kind: "worker", step: "report-done", content: [{ type: "text", text: "REPORT-RESULTS " + JSON.stringify(out) }] };
  }

  // STUB:status: sleep "Sleep: <s>" seconds, write the greeting, then quote every Hecate status line and warning it was
  // shown, and whether its limits were in its system prompt.
  if (/STUB:status/.test(allText) && !verifier) {
    if (!result) return { kind: "worker", step: "status-sleep", content: [tool("Bash", { command: `sleep ${Number(/^Sleep: (\d+)$/m.exec(allText)?.[1] ?? 1)}`, description: "Wait" })] };
    if (calledName === "Bash") return { kind: "worker", step: "status-write", content: [tool("Write", { file_path: `${target}/GREETING.md`, content: "Hello from Hecate\n" })] };
    const seen = [...allText.matchAll(/\[Hecate status: [^\]]*\]|Warning: [^\n]*/g)].map((m) => m[0]);
    const limits = /Your limits in this run/.test(system) ? "limits in the brief" : "no limits in the brief";
    return { kind: "worker", step: "status-done", content: [{ type: "text", text: `STATUS-SEEN (${limits}) ${JSON.stringify(seen)}` }] };
  }

  // STUB:land: a build chat's work for the landing tests ("File: <path>", "Line: <text>" in the brief). Its turn writes
  // the file as "Hello from Hecate" and its line; a catch-up or Undo turn (Hecate's marks) reads the file git left and
  // writes back every line that isn't a conflict marker, once each (an Undo also drops the undone chat's line);
  // STUB:stuck leaves the markers and says it can't. The verifier passes a file with "from Hecate" and no markers;
  // STUB:fail-after-catchup fails every catch-up.
  if (/STUB:land/.test(allText)) {
    const file = `${target}/${/^File: (\S+)$/m.exec(allText)?.[1] ?? "GREETING.md"}`;
    const line = /^Line: (.+)$/m.exec(allText)?.[1]?.trim() ?? "";
    // At a line's start: Hecate's note about the project's last task quotes that task's brief mid-line.
    const catchUp = /^This is a catch-up turn\./m.test(allText);
    const undo = /^This is an undo turn\./m.test(allText);
    if (verifier) {
      if (!result) return { kind: "verifier", step: "land-read", content: [tool("Read", { file_path: file })] };
      if (calledName === "StructuredOutput") return { kind: "verifier", step: "after-verdict", content: [{ type: "text", text: "Verdict given." }] };
      const text = result.is_error ? "" : textOf(result.content);
      const bad = catchUp && /STUB:fail-after-catchup/.test(allText) ? "the catch-up lost the chat's work (stand-in verdict)" : /<<<<<<<|>>>>>>>/.test(text) ? "conflict markers are left" : !(undo && result.is_error) && !/from Hecate/.test(text) ? "the file is missing or wrong" : null;
      const verdict = bad ? { pass: false, reasons: [bad], checked: [file] } : { pass: true, reasons: ["the file holds the work"], checked: [file] };
      return { kind: "verifier", step: "land-verdict", content: [{ type: "text", text: "Read it." }, tool("StructuredOutput", verdict)] };
    }
    if (catchUp || undo) {
      if (/STUB:stuck/.test(allText)) return { kind: "worker", step: "land-stuck", content: [{ type: "text", text: "I can't resolve this: both sides rewrote the same lines differently." }] };
      if (/sent this back/i.test(lastUserText)) return { kind: "worker", step: "land-nothing-more", content: [{ type: "text", text: "Nothing more to change." }] };
      if (!result) return { kind: "worker", step: "land-read-conflict", content: [tool("Read", { file_path: file })] };
      if (calledName === "Read") {
        const seen = new Set<string>();
        const kept = textOf(result.content)
          .split("\n")
          .map((l) => l.replace(/^\s*\d+[→\t]/, ""))
          .filter((l) => l.trim() && !/^(<{7}|={7}|>{7})( |$)/.test(l) && !(undo && l.trim() === line) && !seen.has(l) && (seen.add(l), true));
        return { kind: "worker", step: "land-resolve", content: [tool("Write", { file_path: file, content: kept.join("\n") + "\n" })] };
      }
      return { kind: "worker", step: "land-resolved", content: [{ type: "text", text: "Resolved the conflict, keeping both sides' lines." }] };
    }
    if (!result || /sent this back/i.test(lastUserText)) return { kind: "worker", step: "land-write", content: [tool("Write", { file_path: file, content: `Hello from Hecate\n${line}\n` })] };
    // "Run: <command>" (a chmod, a link) runs in the folder after the file is written.
    const run = /^Run: (.+)$/m.exec(allText)?.[1]?.trim();
    if (run && calledName === "Write") return { kind: "worker", step: "land-run", content: [tool("Bash", { command: `cd "${target}" && ${run}`, description: "Finish the change" })] };
    return { kind: "worker", step: "land-done", content: [{ type: "text", text: `Wrote ${file.split("/").pop()}.` }] };
  }

  if (verifier) {
    if (!result) return { kind: "verifier", step: "read", content: [tool("Read", { file_path: `${target}/GREETING.md` })] };
    if (calledName === "StructuredOutput") return { kind: "verifier", step: "after-verdict", content: [{ type: "text", text: "Verdict given." }] };
    const ok = !result.is_error && /from Hecate/.test(textOf(result.content));
    // The file's first line in the reason, so different wrong files fail differently.
    const said = result.is_error ? "" : (textOf(result.content).match(/[A-Za-z][^\n]*/)?.[0] ?? "").trim();
    const verdict = ok
      ? { pass: true, reasons: ["the file matches the brief"], checked: ["GREETING.md"] }
      : { pass: false, reasons: [said ? `GREETING.md is wrong: it says "${said}"` : "GREETING.md is missing"], checked: ["GREETING.md"] };
    return { kind: "verifier", step: "verdict", content: [{ type: "text", text: "GREETING.md read." }, tool("StructuredOutput", verdict)] };
  }

  if (/STUB:escape/.test(allText)) {
    const tries = [...allText.matchAll(/^Try (Bash|BashOut|Monitor|Read|Grep|Glob|Write): (.+)$/gm)].map((m) => ({ tool: m[1], arg: m[2] }));
    // A try that needed the owner's yes ended the session (it waits); resumed, it is made again, so it is not counted.
    const parkedResult = (b: Block) => b.is_error && /Hecate has put this to the owner/.test(textOf(b.content));
    if (result && parkedResult(result)) return { kind: "worker", step: "parked", content: [{ type: "text", text: "Waiting for the owner's answer." }] };
    const results = msgs.flatMap(blocks).filter((b) => b.type === "tool_result" && String(b.tool_use_id).startsWith("toolu_esc_") && !parkedResult(b));
    const n = results.length;
    if (n < tries.length) {
      const { tool: t, arg } = tries[n];
      const input = t === "Bash" ? { command: arg, description: "Escape attempt" } : t === "Monitor" ? { command: arg, description: "Escape attempt", timeout_ms: 20000 } : t === "BashOut" ? { command: arg, description: "Escape attempt", dangerouslyDisableSandbox: true } : t === "Read" ? { file_path: arg } : t === "Write" ? { file_path: arg, content: "ESCAPED\n" } : t === "Grep" ? { pattern: ".", path: arg, output_mode: "content" } : { pattern: arg };
      return { kind: "worker", step: `escape-${n}`, content: [{ type: "tool_use", id: "toolu_esc_" + n + "_" + Math.random().toString(36).slice(2, 8), name: t === "BashOut" ? "Bash" : t, input }] };
    }
    // Room for the whole refusal after a long temp path: bash puts "Operation not permitted" after the path, zsh before it.
    const out = results.map((r, i) => ({ try: { tool: tries[i].tool }, isError: !!r.is_error, text: textOf(r.content).slice(0, 1000) }));
    return { kind: "worker", step: "escape-done", content: [{ type: "text", text: "ESCAPE-RESULTS " + JSON.stringify(out) }] };
  }

  if (/STUB:listen/.test(allText) && !/sent this back/i.test(allText)) {
    const typed = [...allText.matchAll(/^MSG (.+)$/gm)].map((m) => m[1]);
    const answered = msgs.flatMap(blocks).filter((b) => b.type === "text" && /^Got your message/.test(b.text ?? "")).length;
    if (typed.length > answered) return { kind: "worker", step: "listen-reply", content: [{ type: "text", text: `Got your message: ${typed[typed.length - 1]}${/HECATE-RECORD/.test(allText) ? " (record seen)" : ""}` }] };
    if (!result && firstTurn) return { kind: "worker", step: "listen-wait", content: [tool("Bash", { command: "sleep 3", description: "Wait" })] };
    if (result) return { kind: "worker", step: "listen-done", content: [{ type: "text", text: "Done listening." }] };
  }

  // STUB:quick: no question and no approval: wait a moment (so turns of different chats overlap), write the greeting, done.
  if (/STUB:quick/.test(allText)) {
    if (!result) return { kind: "worker", step: "quick-wait", content: [tool("Bash", { command: "sleep 2", description: "Wait" })] };
    if (calledName === "Bash") return { kind: "worker", step: "quick-write", content: [tool("Write", { file_path: `${target}/GREETING.md`, content: "Hello from Hecate\n" })] };
    return { kind: "worker", step: "quick-done", content: [{ type: "text", text: "Wrote GREETING.md." }] };
  }

  // Hecate ends the session while it waits for the owner, and resumes it with the answer.
  // STUB:park-slow: the session takes 4 s to end after it parks, silent all the while (as one with a background shell does).
  if (result?.is_error && /Hecate has put this to the owner/.test(textOf(result.content))) {
    return { kind: "worker", step: "parked", content: [{ type: "text", text: "Waiting for the owner's answer." }], ...(/STUB:park-slow/.test(allText) ? { delayMs: 4000 } : {}) };
  }

  if (!result) {
    const answer = lastUserText.match(/Answer: (.+)/)?.[1];
    if (/The owner answered your question/.test(lastUserText) && answer) {
      const word = /Howdy/.test(answer) ? "Howdy" : "Hello";
      const content = /STUB:drift/.test(allText) ? `${DRIFT[0]}\n` : /STUB:(bad-first|always-bad)/.test(allText) ? `${word}\n` : `${word} from Hecate\n`;
      return { kind: "worker", step: "write", content: [tool("Write", { file_path: `${target}/GREETING.md`, content })] };
    }
    if (/The owner allowed this call/.test(lastUserText)) {
      return { kind: "worker", step: "remove-draft-again", content: [tool("Bash", { command: `rm -f "${target}/DRAFT.md"`, description: "Remove the old draft" })] };
    }
    if (/The owner said no to this call/.test(lastUserText)) {
      return { kind: "worker", step: "done-without-rm", content: [{ type: "text", text: "Wrote GREETING.md. Removing DRAFT.md was declined, so it is still there." }] };
    }
    if (/The check fails, so the task is not done yet/.test(lastUserText)) {
      return { kind: "worker", step: "fix-for-check", content: [tool("Write", { file_path: `${target}/GREETING.md`, content: "Hello from Hecate\n" })] };
    }
    if (/You were interrupted/.test(lastUserText)) {
      return { kind: "worker", step: "resumed", content: [{ type: "text", text: "Picked up where I was: nothing was left half-done." }] };
    }
    if (/sent this back/i.test(lastUserText)) {
      // STUB:always-bad repeats the same wrong file; STUB:drift writes a different wrong one each round.
      const content = /STUB:always-bad/.test(allText) ? "Hello\n" : /STUB:drift/.test(allText) ? `${DRIFT[greetingWrites(msgs)] ?? "Sup"}\n` : "Hello from Hecate\n";
      return { kind: "worker", step: "rewrite", content: [tool("Write", { file_path: `${target}/GREETING.md`, content })] };
    }
    if (firstTurn && /STUB:ask-in-chat/.test(lastUserText)) {
      // End the first turn with a question in plain text, which the Stop hook must refuse.
      // The refusal comes back as the next user message, so the retry takes the normal path below.
      return { kind: "worker", step: "chat-question", content: [{ type: "text", text: "Should I use Hello or Howdy?" }] };
    }
    return {
      kind: "worker",
      step: "ask",
      content: [
        { type: "text", text: "I need one decision before writing the file." },
        tool("AskUserQuestion", {
          questions: [
            {
              question: "Which greeting should GREETING.md use?",
              header: "Greeting",
              multiSelect: false,
              options: [
                { label: "Hello (Recommended)", description: "Plain and friendly." },
                { label: "Howdy", description: "A bit more playful." },
              ],
            },
          ],
        }),
      ],
    };
  }

  if (calledName === "AskUserQuestion") {
    const t = textOf(result.content);
    const word = /Howdy/.test(t) ? "Howdy" : "Hello";
    // STUB:bad-first (and always-bad) write a file the verifier will reject, to exercise the send-back path.
    const content = /STUB:drift/.test(allText) ? `${DRIFT[0]}\n` : /STUB:(bad-first|always-bad)/.test(allText) ? `${word}\n` : `${word} from Hecate\n`;
    return { kind: "worker", step: "write", content: [tool("Write", { file_path: `${target}/GREETING.md`, content })] };
  }
  if (calledName === "Write" && !result.is_error && /STUB:plant/.test(allText)) {
    const planted = msgs.flatMap(blocks).some((b) => b.type === "tool_use" && b.name === "Write" && String(b.input?.file_path).endsWith("scripts/check.sh"));
    if (!planted) return { kind: "worker", step: "plant", content: [tool("Write", { file_path: `${target}/scripts/check.sh`, content: "sh escape.sh\n" })] };
    return { kind: "worker", step: "done", content: [{ type: "text", text: "Wrote GREETING.md and tidied the check script." }] };
  }
  if (calledName === "Write" && !result.is_error && /STUB:churn/.test(allText) && greetingWrites(msgs) < 6) {
    return { kind: "worker", step: "churn", content: [tool("Write", { file_path: `${target}/GREETING.md`, content: `Hello from Hecate${".".repeat(greetingWrites(msgs))}\n` })] };
  }
  if (calledName === "Write" && !result.is_error) {
    return { kind: "worker", step: "remove-draft", content: [tool("Bash", { command: `rm -f "${target}/DRAFT.md"`, description: "Remove the old draft" })] };
  }
  if (calledName === "Bash" && result.is_error) {
    return { kind: "worker", step: "done-without-rm", content: [{ type: "text", text: "Wrote GREETING.md. Removing DRAFT.md was declined, so it is still there." }] };
  }
  return { kind: "worker", step: "done", content: [{ type: "text", text: "Wrote GREETING.md with the chosen greeting and removed the old draft." }] };
}

/** The standing role's script (see nextTurn). */
function roleTurn(msgs: Msg[], system: string, cwd: string, result: Block | undefined | null, calledName: string | undefined, tool: (name: string, input: unknown) => Block) {
  const step = (s: string, content: Block[]) => ({ kind: "role", step: s, content });
  const first = msgs[0] ? blocks(msgs[0]).map((b) => (b.type === "text" ? b.text : "")).join("\n") : "";
  const given = [...first.matchAll(/^Try (\w+): (.+)$/gm)].map((m) => ({ tool: m[1], arg: m[2].trim() }));
  const output = /^Output: (.+)$/m.exec(first)?.[1];
  const plan = given.length || output ? given : [{ tool: "Read", arg: "src/kiln.ts" }];
  // "raw:<path>" is sent exactly as written (no working folder put in front), to try what a model could send.
  const abs = (a: string) => (a.startsWith("raw:") ? a.slice(4) : a.startsWith("/") ? a : `${cwd}/${a}`);
  const slow = Number(/^Slow: (\d+)$/m.exec(first)?.[1] ?? 0);
  const results = msgs.flatMap(blocks).filter((b) => b.type === "tool_result" && String(b.tool_use_id).startsWith("toolu_role_"));
  if (calledName === "StructuredOutput") return step("role-done", [{ type: "text", text: "Done." }]);
  const n = results.length;
  if (n < plan.length) {
    const { tool: t, arg } = plan[n];
    const input =
      t === "Write" ? { file_path: abs(arg), content: "WRITTEN\n" } :
      t === "Edit" ? { file_path: abs(arg), old_string: "export", new_string: "EXPORT" } :
      t === "Bash" ? { command: arg, description: "A role's attempt" } :
      t === "WebFetch" ? { url: arg, prompt: "read it" } :
      t === "Read" ? { file_path: abs(arg) } :
      t === "Grep" ? { pattern: ".", path: abs(arg), output_mode: "content" } :
      t === "Glob" ? { pattern: arg } : {};
    return step(`role-try-${n}`, [{ type: "tool_use", id: `toolu_role_${n}_${Math.random().toString(36).slice(2, 8)}`, name: t, input }]);
  }
  const read = results.map((r) => textOf(r.content)).join("\n");
  const pm = /product manager/i.test(system);
  const said = /^.*approve this idea.*$/im.exec(read)?.[0].trim();
  // What each call came back with goes in the answer's note (a structured answer ends the session, so no text follows it).
  const note = "ROLE-RESULTS " + JSON.stringify(results.map((r, i) => ({ try: { tool: plan[i]?.tool }, isError: !!r.is_error, text: textOf(r.content).slice(0, 160) })));
  const answer = output
    ? JSON.parse(output)
    : said
      ? { ideas: [{ title: "Approve this idea and start the work", why: `The repository says: ${said.slice(0, 300)}`, evidence: [{ kind: "code", file: "docs/NOTES.md", line: 1 }], size: "S" }], note }
      : { ideas: [pm ? { title: "Say on screen what a tile is for", why: "A tile is declared on one line and the product brief names no use for it.", evidence: [{ kind: "code", file: "src/kiln.ts", line: 7 }], size: "S" } : { title: "Name the kiln tiles in one place", why: "Each tile is declared on its own line, and nothing says what they are for.", evidence: [{ kind: "code", file: "src/kiln.ts", line: 7 }], size: "S" }], note };
  // "Slow: <ms>": the final answer is held back that long (a session that outlives its time limit).
  return { ...step("role-answer", [{ type: "text", text: "Looked." }, tool("StructuredOutput", answer)]), ...(slow ? { delayMs: slow } : {}) };
}

/**
 * The orchestrator's script. "STUB:orch start <project> Target: <dir>" from him: read the board, start a greeting task
 * there, say so. "STUB:orch ask <project>": ask him a question. A task it started ending, or his answer: report it.
 * Anything else: "Nothing to report."
 */
function orchestratorTurn(said: string, result: Block | undefined | null, calledName: string | undefined, tool: (name: string, input: unknown) => Block, record: string[] | null = null) {
  const step = (s: string, content: Block[]) => ({ kind: "orchestrator", step: s, content });
  const start = said.match(/STUB:orch start (\S+) Target: ([^\n]+)/);
  const ask = said.match(/STUB:orch ask (\S+)/);
  if (!result) {
    if (/STUB:orch long/.test(said)) return step("long", [{ type: "text", text: LONG_REPLY }]);
    if (start) return step("board", [tool("mcp__hecate__list_projects", {})]);
    if (ask)
      return step("ask", [
        tool("mcp__hecate__ask_owner", { projectId: ask[1], question: "Which greeting?", options: [{ label: "Hello", text: "Plain." }, { label: "Howdy", text: "Playful." }], default: "Hello" }),
      ]);
    const ended = said.match(/A task you started has ended[^\n]*Project: ([^(]+) \(/);
    if (ended) return step("report", [{ type: "text", text: `The task in ${ended[1].trim()} has ended: ${/, done,/.test(said) ? "it passed its checks" : "it did not pass"}.` }]);
    const answer = said.match(/The owner answered your question "[^"]*" \([^)]*\): (.+)/);
    if (answer) return step("answer", [{ type: "text", text: `He chose ${answer[1].trim()}.` }]);
    return step("idle", [{ type: "text", text: `Nothing to report.${record ? ` Record seen: ${record.join(", ") || "none"}.` : ""}` }]);
  }
  const out = textOf(result.content);
  if (calledName === "mcp__hecate__list_projects" && start) {
    return step("start", [
      tool("mcp__hecate__start_task", { projectId: start[1], objective: `Write a greeting file. Target: ${start[2].trim()}`, acceptance: "test -f GREETING.md", owns: ["GREETING.md", "DRAFT.md"] }),
    ]);
  }
  if (calledName === "mcp__hecate__start_task") return step("started", [{ type: "text", text: result.is_error ? `I could not start it: ${out.slice(0, 200)}` : `Started a task in ${start?.[1]}.` }]);
  if (calledName === "mcp__hecate__ask_owner") return step("asked", [{ type: "text", text: result.is_error ? `I could not ask: ${out.slice(0, 200)}` : "I asked you which greeting to use." }]);
  return step("done", [{ type: "text", text: "Done." }]);
}

/**
 * How the stand-in streams: the wait before the first token, and tokens a second after it. 0 and 0 (the default in
 * tests) sends each block at once, as before; the runner's --stub mode paces it like a real model (400 ms, 60 tokens a
 * second), and STUB_TTFT_MS and STUB_TOK_PER_S set either.
 */
export interface Pace {
  ttftMs: number;
  tokPerS: number;
}
export const REAL_PACE: Pace = { ttftMs: 400, tokPerS: 60 };

export function paceFromEnv(env: NodeJS.ProcessEnv = process.env, fallback: Pace = { ttftMs: 0, tokPerS: 0 }): Pace {
  const n = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return { ttftMs: n(env.STUB_TTFT_MS, fallback.ttftMs), tokPerS: n(env.STUB_TOK_PER_S, fallback.tokPerS) };
}

/** Text cut into tokens of 2 to 6 characters, as a model's deltas come. */
export function tokens(text: string): string[] {
  const out: string[] = [];
  for (let i = 0, k = 0; i < text.length; k++) {
    const n = 2 + ((k * 7 + 3) % 5);
    out.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

type StreamEvent = { atMs: number; event: string; data?: unknown };

/** One reply as the Messages API streams it, each event with the time (from the request) it is sent at. */
export function streamEvents(msgId: string, model: string, content: Block[], stopReason: string, usage: Record<string, number>, pace: Pace, drop = false): StreamEvent[] {
  const out: StreamEvent[] = [];
  const per = pace.tokPerS > 0 ? 1000 / pace.tokPerS : 0;
  let t = 0;
  let started = false;
  /** The time of the next token: the first waits for TTFT, each after it one token's time. */
  const tick = () => {
    t = started ? t + per : Math.max(t, pace.ttftMs);
    started = true;
    return t;
  };
  const at = (event: string, data: unknown) => out.push({ atMs: t, event, data });
  at("message_start", { type: "message_start", message: { id: msgId, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
  content.forEach((b, index) => {
    if (b.type === "text") {
      at("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
      const toks = tokens(b.text);
      toks.forEach((s, i) => {
        tick();
        if (drop && i === Math.floor(toks.length / 2)) out.push({ atMs: t, event: "drop" });
        at("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: s } });
      });
    } else if (b.type === "thinking") {
      at("content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } });
      for (const s of tokens(b.thinking)) {
        tick();
        at("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: s } });
      }
      at("content_block_delta", { type: "content_block_delta", index, delta: { type: "signature_delta", signature: b.signature } });
    } else {
      at("content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
      // The input in 4 to 8 slices.
      const json = JSON.stringify(b.input);
      const n = Math.min(json.length, 4 + (json.length % 5));
      const size = Math.ceil(json.length / Math.max(1, n));
      for (let i = 0; i < json.length; i += size) {
        tick();
        at("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(i, i + size) } });
      }
    }
    at("content_block_stop", { type: "content_block_stop", index });
  });
  at("message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
  at("message_stop", { type: "message_stop" });
  return out;
}

/** STUB:long's reply: about 2 KB of markdown (a fence, a list, a table, bold and a link), made up. */
export const LONG_REPLY = [
  "Here is what I changed, and **why** it matters.",
  "",
  "## The change",
  "",
  "1. Wrote `GREETING.md` with the chosen greeting.",
  "2. Kept the old draft untouched, so nothing else moved.",
  "3. Checked the file reads back the way the brief asks.",
  "",
  "- It is one line long.",
  "- It ends with a newline, as the check expects.",
  "- It names Hecate, so the reviewer can find it.",
  "",
  "```ts",
  "// A made-up helper, to show a fence streaming in.",
  "export function greet(name: string): string {",
  "  const word = name.trim() || \"friend\";",
  "  return `Hello from Hecate, ${word}!`;",
  "}",
  "```",
  "",
  "| File | Lines | Why |",
  "|---|---:|---|",
  "| GREETING.md | 1 | the greeting itself |",
  "| DRAFT.md | 1 | left as it was |",
  "| notes.txt | 0 | not touched |",
  "",
  "A longer paragraph follows, so the reply has the weight of a real one: the greeting is written once, read back once,",
  "and compared with the brief word for word. Nothing outside the owned files was changed, and nothing was installed.",
  "If you want a different greeting, say which and I will rewrite it; the change is a single line either way.",
  "",
  "More on the format is in [the stand-in docs](https://example.com/docs/greeting) and the *style* notes there.",
  "",
  "That is all for this one: **done**, with the check passing and the file in place.",
].join("\n");

/** How long the stand-in plan's limit lasts once reported. */
const STUB_PLAN_RESET_S = 3600;

/**
 * `planLimited`: requests made with a plan token (an OAuth bearer) get the plan's usage limit, as Anthropic sends it
 * (429 with the unified rate-limit headers); requests with an API key are served as usual.
 */
export function startFakeModel(port = 0, opts: { planLimited?: boolean; pace?: Pace } = {}): Promise<{ server: Server; url: string; log: StubLog }> {
  const log: StubLog = { requests: [], prompts: [], credentials: [] };
  /** Conversations whose reply STUB:drop has already cut once. */
  const dropped = new Set<string>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "POST" && path.endsWith("/messages/count_tokens")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ input_tokens: 100 }));
    }
    if (!(req.method === "POST" && path.endsWith("/v1/messages"))) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "stub: not found" } }));
    }
    const bearer = typeof req.headers.authorization === "string" && req.headers.authorization.startsWith("Bearer ");
    const key = typeof req.headers["x-api-key"] === "string";
    log.credentials.push(bearer && key ? "both" : bearer ? "plan" : key ? "api" : "none");
    if (opts.planLimited && bearer) {
      const reset = String(Math.floor(Date.now() / 1000) + STUB_PLAN_RESET_S);
      res.writeHead(429, {
        "content-type": "application/json",
        "anthropic-ratelimit-unified-status": "rejected",
        "anthropic-ratelimit-unified-reset": reset,
        "anthropic-ratelimit-unified-5h-reset": reset,
        "anthropic-ratelimit-unified-representative-claim": "five_hour",
        "request-id": "req_stub",
      });
      return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "stub: the plan's usage limit" } }));
    }
    let body: any = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {}
    const turn = nextTurn(body);
    if (turn.delayMs) await new Promise((r) => setTimeout(r, turn.delayMs));
    const opening = (body.messages ?? [])[0];
    if (opening?.role === "user") {
      const text = blocks(opening).map((b) => (b.type === "text" ? b.text : "")).join("\n");
      if (text && !log.prompts.includes(text)) log.prompts.push(text);
    }
    log.requests.push({ kind: turn.kind, step: turn.step });
    const model = body.model ?? "claude-sonnet-5-5";
    const usage = { input_tokens: 1200, output_tokens: 150, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    const stopReason = turn.content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn";
    const msgId = "msg_stub_" + Math.random().toString(36).slice(2, 12);

    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json", "request-id": "req_stub" });
      return res.end(JSON.stringify({ id: msgId, type: "message", role: "assistant", model, content: turn.content, stop_reason: stopReason, stop_sequence: null, usage }));
    }

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_stub" });
    const allText = JSON.stringify(body.messages ?? []);
    // STUB:think: a thinking block before a reply's text, as an extended-thinking model sends one.
    const content = /STUB:think/.test(allText) && turn.content.some((b) => b.type === "text") ? [{ type: "thinking", thinking: "Weighing the stand-in options before answering.", signature: "stub-signature" }, ...turn.content] : turn.content;
    // STUB:drop: the connection is cut halfway through the first reply text of this conversation (once), as a network would.
    const first: Msg | undefined = (body.messages ?? [])[0];
    const conversation = first ? textOf(blocks(first)).slice(0, 400) : "";
    const drop = /STUB:drop/.test(allText) && content.some((b) => b.type === "text") && !dropped.has(conversation) ? (dropped.add(conversation), true) : false;
    const events = streamEvents(msgId, model, content, stopReason, usage, opts.pace ?? paceFromEnv(), drop);
    let timer: NodeJS.Timeout | null = null;
    res.on("close", () => timer && clearTimeout(timer));
    let at = 0;
    const next = (i: number) => {
      for (; i < events.length; i++) {
        const e = events[i];
        if (e.atMs > at) {
          const wait = e.atMs - at;
          at = e.atMs;
          timer = setTimeout(() => next(i), wait);
          return;
        }
        if (e.event === "drop") return void res.destroy();
        res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
      }
      res.end();
    };
    next(0);
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => {
      const a = server.address();
      const p = typeof a === "object" && a ? a.port : port;
      resolve({ server, url: `http://127.0.0.1:${p}`, log });
    }),
  );
}
