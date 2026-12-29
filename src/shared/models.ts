// Which model an agent runs on. Each choice (a task's, a project's default, the orchestrator's) is either "auto" or a
// model id from the list the Agent SDK reports. Automatic picks a family from the kind and size of the work and passes
// its alias (opus, sonnet, haiku), which Claude Code resolves to that family's current model, so no model id is fixed
// here. The model a run really used is read from the session itself and recorded with its cost.

export const AUTO = "auto";
/** The choice that runs a task's worker on the owner's local model server instead of Claude. */
export const LOCAL_MODEL = "local";

export type Family = "opus" | "sonnet" | "haiku";

/** A model the Agent SDK offers, as its supportedModels() reports it. */
export interface ModelEntry {
  value: string;
  displayName: string;
  description: string;
  resolvedModel?: string;
}

export interface ModelPick {
  /** What the SDK is given: an alias for Automatic, else the chosen id. */
  model: string;
  /** For Automatic, the family picked and why, in a few words; null for a model he chose. */
  why: string | null;
  /** What decided it: "you" for his own pick, else the engine (see Decision). */
  engine: string;
}

/** Work that needs judgement across a codebase: the most capable model. */
const BIG = /\b(design|redesign|architect\w*|refactor\w*|research|investigat\w*|migrat\w*|rewrite|security|performance)\b/i;
/** Small mechanical edits: the quickest, cheapest model. */
const SMALL = /\b(typo|typos|rename|bump|format|formatting|lint|spelling|comment|comments|version|readme)\b/i;
/** A brief this long, or touching this many files or folders, counts as large work. */
export const LARGE_BRIEF_CHARS = 1500;
export const LARGE_OWNS = 6;
/** A small edit is short and touches few files. */
export const SMALL_BRIEF_CHARS = 300;
export const SMALL_OWNS = 2;

export type Kind = "task" | "orchestrator";

/** What decided a pick: his own choice, the rules, a classifier model, or the default when nothing could. */
export interface Decision {
  family: Family;
  why: string;
  /** Which engine decided ("rules", "haiku", "default"); recorded with every pick so engines can be compared later. */
  engine: string;
  /** What deciding cost, for an engine that calls a model. */
  costUsd?: number;
  /** The model that engine ran on, as it reported. */
  model?: string | null;
  /** Which credential paid for deciding ("plan" or "api"). */
  paidBy?: string;
}

/**
 * One way of classifying work: the rules, a small model, or something else later. Returns null when it can't decide,
 * so the next engine is asked. Swappable: the runner is given its list.
 */
export interface Classifier {
  readonly name: string;
  classify(work: { text: string; kind: Kind; owns?: number; signal?: AbortSignal }): Promise<Omit<Decision, "engine"> | null>;
}

/** Pure: the rules, which decide the clear cases and leave the rest (null) to the next engine. */
export function ruleFamily(work: { text: string; kind: Kind; owns?: number }): { family: Family; why: string } | null {
  const owns = work.owns ?? 0;
  if (work.kind === "orchestrator") {
    if (BIG.test(work.text) || /\bplan\b/i.test(work.text) || work.text.length > LARGE_BRIEF_CHARS) return { family: "opus", why: "a request that needs planning" };
    if (work.text.length <= SHORT_MESSAGE_CHARS) return { family: "sonnet", why: "a short message: routing and reporting" };
    return null;
  }
  if (BIG.test(work.text)) return { family: "opus", why: "design, research or a broad change" };
  if (work.text.length > LARGE_BRIEF_CHARS || owns > LARGE_OWNS) return { family: "opus", why: "a large brief" };
  if (SMALL.test(work.text) && work.text.length <= SMALL_BRIEF_CHARS && owns <= SMALL_OWNS) return { family: "haiku", why: "a small mechanical edit" };
  return null;
}

/** A message to the orchestrator this short is routing or a question, decided by the rules. */
export const SHORT_MESSAGE_CHARS = 200;

/** A classifier model's time limit: past it the default decides, so a pick never holds up the work for long. */
export const CLASSIFY_TIMEOUT_MS = 20_000;

