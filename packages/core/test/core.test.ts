import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildSnapshot,
  decodeFeed,
  deserializeSnapshot,
  diffSnapshots,
  fetchFeed,
  FeedUnavailableError,
  getNetwork,
  NETWORKS,
  normalizeAlerts,
  normalizeTrains,
  RODALIES,
  serializeSnapshot,
  parseRouteId,
  parseTripId,
  type Alert,
  type Network,
  type Snapshot,
  type TrainStatus,
} from '../src/index.ts';

// Recorded from gtfsrt.renfe.com on 2026-12-04 19:20 (Madrid).
const fixture = (name: string) =>
  decodeFeed(readFileSync(new URL(`./fixtures/${name}.pb`, import.meta.url)));

describe('ids', () => {
  it('parses Rodalies route ids, padded or not', () => {
    expect(parseRouteId('51T0002R1')).toEqual({ nucleo: '51', line: 'R1' });
    expect(parseRouteId('51T0110RT2  ')).toEqual({ nucleo: '51', line: 'RT2' });
    expect(parseRouteId('10T0011C4')).toEqual({ nucleo: '10', line: 'C4' });
    expect(parseRouteId('garbage')).toBeNull();
  });

  it('parses trip ids into núcleo, train number and line', () => {
    expect(parseTripId('5134M25786R1')).toEqual({ nucleo: '51', trainNumber: '25786', line: 'R1' });
    expect(parseTripId('3037V23569C1')).toEqual({ nucleo: '30', trainNumber: '23569', line: 'C1' });
  });
});

describe('recorded feeds', () => {
  const snapshot = buildSnapshot(fixture('alerts'), fixture('trip_updates'));

  it('keeps only Rodalies trains, and their line agrees with the vehicle label', () => {
    expect(snapshot.trains.size).toBeGreaterThan(50);
    for (const train of snapshot.trains.values()) expect(train.tripId.startsWith('51')).toBe(true);
    const labels = new Map(
      fixture('vehicle_positions').entity.map((e) => [
        e.vehicle?.trip?.tripId,
        e.vehicle?.vehicle?.label,
      ]),
    );
    let renumbered = 0;
    for (const train of snapshot.trains.values()) {
      const label = labels.get(train.tripId);
      if (!label) continue;
      expect(label.startsWith(`${train.line}-`)).toBe(true);
      // Known quirk: some trains run under another number than their trip id's (5 of 130 here,
      // e.g. trip 5137V30535R15 is labelled R15-15035). Users may quote either number.
      if (!label.startsWith(`${train.line}-${train.trainNumber}`)) renumbered++;
    }
    expect(renumbered).toBeLessThan(snapshot.trains.size / 10);
  });

  it('keeps Rodalies alerts, merges duplicate ids, and drops other núcleos', () => {
    expect(snapshot.alerts.size).toBeGreaterThan(0);
    for (const alert of snapshot.alerts.values()) {
      expect(alert.routeIds.every((r) => r.startsWith('51T'))).toBe(true);
    }
    const rawIds = fixture('alerts').entity.map((e) => e.id);
    expect(new Set(snapshot.alerts.keys()).size).toBe(snapshot.alerts.size);
    expect(rawIds.length).toBeGreaterThan(snapshot.alerts.size);
  });

  it('does not mistake a Seville stop (51111) for a Rodalies stop', () => {
    const alerts = normalizeAlerts(fixture('alerts'));
    for (const alert of alerts.values()) expect(alert.stopIds).not.toContain('51111');
  });

  it('a snapshot compared with itself produces no events', () => {
    expect(diffSnapshots(snapshot, snapshot)).toEqual([]);
  });

  it('retains the alerts feed timestamp and reads older stored snapshots', () => {
    expect(snapshot.alertsTimestamp).toBe(fixture('alerts').header.timestamp);
    expect(deserializeSnapshot(serializeSnapshot(snapshot)).alertsTimestamp).toBe(
      snapshot.alertsTimestamp,
    );
    const old = { feedTimestamp: snapshot.feedTimestamp, alerts: [], trains: [] };
    expect(deserializeSnapshot(old).alertsTimestamp).toBeUndefined();
  });
});

