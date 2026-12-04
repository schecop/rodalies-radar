/**
 * Demo: next trains between two stations, timetable + live delays.
 * Run: pnpm trains castelldefels sants
 */
import {
  buildSnapshot,
  fetchFeed,
  findStations,
  formatMadridTime,
  nextTrains,
  planJourneys,
  resolveStation,
  tripCount,
  withLive,
  type LiveDeparture,
  type Snapshot,
  type Timetable,
} from '@rodalies-radar/core';
import { config } from './config.ts';
import { TimetableService } from './gtfs.ts';

const [fromQuery, toQuery] = process.argv.slice(2);
if (!fromQuery || !toQuery) {
  console.error('usage: pnpm trains <from> <to>');
  process.exit(1);
}

let t = Date.now();
const service = new TimetableService(config.dataDir + 'gtfs/', { network: config.network });
await service.start();
const timetable = service.timetable;
console.log(
  `timetable: ${timetable.stations.size} stations, ${timetable.schedules.size} schedules (${tripCount(timetable)} trips), ${timetable.firstServiceDate}..${timetable.lastServiceDate} · loaded in ${Date.now() - t} ms · file from ${service.fetchedAt.toISOString().slice(0, 16)} · heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB`,
);

function pick(tt: Timetable, query: string) {
  const station = resolveStation(tt.stations.values(), query, config.network);
  if (station) return station;
  const candidates = findStations(tt.stations.values(), query, 5, config.network);
  console.error(
    candidates.length
      ? `"${query}" is ambiguous: ${candidates.map((c) => `${c.station.name} (${c.score})`).join(', ')}`
      : `no station matches "${query}"`,
  );
  process.exit(1);
}
const from = pick(timetable, fromQuery);
const to = pick(timetable, toQuery);
console.log(`${from.name} [${from.lines.join(' ')}] → ${to.name} [${to.lines.join(' ')}]`);

t = Date.now();
let snapshot: Snapshot | null = null;
try {
  snapshot = buildSnapshot(
    await fetchFeed('alerts'),
    await fetchFeed('tripUpdates'),
    new Set(timetable.stations.keys()),
    config.network,
  );
  console.log(`live feed: ${snapshot.trains.size} trains · ${Date.now() - t} ms`);
} catch (error) {
  console.log(`live feed NOT AVAILABLE: ${String(error)}`);
}

const now = new Date();
const departures = withLive(
  nextTrains(timetable, from.id, to.id, now, { limit: 5, lookBackSec: 20 * 60 }),
  snapshot,
  now,
)
  // Trains already gone (scheduled + delay in the past) are not useful.
  .filter((d) => d.expectedDeparture >= now.getTime() - 60_000)
  .slice(0, 4);

function liveText(d: LiveDeparture): string {
  switch (d.live.kind) {
    case 'live':
      if (d.live.cancelled) return 'CANCELADO';
      return d.live.delaySec >= 60 ? `+${Math.round(d.live.delaySec / 60)} min` : 'en hora';
    case 'not_started':
      return 'aún no ha salido de origen';
    case 'no_data':
      return 'sin datos de Renfe';
    case 'feed_unavailable':
      return 'tiempo real no disponible';
  }
}

if (departures.length === 0) console.log('no trains in the next 3 hours');
for (const d of departures) {
  const sched = `${formatMadridTime(d.departsAt)}→${formatMadridTime(d.arrivesAt!)}`;
  const expected =
    d.expectedDeparture !== d.departsAt
      ? ` (prevista ${formatMadridTime(d.expectedDeparture)}→${formatMadridTime(d.expectedArrival!)})`
      : '';
  console.log(
    `  ${d.trip.line.padEnd(4)} ${d.trip.trainNumber.padEnd(6)} ${sched}${expected} · ${liveText(d)} · dir. ${d.trip.headsign}`,
  );
}

const journeys = planJourneys(timetable, from.id, to.id, now).filter((j) => j.changeAt);
if (journeys.length) console.log('with one change:');
for (const j of journeys) {
  const legs = j.legs
    .map(
      (l) =>
        `${l.trip.line} ${l.trip.trainNumber} ${formatMadridTime(l.departsAt)}→${formatMadridTime(l.arrivesAt!)}`,
    )
    .join(` · cambio en ${timetable.stations.get(j.changeAt!)?.name} · `);
  console.log(`  ${legs}  (${Math.round((j.arrivesAt - j.departsAt) / 60_000)} min)`);
}
