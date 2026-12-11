// The runner's side of live replies: the SDK's partial-message events (includePartialMessages) become `POST /v1/live`
// ops, coalesced. A block's first text goes at once (that is what makes the reply appear quickly); after that one POST
// per 75 ms, or sooner once 4 KB wait. One POST at a time: the next is built from what the hub said it holds, so a
// failed POST is simply sent again from there, and a hub that lost a stream (a restart) gets it again from 0.
// Nothing here is a sign of life, nothing is billed and nothing is stored: see `intake`.
import { REPLY_MAX, orchSid, taskSid, type LiveBatch, type LiveKind, type LiveOp, type LiveReply } from "../shared/live.ts";

export const FLUSH_MS = 75;
export const FLUSH_BYTES = 4096;
/** The longest a session's end waits for its last live POST. */
const CLOSE_WAIT_MS = 2_000;
/** The longest the finished message's event waits for the live text before it. */
const SETTLE_WAIT_MS = 500;
const RETRY_MAX_MS = 2_000;

/** The hub's answer to one batch: `status` 200 with its reply, a refusal (4xx: never sent again), or anything else (sent again). */
export type LivePost = (b: LiveBatch) => Promise<{ status: number; body: unknown }>;

export interface LiveClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
}
const realClock: LiveClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
};

interface Stream {
  sid: string;
  kind: LiveKind;
  name: string | null;
  text: string;
  bytes: number;
  /** What the hub holds: its text length, whether it knows the stream, its tool size, whether it has the end. */
  acked: number;
  opened: boolean;
  bytesAcked: number;
  ended: boolean;
  endAcked: boolean;
  /** The hub takes nothing more for it (stored, cut at the limit, past the open cap, his Stop). */
  dead: boolean;
}

export interface LiveSenderOptions {
  flushMs?: number;
  maxBytes?: number;
  clock?: LiveClock;
  /** The hub said he pressed Stop: stop the session now rather than at the next poll. */
  onStop?: () => void;
  log?: (line: string) => void;
}

/** Where a stream belongs: a task's turn, or an orchestrator's (scope '' the main one). */
export type LiveOwnerRef = { projectId: string; taskId: string } | { scope: string };

export class LiveSender {
  private readonly streams = new Map<string, Stream>();
  private readonly order: string[] = [];
  private readonly blocks = new Map<number, string>();
  private messageId = "";
  private timer: unknown = null;
  private inFlight: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private stopped = false;
  private disabled = false;
  private closed = false;
  private readonly flushMs: number;
  private readonly maxBytes: number;
  private readonly clock: LiveClock;
  private readonly post: LivePost;
  private readonly owner: LiveOwnerRef;
  private readonly o: LiveSenderOptions;
  /** For timing: when the first text op of this sender was handed to the hub, and when the first text arrived from the model. */
  firstTextAt: number | null = null;
  firstSentAt: number | null = null;

  constructor(post: LivePost, owner: LiveOwnerRef, o: LiveSenderOptions = {}) {
    this.post = post;
    this.owner = owner;
    this.o = o;
    this.flushMs = o.flushMs ?? FLUSH_MS;
    this.maxBytes = o.maxBytes ?? FLUSH_BYTES;
    this.clock = o.clock ?? realClock;
  }

