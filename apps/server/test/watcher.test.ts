import { RODALIES, type Alert, type Snapshot } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '../src/db/index.ts';
import { Repo } from '../src/repo.ts';
import { Watcher, type FeedView, type Sender } from '../src/watcher.ts';
import { testDb, testTimetable } from './helpers.ts';

const timetable = testTimetable();
// Monday 7 Dec 2026. The usual train: R2S 28015, Castelldefels 07:32 → Sants 07:55.
const TRIP_ID = '5140L28015R2S';
const at = (hhmm: string) => new Date(`2026-12-07T${hhmm}:00+01:00`);
const later = (hhmm: string) => new Date(at(hhmm).getTime() + 30_000);

function feed(
  opts: { delaySec?: number; cancelled?: boolean; alerts?: Alert[] } | 'down' | 'missing',
  now: Date,
): FeedView {
  if (opts === 'down')
    return { snapshot: null, fetchedAt: null, downSince: new Date(now.getTime() - 120_000) };
  const trains = new Map();
  if (opts !== 'missing' && opts.delaySec !== undefined) {
    trains.set(TRIP_ID, {
      tripId: TRIP_ID,
      trainNumber: '28015',
      line: 'R2S',
      delaySec: opts.delaySec,
      cancelled: opts.cancelled ?? false,
      nextStopId: '71705',
      nextStopTime: null,
    });
  }
  const alerts = new Map((opts === 'missing' ? [] : (opts.alerts ?? [])).map((a) => [a.id, a]));
  const snapshot: Snapshot = { feedTimestamp: now.getTime() / 1000 - 10, alerts, trains };
  return { snapshot, fetchedAt: now, downSince: null };
}

const alert = (id: string, text: string, startedAt: Date): Alert => ({
  id,
  version: text,
  text,
  lines: ['R2S'],
  routeIds: ['51T0007R2S'],
  stopIds: [],
  taggedAllLines: false,
  start: startedAt.getTime() / 1000,
  end: null,
});

