import {
  madridClock,
  nextTrains,
  serviceTimeToEpoch,
  shiftDate,
  type Departure,
} from './departures.ts';
import type { Timetable } from './static.ts';

/**
 * A commuter's usual trip, as saved by the bot: a section and a usual train (line + number +
 * departure time), on some weekdays. Pure helpers to find which train to watch on a given day.
 */
export interface Commute {
  fromStationId: string;
  toStationId: string;
  line: string;
  trainNumber: string;
  /** Usual departure from the origin, minutes after local midnight. */
  departureMin: number;
  /** Bitmask, Monday = 1 … Sunday = 64. */
  weekdays: number;
  /**
   * A one-off trip: only this service date ("YYYY-MM-DD", Madrid), and `weekdays` is its weekday.
   * Null or missing: every week on `weekdays`.
   */
  onDate?: string | null;
  /** Start watching this many minutes before departure. */
  watchBeforeMin: number;
}

export const WEEKDAYS = { MON_FRI: 31, ALL: 127, WEEKEND: 96 } as const;

/** Monday = 1, Tuesday = 2, … Sunday = 64, for a "YYYYMMDD" date. */
export function weekdayBit(date: string): number {
  const d = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6))),
  );
  const iso = (d.getUTCDay() + 6) % 7; // Monday = 0
  return 1 << iso;
}

/** Whether a commute is watched on a service date ("YYYYMMDD"): its weekdays, or its one date. */
export function runsOn(commute: Pick<Commute, 'weekdays' | 'onDate'>, date: string): boolean {
  if (commute.onDate) return commute.onDate.replaceAll('-', '') === date;
  return (commute.weekdays & weekdayBit(date)) !== 0;
}

export interface WatchedTrain {
  departure: Departure;
  /** 'usual': the saved train number runs today; 'nearest': it does not, this one replaces it. */
  match: 'usual' | 'nearest';
}

/**
 * The train to watch for a commute on a date: the usual train number if it runs that day on that
 * section, else the departure closest to the usual time (renumbered trains, schedule variants,
 * works). Null when nothing runs within 45 minutes of the usual time.
 */
export function usualTrainOn(
  timetable: Timetable,
  commute: Commute,
  date: string,
): WatchedTrain | null {
  const usualAt = serviceTimeToEpoch(date, commute.departureMin * 60);
  const window = 45 * 60;
  const candidates = nextTrains(
    timetable,
    commute.fromStationId,
    commute.toStationId,
    new Date(usualAt - window * 1000),
    { limit: 50, horizonSec: 2 * window },
  ).filter((d) => d.trip.serviceDate === date);
  // Same line first: a number can run under two labels on one day (R4 and RL4). Then the same
  // number under another label, still on this section at about this time: Renfe relabelled
  // R2S trains as R2 (F37), and that is still the rider's train, not a substitute.
  const usual =
    candidates.find(
      (d) => d.trip.trainNumber === commute.trainNumber && d.trip.line === commute.line,
    ) ?? candidates.find((d) => d.trip.trainNumber === commute.trainNumber);
  if (usual) return { departure: usual, match: 'usual' };
  const nearest = candidates.sort(
    (a, b) => Math.abs(a.departsAt - usualAt) - Math.abs(b.departsAt - usualAt),
  )[0];
  return nearest ? { departure: nearest, match: 'nearest' } : null;
}

/**
 * The watch that is active at `now` for a commute, if any: from `watchBeforeMin` before the
 * departure until the expected arrival (plus the live delay, plus 5 minutes). Checks today's and
 * yesterday's service dates, so a trip past midnight is still covered.
 */
export function activeWatch(
  timetable: Timetable,
  commute: Commute,
  now: Date,
  delaySec = 0,
): { date: string; train: WatchedTrain; startsAt: number; endsAt: number } | null {
  const today = madridClock(now).date;
  for (const date of [today, shiftDate(today, -1)]) {
    if (!runsOn(commute, date)) continue;
    const train = usualTrainOn(timetable, commute, date);
    if (!train) continue;
    const startsAt = train.departure.departsAt - commute.watchBeforeMin * 60_000;
    const endsAt =
      (train.departure.arrivesAt ?? train.departure.departsAt) + delaySec * 1000 + 5 * 60_000;
    if (now.getTime() >= startsAt && now.getTime() <= endsAt) {
      return { date, train, startsAt, endsAt };
    }
  }
  return null;
}

/** "7:50", "07.50", "750", "7h50", "7" → minutes after midnight, or null. */
export function parseClock(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, '');
  let m = /^(\d{1,2})[:.h,']?(\d{2})?h?$/.exec(t);
  if (!m && /^\d{3,4}$/.test(t)) m = /^(\d{1,2})(\d{2})$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function formatMinutes(min: number): string {
  return `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
