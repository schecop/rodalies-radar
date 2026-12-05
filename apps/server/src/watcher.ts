/**
 * The watcher: on every poll, for every saved trip inside its watch window, keep the silent train
 * card up to date and send the notifications the policy decides. No LLM here: this is the
 * latency-critical path (incident → warning).
 *
 * Per trip and day, the watch row stores what was notified (WatchState), the card's message id
 * and its last text, so a restart neither repeats warnings nor re-sends cards.
 */
import {
  activeWatch,
  alertAffectsTrip,
  classifyAlert,
  decideNotifications,
  DEFAULT_WARNING_POLICY,
  EMPTY_WATCH_STATE,
  formatMinutes,
  nextTrains,
  tripScope,
  withLive,
  type Alert,
  type Commute,
  type Network,
  type Snapshot,
  type Timetable,
  type TripScope,
  type WarningPolicy,
  type WatchState,
} from '@rodalies-radar/core';
import { renderCard, renderNotification } from './bot/cards.ts';
import type { Repo, Trip } from './repo.ts';

/** How the watcher talks to Telegram (the bot API in the app, a fake in tests). */
export interface Sender {
  /** Returns the message id. `silent` = no sound. */
  send(chatId: number, html: string, opts: { silent: boolean }): Promise<number>;
  /** Throws if the message is gone; the watcher then sends a new card. */
  edit(chatId: number, messageId: number, html: string): Promise<void>;
}

interface StoredWatch {
  policy: WatchState;
  cardText: string | null;
  substituteNotified: boolean;
}

export interface FeedView {
  snapshot: Snapshot | null;
  /** When the last good snapshot was fetched. */
  fetchedAt: Date | null;
  /** Set while the feed is unavailable. */
  downSince: Date | null;
}

export interface WatcherDeps {
  repo: Repo;
  timetable: () => Timetable;
  network: Network;
  sender: Sender;
  /** Notifications without sound (night testing); cards are always silent. */
  quiet?: boolean;
  policy?: WarningPolicy;
  log?: (message: string, extra?: Record<string, unknown>) => void;
  /** Called after each notification is sent (tracing, metrics). */
  onNotified?: (info: {
    pseudonym: string;
    type: string;
    detectedAt: Date;
    sentAt: Date;
    line: string;
  }) => void;
}

export class Watcher {
  private scopes = new Map<string, TripScope>();
  private readonly log: NonNullable<WatcherDeps['log']>;

  constructor(private readonly deps: WatcherDeps) {
    this.log = deps.log ?? (() => {});
  }

  private scope(from: string, to: string): TripScope {
    const key = `${from}|${to}`;
    let s = this.scopes.get(key);
    if (!s) this.scopes.set(key, (s = tripScope(this.deps.timetable(), from, to)));
    return s;
  }

  /** Call when the timetable is replaced (nightly refresh). */
  timetableChanged(): void {
    this.scopes.clear();
  }

  /**
   * One pass over every active trip. `detectedAt` is when this poll saw the data: notification
   * latency is measured from there.
   */
  async tick(
    feed: FeedView,
    now: Date,
    detectedAt = now,
  ): Promise<{ cards: number; notifications: number }> {
    const trips = await this.deps.repo.activeTrips();
    let cards = 0;
    let notifications = 0;
    for (const trip of trips) {
      try {
        const r = await this.watchTrip(trip, feed, now, detectedAt);
        cards += r.card ? 1 : 0;
        notifications += r.notifications;
      } catch (error) {
        this.log('watch failed', { trip: trip.id, error: String(error) });
      }
    }
    return { cards, notifications };
  }

