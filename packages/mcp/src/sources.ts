/**
 * Where the server's data comes from: Renfe's static timetable (in memory, refreshed daily, the
 * zip cached on disk so a restart does not download it again) and the real-time feeds (fetched
 * on demand, cached 30 s, one request in flight). The tool logic is @rodalies-radar/core's, the
 * same the Telegram bot runs.
 *
 * Same rules as the bot: a stale or missing live feed is "unavailable since", never "no
 * incidents"; one request per feed per 30 s; stop asking for a while when Renfe blocks.
 * Ported from the server reforma-digital hosts (packages/rodalies, same author).
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FeedUnavailableError,
  RODALIES,
  buildSnapshot,
  deserializeSnapshot,
  fetchFeed,
  fetchStaticGtfs,
  loadTimetableFromZip,
  madridClock,
  shiftDate,
  type SerializedSnapshot,
  type Snapshot,
  type Timetable,
  type ToolContext,
} from '@rodalies-radar/core';

/** A live feed older than this is not shown as current (the bot's threshold). */
const LIVE_STALE_MS = 3 * 60_000;
/** Renfe refreshes its feeds every ~30 s: asking sooner adds load on them and nothing for us. */
const LIVE_CACHE_MS = 30_000;
/** After a block or rate limit (403, 429), do not ask for live data again for this long. */
const LIVE_BLOCK_MS = 10 * 60_000;
/** After a failed timetable load, do not download the ~16 MB zip again on every call. */
const TIMETABLE_RETRY_MS = 5 * 60_000;
/** The timetable is a day old after 05:15 Madrid, as in the bot. */
const REFRESH_SEC = 5 * 3600 + 15 * 60;

export interface Loaders {
  /** `day`: the timetable day it is for (YYYYMMDD), so a cache can key on it. */
  timetable: (day: string) => Promise<Timetable>;
  /** `stops`: the timetable's; Renfe tags alerts with stops of other networks. */
  live: (stops: ReadonlySet<string>) => Promise<Snapshot>;
  now: () => Date;
}

/** The timetable day of a moment: it changes at 05:15 Madrid, read from Madrid's clock (DST-safe). */
export function timetableDay(at: Date): string {
  const { date, seconds } = madridClock(at);
  return seconds >= REFRESH_SEC ? date : shiftDate(date, -1);
}

/** Renfe's timetable, downloaded at most once per timetable day and kept in `dir`. */
export function cachedRenfeTimetable(dir: string) {
  return async (day: string): Promise<Timetable> => {
    const file = join(dir, `renfe-gtfs-${day}.zip`);
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(file));
    } catch {
      bytes = await fetchStaticGtfs();
      await mkdir(dir, { recursive: true });
      await writeFile(file, bytes);
      for (const old of await readdir(dir))
        if (old.startsWith('renfe-gtfs-') && old !== `renfe-gtfs-${day}.zip`)
          await rm(join(dir, old), { force: true });
    }
    return loadTimetableFromZip(bytes, RODALIES);
  };
}

/** A local GTFS zip (the demo's copy): never downloads. */
export function fileTimetable(path: string) {
  return async (): Promise<Timetable> =>
    loadTimetableFromZip(new Uint8Array(await readFile(path)), RODALIES);
}

export async function renfeLive(stops: ReadonlySet<string>): Promise<Snapshot> {
  // One request per feed, in parallel; if one fails, live data as a whole is unavailable.
  const [alerts, tripUpdates] = await Promise.all([fetchFeed('alerts'), fetchFeed('tripUpdates')]);
  // Without its timestamp the trains cannot be dated (core would take the alerts' instead).
  if (!tripUpdates.header.timestamp)
    throw new FeedUnavailableError('tripUpdates', 'feed without timestamp');
  return buildSnapshot(alerts, tripUpdates, stops, RODALIES);
}

/**
 * The demo's scripted feed (`pnpm demo` serves it): a snapshot plus the demo's clock, so this
 * server lives on the same weekday morning as the bot in the video. Returns loaders whose
 * clock follows the demo's.
 */
export async function demoLoaders(url: string, timetable: Loaders['timetable']): Promise<Loaders> {
  let offsetMs = 0;
  const read = async () => {
    let body: { now: string; snapshot: SerializedSnapshot | null };
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = (await res.json()) as typeof body;
    } catch (error) {
      throw new FeedUnavailableError('tripUpdates', `demo feed: ${String(error)}`);
    }
    offsetMs = new Date(body.now).getTime() - Date.now();
    if (!body.snapshot) throw new FeedUnavailableError('tripUpdates', 'timeout (demo)');
    return deserializeSnapshot(body.snapshot);
  };
  await read().catch(() => {}); // sync the clock before the first call
  return { timetable, live: () => read(), now: () => new Date(Date.now() + offsetMs) };
}

