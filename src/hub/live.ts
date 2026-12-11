// Live replies in the hub: the runner's `POST /v1/live` ops become `event: live` frames on the event stream, for the
// app clients that asked with `?live=`. Everything here is in memory: no op, frame or buffer is ever written to
// SQLite, and none of it pokes the stream the old way (`data: {seq}`). The finished reply is stored as before, by the
// runner's own event (or the orchestrator's turn), and carries the stream's id; the hub then tells the clients that
// the stored row has taken the live one's place. Only his Stop makes the hub store a stream itself, once.
import type { ServerResponse } from "node:http";
import { HttpError, type Store } from "./db.ts";
import { randomUUID } from "node:crypto";
import { REPLY_MAX, SID_RE, replyText, sidPrefix, wireJson, type LiveEndReason, type LiveFrame, type LiveFrameOp, type LiveKind, type LiveOp, type LiveOwner, type LiveReply, type LiveSnapshot } from "../shared/live.ts";

export interface LiveOptions {
  /** A stream with no op for this long is ended (its runner went quiet). */
  idleMs: number;
  /** An ended stream whose stored row hasn't come is kept this long (so a client joining sees it), then dropped. */
  keepMs: number;
  /** The most streams the runner may have open at once; a stream opened past it is refused (its stored reply still comes). */
  maxOpen: number;
  /** The most ops in one batch. */
  maxOps: number;
  /** How often the hub looks for streams whose task or turn is over, or that went quiet. */
  sweepMs: number;
  /** Text held by ended streams waiting for their stored row, for one task or turn and in all (UTF-16 units); past it the oldest go. */
  maxHeldPerOwner: number;
  maxHeld: number;
  /** Stream ids remembered as stored or dropped, for one task or turn and in all; past it the oldest are forgotten. */
  maxGonePerOwner: number;
  maxGone: number;
}

export const LIVE_DEFAULTS: LiveOptions = {
  idleMs: 5 * 60_000,
  keepMs: 2 * 60_000,
  maxOpen: 32,
  maxOps: 512,
  sweepMs: 2_000,
  maxHeldPerOwner: 250_000,
  maxHeld: 1_000_000,
  maxGonePerOwner: 1024,
  maxGone: 4096,
};

/** The most text one op may carry (a resend from an early offset can carry a whole reply). */
const MAX_OP_TEXT = REPLY_MAX * 2;
const KINDS: readonly LiveKind[] = ["text", "thinking", "tool"];

interface Stream extends LiveOwner {
  sid: string;
  kind: LiveKind;
  name: string | null;
  text: string;
  bytes: number;
  seq: number;
  lastAt: number;
  ended: LiveEndReason | null;
  endedAt: number;
  /** Order of opening, so "the latest text" of an orchestrator's turn is known. */
  n: number;
}

/** Which conversations a client reads live. Only his devices (the app token) get one. */
export interface LiveFilter {
  projects: Set<string>;
  chats: Set<string>;
  scopes: Set<string>;
}

interface Client {
  res: ServerResponse;
  filter: LiveFilter;
  behind: boolean;
}

type Row = Record<string, unknown>;

export class LiveHub {
  private readonly streams = new Map<string, Stream>();
  /** Streams already stored or dropped: a late op or a resent open for one is answered "ended", never revived. */
  private readonly gone = new Map<string, number>();
  /** The same ids by their task or turn (`task:<id>` or `orch:<scope>`), oldest first, for the per-owner cap. */
  private readonly goneOf = new Map<string, Set<string>>();
  private readonly clients = new Set<Client>();
  /** New for each hub start: frame seqs start over with it, so a client holding an older epoch takes the hello's snapshots. */
  readonly epoch = randomUUID();
  private seq = 0;
  private opened = 0;
  private readonly timer: NodeJS.Timeout | null;
  readonly o: LiveOptions;
  private readonly store: Store;
  /** Stores an orchestrator's partial reply after his Stop, as its chat row with the sid as its id (never twice). */
  private readonly storeOrchestratorReply: (scope: string, text: string, id: string) => void;

