// The MCP server with no network: a three-station synthetic timetable (Mon 7 Dec 2026) and a fake
// live feed, spoken to over the real stdio transport (JSON-RPC lines on in-memory streams). The
// tools' logic is tested in core; here, what this package adds: registration, loading the
// timetable once, caching live data, and what it answers when a source fails.
import { PassThrough } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import {
  FeedUnavailableError,
  createTimetableBuilder,
  type Alert,
  type Snapshot,
  type Timetable,
} from '@rodalies-radar/core';
import { describe, expect, it, vi } from 'vitest';
import { createRodaliesServer } from '../src/server.ts';
import { timetableDay, type Loaders } from '../src/sources.ts';

function syntheticTimetable(): Timetable {
  const b = createTimetableBuilder();
  b.routes('route_id\n51T0007R2S\n');
  b.calendar('service_id,start_date,end_date\n5140L,20261207,20261207');
  b.stops(
    'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n',
  );
  b.trips('route_id,service_id,trip_id\n51T0007R2S,5140L,5140L28015R2S');
  b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
  b.stopTimeLine('5140L28015R2S,07:32:00,07:32:00,71705,1');
  b.stopTimeLine('5140L28015R2S,07:42:00,07:42:00,71706,2');
  b.stopTimeLine('5140L28015R2S,07:55:00,07:55:00,71801,3');
  return b.build();
}

const NOW = new Date('2026-12-07T07:25:00+01:00');
const sec = (d: Date) => d.getTime() / 1000;

const alert: Alert = {
  id: 'INC',
  version: 'v',
  text: 'Retrasos por una avería en Gavà.',
  lines: ['R2S'],
  routeIds: [],
  stopIds: [],
  taggedAllLines: false,
  start: sec(NOW) - 600,
  end: null,
};

/** Train 28015 running 8 minutes late, and an incident at Gavà. */
const liveAt = (at: Date): Snapshot => ({
  feedTimestamp: sec(at) - 20,
  alertsTimestamp: sec(at) - 20,
  alerts: new Map([['INC', alert]]),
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
});

async function start(over: Partial<Loaders> = {}) {
  const clock = { now: NOW };
  const loaders: Loaders = {
    timetable: vi.fn(async () => syntheticTimetable()),
    live: vi.fn(async () => liveAt(clock.now)),
    now: () => clock.now,
    ...over,
  };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  await createRodaliesServer(loaders).connect(new StdioServerTransport(stdin, stdout));

  let buffer = '';
  const waiting = new Map<number, (msg: { result?: unknown; error?: unknown }) => void>();
  stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const msg = JSON.parse(buffer.slice(0, nl)) as { id?: number; result?: unknown };
      buffer = buffer.slice(nl + 1);
      if (msg.id !== undefined) waiting.get(msg.id)?.(msg);
    }
  });
  let nextId = 1;
  const rpc = (method: string, params?: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON-RPC results, read loosely
    new Promise<any>((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, (msg) =>
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result),
      );
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '0' },
  });
  stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await rpc('tools/call', { name, arguments: args });
    return {
      isError: r.isError === true,
      json: JSON.parse(r.content[0].text),
      source: r.content[1]?.text,
    };
  };
  return { loaders, clock, rpc, tool, init };
}

describe('rodalies MCP server over stdio', () => {
  it('introduces itself as unofficial and lists five read-only tools with core’s schemas', async () => {
    const { rpc, init } = await start();
    expect(init.serverInfo).toMatchObject({ name: 'rodalies', version: '0.1.0' });
    expect(init.instructions).toMatch(/Unofficial, not affiliated with Renfe/);
    const { tools } = await rpc('tools/list');
    expect(tools.map((t: { name: string }) => t.name)).toEqual([
      'find_station',
      'departures',
      'plan_journey',
      'line_status',
      'line_alerts',
    ]);
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true });
    const departures = tools.find((t: { name: string }) => t.name === 'departures');
    expect(departures.inputSchema.properties).toHaveProperty('from');
  });

  it('answers departures with live delays and the incident, and credits Renfe', async () => {
    const { tool } = await start();
    const r = await tool('departures', { from: 'Castelldefels', to: 'Sants' });
    expect(r.isError).toBe(false);
    const text = JSON.stringify(r.json);
    expect(text).toContain('28015');
    expect(text).toContain('Gavà');
    expect(r.source).toMatch(/Renfe open data.*CC BY 4\.0/);
  });

  it('loads the timetable once per day and asks Renfe for live data at most every 30 s', async () => {
    const { tool, loaders, clock } = await start();
    await tool('departures', { from: 'Castelldefels', to: 'Sants' });
    await tool('line_status', { line: 'R2S' });
    expect(loaders.timetable).toHaveBeenCalledTimes(1);
    expect(loaders.timetable).toHaveBeenCalledWith('20261207');
    expect(loaders.live).toHaveBeenCalledTimes(1);
    clock.now = new Date(NOW.getTime() + 31_000);
    await tool('line_status', { line: 'R2S' });
    expect(loaders.live).toHaveBeenCalledTimes(2);
    await tool('find_station', { query: 'Gava' }); // no live data needed
    expect(loaders.live).toHaveBeenCalledTimes(2);
  });

  it('says live data is unavailable when the feed is down, never "no incidents"', async () => {
    const { tool } = await start({
      live: async () => {
        throw new FeedUnavailableError('alerts', 'timeout');
      },
    });
    const r = await tool('line_alerts', { line: 'R2S' });
    expect(JSON.stringify(r.json)).toMatch(/unavailable/i);
    expect(JSON.stringify(r.json)).not.toContain('Gavà.');
  });

  it('treats a feed older than 3 minutes as unavailable', async () => {
    const { tool } = await start({
      live: async () => liveAt(new Date(NOW.getTime() - 5 * 60_000)),
    });
    const r = await tool('line_alerts', { line: 'R2S' });
    expect(JSON.stringify(r.json)).toMatch(/unavailable/i);
  });

  it('reports a missing timetable as such, and hides unexpected errors’ details', async () => {
    const down = await start({
      timetable: async () => {
        throw new Error('ECONNRESET at https://internal');
      },
    });
    const r = await down.tool('departures', { from: 'Castelldefels', to: 'Sants' });
    expect(r).toMatchObject({ isError: true, json: { type: 'timetable_unavailable' } });
    expect(JSON.stringify(r.json)).not.toContain('internal');
  });

  it('changes timetable day at 05:15 Madrid', () => {
    expect(timetableDay(new Date('2026-12-07T05:14:00+01:00'))).toBe('20261206');
    expect(timetableDay(new Date('2026-12-07T05:15:00+01:00'))).toBe('20261207');
  });
});