export const RULES: Classifier = { name: "rules", classify: async (work) => ruleFamily(work) };

/** When no engine decides (or each one fails): the everyday model. */
export const DEFAULT_DECISION: Decision = { family: "sonnet", why: "the everyday model (nothing else decided)", engine: "default" };

/** Asks each engine in turn; the first that decides wins. An engine that fails is skipped, never fatal. */
export async function decide(work: { text: string; kind: Kind; owns?: number; signal?: AbortSignal }, engines: Classifier[]): Promise<Decision> {
  for (const e of engines) {
    try {
      const d = await e.classify(work);
      if (d) return { ...d, engine: e.name };
    } catch {
      // the next engine, or the default
    }
  }
  return DEFAULT_DECISION;
}

/** The local server's entry in the list his devices pick from. */
export function localEntry(local: { url: string; model: string }): ModelEntry {
  return { value: LOCAL_MODEL, displayName: `Local (${local.model})`, description: `Your own model on this Mac (${local.url}); no Claude tokens, $0` };
}

/** A reviewer's or orchestrator's choice: these stay on Claude, so "local" there counts as Automatic. */
export const onClaude = (choice: string | null | undefined): string | null | undefined => (choice === LOCAL_MODEL ? AUTO : choice);

const LOCAL_CHECK_WHY = "Sonnet: the worker ran on your local model; the independent check stays on Claude";

/** What an agent runs on, with why and what decided it. */
export async function pickModel(choice: string | null | undefined, work: { text: string; kind: Kind; owns?: number; signal?: AbortSignal }, engines: Classifier[]): Promise<ModelPick & { decision: Decision | null }> {
  if (choice && choice !== AUTO) return { model: choice, why: null, engine: "you", decision: null };
  const d = await decide(work, engines);
  return { model: d.family, why: `${d.family[0].toUpperCase()}${d.family.slice(1)}: ${d.why}`, engine: d.engine, decision: d };
}

/** Checks a choice from his devices: "auto", or a model in the list the SDK reported (any id while none is known). */
export function checkChoice(v: unknown, known: ModelEntry[]): string {
  if (v === undefined || v === null || v === AUTO) return AUTO;
  if (typeof v !== "string" || !/^[a-z0-9][a-z0-9.\-[\]]{0,80}$/i.test(v)) throw new Error("model must be \"auto\" or a model id");
  if (known.length && !known.some((m) => m.value === v || m.resolvedModel === v)) throw new Error(`no model "${v}" in the list Claude Code offers`);
  return v;
}

/**
 * Pure: the verifier of a build chat's work, which lands in his folder on its own once this passes it: Sonnet, or Opus
 * when the work was built on Opus (`builder`: the model the chat's work was built on). His own choice of verifier
 * model stands, unless it is Haiku: never the last judgement before his folder.
 */
export function pickForLandingVerifier(builder: string, choice: string | null | undefined): ModelPick {
  choice = onClaude(choice);
  if (choice && choice !== AUTO && !/haiku/i.test(choice)) return { model: choice, why: null, engine: "you" };
  if (builder === LOCAL_MODEL) return { model: "sonnet", why: LOCAL_CHECK_WHY, engine: "rules" };
  return /opus/i.test(builder)
    ? { model: builder, why: "Opus: the chat's work was built on Opus, and it lands once this passes it", engine: "rules" }
    : { model: "sonnet", why: "Sonnet: the chat's work lands once this passes it", engine: "rules" };
}

/** Pure: what its reviewer runs on. Automatic: the worker's model, Sonnet at the least. */
export function pickForVerifier(worker: ModelPick, choice: string | null | undefined): ModelPick {
  choice = onClaude(choice);
  if (choice && choice !== AUTO) return { model: choice, why: null, engine: "you" };
  if (worker.model === LOCAL_MODEL) return { model: "sonnet", why: LOCAL_CHECK_WHY, engine: "rules" };
  return { model: /haiku/i.test(worker.model) ? "sonnet" : worker.model, why: "the worker's model, Sonnet at the least", engine: "rules" };
}
