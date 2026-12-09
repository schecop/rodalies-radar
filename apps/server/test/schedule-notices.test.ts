import type { Schedule, ScheduleChange } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.ts';
import { Repo } from '../src/repo.ts';
import { formatDates, notifyScheduleChanges } from '../src/schedule-notices.ts';
import type { Sender } from '../src/watcher.ts';
import { testDb, testTimetable } from './helpers.ts';

const timetable = testTimetable();
const r2s28015 = [...timetable.schedules.values()].find((s) => s.trainNumber === '28015')!;

const change = (after: Schedule | null, dates: string[]): ScheduleChange => ({
  kind: after ? 'changed' : 'removed',
  line: 'R2S',
  trainNumber: '28015',
  dates,
  before: r2s28015,
  after,
});

/** The test timetable with `next` in place of `old`, its station index included. */
function replaced(old: Schedule, next: Schedule) {
  const schedules = new Map(timetable.schedules);
  schedules.delete(old.id);
  schedules.set(next.id, next);
  const callsByStation = new Map<string, { schedule: Schedule; index: number }[]>();
  for (const [station, calls] of timetable.callsByStation)
    callsByStation.set(
      station,
      calls.filter((c) => c.schedule.id !== old.id),
    );
  next.stops.forEach((stop, index) => {
    const calls = callsByStation.get(stop.stopId) ?? [];
    calls.push({ schedule: next, index });
    callsByStation.set(stop.stopId, calls);
  });
  return { ...timetable, schedules, callsByStation };
}

