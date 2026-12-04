import { parseRouteId, parseTripId, RODALIES_NUCLEO } from './normalize.ts';

/**
 * Static GTFS (Renfe Cercanías, `fomento_transit.zip`) reduced to Rodalies (núcleo 51).
 *
 * Pure: the caller reads the zip and feeds the text in. `stop_times.txt` is ~276 MB for all of
 * Spain, so it is fed line by line and only Rodalies rows are kept (~490k of ~5M).
 * Times are seconds from midnight of the service day and may pass 24:00 (GTFS allows "24:05:00").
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

export interface ScheduledTrip {
  tripId: string;
  routeId: string;
  line: string;
  trainNumber: string;
  /** Renfe uses one service id per day, so each trip runs on exactly one date: "YYYYMMDD". */
  serviceDate: string;
  /** Last station's name, e.g. "Maçanet-Massanes". */
  headsign: string;
  stops: StopTime[];
}

export interface Timetable {
  stations: Map<string, Station>;
  trips: Map<string, ScheduledTrip>;
  /** Trips calling at each station, with the index of that call in `trip.stops`. */
  callsByStation: Map<string, { trip: ScheduledTrip; index: number }[]>;
  /** Last date covered by the calendar ("YYYYMMDD"): the feed must be refreshed before then. */
  lastServiceDate: string | null;
}

/** Splits a GTFS CSV line. Renfe's files have no quoted fields (checked 4 Dec), only padding. */
function cells(line: string): string[] {
  return line.split(',').map((c) => c.trim());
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

export function createTimetableBuilder() {
  const rodaliesRoutes = new Set<string>();
  const sequences = new Map<string, { seq: number; stop: StopTime }[]>();
  const serviceDates = new Map<string, string>();
  const trips = new Map<string, ScheduledTrip>();
  const allStops = new Map<string, { name: string; lat: number; lon: number }>();
  let lastServiceDate: string | null = null;
  let stHeader: Map<string, number> | null = null;

  return {
    routes(text: string) {
      const { header, rows: rs } = rows(text);
      const id = col(header, 'route_id');
      for (const r of rs) {
        if (parseRouteId(r[id]!)?.nucleo === RODALIES_NUCLEO) rodaliesRoutes.add(r[id]!);
      }
    },
    calendar(text: string) {
      const { header, rows: rs } = rows(text);
      const id = col(header, 'service_id');
      const start = col(header, 'start_date');
      const end = col(header, 'end_date');
      for (const r of rs) {
        if (!r[id]!.startsWith(RODALIES_NUCLEO)) continue;
        // One service id per day: start === end. Keep the start; flag anything else loudly.
        if (r[start] !== r[end]) throw new Error(`static GTFS: multi-day service ${r[id]}`);
        serviceDates.set(r[id]!, r[start]!);
        if (!lastServiceDate || r[end]! > lastServiceDate) lastServiceDate = r[end]!;
      }
    },
    stops(text: string) {
      const { header, rows: rs } = rows(text);
      const id = col(header, 'stop_id');
      const name = col(header, 'stop_name');
      const lat = col(header, 'stop_lat');
      const lon = col(header, 'stop_lon');
      for (const r of rs) {
        allStops.set(r[id]!, { name: r[name]!, lat: Number(r[lat]), lon: Number(r[lon]) });
      }
    },
    /** Needs routes() and calendar() first. */
    trips(text: string) {
      const { header, rows: rs } = rows(text);
      const route = col(header, 'route_id');
      const service = col(header, 'service_id');
      const id = col(header, 'trip_id');
      for (const r of rs) {
        const parsed = parseTripId(r[id]!);
        if (parsed?.nucleo !== RODALIES_NUCLEO || !rodaliesRoutes.has(r[route]!)) continue;
        const serviceDate = serviceDates.get(r[service]!);
        if (!serviceDate) continue;
        trips.set(r[id]!, {
          tripId: r[id]!,
          routeId: r[route]!,
          line: parsed.line,
          trainNumber: parsed.trainNumber,
          serviceDate,
          headsign: '',
          stops: [],
        });
      }
    },
    /** One line of stop_times.txt, header first. Needs trips() first. */
    stopTimeLine(line: string) {
      if (!stHeader) {
        stHeader = new Map(cells(line).map((h, i) => [stripBom(h), i]));
        return;
      }
      if (!line.startsWith(RODALIES_NUCLEO)) return; // cheap filter before splitting
      const c = cells(line);
      const trip = trips.get(c[col(stHeader, 'trip_id')]!);
      if (!trip) return;
      let pending = sequences.get(trip.tripId);
      if (!pending) sequences.set(trip.tripId, (pending = []));
      pending.push({
        seq: Number(c[col(stHeader, 'stop_sequence')]),
        stop: {
          stopId: c[col(stHeader, 'stop_id')]!,
          arrival: parseGtfsTime(c[col(stHeader, 'arrival_time')]!),
          departure: parseGtfsTime(c[col(stHeader, 'departure_time')]!),
        },
      });
    },
    build(): Timetable {
      const stations = new Map<string, Station>();
      const callsByStation: Timetable['callsByStation'] = new Map();
      for (const trip of trips.values()) {
        const pending = sequences.get(trip.tripId);
        if (!pending?.length) {
          trips.delete(trip.tripId);
          continue;
        }
        trip.stops = pending.sort((a, b) => a.seq - b.seq).map((p) => p.stop);
        const last = trip.stops[trip.stops.length - 1]!;
        trip.headsign = allStops.get(last.stopId)?.name ?? last.stopId;
        trip.stops.forEach((s, index) => {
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
          if (!station.lines.includes(trip.line)) station.lines.push(trip.line);
          let calls = callsByStation.get(s.stopId);
          if (!calls) callsByStation.set(s.stopId, (calls = []));
          calls.push({ trip, index });
        });
      }
      for (const s of stations.values()) s.lines.sort(compareLines);
      return { stations, trips, callsByStation, lastServiceDate };
    },
  };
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
