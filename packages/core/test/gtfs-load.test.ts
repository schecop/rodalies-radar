import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { RODALIES, fetchStaticGtfs, loadTimetableFromZip } from '../src/index.ts';

const FILES = {
  'routes.txt': 'route_id,route_short_name\n51T0007R2S,R2S\n',
  'calendar.txt':
    'service_id,start_date,end_date\n5137V,20261204,20261204\n5138S,20261205,20261205\n',
  'stops.txt':
    'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71801,Barcelona-Sants,0,0\n',
  // stop_times before trips, as in Renfe's zip.
  'stop_times.txt':
    'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n5137V25484R2S,09:25:00,09:25:00,71705,1\n5137V25484R2S,09:50:00,09:50:00,71801,2\n',
  'trips.txt': 'route_id,service_id,trip_id\n51T0007R2S,5137V,5137V25484R2S\n',
};

function zip(omit?: keyof typeof FILES): Uint8Array {
  const entries = Object.entries(FILES).filter(([name]) => name !== omit);
  return zipSync(Object.fromEntries(entries.map(([name, text]) => [name, strToU8(text)])));
}

describe('loadTimetableFromZip', () => {
  it('builds the timetable from the zip bytes', async () => {
    const tt = await loadTimetableFromZip(zip(), RODALIES);
    expect(tt.schedules.size).toBe(1);
    expect(tt.stations.get('71801')?.name).toBe('Barcelona-Sants');
    expect(tt.firstServiceDate).toBe('20261204');
    // Only 5137V has a trip: the covered days come from the services with trips.
    expect(tt.lastServiceDate).toBe('20261204');
  });

  it('builds the same timetable from a stream of small chunks (the bot reads a file)', async () => {
    const bytes = zip();
    async function* chunks() {
      for (let i = 0; i < bytes.length; i += 37) yield bytes.subarray(i, i + 37);
    }
    const tt = await loadTimetableFromZip(chunks(), RODALIES);
    expect(tt.schedules.size).toBe(1);
    expect(tt.stations.size).toBe(2);
  });

  it('a file missing from the zip is an error, never an empty timetable', async () => {
    await expect(loadTimetableFromZip(zip('trips.txt'), RODALIES)).rejects.toThrow(
      'trips.txt missing',
    );
    await expect(loadTimetableFromZip(zip('stops.txt'), RODALIES)).rejects.toThrow(
      'stops.txt missing',
    );
  });

  it('bytes that are not a zip are an error', async () => {
    await expect(loadTimetableFromZip(strToU8('<html>Request Rejected</html>'))).rejects.toThrow();
  });
});

describe('fetchStaticGtfs', () => {
  const answer = (res: Response | Error) =>
    (async () => {
      if (res instanceof Error) throw res;
      return res;
    }) as unknown as typeof fetch;

  it('returns the zip bytes', async () => {
    const bytes = zip();
    const got = await fetchStaticGtfs({
      fetch: answer(new Response(bytes as Uint8Array<ArrayBuffer>)),
    });
    expect(got).toEqual(bytes);
  });

  it('an HTTP error, a network failure and a non-zip body all throw', async () => {
    await expect(
      fetchStaticGtfs({ fetch: answer(new Response('Request Rejected', { status: 503 })) }),
    ).rejects.toThrow('HTTP 503');
    await expect(
      fetchStaticGtfs({ fetch: answer(new Response('<html>blocked</html>', { status: 200 })) }),
    ).rejects.toThrow('not a zip');
    await expect(fetchStaticGtfs({ fetch: answer(new TypeError('fetch failed')) })).rejects.toThrow(
      'download failed',
    );
  });
});
