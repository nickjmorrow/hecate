// Which credential pays for a session: his Claude plan first, through the OAuth token `claude setup-token` makes, and
// the API key once the plan reports its limit, until the limit resets. A session gets one credential, never both
// (Claude Code would use the API key if both were set). The token file is read for each session, so one saved later
// is picked up without a restart; its contents are never logged or sent anywhere but to Claude Code. The API key file
// is treated the same way: looked at for each session, and read again when its time or size changed (a session already
// running keeps the key it started with). A bad new file never replaces a good key.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LocalModel } from "../hub/config.ts";
import { USAGE_LIMIT_ERROR_PREFIXES } from "@anthropic-ai/claude-agent-sdk";

export type PaidBy = "plan" | "api" | "local";

export interface Credential {
  env: Record<string, string>;
  paidBy: PaidBy;
}

/** What the local server is given as a key: not a Claude credential, only so Claude Code will make requests. */
export const LOCAL_DUMMY_KEY = "hecate-local-no-key";
/** The local server's context window, and the most a reply may be: Claude Code can't learn these from it. */
export const LOCAL_CONTEXT_TOKENS = 65_536;
export const LOCAL_MAX_OUTPUT_TOKENS = 8_192;
/** How long the local server has to answer before a session is not started. */
export const LOCAL_CHECK_TIMEOUT_MS = 10_000;

/**
 * The environment of a session on the local model server: no Claude credential of any kind, every model name Claude
 * Code might ask for mapped to the local one, and a config folder of its own (the usual one may hold a login). Throws
 * if that folder can't be made a private, real folder.
 */
