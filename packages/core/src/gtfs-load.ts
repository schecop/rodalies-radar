/**
 * Static GTFS loading, pure of storage: turn Renfe's Cercanías zip (bytes or a stream of chunks)
 * into a `Timetable`, and download it. No filesystem, database or Telegram here, so the bot (which
 * keeps files and loads in a worker) and the MCP server (which keeps it in memory) share it.
 */
import { Unzip, UnzipInflate } from 'fflate';
import { madridClock } from './departures.ts';
import { RODALIES, type Network } from './network.ts';
import { createTimetableBuilder, type Timetable } from './static.ts';

export const STATIC_GTFS_URL =
  'https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip';

const SMALL_FILES = ['routes.txt', 'calendar.txt', 'stops.txt'] as const;
/** Big files, streamed line by line into the builder. */
const STREAMED = { 'stop_times.txt': 'stopTimeLine', 'trips.txt': 'tripLine' } as const;

export type ZipSource = Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>;

/**
 * Streams the zip once. Small files are collected as text; stop_times.txt (~276 MB) and
 * trips.txt (~20 MB) go line by line into the builder, which keeps Rodalies rows only and
 * accepts the files in any order. A missing file or a corrupt zip is an error, never a partial
 * timetable.
 */
export async function loadTimetableFromZip(
  source: ZipSource,
  network: Network = RODALIES,
): Promise<Timetable> {
  const builder = createTimetableBuilder(network);
  const texts = new Map<string, string>();
  const seen = new Set<string>();
  let failure: Error | null = null;

  const unzip = new Unzip((file) => {
    const name = file.name.split('/').pop()!;
    const decoder = new TextDecoder();
    if ((SMALL_FILES as readonly string[]).includes(name)) {
      let text = '';
      file.ondata = (err, chunk, final) => {
        if (err) {
          failure ??= err;
          return;
        }
        text += decoder.decode(chunk, { stream: !final });
        if (final) texts.set(name, text);
      };
      file.start();
    } else if (name in STREAMED) {
      const feed = STREAMED[name as keyof typeof STREAMED];
      seen.add(name);
      let rest = '';
      file.ondata = (err, chunk, final) => {
        if (err) {
          failure ??= err;
          return;
        }
        try {
          const lines = (rest + decoder.decode(chunk, { stream: !final })).split('\n');
          rest = final ? '' : lines.pop()!;
          for (const line of lines) if (line.trim()) builder[feed](line);
        } catch (error) {
          failure ??= error as Error;
        }
      };
      file.start();
    }
  });
  unzip.register(UnzipInflate);

  const push = (chunk: Uint8Array) => {
    unzip.push(chunk);
    if (failure) throw failure;
  };
  if (source instanceof Uint8Array) {
    // One buffer: feed it in slices so a streamed file never decodes as one huge string.
    const SLICE = 1 << 20;
    for (let i = 0; i < source.length; i += SLICE) push(source.subarray(i, i + SLICE));
  } else {
    for await (const chunk of source) push(chunk);
  }
  unzip.push(new Uint8Array(0), true);
  if (failure) throw failure;

  for (const name of SMALL_FILES) {
    if (!texts.has(name)) throw new Error(`static GTFS: ${name} missing from the zip`);
  }
  for (const name of Object.keys(STREAMED)) {
    if (!seen.has(name)) throw new Error(`static GTFS: ${name} missing from the zip`);
  }
  builder.routes(texts.get('routes.txt')!);
  builder.calendar(texts.get('calendar.txt')!);
  builder.stops(texts.get('stops.txt')!);
  return builder.build();
}

export interface FetchStaticGtfsOptions {
  fetch?: typeof fetch;
  url?: string;
  timeoutMs?: number;
}

/**
 * Downloads Renfe's static GTFS zip. Any failure (network, timeout, HTTP status, a body that is
 * not a zip) throws: callers say "timetable not available", never serve an empty timetable.
 */
export async function fetchStaticGtfs(options: FetchStaticGtfsOptions = {}): Promise<Uint8Array> {
  const doFetch = options.fetch ?? fetch;
  const url = options.url ?? STATIC_GTFS_URL;
  let res: Response;
  try {
    res = await doFetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 120_000) });
  } catch (error) {
    throw new Error(
      `static GTFS download failed: ${(error as Error).name === 'TimeoutError' ? 'timeout' : String(error)}`,
      { cause: error },
    );
  }
  if (!res.ok) throw new Error(`static GTFS download failed: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('static GTFS download is not a zip');
  return bytes;
}

/** Renfe publishes around 04:08 Madrid time; refresh a little later. */
const REFRESH_AT_MADRID_SEC = 5 * 3600 + 15 * 60;

/** Milliseconds from `now` to the next 05:15 in Madrid: when a loaded timetable is a day old. */
export function msUntilNextRefresh(now: Date): number {
  const { seconds } = madridClock(now);
  let wait = REFRESH_AT_MADRID_SEC - seconds;
  if (wait <= 0) wait += 24 * 3600;
  return wait * 1000;
}
