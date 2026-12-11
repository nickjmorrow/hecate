// Phone push, parked: off unless `push.enabled` is true and an APNs key is set. His iPhone registers its APNs device
// token under its own app token; when an inbox item opens, the hub sends one alert (never a sound) straight to
// Apple over HTTP/2. With push off, nothing is sent and no connection is made. The key and the tokens are never logged.
import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { connect } from "node:http2";
import { readFileSync, statSync } from "node:fs";
import { PUSH_DEFAULTS, expand, type Config, type PushConfig } from "./config.ts";
import { HttpError, type Store } from "./db.ts";
import { isResting } from "./status.ts";
import type { InboxItem } from "../shared/types.ts";

export interface PushOptions {
  /** Where APNs is, per environment (tests point it at a local server). */
  authority?: (env: "sandbox" | "production") => string;
  now?: () => number;
  /** The stalled-connection limit (default 10 s) and the HTTP/2 connect function (tests). */
  timeoutMs?: number;
  connect?: typeof connect;
}

/** The category an alert asks the app to show: approvals carry Yes / No / Open; a question's options vary, so it carries Open only. */
export const APPROVAL_CATEGORY = "hecate.approval";
export const QUESTION_CATEGORY = "hecate.question";
/** A risky approval or question: Deny and Open at most, never an Allow or a Yes, so a lock-screen tap can't grant it. */
export const RISKY_CATEGORY = "hecate.risky";

const b64 = (x: Buffer | string) => Buffer.from(x).toString("base64url");
const JWT_MS = 50 * 60_000;

/** A provider token: ES256 over {alg, kid}.{iss, iat}, in the raw r||s form JWT needs. */
export function makeJwt(key: KeyObject, keyId: string, teamId: string, iatSeconds: number): string {
  const head = b64(JSON.stringify({ alg: "ES256", kid: keyId }));
  const claims = b64(JSON.stringify({ iss: teamId, iat: iatSeconds }));
  const sig = sign("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `${head}.${claims}.${b64(sig)}`;
}

/**
 * The alert for an item. It names the project and the kind and nothing else: no title, command, path or task text
 * leaves the machine. The app fetches the details from the hub by `inboxId`. No sound key: the alert is silent.
 */
export function payloadFor(item: InboxItem, projectName: string | null) {
  // A harness item is a count ("3 agent-setup changes to review"): no project, no card text, nothing to answer from the alert.
  if (item.kind === "harness") return { aps: { alert: { title: "Hecate", body: item.title }, "thread-id": "harness" }, inboxId: item.id };
  const who = projectName ?? item.projectId;
  return {
    aps: {
      alert: { title: "Hecate", body: item.kind === "approval" ? `Approval needed in ${who}` : `Question in ${who}` },
      category: item.risky ? RISKY_CATEGORY : item.kind === "approval" ? APPROVAL_CATEGORY : QUESTION_CATEGORY,
      "thread-id": item.projectId,
    },
    inboxId: item.id,
  };
}

const APNS = (env: "sandbox" | "production") => (env === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com");

type RouteFn = (method: string, path: string, roles: any, handler: (req: any, body: any, params: Record<string, string>, url: URL) => unknown) => void;

/**
 * What is missing when push is on, in plain words (empty when it is off or complete). Logged at start; never fatal.
 * The key file is touched only once the key id, team id and topic are all set.
 */
export function pushProblems(push: PushConfig, fs: { statSync: typeof statSync; readFileSync: typeof readFileSync } = { statSync, readFileSync }): string[] {
  if (!push.enabled) return [];
  const missing: string[] = [];
  for (const k of ["keyId", "teamId", "topic"] as const) if (!push[k]) missing.push(k);
  if (missing.length) return missing;
  try {
    const file = expand(push.keyFile);
    if (fs.statSync(file).mode & 0o077) missing.push("a key file readable by you only (mode 600)");
    else createPrivateKey(fs.readFileSync(file));
  } catch {
    missing.push("a readable key file at push.keyFile");
  }
  return missing;
}

/** One alert to APNs over HTTP/2. A connection that stalls is destroyed after `timeoutMs` and the send rejects. */
export function sendApns(host: string, token: string, headers: Record<string, string>, body: string, opts: { timeoutMs?: number; connect?: typeof connect } = {}) {
  return new Promise<{ status: number; reason: string }>((resolve, reject) => {
    const client = (opts.connect ?? connect)(host);
    const done = (fn: () => void) => {
      client.close();
      fn();
    };
    client.setTimeout(opts.timeoutMs ?? 10_000, () => {
      client.destroy();
      reject(new Error("timed out"));
    });
    client.on("error", (e) => done(() => reject(e)));
    const req = client.request({ ":method": "POST", ":path": `/3/device/${token}`, ...headers });
    let status = 0;
    let text = "";
    req.setEncoding("utf8");
    req.on("response", (h) => (status = Number(h[":status"] ?? 0)));
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      let reason = "";
      try {
        reason = String(JSON.parse(text).reason ?? "");
      } catch {}
      done(() => resolve({ status, reason }));
    });
    req.on("error", (e) => done(() => reject(e)));
    req.end(body);
  });
}

