// All his projects: the folders in his projects folder, joined with the Claude Code sessions run in each.
// Read-only on Claude Code's files: sessions come from the Agent SDK's listSessions, which only reads its
// transcripts (in CLAUDE_CONFIG_DIR, or ~/.claude). Nothing here writes outside the hub.
import { listSessions, type SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { readdirSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { Project } from "../shared/types.ts";

/** Recent sessions shown per project; the count covers them all. */
const RECENT_PER_PROJECT = 5;
/** Sessions read from Claude Code in one listing. */
const MAX_SESSIONS = 5_000;

export interface WorkspaceSession {
  id: string;
  title: string;
  lastActivity: string;
  branch: string | null;
}

export interface WorkspaceProject {
  name: string;
  path: string;
  /** The hub's project at this path, when there is one. */
  hecateId: string | null;
  sessionCount: number;
  lastActivity: string | null;
  recent: WorkspaceSession[];
}

export interface Workspace {
  root: string;
  projects: WorkspaceProject[];
  /** What could not be read (the projects folder, Claude Code's sessions), so an empty list is not mistaken for none. */
  problems: string[];
}

function folders(root: string, problems: string[]): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => join(root, d.name));
  } catch (e: any) {
    problems.push(`Could not read the projects folder: ${e.code ?? e.message}`);
    return [];
  }
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const inside = (path: string, dir: string) => {
  const rel = relative(dir, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};

/**
 * The project a session belongs to: the hub project whose folder holds it, else the top folder under root (worktrees
 * included). Sessions anywhere else, in a dot-folder or in root itself belong to none and are left out.
 */
function owner(cwd: string, root: string, hubPaths: string[]): string | null {
  const hub = hubPaths.filter((p) => inside(cwd, p)).sort((a, b) => b.length - a.length)[0];
  if (hub) return hub;
  if (!inside(cwd, root)) return null;
  const top = relative(root, cwd).split(sep)[0];
  return top && !top.startsWith(".") ? join(root, top) : null;
}

export async function workspace(root: string, hubProjects: Project[]): Promise<Workspace> {
  const problems: string[] = [];
  // Programmatic sessions (SDK runs, Hecate's own agents) are not his, so they are left out.
  const sessions: SDKSessionInfo[] = await listSessions({ limit: MAX_SESSIONS, includeProgrammatic: false }).catch((e) => {
    problems.push(`Could not read Claude Code's sessions: ${e?.message ?? e}`);
    return [];
  });
  const hubPaths = hubProjects.map((h) => h.path);
  const byPath = new Map<string, SDKSessionInfo[]>();
  for (const p of folders(root, problems)) byPath.set(p, []);
  for (const p of hubPaths) if (!byPath.has(p) && isDir(p)) byPath.set(p, []);
  for (const s of sessions) {
    if (!s.cwd || s.archived) continue;
    const path = owner(s.cwd, root, hubPaths);
    if (!path) continue;
    if (!byPath.has(path)) {
      if (!isDir(path)) continue;
      byPath.set(path, []);
    }
    byPath.get(path)!.push(s);
  }

  const projects = [...byPath].map(([path, list]): WorkspaceProject => {
    list.sort((a, b) => b.lastModified - a.lastModified);
    return {
      name: basename(path),
      path,
      hecateId: hubProjects.find((h) => h.path === path)?.id ?? null,
      sessionCount: list.length,
      lastActivity: list[0] ? new Date(list[0].lastModified).toISOString() : null,
      recent: list.slice(0, RECENT_PER_PROJECT).map((s) => ({
        id: s.sessionId,
        title: s.customTitle ?? s.summary,
        lastActivity: new Date(s.lastModified).toISOString(),
        branch: s.gitBranch ?? null,
      })),
    };
  });
  // Most recently used first; folders never opened in Claude Code after them, by name.
  projects.sort((a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "") || a.name.localeCompare(b.name));
  return { root, projects, problems };
}
