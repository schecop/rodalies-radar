import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOLS,
  MCP_TOOLS,
  RODALIES,
  createTimetableBuilder,
  runTool,
  type Alert,
  type Snapshot,
  type ToolContext,
} from '../src/index.ts';

/** R2S Castelldefels → Gavà → Sants and R2N Sants → Aeroport, Monday 7 Dec 2026. */
function timetable() {
  const b = createTimetableBuilder();
  b.routes('route_id\n51T0007R2S\n51T0003R2N\n51T0004R4\n');
  b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
  b.stops(
    'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n72400,Aeroport,0,0\n79000,Martorell,0,0\n',
  );
  b.trips(
    'route_id,service_id,trip_id\n51T0007R2S,5140L,5140L28001R2S\n51T0003R2N,5140L,5140L25001R2N\n51T0004R4,5140L,5140L30001R4',
  );
  b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
  for (const l of [
    '5140L28001R2S,08:00:00,08:00:00,71705,1',
    '5140L28001R2S,08:10:00,08:10:00,71706,2',
    '5140L28001R2S,08:23:00,08:23:00,71801,3',
    '5140L25001R2N,08:30:00,08:30:00,71801,1',
    '5140L25001R2N,08:47:00,08:47:00,72400,2',
    '5140L30001R4,08:00:00,08:00:00,79000,1',
    '5140L30001R4,08:30:00,08:30:00,71801,2',
  ])
    b.stopTimeLine(l);
  return b.build();
}

const NOW = new Date('2026-12-07T07:25:00+01:00');
const sec = NOW.getTime() / 1000;

const alert = (over: Partial<Alert>): Alert => ({
  id: 'A',
  version: 'v',
  text: '',
  lines: ['R2S'],
  routeIds: [],
  stopIds: [],
  taggedAllLines: false,
  start: sec - 600,
  end: null,
  ...over,
});

const alerts: Alert[] = [
  alert({ id: 'LIVE_GAVA', text: 'Retrasos por una avería en Gavà.' }),
  alert({ id: 'LIVE_NOSTATION', text: 'Circulación lenta por viento.' }),
  alert({ id: 'LIVE_AERO', text: 'Incidencia entre Sants y Aeroport.', lines: ['R2N'] }),
  alert({
    id: 'PLANNED_R2S',
    text: 'Obras en la vía a partir del 10 de diciembre en Castelldefels.',
  }),
  alert({ id: 'LIVE_R4', text: 'Incidencia en Martorell.', lines: ['R4'] }),
  // Renfe tags this one to every line; it names only R4.
  alert({
    id: 'ALL',
    text: 'Aviso para la R4.',
    lines: ['R1', 'R2S', 'R4'],
    taggedAllLines: true,
  }),
];

const snapshot = (): Snapshot => ({
  feedTimestamp: sec - 20,
  alerts: new Map(alerts.map((a) => [a.id, a])),
  trains: new Map(),
});

const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  timetable: timetable(),
  network: RODALIES,
  snapshot: snapshot(),
  feedDownSince: null,
  now: NOW,
  myTrips: [],
  ...over,
});

type Res = {
  live: { text: string; lines: string[]; kind: string }[];
  planned: { text: string }[];
  live_total: number;
  planned_total: number;
  [k: string]: unknown;
};
const run = (input: unknown, c = ctx()) => runTool('line_alerts', input, c, MCP_TOOLS);
const ok = (input: unknown, c = ctx()) => {
  const out = run(input, c);
  if (out.isError) throw new Error(JSON.stringify(out.result));
  return out.result as Res;
};
const ids = (r: Res) => [...r.live, ...r.planned].map((a) => a.text);

