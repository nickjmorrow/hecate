/** A verdict's reasons as one paragraph: each reason is a sentence, so one that lacks its closing mark gets a full stop. */
export function joinReasons(reasons: readonly string[]): string {
  const parts = reasons.map((r) => r.trim()).filter(Boolean);
  return parts.map((r, i) => (i < parts.length - 1 && !/[.!?…][)"'”’\]]*$/.test(r) ? `${r}.` : r)).join(" ");
}