  constructor(store: Store, o: Partial<LiveOptions> = {}, storeOrchestratorReply: (scope: string, text: string, id: string) => void = () => {}) {
    this.store = store;
    this.storeOrchestratorReply = storeOrchestratorReply;
    this.o = { ...LIVE_DEFAULTS, ...o };
    this.timer = this.o.sweepMs > 0 ? setInterval(() => this.sweep(), this.o.sweepMs) : null;
    this.timer?.unref();
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.clients.clear();
  }

  // ---------- clients ----------

  /** A client's `?live=` list, for his devices only: project ids, `chat:<id>`, `orch` (the main orchestrator), `orch:<project>`. Unknown names are left out. */
  filterFor(param: string | null, role: string | null): LiveFilter | null {
    if (param === null || role !== "app") return null;
    const f: LiveFilter = { projects: new Set(), chats: new Set(), scopes: new Set() };
    for (const raw of param.split(",").slice(0, 64)) {
      const x = raw.trim();
      if (x === "orch") f.scopes.add("");
      else if (x.startsWith("orch:")) {
        if (this.store.project(x.slice(5))) f.scopes.add(x.slice(5));
      } else if (x.startsWith("chat:")) {
        if (this.store.chat(x.slice(5))) f.chats.add(x.slice(5));
      } else if (x && this.store.place(x)) f.projects.add(x);
    }
    return f;
  }

  /** What a joining client's hello carries: the frame count now and every stream it reads. Call and `add` in one tick. */
  hello(f: LiveFilter): { epoch: string; seq: number; snapshots: LiveSnapshot[] } {
    return { epoch: this.epoch, seq: this.seq, snapshots: this.snapshots(f) };
  }

  add(res: ServerResponse, filter: LiveFilter): void {
    this.clients.add({ res, filter, behind: false });
  }

  remove(res: ServerResponse): void {
    for (const c of this.clients) if (c.res === res) this.clients.delete(c);
  }

  /** One stream as it stands, for a client that saw a gap (GET /v1/live?sid=). */
  snapshot(sid: string): LiveSnapshot | null {
    const s = this.streams.get(sid);
    return s ? snap(s) : null;
  }

  private snapshots(f: LiveFilter): LiveSnapshot[] {
    return [...this.streams.values()].filter((s) => reads(f, s)).map(snap);
  }

  private emit(s: Stream, ops: LiveFrameOp[]): void {
    if (!ops.length) return;
    s.seq = ++this.seq;
    const frame: LiveFrame = { sid: s.sid, seq: s.seq, projectId: s.projectId, taskId: s.taskId, chatId: s.chatId, scope: s.scope, ops };
    const line = `event: live\ndata: ${wireJson(frame)}\n\n`;
    for (const c of this.clients) {
      if (c.behind || !reads(c.filter, s)) continue;
      if (!c.res.write(line)) {
        // A slow client (a phone on a poor link): no more frames until it drains, then one snapshot of where things stand.
        c.behind = true;
        c.res.once("drain", () => {
          c.behind = false;
          if (this.clients.has(c)) c.res.write(`event: live\ndata: ${wireJson({ epoch: this.epoch, seq: this.seq, snapshots: this.snapshots(c.filter) })}\n\n`);
        });
      }
    }
  }

  // ---------- the runner's ops ----------

