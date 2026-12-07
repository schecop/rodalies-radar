import { createHash } from 'node:crypto';
import type { DecodedFeed } from './feeds.ts';
import { RODALIES, type Network } from './network.ts';

// Route ids look like "51T0002R1" or "51T0110RT2" (space-padded in the static GTFS).
const ROUTE_RE = /^(\d{2})T\d{4}([A-Z][A-Z0-9]*)$/;
// Trip ids look like "5134M25786R1": núcleo, 2 digits, a letter, train number, line.
const TRIP_RE = /^(\d{2})\d{2}[A-Z](\d+?)([A-Z][A-Z0-9]*)$/;

export function parseRouteId(routeId: string): { nucleo: string; line: string } | null {
  const m = ROUTE_RE.exec(routeId.trim());
  return m ? { nucleo: m[1]!, line: m[2]! } : null;
}

export function parseTripId(
  tripId: string,
): { nucleo: string; trainNumber: string; line: string } | null {
  const m = TRIP_RE.exec(tripId.trim());
  return m ? { nucleo: m[1]!, trainNumber: m[2]!, line: m[3]! } : null;
}

export interface Alert {
  id: string;
  /** Hash of the text and the informed entities: changes when Renfe edits the alert. */
  version: string;
  text: string;
  lines: string[];
  routeIds: string[];
  stopIds: string[];
  /** True when Renfe tagged (nearly) every Rodalies line: usually network-wide notices. */
  taggedAllLines: boolean;
  start: number | null;
  end: number | null;
}

export interface TrainStatus {
  tripId: string;
  trainNumber: string;
  line: string;
  delaySec: number | null;
  cancelled: boolean;
  nextStopId: string | null;
  nextStopTime: number | null;
}

export interface Snapshot {
  /** Feed header timestamp (seconds), or null if the feed did not send one. */
  feedTimestamp: number | null;
  /** Alerts have their own publication clock; absent in snapshots saved by older versions. */
  alertsTimestamp?: number | null;
  alerts: Map<string, Alert>;
  trains: Map<string, TrainStatus>;
}

const ALL_LINES_THRESHOLD = 10;

/**
 * Keeps the network's alerts and merges duplicate ids (Renfe repeats an id, e.g. once for the
 * affected line and once tagged to every line). Stop-only alerts are kept only when the stop is
 * one of the network's stops: stop id prefixes do not identify the núcleo (51111 is Bellavista,
 * Seville, not Rodalies).
 */
export function normalizeAlerts(
  feed: DecodedFeed,
  networkStops: ReadonlySet<string> = new Set(),
  network: Network = RODALIES,
): Map<string, Alert> {
  const merged = new Map<
    string,
    {
      text: string;
      routeIds: Set<string>;
      stopIds: Set<string>;
      start: number | null;
      end: number | null;
    }
  >();
  for (const entity of feed.entity) {
    const alert = entity.alert;
    if (!alert) continue;
    const routeIds = new Set<string>();
    const stopIds = new Set<string>();
    for (const ie of alert.informedEntity ?? []) {
      const route = ie.routeId?.trim();
      const stop = ie.stopId?.trim();
      if (route && parseRouteId(route)?.nucleo === network.nucleo) routeIds.add(route);
      if (stop && networkStops.has(stop)) stopIds.add(stop);
    }
    if (routeIds.size === 0 && stopIds.size === 0) continue;
    const text = pickText(alert.descriptionText) ?? pickText(alert.headerText) ?? '';
    const period = alert.activePeriod?.[0];
    const existing = merged.get(entity.id);
    if (existing) {
      routeIds.forEach((r) => existing.routeIds.add(r));
      stopIds.forEach((s) => existing.stopIds.add(s));
    } else {
      merged.set(entity.id, {
        text,
        routeIds,
        stopIds,
        start: period?.start ?? null,
        end: period?.end ?? null,
      });
    }
  }
  const out = new Map<string, Alert>();
  for (const [id, a] of merged) {
    const routeIds = [...a.routeIds].sort();
    const stopIds = [...a.stopIds].sort();
    const lines = [...new Set(routeIds.map((r) => parseRouteId(r)!.line))].sort();
    out.set(id, {
      id,
      version: hash([a.text, ...routeIds, '|', ...stopIds].join('\n')),
      text: a.text,
      lines,
      routeIds,
      stopIds,
      taggedAllLines: lines.length >= ALL_LINES_THRESHOLD,
      start: a.start,
      end: a.end,
    });
  }
  return out;
}

/** Keeps the network's trains, with their delay, next stop and cancellation. */
export function normalizeTrains(
  feed: DecodedFeed,
  network: Network = RODALIES,
): Map<string, TrainStatus> {
  const out = new Map<string, TrainStatus>();
  for (const entity of feed.entity) {
    const tu = entity.tripUpdate;
    const tripId = tu?.trip.tripId?.trim();
    if (!tu || !tripId) continue;
    const parsed = parseTripId(tripId);
    if (parsed?.nucleo !== network.nucleo) continue;
    const next = tu.stopTimeUpdate?.[0];
    const event = next?.arrival ?? next?.departure;
    out.set(tripId, {
      tripId,
      trainNumber: parsed.trainNumber,
      line: parsed.line,
      delaySec: tu.delay ?? event?.delay ?? null,
      cancelled: tu.trip.scheduleRelationship === 'CANCELED',
      nextStopId: next?.stopId?.trim() ?? null,
      nextStopTime: event?.time ?? null,
    });
  }
  return out;
}

export function buildSnapshot(
  alertsFeed: DecodedFeed,
  tripUpdatesFeed: DecodedFeed,
  networkStops?: ReadonlySet<string>,
  network: Network = RODALIES,
): Snapshot {
  return {
    feedTimestamp: tripUpdatesFeed.header.timestamp ?? alertsFeed.header.timestamp ?? null,
    alertsTimestamp: alertsFeed.header.timestamp ?? null,
    alerts: normalizeAlerts(alertsFeed, networkStops, network),
    trains: normalizeTrains(tripUpdatesFeed, network),
  };
}

function pickText(t: { translation?: { text: string; language?: string }[] } | undefined) {
  const translations = t?.translation ?? [];
  return (translations.find((x) => x.language === 'es') ?? translations[0])?.text?.trim();
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16);
}

/** JSON-safe form of a snapshot, for persisting the last state. */
export interface SerializedSnapshot {
  feedTimestamp: number | null;
  alertsTimestamp?: number | null;
  alerts: Alert[];
  trains: TrainStatus[];
}

export function serializeSnapshot(s: Snapshot): SerializedSnapshot {
  return {
    feedTimestamp: s.feedTimestamp,
    ...(s.alertsTimestamp !== undefined ? { alertsTimestamp: s.alertsTimestamp } : {}),
    alerts: [...s.alerts.values()],
    trains: [...s.trains.values()],
  };
}

export function deserializeSnapshot(s: SerializedSnapshot): Snapshot {
  return {
    feedTimestamp: s.feedTimestamp,
    ...(s.alertsTimestamp !== undefined ? { alertsTimestamp: s.alertsTimestamp } : {}),
    alerts: new Map(s.alerts.map((a) => [a.id, a])),
    trains: new Map(s.trains.map((t) => [t.tripId, t])),
  };
}