describe('diff', () => {
  const alert = (id: string, text: string): Alert => ({
    id,
    version: text,
    text,
    lines: ['R2'],
    routeIds: ['51T0025R2'],
    stopIds: [],
    taggedAllLines: false,
    start: 1,
    end: null,
  });
  const train = (delaySec: number | null, cancelled = false): TrainStatus => ({
    tripId: '5134M25786R1',
    trainNumber: '25786',
    line: 'R1',
    delaySec,
    cancelled,
    nextStopId: '71801',
    nextStopTime: 100,
  });
  const snap = (alerts: Alert[], trains: TrainStatus[]): Snapshot => ({
    feedTimestamp: 0,
    alerts: new Map(alerts.map((a) => [a.id, a])),
    trains: new Map(trains.map((t) => [t.tripId, t])),
  });

  it('reports new, updated and cleared alerts', () => {
    const a = snap([alert('A', 'avería'), alert('B', 'obras')], []);
    const b = snap([alert('A', 'avería resuelta'), alert('C', 'nueva')], []);
    expect(diffSnapshots(a, b).map((e) => `${e.type}:${'alert' in e ? e.alert.id : ''}`)).toEqual([
      'alert_updated:A',
      'alert_new:C',
      'alert_cleared:B',
    ]);
  });

  it('everything is new on the first poll', () => {
    expect(diffSnapshots(null, snap([alert('A', 'x')], [])).map((e) => e.type)).toEqual([
      'alert_new',
    ]);
  });

  it('reports every delay change as a number, with no threshold, and cancellations once', () => {
    const types = (from: TrainStatus, to: TrainStatus) =>
      diffSnapshots(snap([], [from]), snap([], [to])).map((e) => e.type);
    expect(types(train(0), train(0))).toEqual([]);
    expect(types(train(0), train(60))).toEqual(['train_delay_changed']);
    expect(types(train(300), train(240))).toEqual(['train_delay_changed']);
    expect(types(train(0), train(0, true))).toEqual(['train_cancelled']);
    expect(types(train(0, true), train(0, true))).toEqual([]);
    const first = diffSnapshots(null, snap([], [train(120), { ...train(0), tripId: 'x' }]));
    expect(first).toMatchObject([{ type: 'train_delay_changed', previousDelaySec: null }]);
  });
});

describe('fetchFeed', () => {
  it('turns an HTTP error into FeedUnavailableError, never an empty feed', async () => {
    const failing = async () => new Response('down', { status: 503 });
    await expect(fetchFeed('alerts', { fetch: failing })).rejects.toBeInstanceOf(
      FeedUnavailableError,
    );
  });

  it('turns an undecodable payload into FeedUnavailableError', async () => {
    const html = async () => new Response('<html>Request Rejected</html>', { status: 200 });
    await expect(fetchFeed('alerts', { fetch: html })).rejects.toThrow(/undecodable|unavailable/);
  });

  it('decodes a good payload', async () => {
    const bytes = readFileSync(new URL('./fixtures/alerts.pb', import.meta.url));
    const ok = async () => new Response(bytes, { status: 200 });
    const feed = await fetchFeed('alerts', { fetch: ok });
    expect(feed.entity.length).toBeGreaterThan(0);
  });
});

describe('networks', () => {
  // Not a launch network: only proves another núcleo is configuration, not code.
  const sevilla: Network = {
    id: 'sevilla-test',
    name: 'Cercanías Sevilla',
    nucleo: '30',
    cityWords: ['sevilla'],
    languages: ['es'],
    serviceDayStartSec: 4 * 3600,
  };

  it('reads another núcleo from the same feeds with a different Network', () => {
    const trains = normalizeTrains(fixture('trip_updates'), sevilla);
    expect(trains.size).toBeGreaterThan(0);
    for (const t of trains.values()) expect(t.tripId.startsWith('30')).toBe(true);
    // Bellavista (51111) is a Seville stop: its stop-only alert belongs to Sevilla's stops.
    const alerts = normalizeAlerts(fixture('alerts'), new Set(['51111']), sevilla);
    expect([...alerts.values()].some((a) => a.stopIds.includes('51111'))).toBe(true);
  });

  it('serves Rodalies only at launch, and rejects unknown networks loudly', () => {
    expect(Object.keys(NETWORKS)).toEqual(['rodalies']);
    expect(getNetwork('rodalies')).toBe(RODALIES);
    expect(() => getNetwork('madrid')).toThrow(/unknown network "madrid"/);
  });
});
