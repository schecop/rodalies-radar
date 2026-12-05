import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOLS,
  createTimetableBuilder,
  lineEnds,
  lineFamily,
  runTool,
  type Alert,
  type Snapshot,
  type Timetable,
  type ToolContext,
} from '../src/index.ts';

/** Monday 7 Dec 2026: R2S Castelldefels → Gavà → Sants and R2N Sants → Aeroport, every 30 min. */
function timetable(): Timetable {
  const b = createTimetableBuilder();
  b.routes('route_id\n51T0007R2S\n51T0003R2N\n');
  b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207\n5141M,20261208,20261208');
  b.stops(
    'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n72400,Aeroport,0,0\n',
  );
  const trips = ['route_id,service_id,trip_id'];
  b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
  const hhmm = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
  for (const svc of ['5140L', '5141M']) {
    for (let m = 6 * 60 + 2; m <= 22 * 60 + 32; m += 30) {
      const r2s = `${svc}${28000 + Math.floor(m / 30)}R2S`;
      trips.push(`51T0007R2S,${svc},${r2s}`);
      b.stopTimeLine(`${r2s},${hhmm(m)},${hhmm(m)},71705,1`);
      b.stopTimeLine(`${r2s},${hhmm(m + 10)},${hhmm(m + 10)},71706,2`);
      b.stopTimeLine(`${r2s},${hhmm(m + 23)},${hhmm(m + 23)},71801,3`);
      const r2n = `${svc}${25000 + Math.floor(m / 30)}R2N`;
      trips.push(`51T0003R2N,${svc},${r2n}`);
      b.stopTimeLine(`${r2n},${hhmm(m + 30)},${hhmm(m + 30)},71801,1`);
      b.stopTimeLine(`${r2n},${hhmm(m + 47)},${hhmm(m + 47)},72400,2`);
    }
  }
  b.trips(trips.join('\n'));
  return b.build();
}

const tt = timetable();
const NOW = new Date('2026-12-07T07:25:00+01:00');

const alert = (over: Partial<Alert>): Alert => ({
  id: 'A',
  version: 'v',
  text: '',
  lines: ['R2S'],
  routeIds: [],
  stopIds: [],
  taggedAllLines: false,
  start: NOW.getTime() / 1000 - 600,
  end: null,
  ...over,
});

function snapshot(): Snapshot {
  return {
    feedTimestamp: NOW.getTime() / 1000 - 20,
    alerts: new Map([
      ['INC', alert({ id: 'INC', text: 'Retrasos por una avería en Gavà.' })],
      ['FAR', alert({ id: 'FAR', text: 'Obras en Martorell.', lines: ['R4'] })],
    ]),
    trains: new Map([
      [
        '5140L28015R2S',
        {
          tripId: '5140L28015R2S',
          trainNumber: '28015',
          line: 'R2S',
          delaySec: 8 * 60,
          cancelled: false,
          nextStopId: '71705',
          nextStopTime: null,
        },
      ],
    ]),
  };
}

const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  timetable: tt,
  network: {
    id: 'rodalies',
    name: 'Rodalies',
    nucleo: '51',
    cityWords: ['barcelona'],
    languages: ['es'],
  },
  snapshot: snapshot(),
  feedDownSince: null,
  now: NOW,
  myTrips: [],
  ...over,
});

const run = (name: string, input: unknown, c = ctx()) => runTool(name, input, c);