  /**
   * A batch from the runner (the route allows the runner's token only). Refused whole, with nothing kept or sent, unless
   * it names a task the runner has claimed and that hasn't ended (or an orchestrator whose turn is running), and every
   * sid carries that owner's prefix.
   */
  post(b: any): LiveReply {
    if (!b || typeof b !== "object" || !Array.isArray(b.ops)) throw new HttpError(400, "ops must be a list");
    const hasTask = b.taskId !== undefined && b.taskId !== null;
    const hasScope = b.scope !== undefined && b.scope !== null;
    if (hasTask === hasScope) throw new HttpError(400, "name a taskId or a scope, not both");
    let owner: LiveOwner;
    let stop: boolean;
    if (hasTask) {
      if (typeof b.taskId !== "string") throw new HttpError(400, "taskId must be a string");
      const t = this.store.db.prepare("SELECT project_id, chat_id, claimed_at, stop_requested FROM tasks WHERE id = ?").get(b.taskId) as Row | undefined;
      // Only a task the runner holds now: claimed (not queued, not parked waiting for him), not ended, in the project named.
      if (!t || t.claimed_at == null || this.store.taskEnded(b.taskId) || (b.projectId !== undefined && b.projectId !== t.project_id)) {
        throw new HttpError(403, "not a stream of a task the runner has claimed");
      }
      owner = { projectId: String(t.project_id), taskId: b.taskId, chatId: t.chat_id == null ? null : String(t.chat_id), scope: null };
      stop = Number(t.stop_requested) === 1;
    } else {
      if (typeof b.scope !== "string" || (b.scope !== "" && !this.store.project(b.scope))) throw new HttpError(400, "no such scope");
      if (b.projectId !== undefined) throw new HttpError(400, "an orchestrator's stream names no project");
      if (this.orchFlag(b.scope, "running") !== "1") throw new HttpError(403, "the orchestrator has no turn running");
      owner = { projectId: b.scope || null, taskId: null, chatId: null, scope: b.scope };
      stop = this.orchFlag(b.scope, "stop_requested") === "1";
    }
    const ops = b.ops as unknown[];
    if (!ops.length || ops.length > this.o.maxOps) throw new HttpError(400, `ops must hold 1 to ${this.o.maxOps} ops`);
    const prefix = sidPrefix(owner);
    for (const op of ops) checkOp(op, prefix);

    const reply: LiveReply = { at: {}, unknown: [], ended: [], stop };
    if (stop) {
      // His Stop: whatever the stop route left open is cut now; nothing more is taken.
      this.cut(owner.taskId !== null ? (s) => s.taskId === owner.taskId : (s) => s.scope === owner.scope);
      reply.ended = [...new Set((ops as LiveOp[]).map((o) => o.sid))];
      return reply;
    }
    const now = Date.now();
    const frames = new Map<Stream, LiveFrameOp[]>();
    const out = (s: Stream, f: LiveFrameOp) => (frames.get(s) ?? frames.set(s, []).get(s)!).push(f);
    const ended = new Set<string>();
    const unknown = new Set<string>();
    for (const op of ops as LiveOp[]) {
      let s = this.streams.get(op.sid);
      if (!s && this.gone.has(op.sid)) {
        ended.add(op.sid);
        continue;
      }
      if (op.op === "open") {
        if (s) {
          if (s.ended) ended.add(op.sid);
          continue;
        }
        if (this.openCount() >= this.o.maxOpen) {
          // Past the cap: never opened, so nothing is shown live; the stored reply comes as it always did.
          this.remember(op.sid, now);
          ended.add(op.sid);
          continue;
        }
        s = { ...owner, sid: op.sid, kind: op.kind, name: op.name ?? null, text: "", bytes: 0, seq: 0, lastAt: now, ended: null, endedAt: 0, n: ++this.opened };
        this.streams.set(op.sid, s);
        unknown.delete(op.sid);
        out(s, { op: "open", kind: s.kind, name: s.name });
        continue;
      }
      if (!s) {
        unknown.add(op.sid);
        continue;
      }
      if (s.ended) {
        ended.add(op.sid);
        continue;
      }
      s.lastAt = now;
      if (op.op === "text") {
        if (s.kind !== "text") continue;
        const len = s.text.length;
        // By offset: a repeat adds nothing, a gap adds nothing and the answer says where to send from.
        if (op.at > len || op.at + op.s.length <= len) continue;
        const whole = replyText(s.text + op.s.slice(len - op.at));
        const added = whole.text.slice(len);
        if (added) {
          s.text = whole.text;
          out(s, { op: "text", at: len, s: added });
        }
        if (whole.cut) {
          // At the reply limit the stream ends cleanly; the stored reply is cut at the same place by the same function.
          this.end(s, "cut", now);
          out(s, { op: "end", reason: "cut" });
          ended.add(op.sid);
        }
      } else if (op.op === "tool") {
        if (s.kind === "tool" && op.bytes > s.bytes) {
          s.bytes = op.bytes;
          out(s, { op: "tool", bytes: op.bytes });
        }
      } else if (op.op === "end") {
        this.end(s, "done", now);
        out(s, { op: "end", reason: "done" });
      }
    }
    for (const [s, f] of frames) {
      this.emit(s, f);
      // A thinking block or an orchestrator's tool call is never stored as a row of its own: it goes once it ends.
      if (s.ended === "done" && (s.kind === "thinking" || (s.kind === "tool" && s.scope !== null))) this.drop(s);
    }
    for (const op of ops as LiveOp[]) {
      const s = this.streams.get(op.sid);
      if (s?.kind === "text") reply.at[op.sid] = s.text.length;
    }
    this.trim();
    reply.unknown = [...unknown];
    reply.ended = [...ended];
    return reply;
  }

