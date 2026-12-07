import { describe, expect, it } from 'vitest';
import {
  activeLineWindow,
  decideLineNotifications,
  EMPTY_LINE_WATCH_STATE,
  isDisrupted,
  sectionHealth,
  type Alert,
  type LiveDeparture,
  type SectionHealth,
} from '../src/index.ts';

const at = (iso: string) => new Date(`${iso}+01:00`);
const MON_FRI = 31;
const watch = {
  weekdays: MON_FRI,
  windows: [
    { start: 7 * 60, end: 9 * 60 },
    { start: 17 * 60, end: 20 * 60 },
  ],
};

describe('activeLineWindow', () => {
  it('starts 30 minutes before a window and ends with it', () => {
    expect(activeLineWindow(watch, at('2026-12-07T06:29:00'))).toBeNull();
    expect(activeLineWindow(watch, at('2026-12-07T06:30:00'))).toMatchObject({
      date: '20261207',
      index: 0,
    });
    expect(activeLineWindow(watch, at('2026-12-07T09:00:00'))?.index).toBe(0);
    expect(activeLineWindow(watch, at('2026-12-07T09:01:00'))).toBeNull();
    expect(activeLineWindow(watch, at('2026-12-07T18:00:00'))?.index).toBe(1);
  });

  it('only on its days', () => {
    expect(activeLineWindow(watch, at('2026-12-12T08:00:00'))).toBeNull(); // Saturday
  });

  it('all day means service hours, past midnight included', () => {
    const allDay = { weekdays: MON_FRI, windows: null };
    expect(activeLineWindow(allDay, at('2026-12-07T04:00:00'))).toBeNull();
    expect(activeLineWindow(allDay, at('2026-12-07T13:00:00'))?.date).toBe('20261207');
    // 00:15 on Tuesday belongs to Monday's service day.
    expect(activeLineWindow(allDay, at('2026-12-08T00:15:00'))?.date).toBe('20261207');
  });

  it('a one-off watch is active on its service date only, past midnight included (ADR-0006)', () => {
    const once = { weekdays: 1, onDate: '2026-12-07', windows: null };
    expect(activeLineWindow(once, at('2026-12-07T13:00:00'))?.date).toBe('20261207');
    expect(activeLineWindow(once, at('2026-12-08T00:15:00'))?.date).toBe('20261207');
    // Next Monday has the same weekday, but not the date.
    expect(activeLineWindow(once, at('2026-12-14T13:00:00'))).toBeNull();
    expect(activeLineWindow({ ...once, weekdays: MON_FRI }, at('2026-12-08T13:00:00'))).toBeNull();
  });
});

const dep = (live: LiveDeparture['live']) => ({ live }) as LiveDeparture;
const onTime = dep({ kind: 'live', delaySec: 60, cancelled: false } as LiveDeparture['live']);
const late = (min: number) =>
  dep({ kind: 'live', delaySec: min * 60, cancelled: false } as LiveDeparture['live']);
const cancelled = dep({ kind: 'live', delaySec: 0, cancelled: true } as LiveDeparture['live']);
const noData = dep({ kind: 'no_data' } as LiveDeparture['live']);

describe('sectionHealth', () => {
  it('counts late and cancelled trains among those with live data', () => {
    const h = sectionHealth([onTime, late(12), late(25), cancelled, noData]);
    expect(h).toEqual({ trains: 5, live: 4, late: 2, cancelled: 1, worstDelayMin: 25 });
    expect(isDisrupted(h)).toBe(true);
  });

  it('one late train among many is not a disruption', () => {
    expect(isDisrupted(sectionHealth([onTime, onTime, late(15), onTime]))).toBe(false);
  });

  it('two cancellations are', () => {
    expect(isDisrupted(sectionHealth([onTime, cancelled, cancelled, onTime]))).toBe(true);
  });
});

const alert = (id: string, text = `incidencia ${id}`): Alert => ({
  id,
  version: text,
  text,
  lines: ['R2S'],
  routeIds: [],
  stopIds: [],
  taggedAllLines: false,
  start: null,
  end: null,
});
const healthy: SectionHealth = { trains: 6, live: 6, late: 0, cancelled: 0, worstDelayMin: 2 };
const bad: SectionHealth = { trains: 6, live: 6, late: 4, cancelled: 1, worstDelayMin: 30 };
const now = Date.parse('2026-12-07T08:00:00+01:00');

describe('decideLineNotifications', () => {
  it('notifies a new incident once, and its end once', () => {
    let s = EMPTY_LINE_WATCH_STATE;
    let r = decideLineNotifications(s, {
      incidents: [alert('a')],
      health: healthy,
      feedDownSince: null,
      now,
    });
    expect(r.notifications.map((n) => n.type)).toEqual(['incident']);
    s = r.state;
    r = decideLineNotifications(s, {
      incidents: [alert('a')],
      health: healthy,
      feedDownSince: null,
      now,
    });
    expect(r.notifications).toEqual([]);
    r = decideLineNotifications(r.state, {
      incidents: [],
      health: healthy,
      feedDownSince: null,
      now,
    });
    expect(r.notifications).toEqual([
      { type: 'incident_resolved', alertId: 'a', text: 'incidencia a' },
    ]);
  });

  it('notifies a disruption once, and when it is over', () => {
    let r = decideLineNotifications(EMPTY_LINE_WATCH_STATE, {
      incidents: [],
      health: bad,
      feedDownSince: null,
      now,
    });
    expect(r.notifications.map((n) => n.type)).toEqual(['disrupted']);
    r = decideLineNotifications(r.state, { incidents: [], health: bad, feedDownSince: null, now });
    expect(r.notifications).toEqual([]);
    // Over once at most one train is late and none is cancelled.
    r = decideLineNotifications(r.state, {
      incidents: [],
      health: { ...healthy, late: 1 },
      feedDownSince: null,
      now,
    });
    expect(r.notifications.map((n) => n.type)).toEqual(['disruption_over']);
  });

  it('reports a feed outage as a candidate and never resolves incidents while down', () => {
    const withIncident = decideLineNotifications(EMPTY_LINE_WATCH_STATE, {
      incidents: [alert('a')],
      health: healthy,
      feedDownSince: null,
      now,
    }).state;
    let r = decideLineNotifications(withIncident, {
      incidents: null,
      health: null,
      feedDownSince: now - 60_000,
      now,
    });
    expect(r.notifications).toEqual([{ type: 'feed_down', since: now - 60_000 }]);
    r = decideLineNotifications(r.state, {
      incidents: null,
      health: null,
      feedDownSince: now - 6 * 60_000,
      now,
    });
    expect(r.notifications).toEqual([]);
    expect(r.state.incidents).toHaveProperty('a');
    r = decideLineNotifications(r.state, {
      incidents: [alert('a')],
      health: healthy,
      feedDownSince: null,
      now,
    });
    expect(r.notifications).toEqual([{ type: 'feed_back' }]);
  });
});
