// What the app's "How it works" screen shows: the loop a task goes through, and the harness around it. Each step and
// rule is written here once, with the live values from the config, and each rule says how it is held: enforced by
// code (the OS sandbox, the hub, a hook) or only guidance an agent reads.
import type { Config } from "./config.ts";
import { BACKLOG_LIMIT, MAX_OPEN } from "./orchestrator.ts";
import { DONE_CHECK_TRIES } from "../shared/types.ts";
import { CLASSIFY_TIMEOUT_MS, LARGE_BRIEF_CHARS, LARGE_OWNS, SHORT_MESSAGE_CHARS, SMALL_BRIEF_CHARS, SMALL_OWNS } from "../shared/models.ts";

const CLASSIFY_SECONDS = CLASSIFY_TIMEOUT_MS / 1000;

/** How Automatic picks a model, in the words the How it works screen shows. Kept beside the rules in shared/models.ts. */
export const AUTOMATIC_RULES = [
  `Opus for design, research, refactoring, migration, security or performance work, or a brief over ${LARGE_BRIEF_CHARS} characters or touching more than ${LARGE_OWNS} files or folders.`,
  `Haiku for a small mechanical edit (a typo, rename, version bump, formatting, lint or comments) with a brief under ${SMALL_BRIEF_CHARS} characters touching at most ${SMALL_OWNS} files.`,
  `When those rules don't settle it, Haiku reads the brief and picks (a fraction of a cent, at most ${CLASSIFY_SECONDS} seconds); if it can't, Sonnet. Each pick records what decided it.`,
  `The reviewer runs on the worker's model, Sonnet at the least. The orchestrator runs on Opus when your request asks for planning, design or research, on Sonnet for a message under ${SHORT_MESSAGE_CHARS} characters, and otherwise as Haiku picks (never Haiku itself).`,
  "Each is the family's current model, as Claude Code resolves it. You can pick a model instead for the orchestrator, for each project's new tasks, and for a task when you start or retry it.",
];

export interface LoopStep {
  title: string;
  what: string;
  /** The live setting for this step, when it has one. */
  value: string | null;
}