  private orchFlag(scope: string, key: string): string | null {
    const r = this.store.db.prepare("SELECT value FROM orchestrator WHERE key = ?").get(scope ? `s:${scope}:${key}` : key) as Row | undefined;
    return r ? String(r.value) : null;
  }

  private openCount(): number {
    let n = 0;
    for (const s of this.streams.values()) if (!s.ended) n++;
    return n;
  }

  private end(s: Stream, reason: LiveEndReason, now = Date.now()): void {
    s.ended = reason;
    s.endedAt = now;
  }

  private drop(s: Stream, op: LiveFrameOp = { op: "drop" }): void {
    this.streams.delete(s.sid);
    this.remember(s.sid);
    this.emit(s, [op]);
  }

  // ---------- the stored reply, Stop, and streams whose owner went away ----------

  /** The stored row with this sid has landed (an `assistant_text` or `tool_use` event): it takes the live row's place. */
  stored(sid: string): void {
    const s = this.streams.get(sid);
    if (s) this.drop(s, { op: "stored" });
    else this.remember(sid);
  }

  /** Whether a task's stored row already holds this sid (the late full message after a Stop is never stored twice). */
  storedBefore(taskId: string, sid: string): boolean {
    return !!this.store.db.prepare("SELECT 1 FROM events WHERE task_id = ? AND kind = 'assistant_text' AND json_extract(data, '$.sid') = ? LIMIT 1").get(taskId, sid);
  }

  /** His Stop of a task: its streams end at once, and what arrived of each text is stored once. */
  stopTask(taskId: string): void {
    this.cut((s) => s.taskId === taskId);
  }

  /** His Stop of an orchestrator's turn: its streams end at once, and its reply so far is kept as its reply. */
  stopScope(scope: string): void {
    this.cut((s) => s.scope === scope);
  }

