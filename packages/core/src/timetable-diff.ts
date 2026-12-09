import type { Schedule, Timetable } from './static.ts';

/**
 * Compares two versions of Renfe's timetable (yesterday's file and today's) and returns which
 * trains change on which dates. Renfe republishes the file every night; works and service
 * changes show up as a train switching to another schedule variant, disappearing, or appearing.
 *
 * Only dates both files cover are compared: the day Renfe appends at the end is new data, not a
 * change. Pure and cheap: schedules are compared by content id.
 */

export interface ScheduleChange {
  kind: 'changed' | 'removed' | 'added';
  line: string;
  trainNumber: string;
  /** Dates affected, ascending. */
  dates: string[];
  before: Schedule | null;
  after: Schedule | null;
}

function byDate(tt: Timetable, from: string, to: string): Map<string, Map<string, Schedule>> {
  const out = new Map<string, Map<string, Schedule>>();
  for (const schedule of tt.schedules.values()) {
    for (const date of schedule.dates) {
      if (date < from || date > to) continue;
      let day = out.get(date);
      if (!day) out.set(date, (day = new Map()));
      day.set(`${schedule.line}|${schedule.trainNumber}`, schedule);
    }
  }
  return out;
}

/** `schedule` runs that date in `day` under another line with the same stops and times. */
function relabelled(schedule: Schedule, day: Map<string, Schedule>): boolean {
  for (const other of day.values())
    if (
      other.trainNumber === schedule.trainNumber &&
      other.line !== schedule.line &&
      sameStops(other, schedule)
    )
      return true;
  return false;
}

function sameStops(a: Schedule, b: Schedule): boolean {
  return (
    a.stops.length === b.stops.length &&
    a.stops.every(
      (s, i) =>
        s.stopId === b.stops[i]!.stopId &&
        s.arrival === b.stops[i]!.arrival &&
        s.departure === b.stops[i]!.departure,
    )
  );
}

export function diffTimetables(
  prev: Timetable,
  next: Timetable,
  { fromDate }: { fromDate: string },
): ScheduleChange[] {
  const start = [fromDate, prev.firstServiceDate ?? '', next.firstServiceDate ?? ''].sort().at(-1)!;
  const end = [prev.lastServiceDate ?? '', next.lastServiceDate ?? ''].sort()[0]!;
  if (!start || !end || start > end) return [];
  const before = byDate(prev, start, end);
  const after = byDate(next, start, end);
  const grouped = new Map<string, ScheduleChange>();

  const dates = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const date of dates) {
    const b = before.get(date) ?? new Map<string, Schedule>();
    const a = after.get(date) ?? new Map<string, Schedule>();
    for (const key of new Set([...b.keys(), ...a.keys()])) {
      const old = b.get(key) ?? null;
      const now = a.get(key) ?? null;
      if (old?.id === now?.id) continue;
      // The same train, stops and times under another line label (R2S → R2, F37): not a change.
      if (!now && old && relabelled(old, a)) continue;
      if (!old && now && relabelled(now, b)) continue;
      const group = `${key}|${old?.id ?? '-'}|${now?.id ?? '-'}`;
      let change = grouped.get(group);
      if (!change) {
        const [line, trainNumber] = key.split('|') as [string, string];
        change = {
          kind: !old ? 'added' : !now ? 'removed' : 'changed',
          line,
          trainNumber,
          dates: [],
          before: old,
          after: now,
        };
        grouped.set(group, change);
      }
      change.dates.push(date);
    }
  }
  return [...grouped.values()].sort(
    (x, y) =>
      x.dates[0]!.localeCompare(y.dates[0]!) ||
      x.line.localeCompare(y.line) ||
      x.trainNumber.localeCompare(y.trainNumber),
  );
}

/** What a schedule change means for someone riding from `fromId` to `toId`. */
export type ChangeForTrip =
  /** The train no longer takes them from A to B (removed, or skips one of their stations). */
  | { kind: 'no_longer_serves' }
  /** It still does, at another time: shift in seconds at their origin (+ later). */
  | { kind: 'time_changed'; departureShiftSec: number; arrivalShiftSec: number }
  /** A train that now serves A → B and did not before. */
  | { kind: 'new_option' }
  /** The change is elsewhere on the line: nothing to tell them. */
  | { kind: 'unaffected' };

function segment(schedule: Schedule | null, fromId: string, toId: string) {
  if (!schedule) return null;
  const i = schedule.stops.findIndex((s) => s.stopId === fromId);
  const j = schedule.stops.findIndex((s, k) => k > i && s.stopId === toId);
  if (i === -1 || j === -1) return null;
  return { from: schedule.stops[i]!, to: schedule.stops[j]! };
}

export function changeForTrip(change: ScheduleChange, fromId: string, toId: string): ChangeForTrip {
  const was = segment(change.before, fromId, toId);
  const is = segment(change.after, fromId, toId);
  if (was && !is) return { kind: 'no_longer_serves' };
  if (!was && is) return { kind: 'new_option' };
  if (!was || !is) return { kind: 'unaffected' };
  const departureShiftSec = is.from.departure - was.from.departure;
  const arrivalShiftSec = is.to.arrival - was.to.arrival;
  if (departureShiftSec === 0 && arrivalShiftSec === 0) return { kind: 'unaffected' };
  return { kind: 'time_changed', departureShiftSec, arrivalShiftSec };
}
