/**
 * A verdict's reasons as one paragraph: each reason is a sentence, so one that lacks its closing mark gets a full stop.
 * Not after ":", ",", ";" or a backtick, which lead on to what follows. A reason of several lines gets its stop at the end
 * of the last line. The app's `TaskResult.Verdict.summary` does the same; both are tested with the same cases.
 */
export function joinReasons(reasons: readonly string[]): string {
  const parts = reasons.map((r) => r.trim()).filter(Boolean);
  return parts.map((r, i) => (i < parts.length - 1 && !/[.!?…:;,`][)"'”’\]]*$/.test(r) ? `${r}.` : r)).join(" ");
}