  private cut(match: (s: Stream) => boolean): void {
    const now = Date.now();
    const mine = [...this.streams.values()].filter(match).sort((a, b) => a.n - b.n);
    for (const s of mine) {
      if (!s.ended) {
        this.end(s, "stopped", now);
        this.emit(s, [{ op: "end", reason: "stopped" }]);
      }
    }
    const texts = mine.filter((s) => s.kind === "text" && s.text.trim());
    if (mine.length && mine[0].scope !== null) {
      // The orchestrator keeps its reply so far, marked; its earlier working text and tool calls go.
      const last = texts.at(-1);
      if (last) this.storeOrchestratorReply(last.scope!, `${last.text}\n\n(stopped)`, last.sid);
      for (const s of mine) this.drop(s, s === last ? { op: "stored" } : { op: "drop" });
      return;
    }
    for (const s of mine) {
      if (s.kind === "text" && s.text.trim()) {
        if (!this.storedBefore(s.taskId!, s.sid)) {
          this.store.addEvent({ projectId: s.projectId!, taskId: s.taskId, kind: "assistant_text", data: { role: "worker", text: s.text, sid: s.sid, cut: true, stopped: true } });
        }
        this.drop(s, { op: "stored" });
      } else this.drop(s);
    }
  }

  /** A task ended: anything of it still live goes (its replies are stored by now, or never will be). */
  taskEnded(taskId: string): void {
    for (const s of [...this.streams.values()]) {
      if (s.taskId !== taskId) continue;
      if (!s.ended) this.emit(s, [{ op: "end", reason: "gone" }]);
      this.drop(s);
    }
  }

  /** An orchestrator's turn posted its reply (stored with `sid` as its id, if it streamed): its live rows give way. */
  turnDone(scope: string, sid: string | null): void {
    for (const s of [...this.streams.values()]) {
      if (s.scope !== scope) continue;
      if (!s.ended) this.emit(s, [{ op: "end", reason: "done" }]);
      this.drop(s, s.sid === sid ? { op: "stored" } : { op: "drop" });
    }
    if (sid) this.remember(sid);
  }

  /** The runner went away or started again: every open stream ends where it stands. */
  closeAll(): void {
    const now = Date.now();
    for (const s of this.streams.values()) {
      if (s.ended) continue;
      this.end(s, "gone", now);
      this.emit(s, [{ op: "end", reason: "gone" }]);
    }
    this.trim();
  }

  /** Ends streams whose task or turn is over or that went quiet; drops ended ones no stored row came for. */
  sweep(now = Date.now()): void {
    for (const s of [...this.streams.values()]) {
      if (!s.ended) {
        const over =
          s.taskId !== null
            ? !(this.store.db.prepare("SELECT 1 FROM tasks WHERE id = ? AND claimed_at IS NOT NULL").get(s.taskId) && !this.store.taskEnded(s.taskId))
            : this.orchFlag(s.scope!, "running") !== "1";
        if (over || now - s.lastAt > this.o.idleMs) {
          this.end(s, "gone", now);
          this.emit(s, [{ op: "end", reason: "gone" }]);
        }
      } else if (now - s.endedAt > this.o.keepMs) this.drop(s);
    }
    for (const [sid, at] of this.gone) if (now - at > Math.max(this.o.keepMs, this.o.idleMs) * 2) this.forget(sid);
    this.trim();
  }

  /** A stream id stored or dropped: a late op for it is answered "ended". Capped per task or turn and in all, oldest forgotten first. */
  private remember(sid: string, now = Date.now()): void {
    this.forget(sid);
    const owner = ownerOf(sid);
    this.gone.set(sid, now);
    const mine = this.goneOf.get(owner) ?? this.goneOf.set(owner, new Set()).get(owner)!;
    mine.add(sid);
    while (mine.size > this.o.maxGonePerOwner) this.forget(mine.values().next().value!);
    while (this.gone.size > this.o.maxGone) this.forget(this.gone.keys().next().value!);
  }

  private forget(sid: string): void {
    if (!this.gone.delete(sid)) return;
    const owner = ownerOf(sid);
    const mine = this.goneOf.get(owner);
    mine?.delete(sid);
    if (mine && !mine.size) this.goneOf.delete(owner);
  }

