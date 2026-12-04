import type { Alert, Snapshot, TrainStatus } from './normalize.ts';

export type FeedEvent =
  | { type: 'alert_new'; alert: Alert }
  | { type: 'alert_updated'; alert: Alert; previous: Alert }
  | { type: 'alert_cleared'; alert: Alert }
  | { type: 'train_delayed'; train: TrainStatus; previousDelaySec: number | null }
  | { type: 'train_recovered'; train: TrainStatus; previousDelaySec: number }
  | { type: 'train_cancelled'; train: TrainStatus };

export interface DiffOptions {
  /** A train counts as delayed from this many seconds late. */
  delayThresholdSec: number;
  /** Once delayed, a new event only when the delay grows by at least this much. */
  delayStepSec: number;
}

export const DEFAULT_DIFF_OPTIONS: DiffOptions = { delayThresholdSec: 300, delayStepSec: 300 };

/**
 * Compares two snapshots and returns what changed. Pure: the caller stores `next` as the new
 * previous state (persisted, so a restart does not re-send events).
 *
 * Trains that disappear are not events: a train leaves the feed when its trip ends.
 */
export function diffSnapshots(
  prev: Snapshot | null,
  next: Snapshot,
  options: DiffOptions = DEFAULT_DIFF_OPTIONS,
): FeedEvent[] {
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
    const delay = train.delaySec ?? 0;
    const previousDelay = before?.delaySec ?? null;
    const wasDelayed = (previousDelay ?? 0) >= options.delayThresholdSec;
    if (delay >= options.delayThresholdSec) {
      if (!wasDelayed || delay - (previousDelay ?? 0) >= options.delayStepSec) {
        events.push({ type: 'train_delayed', train, previousDelaySec: previousDelay });
      }
    } else if (wasDelayed && before) {
      events.push({ type: 'train_recovered', train, previousDelaySec: previousDelay ?? 0 });
    }
  }
  return events;
}
