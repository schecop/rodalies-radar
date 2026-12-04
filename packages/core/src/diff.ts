import type { Alert, Snapshot, TrainStatus } from './normalize.ts';

/**
 * What changed between two polls, as plain facts: no thresholds here. Whether a delay is worth a
 * notification is a per-user decision (`policy.ts`); the train card shows the number as it is.
 */
export type FeedEvent =
  | { type: 'alert_new'; alert: Alert }
  | { type: 'alert_updated'; alert: Alert; previous: Alert }
  | { type: 'alert_cleared'; alert: Alert }
  /** The train's delay changed (seconds), including the first time it is seen with one. */
  | { type: 'train_delay_changed'; train: TrainStatus; previousDelaySec: number | null }
  | { type: 'train_cancelled'; train: TrainStatus };

/**
 * Compares two snapshots and returns what changed. Pure: the caller stores `next` as the new
 * previous state (persisted, so a restart does not re-send events).
 *
 * Trains that disappear are not events: a train leaves the feed when its trip ends.
 */
export function diffSnapshots(prev: Snapshot | null, next: Snapshot): FeedEvent[] {
  const events: FeedEvent[] = [];
  const prevAlerts = prev?.alerts ?? new Map<string, Alert>();
  const prevTrains = prev?.trains ?? new Map<string, TrainStatus>();

  for (const [id, alert] of next.alerts) {
    const before = prevAlerts.get(id);
    if (!before) events.push({ type: 'alert_new', alert });
    else if (before.version !== alert.version)
      events.push({ type: 'alert_updated', alert, previous: before });
  }
  for (const [id, alert] of prevAlerts) {
    if (!next.alerts.has(id)) events.push({ type: 'alert_cleared', alert });
  }

  for (const [tripId, train] of next.trains) {
    const before = prevTrains.get(tripId);
    if (train.cancelled) {
      if (!before?.cancelled) events.push({ type: 'train_cancelled', train });
      continue;
    }
    const previousDelaySec = before?.delaySec ?? null;
    const delay = train.delaySec ?? 0;
    if (before ? delay !== (previousDelaySec ?? 0) : delay !== 0) {
      events.push({ type: 'train_delay_changed', train, previousDelaySec });
    }
  }
  return events;
}
