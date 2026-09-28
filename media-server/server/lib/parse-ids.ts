/**
 * Ids out of a bulk request body.
 *
 * Returns null when the value is not an array at all — a client mistake worth a
 * 400 — and an empty array when it is an array with nothing usable in it, which is
 * a no-op rather than a failure. Duplicates collapse: "delete 5, 5 and 7" is
 * "delete 5 and 7", and doing it twice would report a false failure the second time.
 */
export function parseIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const clean = value
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(clean)];
}