describe('schedule change notices', () => {
  let repo: Repo;
  let sent: { chat: number; html: string; silent: boolean }[];
  const sender: Sender = {
    send: async (chat, html, { silent }) => (sent.push({ chat, html, silent }), sent.length),
    edit: async () => {},
  };

  beforeEach(async () => {
    repo = new Repo(await testDb());
    sent = [];
    const { user } = await repo.touchUser(42);
    // Castelldefels 07:32 → Sants, weekdays only.
    await repo.addTrip(user.id, {
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '28015',
      departureMin: 7 * 60 + 32,
      weekdays: 31,
    });
  });

  it('tells the commuter once when their usual train moves, only for their days', async () => {
    const later: Schedule = {
      ...r2s28015,
      id: 'later',
      stops: r2s28015.stops.map((s) => ({
        ...s,
        arrival: s.arrival + 480,
        departure: s.departure + 480,
      })),
    };
    // Fri 4, Sat 5 (not a commuting day) and Mon 7.
    const changes = [change(later, ['20261204', '20261205', '20261207'])];
    const updated = { ...timetable, schedules: new Map(timetable.schedules) };
    updated.schedules.delete(r2s28015.id);
    updated.schedules.set(later.id, later);
    const first = () => new Date('2026-12-04T05:15:00+01:00');
    const next = () => new Date('2026-12-04T05:16:00+01:00');
    expect(await notifyScheduleChanges(changes, updated, { repo, sender, now: first })).toBe(0);
    expect(sent).toHaveLength(0);
    expect(await notifyScheduleChanges([], updated, { repo, sender, now: first })).toBe(0);
    expect(
      await notifyScheduleChanges([], updated, { repo, sender, now: next, readAt: first() }),
    ).toBe(0);
    expect(await notifyScheduleChanges([], updated, { repo, sender, now: next })).toBe(1);
    expect(sent[0]!.html).toBe(
      '📅 <b>Cambio de horario de Renfe:</b> tu R2S 28015 de las 07:32 (Castelldefels → Barcelona-Sants) saldrá a las <b>07:40</b> (8 min más tarde) el vie 4 dic y lun 7 dic.\n<i>Según el horario publicado; puede volver a cambiar.</i>',
    );
    // The same refresh seen again (restart): nothing new.
    expect(await notifyScheduleChanges(changes, updated, { repo, sender, now: next })).toBe(0);
    const [n] = await repo.db.select().from(schema.notifications);
    expect(n).toMatchObject({ type: 'schedule_change', trainNumber: '28015' });
  });

  it('discards a timetable change that is not present in the next download', async () => {
    const later: Schedule = {
      ...r2s28015,
      id: 'later',
      stops: r2s28015.stops.map((s) => ({ ...s, departure: s.departure + 480 })),
    };
    await notifyScheduleChanges([change(later, ['20261207'])], timetable, {
      repo,
      sender,
      now: () => new Date('2026-12-07T05:15:00+01:00'),
    });
    await notifyScheduleChanges([], timetable, {
      repo,
      sender,
      now: () => new Date('2026-12-07T05:16:00+01:00'),
    });
    expect(sent).toEqual([]);
    expect(await repo.pendingScheduleNotices()).toEqual([]);
  });

  it('does not announce a return to the saved time after an unconfirmed change', async () => {
    const later: Schedule = {
      ...r2s28015,
      id: 'later',
      stops: r2s28015.stops.map((s) => ({ ...s, departure: s.departure + 480 })),
    };
    await notifyScheduleChanges([change(later, ['20261207'])], timetable, {
      repo,
      sender,
      now: () => new Date('2026-12-04T05:15:00+01:00'),
    });
    const reverted = { ...change(r2s28015, ['20261207']), before: later };
    await notifyScheduleChanges([reverted], timetable, {
      repo,
      sender,
      now: () => new Date('2026-12-05T05:15:00+01:00'),
    });
    expect(sent).toEqual([]);
    expect(await repo.pendingScheduleNotices()).toEqual([]);
  });

  it('omits dates that passed while waiting for the next daily download', async () => {
    const later: Schedule = {
      ...r2s28015,
      id: 'later',
      stops: r2s28015.stops.map((s) => ({ ...s, departure: s.departure + 480 })),
    };
    const updated = { ...timetable, schedules: new Map(timetable.schedules) };
    updated.schedules.delete(r2s28015.id);
    updated.schedules.set(later.id, later);
    await notifyScheduleChanges([change(later, ['20261204', '20261207'])], updated, {
      repo,
      sender,
      now: () => new Date('2026-12-04T05:15:00+01:00'),
    });
    await notifyScheduleChanges([], updated, {
      repo,
      sender,
      now: () => new Date('2026-12-05T05:15:00+01:00'),
    });
    expect(sent[0]!.html).toContain('lun 7 dic');
    expect(sent[0]!.html).not.toContain('vie 4 dic');
  });

  it('says when it stops serving their section, with the nearest train that day', async () => {
    const fromGava: Schedule = { ...r2s28015, id: 'gava', stops: r2s28015.stops.slice(1) };
    const updated = replaced(r2s28015, fromGava);
    await notifyScheduleChanges([change(fromGava, ['20261207'])], updated, {
      repo,
      sender,
      now: () => new Date('2026-12-07T05:15:00+01:00'),
    });
    await notifyScheduleChanges([], updated, {
      repo,
      sender,
      now: () => new Date('2026-12-07T05:16:00+01:00'),
    });
    expect(sent[0]!.html).toMatch(
      /tu R2S 28015 de las 07:32 \(Castelldefels → Barcelona-Sants\) no hará tu trayecto el lun 7 dic\./,
    );
    expect(sent[0]!.html).toMatch(/Ese día vigilaré el tren más cercano/);
  });

  it('a train Renfe only relabels (R2S → R2) is still theirs: no notice (F37)', async () => {
    const asR2: Schedule = { ...r2s28015, id: 'as-r2', line: 'R2' };
    const updated = replaced(r2s28015, asR2);
    // Even a candidate queued before the fix, from the per-line comparison, is discarded.
    await notifyScheduleChanges([change(null, ['20261207'])], updated, {
      repo,
      sender,
      now: () => new Date('2026-12-07T05:15:00+01:00'),
    });
    await notifyScheduleChanges([], updated, {
      repo,
      sender,
      now: () => new Date('2026-12-07T05:16:00+01:00'),
    });
    expect(sent).toEqual([]);
    expect(await repo.pendingScheduleNotices()).toEqual([]);
  });

  it('ignores changes elsewhere on the line, other trains and weekend-only dates', async () => {
    const otherSection: Schedule = {
      ...r2s28015,
      id: 'x',
      stops: [...r2s28015.stops, { stopId: '72400', arrival: 99_999, departure: 99_999 }],
    };
    const other = { ...change(null, ['20261207']), trainNumber: '28016' };
    const weekend = change(null, ['20261205', '20261206']);
    const n = await notifyScheduleChanges(
      [change(otherSection, ['20261207']), other, weekend],
      timetable,
      { repo, sender },
    );
    expect(n).toBe(0);
    expect(sent).toEqual([]);
  });

  it('formats dates in Spanish, compactly', () => {
    expect(formatDates(['20261207'])).toBe('lun 7 dic');
    expect(
      formatDates(['20261207', '20261208', '20261209', '20261210', '20261211', '20261214']),
    ).toBe('lun 7 dic, mar 8 dic, mié 9 dic, jue 10 dic y 2 días más');
  });
});
