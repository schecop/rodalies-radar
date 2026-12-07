/**
 * The watcher: on every poll, for every saved trip inside its watch window, keep the silent train
 * card up to date and send the notifications the policy decides. No LLM here: this is the
 * latency-critical path (incident → warning).
 *
 * Per trip and day, the watch row stores what was notified (WatchState), the card's message id
 * and its last text, so a restart neither repeats warnings nor re-sends cards.
 */
import {
  activeLineWindow,
  decideLineNotifications,
  EMPTY_LINE_WATCH_STATE,
  lineScope,
  sectionHealth,
  type LineWatchState,
  type LineNotification,
  activeWatch,
  alertAffectsTrip,
  classifyAlert,
  decideNotifications,
  DEFAULT_WARNING_POLICY,
  EMPTY_WATCH_STATE,
  formatMinutes,
  madridClock,
  nextTrains,
  shiftDate,
  tripScope,
  withLive,
  type Alert,
  type Commute,
  type Network,
  type Notification,
  type Snapshot,
  type Timetable,
  type TripScope,
  type WarningPolicy,
  type WatchState,
} from '@rodalies-radar/core';
import {
  renderCard,
  renderLineCard,
  renderLineNotification,
  renderNotification,
} from './bot/cards.ts';
import type { LineWatch, Repo, TrainTrip } from './repo.ts';
import { confirmChange, type PendingChange } from './confirmation.ts';

type Owner = { telegramId: number; pseudonym: string };

/** The same incident is sent once per user within this time, whichever trip or watch it hits. */
const SAME_ALERT_MS = 3 * 3600_000;

/** How the watcher talks to Telegram (the bot API in the app, a fake in tests). */
export interface Sender {
  /** Returns the message id. `silent` = no sound. */
  send(chatId: number, html: string, opts: { silent: boolean }): Promise<number>;
  /** Throws if the message is gone; the watcher then sends a new card. */
  edit(chatId: number, messageId: number, html: string): Promise<void>;
  /** Pins the card at the top of the chat (silently), and unpins it when its watch is over. */
  pin?(chatId: number, messageId: number): Promise<void>;
  unpin?(chatId: number, messageId: number): Promise<void>;
}

interface StoredLineWatch {
  policy: LineWatchState;
  cardText: string | null;
  pending?: Record<string, PendingChange>;
}

interface StoredWatch {
  policy: WatchState;
  cardText: string | null;
  substituteNotified: boolean;
  pending?: Record<string, PendingChange>;
  departure?: { observedAt: string; delaySec: number | null } | null;
}

export interface FeedView {
  snapshot: Snapshot | null;
  /** When the last good snapshot was fetched. */
  fetchedAt: Date | null;
  /** Set while the feed is unavailable. */
  downSince: Date | null;
}

/** Use a new fetch or failed fetch as a distinct read, never a repeated or stale snapshot. */
function readSample(feed: FeedView, detectedAt: Date, alerts = false): number | null {
  if (feed.downSince) return detectedAt.getTime();
  const timestamp = alerts
    ? feed.snapshot?.alertsTimestamp === undefined
      ? feed.snapshot?.feedTimestamp
      : feed.snapshot.alertsTimestamp
    : feed.snapshot?.feedTimestamp;
  if (timestamp == null || !feed.fetchedAt || detectedAt.getTime() - timestamp * 1000 > 180_000)
    return null;
  return feed.fetchedAt.getTime();
}

type WatchNotification = Notification | LineNotification | { type: 'substitute' };

function changeKey(notification: WatchNotification): string {
  if (notification.type === 'incident')
    return `incident:${notification.alert.id}:${notification.alert.version}`;
  if (notification.type === 'incident_resolved') return `incident_resolved:${notification.alertId}`;
  return notification.type;
}

function restoreIncident(
  state: WatchState | LineWatchState,
  previous: WatchState | LineWatchState,
  id: string,
) {
  if (previous.incidents[id]) state.incidents[id] = previous.incidents[id];
  else delete state.incidents[id];
}

