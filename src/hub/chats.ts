// His Claude Code chats in a project, both ways: listed and read through the Agent SDK (which only reads the
// transcripts), and continued by the runner, which resumes the same session in his own Claude Code folder. One writer
// at a time: a chat a running Claude Code holds, or one that changed in the last moments without Hecate, is not
// continued here.
import { getSessionMessages, listSessions, type SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Chats listed per project. */
const MAX_CHATS = 50;
/** Messages shown of one chat: the latest. */
const MAX_SHOWN = 200;
/** A transcript that changed this recently, not by Hecate, may still be being written by someone else. */
export const RECENT_WRITE_MS = 2 * 60_000;

/** His Claude Code folder: where his chats and its running sessions are kept. */
export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

export interface Chat {
  id: string;
  title: string;
  lastActivity: string;
  branch: string | null;
  /** Someone else has it open or is writing it: why, in a few words. */
  busy: string | null;
  /** It changed outside Hecate since Hecate last saw it. */
  changedOutside: boolean;
  /** The way back: the command that opens it in Claude Code in a terminal. */
  command: string;
}

export interface ChatLine {
  role: "you" | "claude";
  text: string;
}

type Seen = { size: number; messages: number; written: number | null } | null;

/** A path made safe for a shell: single-quoted. */
function quote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function resumeCommand(path: string, sessionId: string): string {
  return `cd ${quote(path)} && claude --resume ${sessionId}`;
}

/**
 * A Claude Code process that has this chat open right now. Claude Code keeps a file per running session in its
 * folder's sessions/ (pid, sessionId, status, entrypoint); this reads them and checks the process is alive. Not a
 * documented format, so anything it can't read counts as no one.
 */
export function holder(sessionId: string, dir = claudeDir()): { pid: number; status: string; where: string } | null {
  let names: string[];
  try {
    names = readdirSync(join(dir, "sessions")).filter((n) => n.endsWith(".json"));
  } catch {
    return null;
  }
  for (const n of names) {
    try {
      const x = JSON.parse(readFileSync(join(dir, "sessions", n), "utf8"));
      if (x?.sessionId !== sessionId || !Number.isInteger(x.pid)) continue;
      try {
        process.kill(x.pid, 0); // only checks the process exists
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EPERM") continue;
      }
      const where = x.entrypoint === "claude-desktop" ? "the Claude app" : x.entrypoint === "cli" ? "a terminal" : "Claude Code";
      return { pid: x.pid, status: typeof x.status === "string" ? x.status : "open", where };
    } catch {
      // a file being written, or not a session: skip it
    }
  }
  return null;
}

/** Why the chat can't be written to now, or null. Hecate's own last write (the size it saw) doesn't count. */
export function busyReason(info: { sessionId: string; lastModified: number; fileSize?: number }, seen: Seen, now = Date.now()): string | null {
  const h = holder(info.sessionId);
  if (h) return `Open in ${h.where} (${h.status}): close it there first`;
  // Only Hecate's own last write excuses a recent change: looking at the chat in Hecate never does.
  const ours = seen?.written != null && info.fileSize !== undefined && seen.written === info.fileSize;
  if (!ours && now - info.lastModified < RECENT_WRITE_MS) return "Changed in the last 2 minutes outside Hecate: it may still be open somewhere";
  return null;
}

/** A project's chats, newest first: his own (not SDK runs), each with whether it can be continued here. */
export async function listChats(path: string, seen: (id: string) => Seen): Promise<Chat[]> {
  const list = await listSessions({ dir: path, includeProgrammatic: false, includeWorktrees: false, limit: MAX_CHATS });
  return list
    .filter((s) => !s.archived)
    .sort((a, b) => b.lastModified - a.lastModified)
    .map((s: SDKSessionInfo) => {
      const was = seen(s.sessionId);
      return {
        id: s.sessionId,
        title: s.customTitle ?? s.summary,
        lastActivity: new Date(s.lastModified).toISOString(),
        branch: s.gitBranch ?? null,
        busy: busyReason(s, was),
        changedOutside: was !== null && s.fileSize !== undefined && was.size !== s.fileSize,
        command: resumeCommand(path, s.sessionId),
      };
    });
}

/** When his newest chat in a project last changed, or null. */
export async function newestChat(path: string): Promise<string | null> {
  const list = await listSessions({ dir: path, includeProgrammatic: false, includeWorktrees: false, limit: MAX_CHATS });
  const at = Math.max(0, ...list.filter((s) => !s.archived).map((s) => s.lastModified));
  return at ? new Date(at).toISOString() : null;
}

/** A chat's transcript file in his Claude Code folder, or null. */
export function transcriptFile(sessionId: string, dir = claudeDir()): string | null {
  try {
    for (const folder of readdirSync(join(dir, "projects"))) {
      const f = join(dir, "projects", folder, `${sessionId}.jsonl`);
      try {
        if (statSync(f).isFile()) return f;
      } catch {}
    }
  } catch {}
  return null;
}

/**
 * Lines written to a chat from somewhere other than an SDK run (his terminal, the Claude app) after a byte offset:
 * what someone else added while Hecate was replying. Each line names where it was written (`entrypoint`).
 */
export function outsideLinesSince(file: string, sessionId: string, fromSize: number): number {
  let text: string;
  try {
    const all = readFileSync(file);
    text = all.subarray(Math.min(fromSize, all.length)).toString("utf8");
  } catch {
    return 0;
  }
  let n = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const x = JSON.parse(line);
      if (x?.sessionId === sessionId && typeof x.entrypoint === "string" && !x.entrypoint.startsWith("sdk")) n++;
    } catch {}
  }
  return n;
}

/** One chat: its info as listSessions has it, or null when it isn't one of this project's. */
export async function chatInfo(path: string, sessionId: string): Promise<SDKSessionInfo | null> {
  const list = await listSessions({ dir: path, includeProgrammatic: false, includeWorktrees: false, limit: 5_000 });
  return list.find((s) => s.sessionId === sessionId) ?? null;
}

/** The words of a chat (his and Claude's; tool calls and results left out), and how many messages it has in all. */
export async function readChat(path: string, sessionId: string): Promise<{ lines: ChatLine[]; count: number; shownFrom: number }> {
  const all = await getSessionMessages(sessionId, { dir: path });
  const lines: ChatLine[] = [];
  for (const m of all) {
    const content = (m.message as { content?: unknown })?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => String(b.text)).join("\n") : "";
    if (!text.trim() || (m.type !== "user" && m.type !== "assistant")) continue;
    lines.push({ role: m.type === "user" ? "you" : "claude", text: text.trim() });
  }
  const shownFrom = Math.max(0, lines.length - MAX_SHOWN);
  return { lines: lines.slice(shownFrom), count: lines.length, shownFrom };
}
