// Files he attaches to a task or a message: kept in the hub, then written into the project by the runner
// (src/runner/attachments.ts) for the agent to read. Only images, PDFs and plain text, told apart by their bytes
// where they have a signature, and bounded in number and size.
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { HttpError, type Store } from "./db.ts";
import { pictureType } from "./pictures.ts";
import type { Role } from "./config.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;
type Row = Record<string, unknown>;

export const ATTACH_MAX = 6;
export const ATTACH_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACH_TOTAL_BYTES = 15 * 1024 * 1024;
const NAME_MAX = 100;
/** Text kinds he may attach, by type or by the name's extension; stored under the type on the right. */
const TEXT_TYPES: Record<string, string> = {
  "text/plain": "text/plain",
  "text/markdown": "text/markdown",
  "text/x-markdown": "text/markdown",
  "application/json": "application/json",
  "text/csv": "text/csv",
  "text/x-log": "text/plain",
};
const TEXT_EXT: Record<string, string> = { ".txt": "text/plain", ".md": "text/markdown", ".markdown": "text/markdown", ".json": "application/json", ".csv": "text/csv", ".log": "text/plain" };
const BINARY_EXT: Record<string, string[]> = { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/gif": [".gif"], "image/webp": [".webp"], "application/pdf": [".pdf"] };
export const ATTACH_TYPES = [...Object.keys(BINARY_EXT), "text/plain", "text/markdown", "application/json", "text/csv"];

export interface NewAttachment {
  name: string;
  type: string;
  data: Buffer;
}
export interface AttachmentInfo {
  id: string;
  name: string;
  type: string;
  size: number;
  /** The message it came with, or null for the task's own (its first prompt names those). */
  messageId: string | null;
  createdAt: string;
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

/** A plain file name: the last part of any path, no control or direction characters, no leading dot, at most 100 characters. */
export function cleanName(raw: unknown): string {
  let n = (typeof raw === "string" ? raw : "").split(/[/\\]/).pop()!;
  n = n.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, "").trim().replace(/^[.\s]+/, "");
  if (n.length > NAME_MAX) {
    const ext = extname(n).slice(0, 12);
    n = n.slice(0, NAME_MAX - ext.length) + ext;
  }
  return n || "attachment";
}

/** `name`, or "name (2).ext" and so on, so no two in a task share a name (case aside, as macOS folders don't tell). */
function unique(name: string, taken: Set<string>): string {
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const tail = i === 1 ? "" : ` (${i})`;
    const n = i === 1 ? name : stem.slice(0, NAME_MAX - tail.length - ext.length) + tail + ext;
    if (!taken.has(n.toLowerCase())) {
      taken.add(n.toLowerCase());
      return n;
    }
  }
}

/** The kind of file, from its bytes (images, PDF) or its declared type and name (text); null when not allowed. */
function typeOf(data: Buffer, declared: string, name: string): string | null {
  const image = pictureType(data);
  if (image) return image;
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (BINARY_EXT[declared]) return null; // said to be an image or a PDF, and isn't
  const text = TEXT_TYPES[declared] ?? TEXT_EXT[extname(name).toLowerCase()];
  if (!text || data.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return null;
  }
  return text;
}

/**
 * The attachments in a request body, checked: at most ATTACH_MAX, each at most ATTACH_MAX_BYTES decoded and
 * ATTACH_TOTAL_BYTES in all, each an allowed kind; names made plain and unique against `taken` (the task's own).
 */
export function checkAttachments(v: unknown, taken: string[] = []): NewAttachment[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) fail(400, "attachments must be a list of {name, type, data}");
  const list = v as unknown[];
  if (list.length > ATTACH_MAX) fail(400, `at most ${ATTACH_MAX} attachments`);
  const names = new Set(taken.map((n) => n.toLowerCase()));
  let total = 0;
  return list.map((a: any) => {
    const given = cleanName(a?.name);
    if (typeof a?.data !== "string") fail(400, `${given}: data must be base64 text`);
    const b64 = (a.data as string).replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4) fail(400, `${given}: data is not base64`);
    // Sized before decoding, so a huge body is refused without being copied again.
    const size = (b64.length / 4) * 3 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
    if (size === 0) fail(400, `${given}: the file is empty`);
    if (size > ATTACH_MAX_BYTES) fail(400, `${given}: larger than ${ATTACH_MAX_BYTES / 1024 / 1024} MB`);
    total += size;
    if (total > ATTACH_TOTAL_BYTES) fail(400, `attachments come to more than ${ATTACH_TOTAL_BYTES / 1024 / 1024} MB in all`);
    const data = Buffer.from(b64, "base64");
    const declared = typeof a.type === "string" ? a.type.split(";")[0].trim().toLowerCase() : "";
    const type = typeOf(data, declared, given) ?? fail(400, `${given}: not an allowed kind of file (PNG, JPEG, GIF, WebP, PDF, or UTF-8 text: plain, Markdown, JSON, CSV or a log)`);
    // An image or PDF keeps an extension that says what it is, so the agent's Read opens it as one.
    const exts = BINARY_EXT[type];
    const named = exts && !exts.includes(extname(given).toLowerCase()) ? cleanName(given + exts[0]) : given;
    return { name: unique(named, names), type, data };
  });
}

