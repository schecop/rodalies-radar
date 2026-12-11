import type { Snapshot, TrainStatus } from './normalize.ts';
import { tripOn, type ScheduledTrip, type StopTime, type Timetable } from './static.ts';

/**
 * Next trains between two stations, from the timetable, with live delays layered on top.
 * All times are Europe/Madrid: GTFS service days are local, and so is the commuter.
 */

const TZ = 'Europe/Madrid';
const madridParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Local date ("YYYYMMDD") and seconds since local midnight, in Madrid. */
export function madridClock(at: Date): { date: string; seconds: number } {
  const p = Object.fromEntries(madridParts.formatToParts(at).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}${p.month}${p.day}`,
    seconds: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second),
  };
}

/** "20261204" + 1 → "20261205". */
export function shiftDate(date: string, days: number): string {
  const d = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6))),
  );
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}

/**
 * Epoch ms of a GTFS time on a service date. GTFS counts from "noon minus 12h", which equals
 * local midnight except on DST days; close enough for a commuter (and Renfe's file agrees).
 */
export function serviceTimeToEpoch(serviceDate: string, seconds: number): number {
  const naiveUtc =
    Date.UTC(
      Number(serviceDate.slice(0, 4)),
      Number(serviceDate.slice(4, 6)) - 1,
      Number(serviceDate.slice(6)),
    ) +
    seconds * 1000;
  // Madrid's offset at that moment: format the naive instant as Madrid time and compare.
  const local = madridClock(new Date(naiveUtc));
  const localAsUtc =
    Date.UTC(
      Number(local.date.slice(0, 4)),
      Number(local.date.slice(4, 6)) - 1,
      Number(local.date.slice(6)),
    ) +
    local.seconds * 1000;
  return naiveUtc - (localAsUtc - naiveUtc);
}

export interface Departure {
  trip: ScheduledTrip;
  from: StopTime;
  to: StopTime | null;
  /** Scheduled departure from `from`, epoch ms. */
  departsAt: number;
  /** Scheduled arrival at `to`, epoch ms, when a destination was given. */
  arrivesAt: number | null;
}

export interface NextTrainsOptions {
  limit?: number;
  /** Include trains that left up to this many seconds ago (they may be running late). */
  lookBackSec?: number;
  /** Look this far ahead. */
  horizonSec?: number;
  /** Only these lines (see `lineFamily`). */
  line?: string | string[];
}

/**
 * The lines a rider means by a line name. Riders say "R2" for the R2, R2 Nord and R2 Sud, and
 * Renfe's timetable has no plain "R2" trips at all at some stations (F23): a name also covers
 * the lines that are that name plus one letter ("R2" → R2N, R2S), never "R1" → R11. A variant
 * missing from the timetable covers its base line ("R2S" → R2, F37).
 */
export function lineFamily(line: string, known: Iterable<string>): string[] {
  const wanted = line.trim().toUpperCase().replace(/\s+/g, '');
  const out = new Set<string>([wanted]);
  const all = new Set(known);
  for (const k of all)
    if (k.length === wanted.length + 1 && k.startsWith(wanted) && /[A-Z]$/.test(k)) out.add(k);
  // A variant always includes its base line, "R2S" → R2: Renfe relabelled the R2 Sud and most R2
  // Nord trains as R2 in the 9 Dec 2026 file (F37), yet still publishes a stray R2S train and 40
  // R2N ones, so "only once the variant is gone" left R2S and R2N riders without their trains
  // (F38). At a shared station "R2N" also lists R2 Sud trains: wider, never missing.
  const base = wanted.slice(0, -1);
  if (/\d[A-Z]$/.test(wanted) && all.has(base)) out.add(base);
  return [...out].sort((a, b) => (a === wanted ? -1 : b === wanted ? 1 : a.localeCompare(b)));
}

/**
 * `toId`: only trains that stop later there; a set means any of those stations (the first one
 * reached), e.g. every station of a city.
 */
export function nextTrains(
  timetable: Timetable,
  fromId: string,
  toId: string | ReadonlySet<string> | null,
  now: Date,
  { limit = 3, lookBackSec = 0, horizonSec = 3 * 3600, line }: NextTrainsOptions = {},
): Departure[] {
  const nowMs = now.getTime();
  const lines = line === undefined ? null : new Set(Array.isArray(line) ? line : [line]);
  const isTo =
    toId === null
      ? null
      : typeof toId === 'string'
        ? (id: string) => id === toId
        : (id: string) => toId.has(id);
  // Service days that can have departures in the window. The day before counts too: its trips
  // run past midnight ("24:05:00").
  const dates: string[] = [];
  const last = madridClock(new Date(nowMs + horizonSec * 1000)).date;
  for (
    let d = shiftDate(madridClock(new Date(nowMs - lookBackSec * 1000)).date, -1);
    d <= last;
    d = shiftDate(d, 1)
  ) {
    dates.push(d);
  }
  const out: Departure[] = [];
  for (const { schedule, index } of timetable.callsByStation.get(fromId) ?? []) {
    if (lines && !lines.has(schedule.line)) continue;
    if (index === schedule.stops.length - 1) continue; // terminates here
    const from = schedule.stops[index]!;
    let to: StopTime | null = null;
    if (isTo) {
      to = schedule.stops.slice(index + 1).find((s) => isTo(s.stopId)) ?? null;
      if (!to) continue;
    }
    for (const date of dates) {
      if (!schedule.dates.has(date)) continue;
      const departsAt = serviceTimeToEpoch(date, from.departure);
      if (departsAt < nowMs - lookBackSec * 1000 || departsAt > nowMs + horizonSec * 1000) continue;
      out.push({
        trip: tripOn(schedule, date)!,
        from,
        to,
        departsAt,
        arrivesAt: to ? serviceTimeToEpoch(date, to.arrival) : null,
      });
    }
  }
  return out.sort((a, b) => a.departsAt - b.departsAt).slice(0, limit);
}

/** A range of one service day, in GTFS seconds of that day (past 24:00 for after midnight). */
export interface DayRange {
  serviceDate: string;
  afterSec: number;
  beforeSec: number;
}

/**
 * Every departure from a station on one service day within a range, in scheduled order: the
 * aggregate questions ("the last train", "between 22 and 23", "how many on Monday") need the whole
 * range, not a window of the next few. `toIds`: only trains that stop later at one of these
 * stations, with the arrival at the first one reached (a city: any of its stations).
 */
export function departuresOnDay(
  timetable: Timetable,
  fromId: string,
  toIds: ReadonlySet<string> | null,
  { serviceDate, afterSec, beforeSec }: DayRange,
  lines?: readonly string[],
): Departure[] {
  const wanted = lines ? new Set(lines) : null;
  const out: Departure[] = [];
  for (const { schedule, index } of timetable.callsByStation.get(fromId) ?? []) {
    if (wanted && !wanted.has(schedule.line)) continue;
    if (index === schedule.stops.length - 1) continue; // terminates here
    if (!schedule.dates.has(serviceDate)) continue;
    const from = schedule.stops[index]!;
    if (from.departure < afterSec || from.departure > beforeSec) continue;
    let to: StopTime | null = null;
    if (toIds) {
      to = schedule.stops.slice(index + 1).find((s) => toIds.has(s.stopId)) ?? null;
      if (!to) continue;
    }
    const trip = tripOn(schedule, serviceDate);
    if (!trip) continue;
    out.push({
      trip,
      from,
      to,
      departsAt: serviceTimeToEpoch(serviceDate, from.departure),
      arrivesAt: to ? serviceTimeToEpoch(serviceDate, to.arrival) : null,
    });
  }
  return out.sort((a, b) => a.departsAt - b.departsAt || a.trip.line.localeCompare(b.trip.line));
}

export interface LineSummary {
  line: string;
  /**
   * Where that direction's trains end, most frequent first ("Vilanova i la Geltrú / Sant Vicenç
   * de Calders"); absent when the summary is per line (`groupedBy: 'line'`).
   */
  towards?: string;
  trains: number;
  first: string;
  last: string;
  /**
   * Exact minutes between trains of one direction, with at least 4 of them (fewer say little
   * about frequency). Absent per line.
   */
  everyMin?: number;
  gapRangeMin?: { min: number; max: number };
}

/** The stop a departure calls at next: its direction, whatever its terminus. */
function nextStopId(d: Departure): string {
  return d.trip.stops[d.trip.stops.indexOf(d.from) + 1]?.stopId ?? '';
}

/** Median minutes between consecutive departures, with at least four trains. */
export function medianGapMin(departures: readonly Departure[]): number | null {
  if (departures.length < 4) return null;
  const gaps = departures
    .slice(1)
    .map((d, i) => Math.round((d.departsAt - departures[i]!.departsAt) / 60_000))
    .sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

/** Report an exact interval only when every consecutive gap is equal. */
export function departureGaps(
  departures: readonly Departure[],
): { everyMin: number } | { gapRangeMin: { min: number; max: number } } | null {
  if (departures.length < 4) return null;
  const gaps = departures
    .slice(1)
    .map((d, i) => Math.round((d.departsAt - departures[i]!.departsAt) / 60_000));
  const min = Math.min(...gaps);
  const max = Math.max(...gaps);
  return min === max ? { everyMin: min } : { gapRangeMin: { min, max } };
}

/**
 * Departures summarised per line and direction (count, first, last, usual gap), so one result
 * answers "how many", "how often" and "the last one each way" for the whole range. A direction is
 * the line plus the next stop, not the terminus: R2S trains to Vilanova and to Sant Vicenç run the
 * same way, and their gap together is the frequency a rider sees. Over `maxGroups` directions it
 * falls back to one row per line.
 */
export function summarizeDepartures(
  departures: readonly Departure[],
  maxGroups = 8,
): { groupedBy: 'direction' | 'line'; rows: LineSummary[] } {
  const group = (key: (d: Departure) => string) => {
    const groups = new Map<string, Departure[]>();
    for (const d of departures) {
      const k = key(d);
      let list = groups.get(k);
      if (!list) groups.set(k, (list = []));
      list.push(d);
    }
    return [...groups.values()];
  };
  const byDirection = group((d) => `${d.trip.line}|${nextStopId(d)}`);
  const groupedBy = byDirection.length > maxGroups ? 'line' : 'direction';
  const groups = groupedBy === 'line' ? group((d) => d.trip.line) : byDirection;
  const rows = groups.map((list): LineSummary => {
    const gaps = groupedBy === 'direction' ? departureGaps(list) : null;
    return {
      line: list[0]!.trip.line,
      ...(groupedBy === 'direction' ? { towards: headsigns(list) } : {}),
      trains: list.length,
      first: formatMadridTime(list[0]!.departsAt),
      last: formatMadridTime(list[list.length - 1]!.departsAt),
      // Per line, both directions interleave: a gap between them is not a frequency.
      ...(gaps ?? {}),
    };
  });
  return { groupedBy, rows: rows.sort((a, b) => b.trains - a.trains) };
}

/** "A / B": the termini of a direction, most frequent first, at most three. */
function headsigns(list: readonly Departure[]): string {
  const count = new Map<string, number>();
  for (const d of list) count.set(d.trip.headsign, (count.get(d.trip.headsign) ?? 0) + 1);
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([h]) => h)
    .join(' / ');
}

export type LiveState =
  /** In the feed: the delay is Renfe's latest estimate. */
  | { kind: 'live'; delaySec: number; cancelled: boolean }
  /** Not in the feed yet: trips appear shortly before they start. Timetable only. */
  | { kind: 'not_started' }
  /** Not in the feed although it should be running: Renfe has no data for it. */
  | { kind: 'no_data' }
  /** The feed itself is unavailable or stale: we cannot say anything live. */
  | { kind: 'feed_unavailable'; since: number | null };

export interface LiveDeparture extends Departure {
  live: LiveState;
  /** Expected departure with the live delay, epoch ms (scheduled when not live). */
  expectedDeparture: number;
  expectedArrival: number | null;
}

/**
 * Adds live delays. The trip update gives one delay (at the train's next stop); it is applied to
 * every later stop, which matches what Renfe's own displays do.
 *
 * `snapshot` is null when the feed is down or stale: then the answer says so, never "on time".
 */
export function withLive(
  departures: Departure[],
  snapshot: Snapshot | null,
  now: Date,
  feedDownSince: number | null = null,
): LiveDeparture[] {
  return departures.map((d) => {
    let live: LiveState;
    let delayMs = 0;
    if (!snapshot) {
      live = { kind: 'feed_unavailable', since: feedDownSince };
    } else {
      const status: TrainStatus | undefined = snapshot.trains.get(d.trip.tripId);
      if (status) {
        live =
          status.delaySec === null && !status.cancelled
            ? { kind: 'no_data' }
            : { kind: 'live', delaySec: status.delaySec ?? 0, cancelled: status.cancelled };
        delayMs = (status.delaySec ?? 0) * 1000;
      } else {
        const tripStart = serviceTimeToEpoch(d.trip.serviceDate, d.trip.stops[0]!.departure);
        // Renfe lists trips a little before they start; past that, missing means no data.
        live =
          now.getTime() < tripStart + 5 * 60_000 ? { kind: 'not_started' } : { kind: 'no_data' };
      }
    }
    return {
      ...d,
      live,
      expectedDeparture: d.departsAt + delayMs,
      expectedArrival: d.arrivesAt === null ? null : d.arrivesAt + delayMs,
    };
  });
}

/** "07:52" in Madrid. */
export function formatMadridTime(epochMs: number): string {
  const { seconds } = madridClock(new Date(epochMs));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
