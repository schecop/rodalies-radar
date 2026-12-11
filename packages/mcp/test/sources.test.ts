import { existsSync } from 'node:fs';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedRenfeTimetable } from '../src/sources.ts';

afterEach(() => vi.unstubAllGlobals());

describe('daily timetable cache', () => {
  it('downloads Renfe’s zip once per timetable day and drops older copies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rr-mcp-'));
    await writeFile(join(dir, 'renfe-gtfs-20261206.zip'), 'old');
    // A zip signature with no content: the download is stored, then loading it fails.
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])));
    vi.stubGlobal('fetch', fetchMock);
    const load = cachedRenfeTimetable(dir);

    await expect(load('20261207')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await readdir(dir)).toEqual(['renfe-gtfs-20261207.zip']);

    await expect(load('20261207')).rejects.toThrow(); // same day: read from disk
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, 'renfe-gtfs-20261207.zip'))).toBe(true);
  });
});
