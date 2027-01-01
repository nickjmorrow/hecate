// The built-in privacy patterns: what the ship gate looks for in every commit that could go to a public repo (its
// added lines, its message, its author and committer, an annotated tag's tagger and message), and what is masked in
// a step's output. A project's own privacy check, when it has one, runs first and is the primary gate; these are
// the floor under it. Each rule can say what of a match may be shown (its well-known shape, never the part that
// identifies or unlocks anything) and when a match isn't a hit (examples, documentation values, addresses he allowed).

import { createHash } from "node:crypto";
import { LOCKFILE_FILES } from "../shared/runfiles.ts";
import { OWNER_RULE, holdsPassage, ownerHits, words, RUN_WORDS, type OwnerPassages } from "./owner-passages.ts";

export interface ScanContext {
  /** Addresses (or `@domain`) he allowed in this project's recipe; GitHub's noreply addresses are always fine. */
  allowEmails?: readonly string[];
  /** The file a line is in, when it is a diff's. */
  file?: string;
  /** Internal: run only the rules with these names (the bytes of a binary file are read for key shapes only). */
  onlyRules?: ReadonlySet<string>;
  /** Date.now() past which reading stops with an error (the caller fails closed); left out, no limit. */
  deadline?: number;
  /** His copied setup (owner-passages.ts): a passage from it refuses, anywhere, in any file. */
  owner?: OwnerPassages;
}

