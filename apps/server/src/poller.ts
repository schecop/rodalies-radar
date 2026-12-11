/**
 * The feed poller: every 30 s, fetch alerts + trip updates, diff against the last state, emit
 * events, persist the new state and a metrics row. Gentle with Renfe: one request per feed per
 * poll, exponential backoff on failures (up to 5 min).
 */
import {
  buildSnapshot,
  deserializeSnapshot,
  diffSnapshots,
  fetchFeed,
  FeedUnavailableError,
  serializeSnapshot,
  type FeedEvent,
  type Network,
  type SerializedSnapshot,
  type Snapshot,
} from '@rodalies-radar/core';
import { eq } from 'drizzle-orm';
import { schema, type Db } from './db/index.ts';

export interface PollResult {
  snapshot: Snapshot;
  events: FeedEvent[];
  detectedAt: Date;
  fetchMs: number;
  feedAgeSec: number | null;
}

export interface PollerOptions {
  intervalMs?: number;
  maxBackoffMs?: number;
  network: Network;
  /** The network's station ids, from the timetable (stop ids do not identify the núcleo). */
  networkStops?: ReadonlySet<string>;
  onPoll?: (result: PollResult) => Promise<void> | void;
  onUnavailable?: (error: FeedUnavailableError, downSince: Date) => Promise<void> | void;
  /**
   * Where snapshots come from: Renfe's two feeds by default. The demo (`pnpm demo`) plugs in a
   * scripted scenario; it must throw FeedUnavailableError for "feed down", like the real one.
   */
  source?: () => Promise<Snapshot>;
}

export class Poller {
  /** Last good snapshot; null until the first poll or restore. */
  current: Snapshot | null = null;
  /** When the current outage started, or null if the feed is healthy. */
  downSince: Date | null = null;
  lastOkAt: Date | null = null;
  private failures = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly intervalMs: number;
  private readonly maxBackoffMs: number;

  constructor(
    private readonly db: Db,
    private readonly options: PollerOptions,
  ) {
    this.intervalMs = options.intervalMs ?? 30_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
  }

  /** Loads the persisted state, so the first poll after a restart only reports real changes. */
  async restore(): Promise<Date | null> {
    const [row] = await this.db
      .select()
      .from(schema.feedState)
      .where(eq(schema.feedState.id, 'latest'));
    if (!row) return null;
    this.current = deserializeSnapshot(row.snapshot as SerializedSnapshot);
    this.lastOkAt = row.fetchedAt;
    return row.fetchedAt;
  }

  async pollOnce(): Promise<PollResult | null> {
    const started = Date.now();
    try {
      const snapshot = await (this.options.source ?? (() => this.fetchSnapshot()))();
      const events = diffSnapshots(this.current, snapshot);
      const detectedAt = new Date();
      const fetchMs = detectedAt.getTime() - started;
      const feedAgeSec = snapshot.feedTimestamp
        ? Math.round(detectedAt.getTime() / 1000 - snapshot.feedTimestamp)
        : null;
      const result: PollResult = { snapshot, events, detectedAt, fetchMs, feedAgeSec };
      // Deliver first, then persist: if delivery crashes, the next run sees the same events
      // again rather than losing them (the per-user watch state dedupes repeats).
      await this.options.onPoll?.(result);
      const row = {
        snapshot: serializeSnapshot(snapshot),
        feedTimestamp: snapshot.feedTimestamp,
        fetchedAt: detectedAt,
      };
      await this.db
        .insert(schema.feedState)
        .values({ id: 'latest', ...row })
        .onConflictDoUpdate({ target: schema.feedState.id, set: row });
      await this.db.insert(schema.feedPolls).values({
        ok: true,
        fetchMs,
        feedAgeSec,
        trains: snapshot.trains.size,
        alerts: snapshot.alerts.size,
        events: events.length,
      });
      this.current = snapshot;
      this.lastOkAt = detectedAt;
      this.downSince = null;
      this.failures = 0;
      return result;
    } catch (error) {
      if (!(error instanceof FeedUnavailableError)) throw error;
      this.failures++;
      this.downSince ??= new Date();
      await this.db.insert(schema.feedPolls).values({
        ok: false,
        fetchMs: Date.now() - started,
        error: error.message.slice(0, 500),
      });
      await this.options.onUnavailable?.(error, this.downSince);
      return null;
    }
  }

  private async fetchSnapshot(): Promise<Snapshot> {
    const [alerts, tripUpdates] = await Promise.all([
      fetchFeed('alerts'),
      fetchFeed('tripUpdates'),
    ]);
    return buildSnapshot(alerts, tripUpdates, this.options.networkStops, this.options.network);
  }

  /** Delay before the next poll: the interval, doubled per consecutive failure, capped. */
  nextDelayMs(): number {
    return Math.min(this.intervalMs * 2 ** this.failures, this.maxBackoffMs);
  }

  start(): void {
    const loop = async () => {
      try {
        await this.pollOnce();
      } catch (error) {
        console.error('poll crashed', error);
        this.failures++;
      }
      this.timer = setTimeout(() => void loop(), this.nextDelayMs());
    };
    void loop();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
