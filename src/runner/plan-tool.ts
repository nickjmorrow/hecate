// set_plan's input, shared by the orchestrator's tool and a worker's: a list of steps, each a name and the one event
// that marks it done. The hub checks all of it again (src/hub/plans.ts); this only describes it to the model.
import { z } from "zod";
import { PLAN_MAX_STEPS, type PlanStepInput } from "../shared/types.ts";

const id = (what: string) => z.string().optional().describe(what);

export const PLAN_STEPS = z
  .array(
    z.object({
      name: z.string().describe("The step in his words, as he'd recognise it: one of the things he asked for, not an internal sub-step."),
      doneWhen: z
        .object({
          taskVerified: id("A task's id: done when it passes its check and the independent review."),
          taskLanded: id("A task's id: done when its work is in his folder (a worker's landing; a turn of Main once verified)."),
          questionAnswered: id("An inbox question's id (ask_owner's itemId): done when he answers it."),
          landingSeen: id("A landing's id: done when he has seen it in Ship."),
          workerLanded: id("A worker's chat id (start_task's chatId): done when its work lands in his folder."),
        })
        .describe("Exactly one event Hecate sees for itself. You never mark a step done: Hecate does."),
    }),
  )
  .min(1)
  .max(PLAN_MAX_STEPS);

/** The steps as the hub takes them: each doneWhen with only the event it names (zod leaves unset keys out). */
export function planSteps(steps: z.infer<typeof PLAN_STEPS>): PlanStepInput[] {
  return steps.map((s) => ({ name: s.name, doneWhen: Object.fromEntries(Object.entries(s.doneWhen).filter(([, v]) => typeof v === "string")) }));
}

export const PLAN_TOOL_LINE =
  "set_plan: the whole plan each time (a new version replaces the last; steps whose event already happened stay done). " +
  `At most ${PLAN_MAX_STEPS} steps, each with one event Hecate sees. His screen shows how many are done.`;
