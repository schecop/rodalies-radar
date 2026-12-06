import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOLS,
  compactForHistory,
  createTimetableBuilder,
  departuresOnDay,
  lineEnds,
  lineFamily,
  planJourneys,
  runTool,
  summarizeDepartures,
  type Alert,
  type Snapshot,
  type Timetable,
  type ToolContext,
} from '../src/index.ts';

/**
 * Monday 7 and Tuesday 8 Dec 2026: R2S Castelldefels → Gavà → Sants and R2N Sants → Aeroport,
 * every 30 min from 06:02 to 22:32, plus a Monday night R2S (28099) at 24:05, after midnight.
 */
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
  const night = '5140L28099R2S';
  trips.push(`51T0007R2S,5140L,${night}`);
  b.stopTimeLine(`${night},24:05:00,24:05:00,71705,1`);
  b.stopTimeLine(`${night},24:15:00,24:15:00,71706,2`);
  b.stopTimeLine(`${night},24:28:00,24:28:00,71801,3`);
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
    serviceDayStartSec: 4 * 3600,
  },
  snapshot: snapshot(),
  feedDownSince: null,
  now: NOW,
  myTrips: [],
  ...over,
});

const run = (name: string, input: unknown, c = ctx()) => runTool(name, input, c);

/** A departures result, loosely typed for assertions. */
type Res = Record<string, unknown> & { trains: Record<string, unknown>[] };
const dep = (input: Record<string, unknown>, c = ctx()) => {
  const out = run('departures', input, c);
  if (out.isError) throw new Error(JSON.stringify(out.result));
  return out.result as Res;
};
const times = (r: Res) => r.trains.map((t) => t.departs);

