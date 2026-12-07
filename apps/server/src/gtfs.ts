/**
 * Static GTFS I/O: download Renfe's Cercanías zip, stream it into the pure timetable builder
 * from `@rodalies-radar/core`, and refresh it every night, comparing the new file with the old
 * one so schedule changes (works, new variants) can reach the users they affect.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Unzip, UnzipInflate } from 'fflate';
import {
  createTimetableBuilder,
  diffTimetables,
  madridClock,
  type Network,
  type ScheduleChange,
  type Timetable,
} from '@rodalies-radar/core';

export const STATIC_GTFS_URL =
  'https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip';
const ONE_DAY_MS = 24 * 3600 * 1000;
/** Renfe publishes around 04:08 Madrid time; refresh a little later. */
const REFRESH_AT_MADRID_SEC = 5 * 3600 + 15 * 60;
const RETRY_MS = 3600 * 1000;

const SMALL_FILES = ['routes.txt', 'calendar.txt', 'stops.txt'] as const;
/** Big files, streamed line by line into the builder. */
const STREAMED = { 'stop_times.txt': 'stopTimeLine', 'trips.txt': 'tripLine' } as const;

/**
 * Streams the zip once. Small files are collected as text; stop_times.txt (~276 MB) and
 * trips.txt (~20 MB) go line by line into the builder, which keeps Rodalies rows only and
 * accepts the files in any order.
 */
export async function loadTimetable(zipPath: string, network: Network): Promise<Timetable> {
  const builder = createTimetableBuilder(network);
  const texts = new Map<string, string>();
  const seen = new Set<string>();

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
      } else if (name in STREAMED) {
        const feed = STREAMED[name as keyof typeof STREAMED];
        seen.add(name);
        let rest = '';
        file.ondata = (err, chunk, final) => {
          if (err) return reject(err);
          try {
            const lines = (rest + decoder.decode(chunk, { stream: !final })).split('\n');
            rest = final ? '' : lines.pop()!;
            for (const line of lines) if (line.trim()) builder[feed](line);
          } catch (error) {
            reject(error as Error);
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
  for (const name of Object.keys(STREAMED)) {
    if (!seen.has(name)) throw new Error(`static GTFS: ${name} missing from the zip`);
  }
  builder.routes(texts.get('routes.txt')!);
  builder.calendar(texts.get('calendar.txt')!);
  builder.stops(texts.get('stops.txt')!);
  return builder.build();
}

/**
 * Worker memory limits. Loading streams ~300 MB of text; inside a worker with a small heap the
 * garbage is collected as it goes, the bot keeps answering while it loads (worst main-thread
 * stall 16 ms vs ~3 s), and all of it is freed when the worker ends.
 * Measured 4 Dec, process peak RSS: main thread 320-390 MB; worker 96/4 MB → 166 MB; it still
 * loads at 32/2 MB (130 MB), so 96 leaves ~3x room for Renfe's file to grow. Past that the load
 * fails loudly and the previous timetable stays.
 */
export const WORKER_LIMITS = { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 4 };

/** loadTimetable in a worker thread. */
export function loadTimetableInWorker(
  zipPath: string,
  network: Network,
  resourceLimits = WORKER_LIMITS,
): Promise<Timetable> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./gtfs-worker.ts', import.meta.url), {
      workerData: { zipPath, networkId: network.id },
      resourceLimits,
    });
    let result: Timetable | null = null;
    worker.once('message', (timetable: Timetable) => (result = timetable));
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (result) resolve(result);
      else reject(new Error(`static GTFS worker exited with code ${code} and no timetable`));
    });
  });
}

