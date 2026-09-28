import type { BulkResult } from "./api";

/**
 * The sentence a per-item bulk answer exists for.
 *
 * "17 moved to the bin · 1 failed: #42 Already in the bin" is the point of not
 * returning a bare ok: a selection that half-applied has to say so, and it has to
 * name which rows did not apply.
 */
export function bulkMessage(result: BulkResult, done: string, failureLabel = "failed"): { ok: boolean; text: string } {
  if (result.done === 0 && result.failed.length === 0) {
    return { ok: true, text: "Nothing to do." };
  }

  const parts = [`${result.done} ${done}`];
  if (result.failed.length > 0) {
    const detail = result.failed.slice(0, 3).map((f) => `#${f.id} ${f.error}`).join(", ");
    const more = result.failed.length > 3 ? `, +${result.failed.length - 3} more` : "";
    parts.push(`${result.failed.length} ${failureLabel}: ${detail}${more}`);
  }

  return { ok: result.failed.length === 0, text: parts.join(" · ") };
}
