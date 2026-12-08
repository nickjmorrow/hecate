// The CPU-bound part of the ship scan: reading a `git log -p` listing with the patterns (ship-rules.ts). It is a
// plain function of text so the hub can run it in a worker thread (ship-scan-worker.ts) and keep answering requests
// while a big diff is read, and the runner can run it inline.
import { emailAllowed, emailWarns, overDeadline, scanDiff, scanLine, scanRefName, type Hit, type ScanContext } from "./ship-rules.ts";

/** The hits in one identity (a name and an address); `key` is what a warning calls its file. */
export function identityHits(who: string, name: string, email: string, where: string, key: string, ctx: ScanContext): Hit[] {
  const hits = scanLine(name, where, { ...ctx, file: key });
  if (!emailAllowed(email, ctx.allowEmails)) hits.push({ where, rule: `${who} email that isn't a GitHub noreply address or one allowed in the recipe`, masked: `…@… (${email.length} characters)` });
  // example.com, .net and .org pass for tests; a real push warns, as they aren't his GitHub noreply address either.
  else if (emailWarns(email, ctx.allowEmails)) hits.push({ where, rule: `${who} email on an example domain, not a GitHub noreply address`, masked: `…@… (${email.length} characters)`, warn: true, file: key });
  return hits;
}

export interface Analysis {
  hits: Hit[];
  commits: number;
  covered: string[];
}

/** Every commit in a log listing cut by `COMMIT` and `SEP` (fields: sha, short sha, author, committer, message, then the diff). */
export function analyzeLog(out: string, COMMIT: string, SEP: string, ctx: ScanContext): Analysis {
  const hits: Hit[] = [];
  const covered: string[] = [];
  let commits = 0;
  for (const c of out.split(COMMIT).slice(1)) {
    overDeadline(ctx);
    const parts = c.split(SEP);
    const [full, sha, an, ae, cn, ce, body] = parts;
    const diff = parts.slice(7).join(SEP);
    commits++;
    covered.push(full);
    hits.push(...identityHits("an author", an ?? "", ae ?? "", `the author of commit ${sha}`, "commit author", ctx));
    hits.push(...identityHits("a committer", cn ?? "", ce ?? "", `the committer of commit ${sha}`, "commit committer", ctx));
    for (const l of (body ?? "").split("\n")) hits.push(...scanLine(l, `the message of commit ${sha}`, { ...ctx, file: "commit message" }));
    hits.push(...scanDiff(diff ?? "", `commit ${sha}`, ctx));
  }
  return { hits, commits, covered };
}

/** What the commit listing doesn't hold: the ref names that would go, and the annotated tags' own tagger and message. */
export interface RefsInput {
  /** Ref names (refs/heads/x…). */
  refs: string[];
  /** The tag listing cut by `COMMIT` and `SEP`: object, type, short name, tagger name, tagger email, contents. */
  tags: string;
  /** What the remote already has. */
  have: string[];
}

/** The hits in ref names and annotated tags (and the tag objects the scan covered). Run in the worker like the listing. */
export function analyzeRefs(input: RefsInput, COMMIT: string, SEP: string, ctx: ScanContext): { hits: Hit[]; covered: string[] } {
  const hits: Hit[] = [];
  const covered: string[] = [];
  for (const ref of input.refs) {
    overDeadline(ctx);
    hits.push(...scanRefName(ref).map((h) => ({ ...h, where: `a ref name (${ref.split("/").slice(0, 2).join("/")}/…)` })));
  }
  const haveSet = new Set(input.have);
  for (const t of input.tags.split(COMMIT).slice(1)) {
    overDeadline(ctx);
    const [obj, type, name, tn, te, ...rest] = t.split(SEP);
    if (type !== "tag" || haveSet.has(obj)) continue;
    covered.push(obj);
    hits.push(...identityHits("a tagger", tn ?? "", te ?? "", `the tagger of tag ${name}`, "tag tagger", ctx));
    for (const l of rest.join(SEP).split("\n")) hits.push(...scanLine(l, `the message of tag ${name}`, { ...ctx, file: "tag message" }));
  }
  return { hits, covered };
}

/** The whole analysis: the listing, then refs and tags when given. */
export function analyzeAll(out: string, COMMIT: string, SEP: string, ctx: ScanContext, refs?: RefsInput): Analysis {
  const a = analyzeLog(out, COMMIT, SEP, ctx);
  if (refs) {
    const r = analyzeRefs(refs, COMMIT, SEP, ctx);
    a.hits.push(...r.hits);
    a.covered.push(...r.covered);
  }
  return a;
}
