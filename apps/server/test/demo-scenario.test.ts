import { FeedUnavailableError, type Alert } from '@rodalies-radar/core';
import { describe, expect, it } from 'vitest';
import { installDemoClock } from '../src/demo/clock.ts';
import { pickTrain, scenarioSnapshot } from '../src/demo/scenario.ts';
import { testTimetable } from './helpers.ts';

// testTimetable: R2S Castelldefels 06:02 → Gavà → Sants every 30 min, on 4-7 Dec 2026.
const tt = testTimetable();
const alert: Alert = {
  id: 'AVISO_1',
  version: 'v1',
  text: 'Texto real',
  lines: ['R2S'],
  routeIds: [],
  stopIds: [],
  taggedAllLines: false,
  start: null,
  end: null,
};
const alerts = new Map([[alert.id, alert]]);
const at = (hhmm: string) => new Date(`2026-12-07T${hhmm}:00+01:00`); // Monday

describe('demo scenario', () => {
  it('picks the first train from A to B at or after the given time', () => {
    const t = pickTrain(tt, '71705', '71801', '20261207', 7 * 3600 + 30 * 60);
    expect(t).toEqual({ trainNumber: '28015', line: 'R2S', departure: 7 * 3600 + 32 * 60 });
    expect(pickTrain(tt, '71801', '71705', '20261207', 0)).toBeNull(); // wrong direction
  });

  it('puts running trains on time, delays the target train, and keeps the real alerts', () => {
    const s = scenarioSnapshot(tt, alerts, at('07:35'), {
      name: '+12',
      delays: { '28015': 12 },
    });
    const target = [...s.trains.values()].find((t) => t.trainNumber === '28015');
    expect(target).toMatchObject({ line: 'R2S', delaySec: 720, cancelled: false });
    // Leaves Castelldefels 07:32 + 12 = 07:44: at 07:35 it has not left yet.
    expect(target?.nextStopId).toBe('71705');
    expect(target?.nextStopTime).toBe(Math.floor(at('07:44').getTime() / 1000));
    const later = scenarioSnapshot(tt, alerts, at('07:50'), {
      name: '+12',
      delays: { '28015': 12 },
    });
    // Gavà 07:42 + 12 = 07:54.
    expect(later.trains.get(target!.tripId)?.nextStopId).toBe('71706');
    const others = [...s.trains.values()].filter((t) => t.trainNumber !== '28015');
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((t) => t.delaySec === 0)).toBe(true);
    expect(s.alerts.get('AVISO_1')?.text).toBe('Texto real');
    expect(s.feedTimestamp).toBe(Math.floor(at('07:35').getTime() / 1000));
  });

  it('leaves out trains that ended or start more than 20 minutes later', () => {
    const numbers = (hhmm: string) =>
      [...scenarioSnapshot(tt, alerts, at(hhmm), { name: '0', delays: {} }).trains.values()].map(
        (t) => t.trainNumber,
      );
    expect(numbers('07:35')).toContain('28015'); // 07:32 → Sants 07:55, running
    expect(numbers('07:35')).not.toContain('28014'); // 07:02 → Sants 07:25, done
    expect(numbers('07:35')).not.toContain('28016'); // starts 08:02, 27 min ahead
    expect(numbers('07:45')).toContain('28016'); // 17 min ahead
  });

  it('marks a cancelled train and throws for a feed that is down', () => {
    const s = scenarioSnapshot(tt, alerts, at('07:35'), {
      name: 'x',
      delays: {},
      cancelled: ['28015'],
    });
    expect([...s.trains.values()].find((t) => t.trainNumber === '28015')?.cancelled).toBe(true);
    expect(() =>
      scenarioSnapshot(tt, alerts, at('07:35'), { name: 'down', delays: {}, down: true }),
    ).toThrow(FeedUnavailableError);
  });
});

describe('demo clock', () => {
  it('shifts new Date() and Date.now() but keeps Date working as a class', () => {
    const RealDate = Date;
    try {
      installDemoClock(new Date('2026-12-14T06:50:00+01:00'));
      expect(Math.abs(Date.now() - RealDate.parse('2026-12-14T05:50:00Z'))).toBeLessThan(5_000);
      expect(new Date().getUTCHours()).toBe(5);
      expect(new Date(0).getTime()).toBe(0);
      expect(new Date() instanceof RealDate).toBe(true);
      expect(Date.UTC(2026, 0, 1)).toBe(RealDate.UTC(2026, 0, 1));
    } finally {
      globalThis.Date = RealDate;
    }
  });
});