export interface WatcherDeps {
  repo: Repo;
  timetable: () => Timetable;
  /** Time of the last independent static timetable download, when available. */
  timetableFetchedAt?: () => Date | null;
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
  private lineScopes = new Map<string, TripScope>();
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
    this.lineScopes.clear();
  }

  private lineScopeOf(a: string, b: string): TripScope {
    const key = `${a}|${b}`;
    let s = this.lineScopes.get(key);
    if (!s) this.lineScopes.set(key, (s = lineScope(this.deps.timetable(), a, b)));
    return s;
  }

  /** Skip an incident (or its end) this user already got from another trip or watch. */
  private async alreadyTold(
    userId: string,
    n: { type: string; alert?: { id: string }; alertId?: string },
    now: Date,
  ): Promise<boolean> {
    if (n.type !== 'incident' && n.type !== 'incident_resolved') return false;
    const alertId = n.type === 'incident' ? n.alert!.id : n.alertId!;
    return this.deps.repo.userNotifiedAlert(
      userId,
      n.type,
      alertId,
      new Date(now.getTime() - SAME_ALERT_MS),
    );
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
    this.seen.clear();
    this.failed.clear();
    const trips = await this.deps.repo.activeTrips();
    let cards = 0;
    let notifications = 0;
    for (const trip of trips) {
      try {
        const r = await this.watchTrip(trip, feed, now, detectedAt);
        cards += r.card ? 1 : 0;
        notifications += r.notifications;
      } catch (error) {
        this.failed.add(trip.id);
        this.log('watch failed', { trip: trip.id, error: String(error) });
      }
    }
    for (const watch of await this.deps.repo.activeLineWatches()) {
      try {
        const r = await this.watchLine(watch, feed, now, detectedAt);
        cards += r.card ? 1 : 0;
        notifications += r.notifications;
      } catch (error) {
        this.failed.add(watch.id);
        this.log('line watch failed', { trip: watch.id, error: String(error) });
      }
    }
    await this.unpinFinished();
    await this.expireOneOffTrips(now);
    return { cards, notifications };
  }

  /**
   * One-off trips (ADR-0006) are deleted once their service day is over: from 04:00 Madrid the
   * next day, since after-midnight trains (and their delays) still belong to it. A trip watched or
   * failed in this tick is kept; its card was unpinned above when its watch ended.
   */
  private async expireOneOffTrips(now: Date) {
    const { date: today, seconds } = madridClock(now);
    const firstLive = seconds >= 4 * 3600 ? today : shiftDate(today, -1);
    const before = `${firstLive.slice(0, 4)}-${firstLive.slice(4, 6)}-${firstLive.slice(6)}`;
    const busy = new Set([...this.seen].map((k) => k.split('|')[0]!));
    for (const trip of await this.deps.repo.oneOffTripsBefore(before)) {
      if (busy.has(trip.id) || this.failed.has(trip.id)) continue;
      // Minimal data: the trip and its watches go; the user is not messaged.
      if (await this.deps.repo.deleteTripById(trip.id)) {
        this.log('trip expired', { pseudonym: trip.pseudonym });
      }
    }
  }

  /** Watches saved in this tick (tripId|serviceDate), and trips whose watch failed. */
  private seen = new Set<string>();
  private failed = new Set<string>();

  /** A card whose watch was not active in this tick is over: take it off the top of the chat. */
  private async unpinFinished() {
    if (!this.deps.sender.unpin) return;
    for (const p of await this.deps.repo.pinnedCards()) {
      if (this.seen.has(`${p.tripId}|${p.serviceDate}`) || this.failed.has(p.tripId)) continue;
      try {
        if (p.cardMessageId !== null) await this.deps.sender.unpin(p.telegramId, p.cardMessageId);
      } catch (error) {
        this.log('unpin failed', { trip: p.tripId, error: String(error) });
      }
      await this.deps.repo.setUnpinned(p.tripId, p.serviceDate);
    }
  }

  /** Sends a new card and pins it; a card that replaces a lost one is pinned instead of it. */
  private async sendCard(chatId: number, html: string, old: number | null) {
    const id = await this.deps.sender.send(chatId, html, { silent: true });
    if (!this.deps.sender.pin) return { id, pinned: false };
    try {
      if (old !== null) await this.deps.sender.unpin?.(chatId, old).catch(() => {});
      await this.deps.sender.pin(chatId, id);
      return { id, pinned: true };
    } catch (error) {
      this.log('pin failed', { error: String(error) });
      return { id, pinned: false };
    }
  }

  private async watchTrip(
    trip: TrainTrip & { telegramId: number; pseudonym: string },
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
      feed.downSince ? null : feed.snapshot,
      now,
      feed.downSince?.getTime() ?? null,
    );
    const next = withLive(
      nextTrains(tt, trip.fromStationId, trip.toStationId, new Date(train!.departsAt + 60_000), {
        limit: 2,
      }),
      feed.downSince ? null : feed.snapshot,
      now,
      feed.downSince?.getTime() ?? null,
    );

    // Alerts on the commuter's line and section: live ones notify, planned ones go on the card.
    const scope = this.scope(trip.fromStationId, trip.toStationId);
    const stations = [...tt.stations.values()];
    const relevant: Alert[] =
      feed.snapshot && !feed.downSince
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
    let stored: StoredWatch = (row?.state as StoredWatch | undefined) ?? {
      policy: EMPTY_WATCH_STATE,
      cardText: null,
      substituteNotified: false,
    };
    if (row?.watchedTripId && row.watchedTripId !== train!.trip.tripId) {
      stored = {
        ...stored,
        policy: {
          ...stored.policy,
          notifiedDelayMin: null,
          cancelledNotified: false,
          noDataNotified: false,
        },
        pending: Object.fromEntries(
          Object.entries(stored.pending ?? {}).filter(([key]) => key.startsWith('incident')),
        ),
        substituteNotified: false,
        departure: null,
      };
    }

    const fromName = tt.stations.get(trip.fromStationId)?.name ?? trip.fromStationId;
    const toName = tt.stations.get(trip.toStationId)?.name ?? trip.toStationId;
    const usual = {
      line: trip.line,
      trainNumber: trip.trainNumber,
      usualTime: formatMinutes(trip.departureMin),
    };
    const substitute = watch.train.match === 'nearest' ? usual : null;

    let departure = stored.departure ?? null;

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
        incidents:
          feed.snapshot && !feed.downSince && feed.snapshot.alertsTimestamp !== null
            ? liveIncidents
            : null,
      },
      this.deps.policy ?? DEFAULT_WARNING_POLICY,
    );
    const pending: Record<string, PendingChange> = {};
    let hasUnconfirmed = false;
    const sample = readSample(feed, detectedAt);
    const candidates: Parameters<typeof renderNotification>[0]['n'][] = [...decision.notifications];
    let substituteNotified = stored.substituteNotified;
    if (substitute && !substituteNotified) {
      candidates.unshift({ type: 'substitute' });
    }

    const toSend: { notification: (typeof candidates)[number]; detectedAt: Date }[] = [];
    for (const n of candidates) {
      const key = n.type === 'substitute' ? `substitute:${train!.trip.tripId}` : changeKey(n);
      const candidateSample =
        n.type === 'substitute'
          ? (this.deps.timetableFetchedAt?.()?.getTime() ?? null)
          : n.type === 'incident' || n.type === 'incident_resolved'
            ? readSample(feed, detectedAt, true)
            : sample;
      const firstSeen = confirmChange(
        key,
        candidateSample,
        detectedAt,
        stored.pending ?? {},
        pending,
      );
      if (firstSeen) {
        const previousValue = stored.pending?.[key]?.value;
        const confirmed =
          n.type === 'delayed' && previousValue !== undefined
            ? { ...n, delayMin: Math.min(n.delayMin, previousValue) }
            : n;
        if (confirmed.type === 'delayed') decision.state.notifiedDelayMin = confirmed.delayMin;
        toSend.push({ notification: confirmed, detectedAt: firstSeen });
        if (n.type === 'substitute') substituteNotified = true;
      } else {
        hasUnconfirmed = true;
        if (n.type === 'delayed' && pending[key] && pending[key].value === undefined)
          pending[key].value = n.delayMin;
        switch (n.type) {
          case 'delayed':
          case 'recovered':
            decision.state.notifiedDelayMin = stored.policy.notifiedDelayMin;
            break;
          case 'cancelled':
          case 'restored':
            decision.state.cancelledNotified = stored.policy.cancelledNotified;
            break;
          case 'no_data':
            decision.state.noDataNotified = stored.policy.noDataNotified;
            break;
          case 'incident':
            restoreIncident(decision.state, stored.policy, n.alert.id);
            break;
          case 'incident_resolved':
            restoreIncident(decision.state, stored.policy, n.alertId);
            break;
        }
      }
    }
    // A single reappearance must not clear the no-data latch and cause a duplicate warning if
    // the train vanishes again on the next poll.
    if (stored.policy.noDataNotified && !decision.state.noDataNotified) {
      const restored = confirmChange(
        'data_restored',
        sample,
        detectedAt,
        stored.pending ?? {},
        pending,
      );
      if (!restored) {
        decision.state.noDataNotified = true;
        hasUnconfirmed = true;
      }
    }

    let cardMessageId = row?.cardMessageId ?? null;
    let pinned = row?.pinned ?? false;
    let sentNotifications = 0;
    for (const { notification: n, detectedAt: firstSeen } of toSend) {
      if (await this.alreadyTold(trip.userId, n, now)) continue;
      const text = renderNotification({ n, train: train!, fromName, toName, next, usual });
      await this.deps.sender.send(trip.telegramId, text, { silent: this.deps.quiet ?? false });
      sentNotifications++;
      const sentAt = new Date();
      await this.deps.repo.logNotification({
        userId: trip.userId,
        tripId: trip.id,
        type: n.type,
        alertId:
          n.type === 'incident' ? n.alert.id : n.type === 'incident_resolved' ? n.alertId : null,
        trainNumber: train!.trip.trainNumber,
        detectedAt: firstSeen,
        feedTimestamp: feed.snapshot?.feedTimestamp ?? null,
        sentAt,
      });
      this.deps.onNotified?.({
        pseudonym: trip.pseudonym,
        type: n.type,
        detectedAt: firstSeen,
        sentAt,
        line: train!.trip.line,
      });
      this.log('notified', {
        pseudonym: trip.pseudonym,
        type: n.type,
        latencyMs: sentAt.getTime() - firstSeen.getTime(),
      });
    }

    // Persist delivered warnings before the optional observation and card updates, so a failed
    // card update does not repeat those warnings on the next poll.
    if (sentNotifications > 0) {
      await this.deps.repo.saveWatch({
        tripId: trip.id,
        serviceDate: watch.date,
        watchedTripId: train!.trip.tripId,
        state: {
          policy: decision.state,
          cardText: stored.cardText,
          substituteNotified,
          pending,
          departure,
        },
        cardMessageId,
        pinned,
      });
    }

    // Keep this additional write after warning delivery, before updating the card.
    const stops = train!.trip.stops;
    const originIndex = stops.findIndex((stop) => stop.stopId === trip.fromStationId);
    const nextIndex = status?.nextStopId
      ? stops.findIndex((stop) => stop.stopId === status.nextStopId)
      : -1;
    if (
      !departure &&
      !feed.downSince &&
      feed.snapshot &&
      status &&
      !status.cancelled &&
      originIndex >= 0 &&
      nextIndex > originIndex &&
      feed.snapshot.feedTimestamp !== null &&
      feed.snapshot.feedTimestamp * 1000 >= train!.departsAt &&
      now.getTime() - feed.snapshot.feedTimestamp * 1000 <= 3 * 60_000 &&
      now.getTime() >= train!.expectedDeparture
    ) {
      const observedAt = new Date(feed.snapshot.feedTimestamp * 1000);
      const confirmed = confirmChange(
        `departure:${train!.trip.tripId}`,
        sample,
        detectedAt,
        stored.pending ?? {},
        pending,
      );
      if (!confirmed) hasUnconfirmed = true;
      if (confirmed) {
        try {
          const saved = await this.deps.repo.recordWatchedDeparture({
            userId: trip.userId,
            watchedTripId: train!.trip.tripId,
            serviceDate: watch.date,
            fromStationId: trip.fromStationId,
            observedAt,
            scheduledDeparture: new Date(train!.departsAt),
            delaySec: status.delaySec,
          });
          departure = { observedAt: saved.observedAt.toISOString(), delaySec: saved.delaySec };
        } catch (error) {
          const previous = stored.pending?.[`departure:${train!.trip.tripId}`];
          if (previous) pending[`departure:${train!.trip.tripId}`] = previous;
          hasUnconfirmed = true;
          this.log('departure observation failed', { trip: trip.id, error: String(error) });
        }
      }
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
      departure,
      pending: hasUnconfirmed,
      alertsUnavailable: !feed.downSince && feed.snapshot?.alertsTimestamp === null,
      feed: feed.downSince
        ? { downSince: feed.downSince }
        : { timestamp: feed.snapshot?.feedTimestamp ?? null, fetchedAt: feed.fetchedAt ?? now },
      now,
    });
    let cardSent = false;
    // Compare without the "updated at" line, so the card is edited only when something changed.
    const meaningful = (s: string | null) => s?.replace(/\n<i>Actualizado.*<\/i>$/, '') ?? null;
    if (cardMessageId === null) {
      ({ id: cardMessageId, pinned } = await this.sendCard(trip.telegramId, html, null));
      cardSent = true;
    } else if (meaningful(stored.cardText) !== meaningful(html)) {
      try {
        await this.deps.sender.edit(trip.telegramId, cardMessageId, html);
        cardSent = true;
      } catch {
        ({ id: cardMessageId, pinned } = await this.sendCard(trip.telegramId, html, cardMessageId));
        cardSent = true;
      }
    }

    const next_: StoredWatch = {
      policy: decision.state,
      cardText: cardSent ? html : stored.cardText,
      substituteNotified,
      pending,
      departure,
    };
    await this.deps.repo.saveWatch({
      tripId: trip.id,
      serviceDate: watch.date,
      watchedTripId: train!.trip.tripId,
      state: next_,
      cardMessageId,
      pinned,
    });
    this.seen.add(`${trip.id}|${watch.date}`);
    return { card: cardSent, notifications: toSend.length };
  }

  /**
   * A line watch: during its windows (from 30 min before), warn about live incidents on the
   * section, a section running badly, and Renfe's feed going down. With windows, a silent status
   * card is kept up to date like the train card; all-day watches only warn.
   */
  private async watchLine(
    watch: LineWatch & Owner,
    feed: FeedView,
    now: Date,
    detectedAt: Date,
  ): Promise<{ card: boolean; notifications: number }> {
    const win = activeLineWindow(watch, now);
    if (!win) return { card: false, notifications: 0 };
    const tt = this.deps.timetable();
    const a = watch.fromStationId;
    const b = watch.toStationId;
    const sectionScope = this.lineScopeOf(a, b);
    if (sectionScope.lines.length === 0) return { card: false, notifications: 0 };
    // The lines the user follows ("R7" of R4/R7); older watches stored every line on the section.
    const chosen = watch.line.split('/').filter((l) => sectionScope.lines.includes(l));
    const scope = { ...sectionScope, lines: chosen.length ? chosen : sectionScope.lines };
    const followed = (d: { trip: { line: string } }) => scope.lines.includes(d.trip.line);

    const downSince = feed.downSince?.getTime() ?? null;
    const snapshot = downSince === null ? feed.snapshot : null;
    // Departures over the next hour, both ways, including late ones scheduled up to 30 min ago.
    const since = new Date(now.getTime() - 30 * 60_000);
    const hour = now.getTime() + 60 * 60_000;
    const around = (from: string, to: string) =>
      withLive(
        nextTrains(tt, from, to, since, { limit: 12, horizonSec: 90 * 60 }),
        snapshot,
        now,
        downSince,
      )
        .filter((d) => d.expectedDeparture >= now.getTime() - 60_000 && d.departsAt <= hour)
        .sort((x, y) => x.expectedDeparture - y.expectedDeparture);
    // Every train on the section is listed (the R4 is the way round when the R7 stops), but only
    // the followed lines count for "how is it going".
    const there = around(a, b);
    const back = around(b, a);
    const health = snapshot ? sectionHealth([...there, ...back].filter(followed)) : null;

    const stations = [...tt.stations.values()];
    const nowSec = now.getTime() / 1000;
    const relevant: Alert[] = snapshot
      ? [...snapshot.alerts.values()].filter((al) =>
          alertAffectsTrip(al, scope, stations, this.deps.network),
        )
      : [];
    const liveIncidents = relevant.filter((al) => classifyAlert(al, nowSec) === 'live');
    const plannedNotices = relevant.filter((al) => classifyAlert(al, nowSec) === 'planned');

    const key = `${win.date}#${win.index}`;
    const row = await this.deps.repo.getWatch(watch.id, key);
    const stored: StoredLineWatch = (row?.state as StoredLineWatch | undefined) ?? {
      policy: EMPTY_LINE_WATCH_STATE,
      cardText: null,
    };
    const decision = decideLineNotifications(stored.policy, {
      incidents: snapshot && snapshot.alertsTimestamp !== null ? liveIncidents : null,
      health,
      feedDownSince: downSince,
      now: now.getTime(),
    });
    const pending: Record<string, PendingChange> = {};
    let hasUnconfirmed = false;
    const sample = readSample(feed, detectedAt);
    const toSend: { notification: LineNotification; detectedAt: Date }[] = [];
    for (const n of decision.notifications) {
      const observedAt = n.type === 'feed_down' ? new Date(n.since) : detectedAt;
      const candidateSample =
        n.type === 'incident' || n.type === 'incident_resolved'
          ? readSample(feed, detectedAt, true)
          : sample;
      const firstSeen = confirmChange(
        changeKey(n),
        candidateSample,
        observedAt,
        stored.pending ?? {},
        pending,
      );
      if (firstSeen) {
        toSend.push({ notification: n, detectedAt: firstSeen });
      } else {
        hasUnconfirmed = true;
        switch (n.type) {
          case 'incident':
            restoreIncident(decision.state, stored.policy, n.alert.id);
            break;
          case 'incident_resolved':
            restoreIncident(decision.state, stored.policy, n.alertId);
            break;
          case 'disrupted':
          case 'disruption_over':
            decision.state.disrupted = stored.policy.disrupted;
            break;
          case 'feed_down':
          case 'feed_back':
            decision.state.feedDownNotified = stored.policy.feedDownNotified;
            break;
        }
      }
    }

    const section = {
      lines: scope.lines,
      sectionLines: sectionScope.lines,
      aName: tt.stations.get(a)?.name ?? a,
      bName: tt.stations.get(b)?.name ?? b,
    };
    let cardMessageId = row?.cardMessageId ?? null;
    let pinned = row?.pinned ?? false;
    let cardText = stored.cardText;
    let cardSent = false;
    if (watch.windows?.length) {
      const html = renderLineCard({
        ...section,
        window: win.window,
        liveIncidents,
        plannedNotices,
        health,
        pending: hasUnconfirmed,
        alertsUnavailable: snapshot?.alertsTimestamp === null,
        there: there.slice(0, 3),
        back: back.slice(0, 3),
        feed: feed.downSince
          ? { downSince: feed.downSince }
          : { timestamp: feed.snapshot?.feedTimestamp ?? null, fetchedAt: feed.fetchedAt ?? now },
        now,
      });
      const meaningful = (s: string | null) => s?.replace(/\n<i>Actualizado.*<\/i>$/, '') ?? null;
      if (cardMessageId === null) {
        ({ id: cardMessageId, pinned } = await this.sendCard(watch.telegramId, html, null));
        cardSent = true;
      } else if (meaningful(stored.cardText) !== meaningful(html)) {
        try {
          await this.deps.sender.edit(watch.telegramId, cardMessageId, html);
        } catch {
          ({ id: cardMessageId, pinned } = await this.sendCard(
            watch.telegramId,
            html,
            cardMessageId,
          ));
        }
        cardSent = true;
      }
      if (cardSent) cardText = html;
    }

    let sent = 0;
    for (const { notification: n, detectedAt: firstSeen } of toSend) {
      if (await this.alreadyTold(watch.userId, n, now)) continue;
      const text = renderLineNotification({ n, ...section, there, back });
      await this.deps.sender.send(watch.telegramId, text, { silent: this.deps.quiet ?? false });
      const sentAt = new Date();
      sent++;
      await this.deps.repo.logNotification({
        userId: watch.userId,
        tripId: watch.id,
        type: n.type,
        alertId:
          n.type === 'incident' ? n.alert.id : n.type === 'incident_resolved' ? n.alertId : null,
        trainNumber: null,
        detectedAt: firstSeen,
        feedTimestamp: feed.snapshot?.feedTimestamp ?? null,
        sentAt,
      });
      this.deps.onNotified?.({
        pseudonym: watch.pseudonym,
        type: `line.${n.type}`,
        detectedAt: firstSeen,
        sentAt,
        line: scope.lines.join('/'),
      });
      this.log('notified', {
        pseudonym: watch.pseudonym,
        type: `line.${n.type}`,
        latencyMs: sentAt.getTime() - firstSeen.getTime(),
      });
    }

    const next: StoredLineWatch = { policy: decision.state, cardText, pending };
    await this.deps.repo.saveWatch({
      tripId: watch.id,
      serviceDate: key,
      watchedTripId: null,
      state: next,
      cardMessageId,
      pinned,
    });
    this.seen.add(`${watch.id}|${key}`);
    return { card: cardSent, notifications: sent };
  }
}
