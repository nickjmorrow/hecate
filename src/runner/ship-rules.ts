// The built-in privacy patterns: what the ship gate looks for in every commit that could go to a public repo (its
// added lines, its message, its author and committer, an annotated tag's tagger and message), and what is masked in
// a step's output. A project's own privacy check, when it has one, runs first and is the primary gate; these are
// the floor under it. Each rule can say what of a match may be shown (its well-known shape, never the part that
// identifies or unlocks anything) and when a match isn't a hit (examples, documentation values, addresses he allowed).

export interface ScanContext {
  /** Addresses (or `@domain`) he allowed in this project's recipe; GitHub's noreply addresses are always fine. */
  allowEmails?: readonly string[];
  /** The file a line is in, when it is a diff's. */
  file?: string;
}

export interface Rule {
  name: string;
  re: RegExp;
  show: (v: string) => string;
  /** A match that isn't a hit. */
  skip?: (m: RegExpMatchArray, text: string, ctx: ScanContext) => boolean;
}

export interface Hit {
  /** commit, file:line, or the commit whose message it is in. */
  where: string;
  rule: string;
  /** The match with what identifies it taken out, and its length. */
  masked: string;
}

/** Folder names used as stand-ins in examples and tests, not anyone's own. */
const PLACEHOLDER_HOMES = new Set(["me", "you", "user", "username", "name", "example", "shared", "runner", "admin", "john", "jane", "alice", "bob"]);

/** GitHub's private-address form (id+login or login) and GitHub's own sender address. */
const GITHUB_NOREPLY = /^(?:(?:\d+\+)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?@users\.noreply\.github\.com|noreply@github\.com)$/;
/** Domains kept for examples and tests (RFC 2606, RFC 6761): no one's address. */
const DOC_DOMAIN = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/;

/** Whether an address may be public: GitHub's noreply, a documentation domain, or one he allowed. */
export function emailAllowed(email: string, allow: readonly string[] = []): boolean {
  const e = email.trim().toLowerCase();
  if (!e) return true;
  if (GITHUB_NOREPLY.test(e)) return true;
  const domain = e.slice(e.lastIndexOf("@") + 1);
  if (DOC_DOMAIN.test(domain)) return true;
  return allow.some((a) => {
    const x = a.trim().toLowerCase();
    return x.startsWith("@") ? e.endsWith(x) : x === e;
  });
}

/** Text that is plainly a stand-in, not a value: empty, templated, x'd out, or a word that says so. */
function placeholderValue(v: string): boolean {
  if (/[$<>{}%…]|\.\.\./.test(v)) return true;
  if (/^(.)\1*$/.test(v)) return true;
  // A path names where a secret is kept, not the secret.
  if (/^(?:~|\.{1,2})?\//.test(v)) return true;
  // A word inside it that says it isn't real: sk-test-not-real, stub_token_1.
  if (/(?:^|[-_.])(?:test|fake|dummy|example|placeholder|redacted|stub|sample|mock|invalid|not[-_]?real)(?:$|[-_.\d])/i.test(v)) return true;
  return /^(?:x{3,}|\*+|change[-_]?me|example|your[-_]|my[-_]|placeholder|test|dummy|fake|redacted|stub|sample|none|null|undefined|secret|password|token|not[-_]a[-_]|no[-_]|todo|replace|env[-_:]|process\.env)/i.test(v);
}

/** Bits per character. */
export function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

/** Lockfiles list content hashes by the thousand; their long strings are never a secret anyone typed. */
const LOCKFILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|go\.sum|poetry\.lock|Pipfile\.lock|uv\.lock|Gemfile\.lock|composer\.lock|Package\.resolved|Podfile\.lock|flake\.lock)$/;

/**
 * The long-random-string rule. A token of 32 or more base64/hex characters is a hit when it looks random, which in
 * practice means: hex that isn't exactly 40 or 64 long (a git object name or a SHA-256, which are everywhere and
 * never secret) and has over 3 bits a character; anything else mixes upper case, lower case and digits and has over
 * 4.2 bits a character (a random 32-character base64 string has about 4.6; long camelCase names and paths stay
 * under 4). UUIDs, subresource-integrity hashes (sha512-…), data: URLs and lockfiles are left out.
 */
