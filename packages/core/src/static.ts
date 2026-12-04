import { RODALIES, type Network } from './network.ts';
import { parseRouteId, parseTripId } from './normalize.ts';

/**
 * Static GTFS (Renfe Cercanías, `fomento_transit.zip`) reduced to one network (Rodalies is
 * núcleo 51), stored as **schedules + calendar**.
 *
 * Renfe publishes one trip per train per day (~41k Rodalies trips for 30 days), but most trains
 * run the same stops at the same times every day: there are only ~2.9k distinct schedules (Rodalies). A
 * schedule is a train number with its exact stops and times; each one lists the dates it runs.
 * A train that changes on some days (works, a minute later at weekends) has several schedules,
 * its *variants*, with the same line and train number.
 *
 * Schedule ids are a hash of their content, so they are stable across daily files: comparing
 * yesterday's file with today's tells exactly which trains change on which dates.
 *
 * Pure: the caller reads the zip and feeds the text in, in any order. `stop_times.txt` is
 * ~276 MB for all of Spain, so it is fed line by line and only Rodalies rows are kept.
 * Times are seconds from midnight of the service day and may pass 24:00 ("24:05:00").
 */

export interface Station {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Lines that stop here, e.g. ["R1", "R2N"]. */
  lines: string[];
}

export interface StopTime {
  stopId: string;
  arrival: number;
  departure: number;
}

export interface Schedule {
  /** Content hash (line, train number, stops and times): stable across daily files. */
  id: string;
  routeId: string;
  line: string;
  trainNumber: string;
  /** Last station's name, e.g. "Maçanet-Massanes". */
  headsign: string;
  stops: StopTime[];
  /** Dates it runs ("YYYYMMDD"), in ascending order. */
  dates: Set<string>;
  /** Renfe's trip id on each date: the key used by the real-time feed. */
  tripIds: Map<string, string>;
}

/** One schedule on one date: what a commuter calls "the 7:50 train today". */
export interface ScheduledTrip {
  tripId: string;
  scheduleId: string;
  routeId: string;
  line: string;
  trainNumber: string;
  serviceDate: string;
  headsign: string;
  /** Shared with the schedule: do not mutate. */
  stops: StopTime[];
}

export interface Timetable {
  stations: Map<string, Station>;
  schedules: Map<string, Schedule>;
  /** Schedules calling at each station, with the index of that call in `schedule.stops`. */
  callsByStation: Map<string, { schedule: Schedule; index: number }[]>;
  /** Real-time trip id → schedule and date. */
  tripIndex: Map<string, { schedule: Schedule; date: string }>;
  /** Dates covered by the calendar ("YYYYMMDD"). */
  firstServiceDate: string | null;
  lastServiceDate: string | null;
}

export function tripOn(schedule: Schedule, date: string): ScheduledTrip | null {
  const tripId = schedule.tripIds.get(date);
  if (!tripId) return null;
  return {
    tripId,
    scheduleId: schedule.id,
    routeId: schedule.routeId,
    line: schedule.line,
    trainNumber: schedule.trainNumber,
    serviceDate: date,
    headsign: schedule.headsign,
    stops: schedule.stops,
  };
}

/** The scheduled trip behind a real-time trip id, or null if the timetable does not know it. */
export function findTrip(timetable: Timetable, tripId: string): ScheduledTrip | null {
  const hit = timetable.tripIndex.get(tripId);
  return hit ? tripOn(hit.schedule, hit.date) : null;
}

/** Number of trips (schedule × date) in the timetable. */
export function tripCount(timetable: Timetable): number {
  return timetable.tripIndex.size;
}

/** Splits a GTFS CSV line. Renfe's files have no quoted fields (checked 4 Dec), only padding. */
function cells(line: string): string[] {
  return line.split(',').map((c) => c.trim());
}

/**
 * A fresh copy of a short string, shared by every equal value. Strings cut out of a big text
 * (a 64 KB chunk of stop_times, the 20 MB trips.txt) can keep the whole text alive in V8; ids
 * kept in the timetable are copied and interned so the source texts can be freed.
 */
function interner() {
  const seen = new Map<string, string>();
  return (s: string): string => {
    let own = seen.get(s);
    if (own === undefined) {
      own = [...s].join('');
      seen.set(own, own);
    }
    return own;
  };
}

const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

function rows(text: string): { header: Map<string, number>; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = new Map(cells(lines[0] ?? '').map((h, i) => [stripBom(h), i]));
  return { header, rows: lines.slice(1).map(cells) };
}

function col(header: Map<string, number>, name: string): number {
  const i = header.get(name);
  if (i === undefined) throw new Error(`static GTFS: missing column ${name}`);
  return i;
}

