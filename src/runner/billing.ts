// Which credential pays for a session: his Claude plan first, through the OAuth token `claude setup-token` makes, and
// the API key once the plan reports its limit, until the limit resets. A session gets one credential, never both
// (Claude Code would use the API key if both were set). The token file is read for each session, so one saved later
// is picked up without a restart; its contents are never logged or sent anywhere but to Claude Code.
import { existsSync, readFileSync, statSync } from "node:fs";
import { USAGE_LIMIT_ERROR_PREFIXES } from "@anthropic-ai/claude-agent-sdk";

export type PaidBy = "plan" | "api";

export interface Credential {
  env: Record<string, string>;
  paidBy: PaidBy;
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
/** A token file larger than this is not a token. */
const MAX_TOKEN_BYTES = 4096;

export interface BillingOptions {
  /** The session environment without a credential. */
  base: Record<string, string>;
  /** The API key, or null when there is none (the plan alone). */
  apiKey: string | null;
  /** The plan's token file; null for none. */
  tokenFile: string | null;
  now?: () => number;
  /** Told whenever what the app shows changes. */
  onState?: (s: BillingState) => void;
  log?: (s: string) => void;
}

export class Billing {
  private blockedUntil = 0;
  private lastState = "";
  private o: BillingOptions;

  constructor(o: BillingOptions) {
    this.o = o;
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
  pick(): Credential {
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
    if (this.o.apiKey)
      return {
        env: { ...env, ANTHROPIC_API_KEY: this.o.apiKey },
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
    return !!this.o.apiKey;
  }

  /** The plan reported its limit: the API key pays until it resets. */
  planLimited(resetsAt: number | null) {
    const until =
      resetsAt && resetsAt > this.now() ? resetsAt : this.now() + PLAN_RETRY_MS;
    this.blockedUntil = Math.max(this.blockedUntil, until);
    this.o.log?.(
      `the Claude plan reported its limit; the API key pays until ${new Date(this.blockedUntil).toISOString()}`,
    );
    this.report();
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