  /**
   * Ended streams wait for their stored row with their text in memory: past the cap for one task or turn, then in all,
   * the oldest go (a drop: the client removes the live row, and the stored row still comes as ever).
   */
  private trim(): void {
    const ended = [...this.streams.values()].filter((s) => s.ended).sort((a, b) => a.endedAt - b.endedAt || a.n - b.n);
    if (!ended.length) return;
    const per = new Map<string, number>();
    let total = 0;
    for (const s of ended) {
      per.set(ownerOf(s.sid), (per.get(ownerOf(s.sid)) ?? 0) + s.text.length);
      total += s.text.length;
    }
    for (const s of ended) {
      const owner = ownerOf(s.sid);
      if (per.get(owner)! <= this.o.maxHeldPerOwner && total <= this.o.maxHeld) continue;
      per.set(owner, per.get(owner)! - s.text.length);
      total -= s.text.length;
      this.drop(s);
    }
  }

  /** For tests: how many streams the hub holds. */
  size(): number {
    return this.streams.size;
  }

  /** For tests: what it holds in memory: streams, open ones, text held by ended ones, and ids remembered as gone. */
  held(): { streams: number; open: number; endedChars: number; gone: number } {
    let endedChars = 0;
    for (const s of this.streams.values()) if (s.ended) endedChars += s.text.length;
    return { streams: this.streams.size, open: this.openCount(), endedChars, gone: this.gone.size };
  }
}

/** The task or turn a stream id belongs to: `task:<id>` or `orch:<scope>`. */
function ownerOf(sid: string): string {
  return sid.slice(0, sid.indexOf("/"));
}

function reads(f: LiveFilter, s: Stream): boolean {
  if (s.scope !== null) return f.scopes.has(s.scope);
  return (s.projectId !== null && f.projects.has(s.projectId)) || (s.chatId !== null && f.chats.has(s.chatId));
}

function snap(s: Stream): LiveSnapshot {
  return { sid: s.sid, seq: s.seq, projectId: s.projectId, taskId: s.taskId, chatId: s.chatId, scope: s.scope, kind: s.kind, name: s.name, text: s.text, bytes: s.bytes, ended: s.ended };
}

/** One op, checked for shape: anything unknown refuses the whole batch. */
function checkOp(op: unknown, prefix: string): void {
  const o = op as Record<string, unknown>;
  if (!o || typeof o !== "object" || Array.isArray(o)) throw new HttpError(400, "each op must be an object");
  if (typeof o.sid !== "string" || !SID_RE.test(o.sid)) throw new HttpError(400, "a sid is malformed");
  if (!o.sid.startsWith(prefix)) throw new HttpError(403, "a sid belongs to another task or turn");
  const keys = Object.keys(o);
  const only = (...k: string[]) => {
    if (keys.some((x) => !k.includes(x))) throw new HttpError(400, `op ${String(o.op)} takes ${k.join(", ")} only`);
  };
  switch (o.op) {
    case "open":
      only("sid", "op", "kind", "name");
      if (!KINDS.includes(o.kind as LiveKind)) throw new HttpError(400, "kind must be text, thinking or tool");
      if (o.name !== undefined && (typeof o.name !== "string" || o.name.length > 120 || /[\u0000-\u001f\u007f]/.test(o.name))) throw new HttpError(400, "name must be a short plain string");
      return;
    case "text":
      only("sid", "op", "at", "s");
      if (!Number.isSafeInteger(o.at) || (o.at as number) < 0 || (o.at as number) > REPLY_MAX) throw new HttpError(400, "at must be an offset in the reply");
      if (typeof o.s !== "string" || o.s.length > MAX_OP_TEXT) throw new HttpError(400, "s must be a string");
      return;
    case "tool":
      only("sid", "op", "bytes");
      if (!Number.isSafeInteger(o.bytes) || (o.bytes as number) < 0) throw new HttpError(400, "bytes must be a whole number");
      return;
    case "end":
      only("sid", "op");
      return;
    default:
      throw new HttpError(400, "op must be open, text, tool or end");
  }
}
