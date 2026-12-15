// The end-to-end suite (test/e2e-suite.ts) in three parts, test/e2e-1.test.ts to e2e-3.test.ts: see test/suite-parts.ts.
import { suiteParts } from "./suite-parts.ts";

export const { test, runPart } = suiteParts("e2e", 3, () => import("./e2e-suite.ts"));