  private async watchTrip(
    trip: Trip & { telegramId: number; pseudonym: string },
    feed: FeedView,
    now: Date,
    detectedAt: Date,
  ): Promise<{ card: boolean; notifications: number }> {
    const tt = this.deps.timetable();
    const commute: Commute = trip;
    // Widen the window by the live delay of today's train, if any (a late train is watched longer).
    const first = activeWatch(tt, commute, now, 0) ?? activeWatch(tt, commute, now, 3 * 3600);
    if (!first) return { card: false, notifications: 0 };
    const status = feed.snapshot?.trains.get(first.train.departure.trip.tripId);
    const watch = activeWatch(tt, commute, now, status?.delaySec ?? 0);
    if (!watch) return { card: false, notifications: 0 };

    const [train] = withLive(
      [watch.train.departure],
      feed.snapshot,
      now,
      feed.downSince?.getTime() ?? null,
    );
    const next = withLive(
      nextTrains(tt, trip.fromStationId, trip.toStationId, new Date(train!.departsAt + 60_000), {
        limit: 2,
      }),
      feed.snapshot,
      now,
      feed.downSince?.getTime() ?? null,
    );

    // Alerts on the commuter's line and section: live ones notify, planned ones go on the card.
    const scope = this.scope(trip.fromStationId, trip.toStationId);
    const stations = [...tt.stations.values()];
    const relevant: Alert[] = feed.snapshot
      ? [...feed.snapshot.alerts.values()].filter((a) =>
          alertAffectsTrip(
            a,
            { lines: [train!.trip.line], section: scope.section },
            stations,
            this.deps.network,
          ),
        )
      : [];
    const nowSec = now.getTime() / 1000;
    const liveIncidents = relevant.filter((a) => classifyAlert(a, nowSec) === 'live');
    const plannedNotices = relevant.filter((a) => classifyAlert(a, nowSec) === 'planned');

    const row = await this.deps.repo.getWatch(trip.id, watch.date);
    const stored: StoredWatch = (row?.state as StoredWatch | undefined) ?? {
      policy: EMPTY_WATCH_STATE,
      cardText: null,
      substituteNotified: false,
    };

    const fromName = tt.stations.get(trip.fromStationId)?.name ?? trip.fromStationId;
    const toName = tt.stations.get(trip.toStationId)?.name ?? trip.toStationId;
    const usual = {
      line: trip.line,
      trainNumber: trip.trainNumber,
      usualTime: formatMinutes(trip.departureMin),
    };
    const substitute = watch.train.match === 'nearest' ? usual : null;

    // Notifications. With the feed down we know nothing about the train: treat it as "no data".
    const live = train!.live;
    const decision = decideNotifications(
      stored.policy,
      {
        train:
          live.kind === 'live'
            ? { delaySec: live.delaySec, cancelled: live.cancelled }
            : live.kind === 'not_started'
              ? 'not_started'
              : null,
        minutesToDeparture: (train!.departsAt - now.getTime()) / 60_000,
        // Feed down: incidents unknown, so nothing is reported as resolved.
        incidents: feed.snapshot && !feed.downSince ? liveIncidents : null,
      },
      this.deps.policy ?? DEFAULT_WARNING_POLICY,
    );
    const toSend: Parameters<typeof renderNotification>[0]['n'][] = [...decision.notifications];
    let substituteNotified = stored.substituteNotified;
    if (substitute && !substituteNotified) {
      toSend.unshift({ type: 'substitute' });
      substituteNotified = true;
    }

    // Card: send once (silent), then edit only when the text changes.
    const html = renderCard({
      train: train!,
      fromName,
      toName,
      substitute,
      liveIncidents,
      plannedNotices,
      next,
      feed: feed.downSince
        ? { downSince: feed.downSince }
        : { timestamp: feed.snapshot?.feedTimestamp ?? null, fetchedAt: feed.fetchedAt ?? now },
      now,
    });
    let cardMessageId = row?.cardMessageId ?? null;
    let cardSent = false;
    // Compare without the "updated at" line, so the card is edited only when something changed.
    const meaningful = (s: string | null) => s?.replace(/\n<i>Actualizado.*<\/i>$/, '') ?? null;
    if (cardMessageId === null) {
      cardMessageId = await this.deps.sender.send(trip.telegramId, html, { silent: true });
      cardSent = true;
    } else if (meaningful(stored.cardText) !== meaningful(html)) {
      try {
        await this.deps.sender.edit(trip.telegramId, cardMessageId, html);
        cardSent = true;
      } catch {
        cardMessageId = await this.deps.sender.send(trip.telegramId, html, { silent: true });
        cardSent = true;
      }
    }

    for (const n of toSend) {
      const text = renderNotification({ n, train: train!, fromName, toName, next, usual });
      await this.deps.sender.send(trip.telegramId, text, { silent: this.deps.quiet ?? false });
      const sentAt = new Date();
      await this.deps.repo.logNotification({
        userId: trip.userId,
        tripId: trip.id,
        type: n.type,
        alertId:
          n.type === 'incident' ? n.alert.id : n.type === 'incident_resolved' ? n.alertId : null,
        trainNumber: train!.trip.trainNumber,
        detectedAt,
        feedTimestamp: feed.snapshot?.feedTimestamp ?? null,
        sentAt,
      });
      this.deps.onNotified?.({
        pseudonym: trip.pseudonym,
        type: n.type,
        detectedAt,
        sentAt,
        line: train!.trip.line,
      });
      this.log('notified', {
        pseudonym: trip.pseudonym,
        type: n.type,
        latencyMs: sentAt.getTime() - detectedAt.getTime(),
      });
    }

    const next_: StoredWatch = {
      policy: decision.state,
      cardText: cardSent ? html : stored.cardText,
      substituteNotified,
    };
    await this.deps.repo.saveWatch({
      tripId: trip.id,
      serviceDate: watch.date,
      watchedTripId: train!.trip.tripId,
      state: next_,
      cardMessageId,
    });
    return { card: cardSent, notifications: toSend.length };
  }
}
