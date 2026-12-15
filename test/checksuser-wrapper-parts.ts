// The checks user's wrapper suite (test/checksuser-wrapper-suite.ts) in three parts, test/checksuser-wrapper-1.test.ts
// to -3.test.ts: see test/suite-parts.ts.
import { suiteParts } from "./suite-parts.ts";

export const { test, runPart } = suiteParts("checksuser-wrapper", 3, () => import("./checksuser-wrapper-suite.ts"));