/** "24:05:00" → 86700. */
export function parseGtfsTime(t: string): number {
  const [h, m, s] = t.split(':').map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) {
    throw new Error(`static GTFS: bad time ${t}`);
  }
  return h * 3600 + m * 60 + (s ?? 0);
}

export function createTimetableBuilder(network: Network = RODALIES) {
  const own = interner();
  const networkRoutes = new Set<string>();
  const serviceDates = new Map<string, string>();
  const allStops = new Map<string, { name: string; lat: number; lon: number }>();
  const tripRows: { tripId: string; routeId: string; serviceId: string }[] = [];
  let tripHeader: { trip: number; route: number; service: number } | null = null;

  /**
   * A train's stop pattern (line, number, stops and times), shared by every day it runs the
   * same way. Built as soon as a trip's rows end, so the ~490k stop_times rows never sit in
   * memory at once: Renfe's file lists each trip's rows together.
   */
  interface Pattern {
    signature: string;
    line: string;
    trainNumber: string;
    stops: StopTime[];
  }
  const patterns = new Map<string, Pattern>();
  const tripPattern = new Map<string, Pattern>();
  let open: { tripId: string; rows: { seq: number; stop: StopTime }[] } | null = null;
  let stHeader: { trip: number; stop: number; arr: number; dep: number; seq: number } | null = null;

  function closeOpenTrip() {
    if (!open) return;
    const { tripId, rows: list } = open;
    open = null;
    const parsed = parseTripId(tripId);
    if (parsed?.nucleo !== network.nucleo) return;
    const stops = list.sort((a, b) => a.seq - b.seq).map((x) => x.stop);
    const line = own(parsed.line);
    const trainNumber = own(parsed.trainNumber);
    const signature = scheduleSignature(line, trainNumber, stops);
    let pattern = patterns.get(signature);
    if (!pattern) patterns.set(signature, (pattern = { signature, line, trainNumber, stops }));
    tripPattern.set(tripId, pattern);
  }

  return {
    routes(text: string) {
      const { header, rows: rs } = rows(text);
      const id = col(header, 'route_id');
      for (const r of rs) {
        if (parseRouteId(r[id]!)?.nucleo === network.nucleo) networkRoutes.add(r[id]!);
      }
    },
    calendar(text: string) {
      const { header, rows: rs } = rows(text);
      const id = col(header, 'service_id');
      const start = col(header, 'start_date');
      const end = col(header, 'end_date');
      for (const r of rs) {
        if (!r[id]!.startsWith(network.nucleo)) continue;
        // One service id per day: start === end. Anything else breaks our assumptions: fail loudly.
        if (r[start] !== r[end]) throw new Error(`static GTFS: multi-day service ${r[id]}`);
        serviceDates.set(own(r[id]!), own(r[start]!));
      }
    },
    stops(text: string) {
      const { header, rows: rs } = rows(text);
      const id = col(header, 'stop_id');
      const name = col(header, 'stop_name');
      const lat = col(header, 'stop_lat');
      const lon = col(header, 'stop_lon');
      for (const r of rs) {
        allStops.set(own(r[id]!), {
          name: own(r[name]!),
          lat: Number(r[lat]),
          lon: Number(r[lon]),
        });
      }
    },
    /** All of trips.txt at once (tests, small files). */
    trips(text: string) {
      for (const line of text.split(/\r?\n/)) if (line.trim()) this.tripLine(line);
    },
    /** One line of trips.txt, header first. Only Rodalies rows are split (~41k of ~300k). */
    tripLine(line: string) {
      if (!tripHeader) {
        const h = new Map(cells(line).map((c, i) => [stripBom(c), i]));
        tripHeader = {
          trip: col(h, 'trip_id'),
          route: col(h, 'route_id'),
          service: col(h, 'service_id'),
        };
        return;
      }
      if (!line.startsWith(network.nucleo)) return; // route ids start with the núcleo
      const c = cells(line);
      const tripId = c[tripHeader.trip]!;
      if (!tripId.startsWith(network.nucleo)) return;
      tripRows.push({
        tripId: own(tripId),
        routeId: own(c[tripHeader.route]!),
        serviceId: c[tripHeader.service]!,
      });
    },
    /** One line of stop_times.txt, header first. */
    stopTimeLine(line: string) {
      if (!stHeader) {
        const h = new Map(cells(line).map((c, i) => [stripBom(c), i]));
        stHeader = {
          trip: col(h, 'trip_id'),
          stop: col(h, 'stop_id'),
          arr: col(h, 'arrival_time'),
          dep: col(h, 'departure_time'),
          seq: col(h, 'stop_sequence'),
        };
        return;
      }
      if (!line.startsWith(network.nucleo)) return; // cheap filter before splitting
      const c = cells(line);
      const tripId = c[stHeader.trip]!;
      if (open?.tripId !== tripId) {
        closeOpenTrip();
        if (tripPattern.has(tripId)) {
          // Rows of one trip split across the file: our streaming assumption broke. Fail loudly
          // (the service keeps the previous timetable) rather than build a wrong schedule.
          throw new Error(`static GTFS: stop_times rows of ${tripId} are not contiguous`);
        }
        open = { tripId: own(tripId), rows: [] };
      }
      open.rows.push({
        seq: Number(c[stHeader.seq]),
        stop: {
          stopId: own(c[stHeader.stop]!),
          arrival: parseGtfsTime(c[stHeader.arr]!),
          departure: parseGtfsTime(c[stHeader.dep]!),
        },
      });
    },
    build(): Timetable {
      closeOpenTrip();
      const schedules = new Map<string, Schedule>();
      const byPattern = new Map<Pattern, Schedule>();
      const tripIndex: Timetable['tripIndex'] = new Map();
      let firstServiceDate: string | null = null;
      let lastServiceDate: string | null = null;

      for (const { tripId, routeId, serviceId } of tripRows) {
        const date = serviceDates.get(serviceId);
        const pattern = tripPattern.get(tripId);
        if (!date || !pattern || !networkRoutes.has(routeId)) continue;
        let schedule = byPattern.get(pattern);
        if (!schedule) {
          const id = hash53(pattern.signature);
          if (schedules.has(id)) throw new Error(`static GTFS: schedule id collision ${id}`);
          const last = pattern.stops[pattern.stops.length - 1]!;
          schedule = {
            id,
            routeId,
            line: pattern.line,
            trainNumber: pattern.trainNumber,
            headsign: allStops.get(last.stopId)?.name ?? last.stopId,
            stops: pattern.stops,
            dates: new Set(),
            tripIds: new Map(),
          };
          schedules.set(id, schedule);
          byPattern.set(pattern, schedule);
        }
        schedule.dates.add(date);
        schedule.tripIds.set(date, tripId);
        tripIndex.set(tripId, { schedule, date });
        if (!firstServiceDate || date < firstServiceDate) firstServiceDate = date;
        if (!lastServiceDate || date > lastServiceDate) lastServiceDate = date;
      }

      const stations = new Map<string, Station>();
      const callsByStation: Timetable['callsByStation'] = new Map();
      for (const schedule of schedules.values()) {
        schedule.dates = new Set([...schedule.dates].sort());
        schedule.stops.forEach((s, index) => {
          let station = stations.get(s.stopId);
          if (!station) {
            const info = allStops.get(s.stopId);
            station = {
              id: s.stopId,
              name: info?.name ?? s.stopId,
              lat: info?.lat ?? NaN,
              lon: info?.lon ?? NaN,
              lines: [],
            };
            stations.set(s.stopId, station);
          }
          if (!station.lines.includes(schedule.line)) station.lines.push(schedule.line);
          let calls = callsByStation.get(s.stopId);
          if (!calls) callsByStation.set(s.stopId, (calls = []));
          calls.push({ schedule, index });
        });
      }
      for (const s of stations.values()) s.lines.sort(compareLines);
      return {
        stations,
        schedules,
        callsByStation,
        tripIndex,
        firstServiceDate,
        lastServiceDate,
      };
    },
  };
}

function scheduleSignature(line: string, trainNumber: string, stops: StopTime[]): string {
  return [line, trainNumber, ...stops.map((s) => `${s.stopId}@${s.arrival}/${s.departure}`)].join(
    '|',
  );
}

/**
 * cyrb53: a fast 53-bit string hash in plain JS. Used instead of node:crypto because creating
 * 41k native hash objects during a load piled up ~200 MB of native memory before the GC freed
 * them, and so `core` stays free of Node-only imports. Collisions are checked, never assumed.
 */
export function hash53(str: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/** R1 < R2 < R2N < R2S < R3 … < R11 < R13 < RG1 < RL3 < RT1. */
export function compareLines(a: string, b: string): number {
  const key = (l: string) => {
    const m = /^R(\d+)(.*)$/.exec(l);
    return m ? [0, Number(m[1]), m[2]!] : [1, 0, l];
  };
  const [ka, kb] = [key(a), key(b)];
  for (let i = 0; i < 3; i++) {
    if (ka[i]! < kb[i]!) return -1;
    if (ka[i]! > kb[i]!) return 1;
  }
  return 0;
}