  /** One `stream_event`'s `event` (a raw Messages API stream event). */
  feed(ev: any): void {
    if (this.disabled || !ev || typeof ev !== "object") return;
    if (ev.type === "message_start") {
      this.messageId = safeId(ev.message?.id) ?? `m${this.clock.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      this.blocks.clear();
      return;
    }
    const index = Number(ev.index);
    if (!Number.isInteger(index) || index < 0 || index > 9999 || !this.messageId) return;
    if (ev.type === "content_block_start") {
      const b = ev.content_block ?? {};
      const kind: LiveKind | null = b.type === "text" ? "text" : b.type === "thinking" || b.type === "redacted_thinking" ? "thinking" : /tool_use$/.test(String(b.type)) ? "tool" : null;
      if (!kind) return;
      const sid = "taskId" in this.owner ? taskSid(this.owner.taskId, this.messageId, index) : orchSid(this.owner.scope, this.messageId, index);
      if (this.streams.has(sid)) return;
      const name = kind === "tool" && typeof b.name === "string" ? b.name.slice(0, 120).replace(/[\u0000-\u001f\u007f]/g, "") : null;
      this.streams.set(sid, { sid, kind, name, text: kind === "text" && typeof b.text === "string" ? b.text : "", bytes: 0, acked: 0, opened: false, bytesAcked: 0, ended: false, endAcked: false, dead: false });
      this.order.push(sid);
      this.blocks.set(index, sid);
      this.schedule(false);
      return;
    }
    const s = this.streams.get(this.blocks.get(index) ?? "");
    if (!s) return;
    if (ev.type === "content_block_delta") {
      const d = ev.delta ?? {};
      if (d.type === "text_delta" && s.kind === "text" && typeof d.text === "string" && d.text) {
        const first = s.text.length === 0;
        s.text += d.text;
        if (this.firstTextAt === null) this.firstTextAt = this.clock.now();
        // The first text of a block goes at once; the rest is coalesced.
        this.schedule(first && s.acked === 0);
      } else if (d.type === "input_json_delta" && s.kind === "tool" && typeof d.partial_json === "string") {
        // Only its size: the tool's input itself is never sent live.
        s.bytes += Buffer.byteLength(d.partial_json, "utf8");
        this.schedule(false);
      }
      // Thinking deltas are never forwarded.
    } else if (ev.type === "content_block_stop") {
      s.ended = true;
      this.schedule(false);
    }
  }

  /** The stream id of a block of the current message. */
  sidOf(index: number): string | null {
    return this.blocks.get(index) ?? null;
  }

  /**
   * The stream a finished block was streamed as (what its stored event carries), once each: the SDK's finished message
   * names the model message but not the block's index, so it is the first unclaimed stream of that message of the same
   * kind whose text (or tool name) is the block's.
   */
  claim(messageId: unknown, block: { type?: string; text?: string; name?: string }): string | null {
    const id = safeId(messageId);
    if (!id) return null;
    const kind = block.type === "text" ? "text" : block.type === "tool_use" ? "tool" : null;
    const of = this.order.map((sid) => this.streams.get(sid)!).filter((s) => !this.claimed.has(s.sid) && s.kind === kind && s.sid.split("/")[1] === id);
    const s = of.find((x) => (kind === "text" ? x.text === block.text : x.name === block.name)) ?? of[0] ?? null;
    if (!s) return null;
    this.claimed.add(s.sid);
    return s.sid;
  }
  private readonly claimed = new Set<string>();

  /** The latest text stream and its text so far (an orchestrator's reply, when he stops it). */
  lastText(): { sid: string; text: string } | null {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const s = this.streams.get(this.order[i])!;
      if (s.kind === "text" && s.text.trim()) return { sid: s.sid, text: s.text };
    }
    return null;
  }

  /**
   * Sends what is waiting now and waits for it (before the finished message's event, so the live row is whole first),
   * for at most half a second: a hub that doesn't answer never holds up the session (live text is only a preview).
   */
  async settle(waitMs = SETTLE_WAIT_MS): Promise<void> {
    if (this.disabled) return;
    let timer: unknown = null;
    const giveUp = new Promise<void>((r) => (timer = this.clock.setTimeout(r, waitMs)));
    await Promise.race([this.flushNow(), giveUp]);
    this.clock.clearTimeout(timer);
  }

  private async flushNow(): Promise<void> {
    this.cancelTimer();
    await this.inFlight;
    if (this.pending()) this.kick();
    await this.inFlight;
  }

  /** The session is over: one last send (bounded), then nothing more. */
  async close(): Promise<void> {
    if (this.closed) return;
    await this.settle(CLOSE_WAIT_MS);
    this.closed = true;
    this.cancelTimer();
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private waitingBytes(): number {
    let n = 0;
    for (const s of this.streams.values()) if (!s.dead) n += Math.max(0, s.text.length - s.acked);
    return n;
  }

  private pending(): boolean {
    if (this.stopped || this.disabled) return false;
    for (const s of this.streams.values()) {
      if (s.dead) continue;
      if (!s.opened || s.text.length > s.acked || s.bytes > s.bytesAcked || (s.ended && !s.endAcked)) return true;
    }
    return false;
  }

  private schedule(urgent: boolean): void {
    if (this.closed || this.stopped || this.disabled) return;
    if (urgent || this.waitingBytes() >= this.maxBytes) {
      this.cancelTimer();
      this.kick();
      return;
    }
    if (this.timer === null) {
      this.timer = this.clock.setTimeout(() => {
        this.timer = null;
        this.kick();
      }, this.flushMs);
    }
  }

  private kick(): void {
    if (this.inFlight) {
      this.again = true;
      return;
    }
    if (!this.pending()) return;
    this.inFlight = this.send().finally(() => {
      this.inFlight = null;
      if (this.failures) {
        // Sent again from what the hub holds, after a pause that grows.
        if (this.timer === null && !this.closed) {
          this.timer = this.clock.setTimeout(() => {
            this.timer = null;
            this.kick();
          }, Math.min(RETRY_MAX_MS, this.flushMs * 2 ** this.failures));
        }
      } else if (this.again) {
        this.again = false;
        this.kick();
      } else if (this.pending()) {
        // The hub holds less than was sent (it lost the stream, or a gap): the rest goes with the next flush.
        this.schedule(false);
      }
    });
  }

  private batch(): LiveOp[] {
    const ops: LiveOp[] = [];
    for (const s of this.streams.values()) {
      if (s.dead) continue;
      if (!s.opened) ops.push(s.name ? { sid: s.sid, op: "open", kind: s.kind, name: s.name } : { sid: s.sid, op: "open", kind: s.kind });
      if (s.kind === "text" && s.text.length > s.acked) ops.push({ sid: s.sid, op: "text", at: s.acked, s: s.text.slice(s.acked, s.acked + REPLY_MAX) });
      if (s.kind === "tool" && s.bytes > s.bytesAcked) ops.push({ sid: s.sid, op: "tool", bytes: s.bytes });
      if (s.ended && !s.endAcked) ops.push({ sid: s.sid, op: "end" });
    }
    return ops;
  }

  private async send(): Promise<void> {
    const ops = this.batch();
    if (!ops.length) return;
    const body: LiveBatch = "taskId" in this.owner ? { projectId: this.owner.projectId, taskId: this.owner.taskId, ops } : { scope: this.owner.scope, ops };
    const sentText = this.firstSentAt === null && ops.some((o) => o.op === "text");
    let r: { status: number; body: unknown };
    try {
      r = await this.post(body);
    } catch (e) {
      this.failures++;
      if (this.failures === 1) this.o.log?.(`live reply: the hub didn't answer (${e instanceof Error ? e.message : e}); sending again`);
      return;
    }
    if (r.status >= 400 && r.status < 500) {
      // Refused: this session's streams are not the hub's to show. Its stored replies come as always.
      this.disabled = true;
      this.o.log?.(`live reply: the hub refused it (${r.status}); no more live text for this session`);
      return;
    }
    if (r.status !== 200) {
      this.failures++;
      return;
    }
    this.failures = 0;
    if (sentText) this.firstSentAt = this.clock.now();
    const reply = r.body as LiveReply;
    const unknown = new Set(reply.unknown ?? []);
    const ended = new Set(reply.ended ?? []);
    for (const op of ops) {
      const s = this.streams.get(op.sid);
      if (!s || unknown.has(op.sid) || ended.has(op.sid)) continue;
      if (op.op === "open") s.opened = true;
      else if (op.op === "tool") s.bytesAcked = Math.max(s.bytesAcked, op.bytes);
      else if (op.op === "end") s.endAcked = true;
    }
    for (const [sid, at] of Object.entries(reply.at ?? {})) {
      const s = this.streams.get(sid);
      if (s && Number.isSafeInteger(at) && at >= 0) s.acked = Math.min(at, s.text.length);
    }
    for (const sid of unknown) {
      // The hub doesn't know it (it started again): everything again, from the open.
      const s = this.streams.get(sid);
      if (s) Object.assign(s, { opened: false, acked: 0, bytesAcked: 0, endAcked: false });
    }
    for (const sid of ended) {
      const s = this.streams.get(sid);
      if (s) s.dead = true;
    }
    if (reply.stop && !this.stopped) {
      this.stopped = true;
      this.o.onStop?.();
    }
  }
}

const safeId = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,120}$/.test(v) ? v : null);

/**
 * Every SDK message passes here first. A partial-message event goes to the live feed and stops there: it is not a sign
 * of life (the idle limit), it is not billed or counted as usage, and it is never sent to the hub's store. Anything
 * else is a sign of life and goes to the plan's usage reader, as before. Returns whether the message carries on.
 */
export function intake(x: any, h: { live: LiveSender | null; onMessage?: () => void; usage?: { message(x: unknown): void } | null }): boolean {
  if (x?.type === "stream_event") {
    // A subagent's (and so the verifier's) partial messages are not shown, as their finished ones aren't.
    if (!x.parent_tool_use_id) h.live?.feed(x.event);
    return false;
  }
  h.onMessage?.();
  h.usage?.message(x);
  return true;
}