export function localCredential(base: Record<string, string>, local: LocalModel, hecateHome: string): Credential {
  const env = { ...base };
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_CUSTOM_HEADERS"]) delete env[k];
  const dir = join(hecateHome, "claude-local");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`);
  chmodSync(dir, 0o700);
  for (const k of ["ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_SMALL_FAST_MODEL"]) env[k] = local.model;
  Object.assign(env, {
    ANTHROPIC_BASE_URL: local.url,
    ANTHROPIC_API_KEY: LOCAL_DUMMY_KEY,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    // Its tools are few enough to send whole; tool search would add a placeholder tool of its own.
    ENABLE_TOOL_SEARCH: "false",
    // Claude Code otherwise sends output_config {effort: "high"} by default, which llama.cpp refuses (500 "Conflicting
    // thinking settings"). "auto" leaves it out; turning thinking off does not.
    CLAUDE_CODE_EFFORT_LEVEL: "auto",
    // Claude Code takes an unknown model for a 200K-context one and asks for 32K tokens out; the server holds 64K in
    // all. Compaction starts within that window, and a reply is capped as the local-harness research found best.
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(LOCAL_CONTEXT_TOKENS),
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(LOCAL_MAX_OUTPUT_TOKENS),
    CLAUDE_CONFIG_DIR: dir,
  });
  return { env, paidBy: "local" };
}

/** Why the local server can't be used now (it must list the model), or null when it can. Never throws. */
export async function localModelProblem(local: LocalModel, signal?: AbortSignal, timeoutMs = LOCAL_CHECK_TIMEOUT_MS): Promise<string | null> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    // No redirect is followed: one could lead off this Mac.
    const res = await fetch(`${local.url}/v1/models`, { redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!res.ok) return `it answered ${res.status}`;
    const list = ((await res.json()) as { data?: { id?: unknown }[] })?.data;
    return Array.isArray(list) && list.some((m) => m?.id === local.model) ? null : `it does not list the model ${local.model}`;
  } catch (e) {
    if (timeout.aborted) return `no answer in ${Math.round(timeoutMs / 1000)} s`;
    const code = (e as { cause?: { code?: unknown } })?.cause?.code;
    return typeof code === "string" ? code : String(e instanceof Error ? e.message : e).slice(0, 80);
  }
}

/** What the app shows: whether a plan token is saved, and until when the plan is used up (null: it isn't). */
export interface BillingState {
  plan: "none" | "ready" | "limited";
  until: string | null;
  /** Why the token isn't used, when it is saved but unusable (e.g. readable by others). */
  problem: string | null;
}

/** How long the plan is set aside when its limit gives no reset time. */
export const PLAN_RETRY_MS = 60 * 60_000;
/** A token or key file larger than this is not one. */
const MAX_TOKEN_BYTES = 4096;
/** A key file written within this long is still being saved (a paste is truncate-then-write); it is looked at again next time. */
const KEY_SETTLE_MS = 1000;

export interface BillingOptions {
  /** The session environment without a credential. */
  base: Record<string, string>;
  /** The API key, or null when there is none (the plan alone). With apiKeyFile, only what is used until the file says more. */
  apiKey: string | null;
  /** The API key's file, looked at again for each session: a key saved or changed later is used from the next one on. */
  apiKeyFile?: string | null;
  /** The plan's token file; null for none. */
  tokenFile: string | null;
  now?: () => number;
  /** Told whenever what the app shows changes. */
  onState?: (s: BillingState) => void;
  /** Told when the plan's usage windows (5-hour, 7-day) change, as plan-paid sessions show them. */
  onUsage?: (u: PlanUsage) => void;
  log?: (s: string) => void;
}

export class Billing {
  private blockedUntil = 0;
  private lastState = "";
  private o: BillingOptions;
  /** The API key in use, and the file's time and size it was read at ("" before any read). */
  private key: string | null;
  private keyStamp = "";
  private refusedStamp = "";
  /** The plan's usage windows, from plan-paid sessions' messages and usage request. */
  readonly usage: PlanUsageWatch;

  constructor(o: BillingOptions) {
    this.o = o;
    this.usage = new PlanUsageWatch({ onUsage: (u) => o.onUsage?.(u), now: o.now, log: o.log });
    this.key = o.apiKey;
    this.refreshKey(true);
  }

  /**
   * Reads the key file again if its time or size changed since the last look. A file that is missing, readable by
   * others, too big or not a printable key leaves the key in use as it was; the log says that, never the key.
   */
  private refreshKey(quiet = false) {
    const f = this.o.apiKeyFile;
    if (!f) return;
    let st;
    try {
      st = statSync(f);
    } catch {
      return; // gone, or never there: what is in use stays
    }
    // Everything that can change without the content's time or size: chmod and a file swapped in only change ctime, mode or inode.
    const stamp = `${st.mtimeMs}:${st.size}:${st.mode}:${st.ctimeMs}:${st.ino}`;
    if (stamp === this.keyStamp || stamp === this.refusedStamp) return;
    const refuse = (why: string) => {
      this.refusedStamp = stamp; // said once for this state of the file; any change to it is looked at again
      this.o.log?.(`the API key file ${why}; keeping the key already in use`);
    };
    if ((st.mode & 0o077) !== 0) return refuse("is readable by others (chmod 600 it)");
    if (st.size > MAX_TOKEN_BYTES) return refuse("is too large to be a key");
    let k: string;
    try {
      k = readFileSync(f, "utf8").trim();
    } catch {
      return refuse("couldn't be read");
    }
    if (!k || !/^[\x21-\x7e]+$/.test(k)) return refuse("doesn't hold a key");
    // A half-written file must not be taken: after start, only a file that has stood still a moment and didn't change while read.
    const age = this.now() - st.mtimeMs;
    if (!quiet && Math.abs(age) < KEY_SETTLE_MS) return; // abs: the file clock can run a hair ahead of Date.now()
    try {
      const after = statSync(f);
      if (`${after.mtimeMs}:${after.size}:${after.mode}:${after.ctimeMs}:${after.ino}` !== stamp) return;
    } catch {
      return;
    }
    this.keyStamp = stamp; // accepted
    if (k === this.key) return;
    this.key = k;
    if (!quiet) this.o.log?.("the API key file changed and was re-read; the next session uses the new key");
  }

  /** The session environment without a credential (what a local-model session is built from). */
  get base(): Record<string, string> {
    return this.o.base;
  }

  private now() {
    return (this.o.now ?? Date.now)();
  }

  /** The token, if a usable one is saved: mode 600, small, printable. Never logged. */
  private token(): { token: string | null; problem: string | null } {
    const f = this.o.tokenFile;
    if (!f || !existsSync(f)) return { token: null, problem: null };
    const st = statSync(f);
    if ((st.mode & 0o077) !== 0)
      return {
        token: null,
        problem: "the token file is readable by others (chmod 600 it)",
      };
    if (st.size > MAX_TOKEN_BYTES)
      return {
        token: null,
        problem: "the token file is too large to be a token",
      };
    const t = readFileSync(f, "utf8").trim();
    if (!t || !/^[\x21-\x7e]+$/.test(t))
      return { token: null, problem: "the token file doesn't hold a token" };
    return { token: t, problem: null };
  }

  state(): BillingState {
    const { token, problem } = this.token();
    if (!token) return { plan: "none", until: null, problem };
    if (this.blockedUntil > this.now())
      return {
        plan: "limited",
        until: new Date(this.blockedUntil).toISOString(),
        problem: null,
      };
    return { plan: "ready", until: null, problem: null };
  }

  private report() {
    const s = this.state();
    const key = JSON.stringify(s);
    if (key === this.lastState) return;
    this.lastState = key;
    this.o.onState?.(s);
  }

  /** The credential for the next session: the plan while it has room, else the API key. */
  pick(): Credential & { paidBy: "plan" | "api" } {
    this.refreshKey();
    const { token } = this.token();
    this.report();
    const env = { ...this.o.base };
    delete env.ANTHROPIC_API_KEY;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    if (token && this.blockedUntil <= this.now())
      return {
        env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: token },
        paidBy: "plan",
      };
    if (this.key)
      return {
        env: { ...env, ANTHROPIC_API_KEY: this.key },
        paidBy: "api",
      };
    // No key: the plan is all there is, used up or not (the session then reports the limit).
    if (token)
      return {
        env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: token },
        paidBy: "plan",
      };
    throw new Error("no credential: save an API key or a Claude plan token");
  }

  /** Whether the API key can take over when the plan runs out. */
  hasApiKey(): boolean {
    this.refreshKey();
    return !!this.key;
  }

  /** The plan reported its limit: the API key pays until it resets. */
  planLimited(resetsAt: number | null) {
    // A reset time beyond 60 days (or one a Date can't hold) is not believed: the usual hour's wait instead.
    const until =
      resetsAt && resetsAt > this.now() && resetsAt <= this.now() + RESET_AHEAD_MS ? resetsAt : this.now() + PLAN_RETRY_MS;
    this.blockedUntil = Math.max(this.blockedUntil, until);
    this.o.log?.(
      `the Claude plan reported its limit; the API key pays until ${new Date(this.blockedUntil).toISOString()}`,
    );
    this.report();
  }
}

/** How full his Claude plan's windows are, as Claude Code reported them (percent 0-100, ISO reset times), and when. */
export interface PlanUsage {
  fiveHourPct: number | null;
  sevenDayPct: number | null;
  fiveHourResetsAt: string | null;
  sevenDayResetsAt: string | null;
  at: string;
}

const pct = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v * 10) / 10)) : null);
/** How far back and ahead a reset time may lie (from now) to be believed. */
export const RESET_PAST_MS = 86_400_000;
export const RESET_AHEAD_MS = 60 * 86_400_000;
/** A time in ms as ISO text, or null when it is not a number or lies outside now minus a day to now plus 60 days (never throws). */
export const isoOf = (ms: unknown, now: number): string | null =>
  typeof ms === "number" && Number.isFinite(ms) && ms >= now - RESET_PAST_MS && ms <= now + RESET_AHEAD_MS ? new Date(ms).toISOString() : null;

/**
 * Pure: the plan windows in a `rate_limit_event` message (only five_hour and seven_day carry a utilization), merged
 * over `prev`; null when the message holds none. The event's utilization is a fraction (0.41 is 41 percent) as far as
 * the SDK's types say: inferred, not checked against a live reply, so a value above 1 is taken as already a percent.
 */
export function planUsageFromEvent(x: any, prev: PlanUsage | null, now: number): PlanUsage | null {
  if (x?.type !== "rate_limit_event") return null;
  const i = x.rate_limit_info;
  const kind = i?.rateLimitType;
  if ((kind !== "five_hour" && kind !== "seven_day") || typeof i.utilization !== "number" || !Number.isFinite(i.utilization)) return null;
  const value = pct(i.utilization <= 1 ? i.utilization * 100 : i.utilization);
  const resets = isoOf(typeof i.resetsAt === "number" ? i.resetsAt * 1000 : null, now);
  const base: PlanUsage = prev ?? { fiveHourPct: null, sevenDayPct: null, fiveHourResetsAt: null, sevenDayResetsAt: null, at: new Date(now).toISOString() };
  return kind === "five_hour"
    ? { ...base, fiveHourPct: value, fiveHourResetsAt: resets ?? base.fiveHourResetsAt, at: new Date(now).toISOString() }
    : { ...base, sevenDayPct: value, sevenDayResetsAt: resets ?? base.sevenDayResetsAt, at: new Date(now).toISOString() };
}

/**
 * Pure: the answer of the SDK's structured usage request (experimental) as plan usage, or null when plan limits do
 * not apply (an API key: rate_limits_available is false) or it holds neither window.
 */
export function planUsageFromUsage(r: any, now: number): PlanUsage | null {
  if (!r || r.rate_limits_available !== true || !r.rate_limits || typeof r.rate_limits !== "object") return null;
  const w = (k: string) => {
    const v = r.rate_limits[k];
    return v && typeof v === "object" ? { pct: pct(v.utilization_precise ?? v.utilization), resets: isoOf(typeof v.resets_at === "string" ? Date.parse(v.resets_at) : null, now) } : { pct: null, resets: null };
  };
  const five = w("five_hour");
  const seven = w("seven_day");
  if (five.pct === null && seven.pct === null) return null;
  return { fiveHourPct: five.pct, sevenDayPct: seven.pct, fiveHourResetsAt: five.resets, sevenDayResetsAt: seven.resets, at: new Date(now).toISOString() };
}

/** The least time between two asks of the structured usage request. */
export const USAGE_ASK_MS = 60_000;

/**
 * Keeps the latest plan usage Claude Code has shown the runner and tells `onUsage` when it changes. It reads only
 * what the SDK hands the runner (messages, and the usage request on a session's own query); no credential file.
 */
export class PlanUsageWatch {
  private latest: PlanUsage | null = null;
  private lastAsk = 0;
  private lastSent = "";
  private o: { onUsage: (u: PlanUsage) => void; now?: () => number; log?: (s: string) => void };
  constructor(o: { onUsage: (u: PlanUsage) => void; now?: () => number; log?: (s: string) => void }) {
    this.o = o;
  }

  private now() {
    return (this.o.now ?? Date.now)();
  }

  private publish(u: PlanUsage | null) {
    if (!u) return;
    this.latest = u;
    const key = JSON.stringify({ ...u, at: "" });
    if (key === this.lastSent) return;
    this.lastSent = key;
    this.o.onUsage(u);
  }

  /** A message from a plan-paid session. */
  message(x: unknown) {
    // Whatever an event holds, it must never fail the session that carries it.
    try {
      this.publish(planUsageFromEvent(x, this.latest, this.now()));
    } catch (e) {
      this.o.log?.(`a plan usage event was ignored: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Asks the session's query for the structured usage, at most once a minute. A SDK without the (experimental) call,
   * or one that fails, leaves the rate_limit_event values as the only source.
   */
  async ask(q: { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (o?: { skipBehaviors?: boolean }) => Promise<unknown> }) {
    const call = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof call !== "function" || this.now() - this.lastAsk < USAGE_ASK_MS) return;
    this.lastAsk = this.now();
    try {
      this.publish(planUsageFromUsage(await call.call(q, { skipBehaviors: true }), this.now()));
    } catch (e) {
      this.o.log?.(`the plan usage request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** What an SDK message says about the plan's limit: when it resets, and whether the session was cut short by it. */
export interface PlanLimit {
  resetsAt: number | null;
  /** Refused (the session stops); false when the plan let it carry on as extra usage. */
  cutShort: boolean;
}

/**
 * Pure: whether an SDK message says the plan's usage limit was reached, and when it resets (ms since the epoch, or
 * null if it doesn't say). Paying for extra usage beyond the plan counts as reached, so the next run goes to the API
 * key under his caps, but that session itself carries on and isn't cut short.
 */
export function planLimitIn(x: any): PlanLimit | null {
  if (x?.type === "rate_limit_event") {
    const i = x.rate_limit_info ?? {};
    const resetsAt = typeof i.resetsAt === "number" ? i.resetsAt * 1000 : null;
    if (i.status === "rejected") return { resetsAt, cutShort: true };
    if (i.isUsingOverage === true || i.overageInUse === true) return { resetsAt, cutShort: false };
    return null;
  }
  if (x?.type === "assistant" && x.error === "rate_limit") {
    const text = (x.message?.content ?? [])
      .map((b: any) => (b?.type === "text" ? b.text : ""))
      .join(" ");
    if (isUsageLimitText(text)) return { resetsAt: null, cutShort: true };
  }
  if (
    x?.type === "result" &&
    x.is_error &&
    typeof x.result === "string" &&
    isUsageLimitText(x.result)
  )
    return { resetsAt: null, cutShort: true };
  return null;
}

function isUsageLimitText(t: string): boolean {
  const s = t.trim();
  return USAGE_LIMIT_ERROR_PREFIXES.some((p) => s.startsWith(p));
}