describe('agent tools', () => {
  it('next_trains: live delays, names instead of ids, and the alerts on the section only', () => {
    const { result, isError } = run('next_trains', {
      from: 'castelldefels',
      to: 'sants',
      limit: 2,
    });
    expect(isError).toBe(false);
    expect(result).toMatchObject({
      from: 'Castelldefels',
      to: 'Barcelona-Sants',
      feed: { live_data: 'ok', age_sec: 20 },
      trains: [
        {
          line: 'R2S',
          train: '28015',
          departs: '07:32',
          arrives: '07:55',
          live: '+8 min',
          expected_departure: '07:40',
          expected_arrival: '08:03',
        },
        { train: '28016', departs: '08:02', live: 'not started yet (timetable only)' },
      ],
      alerts: [{ kind: 'live', text: 'Retrasos por una avería en Gavà.' }],
    });
  });

  it('next_trains at a given date and time, and never "on time" with the feed down', () => {
    const down = ctx({ snapshot: null, feedDownSince: NOW.getTime() - 300_000 });
    const { result } = run(
      'next_trains',
      { from: 'Gavà', date: '2026-12-08', time: '18:00', limit: 1 },
      down,
    );
    expect(result).toMatchObject({
      feed: { live_data: 'unavailable', since: '07:20' },
      trains: [{ departs: '18:12', live: 'live data unavailable' }],
    });
  });

  it('asks back on ambiguous or unknown stations instead of guessing', () => {
    expect(run('next_trains', { from: 'Narnia' })).toMatchObject({
      isError: true,
      result: { error: expect.stringContaining('no station') },
    });
    expect(run('next_trains', { from: 'Sants', time: '25:00' })).toMatchObject({
      isError: true,
      result: { error: 'time must be HH:MM' },
    });
  });

  it('"Barcelona" as destination means any Barcelona station (FAILURES: Vic → Barcelona)', () => {
    const { result, isError } = run('next_trains', {
      from: 'Castelldefels',
      to: 'Barcelona',
      limit: 1,
    });
    expect(isError).toBe(false);
    expect(result).toMatchObject({
      to: 'any Barcelona station',
      trains: [{ departs: '07:32', arrives: '07:55', to: 'Barcelona-Sants' }],
    });
    expect(run('plan_journey', { from: 'Castelldefels', to: 'barcelona' })).toMatchObject({
      isError: true,
      result: { candidates: expect.arrayContaining(['Barcelona-Sants']) },
    });
  });

  it('plan_journey: one change at Sants, and flags a connection that a live delay breaks', () => {
    const { result } = run('plan_journey', { from: 'Castelldefels', to: 'Aeroport' }) as {
      result: { journeys: Record<string, unknown>[] };
    };
    // R2S 28015 is +8: it reaches Sants at 08:03, one minute after the 08:02 R2N leaves.
    expect(result.journeys[0]).toMatchObject({
      departs: '07:32',
      change_at: 'Barcelona-Sants',
      connection: expect.stringMatching(/^missed with live delays/),
      legs: [
        { line: 'R2S', to: 'Barcelona-Sants', live: '+8 min', expected_arrival: '08:03' },
        { line: 'R2N', departs: '08:02', to: 'Aeroport' },
      ],
    });
    expect(result.journeys[1]).toMatchObject({ departs: '08:02', minutes: 47 });
    expect(result.journeys[1]).not.toHaveProperty('connection');
  });

  it('plan_journey (A → B): the route with its live incidents only, or "unknown" with the feed down', () => {
    const { result } = run('plan_journey', { from: 'Castelldefels', to: 'Sants' }) as {
      result: { journeys: unknown[]; alerts: { text: string }[] };
    };
    expect(result.journeys.length).toBeGreaterThan(0);
    expect(result.alerts.map((a) => a.text)).toEqual(['Retrasos por una avería en Gavà.']);

    const down = ctx({ snapshot: null, feedDownSince: NOW.getTime() - 300_000 });
    expect(run('plan_journey', { from: 'Castelldefels', to: 'Sants' }, down).result).toMatchObject({
      feed: { live_data: 'unavailable', since: '07:20' },
      alerts: expect.stringMatching(/^unknown/),
      journeys: [{ departs: '07:32' }, {}, {}],
    });
    expect(run('next_trains', { from: 'Gavà' }, down).result).toMatchObject({
      alerts: expect.stringMatching(/^unknown/),
    });
  });

  it('my_trips: a line watch comes with its section live status, both ways', () => {
    const line = {
      kind: 'line' as const,
      from: 'Castelldefels',
      to: 'Barcelona-Sants',
      line: 'R2S',
      hours: '07:00-09:00',
      days: 'Mon-Fri',
    };
    const { result } = run('my_trips', {}, ctx({ myTrips: [line] })) as {
      result: { trips: { status_now: Record<string, unknown> }[] };
    };
    expect(result.trips[0]!.status_now).toMatchObject({
      feed: { live_data: 'ok' },
      next_hour: { late_10min_or_more: 0, running_badly: false },
      alerts: [{ text: 'Retrasos por una avería en Gavà.' }],
      'next_to_Barcelona-Sants': [{ departs: '07:32', live: '+8 min' }, {}, {}],
    });
    const down = ctx({ myTrips: [line], snapshot: null, feedDownSince: NOW.getTime() - 60_000 });
    expect(
      (run('my_trips', {}, down).result as { trips: { status_now: unknown }[] }).trips[0]!
        .status_now,
    ).toMatchObject({
      next_hour: expect.stringMatching(/^unknown/),
      alerts: expect.stringMatching(/^unknown/),
    });
  });

  it('line_status: counts late trains and lists the line alerts', () => {
    const { result } = run('line_status', { line: 'r2s' });
    expect(result).toMatchObject({
      line: 'R2S',
      trains_running: 1,
      late_5min_or_more: 1,
      worst_delays: [{ train: '28015', delay_min: 8 }],
      alerts: [{ text: 'Retrasos por una avería en Gavà.' }],
    });
    expect(run('line_status', { line: 'R99' }).isError).toBe(true);
  });

  it('every tool has a snake_case name, a description and an object schema', () => {
    for (const t of AGENT_TOOLS) {
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(t.description.length).toBeGreaterThan(30);
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('F23: "R2" covers the R2N and R2S, in next_trains and line_status', () => {
    const { result } = run('next_trains', { from: 'Sants', line: 'R2', time: '07:00', limit: 1 });
    expect(result).toMatchObject({
      lines: ['R2N', 'R2S'],
      trains: [{ line: 'R2N', departs: '07:02' }],
    });
    expect(run('line_status', { line: 'r2' }).result).toMatchObject({
      line: 'R2',
      lines: ['R2N', 'R2S'],
    });
    // "R1" is not "R11": only one extra letter counts.
    expect(lineFamily('R1', ['R1', 'R11', 'R2S'])).toEqual(['R1']);
  });

  it('F24: last: true gives the last trains of the day, not the end of a short list', () => {
    const { result } = run('next_trains', { from: 'Gavà', line: 'R2S', time: '21:00', last: true });
    expect(result).toMatchObject({
      note_last: expect.stringContaining('last train'),
      trains: [{ departs: '21:42' }, { departs: '22:12' }, { departs: '22:42' }],
    });
    // From now, too (the evening's trains after 07:25).
    const now = run('next_trains', { from: 'Gavà', last: true, limit: 1 }).result as {
      trains: { departs: string }[];
    };
    expect(now.trains.map((t) => t.departs)).toEqual(['22:42']);
  });

  it('F25: a whole line runs from its first to its last station', () => {
    expect(lineEnds(tt, 'R2S')).toEqual({ line: 'R2S', aId: '71705', bId: '71801' });
    expect(lineEnds(tt, 'R9')).toBeNull();
  });
});
