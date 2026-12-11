// Time to first text, on the stand-in model: from the hub taking his message to the first agent text a client can
// show. A real runner and hub (in this process, on throwaway folders) run a worker turn whose reply the stand-in
// streams like a real model (400 ms to the first token, then 60 tokens a second, a 304-token reply: STUB:long).
//
// Two clients watch each run:
//   stored: an old client (no ?live=): it re-reads the conversation on each poke and sees the reply once the stored
//           `assistant_text` event lands (the only path before live replies);
//   live:   a client with ?live=<project>: the first `event: live` frame holding text.
// Both also time the whole reply (stored row; last live text).
//
// Usage: node --import ./test/preload.ts bench/ttft-bench.ts [--runs 10] [--src <checkout>]
//   --src: the checkout whose hub and runner run (default this one), e.g. a checkout of the commit before live
//   replies, to measure "before" with the same paced stand-in. The stand-in is always this checkout's.
// test/preload.ts points HOME and HECATE_HOME at a throwaway folder: nothing of his is read or written. No port is fixed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REAL_PACE, paceFromEnv, startFakeModel } from "../src/stub/fake-model.ts";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1] ?? "");
const RUNS = Number(args.get("runs") ?? 10);
const SRC = resolve(args.get("src") ?? join(import.meta.dirname, ".."));

const helpers = await import(join(SRC, "test", "helpers.ts"));
const runnerMain = await import(join(SRC, "src", "runner", "main.ts"));
const { RULES } = await import(join(SRC, "src", "shared", "models.ts"));

const scratch = mkdtempSync(join(tmpdir(), "hecate-ttft-"));
const pace = paceFromEnv(process.env, REAL_PACE);
const model = await startFakeModel(0, { pace });
const h = await helpers.startHub({ projectsDir: join(scratch, "projects") });
const configDir = join(scratch, "claude");
mkdirSync(configDir, { recursive: true });
const runner = runnerMain.startRunner({
  hubUrl: h.url,
  token: helpers.RUNNER,
  env: runnerMain.sessionEnv({ apiKey: "stub-no-key", baseUrl: model.url, configDir }),
  verifierModel: "claude-sonnet-5-5",
  hubPort: Number(new URL(h.url).port),
  pollMs: 200,
  orchestrator: { token: helpers.ORCH },
  classifiers: [RULES],
  log: () => {},
});

/** An event-stream client that notes when each frame arrives. */
async function watch(query: string) {
  const ac = new AbortController();
  const res = await fetch(`${h.url}/v1/stream${query}`, { headers: { authorization: `Bearer ${helpers.APP}` }, signal: ac.signal });
  const frames: { at: number; event: string; data: any }[] = [];
  let buf = "";
  void (async () => {
    try {
      for await (const chunk of res.body!) {
        buf += Buffer.from(chunk as Uint8Array).toString("utf8");
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (data !== undefined) frames.push({ at: performance.now(), event: /^event: (.+)$/m.exec(block)?.[1] ?? "message", data: JSON.parse(data) });
        }
      }
    } catch {}
  })();
  return { frames, close: () => ac.abort() };
}

const until = async <T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 120_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

const rows: { stored: number; live: number | null; storedWhole: number; liveWhole: number | null }[] = [];
try {
  for (let run = 0; run < RUNS; run++) {
    const id = `ttft-${run}`;
    const dir = join(scratch, "projects", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "DRAFT.md"), "old draft\n");
    await h.app("PUT", `/v1/projects/${id}`, { name: `Bench ${run}`, path: dir });
    const old = await watch("");
    const fresh = await watch(`?live=${id}`);
    await new Promise((r) => setTimeout(r, 100));
    // The old client's view: on each poke it reads the conversation again, as the app does.
    let storedAt: number | null = null;
    let storedWholeAt: number | null = null;
    let reading = false;
    let seen = 0;
    const poll = setInterval(async () => {
      if (reading || old.frames.length === seen) return;
      seen = old.frames.length;
      reading = true;
      try {
        const events = (await h.app("GET", `/v1/projects/${id}/events?latest=100`)).body as any[];
        const texts = events.filter((e) => e.kind === "assistant_text" && e.data.role === "worker");
        if (texts.length && storedAt === null) storedAt = performance.now();
        if (texts.some((e) => e.data.text.length > 1000) && storedWholeAt === null) storedWholeAt = performance.now();
      } finally {
        reading = false;
      }
    }, 2);
    const t0 = performance.now();
    await h.app("POST", `/v1/projects/${id}/tasks`, { brief: `Write a greeting file. STUB:long Target: ${dir}` });
    await until(() => storedWholeAt !== null);
    clearInterval(poll);
    const liveText = fresh.frames.filter((f) => f.event === "live" && f.data.ops?.some((o: any) => o.op === "text"));
    rows.push({
      stored: storedAt! - t0,
      live: liveText.length ? liveText[0].at - t0 : null,
      storedWhole: storedWholeAt! - t0,
      liveWhole: liveText.length ? liveText.at(-1)!.at - t0 : null,
    });
    old.close();
    fresh.close();
    // Let the turn finish (verifier and all) before the next one starts.
    await until(async () => ((await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === id)?.state === "done" ? true : null), 120_000).catch(() => {});
    process.stderr.write(`run ${run + 1}/${RUNS}: stored ${rows.at(-1)!.stored.toFixed(0)} ms, live ${rows.at(-1)!.live?.toFixed(0) ?? "none"} ms\n`);
  }
} finally {
  await runner.stop();
  await h.stop();
  model.server.close();
  rmSync(scratch, { recursive: true, force: true });
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const line = (name: string, xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? `| ${name} | ${pct(v, 50).toFixed(0)} | ${pct(v, 95).toFixed(0)} | ${v.length} |` : `| ${name} | none | none | 0 |`;
};
console.log(`Checkout: ${SRC}; stand-in pace ${pace.ttftMs} ms to the first token, ${pace.tokPerS} tokens/s; ${RUNS} runs\n`);
console.log("| From his message to | p50 ms | p95 ms | runs |\n|---|---:|---:|---:|");
console.log(line("first text, stored path (old client)", rows.map((r) => r.stored)));
console.log(line("first text, live frame (?live=)", rows.map((r) => r.live)));
console.log(line("whole reply, stored row", rows.map((r) => r.storedWhole)));
console.log(line("whole reply, last live frame", rows.map((r) => r.liveWhole)));
process.exit(0);
