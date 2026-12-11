import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { RODALIES, msUntilNextRefresh } from '@rodalies-radar/core';
import { TimetableService } from '../src/gtfs.ts';

// Renfe's zip layout, tiny: train 25484 (R2S) Castelldefels → Sants on 4 and 5 Dec.
function zip(stopTimes: string): Uint8Array {
  return zipSync({
    'routes.txt': strToU8('route_id,route_short_name\n51T0007R2S,R2S\n'),
    'calendar.txt': strToU8(
      'service_id,start_date,end_date\n5137V,20261204,20261204\n5138S,20261205,20261205\n',
    ),
    'stops.txt': strToU8(
      'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n',
    ),
    // stop_times before trips, as in Renfe's zip.
    'stop_times.txt': strToU8(
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' + stopTimes,
    ),
    'trips.txt': strToU8(
      'route_id,service_id,trip_id\n51T0007R2S,5137V,5137V25484R2S\n51T0007R2S,5138S,5138S25484R2S\n',
    ),
  });
}
const both = (day2: string) =>
  `5137V25484R2S,09:25:00,09:25:00,71705,1\n5137V25484R2S,09:50:00,09:50:00,71801,2\n${day2}`;
const NORMAL = both(
  '5138S25484R2S,09:25:00,09:25:00,71705,1\n5138S25484R2S,09:50:00,09:50:00,71801,2\n',
);
const FROM_GAVA = both(
  '5138S25484R2S,09:29:00,09:29:00,71706,1\n5138S25484R2S,09:50:00,09:50:00,71801,2\n',
);

function fakeRenfe(...files: (Uint8Array | 'down')[]) {
  let i = 0;
  return (async () => {
    const f = files[Math.min(i++, files.length - 1)]!;
    if (f === 'down') return new Response('Request Rejected', { status: 503 });
    return new Response(f as Uint8Array<ArrayBuffer>, { status: 200 });
  }) as unknown as typeof fetch;
}

describe('TimetableService', () => {
  it('downloads on first start, ignores an identical file, and diffs a new one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gtfs-'));
    const seen: string[][] = [];
    const staged: Date[] = [];
    const service = new TimetableService(dir, {
      network: RODALIES,
      fetchImpl: fakeRenfe(zip(NORMAL), zip(NORMAL), zip(FROM_GAVA), 'down'),
      onChanges: (changes) => void seen.push(changes.map((c) => `${c.kind} ${c.trainNumber}`)),
      onBeforeCommit: (_changes, _timetable, readAt) => void staged.push(readAt),
      log: () => {},
      inWorker: false,
    });
    await service.start();
    expect(service.timetable.schedules.size).toBe(1);

    expect(await service.refresh()).toEqual([]);
    expect(seen).toEqual([[]]);

    // fromDate is "today" in Madrid, so only check the change exists when 5 Dec is not past.
    const changes = await service.refresh();
    expect(service.fetchedAt).toEqual(staged[0]);
    expect(service.timetable.schedules.size).toBe(2);
    expect((await readdir(dir)).sort()).toEqual([
      'fomento_transit.prev.zip',
      'fomento_transit.zip',
    ]);
    if (new Date() < new Date('2026-12-05T23:00:00Z')) {
      expect(changes.map((c) => [c.kind, c.dates])).toEqual([['changed', ['20261205']]]);
      expect(seen).toEqual([[], ['changed 25484']]);
    }

    // Renfe down: the refresh fails loudly, the timetable in use stays.
    await expect(service.refresh()).rejects.toThrow(/503/);
    expect(service.lastError).toMatch(/503/);
    expect(service.timetable.schedules.size).toBe(2);
  });

  it('schedules the nightly refresh for 05:15 Madrid time', () => {
    expect(msUntilNextRefresh(new Date('2026-12-04T03:00:00Z'))).toBe(75 * 60_000); // 04:00 CET
    expect(msUntilNextRefresh(new Date('2026-12-04T19:00:00Z'))).toBe((9 * 60 + 15) * 60_000); // 20:00 CET
  });

  it('keeps the previous timetable if pending changes cannot be persisted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gtfs-pending-'));
    const service = new TimetableService(dir, {
      network: RODALIES,
      fetchImpl: fakeRenfe(zip(NORMAL), zip(FROM_GAVA)),
      onBeforeCommit: () => {
        throw new Error('pending storage unavailable');
      },
      log: () => {},
      inWorker: false,
    });
    await service.start();
    await expect(service.refresh()).rejects.toThrow('pending storage unavailable');
    expect(service.timetable.schedules.size).toBe(1);
    expect(await readdir(dir)).toContain('fomento_transit.zip');
    expect(await readdir(dir)).not.toContain('fomento_transit.prev.zip');
  });
});
