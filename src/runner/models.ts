// The models the Agent SDK offers, asked of Claude Code itself so the app's pickers never carry a stale list. Starting
// a query that is never sent a message costs nothing: it is closed as soon as the list is back.
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { ModelEntry } from "../shared/models.ts";

const LIST_TIMEOUT_MS = 60_000;

export async function listModels(env: Record<string, string>, cwd: string): Promise<ModelEntry[]> {
  const abort = new AbortController();
  // An input that never yields: the session starts, answers supportedModels(), and is closed without a turn.
  const never = (async function* () {
    await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
  })();
  const q = query({ prompt: never as AsyncIterable<never>, options: { cwd, env, settingSources: [], tools: [], abortController: abort } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const models = await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("Claude Code did not list its models in time")), LIST_TIMEOUT_MS))),
    ]);
    return models.map((m) => ({ value: m.value, displayName: m.displayName, description: m.description, ...(m.resolvedModel ? { resolvedModel: m.resolvedModel } : {}) }));
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
