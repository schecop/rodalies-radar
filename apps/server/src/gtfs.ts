/**
 * Static GTFS I/O: download Renfe's Cercanías zip (at most once a day) and stream it into the
 * pure timetable builder from `@rodalies-radar/core`.
 */
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Unzip, UnzipInflate } from 'fflate';
import { createTimetableBuilder, type Timetable } from '@rodalies-radar/core';

export const STATIC_GTFS_URL =
  'https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip';
const ONE_DAY_MS = 24 * 3600 * 1000;

/** Downloads the zip when the local copy is missing or older than a day. Returns its path. */
export async function ensureStaticGtfs(
  dir: string,
  { maxAgeMs = ONE_DAY_MS, fetchImpl = fetch } = {},
): Promise<{ path: string; downloaded: boolean; fetchedAt: Date }> {
  const path = join(dir, 'fomento_transit.zip');
  const existing = await stat(path).catch(() => null);
  if (existing && Date.now() - existing.mtimeMs < maxAgeMs) {
    return { path, downloaded: false, fetchedAt: existing.mtime };
  }
  try {
    const res = await fetchImpl(STATIC_GTFS_URL, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('not a zip');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    return { path, downloaded: true, fetchedAt: new Date() };
  } catch (error) {
    // A stale timetable is still a timetable: keep it, but say how old it is.
    if (existing) {
      console.warn(
        `static GTFS refresh failed (${String(error)}); using the copy from ${existing.mtime.toISOString()}`,
      );
      return { path, downloaded: false, fetchedAt: existing.mtime };
    }
    throw error;
  }
}

const SMALL_FILES = ['routes.txt', 'calendar.txt', 'stops.txt', 'trips.txt'] as const;

/**
 * Streams the zip once: small files are collected as text, stop_times.txt (~276 MB) goes line
 * by line into the builder. The zip lists stop_times before trips, so stop_times lines are
 * buffered only for Rodalies rows (cheap prefix check) until trips are known.
 */
export async function loadTimetable(zipPath: string): Promise<Timetable> {
  const builder = createTimetableBuilder();
  const texts = new Map<string, string>();
  const stopTimeLines: string[] = [];
  let stopTimesHeader: string | null = null;

  await new Promise<void>((resolve, reject) => {
    const unzip = new Unzip((file) => {
      const name = file.name.split('/').pop()!;
      const decoder = new TextDecoder();
      if ((SMALL_FILES as readonly string[]).includes(name)) {
        let text = '';
        file.ondata = (err, chunk, final) => {
          if (err) return reject(err);
          text += decoder.decode(chunk, { stream: !final });
          if (final) texts.set(name, text);
        };
        file.start();
      } else if (name === 'stop_times.txt') {
        let rest = '';
        file.ondata = (err, chunk, final) => {
          if (err) return reject(err);
          const lines = (rest + decoder.decode(chunk, { stream: !final })).split('\n');
          rest = final ? '' : lines.pop()!;
          for (const line of lines) {
            if (stopTimesHeader === null) stopTimesHeader = line;
            else if (line.startsWith('51')) stopTimeLines.push(line);
          }
        };
        file.start();
      }
    });
    unzip.register(UnzipInflate);
    createReadStream(zipPath)
      .on('data', (chunk) => unzip.push(chunk as Uint8Array))
      .on('end', () => {
        unzip.push(new Uint8Array(0), true);
        resolve();
      })
      .on('error', reject);
  });

  for (const name of SMALL_FILES) {
    if (!texts.has(name)) throw new Error(`static GTFS: ${name} missing from the zip`);
  }
  builder.routes(texts.get('routes.txt')!);
  builder.calendar(texts.get('calendar.txt')!);
  builder.stops(texts.get('stops.txt')!);
  builder.trips(texts.get('trips.txt')!);
  if (stopTimesHeader === null) throw new Error('static GTFS: stop_times.txt missing');
  builder.stopTimeLine(stopTimesHeader);
  for (const line of stopTimeLines) builder.stopTimeLine(line);
  return builder.build();
}