describe('line_alerts', () => {
  it('is offered over MCP but not to the bot, and the bot cannot run it', () => {
    expect(MCP_TOOLS.map((t) => t.name)).toEqual([
      'find_station',
      'departures',
      'plan_journey',
      'line_status',
      'line_alerts',
    ]);
    expect(AGENT_TOOLS.map((t) => t.name)).not.toContain('line_alerts');
    expect(runTool('line_alerts', {}, ctx()).isError).toBe(true);
  });

  it('whole network: every alert, split into live incidents and planned works', () => {
    const r = ok({});
    expect(r.live_total).toBe(5);
    expect(r.planned_total).toBe(1);
    expect(r.planned[0]!.text).toContain('Obras');
    expect(r.feed).toMatchObject({ live_data: 'ok' });
  });

  it('a line: only that line, and an alert tagged to every line only if its text names the line', () => {
    const r2s = ok({ line: 'r2s' });
    expect(r2s.line).toBe('R2S');
    expect(ids(r2s)).toEqual(
      expect.arrayContaining(['Retrasos por una avería en Gavà.', 'Circulación lenta por viento.']),
    );
    expect(ids(r2s).join()).not.toContain('Martorell');
    expect(ids(r2s)).not.toContain('Aviso para la R4.');
    expect(ids(ok({ line: 'R4' }))).toEqual(
      expect.arrayContaining(['Incidencia en Martorell.', 'Aviso para la R4.']),
    );
  });

  it('a section: same relevance rule as the warnings, both directions', () => {
    // Castelldefels ↔ Gavà: the Gavà incident and the one naming no station; not the Sants-Aeroport
    // one (R2N, outside the section), and the planned works at Castelldefels go to planned.
    const r = ok({ from: 'Castelldefels', to: 'Gavà' });
    expect(r).toMatchObject({ from: 'Castelldefels', to: 'Gavà', lines_on_section: ['R2S'] });
    expect(r.live.map((a) => a.text).sort()).toEqual([
      'Circulación lenta por viento.',
      'Retrasos por una avería en Gavà.',
    ]);
    expect(r.planned.map((a) => a.text)).toEqual([
      'Obras en la vía a partir del 10 de diciembre en Castelldefels.',
    ]);
    // The reverse direction gives the same answer.
    expect(ids(ok({ from: 'Gavà', to: 'Castelldefels' })).sort()).toEqual(ids(r).sort());
  });

  it('a section away from an alert does not list it', () => {
    const r = ok({ from: 'Sants', to: 'Aeroport' });
    expect(r.live.map((a) => a.text)).toEqual(['Incidencia entre Sants y Aeroport.']);
    expect(r.planned_total).toBe(0);
  });

  it('feed down: says so, never an empty list', () => {
    const down = ctx({
      snapshot: null,
      feedDownSince: new Date('2026-12-07T07:10:00+01:00').getTime(),
    });
    const r = ok({ line: 'R2S' }, down);
    expect(r.feed).toMatchObject({ live_data: 'unavailable', since: '07:10' });
    expect(r).not.toHaveProperty('live');
    expect(r).not.toHaveProperty('planned');
    expect(ok({ from: 'Castelldefels', to: 'Gavà' }, down)).not.toHaveProperty('live');
  });

  it('F41: an alert tagged to every line says "all", never a cut list without the line asked', () => {
    // 11 Dec 2026: an R2 notice tagged to 19 lines came out as "R1, R11, R13, R14, R15, R16".
    const many = ['R1', 'R11', 'R13', 'R14', 'R15', 'R16', 'R2', 'R3', 'R4', 'R7'];
    const c = ctx({
      snapshot: {
        feedTimestamp: sec,
        alertsTimestamp: sec,
        alerts: new Map([
          [
            'ALL',
            alert({ id: 'ALL', text: 'Aviso para la R4.', lines: many, taggedAllLines: true }),
          ],
          ['TWO', alert({ id: 'TWO', text: 'Obras en Martorell.', lines: ['R4', 'R7'] })],
        ]),
        trains: new Map(),
      },
    });
    const r = ok({ line: 'R4' }, c);
    const texts = [...r.live, ...r.planned] as { text: string; lines: unknown }[];
    expect(texts.find((a) => a.text === 'Aviso para la R4.')?.lines).toBe('all');
    expect(texts.find((a) => a.text === 'Obras en Martorell.')?.lines).toEqual(['R4', 'R7']);
  });

  it('bad input is an error result, not an empty answer', () => {
    expect(run({ from: 'Gavà' })).toMatchObject({ isError: true });
    expect(run({ to: 'Gavà' })).toMatchObject({ isError: true });
    expect(run({ line: 'R99' })).toMatchObject({ isError: true });
    expect(run({ line: 'R4', from: 'Castelldefels', to: 'Gavà' })).toMatchObject({
      isError: true,
    });
    expect(run({ from: 'Atlantis', to: 'Gavà' })).toMatchObject({ isError: true });
    // No direct line between the ends: a clear error, not a silent empty list.
    expect(run({ from: 'Castelldefels', to: 'Aeroport' })).toMatchObject({ isError: true });
  });
});
