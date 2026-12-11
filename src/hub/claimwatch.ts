// The hub watching its own claim routes. The runner asks the hub for its next task, landing or ship over POST .../claim.
// When the hub itself fails on one of them again and again (an error of its own: a 5xx), the runner still looks online
// (it is polling and being heard) while work sits and nothing says why. After CLAIM_ERRORS_TOLD failures in a row on one
// route the hub puts one information item in his inbox (nothing to answer, never counted); a claim that works again
// closes it, so a later streak is told afresh. The count lives in the hub's memory only: a restart starts it over.
import type { Store } from "./db.ts";

/** Failures in a row on one claim route before he is told. */
export const CLAIM_ERRORS_TOLD = 5;

/** The claim routes watched, and what each hands out, in the words of the item. */
export const CLAIM_ROUTES: Readonly<Record<string, string>> = {
  "/v1/tasks/claim": "handing out the next task",
  "/v1/landings/claim": "handing out the next landing",
  "/v1/ships/claim": "handing out the next ship",
};

export class ClaimWatch {
  private streak = new Map<string, number>();
  /** Routes he has been told about in the outage now under way; cleared only when a claim on that route succeeds. */
  private toldRoutes = new Set<string>();

  private store: Store;
  private told: number;

  constructor(store: Store, told: number = CLAIM_ERRORS_TOLD) {
    this.store = store;
    this.told = told;
  }

  /** Whether this request is one of the watched ones. */
  static watches(method: string | undefined, path: string): boolean {
    return method === "POST" && Object.hasOwn(CLAIM_ROUTES, path);
  }

  /** The route answered with `status` (and, for a failure of the hub's own, its message). Never throws: telling him is best effort. */
  note(path: string, status: number, message = ""): void {
    if (!Object.hasOwn(CLAIM_ROUTES, path)) return;
    try {
      const group = `claimtrouble:${path}`;
      if (status < 500) {
        // Anything the runner can read (a task, nothing to hand out, even a refusal) is the route working.
        // The outage is over: the next one is told afresh (the only place the "told" mark is cleared).
        const had = this.streak.delete(path);
        this.toldRoutes.delete(path);
        if (had) {
          const open = this.store.openInformation(group);
          if (open) this.store.db.prepare("UPDATE inbox SET status = 'cancelled' WHERE id = ?").run(open.id);
        }
        return;
      }
      const n = (this.streak.get(path) ?? 0) + 1;
      this.streak.set(path, n);
      // Once per outage, whatever he does with the item: a dismissed one does not come back while claims keep failing.
      if (n < this.told || this.toldRoutes.has(path)) return;
      const why = message.replace(/\s+/g, " ").trim().slice(0, 200);
      this.store.addInbox({
        projectId: null,
        taskId: null,
        group,
        kind: "information",
        title: `Hecate is failing at ${CLAIM_ROUTES[path]}`,
        detail:
          `The hub has failed ${n} times in a row while the runner asked it for work (${path.replace("/v1/", "").replace("/claim", "")}). ` +
          `The runner still shows as online, but tasks may sit until this clears.${why ? `\n\nLast error: ${why}` : ""}\n\nNothing to answer: this goes once the hub answers again.`,
        options: [
          { label: "OK", text: "Got it" },
          { label: "Dismiss", text: "Dismiss this" },
        ],
        defaultLabel: "OK",
      });
      this.toldRoutes.add(path); // only once it is kept: a failed insert is tried again by the next failure
    } catch (e) {
      console.error("claim watch:", e);
    }
  }
}
