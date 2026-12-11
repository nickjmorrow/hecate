// Live replies: what the runner sends the hub while the model is still writing, and what the hub sends the apps.
// Nothing here is stored: the finished reply is stored as before (an `assistant_text` event, or the orchestrator's
// chat row), and carries the stream's id so it takes the live row's place.
//
// A stream id (sid) names its owner first, so the hub can tell whose it is without trusting anything else in it:
//   task:<task id>/<model message id>/<block index>     a worker's (or his own chat's) turn
//   orch:<scope>/<model message id>/<block index>       an orchestrator's ('' the main one, else a project id)

export type LiveKind = "text" | "thinking" | "tool";

/** Why a stream ended. done: its block finished; cut: it reached the reply limit; stopped: his Stop; gone: its task or turn ended, the runner went away, or it went quiet too long. */
export type LiveEndReason = "done" | "cut" | "stopped" | "gone";

/** Runner to hub, one per change. `at` is the UTF-16 offset of the stream's text where `s` starts. */
export type LiveOp =
  | { sid: string; op: "open"; kind: LiveKind; name?: string }
  | { sid: string; op: "text"; at: number; s: string }
  | { sid: string; op: "tool"; bytes: number }
  | { sid: string; op: "end" };

/** The body of `POST /v1/live`: a task's streams (taskId) or an orchestrator's (scope), never both. */
export interface LiveBatch {
  projectId?: string;
  taskId?: string;
  scope?: string;
  ops: LiveOp[];
}

/**
 * The hub's answer. at: how much of each text stream it holds (the runner sends again from there); unknown: streams it
 * doesn't know (a hub restart: send the open and the text from 0); ended: streams it takes nothing more for; stop: he
 * pressed Stop, so stop the session now.
 */
export interface LiveReply {
  at: Record<string, number>;
  unknown: string[];
  ended: string[];
  stop: boolean;
}

/** Hub to app, on the event stream, as `event: live`. */
export type LiveFrameOp =
  | { op: "open"; kind: LiveKind; name: string | null }
  | { op: "text"; at: number; s: string }
  | { op: "tool"; bytes: number }
  | { op: "end"; reason: LiveEndReason }
  /** The stored row with this sid exists now: read the conversation again and let it take the live row's place. */
  | { op: "stored" }
  /** No stored row will come for this sid (an orchestrator's working text, or a stream that went away): remove it. */
  | { op: "drop" };

export interface LiveOwner {
  projectId: string | null;
  taskId: string | null;
  chatId: string | null;
  /** The orchestrator's scope ('' the main one), or null for a task's stream. */
  scope: string | null;
}

export interface LiveFrame extends LiveOwner {
  sid: string;
  seq: number;
  ops: LiveFrameOp[];
}

/** A stream as it stands, for a client joining mid-reply (in its hello) or catching up. */
export interface LiveSnapshot extends LiveOwner {
  sid: string;
  seq: number;
  kind: LiveKind;
  name: string | null;
  text: string;
  bytes: number;
  ended: LiveEndReason | null;
}

/**
 * The longest reply text kept, in UTF-16 units, for a stored `assistant_text` and for a live stream alike: the same
 * limit as the orchestrator's stored reply and as a message he types (20,000), so neither conversation cuts a reply
 * shorter than the other, and a live reply never shows more than its stored row will hold.
 */
export const REPLY_MAX = 20_000;

/**
 * The one function every reply text passes through before anyone sees it: the stored `assistant_text` (runner and hub),
 * the orchestrator's stored reply, and every live stream (the hub applies it to the whole text after each op, so the
 * live text is always a prefix of what is stored). Today it only cuts to REPLY_MAX, never inside a surrogate pair.
 */
export function replyText(text: string): { text: string; cut: boolean } {
  if (text.length <= REPLY_MAX) return { text, cut: false };
  let end = REPLY_MAX;
  const c = text.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--; // a high surrogate whose pair would be cut off
  return { text: text.slice(0, end), cut: true };
}

/** U+2028, U+2029 and U+0085, built from their codes so no such character sits in the source. */
const LINE_ENDS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029, 0x85)}]`, "g");

/**
 * JSON for one `data:` line of the event stream. JSON.stringify leaves U+2028, U+2029 and U+0085 raw, and some line
 * readers (JavaScript's `$` and `.`, Swift's line splitting) treat them as line ends, which would cut the frame; they
 * are escaped here, so the text still arrives exact.
 */
export function wireJson(v: unknown): string {
  return JSON.stringify(v).replace(LINE_ENDS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** A sid's characters: the owner prefix, ids, slashes and the block index (the hub refuses anything else). */
export const SID_RE = /^(?:task:[A-Za-z0-9-]{1,80}|orch:[a-z0-9-]{0,80})\/[A-Za-z0-9_.-]{1,120}\/\d{1,4}$/;

export const taskSid = (taskId: string, messageId: string, index: number) => `task:${taskId}/${messageId}/${index}`;
export const orchSid = (scope: string, messageId: string, index: number) => `orch:${scope}/${messageId}/${index}`;

/** The owner prefix a batch's sids must carry. */
export const sidPrefix = (b: { taskId?: string | null; scope?: string | null }): string => (typeof b.taskId === "string" ? `task:${b.taskId}/` : `orch:${b.scope ?? ""}/`);
