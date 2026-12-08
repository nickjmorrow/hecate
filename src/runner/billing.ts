// Which credential pays for a session: his Claude plan first, through the OAuth token `claude setup-token` makes, and
// the API key once the plan reports its limit, until the limit resets. A session gets one credential, never both
// (Claude Code would use the API key if both were set). The token file is read for each session, so one saved later
// is picked up without a restart; its contents are never logged or sent anywhere but to Claude Code. The API key file
// is treated the same way: looked at for each session, and read again when its time or size changed (a session already
// running keeps the key it started with). A bad new file never replaces a good key.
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

  constructor(o: BillingOptions) {
    this.o = o;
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