/** Thrown when there is no timetable at all: the tool says so, never answers from empty data. */
export class TimetableUnavailable extends Error {}

export function createSources(loaders: Loaders) {
  let timetable: { value: Timetable; day: string; loadedAt: Date } | null = null;
  let loadingTimetable: Promise<Timetable> | null = null;
  let timetableFailure: { at: number; error: TimetableUnavailable } | null = null;

  let live: { at: number; snapshot: Snapshot | null } | null = null;
  let readingLive: Promise<Snapshot | null> | null = null;
  let downSince: number | null = null;
  let blockedUntil = 0;

  async function loadTimetable(day: string): Promise<Timetable> {
    const value = await loaders.timetable(day);
    // A valid zip with no Rodalies trains (another format, another network) is not a timetable.
    if (value.schedules.size === 0) throw new Error('timetable without Rodalies schedules');
    timetable = { value, day, loadedAt: loaders.now() };
    timetableFailure = null;
    return value;
  }

  async function getTimetable(): Promise<Timetable> {
    const now = loaders.now();
    const day = timetableDay(now);
    if (timetable?.day === day) return timetable.value;
    if (!timetableFailure || now.getTime() - timetableFailure.at >= TIMETABLE_RETRY_MS) {
      loadingTimetable ??= loadTimetable(day).finally(() => {
        loadingTimetable = null;
      });
      try {
        return await loadingTimetable;
      } catch (error) {
        console.error('rodalies-mcp: Renfe timetable could not be loaded', error);
        timetableFailure = {
          at: loaders.now().getTime(),
          error: new TimetableUnavailable(
            'Renfe timetable not available, try again in a few minutes',
            { cause: error },
          ),
        };
      }
    }
    // An old timetable is still a timetable, with a warning (`timetableWarning`).
    if (timetable) return timetable.value;
    throw timetableFailure!.error;
  }

  async function readLive(value: Timetable): Promise<Snapshot | null> {
    const at = loaders.now().getTime();
    let snapshot: Snapshot | null = null;
    try {
      snapshot = await loaders.live(new Set(value.stations.keys()));
    } catch (error) {
      if (!(error instanceof FeedUnavailableError)) throw error;
      console.error('rodalies-mcp: Renfe live data unavailable:', error.message);
      if (/^HTTP (403|429)$/.test(error.reason)) blockedUntil = at + LIVE_BLOCK_MS;
    }
    live = { at, snapshot };
    return snapshot;
  }

  /** Whether the live data is usable now: checked on every call, a cached feed ages too. */
  function judgeLive(snapshot: Snapshot | null, readAt: number, now: number) {
    // Without the alerts feed's timestamp it cannot be dated: unavailable, as in the bot.
    const alertsAt = snapshot?.alertsTimestamp;
    if (!snapshot || typeof alertsAt !== 'number') {
      downSince ??= readAt;
      return { snapshot: null, downSince };
    }
    const stale = [snapshot.feedTimestamp, alertsAt].find(
      (s): s is number => s !== null && now - s * 1000 > LIVE_STALE_MS,
    );
    if (stale !== undefined) {
      downSince = stale * 1000;
      return { snapshot: null, downSince };
    }
    downSince = null;
    return { snapshot, downSince };
  }

  async function getLive(value: Timetable) {
    const now = loaders.now().getTime();
    if (!live || (now - live.at >= LIVE_CACHE_MS && now >= blockedUntil)) {
      readingLive ??= readLive(value).finally(() => {
        readingLive = null;
      });
      await readingLive;
    }
    return judgeLive(live!.snapshot, live!.at, now);
  }

  return {
    /** The tools' context: the bot's, without saved trips (no user here). */
    async context(withLive: boolean): Promise<ToolContext> {
      const value = await getTimetable();
      const data = withLive ? await getLive(value) : { snapshot: null, downSince: null };
      return {
        timetable: value,
        network: RODALIES,
        snapshot: data.snapshot,
        feedDownSince: data.downSince,
        now: loaders.now(),
        myTrips: [],
      };
    },
    /** Set when an older timetable is served because today's refresh failed. */
    timetableWarning(): string | null {
      if (!timetable || timetable.day === timetableDay(loaders.now())) return null;
      const d = madridClock(timetable.loadedAt).date;
      return `Renfe timetable downloaded on ${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}: today's update failed, so recent timetable changes may be missing`;
    },
  };
}

export const DEFAULT_CACHE_DIR = join(tmpdir(), 'rodalies-radar-mcp');
