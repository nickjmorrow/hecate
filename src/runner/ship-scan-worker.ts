// Worker thread: reads one commit listing, the ref names and the tags with the ship patterns and sends back the
// hits (see ship-analyze.ts).
import { parentPort, workerData } from "node:worker_threads";
import { analyzeAll, type RefsInput } from "./ship-analyze.ts";
import type { ScanContext } from "./ship-rules.ts";

const d = workerData as { out: string; COMMIT: string; SEP: string; ctx: ScanContext; refs?: RefsInput };
parentPort!.postMessage(analyzeAll(d.out, d.COMMIT, d.SEP, d.ctx, d.refs));
