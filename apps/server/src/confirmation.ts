/** A potential change and the independent read that first observed it. */
export interface PendingChange {
  sample: number;
  detectedAt: string;
  value?: number;
}

/**
 * Confirm a change only when it remains present in a later read. The caller supplies only the
 * candidates seen in this read, so vanished or changed candidates are discarded. `sample` is null
 * when there was no trustworthy read, which cannot start or confirm a candidate.
 */
export function confirmChange(
  key: string,
  sample: number | null,
  detectedAt: Date,
  previous: Record<string, PendingChange>,
  next: Record<string, PendingChange>,
): Date | null {
  if (sample === null) return null;
  const pending = previous[key];
  if (!pending) {
    next[key] = { sample, detectedAt: detectedAt.toISOString() };
    return null;
  }
  if (sample <= pending.sample) {
    next[key] = pending;
    return null;
  }
  return new Date(pending.detectedAt);
}
