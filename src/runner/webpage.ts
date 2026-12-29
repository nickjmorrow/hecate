// The web-page tool's fetch. An agent's sandbox reaches only the npm registry; this runs in the runner, outside it,
// so it is the whole guard between an agent and his network (docs/security-brief.md). It reaches only public
// addresses on ports 80 and 443, looks a name up once per hop and connects to exactly the address it judged (so a
// name can't change its answer in between), judges every redirect again, asks for an uncompressed body, takes only
// text, and stops at a size and a time limit. Any error is a refusal. What comes back is the page's text, never its
// markup, and the tool hands it on marked as the page's words, not instructions.
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

export const MAX_BYTES = 2_000_000;
export const MAX_TEXT_CHARS = 100_000;
export const MAX_REDIRECTS = 5;
export const TIMEOUT_MS = 20_000;
const WEB_PORTS = [80, 443];

/** The kinds of body that come back, by exact type: anything else is refused. */
const TEXT_TYPES = new Set(["text/html", "application/xhtml+xml", "text/plain", "text/markdown", "text/csv", "application/json", "application/xml", "text/xml", "application/rss+xml", "application/atom+xml"]);

// IPv4: every address except the special ranges (RFC 6890 and the tailnet's shared range).
const V4_SPECIAL = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  V4_SPECIAL.addSubnet(net, bits, "ipv4");

// IPv6: only global unicast (2000::/3), less the ranges inside it that embed or route to other addresses.
const V6_GLOBAL = new BlockList();
V6_GLOBAL.addSubnet("2000::", 3, "ipv6");
const V6_SPECIAL = new BlockList();
for (const [net, bits] of [
  ["2001::", 32], // Teredo: carries an IPv4 address
  ["2001:2::", 48],
  ["2001:10::", 28],
  ["2001:20::", 28],
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4: carries an IPv4 address
] as const)
  V6_SPECIAL.addSubnet(net, bits, "ipv6");

/** Whether an address is a public one on the internet. Anything it can't read is not. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return !V4_SPECIAL.check(ip, "ipv4");
  if (kind === 6) return V6_GLOBAL.check(ip, "ipv6") && !V6_SPECIAL.check(ip, "ipv6");
  return false;
}

export type Resolved = { address: string; family: number };
export interface ReadPageOptions {
  /** Looks a name up; every answer it gives must be allowed. */
  resolve?: (host: string) => Promise<Resolved[]>;
  /** Which addresses may be reached (tests let their own loopback server stand in for a site). */
  allowAddress?: (ip: string) => boolean;
  ports?: number[];
  timeoutMs?: number;
  maxBytes?: number;
}
export type PageResult = { ok: true; url: string; status: number; contentType: string; title: string | null; text: string; truncated: boolean } | { ok: false; why: string };

class Refused extends Error {}
const refuse = (why: string): never => {
  throw new Refused(why);
};

/**
 * Addresses on his own networks: every address of this Mac's interfaces and the subnets they sit on (a home's IPv6
 * addresses are global, so "public" alone would let a page reach the router or the Mac itself). Read at each call,
 * as the Mac moves between networks.
 */
export function onLocalNetwork(ip: string, interfaces = networkInterfaces()): boolean {
  const kind = isIP(ip);
  if (!kind) return true;
  const local = new BlockList();
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      const [net, bits] = (a.cidr ?? `${a.address}/${a.family === "IPv6" ? 128 : 32}`).split("/");
      const type = a.family === "IPv6" ? "ipv6" : "ipv4";
      try {
        local.addSubnet(net, Number(bits), type);
        local.addAddress(a.address.split("%")[0], type);
      } catch {
        return true; // an interface it can't read: fail closed
      }
    }
  }
  return local.check(ip, kind === 6 ? "ipv6" : "ipv4");
}

/** Who may be reached by default: public addresses that are not on his own networks. */
export const reachable = (ip: string) => isPublicAddress(ip) && !onLocalNetwork(ip);

const defaultResolve = async (host: string): Promise<Resolved[]> => dnsLookup(host, { all: true, verbatim: true });