describe('agent tools', () => {
  it('departures: live delays, names instead of ids, and the alerts on the section only', () => {
    const { result, isError } = run('departures', { from: 'castelldefels', to: 'sants' });
    expect(isError).toBe(false);
    const r = result as Res;
    expect(r).toMatchObject({
      from: 'Castelldefels',
      to: 'Barcelona-Sants',
      day: '2026-12-07 Mon',
      covers: { after: '07:25', lines: 'all' },
      feed: { live_data: 'ok', age_sec: 20 },
      alerts: [{ kind: 'live', text: 'Retrasos por una avería en Gavà.' }],
    });
    expect(r.trains.slice(0, 2)).toMatchObject([
      {
        line: 'R2S',
        train: '28015',
        departs: '07:32',
        arrives: '07:55',
        live: '+8 min',
        expected_departure: '07:40',
        expected_arrival: '08:03',
      },
      { train: '28016', departs: '08:02', live: 'not started' },
    ]);
  });

  it('departures on another day and time, and never "on time" with the feed down', () => {
    const down = ctx({ snapshot: null, feedDownSince: NOW.getTime() - 300_000 });
    expect(
      run('departures', { from: 'Gavà', date: '2026-12-08', after: '18:00' }, down).result,
    ).toMatchObject({ day: '2026-12-08 Tue', trains: [{ departs: '18:12' }, {}, {}, {}] });
    // Today: the outage is stated on the result and on every row.
    const today = run('departures', { from: 'Gavà', after: '18:00' }, down).result as Res;
    expect(today.feed).toMatchObject({ live_data: 'unavailable', since: '07:20' });
    expect(today.trains[0]).toMatchObject({ departs: '18:12', live: 'live data unavailable' });
  });

  it('asks back on ambiguous or unknown stations instead of guessing', () => {
    expect(run('departures', { from: 'Narnia' })).toMatchObject({
      isError: true,
      result: { error: expect.stringContaining('no station') },
    });
    expect(run('departures', { from: 'Sants', after: '28:00' })).toMatchObject({
      isError: true,
      result: { error: 'after must be HH:MM' },
    });
  });

  it('"Barcelona" as destination means any Barcelona station, in departures and plan_journey (F2)', () => {
    const { result, isError } = run('departures', { from: 'Castelldefels', to: 'Barcelona' });
    expect(isError).toBe(false);
    expect(result).toMatchObject({ to: 'any Barcelona station' });
    expect((result as Res).trains[0]).toMatchObject({
      departs: '07:32',
      arrives: '07:55',
      to: 'Barcelona-Sants',
    });
    // plan_journey no longer asks "which one?" (it did, and the agent asked the user).
    const plan = run('plan_journey', { from: 'Castelldefels', to: 'barcelona' });
    expect(plan.isError).toBe(false);
    expect(plan.result).toMatchObject({
      to: 'any barcelona station',
      journeys: [{ departs: '07:32', legs: [{ to: 'Barcelona-Sants' }] }, {}, {}],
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
    expect(run('departures', { from: 'Gavà' }, down).result).toMatchObject({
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

  it('F23: "R2" covers the R2N and R2S, in departures and line_status', () => {
    const r = dep({ from: 'Sants', line: 'R2', after: '07:00' });
    expect(r.covers).toMatchObject({ lines: ['R2N', 'R2S'] });
    expect(r.trains[0]).toMatchObject({ line: 'R2N', departs: '07:02' });
    expect(run('line_status', { line: 'r2' }).result).toMatchObject({
      line: 'R2',
      lines: ['R2N', 'R2S'],
    });
    // "R1" is not "R11": only one extra letter counts.
    expect(lineFamily('R1', ['R1', 'R11', 'R2S'])).toEqual(['R1']);
  });

  it('F26: plan_journey at night gives the first journey of the next service day', () => {
    const night = ctx({ now: new Date('2026-12-08T01:30:00+01:00') });
    const { result } = run('plan_journey', { from: 'Castelldefels', to: 'Sants' }, night);
    expect(result).toMatchObject({
      journeys: [],
      note: expect.stringContaining('service has ended'),
      next_service: { day: expect.stringContaining('Tue'), departs: '06:02', arrives: '06:25' },
    });
  });

  it('F25: a whole line runs from its first to its last station', () => {
    expect(lineEnds(tt, 'R2S')).toEqual({ line: 'R2S', aId: '71705', bId: '71801' });
    expect(lineEnds(tt, 'R9')).toBeNull();
  });
});

describe('departures: whole-day questions with their coverage (F24, F26)', () => {
  const at = (iso: string) => ctx({ now: new Date(iso) });

  it('last: the last trains of the whole service day, past midnight included', () => {
    const r = dep({ from: 'Gavà', pick: 'last' });
    expect(times(r)).toEqual(['22:12', '22:42', '00:15']);
    expect(r).toMatchObject({
      covers: { whole_day: true, lines: 'all' },
      total: 35,
      shown: 'last 3 of 35',
      more_before: false,
      more_after: false,
      service_ends: { last: '00:15' },
      by_line: [
        {
          line: 'R2S',
          towards: 'Barcelona-Sants',
          trains: 35,
          first: '06:12',
          last: '00:15',
          every_min: 30,
        },
      ],
    });
    expect(r.trains[2]).toMatchObject({ train: '28099', live: 'not started' });
  });

  it('a cancelled last train is listed as cancelled, and service_ends says so', () => {
    const snap = snapshot();
    snap.trains.set('5140L28099R2S', {
      tripId: '5140L28099R2S',
      trainNumber: '28099',
      line: 'R2S',
      delaySec: null,
      cancelled: true,
      nextStopId: null,
      nextStopTime: null,
    });
    const r = dep({ from: 'Gavà', pick: 'last' }, ctx({ snapshot: snap }));
    expect(r.trains[2]).toMatchObject({ departs: '00:15', live: 'cancelled' });
    expect(r.service_ends).toEqual({ last: '00:15', last_cancelled: true, last_running: '22:42' });
  });

  it('first: another day is that day’s timetable, without live fields', () => {
    const r = dep({ from: 'Gavà', date: '2026-12-08', pick: 'first' });
    expect(r).toMatchObject({ day: '2026-12-08 Tue', total: 34, shown: 'first 3 of 34' });
    expect(times(r)).toEqual(['06:12', '06:42', '07:12']);
    expect(r).not.toHaveProperty('feed');
    expect(r).not.toHaveProperty('alerts');
    expect(r.trains[0]).not.toHaveProperty('live');
    // Today, a first train that has gone says so.
    expect(dep({ from: 'Gavà', pick: 'first' }).trains[0]).toMatchObject({
      departs: '06:12',
      live: 'already left',
    });
  });

  it('all: every train in a range, and whether there are more on each side', () => {
    const r = dep({ from: 'Gavà', after: '20:00', before: '21:00', pick: 'all' });
    expect(times(r)).toEqual(['20:12', '20:42']);
    expect(r).toMatchObject({
      covers: { after: '20:00', before: '21:00' },
      shown: 'all 2',
      more_before: true,
      more_after: true,
    });
    expect(r).not.toHaveProperty('by_line'); // nothing beyond the rows to summarise
    const long = dep({ from: 'Gavà', after: '10:00', pick: 'all' });
    expect(long).toMatchObject({ total: 27, shown: 'first 12 of 27', more_after: false });
    expect(long.trains).toHaveLength(12);
  });

  it('next: through midnight, then the first train of the next service day', () => {
    const late = dep({ from: 'Gavà' }, at('2026-12-07T23:50:00+01:00'));
    expect(times(late)).toEqual(['00:15']);
    expect(late).toMatchObject({
      day: '2026-12-07 Mon',
      service_ends: { last: '00:15' },
      next_service: { day: '2026-12-08 Tue', departs: '06:12', line: 'R2S' },
    });
    // At 00:30 it is still Monday's service day: nothing left, and when the next one is.
    const night = dep({ from: 'Gavà' }, at('2026-12-08T00:30:00+01:00'));
    expect(night).toMatchObject({
      day: expect.stringMatching(/^2026-12-07 Mon \(tonight's service/),
      total: 0,
      trains: [],
    });
    expect(night.next_service).toMatchObject({ departs: '06:12' });
    // "00:10" asked during the day means after midnight of that service day.
    expect(times(dep({ from: 'Gavà', after: '00:10' }))).toEqual(['00:15']);
  });

  it('next from now keeps a train that left minutes ago while it runs late', () => {
    const r = dep({ from: 'Castelldefels' }, at('2026-12-07T07:35:00+01:00'));
    expect(r.trains[0]).toMatchObject({ train: '28015', departs: '07:32', live: '+8 min' });
    expect(r).toMatchObject({ covers: { after: '07:35' }, more_before: true });
  });

  it('errors instead of an empty list: unknown line, line not here, day outside the calendar', () => {
    expect(run('departures', { from: 'Gavà', line: 'R99' }).result).toMatchObject({
      error: 'unknown line "R99"',
      lines: ['R2N', 'R2S'],
    });
    expect(run('departures', { from: 'Gavà', line: 'R2N' }).result).toEqual({
      error: 'R2N does not stop at Gavà',
      lines_here: ['R2S'],
    });
    expect(run('departures', { from: 'Gavà', date: '2026-12-20' }).result).toEqual({
      error: 'timetable not loaded for 2026-12-20 (it covers 2026-12-07 to 2026-12-08)',
    });
    // Today itself outside the calendar (an old file): an error too, never an empty list.
    expect(run('departures', { from: 'Gavà' }, at('2026-12-10T08:00:00+01:00')).result).toEqual({
      error: 'timetable not loaded for 2026-12-10 (it covers 2026-12-07 to 2026-12-08)',
    });
    // A range that ends before now.
    expect(run('departures', { from: 'Gavà', before: '07:00' }).result).toEqual({
      error: 'before is earlier than now (07:25): pass after too, or a later before',
    });
    expect(run('departures', { from: 'Gavà', after: '21:00', before: '20:00' }).isError).toBe(true);
    expect(run('departures', { from: 'Gavà', pick: 'latest' }).isError).toBe(true);
  });

  it('"the last one today" after tonight’s last left also gives the new day’s last', () => {
    const r = dep({ from: 'Gavà', pick: 'last' }, at('2026-12-08T00:30:00+01:00')) as Res & {
      next_day_last?: { day: string; departs: string };
    };
    expect(times(r).at(-1)).toBe('00:15');
    expect(r.next_day_last).toMatchObject({ day: expect.stringContaining('Tue') });
    // Before tonight's last has left: no extra day.
    const early = dep({ from: 'Gavà', pick: 'last' }, at('2026-12-07T21:00:00+01:00')) as Res & {
      next_day_last?: unknown;
    };
    expect(early.next_day_last).toBeUndefined();
  });

  it('before 04:00, today’s calendar date means the service still running, with live data', () => {
    const r = dep({ from: 'Gavà', date: '2026-12-08' }, at('2026-12-08T00:10:00+01:00'));
    expect(r).toMatchObject({
      day: expect.stringMatching(/^2026-12-07 Mon \(tonight's service/),
      feed: { live_data: 'ok' },
    });
    expect(times(r)).toEqual(['00:15']);
  });

  it('"no direct train" only when the whole day has none, not for an empty range', () => {
    expect(dep({ from: 'Gavà', to: 'Aeroport' }).note).toBe('no direct train: try plan_journey');
    const empty = dep({ from: 'Castelldefels', to: 'Sants', after: '22:40', before: '23:30' });
    expect(empty).toMatchObject({ total: 0, more_before: true, more_after: true });
    expect(empty).not.toHaveProperty('note');
  });

  it('how often: every_min for the whole range to a destination', () => {
    expect(dep({ from: 'Castelldefels', to: 'Sants' })).toMatchObject({ every_min: 30 });
    // No destination but one direction (only the R2N leaves Sants here): its frequency.
    expect(dep({ from: 'Sants', after: '07:00' })).toMatchObject({ every_min: 30 });
    // Too few trains left to tell a frequency.
    expect(dep({ from: 'Gavà', after: '22:00' })).not.toHaveProperty('every_min');
  });

  it('"already left" needs live data: with the feed down an earlier train is not called gone', () => {
    const down = ctx({ snapshot: null, feedDownSince: NOW.getTime() - 60_000 });
    expect(dep({ from: 'Gavà', pick: 'first' }, down).trains[0]).toMatchObject({
      departs: '06:12',
      live: 'live data unavailable',
    });
  });

  it('a direction is the next stop, so trains to different termini count together', () => {
    // R2S from Castelldefels every 15 min, alternately ending at Sants and at the Aeroport.
    const b = createTimetableBuilder();
    b.routes('route_id\n51T0007R2S\n');
    b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
    b.stops(
      'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n72400,Aeroport,0,0\n',
    );
    b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
    const trips = ['route_id,service_id,trip_id'];
    for (let i = 0; i < 8; i++) {
      const id = `5140L${28100 + i}R2S`;
      const t = (m: number) =>
        `0${7 + Math.floor((i * 15 + m) / 60)}:${String((i * 15 + m) % 60).padStart(2, '0')}:00`;
      trips.push(`51T0007R2S,5140L,${id}`);
      b.stopTimeLine(`${id},${t(0)},${t(0)},71705,1`);
      b.stopTimeLine(`${id},${t(10)},${t(10)},71706,2`);
      b.stopTimeLine(`${id},${t(25)},${t(25)},${i % 2 ? '72400' : '71801'},3`);
    }
    b.trips(trips.join('\n'));
    const mini = b.build();
    const day = departuresOnDay(mini, '71705', null, {
      serviceDate: '20261207',
      afterSec: 0,
      beforeSec: 48 * 3600,
    });
    expect(summarizeDepartures(day)).toEqual({
      groupedBy: 'direction',
      rows: [
        {
          line: 'R2S',
          towards: 'Barcelona-Sants / Aeroport',
          trains: 8,
          first: '07:00',
          last: '08:45',
          everyMin: 15,
        },
      ],
    });
  });

  it('plan_journey to a set of stations is one search, the same as to one station', () => {
    const one = planJourneys(tt, '71705', '72400', NOW);
    expect(planJourneys(tt, '71705', new Set(['72400']), NOW)).toEqual(one);
    expect(one.length).toBeGreaterThan(0);
  });

  it('next_trains still runs as an alias, for replays of old traces', () => {
    const r = run('next_trains', { from: 'Gavà', line: 'R2S', time: '21:00', last: true });
    expect(r.isError).toBe(false);
    expect(times(r.result as Res)).toEqual(['22:12', '22:42', '00:15']);
    expect(AGENT_TOOLS.map((t) => t.name)).not.toContain('next_trains');
  });

  it('summarises per line when there are too many directions', () => {
    const day = departuresOnDay(tt, '71801', null, {
      serviceDate: '20261207',
      afterSec: 0,
      beforeSec: 48 * 3600,
    });
    expect(summarizeDepartures(day).groupedBy).toBe('direction');
    expect(summarizeDepartures(day, 0)).toMatchObject({
      groupedBy: 'line',
      rows: [{ line: 'R2N', trains: 34, first: '06:32', last: '23:02' }],
    });
    expect(summarizeDepartures(day, 0).rows[0]).not.toHaveProperty('towards');
    expect(summarizeDepartures(day, 0).rows[0]).not.toHaveProperty('everyMin');
  });
});

describe('compactForHistory', () => {
  it('keeps the timetable facts and drops the live state', () => {
    const full = dep({ from: 'castelldefels', to: 'sants' });
    const kept = compactForHistory(full, NOW) as Res;
    const text = JSON.stringify(kept);
    expect(text).not.toMatch(/"live"|"feed"|"alerts"|expected_/);
    expect(kept).toMatchObject({
      from: 'Castelldefels',
      day: '2026-12-07 Mon',
      total: full.total,
      stored: expect.stringMatching(/^07:25, timetable facts, checked then/),
    });
    expect(kept.trains[0]).toEqual({
      line: 'R2S',
      train: '28015',
      towards: 'Barcelona-Sants',
      departs: '07:32',
      arrives: '07:55',
    });
    expect(text.length).toBeLessThanOrEqual(1200);
  });

  it('stays under the cap, keeping the end of a "last" list', () => {
    const last = dep({ from: 'Gavà', pick: 'last' });
    const kept = compactForHistory(last, NOW, 520) as Res;
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(520);
    expect(kept.rows_dropped).toBeGreaterThan(0);
    expect(times(kept).at(-1)).toBe('00:15');
    // Nothing left to shorten: still says what it covered.
    const bare = compactForHistory(last, NOW, 100) as Record<string, unknown>;
    expect(bare).toMatchObject({ covers: { whole_day: true }, service_ends: { last: '00:15' } });
    expect(bare).not.toHaveProperty('trains');
    // Errors pass through as they are.
    const err = { error: 'no station matches "Narnia"' };
    expect(compactForHistory(err, NOW)).toBe(err);
  });
});
