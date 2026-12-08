// What always waits for his OK, whatever his setting "Land files that run on their own" says (8 Dec 2026). One list:
// the runner's hold, the hub's check of a landing's start and the Settings text (GET /v1/landing/settings) all read
// it, so flipping any of the three is a one-line change here.
import { AGENT_INSTRUCTION_FILES, CLAUDE_CODE_FILES, WHY_RECIPE } from "./ship.ts";

export interface AlwaysWaits {
  id: "no-check" | "recipe" | "agent-files";
  /** The line the Settings text shows for it. */
  text: string;
  /** For a file: whether this entry holds it. A chat-level entry (no check) holds no file by itself. */
  file?: (path: string, why: string) => boolean;
}

export const ALWAYS_WAITS: readonly AlwaysWaits[] = [
  { id: "no-check", text: "a chat where no check ran and passed here (no check, or one that couldn't run)" },
  { id: "recipe", text: "files its ship recipe or privacy check runs", file: (_p, why) => why === WHY_RECIPE },
  {
    id: "agent-files",
    text: "Claude Code settings, hooks and commands, .mcp.json, CLAUDE.md and AGENTS.md",
    // Judged on the path (the list's first match decides a file's reason, so a Makefile in .claude/hooks would say "make").
    file: (p) => new RegExp(CLAUDE_CODE_FILES.source, "i").test(p) || new RegExp(AGENT_INSTRUCTION_FILES.source, "i").test(p),
  },
];

/** The lines of the Settings text. */
export const alwaysWaitsText = (): string[] => ALWAYS_WAITS.map((e) => e.text);

/** Whether this file waits for his OK whatever the setting says. */
export const fileAlwaysWaits = (w: { file: string; why: string }): boolean => ALWAYS_WAITS.some((e) => e.file?.(w.file, w.why));

/**
 * Whether a risky file lands without his OK: his setting is "auto", at least one check ran in full and passed (the
 * verifier passed too, for only such commits get here), and the file isn't one that always waits.
 */
export function landsAutomatically(job: { riskyAuto: boolean; unrun: string | null; checked: boolean }, w: { file: string; why: string }): boolean {
  return job.riskyAuto && job.unrun === null && job.checked && !fileAlwaysWaits(w);
}