/** The address to connect to for one hop's URL, after every rule; throws Refused. */
async function judge(url: URL, opts: Required<Pick<ReadPageOptions, "resolve" | "allowAddress" | "ports">>): Promise<{ address: string; port: number }> {
  if (url.protocol !== "http:" && url.protocol !== "https:") refuse(`only http and https pages can be read, not ${url.protocol}`);
  if (url.username || url.password) refuse("an address with a login in it is never opened");
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!opts.ports.includes(port)) refuse(`only the web's ports (${WEB_PORTS.join(" and ")}) are opened, not ${port}`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let answers: Resolved[];
  if (isIP(host)) answers = [{ address: host, family: isIP(host) }];
  else {
    try {
      answers = await opts.resolve(host);
    } catch {
      return refuse(`${host} could not be looked up`);
    }
  }
  if (!Array.isArray(answers) || answers.length === 0) refuse(`${host} could not be looked up`);
  for (const a of answers) if (typeof a?.address !== "string" || !opts.allowAddress(a.address)) refuse(`${host} leads to ${a?.address ?? "nothing"}, which is not a public address`);
  return { address: answers[0].address, port };
}

/** One GET to exactly the judged address; the response is handed back unread. */
function get(url: URL, address: string, port: number, signal: AbortSignal): Promise<IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const https = url.protocol === "https:";
  return new Promise((resolve, reject) => {
    const req = (https ? httpsRequest : httpRequest)(
      {
        host: address,
        port,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        signal,
        agent: false,
        // The certificate is checked against the name, while the connection goes to the judged address.
        ...(https && !isIP(host) ? { servername: host } : {}),
        headers: {
          host: url.host,
          "user-agent": "Hecate (reads one page for an agent)",
          accept: "text/html, text/plain, application/json, application/xml;q=0.9, */*;q=0.1",
          "accept-encoding": "identity",
        },
      },
      resolve,
    );
    req.on("error", reject);
    // A 101 switch of protocol fires neither a response nor an error: it is refused, and so is a close with neither.
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Refused("the site switched protocols instead of sending a page"));
    });
    req.on("close", () => reject(new Refused("the site closed the connection without a page")));
    req.end();
  });
}

/** The body as text, up to the byte limit. */
async function body(res: IncomingMessage, maxBytes: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of res) {
    const b = chunk as Buffer;
    if (size + b.length > maxBytes) {
      parts.push(b.subarray(0, maxBytes - size));
      res.destroy();
      return { bytes: Buffer.concat(parts), truncated: true };
    }
    parts.push(b);
    size += b.length;
  }
  return { bytes: Buffer.concat(parts), truncated: false };
}