describe('watcher', () => {
  let repo: Repo;
  let messages: { id: number; chat: number; html: string; silent: boolean; edits: number }[];
  let sender: Sender;
  let userId: string;

  const watcher = () =>
    new Watcher({ repo, timetable: () => timetable, network: RODALIES, sender });
  const card = () => messages.find((m) => m.html.startsWith('🚆'))!;
  const notes = () => messages.filter((m) => !m.html.startsWith('🚆')).map((m) => m.html);

  beforeEach(async () => {
    repo = new Repo(await testDb());
    messages = [];
    sender = {
      send: async (chat, html, { silent }) => {
        messages.push({ id: messages.length + 1, chat, html, silent, edits: 0 });
        return messages.length;
      },
      edit: async (_chat, id, html) => {
        const m = messages.find((x) => x.id === id)!;
        m.html = html;
        m.edits++;
      },
    };
    const { user } = await repo.touchUser(42);
    userId = user.id;
    await repo.addTrip(userId, {
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '28015',
      departureMin: 7 * 60 + 32,
      weekdays: 31,
    });
  });

  it('pins the train card until the trip is over', async () => {
    const pins: string[] = [];
    sender.pin = async (_chat, id) => void pins.push(`pin ${id}`);
    sender.unpin = async (_chat, id) => void pins.push(`unpin ${id}`);
    const w = watcher();
    await w.tick(feed('missing', at('06:40')), at('06:40'));
    await w.tick(feed({ delaySec: 0 }, at('07:40')), at('07:40'));
    expect(pins).toEqual(['pin 1']);
    // Well after the 07:55 arrival: the watch is over.
    await w.tick(feed({ delaySec: 0 }, at('09:30')), at('09:30'));
    expect(pins).toEqual(['pin 1', 'unpin 1']);
  });

  it('follows one morning: silent card, delay warning once, incident, cancellation', async () => {
    const w = watcher();
    // 06:20: before the window (opens 60 min before 07:32).
    await w.tick(feed({}, at('06:20')), at('06:20'));
    expect(messages).toEqual([]);

    // 06:40: the card arrives silently; the train has not started, which is not "no data".
    await w.tick(feed('missing', at('06:40')), at('06:40'));
    expect(messages).toHaveLength(1);
    expect(card().silent).toBe(true);
    expect(card().html).toMatch(/R2S 28015.*Castelldefels 07:32 → Barcelona-Sants 07:55/);
    expect(card().html).toMatch(/Aún no ha salido/);

    // 07:20: +6 min → the card shows it and one warning with sound.
    await w.tick(feed({ delaySec: 360 }, at('07:20')), at('07:20'));
    expect(card().html).toMatch(/\+6 min.*sale ~07:38, llega ~08:01/);
    expect(notes()).toHaveLength(0);
    expect(card().html).toMatch(/pendiente de confirmar/);
    await w.tick(feed({ delaySec: 360 }, later('07:20')), later('07:20'));
    expect(notes()).toEqual([
      expect.stringMatching(/va con al menos <b>\+6 min<\/b>: salida ~07:38/),
    ]);
    expect(messages.at(-1)!.silent).toBe(false);

    // 07:21: same data → no new message, no edit (only the "updated" line would change).
    const edits = card().edits;
    await w.tick(feed({ delaySec: 360 }, at('07:21')), at('07:21'));
    expect(card().edits).toBe(edits);
    expect(notes()).toHaveLength(1);

    // 07:22: +5 then +6 again (oscillation) → silence.
    await w.tick(feed({ delaySec: 300 }, at('07:22')), at('07:22'));
    await w.tick(feed({ delaySec: 360 }, at('07:23')), at('07:23'));
    expect(notes()).toHaveLength(1);

    // 07:24: a live incident in Gavà (on the section) and planned works: one warning, works on the card only.
    const incident = alert('INC', 'Retrasos por una avería en Gavà.', at('07:15'));
    const works = alert(
      'OBRAS',
      'Por obras en Gavà del 1 al 20 de diciembre, cambios de horario.',
      at('07:00'),
    );
    await w.tick(feed({ delaySec: 360, alerts: [incident, works] }, at('07:24')), at('07:24'));
    await w.tick(
      feed({ delaySec: 360, alerts: [incident, works] }, later('07:24')),
      later('07:24'),
    );
    expect(notes().at(-1)).toMatch(/Incidencia en tu tramo.*avería en Gavà/);
    expect(notes()).toHaveLength(2);
    expect(card().html).toMatch(/🚧 Por obras en Gavà/);

    // 07:25: the incident clears → "resolved" once.
    await w.tick(feed({ delaySec: 360, alerts: [works] }, at('07:25')), at('07:25'));
    await w.tick(feed({ delaySec: 360, alerts: [works] }, later('07:25')), later('07:25'));
    expect(notes().at(-1)).toMatch(/Ya no aparece la incidencia/);

    // 07:26: cancelled → warning with the next train.
    await w.tick(feed({ delaySec: 0, cancelled: true, alerts: [works] }, at('07:26')), at('07:26'));
    await w.tick(
      feed({ delaySec: 0, cancelled: true, alerts: [works] }, later('07:26')),
      later('07:26'),
    );
    expect(notes().at(-1)).toMatch(/Cancelado.*Siguiente: 08:02 R2S/);
    expect(card().html).toMatch(/CANCELADO/);

    // Every warning was logged for the latency metric.
    const logged = await repo.db.select().from(schema.notifications);
    expect(logged.map((n) => n.type)).toEqual([
      'delayed',
      'incident',
      'incident_resolved',
      'cancelled',
    ]);
  });

  it('never repeats warnings after a restart, and says when Renfe data is missing', async () => {
    await watcher().tick(feed({ delaySec: 600 }, at('07:00')), at('07:00'));
    expect(notes()).toHaveLength(0);
    // A new process (restart/deploy) with the same database: nothing is sent again.
    await watcher().tick(feed({ delaySec: 600 }, at('07:01')), at('07:01'));
    expect(notes()).toHaveLength(1);
    const [logged] = await repo.db.select().from(schema.notifications);
    expect(logged!.detectedAt).toEqual(at('07:00'));
    expect(messages.filter((m) => m.html.startsWith('🚆'))).toHaveLength(1);

    // Feed down: the card says so; no "resolved", no "on time".
    await watcher().tick(feed('down', at('07:05')), at('07:05'));
    expect(card().html).toMatch(/Tiempo real de Renfe no disponible/);
    expect(card().html).toMatch(/sin datos de Renfe desde las 07:03/);
  });

  it('confirms both a cancellation and its restoration on separate reads', async () => {
    const w = watcher();
    await w.tick(feed({ delaySec: 0, cancelled: true }, at('07:00')), at('07:00'));
    expect(notes()).toEqual([]);
    await w.tick(feed({ delaySec: 0, cancelled: true }, later('07:00')), later('07:00'));
    expect(notes()).toEqual([expect.stringMatching(/Cancelado/)]);
    await w.tick(feed({ delaySec: 0 }, at('07:01')), at('07:01'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ delaySec: 0 }, later('07:01')), later('07:01'));
    expect(notes()).toHaveLength(2);
    expect(notes()[1]).toMatch(/sin cancelación/);
  });

  it('discards a delay seen only once and confirms a sustained threshold with changing minutes', async () => {
    const w = watcher();
    await w.tick(feed({ delaySec: 600 }, at('07:00')), at('07:00'));
    await w.tick(feed({ delaySec: 0 }, later('07:00')), later('07:00'));
    expect(notes()).toEqual([]);
    expect(card().html).not.toMatch(/pendiente de confirmar/);
    await w.tick(feed({ delaySec: 480 }, at('07:01')), at('07:01'));
    await w.tick(feed({ delaySec: 540 }, later('07:01')), later('07:01'));
    expect(notes()).toEqual([expect.stringMatching(/\+8 min/)]);
    const [logged] = await repo.db.select().from(schema.notifications);
    expect(logged!.detectedAt).toEqual(at('07:01'));
  });

  it('does not use a previous train’s pending delay to confirm a replacement', async () => {
    const w = watcher();
    await w.tick(feed({ delaySec: 600 }, at('07:00')), at('07:00'));
    const [trip] = await repo.db.select().from(schema.trips);
    const row = await repo.getWatch(trip!.id, '20261207');
    await repo.saveWatch({ ...row!, watchedTripId: 'old-train' });
    await w.tick(feed({ delaySec: 600 }, at('07:01')), at('07:01'));
    expect(notes()).toEqual([]);
    await w.tick(feed({ delaySec: 600 }, at('07:02')), at('07:02'));
    expect(notes()).toHaveLength(1);
  });

  it('confirms a recovery using newer feed data for at least one minute', async () => {
    await watcher().tick(feed({ delaySec: 600 }, at('07:00')), at('07:00'));
    await watcher().tick(feed({ delaySec: 600 }, later('07:00')), later('07:00'));
    await watcher().tick(feed({ delaySec: 0 }, at('07:01')), at('07:01'));
    expect(notes()).toHaveLength(1);
    // A restart preserves the pending recovery and does not repeat the warning.
    await watcher().tick(feed({ delaySec: 0 }, at('07:02')), at('07:02'));
    expect(notes()).toHaveLength(2);
    expect(notes()[1]).toMatch(/vuelve a ir casi en hora/);
    await watcher().tick(feed({ delaySec: 0 }, at('07:03')), at('07:03'));
    expect(notes()).toHaveLength(2);
  });

  it('does not confirm recovery from a repeated feed sample or a brief reset', async () => {
    const w = watcher();
    await w.tick(feed({ delaySec: 600 }, at('07:00')), at('07:00'));
    await w.tick(feed({ delaySec: 600 }, later('07:00')), later('07:00'));
    const low = feed({ delaySec: 0 }, at('07:01'));
    await w.tick(low, at('07:01'));
    await w.tick(low, at('07:03'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ delaySec: 600 }, at('07:04')), at('07:04'));
    await w.tick(feed({ delaySec: 0 }, at('07:05')), at('07:05'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ delaySec: 0 }, at('07:06')), at('07:06'));
    expect(notes().at(-1)).toMatch(/vuelve a ir casi en hora/);
  });

  it('records a passing observation once and keeps it when a trip is deleted', async () => {
    const w = watcher();
    const initial = feed({ delaySec: 360 }, at('07:38'));
    const train = initial.snapshot!.trains.get(TRIP_ID)!;
    train.nextStopId = '71706'; // The next stop is beyond the watched origin.
    await w.tick(initial, at('07:38'));
    expect(card().html).not.toMatch(/ya había pasado/);
    const confirmed = feed({ delaySec: 360 }, at('07:39'));
    confirmed.snapshot!.trains.get(TRIP_ID)!.nextStopId = '71706';
    await w.tick(confirmed, at('07:39'));
    expect(card().html).toMatch(/ya había pasado por Castelldefels.*\+6 min/);
    const rows = await repo.db.select().from(schema.watchedDepartures);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId, watchedTripId: TRIP_ID, delaySec: 360 });
    await repo.db.delete(schema.trips);
    expect(await repo.db.select().from(schema.watchedDepartures)).toHaveLength(1);
    await repo.db.delete(schema.users);
    expect(await repo.db.select().from(schema.watchedDepartures)).toHaveLength(0);
  });

  it('does not infer a passage from a cancellation, a stale feed, or an unknown next stop', async () => {
    const w = watcher();
    const sample = feed({ delaySec: 0, cancelled: true }, at('07:38'));
    const train = sample.snapshot!.trains.get(TRIP_ID)!;
    train.nextStopId = '71706';
    await w.tick(sample, at('07:38'));
    train.cancelled = false;
    sample.downSince = at('07:37');
    await w.tick(sample, at('07:39'));
    sample.downSince = null;
    train.nextStopId = null;
    await w.tick(sample, at('07:40'));
    expect(await repo.db.select().from(schema.watchedDepartures)).toHaveLength(0);
    expect(card().html).not.toMatch(/ya había pasado/);
  });

  it('still sends the delay warning if recording the departure fails', async () => {
    vi.spyOn(repo, 'recordWatchedDeparture').mockRejectedValue(new Error('database error'));
    const sample = feed({ delaySec: 360 }, at('07:38'));
    sample.snapshot!.trains.get(TRIP_ID)!.nextStopId = '71706';
    await watcher().tick(sample, at('07:38'));
    const confirmed = feed({ delaySec: 360 }, at('07:39'));
    confirmed.snapshot!.trains.get(TRIP_ID)!.nextStopId = '71706';
    await watcher().tick(confirmed, at('07:39'));
    expect(notes()).toEqual([expect.stringMatching(/va con al menos <b>\+6 min/)]);
    expect(card().html).not.toMatch(/ya había pasado/);
  });

  it('does not repeat a delivered warning when creating the card fails', async () => {
    const send = sender.send;
    let failCard = false;
    const edit = sender.edit;
    sender.edit = async (chat, id, html) => {
      if (failCard) throw new Error('card unavailable');
      return edit(chat, id, html);
    };
    sender.send = async (chat, html, options) => {
      if (html.startsWith('🚆') && failCard) {
        failCard = false;
        throw new Error('card unavailable');
      }
      return send(chat, html, options);
    };
    const w = watcher();
    await w.tick(feed({ delaySec: 360 }, at('07:20')), at('07:20'));
    expect(notes()).toHaveLength(0);
    failCard = true;
    await w.tick(feed({ delaySec: 360 }, at('07:21')), at('07:21'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ delaySec: 360 }, at('07:22')), at('07:22'));
    expect(notes()).toHaveLength(1);
    expect(card()).toBeDefined();
  });

  it('says "no data" once when a train that should be running is missing near departure', async () => {
    // Boarding at Gavà (07:42): the train left Castelldefels at 07:32, so by 07:38 it should
    // be in the feed. Boarding at the origin, "not started yet" is normal and never a warning.
    await repo.db.delete(schema.trips);
    await repo.addTrip(userId, {
      fromStationId: '71706',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '28015',
      departureMin: 7 * 60 + 42,
      weekdays: 31,
    });
    await watcher().tick(feed('missing', at('07:30')), at('07:30'));
    expect(notes()).toEqual([]);
    expect(card().html).toMatch(/Aún no ha salido/);
    await watcher().tick(feed('missing', at('07:38')), at('07:38'));
    await watcher().tick(feed('missing', at('07:39')), at('07:39'));
    expect(notes()).toEqual([expect.stringMatching(/no da datos en vivo de tu R2S de las 07:42/)]);
    expect(card().html).toMatch(/Renfe no da datos en vivo/);
  });

  it('does not repeat a no-data warning after a single transient reappearance', async () => {
    await repo.db.delete(schema.trips);
    await repo.addTrip(userId, {
      fromStationId: '71706',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '28015',
      departureMin: 7 * 60 + 42,
      weekdays: 31,
    });
    const w = watcher();
    await w.tick(feed('missing', at('07:38')), at('07:38'));
    await w.tick(feed('missing', at('07:39')), at('07:39'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ delaySec: 0 }, at('07:40')), at('07:40'));
    await w.tick(feed('missing', at('07:41')), at('07:41'));
    await w.tick(feed('missing', at('07:42')), at('07:42'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ delaySec: 0 }, at('07:43')), at('07:43'));
    await w.tick(feed({ delaySec: 0 }, at('07:44')), at('07:44'));
    await w.tick(feed('missing', at('07:45')), at('07:45'));
    await w.tick(feed('missing', at('07:46')), at('07:46'));
    expect(notes()).toHaveLength(2);
  });

  it('watches the nearest train, and says so once, when the usual one does not run', async () => {
    await repo.db.delete(schema.trips);
    await repo.addTrip(userId, {
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '99999', // renumbered or cancelled from the timetable
      departureMin: 7 * 60 + 35,
      weekdays: 31,
    });
    let fetchedAt = at('06:00');
    const w = new Watcher({
      repo,
      timetable: () => timetable,
      timetableFetchedAt: () => fetchedAt,
      network: RODALIES,
      sender,
    });
    await w.tick(feed('missing', at('06:50')), at('06:50'));
    await w.tick(feed('missing', at('06:51')), at('06:51'));
    expect(notes()).toHaveLength(0);
    fetchedAt = at('06:52');
    await w.tick(feed('missing', at('06:52')), at('06:52'));
    expect(notes()).toEqual([
      expect.stringMatching(/tu tren habitual \(R2S 99999 de las 07:35\) no circula/),
    ]);
    expect(card().html).toMatch(/R2S 28015.*07:32/);
  });

  it('stays quiet on days the trip is not saved for, and after arrival', async () => {
    const saturday = new Date('2026-12-05T07:00:00+01:00');
    await watcher().tick(feed({ delaySec: 600 }, saturday), saturday);
    await watcher().tick(feed({ delaySec: 0 }, at('08:30')), at('08:30'));
    expect(messages).toEqual([]);
  });

  // ADR-0006: a trip for one day ("hoy", "el 4").
  describe('one-off trips', () => {
    const friday = (hhmm: string) => new Date(`2026-12-04T${hhmm}:00+01:00`);
    const saturday = (hhmm: string) => new Date(`2026-12-05T${hhmm}:00+01:00`);
    let oneOffId: string;

    beforeEach(async () => {
      await repo.db.delete(schema.trips);
      const trip = await repo.addTrip(userId, {
        fromStationId: '71705',
        toStationId: '71801',
        line: 'R2S',
        trainNumber: '28015',
        departureMin: 7 * 60 + 32,
        // Its weekday bit says Monday-Friday; the date wins.
        weekdays: 31,
        onDate: '2026-12-04',
      });
      oneOffId = trip.id;
    });

    it('is watched on its date only', async () => {
      await watcher().tick(feed('missing', friday('06:40')), friday('06:40'));
      expect(card().html).toMatch(/R2S 28015.*Castelldefels 07:32/);
      messages = [];
      // Monday 7 is a weekday of its mask, but not its date.
      await watcher().tick(feed({ delaySec: 600 }, at('07:20')), at('07:20'));
      expect(messages).toEqual([]);
    });

    it('unpins its card when the watch ends, and is deleted once its service day is over', async () => {
      const logs: { message: string; extra?: Record<string, unknown> }[] = [];
      const pins: string[] = [];
      sender.pin = async (_chat, id) => void pins.push(`pin ${id}`);
      sender.unpin = async (_chat, id) => void pins.push(`unpin ${id}`);
      const w = new Watcher({
        repo,
        timetable: () => timetable,
        network: RODALIES,
        sender,
        log: (message, extra) => void logs.push({ message, ...(extra ? { extra } : {}) }),
      });
      const weekly = await repo.addTrip(userId, {
        fromStationId: '71705',
        toStationId: '71801',
        line: 'R2S',
        trainNumber: '28015',
        departureMin: 7 * 60 + 32,
        weekdays: 31,
      });
      await w.tick(feed('missing', friday('06:40')), friday('06:40'));
      await w.tick(feed({ delaySec: 0 }, friday('09:30')), friday('09:30'));
      // Both trips' cards (weekly and one-off) were pinned and unpinned.
      expect(pins.filter((p) => p.startsWith('unpin'))).toHaveLength(2);
      // After midnight the service day may still run: kept until 04:00.
      await w.tick(feed({}, saturday('03:00')), saturday('03:00'));
      expect((await repo.listTrips(userId)).map((t) => t.id).sort()).toEqual(
        [oneOffId, weekly.id].sort(),
      );
      await w.tick(feed({}, saturday('04:00')), saturday('04:00'));
      expect((await repo.listTrips(userId)).map((t) => t.id)).toEqual([weekly.id]);
      // Its watches went with it; the log names the pseudonym only.
      expect(await repo.getWatch(oneOffId, '20261204')).toBeNull();
      const expired = logs.filter((l) => l.message === 'trip expired');
      expect(expired).toHaveLength(1);
      expect(Object.keys(expired[0]!.extra!)).toEqual(['pseudonym']);
      expect(messages.filter((m) => !m.html.startsWith('🚆'))).toEqual([]);
    });
  });
});