export function addAttachments(store: Store, taskId: string, messageId: string | null, list: NewAttachment[]): void {
  const ins = store.db.prepare("INSERT INTO task_attachments (id, task_id, message_id, name, type, size, data) VALUES (?, ?, ?, ?, ?, ?, ?)");
  store.tx(() => {
    for (const a of list) ins.run(randomUUID(), taskId, messageId, a.name, a.type, a.data.length, a.data);
  });
}

const info = (r: Row): AttachmentInfo => ({ id: String(r.id), name: String(r.name), type: String(r.type), size: Number(r.size), messageId: r.message_id == null ? null : String(r.message_id), createdAt: String(r.created_at) });

export function attachments(store: Store, taskId: string): AttachmentInfo[] {
  return (store.db.prepare("SELECT id, name, type, size, message_id, created_at FROM task_attachments WHERE task_id = ? ORDER BY created_at, rowid").all(taskId) as Row[]).map(info);
}

/** What a message to the orchestrator carries: each file's id (for GET /v1/attachments/:id), name, kind and size. */
export interface ChatAttachmentInfo {
  id: string;
  name: string;
  type: string;
  size: number;
}

export function addChatAttachments(store: Store, messageId: string, list: NewAttachment[]): void {
  const ins = store.db.prepare("INSERT INTO chat_attachments (id, message_id, name, type, size, data) VALUES (?, ?, ?, ?, ?, ?)");
  for (const a of list) ins.run(randomUUID(), messageId, a.name, a.type, a.data.length, a.data);
}

/** The files of these messages of his, by message id. */
export function chatAttachments(store: Store, messageIds: string[]): Map<string, ChatAttachmentInfo[]> {
  const out = new Map<string, ChatAttachmentInfo[]>();
  const q = store.db.prepare("SELECT id, name, type, size FROM chat_attachments WHERE message_id = ? ORDER BY created_at, rowid");
  for (const m of messageIds) {
    const rows = q.all(m) as Row[];
    if (rows.length) out.set(m, rows.map((r) => ({ id: String(r.id), name: String(r.name), type: String(r.type), size: Number(r.size) })));
  }
  return out;
}

/**
 * The files of a message of his that go with a task the orchestrator starts: `wanted` names some of them (400 for one
 * the message doesn't have), none given means all. Copied into the task through the same table a task's own use.
 */
export function chooseChatFiles(store: Store, messageId: string | null, wanted: unknown): string[] {
  const have = messageId ? (chatAttachments(store, [messageId]).get(messageId) ?? []).map((a) => a.name) : [];
  if (wanted === undefined || wanted === null) return have;
  if (!Array.isArray(wanted) || wanted.some((n) => typeof n !== "string")) fail(400, "attachments must be a list of file names");
  const missing = (wanted as string[]).filter((n) => !have.includes(n));
  if (missing.length) fail(400, `his message has no attachment named ${missing.join(", ")}`);
  return [...new Set(wanted as string[])]; // a name given twice is one file
}

export function copyChatAttachments(store: Store, messageId: string | null, taskId: string, names: string[]): void {
  if (!messageId || !names.length) return;
  const copy = store.db.prepare("INSERT INTO task_attachments (id, task_id, message_id, name, type, size, data) SELECT lower(hex(randomblob(16))), ?, NULL, name, type, size, data FROM chat_attachments WHERE message_id = ? AND name = ?");
  for (const n of names) copy.run(taskId, messageId, n);
}

/** A retry starts with the same files. */
export function copyAttachments(store: Store, fromTask: string, toTask: string): void {
  store.db
    .prepare("INSERT INTO task_attachments (id, task_id, message_id, name, type, size, data) SELECT lower(hex(randomblob(16))), ?, NULL, name, type, size, data FROM task_attachments WHERE task_id = ?")
    .run(toTask, fromTask);
}

/** One file's bytes, for his devices (GET /v1/attachments/:id). */
export function attachmentBytes(store: Store, id: string): { type: string; data: Buffer } {
  const r = ((store.db.prepare("SELECT type, data FROM task_attachments WHERE id = ?").get(id) ?? store.db.prepare("SELECT type, data FROM chat_attachments WHERE id = ?").get(id)) as Row | undefined) ?? fail(404, "no such attachment");
  return { type: String(r.type), data: Buffer.from(r.data as Uint8Array) };
}

export function attachmentRoutes(route: RouteFn, store: Store): void {
  // For the runner to write into the project: the task's files with their bytes, or one message's (?message=).
  route("GET", "/v1/tasks/:id/attachments", ["runner"], (_r, _b, p, url) => {
    if (!store.task(p.id)) fail(404, "no such task");
    const message = url.searchParams.get("message");
    const rows = (message
      ? store.db.prepare("SELECT * FROM task_attachments WHERE task_id = ? AND message_id = ? ORDER BY created_at, rowid").all(p.id, message)
      : store.db.prepare("SELECT * FROM task_attachments WHERE task_id = ? ORDER BY created_at, rowid").all(p.id)) as Row[];
    return { attachments: rows.map((r) => ({ ...info(r), data: Buffer.from(r.data as Uint8Array).toString("base64") })) };
  });
}
