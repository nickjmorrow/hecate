// The project's screenshot command ("proof"), run after a task's checks pass: in the same sandbox as the checks, with
// HECATE_SHOTS naming an empty folder in its temp area. The hub keeps the images left there (src/hub/proof.ts).
// Nothing here fails a task: a command that fails or makes nothing leaves a short note instead.
import { sandboxedExec, type Sandboxed } from "./check.ts";
import type { HubClient } from "./hub-client.ts";

export const PROOF_TIMEOUT_MS = 5 * 60_000;

export interface ProofRun {
  screenshots: { picture: string; name: string }[];
  /** Why there are none, or what went wrong; absent when all is well or the project takes no screenshots. */
  note?: string;
}

export async function runProof(hub: Pick<HubClient, "proof" | "shots">, x: Sandboxed & { projectId: string; taskId: string; timeoutMs?: number }): Promise<ProofRun> {
  try {
    const { command } = await hub.proof(x.projectId);
    if (!command) return { screenshots: [] };
    let kept: ProofRun["screenshots"] = [];
    let keepError = "";
    const r = await sandboxedExec(["/bin/sh", "-c", command], {
      ...x,
      timeoutMs: x.timeoutMs ?? PROOF_TIMEOUT_MS,
      maxBuffer: 1 << 20,
      // Read before the temp area goes: the hub opens the files itself, so it applies its picture checks.
      collectShots: async (dir) => {
        try {
          kept = (await hub.shots(x.taskId, dir)).screenshots;
        } catch (e) {
          keepError = e instanceof Error ? e.message : String(e);
        }
      },
    });
    if (!r.ok) {
      const tail = r.out.trim().split("\n").slice(-10).join("\n");
      const how = r.code === null ? "did not finish (5 minute limit, or stopped)" : `failed: exit ${r.code}`;
      return { screenshots: kept, note: `screenshot command ${how}${tail ? `\n${tail}` : ""}` };
    }
    if (keepError) return { screenshots: kept, note: `screenshots could not be kept: ${keepError.slice(0, 200)}` };
    return kept.length ? { screenshots: kept } : { screenshots: [], note: "screenshot command made no images in HECATE_SHOTS" };
  } catch (e) {
    return { screenshots: [], note: `screenshot command could not run: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
  }
}
