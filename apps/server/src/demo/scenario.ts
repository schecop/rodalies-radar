/**
 * The demo's scripted feed (private/DEMO-VIDEO-PLAN.md): what Renfe's real-time feed would say
 * at `now`, built from the static timetable, with the delays of the current phase. Alerts come
 * from a real snapshot saved on 11 Dec 2026 (Renfe's own texts, never invented ones).
 *
 * Pure: no clock, no I/O. The demo runner picks the phase; tests check the snapshot.
 */
import {
  FeedUnavailableError,
  madridClock,
  serviceTimeToEpoch,
  shiftDate,
  type Alert,
  type Snapshot,
  type Timetable,
  type TrainStatus,
} from '@rodalies-radar/core';

export interface Phase {
  name: string;
  /** Delay in minutes per train number; every other running train is on time. */
  delays: Record<string, number>;
  cancelled?: string[];
  /** Renfe's feed does not answer: the poller sees FeedUnavailableError. */
  down?: boolean;
}

/** Trains enter the feed this long before their first departure (and leave at their last stop). */
const LEAD_SEC = 20 * 60;

export function scenarioSnapshot(
  timetable: Timetable,
  alerts: ReadonlyMap<string, Alert>,
  now: Date,
  phase: Phase,
): Snapshot {
  if (phase.down) throw new FeedUnavailableError('tripUpdates', 'timeout (demo)');
  const nowSec = Math.floor(now.getTime() / 1000);
  const today = madridClock(now).date;
  const trains = new Map<string, TrainStatus>();
  // Yesterday's service day too: trains after midnight still belong to it.
  for (const date of [shiftDate(today, -1), today]) {
    for (const schedule of timetable.schedules.values()) {
      const tripId = schedule.tripIds.get(date);
      const first = schedule.stops[0];
      const last = schedule.stops[schedule.stops.length - 1];
      if (!tripId || !first || !last) continue;
      const delaySec = (phase.delays[schedule.trainNumber] ?? 0) * 60;
      const at = (s: number) => Math.floor(serviceTimeToEpoch(date, s) / 1000) + delaySec;
      if (nowSec < at(first.departure) - delaySec - LEAD_SEC || nowSec > at(last.arrival)) continue;
      const next = schedule.stops.find((s) => at(s.departure) >= nowSec) ?? last;
      trains.set(tripId, {
        tripId,
        trainNumber: schedule.trainNumber,
        line: schedule.line,
        delaySec,
        cancelled: phase.cancelled?.includes(schedule.trainNumber) ?? false,
        nextStopId: next.stopId,
        nextStopTime: at(next.arrival),
      });
    }
  }
  return {
    feedTimestamp: nowSec,
    alertsTimestamp: nowSec,
    alerts: new Map(alerts),
    trains,
  };
}

/**
 * The train a commuter going `fromId` → `toId` would take at or after `afterSec` (seconds since
 * midnight) on `date`: the demo delays this one unless told otherwise.
 */
export function pickTrain(
  timetable: Timetable,
  fromId: string,
  toId: string,
  date: string,
  afterSec: number,
): { trainNumber: string; line: string; departure: number } | null {
  let best: { trainNumber: string; line: string; departure: number } | null = null;
  for (const { schedule, index } of timetable.callsByStation.get(fromId) ?? []) {
    if (!schedule.dates.has(date)) continue;
    if (!schedule.stops.some((s, i) => i > index && s.stopId === toId)) continue;
    const departure = schedule.stops[index]!.departure;
    if (departure < afterSec || (best && departure >= best.departure)) continue;
    best = { trainNumber: schedule.trainNumber, line: schedule.line, departure };
  }
  return best;
}
