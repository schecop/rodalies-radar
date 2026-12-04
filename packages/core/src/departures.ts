import type { Snapshot, TrainStatus } from './normalize.ts';
import type { ScheduledTrip, StopTime, Timetable } from './static.ts';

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

function shiftDate(date: string, days: number): string {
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
  line?: string;
}

export function nextTrains(
  timetable: Timetable,
  fromId: string,
  toId: string | null,
  now: Date,
  { limit = 3, lookBackSec = 0, horizonSec = 3 * 3600, line }: NextTrainsOptions = {},
): Departure[] {
  const today = madridClock(now).date;
  const dates = new Set([shiftDate(today, -1), today, shiftDate(today, 1)]);
  const nowMs = now.getTime();
  const out: Departure[] = [];
  for (const { trip, index } of timetable.callsByStation.get(fromId) ?? []) {
    if (!dates.has(trip.serviceDate)) continue;
    if (line && trip.line !== line) continue;
    const from = trip.stops[index]!;
    if (index === trip.stops.length - 1) continue; // terminates here
    let to: StopTime | null = null;
    if (toId) {
      to = trip.stops.slice(index + 1).find((s) => s.stopId === toId) ?? null;
      if (!to) continue;
    }
    const departsAt = serviceTimeToEpoch(trip.serviceDate, from.departure);
    if (departsAt < nowMs - lookBackSec * 1000 || departsAt > nowMs + horizonSec * 1000) continue;
    out.push({
      trip,
      from,
      to,
      departsAt,
      arrivesAt: to ? serviceTimeToEpoch(trip.serviceDate, to.arrival) : null,
    });
  }
  return out.sort((a, b) => a.departsAt - b.departsAt).slice(0, limit);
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
        live = {
          kind: 'live',
          delaySec: status.delaySec ?? 0,
          cancelled: status.cancelled,
        };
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