function decode(bytes: Buffer, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
function entities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const SKIPPED = new Set(["script", "style", "noscript", "svg", "template", "iframe", "object", "textarea"]);
const BLOCK_END = new Set(["p", "div", "section", "article", "header", "footer", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "table", "ul", "ol", "main", "nav", "aside"]);
const TAG_NAME = /^(\/?)([a-zA-Z][a-zA-Z0-9-]{0,40})/;
const HREF = /\bhref\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
export const MAX_TITLE_CHARS = 300;
const MAX_LINK_CHARS = 2000;

/** How many distinct link addresses one page remembers it has resolved. */
const LINK_CACHE = 1_000;

/**
 * A page's readable text: no scripts, styles or markup; links kept as [text](address) when they are web links. One
 * pass from left to right with indexOf, never a regular expression over the whole page: a hostile page must not be
 * able to make this take longer than reading it once (a backtracking pattern froze the runner for seconds per 10 KB).
 */
export function htmlToText(html: string, base: URL): { title: string | null; text: string } {
  // Only A to Z lowered, so every index in `lower` is the same in `html` (some letters grow when lowercased).
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  let size = 0;
  const out: string[] = [];
  const push = (t: string) => {
    out.push(t);
    size += t.length;
  };
  let title: string | null = null;
  let link: { href: string | null; at: number } | null = null;
  const resolved = new Map<string, string | null>();
  let i = 0;
  const n = html.length;
  /** Where the end tag </name ...> finishes, from `from`; n when there is none. */
  const past = (name: string, from: number) => {
    const e = lower.indexOf(`</${name}`, from);
    if (e < 0) return { inner: n, after: n };
    const gt = lower.indexOf(">", e);
    return { inner: e, after: gt < 0 ? n : gt + 1 };
  };
  // Stops once the text is past the limit it will be cut to, so links that each repeat a long address can't grow it.
  while (i < n && size <= MAX_TEXT_CHARS * 2) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      push(html.slice(i));
      break;
    }
    push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const e = html.indexOf("-->", lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break; // a tag that never closes: the rest is markup
    const tag = html.slice(lt + 1, gt);
    i = gt + 1;
    const m = TAG_NAME.exec(tag);
    if (!m) continue;
    const closing = m[1] === "/";
    const name = m[2].toLowerCase();
    if (!closing && name === "title") {
      const { inner, after } = past("title", i);
      if (title === null) title = html.slice(i, Math.min(inner, i + MAX_TITLE_CHARS * 4));
      i = after;
      continue;
    }
    if (!closing && SKIPPED.has(name)) {
      i = past(name, i).after;
      continue;
    }
    if (name === "a") {
      if (!closing) {
        const h = HREF.exec(tag.length > 4000 ? tag.slice(0, 4000) : tag);
        link = { href: h ? (h[1] ?? h[2] ?? h[3] ?? null) : null, at: out.length };
      } else if (link) {
        const inner = out.splice(link.at).join("");
        size -= inner.length;
        const label = inner.trim();
        let text = label;
        if (link.href && link.href.length <= MAX_LINK_CHARS) {
          // The same href against the same base always resolves the same way: a page of 130,000 `#` links under a
          // 16 KB address resolved each one again (1.7 s); now once each, for up to LINK_CACHE distinct hrefs.
          let address = resolved.get(link.href);
          if (address === undefined) {
            address = null;
            try {
              const u = new URL(entities(link.href), base);
              if ((u.protocol === "http:" || u.protocol === "https:") && u.href.length <= MAX_LINK_CHARS) address = u.href;
            } catch {
              // not an address: the label alone
            }
            if (resolved.size < LINK_CACHE) resolved.set(link.href, address);
          }
          if (address) text = `[${label}](${address})`;
        }
        push(text);
        link = null;
      }
      continue;
    }
    if (name === "br" || name === "hr") push("\n");
    else if (name === "li" && !closing) push("\n- ");
    else if (/^h[1-6]$/.test(name) && !closing) push(`\n${"#".repeat(Number(name[1]))} `);
    else if (closing && (name === "td" || name === "th")) push(" | ");
    else if (closing && BLOCK_END.has(name)) push("\n");
  }
  // Runs of spaces become one space first, so the patterns after it never meet a long run.
  const text = entities(out.join(""))
    .replace(/[ \t\f\v\r\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const t = title === null ? null : entities(title).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS);
  return { title: t || null, text };
}

/** Reads one page for an agent. Never throws: any error, refusal or limit is { ok: false, why }. */
export async function readPage(address: string, options: ReadPageOptions = {}): Promise<PageResult> {
  const opts = { resolve: options.resolve ?? defaultResolve, allowAddress: options.allowAddress ?? reachable, ports: options.ports ?? WEB_PORTS };
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Every step (the lookup too) races the time limit, so nothing a site or a name server does can hold the call open.
  const aborted = new Promise<never>((_r, reject) => controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  aborted.catch(() => undefined);
  const limited = <T>(p: Promise<T>) => Promise.race([p, aborted]);
  try {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return { ok: false, why: "that is not a web address" };
    }
    for (let hop = 0; ; hop++) {
      const { address: ip, port } = await limited(judge(url, opts));
      const res = await limited(get(url, ip, port, controller.signal));
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        if (hop >= MAX_REDIRECTS) refuse(`more than ${MAX_REDIRECTS} redirects`);
        try {
          url = new URL(res.headers.location, url);
        } catch {
          refuse("the page redirected to something that is not a web address");
        }
        continue;
      }
      const contentType = String(res.headers["content-type"] ?? "");
      const type = contentType.split(";")[0].trim().toLowerCase();
      const encoding = String(res.headers["content-encoding"] ?? "identity").trim().toLowerCase();
      if (encoding !== "identity" && encoding !== "") {
        res.destroy();
        refuse(`the page came compressed (${encoding.slice(0, 40)}), which is not read`);
      }
      if (!TEXT_TYPES.has(type)) {
        res.destroy();
        refuse(`the page is ${type ? type.slice(0, 80) : "of no stated kind"}, not text`);
      }
      let got: { bytes: Buffer; truncated: boolean };
      try {
        got = await limited(body(res, maxBytes));
      } finally {
        if (controller.signal.aborted) res.destroy();
      }
      const { bytes, truncated } = got;
      const raw = decode(bytes, contentType);
      const page = type === "text/html" || type === "application/xhtml+xml" ? htmlToText(raw, url) : { title: null, text: raw };
      const cut = page.text.length > MAX_TEXT_CHARS;
      return { ok: true, url: url.href, status, contentType: type, title: page.title, text: cut ? page.text.slice(0, MAX_TEXT_CHARS) : page.text, truncated: truncated || cut };
    }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, why: e.message };
    if (controller.signal.aborted) return { ok: false, why: `the page took longer than ${Math.round(timeoutMs / 1000)} s` };
    return { ok: false, why: `the page could not be read: ${String(e instanceof Error ? e.message : e).slice(0, 200)}` };
  } finally {
    clearTimeout(timer);
  }
}
