// The owner's agent-setup review ("harness") inside Hecate: a proxy to the review service whose address is
// `harness.reviewUrl` in config.json (empty: off, and every route says it is not set up).
//
//   GET  /v1/harness/changes | log | status   passed through
//   POST /v1/harness/decisions                {statement, signature} relayed untouched; the hub never signs
//   POST /v1/harness/send                     asks the service to send the kept changes
//
// App role only: the runner's and the orchestrator's tokens get 403, so no agent can decide or send. Card text is only
// ever in memory here, on its way through: nothing of it is stored or logged. What the hub keeps is the change hash
// of each card, its state and when it was seen (table harness_cards), and one inbox row of kind "harness" whose text
// is a count ("3 agent-setup changes to review").
import { HttpError, type Store } from "./db.ts";
import type { Config, Role } from "./config.ts";
import { Reply } from "./ship.ts";

type RouteFn = (method: string, path: string, roles: Role[], handler: (req: any, body: any, params: Record<string, string>, url: URL, role: Role | null) => unknown) => void;
type Row = Record<string, unknown>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS harness_cards (
  change_hash TEXT PRIMARY KEY CHECK (length(change_hash) BETWEEN 8 AND 128 AND change_hash NOT GLOB '*[^0-9a-f]*'),
  state TEXT NOT NULL CHECK (state IN ('pending','keep','drop','reword','gone')),
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const CARD_HASH = /^[0-9a-f]{8,128}$/;
const DECISIONS = ["keep", "drop", "reword"] as const;
/** The most the review service takes in one body (its own cap is 64 KB); a bigger decision is refused here, in plain words. */
const MAX_RELAY = 65_536;
/** The most of an answer the hub will read (a long list of cards is a few hundred KB at most). */
const MAX_ANSWER = 4_000_000;
const TIMEOUT_MS = 10_000;

export interface HarnessOptions {
  /** The fetch to use (tests). */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const fail = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

/** The inbox row's words: a count and nothing else. */
export const harnessTitle = (n: number) => `${n} agent-setup change${n === 1 ? "" : "s"} to review`;

export function harnessRoutes(route: RouteFn, store: Store, config: Config, opts: HarnessOptions = {}) {
  store.db.exec(SCHEMA);
  const doFetch = opts.fetch ?? fetch;
  const base = () => (config.harness?.reviewUrl ?? "").replace(/\/+$/, "");
  let inboxTrouble = false;
  const off = () => new Reply(404, { error: "the agent-setup review is not set up" });

  /** One call to the review service. Never throws on a status; a service that can't be reached, answers too much or not in JSON is a 502 with fixed words. */
  async function upstream(method: "GET" | "POST", path: string, body?: string): Promise<{ status: number; json: unknown }> {
    let status: number;
    let text: string;
    try {
      const res = await doFetch(base() + path, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body,
        redirect: "error", // a redirect could send the decision (or the owner's address) somewhere else
        signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
      });
      status = res.status;
      // Read inside the same limit as the call, and stop at the cap.
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const c of res.body ?? []) {
        size += (c as Uint8Array).length;
        if (size > MAX_ANSWER) return fail(502, "the agent-setup review sent more than the hub will read");
        chunks.push(c as Uint8Array);
      }
      text = Buffer.concat(chunks).toString("utf8");
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return fail(502, "the agent-setup review can't be reached");
    }
    try {
      return { status, json: text.trim() ? JSON.parse(text) : {} };
    } catch {
      return fail(502, "the agent-setup review sent an answer the hub can't read");
    }
  }

  const pass = ({ status, json }: { status: number; json: unknown }) => {
    // The service's own guard (wrong host or origin) says 403 "forbidden"; a signature it won't take says 403 with the
    // reason. Only the second settles a queued decision, so the first is told apart here as a 502.
    if (status === 403 && (json as { error?: unknown } | null)?.error === "forbidden") return new Reply(502, { error: "the agent-setup review refused the hub (its host or origin check)" });
    return status === 200 ? json : new Reply(status, json);
  };

  /** Keeps what the hub may keep of a /changes answer (hashes, states, times) and brings the inbox row to its count. */
  function record(answer: unknown): void {
    const cards = (answer as { cards?: unknown })?.cards;
    const decided = (answer as { decided?: unknown })?.decided;
    if (!Array.isArray(cards)) return;
    const said = decided && typeof decided === "object" ? (decided as Record<string, unknown>) : {};
    const now = new Date().toISOString();
    const seen = new Map<string, string>();
    let pending = 0;
    for (const c of cards as Row[]) {
      const hash = c?.change_hash;
      if (typeof hash !== "string" || !CARD_HASH.test(hash)) continue;
      const verdict = typeof c.id === "string" ? said[c.id] : undefined;
      const state = (DECISIONS as readonly unknown[]).includes(verdict) ? String(verdict) : "pending";
      seen.set(hash, state);
      if (state === "pending" && c.lane !== "log") pending++;
    }
    store.tx(() => {
      const known = new Map((store.db.prepare("SELECT change_hash, state FROM harness_cards").all() as Row[]).map((r) => [String(r.change_hash), String(r.state)]));
      for (const [hash, state] of seen) {
        if (!known.has(hash)) store.db.prepare("INSERT INTO harness_cards (change_hash, state, first_seen_at, updated_at) VALUES (?, ?, ?, ?)").run(hash, state, now, now);
        else if (known.get(hash) !== state) store.db.prepare("UPDATE harness_cards SET state = ?, updated_at = ? WHERE change_hash = ?").run(state, now, hash);
      }
      // A card no longer listed has landed (by any route) or been withdrawn.
      for (const [hash, state] of known) {
        if (!seen.has(hash) && state !== "gone") store.db.prepare("UPDATE harness_cards SET state = 'gone', updated_at = ? WHERE change_hash = ?").run(now, hash);
      }
      try {
        inboxCount(pending);
      } catch (e) {
        // An inbox that couldn't be widened (see db.ts) can't hold the row: say so once, and still pass the cards through.
        if (!inboxTrouble) console.error(`harness: the inbox row could not be kept (${(e as Error).message.split("\n")[0].slice(0, 100)}); cards still pass through`);
        inboxTrouble = true;
      }
    });
  }

  /** At most one open "harness" row. A larger count opens a fresh one (so it is announced again); a smaller one rewrites it. */
  function inboxCount(n: number): void {
    const open = store.db.prepare("SELECT id, detail FROM inbox WHERE kind = 'harness' AND status = 'open'").get() as Row | undefined;
    const had = open ? Number(open.detail) : 0;
    if (open && n === had) return;
    if (open && n > 0 && n < had) {
      store.db.prepare("UPDATE inbox SET title = ?, detail = ? WHERE id = ?").run(harnessTitle(n), String(n), String(open.id));
      return;
    }
    if (open) store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE id = ?").run(String(open.id));
    if (n > 0) {
      store.addInbox({
        projectId: null,
        kind: "harness",
        title: harnessTitle(n),
        detail: String(n),
        options: [
          { label: "Review", text: "Open the agent-setup review" },
          { label: "Later", text: "Leave them for now" },
        ],
        defaultLabel: "Later",
      });
    }
  }

  route("GET", "/v1/harness/changes", ["app"], async () => {
    if (!base()) return off();
    const answer = await upstream("GET", "/v1/changes");
    if (answer.status === 200) record(answer.json);
    return pass(answer);
  });
  route("GET", "/v1/harness/log", ["app"], async () => (base() ? pass(await upstream("GET", "/v1/log")) : off()));
  route("GET", "/v1/harness/status", ["app"], async () => {
    if (!base()) return off();
    const answer = pass(await upstream("GET", "/v1/status"));
    // The origin sources that are scheduled jobs come from config.json, so the app needn't have them in its code.
    return answer && !(answer instanceof Reply) && typeof answer === "object" ? { ...(answer as object), hecateJobSources: config.harness?.jobSources ?? [] } : answer;
  });

  route("POST", "/v1/harness/decisions", ["app"], async (_r, b) => {
    if (!base()) return off();
    const field = (v: unknown, name: string) => (typeof v === "string" && v ? v : fail(400, `${name} must be base64 text`));
    // Only the two signed fields go on, as they came: the hub reads nothing in them and never signs.
    const relay = JSON.stringify({ statement: field(b?.statement, "statement"), signature: field(b?.signature, "signature") });
    if (Buffer.byteLength(relay) > MAX_RELAY) fail(400, "the decision is too long for the review service (its limit is 64 KB); shorten the note");
    return pass(await upstream("POST", "/v1/decisions", relay));
  });

  route("POST", "/v1/harness/send", ["app"], async () => (base() ? pass(await upstream("POST", "/v1/send", "{}")) : off()));

  // The hub's own look, so the inbox count and its push stay current when no app is open.
  let timer: ReturnType<typeof setInterval> | null = null;
  const minutes = config.harness?.pollMinutes ?? 0;
  if (base() && minutes > 0) {
    const look = () => void upstream("GET", "/v1/changes").then((a) => a.status === 200 && record(a.json)).catch(() => {});
    timer = setInterval(look, minutes * 60_000);
    timer.unref();
    look(); // and once now, so the count is right from the start
  }

  return {
    /** Looks at the review service now and updates the inbox (for tests and the start-up look); false when off or unreachable. */
    async refresh(): Promise<boolean> {
      if (!base()) return false;
      try {
        const answer = await upstream("GET", "/v1/changes");
        if (answer.status !== 200) return false;
        record(answer.json);
        return true;
      } catch {
        return false;
      }
    },
    close: () => {
      if (timer) clearInterval(timer);
    },
  };
}