/** Files that are tests (their fixtures are made-up values): a folder named test(s), *.test.*, test_*.py and the like. */
export const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?|Tests)\/|\.(?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$|_test\.(?:go|py|rb|[cm]?[jt]s)$/;

export interface Rule {
  name: string;
  re: RegExp;
  show: (v: string) => string;
  /** A match that isn't a hit. */
  skip?: (m: RegExpMatchArray, text: string, ctx: ScanContext) => boolean;
  /**
   * A match that may well be harmless (a phone number, a street, a short host name, a hex string, a home path): it
   * warns, per file, and he confirms it in the Ship warning, instead of refusing the ship. Left out, a match refuses.
   */
  warn?: boolean | ((m: RegExpMatchArray, text: string, ctx: ScanContext) => boolean);
}

export interface Hit {
  /** commit, file:line, or the commit whose message it is in. */
  where: string;
  rule: string;
  /** The match with what identifies it taken out, and its length. */
  masked: string;
  /** A warning he confirms in the Ship warning, not a refusal. */
  warn?: true;
  /** The file (or "commit author", "commit message") a warning is about, as the Ship warning names it. */
  file?: string;
  /**
   * A warning's content, hashed (never shown): what a confirmation is bound to, so a changed value in the same file
   * isn't covered by a confirmation of the old one.
   */
  digest?: string;
}

/** What a warning is known by in a confirmation: a hash of the matched text (or its rule, when there is none). */
export const hitKey = (h: Hit): string => h.digest ?? h.rule;

/** Folder names used as stand-ins in examples and tests, not anyone's own. */
const PLACEHOLDER_HOMES = new Set(["me", "you", "user", "username", "name", "example", "shared", "runner", "admin", "john", "jane", "alice", "bob", "x", "foo", "bar", "baz"]);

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

/**
 * Whether an identity's address passes only because it is on a documentation domain (example.com, .net, .org): fine
 * for tests, but not his GitHub noreply address, so a real push warns. An address he allowed in the recipe doesn't.
 */
export function emailWarns(email: string, allow: readonly string[] = []): boolean {
  const e = email.trim().toLowerCase();
  if (!e || !/(?:^|\.)example\.(?:com|net|org)$/.test(e.slice(e.lastIndexOf("@") + 1))) return false;
  return !allow.some((a) => {
    const x = a.trim().toLowerCase();
    return x.startsWith("@") ? e.endsWith(x) : x === e;
  });
}

/** Text that is plainly a stand-in, not a value: empty, templated, x'd out, or a word that says so. */
function placeholderValue(v: string): boolean {
  // A run of the alphabet or of digits in order (abcdefghij, 0123456789) is typed by hand, never random.
  if (sequentialRun(v)) return true;
  // The secret key in AWS's own documentation.
  if (/^wJalrXUtnFEMI\/K7MDENG\/bPxRfiCY/.test(v)) return true;
  // A template or a reference (<your-key>, ${KEY}, $(cmd), $KEY, {{key}}, %s, …), not a value; a `$` or `!` inside a password is one.
  if (/<[^<>]*>|\{\{|\$\{|\$\(|^\$[A-Za-z_]|%\(|%[sd]\b|…|\.\.\./.test(v)) return true;
  if (/^(.)\1*$/.test(v)) return true;
  // A path names where a secret is kept, not the secret.
  if (/^(?:~|\.{1,2})?\//.test(v)) return true;
  // A word inside it that says it isn't real: sk-test-not-real, stub_token_1.
  if (/(?:^|[-_.])(?:test|fake|dummy|example|placeholder|redacted|stub|sample|mock|invalid|not[-_]?real|sentinel|changeme|stand[-_]?in)(?:$|[-_.\d])/i.test(v)) return true;
  return /^(?:x{3,}|\*+|change[-_]?me|example|your[-_]|my[-_]|placeholder|test|dummy|fake|redacted|stub|sample|none|null|undefined|secret|password|token|not[-_]a[-_]|no[-_]|todo|replace|env[-_:]|process\.env)/i.test(v);
}

/** Whether text holds ten or more letters or digits in a row, each the next in order (abcdefghij, 56789:;<=>). */
function sequentialRun(v: string): boolean {
  let run = 1;
  for (let i = 1; i < v.length; i++) {
    const a = v.charCodeAt(i - 1);
    const b = v.charCodeAt(i);
    const alnum = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    run = b === a + 1 && alnum(a) && alnum(b) ? run + 1 : 1;
    if (run >= 10) return true;
  }
  return false;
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
const LOCKFILE = LOCKFILE_FILES;

const COMMITISH = /(?:\b(?:commits?|sha1?|rev|revision|refs?|head|merge[ds]?|cherry-pick(?:ed)?|revert(?:ed)?|tree|blob|parents?|hash|checkout|reset|since|until|git|object|oid|pinned?|tag)\b[^\n]{0,25}|[#@]|\/(?:commit|commits|tree|blob|compare|pull)\/|\.\.\.?)["':= ]*$/i;
const DIGESTISH = /(?:\b(?:sha-?256|sha256sum|sha2|digest|checksum|hash|integrity|sum|image|blob)\b[^\n]{0,25})["':= ]*$/i;

/** Names that say a value is a password or a key: any value of 8 or more characters that isn't a stand-in refuses. */
const PW_NAME = /passw(?:or)?d|passwd|secret|api[_-]?key|private[_-]?key|auth[_-]?key|credential/i;

/** Files where an unquoted value is a value: .env, YAML and shell. */
const CONFIG_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$|\.(?:ya?ml|sh|mk|toml|ini|cfg|conf)$|(?:^|\/)(?:Makefile|GNUmakefile|makefile)$/i;
/** Files where `KEY: value` is a value too. */
const YAML_FILE = /\.(?:ya?ml|conf|cfg)$/i;

/** Code, not a value: a call, a command substitution, a template, an arrow. */
const CODE_LIKE = /\w\(|\$\(|\$\{|->|=>|\.\w+\(|\w\[/;

/** A hex string that is plainly made up: a few repeated digits, or a run of the hex alphabet in order. */
function fakeHex(v: string): boolean {
  if (!/^[0-9a-f]+$/i.test(v)) return false;
  const l = v.toLowerCase();
  if (new Set(l).size <= 4) return true;
  return sequentialRun(l) || /^(?:0123456789abcdef)+$/.test(l) || /^(?:fedcba9876543210)+$/.test(l);
}

/**
 * What an assigned value is: "no" (code or a stand-in), "yes" (it looks secret), "warn" (any other literal).
 * A password-named quoted value (`password`, `secret`, a key name) refuses whatever it holds unless it is plainly a
 * stand-in (then it warns). Otherwise "it looks secret" means 12 or more characters with a digit and over 3.3 bits a
 * character. In a test file a fixture (low entropy, or capitals, digits and - _ only) warns at most, but a 32-hex or
 * longer vendor-style key under a key name still refuses unless it is plainly fake.
 */
function assignLevel(v: string, o: { quoted?: boolean; file?: string; name?: string } = {}): "no" | "warn" | "yes" {
  const pw = o.name !== undefined && PW_NAME.test(o.name);
  if (fakeHex(v) && v.length >= 16) return "warn";
  if (placeholderValue(v) || (o.quoted && pw && /^[A-Z][A-Z_ -]*$/.test(v))) return o.quoted ? "warn" : "no";
  if (!o.quoted && o.file && CONFIG_FILE.test(o.file)) {
    // A config file (.env, YAML, shell) holds values, not code: a password-named value is a literal unless it refers to another variable.
    // A reference ($VAR, ${…}, $(…)), a YAML anchor, alias or tag (&a, *ref, !secret) or a block or flow start isn't a value.
    if (/^[$*!&|>{[]|\$\{|\$\(|`/.test(v)) return "no";
    if (pw && v.length >= 8) return "yes";
  }
  if (!o.quoted) {
    if (CODE_LIKE.test(v)) return "no";
    if (/^[A-Za-z_]\w*(?:\??\.[A-Za-z_]\w*)+$/.test(v) || (/^[A-Za-z_][\w.?]*$/.test(v) && !/\d/.test(v))) return "no";
  }
  if (o.quoted && pw) return "yes";
  // Unquoted, a password-named value with a digit and a letter, or with a character a password has and code rarely does, is one.
  if (pw && ((/\d/.test(v) && /[A-Za-z]/.test(v)) || /[!?*+$|`]/.test(v))) return "yes";
  const secret = v.length >= 12 && /\d/.test(v) && /[A-Za-z]/.test(v) && entropy(v) >= 3.3;
  if (!secret) return "warn";
  const vendorHex = /^[0-9a-f]{32,}$/i.test(v);
  if (o.file && TEST_FILE.test(o.file) && !vendorHex && (entropy(v) < 3.8 || /^[A-Z][A-Z0-9_-]*$/.test(v) || /(?:^|[-_])(?:FIXTURE|VALUE)(?:$|[-_\d])/i.test(v))) return "warn";
  // A quoted value of hyphenated or underscored words is a name, not a key.
  if (o.quoted && /^[A-Za-z]+(?:[-_][A-Za-z0-9]+){2,}$/.test(v) && entropy(v) < 4) return "warn";
  return "yes";
}

/** A path part made of words: lower-case or Capitalised words, acronyms and short numbers, joined by - _ or nothing. */
const WORDY = /^(?:[A-Z]?[a-z]{2,}|[A-Z]{2,}(?![a-z])|[0-9]{1,4}|[-_.])+$/;

/**
 * Whether a letters-and-digits token is words in camelCase (aSmallControlGrowsToAMinimumOf44AroundItsCentre): cut
 * into words (a Capital and its lower-case letters, a run of capitals, a number), they average 3.5 characters or more
 * and a number is short. Random base64 changes case and kind every other character, so it is nowhere near.
 */
function camelCase(v: string): boolean {
  const words = v.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+/g) ?? [];
  if (words.length === 0 || v.length / words.length < 3.3) return false;
  // Words, not a token that happens to change case: at least two lower-to-Capital steps, every number short, every
  // word of 2 or more letters (a, A and I may stand alone, twice at most) and nearly all of them with a vowel.
  if ((v.match(/[a-z][A-Z]/g)?.length ?? 0) < 2) return false;
  let single = 0;
  let letterWords = 0;
  let vowelled = 0;
  for (const [i, w] of words.entries()) {
    if (/^[0-9]/.test(w)) {
      if (w.length > 4) return false;
      continue;
    }
    // A one-letter prefix (kCFStreamNetworkServiceType…, gDefaultTimeout, sSharedInstance, mViewModel) isn't a word.
    if (i === 0 && /^[kgsm]$/.test(w) && /^[A-Z]/.test(v.slice(1))) continue;
    if (w.length === 1) {
      if (!/^[aAI]$/.test(w) || ++single > 2) return false;
      continue;
    }
    letterWords++;
    if (/[aeiouy]/i.test(w)) vowelled++;
  }
  return letterWords >= 2 && vowelled / letterWords >= 0.8;
}

/**
 * Whether a token of one case and digits (a lower-case or capitals key such as 7f3k9x…) is random by its entropy
 * measured against what a random draw of that length from a 36-symbol alphabet gives (log2(36) minus about 45/length
 * bits, which a random token falls below about one time in 300), with the digits a random token has: spread through
 * it, in several runs.
 */
function randomSingleCase(v: string): boolean {
  if (v.length < 32 || !(/^[a-z0-9]+$/.test(v) || /^[A-Z0-9]+$/.test(v))) return false;
  const digits = v.match(/[0-9]/g)?.length ?? 0;
  const runs = v.match(/[0-9]+/g)?.length ?? 0;
  if (digits < Math.max(4, v.length * 0.12) || runs < 3) return false;
  return entropy(v) >= Math.log2(36) - 45 / v.length;
}

const BARE_HOST_WORDS = new Set(["localhost", "host", "hostname", "server", "example", "into", "to", "in", "access", "key", "keys", "config", "agent", "and", "or", "the", "a", "is", "for", "from", "with", "on", "setup", "tunnel", "tunnels", "connection", "command", "commands", "user", "name", "your", "my", "remote", "git"]);

const randomClass = new WeakMap<RegExpMatchArray, "no" | "warn" | "yes">();

/**
 * The long-random-string rule. A token of 32 or more base64/hex characters (with `/ _ -`) is judged as a whole, by
 * its entropy: hex that isn't 40 or 64 long has to have over 3 bits a character; a 40-hex string (a git object name)
 * or a 64-hex one (a SHA-256) is left alone only in a context that says what it is (a commit, a digest) and warns
 * anywhere else; anything else needs a digit and over 4.2 bits a character (a random 32-character base64 string has
 * about 4.6; long camelCase names and paths stay under 4). A token made of lower-case words and slashes with no digit
 * is a path. UUIDs, subresource-integrity hashes (sha512-…), data: URLs and lockfiles are left out.
 */
function randomLevel(m: RegExpMatchArray, text: string, ctx: ScanContext): "no" | "warn" | "yes" {
  const hit = randomClass.get(m);
  if (hit) return hit;
  const level = judgeRandom(m, text, ctx);
  randomClass.set(m, level);
  return level;
}

function judgeRandom(m: RegExpMatchArray, text: string, ctx: ScanContext): "no" | "warn" | "yes" {
  const v = m[0].replace(/=+$/, "");
  if (ctx.file && LOCKFILE.test(ctx.file)) return "no";
  // AWS's documentation key, and anything typed in order (the alphabet, 0123456789): made up, not random.
  if (/^wJalrXUtnFEMI\/K7MDENG\/bPxRfiCY/.test(v) || sequentialRun(v)) return "no";
  const before = text.slice(Math.max(0, (m.index ?? 0) - 40), m.index);
  if (/(?:sha(?:1|256|384|512)-|data:[\w/+.-]*;base64,)$/i.test(before) || /^sha(?:1|256|384|512)-/i.test(v)) return "no";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return "no";
  // A branch named by a tool: words, then a hex id (worktree-agent-3f9a…, dependabot-…): worth a look, not a key.
  if (/^(?:[a-z]+-){1,4}[0-9a-f]{8,40}$/.test(v)) return "warn";
  if (/^[0-9a-f]+$/i.test(v)) {
    if (v.length === 40 || v.length === 64) {
      if (entropy(v) <= 3) return "no";
      return (v.length === 40 ? COMMITISH.test(before) : DIGESTISH.test(before)) ? "no" : "warn";
    }
    return entropy(v) <= 3 ? "no" : "yes";
  }
  if (!/[0-9]/.test(v) || !/[a-z]/i.test(v)) return "no";
  // Words run together (a camelCase name such as aSmallControlGrowsToAMinimumOf44Around): not random.
  if (v.length <= 120 && /^[A-Za-z0-9]+$/.test(v) && camelCase(v)) return "no";
  // A real path or URL context: an absolute path (it starts with a slash and has several), or the part of a URL
  // after a scheme://host. Its parts are judged one by one: a long high-entropy part is a token in a path (a webhook
  // URL's last part); short or word-like parts are folders and files (a temp folder with a random name in it).
  const slashes = v.split("/").length - 1;
  // Where the system puts random names itself: macOS temp folders, the Nix store, /tmp.
  if (/^(?:\/private)?\/var\/folders\/|^\/nix\/store\/|^\/tmp\//.test(v)) return "no";
  const urlContext = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*$/i.test(before);
  if ((v.startsWith("/") && slashes >= 2) || (urlContext && slashes >= 1)) {
    const parts = v.split("/").filter(Boolean);
    let level: "no" | "warn" | "yes" = "no";
    parts.forEach((seg, i) => {
      if (seg.length < 20) return;
      // A UUID (a run's or a cache's folder) and a bundler's hashed file (index-Dk3Lq9Zx.js) are names the tools make.
      if (UUID_SEG.test(seg) || HASHED_ASSET.test(seg)) return;
      // A commit or a digest in a URL's path (…/commit/<sha>, …/blobs/sha256/<hex>) is what it says; any other hex warns.
      if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(seg)) {
        if (!/^(?:commits?|tree|blob|blobs|raw|archive|compare|pull|objects|sha256|sha1|manifests|digest)$/i.test(parts[i - 1] ?? "")) level = level === "yes" ? "yes" : "warn";
      } else if (seg.length <= 120 && WORDY.test(seg)) {
        // A slug (feedback-loops-part-3, how-we-migrated-postgres-in-2024): words, not a token.
      } else if ((/[0-9]/.test(seg) && entropy(seg) > 3.8) || entropy(seg) > 4.1) level = "yes";
    });
    return level;
  }
  // A relative path (src/runner/ship-rules): at least two slashes and every part made of words (Task2Stuff,
  // TaskCardViewModel, ship-rules): a random token cut by slashes has parts like "kQ3b9Zx", which are not.
  if (slashes >= 2 && v.split("/").every((seg) => seg.length <= 40 && WORDY.test(seg))) return "no";
  return entropy(v) <= 4.2 && !randomSingleCase(v) ? "no" : "yes";
}

/** Names that say what they hold (the assignment rules check a name with these, not a pattern that searches the line). */
const SECRET_NAME = /api[_-]?key|secret|token|passw(?:or)?d|passwd/i;
const SECRET_NAME_UNQUOTED = /api[_-]?key|secret|token|passw(?:or)?d|passwd|credential|private[_-]?key|auth[_-]?key/i;

const MADE_UP_HOSTS = new Set(["kiln", "atlas", "orchard", "nas", "db", "printer", "example", "host", "hostname", "server", "myhost", "mypc", "router", "foo", "bar", "baz", "test", "dev", "app", "my-host", "my-nas", "my-server"]);

const UUID_SEG = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]+)?$/i;
const HASHED_ASSET = /^[A-Za-z0-9_.-]+[-.][A-Za-z0-9_-]{8}\.(?:js|mjs|cjs|css|map|woff2?|ttf|otf|png|jpe?g|svg|webp|gif|ico|json|html|wasm|txt)$/;

/** An unquoted value without the closing brackets of the code around it (`f(token=…)`). */
const unquotedValue = (v: string) => v.replace(/[)\]}`]+$/, "");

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
  { name: "a tailnet host name", re: /(?<![A-Za-z0-9.-])[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net\b/gi, show: () => "….ts" + ".net" },
  { name: "a tailnet address", re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, show: () => "100.…" },
  {
    name: "a private host name",
    // kiln.local, nas.lan, db.internal, printer.home.arpa; not .env.local or settings.local.json (a file's name).
    re: /(?<![\w.-])[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:local|lan|internal|localdomain|home\.arpa)(?![\w-]|\.[a-z0-9])/g,
    show: (v) => `….${v.split(".").slice(v.endsWith(".home.arpa") ? -2 : -1).join(".")}`,
    // A code expression (this.internal, options.local) is followed by a call, an index or an operator.
    skip: (m, text) => /^(?:this|self|options|opts|config|cfg|ctx|state|props|args|env|process|module|exports|window|it|o|x|r|s|e|t|p|c)\./i.test(m[0]) || /^\s*[([=!]/.test(text.slice((m.index ?? 0) + m[0].length)),
    // The names every example uses (kiln.local, nas.lan, db.internal) are no one's machine: they only warn.
    warn: (m) => MADE_UP_HOSTS.has(m[0].split(".")[0].toLowerCase()),
  },
  {
    name: "an IP address",
    re: new RegExp(`(?<![\\w.])${OCTET}(?:\\.${OCTET}){3}(?![\\w]|\\.\\d)`, "g"),
    show: (v) => `${v.split(".")[0]}.….…`,
    skip: (m) => harmlessIp(m[0]),
  },
  { name: "a Gmail address", re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@gmail\.com\b/gi, show: () => "…@gmail" + ".com", skip: (m, _t, ctx) => emailAllowed(m[0], ctx.allowEmails) },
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
    // api_key = "…", "token": "…", password: '…' (a quoted value of 8 or more characters, no spaces). The name is any
    // word and the skip checks it for a keyword: one pass over the line, never a search back through it.
    re: /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]+)["']?\s*[:=]\s*["']([^"'\s]{8,})["']/g,
    show: (v) => `${v.replace(/["']?\s*[:=]\s*["'][^"']*["']$/, "")} = "…"`,
    skip: (m, _t, ctx) => !SECRET_NAME.test(m[1]) || assignLevel(m[2], { quoted: true, file: ctx.file, name: m[1] }) === "no",
    warn: (m, _t, ctx) => assignLevel(m[2], { quoted: true, file: ctx.file, name: m[1] }) === "warn",
  },
  {
    name: "an unquoted secret in an assignment",
    // TOKEN=3f9a…, export API_KEY=…, a .env-style line (an `=` only: `token: string` is code, not a value).
    // `KEY: value` counts in YAML files only (m[2] is the separator: = , := or :).
    re: /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]+)[ \t]*(:?=|:(?=[ \t]))[ \t]*([^\s"',;<>&]{8,})/g,
    show: (v) => `${v.replace(/\s*:?[=:][\s\S]*$/, "")}=…`,
    // Code (a name, a property path, a call, an expression, an env lookup) and stand-ins aren't values; a value that
    // looks secret refuses; any other literal of 8 or more characters only warns.
    skip: (m, _t, ctx) => !SECRET_NAME_UNQUOTED.test(m[1]) || (m[2] === ":" && !(ctx.file && YAML_FILE.test(ctx.file))) || unquotedValue(m[3]).length < 8 || assignLevel(unquotedValue(m[3]), { file: ctx.file, name: m[1] }) === "no",
    warn: (m, _t, ctx) => assignLevel(unquotedValue(m[3]), { file: ctx.file, name: m[1] }) === "warn",
  },
  {
    name: "an authorization header value",
    re: /\b(?:Bearer\s+|Authorization["']?\s*[:=]\s*["']?(?:Basic|Token)\s+)([A-Za-z0-9._~+/=-]{16,})/g,
    show: (v) => `${v.split(/\s+/).slice(0, -1).join(" ")} …`,
    skip: (m) => placeholderValue(m[1]) || (!/\d/.test(m[1]) && entropy(m[1]) <= 3.5),
  },
  {
    name: "a phone number",
    re: /(?<![\w.+-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-])|(?<![\w.+-])\+\d{1,3}[ .-]\d{1,4}[ .-]\d{3,4}[ .-]\d{3,4}(?![\w-])/g,
    show: () => "a phone number",
    // 555-01xx numbers are the ones made for fiction; a run of one digit is a stand-in.
    skip: (m) => /\b555[ .-]?01\d\d\b/.test(m[0]) || /^\D*(\d)(?:\D*\1)*\D*$/.test(m[0]),
    warn: true,
  },
  {
    name: "a street address",
    re: /\b\d{1,5}\s+(?:(?:[NS][EW]?|[EW])\.?\s+)?(?:[A-Z][a-z]+\.?\s+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Terrace|Highway|Hwy)\b\.?/g,
    show: () => "a street address",
    warn: true,
  },
  {
    name: "a home folder path (/home, C:\\Users)",
    re: /(?:\/home\/([A-Za-z_][A-Za-z0-9._-]*)\/|[A-Za-z]:\\Users\\([A-Za-z0-9._-]+)\\)/g,
    show: () => "/home/…/",
    skip: (m) => {
      const n = (m[1] ?? m[2]).toLowerCase();
      return PLACEHOLDER_HOMES.has(n) || ["vscode", "node", "ubuntu", "git", "app", "ec2-user", "circleci", "build", "deploy"].includes(n);
    },
    warn: true,
  },
  {
    name: "a path in a personal folder (~/Documents, ~/.ssh…)",
    // Not every ~/ (an app's own ~/.name folder is everywhere): the folders that are his own files or keys.
    re: /(?<![\w.~/$-])~\/(?:\.(?:ssh|aws|gnupg|kube|docker|netrc|npmrc|pgpass)|Documents|Desktop|Downloads|Pictures|Photos|Movies|Music|Library|Dropbox|Sync|iCloud|OneDrive)(?![\w-])[A-Za-z0-9._/-]*/g,
    show: () => "~/…",
    warn: true,
  },
  {
    name: "an IPv6 address",
    re: /(?<![\w:.])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){1,6}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,5})?|::(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})(?![\w:])/gi,
    show: (v) => `${v.split(":")[0] || "::"}:…`,
    // Loopback, link-local, documentation (2001:db8::/32) and multicast name no one's machine; "::" alone isn't one.
    skip: (m) => /^(?:::1?$|fe[89ab][0-9a-f]?:|2001:0?db8:|ff[0-9a-f]{2}:)/i.test(m[0]) || m[0] === "::",
    warn: true,
  },
  {
    name: "a bare host name",
    // ssh attic, https://nas/share, \\nas\share: a name with no dot that only his network resolves.
    // The ssh branch takes the words after it (at most 12), and the skip below picks the host out: no nested repeats, so it is linear.
    re: /\b(?:ssh|mosh)(?:[ \t]+[^\s|;&]+){1,12}|(?<![\w.-])https?:\/\/([a-z][a-z0-9-]{1,30})(?=[:/?#\s'")]|$)|\\\\([A-Za-z][A-Za-z0-9-]{1,30})\\/g,
    show: () => "a bare host name",
    skip: (m) => {
      let h = (m[1] ?? m[2] ?? "").toLowerCase();
      if (!m[1] && !m[2]) {
        const words = m[0].split(/\s+/).slice(1);
        const ARG = new Set(["-p", "-i", "-l", "-o", "-F", "-J", "-L", "-R", "-D", "-b", "-c", "-E", "-e", "-I", "-m", "-O", "-Q", "-S", "-W", "-w"]);
        let i = 0;
        while (i < words.length && words[i].startsWith("-")) i += ARG.has(words[i]) ? 2 : 1;
        h = (words[i] ?? "").replace(/^[^@]*@/, "").toLowerCase();
        if (!/^[a-z][a-z0-9-]{1,30}$/.test(h)) return true;
      }
      return BARE_HOST_WORDS.has(h);
    },
    warn: true,
  },
  {
    name: "a long random-looking string",
    re: /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/=_-])/g,
    show: () => "a long random-looking string",
    skip: (m, t, c) => randomLevel(m, t, c) === "no",
    warn: (m, t, c) => randomLevel(m, t, c) === "warn",
  },
];

const masked = (r: Rule, v: string) => `${r.show(v)} (${v.length} characters)`;
const isWarn = (r: Rule, m: RegExpMatchArray, text: string, ctx: ScanContext) => (typeof r.warn === "function" ? r.warn(m, text, ctx) : r.warn === true);

/** The rules' hits in one line of text; a span one rule already hit isn't counted again by a later one. */
export function scanLine(text: string, where: string, ctx: ScanContext = {}): Hit[] {
  // His own passages are read in the whole text (words, not patterns, so length costs only a pass), never quoted.
  const his = ctx.owner && !ctx.onlyRules ? ownerHits(text, where, ctx.owner) : [];
  if (text.length <= MAX_LINE) return [...his, ...scanWindow(text, where, ctx)];
  // A very long line (a minified file, a base64 blob) is read in overlapping windows, so no pattern ever works on
  // more than MAX_LINE characters at a time.
  const seen = new Set<string>();
  const hits: Hit[] = [...his];
  for (let i = 0; i < text.length; i += MAX_LINE - 512) {
    for (const h of scanWindow(text.slice(i, i + MAX_LINE), where, ctx)) {
      // A refusal is one per rule (it refuses either way); a warning is one per value, so no value is left out of what he confirms.
      const key = h.warn ? `${h.rule}|w|${h.digest}` : `${h.rule}|`;
      if (!seen.has(key)) (seen.add(key), hits.push(h));
    }
    if (i + MAX_LINE >= text.length) break;
  }
  return hits;
}

/** The longest stretch of text a pattern is run on at once. */
export const MAX_LINE = 20_000;
/** Warnings kept from one window: past this he is warned anyway, and listing more only costs. Refusals are never capped. */
const MAX_WINDOW_WARNS = 500;

/** Throws when the context's deadline has passed (the caller fails closed). */
export function overDeadline(ctx: ScanContext): void {
  if (ctx.deadline !== undefined && Date.now() > ctx.deadline) throw new Error("reading it took longer than its time limit");
}

function scanWindow(text: string, where: string, ctx: ScanContext): Hit[] {
  overDeadline(ctx);
  const hits: Hit[] = [];
  // Which characters a hit already holds (a bitmap, so the check is as long as the match, not as the hit list).
  const taken = new Uint8Array(text.length);
  let warnCount = 0;
  let dropped = 0;
  const droppedHash = createHash("sha256");
  const testFile = ctx.file !== undefined && TEST_FILE.test(ctx.file);
  for (const r of RULES) {
    if (ctx.onlyRules && !ctx.onlyRules.has(r.name)) continue;
    for (const m of text.matchAll(r.re)) {
      const at = m.index ?? 0;
      const end = at + m[0].length;
      let overlap = false;
      for (let k = at; k < end; k++) {
        if (taken[k]) {
          overlap = true;
          break;
        }
      }
      if (overlap) continue;
      if (r.skip?.(m, text, ctx)) continue;
      // In a test file what a rule finds is a fixture until proven otherwise: only a key by its own shape, a private
      // key and an assigned value that looks random (the assignment rules judge fixtures themselves) still refuse.
      const warn = isWarn(r, m, text, ctx) || (testFile && !HARD_IN_TESTS.has(r.name));
      if (warn && warnCount >= MAX_WINDOW_WARNS) {
        dropped++;
        droppedHash.update(m[0]);
        continue;
      }
      taken.fill(1, at, end);
      const hit: Hit = { where, rule: r.name, masked: masked(r, m[0]) };
      if (warn) {
        warnCount++;
        hit.warn = true;
        hit.digest = createHash("sha256").update(m[0]).digest("hex").slice(0, 16);
        if (ctx.file) hit.file = ctx.file;
      }
      hits.push(hit);
    }
  }
  // Past the cap the warnings aren't listed one by one, but they aren't skipped: one item says how many, and he confirms it.
  if (dropped) hits.push({ where, rule: "more warnings than are listed", masked: `${dropped} more warnings not listed`, warn: true, digest: droppedHash.digest("hex").slice(0, 16), ...(ctx.file ? { file: ctx.file } : {}) });
  return hits;
}

/** The windows `scrub` works in: a text over MAX_LINE is cut at a non-token character near the end of each window. */
function* windows(text: string): Generator<string> {
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + MAX_LINE);
    if (end < text.length) {
      for (let k = end; k > end - 512 && k > i; k--) {
        if (!/[A-Za-z0-9+/_=-]/.test(text[k - 1])) {
          end = k;
          break;
        }
      }
    }
    yield text.slice(i, end);
    i = end;
  }
}

/** Text with every hit masked the way a note shows it (a step's output is kept like this). Read in windows, so it is linear. */
export function scrub(text: string, ctx: ScanContext = {}): string {
  if (text.length <= MAX_LINE) return scrubWindow(text, ctx);
  const out: string[] = [];
  for (const w of windows(text)) out.push(scrubWindow(w, ctx));
  return out.join("");
}

function scrubWindow(text: string, ctx: ScanContext): string {
  let out = text;
  // Rules that only warn (they may well be harmless) are left alone in output: Ship asks about them, nothing is hidden.
  for (const r of RULES.filter((x) => !x.warn || typeof x.warn === "function")) {
    out = out.replace(r.re, (...a) => {
      const groups = a.slice(0, -2) as string[];
      const m = Object.assign([...groups], { index: a.at(-2) as number, input: a.at(-1) as string }) as unknown as RegExpMatchArray;
      // A span an earlier rule masked is in brackets already.
      if (/^\[[^\]]*\]$/.test(m[0])) return m[0];
      const full = a.at(-1) as string;
      return r.skip?.(m, full, ctx) || isWarn(r, m, full, ctx) ? m[0] : `[${masked(r, m[0])}]`;
    });
  }
  return out;
}

const unquote = (t: string) => t.replace(/^["']|["']$/g, "");

/** File names that usually hold a secret: .env and .env.*, certificates and keys, ssh private keys. Always a warning. */
const SENSITIVE_NAME = /^(?:\.env(?:\..*)?|.*\.(?:pem|p12|pfx|key)|id_(?:rsa|dsa|ecdsa|ed25519)(?:[-_.].*)?)$/i;

/** Whether a file's path names a file that usually holds a secret (its last part: .env, a *.pem, id_ed25519…). */
export function sensitiveName(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return SENSITIVE_NAME.test(base) && !/\.pub$/i.test(base);
}

/**
 * The hits in a file's path, by the same rules as text, and a warning when its name is one that usually holds a
 * secret. A hit in the path never quotes it (the path itself may be the secret).
 */
export function scanPath(path: string, at = "", ctx: ScanContext = {}): Hit[] {
  const prefix = at ? `${at} ` : "";
  const hits: Hit[] = scanLine(path, `${prefix}the name of a file`, { ...ctx, file: undefined }).map((h) => (h.warn ? { ...h, file: path } : h));
  if (sensitiveName(path)) hits.push({ where: `${prefix}${path}`, rule: "a file name that usually holds a secret (.env, a key or certificate)", masked: "the file's name", warn: true, file: path });
  return hits;
}

/**
 * The hits in a ref's name (a branch or tag), by the same rules as text; a warning names the ref (`ref refs/heads/x`)
 * as its file. A ref name is one a tool or he chose: only a known key shape in it (a prefix like sk-ant-, ghp_, AKIA,
 * a private key) refuses; anything else the rules find (a hex id, a host name, a phone number) warns.
 */
export function scanRefName(ref: string): Hit[] {
  return scanLine(ref, "a ref name").map((h) => (h.warn || !KEY_SHAPES.has(h.rule) ? { ...h, warn: true as const, file: `ref ${ref}` } : h));
}

/** The rules whose match is a key by its own shape: these refuse wherever they are. */
const KEY_SHAPES = new Set(["an Anthropic API key", "an OpenAI API key", "a GitHub token", "an AWS access key", "a Slack token", "a Stripe live key", "a Google API key", "a private key"]);
/** What still refuses in a test file: the key shapes, the assignments (which tell a fixture from a value themselves) and his own details (a real home path, tailnet host or address, email, bearer token, a random key): a fixture is where one gets pasted. */
const HARD_IN_TESTS = new Set([...KEY_SHAPES, "a secret in an assignment", "an unquoted secret in an assignment", "a home folder path", "a tailnet host name", "a tailnet address", "a Gmail address", "an email address", "an authorization header value", "a long random-looking string"]);

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/** Whether a line of a diff is bytes of a binary file: a NUL, or many control or replacement characters (colour codes aren't). */
function looksBinary(t: string): boolean {
  if (t.length < 16) return false;
  if (t.includes("\0")) return true;
  const plain = t.includes("\x1b") ? t.replace(ANSI, "") : t;
  let bad = 0;
  const n = Math.min(plain.length, 4000);
  for (let i = 0; i < n; i++) {
    const c = plain.charCodeAt(i);
    if (c === 0xfffd || (c < 32 && c !== 9 && c !== 13)) bad++;
  }
  return bad >= 4 && bad * 10 >= n;
}

/** The rules about him that are worth reading wherever text turns up, even among bytes: his own details and a random key. */
const PERSONAL_OR_RANDOM = new Set(["a home folder path", "a home folder path (/home, C:\\Users)", "a tailnet host name", "a tailnet address", "a Gmail address", "an email address", "a long random-looking string"]);

/**
 * Bytes of a binary file: random bytes look like addresses and keys by chance, so only what is really text is read.
 * A run of 16 or more printable characters (random bytes make one about once in ten million positions) is read by
 * the rules about his own details (home path, tailnet host and address, email) and for a random key; a run of 120 or
 * more that is mostly letters and spaces (an XMP block, a comment, an EXIF string) by all the rules; and the whole
 * line for key shapes (a known prefix doesn't come up by chance).
 */
function scanBinary(t: string, where: string, ctx: ScanContext): Hit[] {
  const hits = scanLine(t, where, { ...ctx, onlyRules: KEY_SHAPES });
  for (const m of t.matchAll(/[\x20-\x7e\t]{16,}/g)) {
    const run = m[0];
    if (run.length >= 120 && (run.match(/[A-Za-z ]/g)?.length ?? 0) / run.length >= 0.7) hits.push(...scanLine(run, where, ctx));
    else hits.push(...scanLine(run, where, { ...ctx, onlyRules: PERSONAL_OR_RANDOM }));
  }
  return hits;
}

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
  /** Added lines since the last PUBLIC KEY marker (in one file): a refusal near one says public keys are refused too. */
  let sinceMarker = Infinity;
  /** Prefix columns: 1 for a plain diff, one per parent for a merge's. */
  let cols = 1;
  const hunk = (l: string) => l.match(/^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? @{2,}/);
  const pathsDone = new Set<string>();
  /** A path that itself holds a secret is never put in a place (`where`) a note shows. */
  const flagged = new Set<string>();
  const scanName = (p: string) => {
    if (!p || p === "/dev/null" || pathsDone.has(p)) return;
    pathsDone.add(p);
    const found = scanPath(p, at, ctx);
    if (found.some((h) => !h.warn)) flagged.add(p);
    hits.push(...found);
  };
  let n = 0;
  // His passages are read here, over each run of added lines together (a wrapped sentence is one), and on the whole
  // line even when it reads as bytes; the other rules read each line as before.
  const owner = ctx.owner;
  const rest: ScanContext = { ...ctx, owner: undefined };
  let tail: string[] = [];
  for (const l of diff.split("\n")) {
    if ((++n & 255) === 0) overDeadline(ctx);
    if (l.startsWith("diff --git ") || l.startsWith("diff --cc ") || l.startsWith("diff --combined ")) {
      tail = [];
      header = true;
      sinceMarker = Infinity;
      // An empty or binary file has no +++ line; its name is on this one ("a/x b/x", or just the path in a merge's).
      const g = l.match(/^diff --git a\/(.+) b\/\1$/);
      scanName(g ? g[1] : l.startsWith("diff --git ") ? "" : unquote(l.replace(/^diff --(?:cc|combined) /, "")));
      continue;
    }
    if (header) {
      if (l.startsWith("+++ ")) {
        file = unquote(l.slice(4)).replace(/^b\//, "");
        scanName(file);
      }
      const h = hunk(l);
      if (h) {
        sinceMarker = Infinity;
        header = false;
        cols = h[1].length - 1;
        line = Number(h[2]);
      }
      continue;
    }
    const h = hunk(l);
    if (h) {
      sinceMarker = Infinity;
      tail = [];
      cols = h[1].length - 1;
      line = Number(h[2]);
      continue;
    }
    const mark = l.slice(0, cols);
    // Only a run of added lines is read together.
    if (!(mark.length === cols && !/[^ +-]/.test(mark) && !mark.includes("-") && mark.includes("+"))) tail = [];
    if (mark.length < cols || /[^ +-]/.test(mark) || mark.includes("-")) continue;
    if (mark.includes("+")) {
      const body = l.slice(cols);
      if (body.includes("PUBLIC KEY")) sinceMarker = 0;
      const where = `${prefix}${flagged.has(file) ? "a file with a flagged name" : file}:${line}`;
      const found = looksBinary(body) ? scanBinary(body, where, { ...rest, file }) : scanLine(body, where, { ...rest, file });
      if (owner) {
        const w = words(body);
        if (holdsPassage(w, owner) || holdsPassage([...tail, ...w], owner)) found.unshift({ where, rule: OWNER_RULE, masked: "not shown" });
        tail = [...tail, ...w].slice(-(RUN_WORDS - 1));
      }
      // A random value in or beside a public key block is refused like any other: say so, so it isn't a puzzle.
      if (sinceMarker <= 12) for (const h of found) if (!h.warn && h.rule === "a long random-looking string") h.masked += "; public keys are refused too: split or generate test keys at run time";
      sinceMarker++;
      hits.push(...found);
    }
    line++;
  }
  return hits;
}