export function pushRoutes(route: RouteFn, store: Store, config: Config, opts: PushOptions = {}): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS push_devices (
    app_hash TEXT PRIMARY KEY,
    device_token TEXT NOT NULL,
    platform TEXT NOT NULL,
    env TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`);
  const now = opts.now ?? Date.now;
  const authority = opts.authority ?? APNS;
  const appHash = (req: any) => createHash("sha256").update(String(req.headers?.authorization ?? "").replace(/^Bearer\s+/i, "")).digest("hex");

  route("POST", "/v1/devices/push", ["app"], (req, b) => {
    if (typeof b?.token !== "string" || !/^[0-9a-fA-F]{32,400}$/.test(b.token)) throw new HttpError(400, "token must be an APNs device token (hex)");
    if (b.platform !== "ios") throw new HttpError(400, "platform must be ios");
    if (b.env !== "sandbox" && b.env !== "production") throw new HttpError(400, "env must be sandbox or production");
    store.db
      .prepare(
        `INSERT INTO push_devices (app_hash, device_token, platform, env) VALUES (?, ?, ?, ?)
         ON CONFLICT(app_hash) DO UPDATE SET device_token = excluded.device_token, platform = excluded.platform, env = excluded.env, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .run(appHash(req), b.token.toLowerCase(), b.platform, b.env);
    return { ok: true };
  });
  route("DELETE", "/v1/devices/push", ["app"], (req) => {
    store.db.prepare("DELETE FROM push_devices WHERE app_hash = ?").run(appHash(req));
    return { ok: true };
  });

  // The provider token is reused for up to 50 minutes (Apple wants 20 to 60).
  let keyReported = false;
  let jwt: { value: string; at: number; id: string } | null = null;
  const provider = (p: PushConfig): string | null => {
    const id = `${p.keyId}/${p.teamId}/${p.keyFile}`;
    if (jwt && jwt.id === id && now() - jwt.at < JWT_MS) return jwt.value;
    try {
      const file = expand(p.keyFile);
      if (statSync(file).mode & 0o077) {
        if (!keyReported) console.error("push: the key file must be readable by you only (mode 600)");
        keyReported = true;
        return null;
      }
      const key = createPrivateKey(readFileSync(file));
      keyReported = false;
      jwt = { value: makeJwt(key, p.keyId, p.teamId, Math.floor(now() / 1000)), at: now(), id };
      return jwt.value;
    } catch {
      if (!keyReported) console.error("push: the key could not be read");
      keyReported = true;
      return null;
    }
  };

  store.onInbox(async (item) => {
    const p: PushConfig = { ...PUSH_DEFAULTS, ...(config.push ?? {}) };
    if (p.enabled !== true || !p.keyId || !p.teamId || !p.topic) return;
    if (item.kind === "information") return; // nothing to answer and never in the badge: no alert either
    const devices = store.db.prepare("SELECT app_hash, device_token, env FROM push_devices").all() as { app_hash: string; device_token: string; env: "sandbox" | "production" }[];
    if (devices.length === 0 || isResting(store, item.projectId)) return; // as the app's own notifications skip them
    const auth = provider(p);
    if (!auth) return;
    const body = JSON.stringify(payloadFor(item, store.place(item.projectId)?.name ?? null));
    for (const d of devices) {
      try {
        const r = await sendApns(
          authority(d.env),
          d.device_token,
          { authorization: `bearer ${auth}`, "apns-topic": p.topic, "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": item.id, "content-type": "application/json" },
          body,
          { timeoutMs: opts.timeoutMs, connect: opts.connect },
        );
        // Apple says this token is dead: drop it, so nothing is sent to it again.
        if (r.status === 410 || (r.status === 400 && r.reason === "BadDeviceToken")) store.db.prepare("DELETE FROM push_devices WHERE app_hash = ?").run(d.app_hash);
        else if (r.status !== 200) console.error(`push: APNs refused an alert (${r.status} ${r.reason})`);
      } catch (e) {
        console.error(`push: could not reach APNs (${(e as Error).message})`);
      }
    }
  });
}