function notRandom(m: RegExpMatchArray, text: string, ctx: ScanContext): boolean {
  const v = m[0].replace(/=+$/, "");
  if (ctx.file && LOCKFILE.test(ctx.file)) return true;
  const before = text.slice(Math.max(0, (m.index ?? 0) - 8), m.index);
  if (/(?:sha(?:1|256|384|512)-|base64,)$/i.test(before) || /^sha(?:1|256|384|512)-/i.test(v)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return true;
  if (/^[0-9a-f]+$/i.test(v)) return v.length === 40 || v.length === 64 || entropy(v) <= 3;
  // Paths and dashed or underscored names: words, not one random run.
  if ((v.match(/[/_-]/g) ?? []).length >= 3) return true;
  if (!/[0-9]/.test(v) || !/[a-z]/.test(v) || !/[A-Z]/.test(v)) return true;
  return entropy(v) <= 4.2;
}

const octets = (ip: string) => ip.split(".").map(Number);

/** Addresses that name no one's machine: loopback, this-network, link-local, documentation, multicast, masks. */
function harmlessIp(ip: string): boolean {
  const [a, b, c] = octets(ip);
  if (a === 0 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return true;
  // The tailnet range has its own rule.
  if (a === 100 && b >= 64 && b <= 127) return true;
  // Well-known public resolvers, and the "1.2.3.4" every example uses.
  return ["1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "9.9.9.9", "1.2.3.4"].includes(ip);
}

/** File extensions that aren't also common top-level domains (so x@2x.png is a file, not an address). */
const FILE_EXT = new Set("png jpg jpeg gif svg webp heic tiff bmp ico icns pdf json js mjs cjs ts tsx jsx swift md txt html htm css scss yml yaml toml xml plist lock log sh py rb go rs java kt c h m mm cpp hpp zip gz tar mov mp4 mp3 wav strings xib storyboard".split(" "));

const OCTET ="(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";

export const RULES: Rule[] = [
  { name: "a home folder path", re: /\/Users\/([A-Za-z0-9._-]+)\//g, show: () => "/Users/…/", skip: (m) => PLACEHOLDER_HOMES.has(m[1].toLowerCase()) },
  { name: "a tailnet host name", re: /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b/gi, show: () => "….ts" + ".net" },
  { name: "a tailnet address", re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, show: () => "100.…" },
  {
    name: "a private host name",
    // kiln.local, nas.lan, db.internal, printer.home.arpa; not .env.local or settings.local.json (a file's name).
    re: /(?<![\w.-])[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:local|lan|internal|localdomain|home\.arpa)(?![\w-]|\.[a-z0-9])/g,
    show: (v) => `….${v.split(".").slice(v.endsWith(".home.arpa") ? -2 : -1).join(".")}`,
    // A code expression (this.internal, options.local) is followed by a call, an index or an operator.
    skip: (m, text) => /^(?:this|self|options|opts|config|cfg|ctx|state|props|args|env|process|module|exports|window|it|o|x|r|s|e|t|p|c)\./i.test(m[0]) || /^\s*[([=!]/.test(text.slice((m.index ?? 0) + m[0].length)),
  },
  {
    name: "an IP address",
    re: new RegExp(`(?<![\\w.])${OCTET}(?:\\.${OCTET}){3}(?![\\w]|\\.\\d)`, "g"),
    show: (v) => `${v.split(".")[0]}.….…`,
    skip: (m) => harmlessIp(m[0]),
  },
  { name: "a Gmail address", re: /[A-Za-z0-9._%+-]+@gmail\.com\b/gi, show: () => "…@gmail" + ".com", skip: (m, _t, ctx) => emailAllowed(m[0], ctx.allowEmails) },
  {
    name: "an email address",
    re: /(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}\b/g,
    show: (v) => `…@${v.slice(v.lastIndexOf("@") + 1).replace(/^.*?([^.]+\.[^.]+)$/, "…$1")}`,
    // git@host is an ssh address form; Gmail has its own rule above. icon_16x16@2x.png is a file name (a file
    // extension isn't a top-level domain), and a mixed-case ending (r.eN) is bytes of a binary file, not an address.
    skip: (m, _t, ctx) => {
      const tld = m[0].slice(m[0].lastIndexOf(".") + 1);
      if (FILE_EXT.has(tld.toLowerCase()) || (tld !== tld.toLowerCase() && tld !== tld.toUpperCase())) return true;
      return /^git@/i.test(m[0]) || /@gmail\.com$/i.test(m[0]) || emailAllowed(m[0], ctx.allowEmails);
    },
  },
  { name: "an Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, show: () => "sk-" + "ant-…" },
  { name: "an OpenAI API key", re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g, show: () => "sk-…", skip: (m) => !/\d/.test(m[0]) || !/[A-Z]/.test(m[0]) },
  {
    name: "a GitHub token",
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
    show: (v) => (v.startsWith("github") ? "github" + "_pat_…" : v.slice(0, 3) + "_…"),
  },
  { name: "an AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, show: (v) => v.slice(0, 4) + "…", skip: (m) => /EXAMPLE$/.test(m[0]) },
  { name: "a Slack token", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, show: (v) => v.slice(0, 5) + "…" },
  { name: "a Stripe live key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g, show: (v) => v.slice(0, 8) + "…" },
  { name: "a Google API key", re: /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g, show: () => "AIza…" },
  { name: "a private key", re: /-{5}BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-{5}/g, show: () => "a BEGIN … PRIVATE KEY line" },
  {
    name: "a secret in an assignment",
    // api_key = "…", "token": "…", password: '…' (a quoted value of 8 or more characters, no spaces).
    re: /\b[A-Za-z0-9_-]*(?:api[_-]?key|secret|token|passw(?:or)?d|passwd)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']([^"'\s]{8,})["']/gi,
    show: (v) => `${v.replace(/["']?\s*[:=]\s*["'][^"']*["']$/, "")} = "…"`,
    skip: (m) => placeholderValue(m[1]),
  },
  {
    name: "a long random-looking string",
    re: /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/=_-])/g,
    show: () => "a long random-looking string",
    skip: notRandom,
  },
];

const masked = (r: Rule, v: string) => `${r.show(v)} (${v.length} characters)`;

/** The rules' hits in one line of text; a span one rule already hit isn't counted again by a later one. */
export function scanLine(text: string, where: string, ctx: ScanContext = {}): Hit[] {
  const hits: Hit[] = [];
  const taken: [number, number][] = [];
  for (const r of RULES) {
    for (const m of text.matchAll(r.re)) {
      const at = m.index ?? 0;
      if (taken.some(([a, b]) => at < b && at + m[0].length > a)) continue;
      if (r.skip?.(m, text, ctx)) continue;
      taken.push([at, at + m[0].length]);
      hits.push({ where, rule: r.name, masked: masked(r, m[0]) });
    }
  }
  return hits;
}

/** Text with every hit masked the way a note shows it (a step's output is kept like this). */
export function scrub(text: string, ctx: ScanContext = {}): string {
  let out = text;
  for (const r of RULES) {
    out = out.replace(r.re, (...a) => {
      const groups = a.slice(0, -2) as string[];
      const m = Object.assign([...groups], { index: a.at(-2) as number, input: a.at(-1) as string }) as unknown as RegExpMatchArray;
      // A span an earlier rule masked is in brackets already.
      if (/^\[[^\]]*\]$/.test(m[0])) return m[0];
      return r.skip?.(m, a.at(-1) as string, ctx) ? m[0] : `[${masked(r, m[0])}]`;
    });
  }
  return out;
}

const unquote = (t: string) => t.replace(/^["']|["']$/g, "");

/**
 * The hits in the added lines of a diff (unified, or combined for a merge), each with its file and line in the new
 * version. `at` names the commit.
 */
export function scanDiff(diff: string, at = "", ctx: ScanContext = {}): Hit[] {
  const hits: Hit[] = [];
  const prefix = at ? `${at} ` : "";
  let file = "";
  let line = 0;
  let header = false;
  /** Prefix columns: 1 for a plain diff, one per parent for a merge's. */
  let cols = 1;
  const hunk = (l: string) => l.match(/^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? @{2,}/);
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ") || l.startsWith("diff --cc ") || l.startsWith("diff --combined ")) {
      header = true;
      continue;
    }
    if (header) {
      if (l.startsWith("+++ ")) file = unquote(l.slice(4)).replace(/^b\//, "");
      const h = hunk(l);
      if (h) {
        header = false;
        cols = h[1].length - 1;
        line = Number(h[2]);
      }
      continue;
    }
    const h = hunk(l);
    if (h) {
      cols = h[1].length - 1;
      line = Number(h[2]);
      continue;
    }
    const mark = l.slice(0, cols);
    if (mark.length < cols || /[^ +-]/.test(mark) || mark.includes("-")) continue;
    if (mark.includes("+")) hits.push(...scanLine(l.slice(cols), `${prefix}${file}:${line}`, { ...ctx, file }));
    line++;
  }
  return hits;
}
