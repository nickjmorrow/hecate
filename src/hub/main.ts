// Starts the hub on 127.0.0.1 only. Tailnet access, when wanted, is a separate `tailscale serve` step.
import { join } from "node:path";
import { Store } from "./db.ts";
import { createHub } from "./server.ts";
import { ensureHome, loadConfig } from "./config.ts";
import { pushProblems } from "./push.ts";

const dir = ensureHome();
const config = loadConfig();
const missing = pushProblems(config.push);
if (missing.length) console.error(`push is on but can't send: missing ${missing.join(", ")}`);
const dbFile = join(dir, "hub.sqlite");
const store = new Store(dbFile);
// The nightly backup (backups/ beside the database) runs on the schedule tick below, only with nightlyBackup on.
const hub = createHub({ store, config, backupOf: { dbFile } });
hub.server.listen(config.port, "127.0.0.1", () => {
  console.log(`hub listening on http://127.0.0.1:${config.port} (data in ${dir})`);
});
// Status suggestions: once at start (the first run proposes one for every project), then hourly.
const SWEEP_MS = 3_600_000;
const sweepNow = () => hub.sweep().catch((e) => console.error("status sweep:", e));
setTimeout(sweepNow, 5_000);
setInterval(sweepNow, SWEEP_MS).unref();
// Schedules: what has come due starts a task, every 30 seconds and once at start (a run missed while down is made up
// only if it was within 12 hours).
const tickNow = () => {
  try {
    hub.tick();
  } catch (e) {
    console.error("schedules:", e);
  }
};
setTimeout(tickNow, 1_000);
setInterval(tickNow, 30_000).unref();
const stop = async () => {
  await hub.close();
  store.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
