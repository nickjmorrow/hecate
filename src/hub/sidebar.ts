// What the Mac sidebar reads beyond the board: the chats of a project as separate agents (each working, waiting or
// done), free-standing chats (work that belongs to no project, like a research document), a project's icon, and how
// much of a chat's context window is used. Model and API only; no layout lives here.
//
// A free-standing chat is a chat of the built-in home project (kind 'home' in the projects table): a folder of its own
// in the projects folder, hidden, and a project row like any other so that tasks, events, costs and the inbox work
// unchanged. Making the table's project_id nullable instead would mean rebuilding chats, tasks, events, costs, inbox,
// sessions and holds on his live data.
import { chmodSync, lstatSync, mkdirSync, realpathSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { HttpError, type Store } from "./db.ts";
import { expand, type Config, type Role } from "./config.ts";
import { checkChoice } from "../shared/models.ts";
import { chatPlan } from "./plans.ts";
import { CHAT_ENDS, ICON_MAX, ICON_SHAPE, type AgentState, type ChatAgent, type ChatKind, type FreeChat, type ProjectChat } from "../shared/types.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

/** The kinds of chat that need no git repository and no project: questions, and a file to publish. */
export const FREE_KINDS: readonly ChatKind[] = ["ask", "artifact"];
/** What a chat is called until its first message names it. */
export const NEW_CHAT = "New chat";
/** The home's folder: hidden (so it is never taken for a project), in the projects folder (where agents may work). */
export const HOME_FOLDER = ".chats";

/**
 * The home's folder, made or checked: a link or a plain file in its place is refused (a link would send the agents' work
 * somewhere else; mkdir follows it), its real place must be directly in the projects folder, and it is private (700)
 * even when it was there already. Messages carry no path.
 */
export function prepareHomeFolder(projectsDir: string): string {
  const root = resolve(expand(projectsDir));
  mkdirSync(root, { recursive: true });
  const path = join(root, HOME_FOLDER);
  let found: Stats | null = null;
  try {
    found = lstatSync(path);
  } catch {
    found = null;
  }
  if (found?.isSymbolicLink()) fail(409, "the chats folder in the projects folder is a link: remove it and Hecate will make its own");
  if (found && !found.isDirectory()) fail(409, "something that is not a folder sits where the chats folder goes: move it away");
  if (!found) mkdirSync(path, { mode: 0o700 });
  if (resolve(realpathSync(path), "..") !== realpathSync(root)) fail(409, "the chats folder is not directly in the projects folder");
  chmodSync(path, 0o700);
  return path;
}

/** Pure: an icon from his devices, checked: an SF Symbol name, or null to clear it. */
export function checkIcon(v: unknown): string | null {
  if (v === null) return null;
  if (typeof v !== "string" || !v || v.length > ICON_MAX || !ICON_SHAPE.test(v)) {
    return fail(400, `icon must be an SF Symbol name (lower-case words and digits joined by dots, at most ${ICON_MAX} characters) or null`);
  }
  return v;
}

/** Pure: a chat's state as the sidebar words it. */
export function agentState(open: { running: boolean; waitingForOwner: boolean; hasOpenItem: boolean } | null): { state: AgentState; queued: boolean } {
  if (open && (open.waitingForOwner || open.hasOpenItem)) return { state: "waiting", queued: false };
  if (open) return { state: "working", queued: !open.running };
  return { state: "done", queued: false };
}

/** A project's chats as agents, the most recently active first. Closed and landed chats are listed as done. */
export function agents(store: Store, projectId: string): ChatAgent[] {
  const hasItem = store.db.prepare("SELECT 1 FROM inbox WHERE task_id = ? AND status = 'open' LIMIT 1");
  return store.projectChats(projectId).map((c: ProjectChat & { openTask: { id: string; brief: string; running: boolean; waitingForOwner: boolean } | null }) => {
    const t = c.openTask;
    const ended = CHAT_ENDS.includes(c.state);
    const { state, queued } = ended ? { state: "done" as AgentState, queued: false } : agentState(t ? { running: t.running, waitingForOwner: t.waitingForOwner, hasOpenItem: hasItem.get(t.id) !== undefined } : null);
    return {
      chatId: c.id,
      projectId: c.projectId,
      title: c.title,
      kind: c.kind,
      state,
      queued,
      chatState: c.state,
      inPlace: c.inPlace,
      startedBy: c.startedBy,
      task: t ? { id: t.id, brief: t.brief } : null,
      lastActiveAt: c.lastActiveAt,
      context: c.context,
      owns: c.owns,
      landNote: c.landNote,
      plan: chatPlan(store, c.id),
    };
  });
}

/** The count of each state, for a badge. */
export function counts(list: { state: AgentState }[]): Record<AgentState, number> {
  const n: Record<AgentState, number> = { working: 0, waiting: 0, done: 0 };
  for (const a of list) n[a.state]++;
  return n;
}

/** A chat of the private home as the apps see it: no project id, no folder, no in-place flag. */
export function freeChat(a: ChatAgent): FreeChat {
  const { projectId: _p, inPlace: _i, owns: _o, landNote: _n, ...rest } = a;
  return rest;
}

/**
 * How an inbox item or board question names where it came from, for his devices: a project's id, or for a one-off chat
 * no project (null) and the chat's own id, so the private id of the home never leaves the hub.
 */
export function originOf(store: Store, item: { projectId: string; taskId?: string | null }): { projectId: string | null; chatId: string | null } {
  const home = store.homeProject();
  if (!home || item.projectId !== home.id) return { projectId: item.projectId || null, chatId: null }; // "": the hub's own notice (information), from no project
  return { projectId: null, chatId: (item.taskId ? store.task(item.taskId)?.chatId : null) ?? null };
}

/** The free-standing chats (none before the first is made). */
export function freeChats(store: Store): FreeChat[] {
  const home = store.homeProject();
  return home ? agents(store, home.id).map(freeChat) : [];
}

export function sidebarRoutes(route: RouteFn, store: Store, config: Config): void {
  // A project's chats as separate agents: who is working, who waits for him, who is done.
  route("GET", "/v1/projects/:id/agents", ["app"], (_r, _b, p) => {
    if (!store.project(p.id)) fail(404, "no such project");
    const list = agents(store, p.id);
    return { projectId: p.id, agents: list, counts: counts(list) };
  });

  // One-off chats: a concept of their own, with no project in what the apps see. They are stored as chats of a private
  // row (see the top of this file) that no /v1/projects route finds. Turns go through POST /v1/chats/:id/messages only.
  route("GET", "/v1/chats", ["app"], () => {
    const list = freeChats(store);
    return { chats: list, counts: counts(list) };
  });
  route("POST", "/v1/chats", ["app"], (_r, b) => {
    if (!FREE_KINDS.includes(b.kind)) fail(400, `kind must be one of ${FREE_KINDS.join(", ")}`);
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (!title || title.length > 120) fail(400, "title is required, at most 120 characters");
    // A model he picked, checked as for a task; none: the home's default (auto).
    let model: string | undefined;
    try {
      model = b.model === undefined || b.model === null ? undefined : checkChoice(b.model, store.modelCatalog());
    } catch (e) {
      return fail(400, (e as Error).message);
    }
    // Everything is checked before anything is made; the folder is checked (and kept private) for every chat, and the home
    // is made only for the first.
    const path = prepareHomeFolder(config.projectsDir);
    const home = store.homeProject() ?? store.ensureHomeProject(path);
    const chat = store.addChat({ projectId: home.id, kind: b.kind, title, inPlace: true, model }, config);
    return { chat: agents(store, home.id).map(freeChat).find((a) => a.chatId === chat.id) };
  });

  // One chat's own conversation: the events of its turns, oldest first (the newest `latest`, 1 to 1000, default 200).
  route("GET", "/v1/chats/:id/events", ["app"], (_r, _b, p, url) => {
    if (!store.chat(p.id)) fail(404, "no such chat");
    const n = Number(url.searchParams.get("latest") ?? 200);
    if (!Number.isInteger(n) || n < 1 || n > 1000) fail(400, "latest must be 1 to 1000");
    return store.chatEvents(p.id, n);
  });
  // He types to one chat: its open turn gets the message; with none open, the text starts a new turn of that chat.
  route("POST", "/v1/chats/:id/messages", ["app"], (_r, b, p) => {
    const chat = store.chat(p.id) ?? fail(404, "no such chat");
    if (CHAT_ENDS.includes(chat.state)) fail(409, `the chat is ${chat.state}`);
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) fail(400, "text is required");
    if (text.length > 20_000) fail(400, "text is longer than 20000 characters");
    return store.tx(() => {
      const open = store.chatOpenTask(chat.id);
      if (open) {
        store.addMessage(open, text);
        return { taskId: open.id, started: false };
      }
      // A chat made as "New chat" is named by its first words.
      if (chat.title === NEW_CHAT) store.db.prepare("UPDATE chats SET title = ? WHERE id = ? AND title = ?").run(text.split("\n")[0].trim().slice(0, 60) || NEW_CHAT, chat.id, NEW_CHAT);
      return { taskId: store.addTask({ projectId: chat.projectId, brief: text, chatId: chat.id }).id, started: true };
    });
  });

  // His icon for a project. His devices only: the runner and the orchestrator have no way to it, and nor has the
  // general project update (which names the fields it writes and leaves the icon alone).
  route("PUT", "/v1/projects/:id/icon", ["app"], (_r, b, p) => {
    if (!("icon" in b)) fail(400, "icon is required (an SF Symbol name, or null for none)");
    return store.setProjectIcon(p.id, checkIcon(b.icon));
  });
}