async function download(fetchImpl: typeof fetch): Promise<Uint8Array> {
  const res = await fetchImpl(STATIC_GTFS_URL, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('not a zip');
  return bytes;
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Milliseconds from `now` to the next 05:15 in Madrid. */
export function msUntilNextRefresh(now: Date): number {
  const { seconds } = madridClock(now);
  let wait = REFRESH_AT_MADRID_SEC - seconds;
  if (wait <= 0) wait += 24 * 3600;
  return wait * 1000;
}

export interface TimetableServiceOptions {
  network: Network;
  fetchImpl?: typeof fetch;
  /** Called after each successful download, with any schedule changes from today on. */
  onChanges?: (changes: ScheduleChange[], timetable: Timetable) => Promise<void> | void;
  /** Persist change candidates before the current file is replaced. */
  onBeforeCommit?: (changes: ScheduleChange[], readAt: Date) => Promise<void> | void;
  log?: (message: string) => void;
  /** Load in a worker thread (default). Tests turn it off. */
  inWorker?: boolean;
}

/**
 * Owns the current timetable. Keeps `fomento_transit.zip` (current) and `.prev.zip` (the one
 * before) in `dir`; on restart it loads the current file and refreshes if it is a day old.
 */
export class TimetableService {
  timetable!: Timetable;
  /** When the file in use was downloaded. */
  fetchedAt!: Date;
  /** Last refresh error, if the latest attempt failed (shown on /health). */
  lastError: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly path: string;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (message: string) => void;
  private readonly load: (zipPath: string) => Promise<Timetable>;

  constructor(
    private readonly dir: string,
    private readonly options: TimetableServiceOptions,
  ) {
    this.path = join(dir, 'fomento_transit.zip');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.log = options.log ?? ((m) => console.log(`[timetable] ${m}`));
    this.load =
      options.inWorker === false
        ? (p) => loadTimetable(p, options.network)
        : (p) => loadTimetableInWorker(p, options.network);
  }

  async start(): Promise<void> {
    const existing = await stat(this.path).catch(() => null);
    if (existing) {
      this.timetable = await this.load(this.path);
      this.fetchedAt = existing.mtime;
      if (Date.now() - existing.mtimeMs >= ONE_DAY_MS) await this.refresh();
    } else {
      await mkdir(this.dir, { recursive: true });
      const bytes = await download(this.fetchImpl); // no timetable at all: this must succeed
      await writeFile(this.path, bytes);
      this.timetable = await this.load(this.path);
      this.fetchedAt = new Date();
    }
  }

  /** Downloads the file; if it differs, loads it, compares it with the current one and swaps. */
  async refresh(): Promise<ScheduleChange[]> {
    try {
      const bytes = await download(this.fetchImpl);
      const current = await readFile(this.path).catch(() => null);
      if (current && sha(current) === sha(bytes)) {
        this.log('refresh: same file as before');
        this.lastError = null;
        this.fetchedAt = new Date();
        await utimes(this.path, this.fetchedAt, this.fetchedAt);
        // A successful new download can confirm changes detected by an earlier download.
        await this.options.onChanges?.([], this.timetable);
        return [];
      }
      const next = join(this.dir, 'fomento_transit.next.zip');
      await writeFile(next, bytes);
      const timetable = await this.load(next);
      const changes = diffTimetables(this.timetable, timetable, {
        fromDate: madridClock(new Date()).date,
      });
      const readAt = new Date();
      await this.options.onBeforeCommit?.(changes, readAt);
      const previous = join(this.dir, 'fomento_transit.prev.zip');
      if (current) await rename(this.path, previous);
      try {
        await rename(next, this.path);
      } catch (error) {
        if (current) await rename(previous, this.path);
        throw error;
      }
      this.timetable = timetable;
      this.fetchedAt = readAt;
      this.lastError = null;
      this.log(
        `refresh: new file, ${timetable.schedules.size} schedules until ${timetable.lastServiceDate}, ${changes.length} schedule changes`,
      );
      await this.options.onChanges?.(changes, timetable);
      return changes;
    } catch (error) {
      // A stale timetable is still a timetable: keep it, say how old it is, retry in an hour.
      this.lastError = String(error);
      this.log(
        `refresh failed (${this.lastError}); keeping the file from ${this.fetchedAt.toISOString()}`,
      );
      throw error;
    }
  }

  /** Refresh every night at 05:15 Madrid; on failure, retry every hour. */
  scheduleDaily(): void {
    const run = async () => {
      let next = msUntilNextRefresh(new Date());
      try {
        await this.refresh();
      } catch {
        next = RETRY_MS;
      }
      this.timer = setTimeout(() => void run(), next);
    };
    this.timer = setTimeout(() => void run(), msUntilNextRefresh(new Date()));
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
