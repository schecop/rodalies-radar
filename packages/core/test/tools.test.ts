import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOLS,
  compactForHistory,
  createTimetableBuilder,
  departuresOnDay,
  isRelabelledVariant,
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
  it('identifies Sants as an intermediate stop even when trains continue to different termini', () => {
    const b = createTimetableBuilder();
    b.routes('route_id\n51T0007R2S');
    b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
    b.stops(
      'stop_id,stop_name,stop_lat,stop_lon\n1,Calafell,0,0\n2,Platja de Castelldefels,0,0\n3,Barcelona-Sants,0,0\n4,Barcelona Estació de França,0,0\n5,Sant Andreu,0,0',
    );
    b.trips(
      'route_id,service_id,trip_id\n51T0007R2S,5140L,5140L28001R2S\n51T0007R2S,5140L,5140L28002R2S',
    );
    b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
    for (const line of [
      '5140L28001R2S,08:00:00,08:00:00,1,1',
      '5140L28001R2S,08:45:00,08:45:00,3,2',
      '5140L28001R2S,09:00:00,09:00:00,4,3',
      '5140L28002R2S,08:05:00,08:05:00,2,1',
      '5140L28002R2S,08:30:00,08:30:00,3,2',
      '5140L28002R2S,08:50:00,08:50:00,5,3',
    ])
      b.stopTimeLine(line);
    const c = ctx({ timetable: b.build(), snapshot: null });
    for (const [from, towards, arrives] of [
      ['Calafell', 'Barcelona Estació de França', '08:45'],
      ['Platja de Castelldefels', 'Sant Andreu', '08:30'],
    ]) {
      for (const now of [NOW, new Date('2026-12-06T07:25:00+01:00')]) {
        expect(
          dep({ from, to: 'Barcelona-Sants', date: '2026-12-07', after: '08:00' }, { ...c, now })
            .trains,
        ).toMatchObject([{ towards, to: 'Barcelona-Sants', arrives }]);
      }
      expect(dep({ from, after: '08:00' }, c).trains[0]).not.toHaveProperty('to');
    }
  });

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

  it('keeps origin-line road notices as unverified context when no route exists', () => {
    const b = createTimetableBuilder();
    b.routes('route_id\n51T0001R3\n51T0002R4\n51T0003R2N\n');
    b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
    b.stops(
      'stop_id,stop_name,stop_lat,stop_lon\n1,Vic,0,0\n2,La Garriga,0,0\n3,Barcelona Fabra i Puig,0,0\n4,Barcelona-Sants,0,0\n5,Aeroport,0,0',
    );
    b.trips(
      'route_id,service_id,trip_id\n51T0001R3,5140L,5140L12345R3\n51T0002R4,5140L,5140L12346R4\n51T0003R2N,5140L,5140L12347R2N',
    );
    b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
    b.stopTimeLine('5140L12345R3,07:00:00,07:00:00,1,1');
    b.stopTimeLine('5140L12345R3,07:30:00,07:30:00,2,2');
    b.stopTimeLine('5140L12346R4,08:00:00,08:00:00,3,1');
    b.stopTimeLine('5140L12346R4,08:30:00,08:30:00,4,2');
    b.stopTimeLine('5140L12347R2N,09:00:00,09:00:00,4,1');
    b.stopTimeLine('5140L12347R2N,09:30:00,09:30:00,5,2');
    const text =
      'Circulaci\u00f3n ferroviaria entre La Garriga - Puigcerd\u00e0/La Tor de Querol. Servicio alternativo por carretera entre Fabra i Puig - La Garriga. Servicio complementario por carretera entre La Garriga - Puigcerd\u00e0/La Tor de Querol.';
    const snap = snapshot();
    snap.alerts = new Map([
      ['R3', alert({ id: 'R3', lines: ['R3'], text })],
      ['R4', alert({ id: 'R4', lines: ['R4'], text: 'Obras en Barcelona-Sants.' })],
    ]);
    const c = ctx({ timetable: b.build(), snapshot: snap });
    for (const to of ['Sants', 'Aeroport', 'Barcelona']) {
      const { result } = run('plan_journey', { from: 'Vic', to }, c);
      expect(result).toMatchObject({
        journeys: [],
        origin_line_alerts: [{ lines: ['R3'], text }],
        origin_line_alerts_scope: expect.stringContaining('unverified'),
      });
    }
    expect(run('line_status', { line: 'R3' }, c).result).toMatchObject({
      alerts: [{ text }],
    });
    expect(
      run('plan_journey', { from: 'Vic', to: 'Sants' }, ctx({ ...c, snapshot: null })).result,
    ).toMatchObject({ alerts: expect.stringMatching(/^unknown/) });
  });

  it('my_trips: saved trips say they are already watched (F39), none points to /viaje', () => {
    const train = {
      kind: 'train' as const,
      from: 'Calafell',
      to: 'Barcelona-Passeig de Gràcia',
      line: 'R2S',
      trainNumber: '25713',
      departure: '07:37',
      days: 'Mon-Fri',
    };
    const saved = run('my_trips', {}, ctx({ myTrips: [train] })).result as { note: string };
    expect(saved.note).toMatch(/already saved and watched/);
    expect(saved.note).toMatch(/Never tell them to save/);
    const none = run('my_trips', {}, ctx({ myTrips: [] })).result as { note: string };
    expect(none.note).toMatch(/\/viaje/);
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

  it('line_status: a cancelled train is not counted as running', () => {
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
    expect(run('line_status', { line: 'R2S' }, ctx({ snapshot: snap })).result).toMatchObject({
      trains_running: 1,
      cancelled: 1,
    });
  });

  it('an impossible date is an input error, never 3 March or a day without trains', () => {
    for (const [tool, args] of [
      ['departures', { from: 'Gavà', date: '2026-12-32' }],
      ['plan_journey', { from: 'Castelldefels', to: 'Sants', date: '2027-02-31' }],
    ] as const) {
      const { result, isError } = run(tool, args);
      expect(isError).toBe(true);
      expect(result).toEqual({ error: 'date must be a real YYYY-MM-DD date' });
    }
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
    // F37/F38: a variant includes its base line, even while Renfe still publishes a few trains
    // under it (one stray R2S, 40 R2N in the 11 Dec 2026 file).
    expect(lineFamily('R2S', ['R2', 'R2N'])).toEqual(['R2S', 'R2']);
    expect(lineFamily('R2S', ['R2', 'R2N', 'R2S'])).toEqual(['R2S', 'R2']);
    expect(lineFamily('R2N', ['R2', 'R2N'])).toEqual(['R2N', 'R2']);
    expect(lineFamily('R11', ['R1'])).toEqual(['R11']);
  });

  it('F26: plan_journey at night gives the first journey of the next service day', () => {
    const night = ctx({ now: new Date('2026-12-08T01:30:00+01:00') });
    const { result } = run('plan_journey', { from: 'Castelldefels', to: 'Sants' }, night);
    expect(result).toMatchObject({
      journeys: [],
      note: expect.stringContaining('first timetable journey'),
      next_service: { day: expect.stringContaining('Tue'), departs: '06:02', arrives: '06:25' },
    });
  });

  it('F25: a whole line runs from its first to its last station', () => {
    expect(lineEnds(tt, 'R2S')).toEqual({ line: 'R2S', aId: '71705', bId: '71801' });
    expect(lineEnds(tt, 'R9')).toBeNull();
    // F38: once Renfe publishes the R2 Sud as R2, "toda la R2S" has no ends of its own (the
    // longest R2 run may be the Nord branch): null, so the bot asks for the section.
    const relabelled = {
      ...tt,
      schedules: new Map(
        [...tt.schedules].map(([id, s]) => [id, s.line === 'R2S' ? { ...s, line: 'R2' } : s]),
      ),
    };
    expect(lineEnds(relabelled, 'R2S')).toBeNull();
    expect(lineEnds(relabelled, 'R2')).toEqual({ line: 'R2', aId: '71705', bId: '71801' });
  });

  it('F42: a variant label left on one stray train is not the whole line', () => {
    // The 11 Dec 2026 file: the R2 Sud runs as R2, and the one train still labelled R2S runs
    // elsewhere (Reus → Sant Vicenç). Here: every R2S becomes R2 but one, cut to two stops off
    // the corridor's ends.
    const ids = [...tt.schedules.values()].filter((s) => s.line === 'R2S').map((s) => s.id);
    expect(ids.length).toBeGreaterThan(10);
    const strayId = ids[0];
    const strayed = {
      ...tt,
      schedules: new Map(
        [...tt.schedules].map(([id, s]) => [
          id,
          s.line !== 'R2S'
            ? s
            : id === strayId
              ? { ...s, stops: s.stops.slice(1, 3) }
              : { ...s, line: 'R2' },
        ]),
      ),
    };
    // Before F42: the stray train's ends. Now: null, so the bot asks for the section.
    expect(lineEnds(strayed, 'R2S')).toBeNull();
    expect(lineEnds(strayed, 'R2')).toEqual({ line: 'R2', aId: '71705', bId: '71801' });
    // A variant that still is the line keeps its ends, even beside a few base trains.
    const fewBase = {
      ...tt,
      schedules: new Map(
        [...tt.schedules].map(([id, s]) => [id, id === strayId ? { ...s, line: 'R2' } : s]),
      ),
    };
    expect(lineEnds(fewBase, 'R2S')).toEqual({ line: 'R2S', aId: '71705', bId: '71801' });
    expect(isRelabelledVariant(strayed, 'r2 s')).toBe(true);
    expect(isRelabelledVariant(fewBase, 'R2S')).toBe(false);
    expect(isRelabelledVariant(strayed, 'R2')).toBe(false); // not a variant
    expect(isRelabelledVariant(tt, 'R9S')).toBe(false); // no base line either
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
          gap_range_min: { min: 30, max: 93 },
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
    // F28: a range shown in full still carries its per-line counts.
    expect(r.by_line).toEqual([
      { line: 'R2S', towards: 'Barcelona-Sants', trains: 2, first: '20:12', last: '20:42' },
    ]);
    const long = dep({ from: 'Gavà', after: '10:00', pick: 'all' });
    expect(long).toMatchObject({ total: 27, shown: 'all 27', more_after: false });
    expect(long.trains).toHaveLength(27);
    const fourteen = dep({ from: 'Gav?', after: '06:00', before: '13:00', pick: 'all' });
    expect(fourteen).toMatchObject({ total: 14, shown: 'all 14' });
    expect(fourteen.trains).toHaveLength(14);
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
    // plan_journey too: a day outside the timetable is not "no journey".
    expect(
      run('plan_journey', { from: 'Castelldefels', to: 'Sants', date: '2026-12-20' }).result,
    ).toEqual({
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

  it('before 04:00, an omitted date uses the service still running, with live data', () => {
    const r = dep({ from: 'Gavà' }, at('2026-12-08T00:10:00+01:00'));
    expect(r).toMatchObject({
      day: expect.stringMatching(/^2026-12-07 Mon \(tonight's service/),
      feed: { live_data: 'ok' },
    });
    expect(times(r)).toEqual(['00:15']);
  });

  it('before 04:00, an explicit calendar date keeps its evening timetable', () => {
    const r = dep(
      { from: 'Gavà', date: '2026-12-07', after: '19:00', before: '22:30', pick: 'all' },
      at('2026-12-07T01:28:00+01:00'),
    );
    expect(r).toMatchObject({ day: '2026-12-07 Mon', covers: { after: '19:00', before: '22:30' } });
    expect(times(r)).toEqual(['19:12', '19:42', '20:12', '20:42', '21:12', '21:42', '22:12']);
    expect(r.trains[0]).not.toHaveProperty('live');
  });

  it('an explicit service date still includes its trains after midnight', () => {
    const r = dep(
      { from: 'Gavà', date: '2026-12-07', after: '00:10', before: '00:20', pick: 'all' },
      at('2026-12-08T00:10:00+01:00'),
    );
    expect(r.day).toMatch(/^2026-12-07 Mon/);
    expect(times(r)).toEqual(['00:15']);
    expect(r).toHaveProperty('feed');
  });

  it('"no direct train" only when the whole day has none, not for an empty range', () => {
    expect(dep({ from: 'Gavà', to: 'Aeroport' }).note).toBe('no direct train: try plan_journey');
    const empty = dep({ from: 'Castelldefels', to: 'Sants', after: '22:40', before: '23:30' });
    expect(empty).toMatchObject({ total: 0, more_before: true, more_after: true });
    expect(empty).not.toHaveProperty('note');
  });

  it('how often: every_min for the whole range to a destination', () => {
    expect(dep({ from: 'Castelldefels', to: 'Sants' })).toMatchObject({
      gap_range_min: { min: 30, max: 93 },
    });
    // No destination but one direction (only the R2N leaves Sants here): its frequency.
    expect(dep({ from: 'Sants', after: '07:00' })).toMatchObject({ every_min: 30 });
    // Too few trains left to tell a frequency.
    expect(dep({ from: 'Gavà', after: '22:00' })).not.toHaveProperty('every_min');
  });

  it('reports alternating 20 and 10 minute intervals instead of a misleading frequency', () => {
    const b = createTimetableBuilder();
    b.routes('route_id\n51T0007R2S\n');
    b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
    b.stops(
      'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71801,Barcelona-Sants,0,0\n',
    );
    b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
    const trips = ['route_id,service_id,trip_id'];
    for (let i = 0; i < 16; i++) {
      const id = `5140L${28100 + i}R2S`;
      const minutes = 17 * 60 + 9 + Math.floor(i / 2) * 30 + (i % 2) * 20;
      const time = (m: number) =>
        `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
      trips.push(`51T0007R2S,5140L,${id}`);
      b.stopTimeLine(`${id},${time(minutes)},${time(minutes)},71705,1`);
      b.stopTimeLine(`${id},${time(minutes + 20)},${time(minutes + 20)},71801,2`);
    }
    b.trips(trips.join('\n'));
    const r = dep(
      { from: 'Castelldefels', to: 'Sants', after: '17:00', pick: 'all' },
      ctx({ timetable: b.build() }),
    );
    expect(r).toMatchObject({
      total: 16,
      shown: 'all 16',
      gap_range_min: { min: 10, max: 20 },
      by_line: [{ gap_range_min: { min: 10, max: 20 } }],
    });
    expect(r).not.toHaveProperty('every_min');
    expect((r.by_line as object[])[0]).not.toHaveProperty('every_min');
    expect(times(r).slice(0, 4)).toEqual(['17:09', '17:29', '17:39', '17:59']);
  });

  it('F28: "how many between X and Y" and "how often" come per line and direction', () => {
    // Gavà, 22:00-23:00: R2S to Sants every 10 min, R2S to Castelldefels every 15, one R2N.
    const b = createTimetableBuilder();
    b.routes('route_id\n51T0007R2S\n51T0003R2N\n');
    b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
    b.stops(
      'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n72400,Aeroport,0,0\n',
    );
    b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
    const trips = ['route_id,service_id,trip_id'];
    const hhmm = (m: number) =>
      `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`;
    const trip = (id: string, route: string, stops: [string, number][]) => {
      trips.push(`${route},5140L,${id}`);
      stops.forEach(([stop, m], i) =>
        b.stopTimeLine(`${id},${hhmm(m)},${hhmm(m)},${stop},${i + 1}`),
      );
    };
    for (let i = 0; i < 6; i++) {
      const m = 22 * 60 - 7 + i * 10; // Gavà at 22:03, 22:13 ... 22:53
      trip(`5140L${28200 + i}R2S`, '51T0007R2S', [
        ['71705', m],
        ['71706', m + 10],
        ['71801', m + 23],
      ]);
    }
    for (let i = 0; i < 4; i++) {
      const m = 22 * 60 - 10 + i * 15; // Gavà at 22:05, 22:20, 22:35, 22:50
      trip(`5140L${28300 + i}R2S`, '51T0007R2S', [
        ['71801', m],
        ['71706', m + 15],
        ['71705', m + 25],
      ]);
    }
    trip('5140L25400R2N', '51T0003R2N', [
      ['71706', 22 * 60 + 30],
      ['72400', 22 * 60 + 50],
    ]);
    b.trips(trips.join('\n'));
    const c = ctx({ timetable: b.build() });

    const r = dep({ from: 'Gavà', after: '22:00', before: '23:00', pick: 'all' }, c);
    expect(r).toMatchObject({ total: 11, shown: 'all 11' });
    const byLine = r.by_line as {
      line: string;
      towards: string;
      trains: number;
      every_min?: number;
    }[];
    expect(byLine).toEqual([
      expect.objectContaining({
        line: 'R2S',
        towards: 'Barcelona-Sants',
        trains: 6,
        every_min: 10,
      }),
      expect.objectContaining({ line: 'R2S', towards: 'Castelldefels', trains: 4, every_min: 15 }),
      expect.objectContaining({ line: 'R2N', towards: 'Aeroport', trains: 1 }),
    ]);
    expect(byLine[2]).not.toHaveProperty('every_min'); // one train is not a frequency
    // The counts per line add up to the rows, line by line.
    for (const line of ['R2S', 'R2N']) {
      const rows = r.trains.filter((t) => t.line === line).length;
      const summed = byLine.filter((s) => s.line === line).reduce((n, s) => n + s.trains, 0);
      expect(summed).toBe(rows);
    }
    // Three directions: no top-level gap mixing them (it would say "every 5 min").
    expect(r).not.toHaveProperty('every_min');
    // One line, both directions: still no top-level gap; per direction only.
    const r2s = dep({ from: 'Gavà', line: 'R2S', after: '22:00', before: '23:00', pick: 'all' }, c);
    expect(r2s).not.toHaveProperty('every_min');
    expect((r2s.by_line as { every_min?: number }[]).map((s) => s.every_min)).toEqual([10, 15]);
    // To a destination, one way only: the top-level gap is that direction's.
    expect(dep({ from: 'Gavà', to: 'Sants', after: '22:00', pick: 'all' }, c)).toMatchObject({
      total: 6,
      every_min: 10,
    });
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
  const STORED =
    /^07:25: your earlier answer was checked with this data; live values .* as of 07:25/;

  it('F27: departures keeps the timetable facts and the live values as of when it ran', () => {
    const full = dep({ from: 'castelldefels', to: 'sants' });
    const kept = compactForHistory(full, NOW) as Res;
    expect(kept).toMatchObject({
      from: 'Castelldefels',
      day: '2026-12-07 Mon',
      total: full.total,
      feed: { live_data: 'ok' },
      alerts: [{ text: 'Retrasos por una avería en Gavà.' }],
      stored: expect.stringMatching(STORED),
    });
    expect(kept.trains[0]).toEqual({
      line: 'R2S',
      train: '28015',
      towards: 'Barcelona-Sants',
      departs: '07:32',
      arrives: '07:55',
      to: 'Barcelona-Sants',
      live: '+8 min',
      expected_departure: '07:40',
      expected_arrival: '08:03',
    });
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(1600);
  });

  it('F27: line_status keeps its counts, worst delays and alerts, with long texts shortened', () => {
    const long = `Obras entre Gavà y Castelldefels: ${'servicio alternativo por carretera. '.repeat(10)}`;
    const snap = snapshot();
    snap.alerts.set('LONG', alert({ id: 'LONG', text: long }));
    const full = run('line_status', { line: 'R2S' }, ctx({ snapshot: snap })).result;
    const kept = compactForHistory(full, NOW) as Record<string, unknown>;
    expect(kept).toMatchObject({
      line: 'R2S',
      feed: { live_data: 'ok' },
      trains_running: 1,
      late_5min_or_more: 1,
      cancelled: 0,
      worst_delays: [{ train: '28015', delay_min: 8 }],
      alerts: [{ text: 'Retrasos por una avería en Gavà.' }, { kind: expect.any(String) }],
      stored: expect.stringMatching(STORED),
    });
    const text = (kept.alerts as { text: string }[])[1]!.text;
    expect(text.length).toBeLessThanOrEqual(80);
    expect(text).toMatch(/^Obras entre Gavà y Castelldefels: .*…$/);
  });

  it('F27: plan_journey keeps live legs, the connection warning and the feed', () => {
    const full = run('plan_journey', { from: 'Castelldefels', to: 'Aeroport' }).result;
    const kept = compactForHistory(full, NOW) as Record<string, unknown>;
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(1600);
    expect(kept).toMatchObject({
      feed: { live_data: 'ok' },
      stored: expect.stringMatching(STORED),
    });
    // Over the cap, later journeys go first; the one the answer led with stays, live values included.
    expect((kept.journeys as unknown[])[0]).toMatchObject({
      departs: '07:32',
      connection: expect.stringMatching(/^missed with live delays/),
      legs: [{ live: '+8 min', expected_arrival: '08:03' }, { departs: '08:02' }],
    });
    // The feed outage is kept too: the stored copy never reads as "no incidents".
    const down = ctx({ snapshot: null, feedDownSince: NOW.getTime() - 300_000 });
    const keptDown = compactForHistory(
      run('plan_journey', { from: 'Castelldefels', to: 'Sants' }, down).result,
      NOW,
    );
    expect(keptDown).toMatchObject({
      feed: { live_data: 'unavailable', since: '07:20' },
      alerts: expect.stringMatching(/^unknown/),
    });
  });

  it('stays under the cap, keeping the end of a "last" list', () => {
    const last = dep({ from: 'Gavà', pick: 'last' });
    const kept = compactForHistory(last, NOW, 800) as Res;
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(800);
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