export interface HarnessRule {
  rule: string;
  /** True when code holds it (the agent can't get round it); false when it is guidance the agent is asked to follow. */
  enforced: boolean;
  how: string;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const minutes = (n: number) => (n >= 60 && n % 60 === 0 ? `${n / 60} h` : `${n} min`);

export function setupView(
  config: Config,
  orchestratorModel: string,
): { loop: LoopStep[]; harness: HarnessRule[]; models: { worker: string; verifier: string; orchestrator: string }; automatic: string[] } {
  const rounds = config.maxRounds;
  return {
    models: { worker: "auto", verifier: config.verifierModel, orchestrator: orchestratorModel },
    automatic: AUTOMATIC_RULES,
    loop: [
      {
        title: "You ask",
        what: "You tell the orchestrator what you want, or give a project a task yourself. The orchestrator turns a request into a brief per project.",
        value: `${MAX_OPEN} of its tasks at once`,
      },
      {
        title: "Brief",
        what: "A brief says what to do, the command that proves it is done, and the files the agent may change. The agent sees nothing else, plus a short note on the project's last task.",
        value: null,
      },
      {
        title: "Work",
        what: "A fresh agent session works in the project's folder, inside the Mac's sandbox. Questions and risky commands come to your inbox, and the agent stops until you answer.",
        value: `${minutes(config.taskTimeLimitMin)} of work, ${minutes(config.taskIdleLimitMin)} silent at most`,
      },
      {
        title: "Check at the finish",
        what: "When the agent says it's done, the project's check and the brief's command run. If one fails, the agent is turned back to fix it.",
        value: `turned back up to ${DONE_CHECK_TRIES} times`,
      },
      {
        title: "Independent check",
        what: "The check and the brief's command run again in the sandbox, changes outside the brief's files are refused, then a separate read-only reviewer judges the files against the brief, without the agent's own summary.",
        value: config.verifierModel === "auto" ? "the worker's model, Sonnet at the least" : config.verifierModel,
      },
      {
        title: "Send back",
        what: "A failed check sends the work back with the reasons. The same failure twice stops it; after the last round it stops and asks for a rewritten brief, listing the dead ends.",
        value: `${rounds} ${rounds === 1 ? "round" : "rounds"} in all`,
      },
      {
        title: "Commit and report",
        what: "Work that passes is committed in your name (the repo's own git identity), its own files only, and never pushed. The orchestrator tells you what finished, how it was checked and what it cost.",
        value: null,
      },
    ],
    harness: [
      { rule: "Agents can't read Hecate's files, its tokens or your API key", enforced: true, how: "The Mac's sandbox denies those paths to every command, and the file tools refuse them." },
      { rule: `No network except ${config.allowedDomains.join(", ") || "nothing"}`, enforced: true, how: "The sandbox allows only those hosts; the hub itself is refused." },
      { rule: "Agents write only inside their project", enforced: true, how: "The sandbox and Claude Code's write rules both block writes elsewhere." },
      { rule: "Only you answer approvals", enforced: true, how: "The hub lets only your devices' token answer; the runner's and the orchestrator's tokens are refused." },
      { rule: "The orchestrator can't change caps, budgets or projects", enforced: true, how: "Its token reaches only its own checked routes." },
      {
        rule: `Spend caps: ${usd(config.monthlyCapUsd)} a month, ${usd(config.perTaskCapUsd)} a task, ${usd(config.orchestratorTurnCapUsd)} an orchestrator request`,
        enforced: true,
        how: "The hub works out what is left before each session and gives it as the session's budget; the session stops when it reports reaching it (the last call can take it slightly over).",
      },
      {
        rule: "Work on Hecate's own code never touches the running copy",
        enforced: true,
        how: "It runs in a clone of the repo; the sandbox lets it write only there and signal nothing outside it. Its commit comes back as a branch, merged only into a clean checkout; nothing restarts the hub or installs the app, and a new app build waits beside the running one until you restart it.",
      },
      {
        rule: "The hub is the orchestrator's record; its conversation can be let go",
        enforced: true,
        how: "Tasks, its questions, your answers and your requests live in the hub. After a summary or a fresh start it is re-read from there, so nothing owed lives only in the chat.",
      },
      {
        rule: `The orchestrator is summarised between turns from ${config.orchestratorCompactAtTokens.toLocaleString("en-US")} tokens`,
        enforced: true,
        how: `Hecate compacts it right after a turn, while the prompt cache is warm, not in the middle of one. Claude Code's own window (${config.orchestratorAutoCompactWindow.toLocaleString("en-US")} tokens) is a backstop: if a single turn grows past it, or a summary was skipped because no credential was left, Claude Code summarises mid-turn, and Hecate re-checks that summary the same way.`,
      },
      {
        rule: "A summary keeps open commitments, ids, decisions and the next step",
        enforced: false,
        how: "Hecate's full instructions go with every summary it runs (orchestratorCompactInstructions). Claude Code's docs don't say whether they replace its own summary prompt or add to it, so the re-check below is what holds.",
      },
      {
        rule: "Each summary is checked against the record",
        enforced: true,
        how: "Right after a summary, Hecate re-reads the record, finds the open tasks and questions the summary doesn't name, and has the orchestrator restate them in a turn with no tools, so it can't start, stop or ask anything there. It shows as a step in its chat. Each of these turns may spend at most $1 of API credit.",
      },
      {
        rule: `A fresh start from a handoff note instead of summary number ${config.orchestratorFreshStartAfter} since the last fresh start`,
        enforced: true,
        how: "Summaries of summaries lose detail, so Hecate counts every one (its own and Claude Code's), then lets the old conversation go and starts a new one from a note written from the record.",
      },
      {
        rule: "No recurring checks in the orchestrator's conversation",
        enforced: true,
        how: "It wakes only when you write, a task it started ends or you answer it. Code watches the hub, never a timer, so nothing wakes it just past the prompt cache (by Claude Code's docs, an hour on your plan and five minutes on the API key).",
      },
      {
        rule: "The orchestrator reads digests, never files or transcripts",
        enforced: true,
        how: "It has no files, shell, web or sub-agents. Its tools return the board and a project's last 30 events cut to short facts; the reading itself happens in the tasks it starts, whose results come back as short reports. A brief or result it reads is not cut.",
      },
      { rule: "One task per project at a time", enforced: true, how: "The hub hands out a project's next task only when its last one has ended." },
      {
        rule: "A project you set aside stays set aside",
        enforced: true,
        how: "Rules set a project's status from its tasks, but never change one you or the orchestrator set to paused, inactive or archived: new work or a new chat on it raises a suggestion to reactivate it instead. Suggestions (the first run, quiet projects) are applied only when you accept them, and none suggests archived.",
      },
      {
        rule: "Resting projects take no new work",
        enforced: true,
        how: "The hub refuses the orchestrator a task in an inactive or archived project unless your message it is answering names the project, leaves such projects out of its board unless it asks for all, and the Mac app sends no notifications for them.",
      },
      {
        rule: "One writer per Claude Code chat",
        enforced: true,
        how: "Hecate won't continue a chat that a running Claude Code has open, or one changed outside Hecate in the last 2 minutes, and checks again right before it resumes it. It reads Claude Code's list of running sessions, which isn't documented, so the 2-minute rule is the backstop (only Hecate's own last write excuses a recent change; looking at a chat in Hecate doesn't). A chat opened elsewhere in the moment after that check can still race it; if anything else wrote to the chat while Hecate replied, the reply says so.",
      },
      {
        rule: "Your chats are continued as your own",
        enforced: true,
        how: "Hecate resumes the same session in your own Claude Code folder, so the reply is in the chat when you go back to it. It runs in the sandbox with Hecate's credential and caps and the project's settings only (not your hooks, plugins or MCP servers), and makes no check, review or commit: what to keep stays your call.",
      },
      {
        rule: `The orchestrator starts nothing new while ${BACKLOG_LIMIT} things wait for you`,
        enforced: true,
        how: "The hub refuses new tasks from it until you've caught up.",
      },
      { rule: "Time limits and stuck agents", enforced: true, how: "The runner stops a task past its work time or silent too long, and one hitting the same failure twice." },
      { rule: "A changed check is put to you", enforced: true, how: "The runner compares the files that decide the check with how they were; a change comes to you first." },
      { rule: "Done means the check passes", enforced: true, how: "A hook runs the check when the agent tries to finish and turns it back while it fails." },
      { rule: "Questions come to your inbox, not the chat", enforced: true, how: "A hook refuses a turn that ends with a question in plain text." },
      {
        rule: "Deletes, pushes, sudo and system settings ask you first",
        enforced: false,
        how: "Hecate reads each command's text and asks you; text can be worded round, so the sandbox is the real boundary.",
      },
      { rule: "What an agent writes is data, not instructions", enforced: false, how: "Every prompt says so; the limits above hold whatever an agent writes." },
      { rule: "The orchestrator retries a failed task once, then asks you", enforced: false, how: "Its prompt says so; the round limit holds either way." },
    ],
  };
}
