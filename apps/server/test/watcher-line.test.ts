import { RODALIES, type Alert, type Snapshot } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db/index.ts';
import { Repo } from '../src/repo.ts';
import { Watcher, type FeedView, type Sender } from '../src/watcher.ts';
import { testDb, testTimetable } from './helpers.ts';

const timetable = testTimetable();
// Monday 7 Dec 2026. R2S Castelldefels → Gavà → Sants every 30 min (07:02 = 28014, 07:32 = 28015…).
const at = (hhmm: string) => new Date(`2026-12-07T${hhmm}:00+01:00`);
const later = (hhmm: string) => new Date(at(hhmm).getTime() + 30_000);
const tripId = (n: number) => `5140L${n}R2S`;

function feed(
  opts: { trains?: Record<number, { delayMin?: number; cancelled?: boolean }>; alerts?: Alert[] },
  now: Date,
): FeedView {
  const trains = new Map();
  for (const [n, s] of Object.entries(opts.trains ?? {})) {
    trains.set(tripId(Number(n)), {
      tripId: tripId(Number(n)),
      trainNumber: n,
      line: 'R2S',
      delaySec: (s.delayMin ?? 0) * 60,
      cancelled: s.cancelled ?? false,
      nextStopId: '71705',
      nextStopTime: null,
    });
  }
  const alerts = new Map((opts.alerts ?? []).map((a) => [a.id, a]));
  const snapshot: Snapshot = { feedTimestamp: now.getTime() / 1000 - 10, alerts, trains };
  return { snapshot, fetchedAt: now, downSince: null };
}
const down = (since: Date): FeedView => ({ snapshot: null, fetchedAt: null, downSince: since });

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

describe('line watch', () => {
  let repo: Repo;
  let messages: { id: number; html: string; silent: boolean; edits: number }[];
  let sender: Sender;
  let userId: string;

  const watcher = () =>
    new Watcher({ repo, timetable: () => timetable, network: RODALIES, sender });
  const card = () => messages.find((m) => m.html.startsWith('〰️'));
  const notes = () =>
    messages.filter((m) => !m.html.startsWith('〰️') && !m.html.startsWith('🚆')).map((m) => m.html);

  beforeEach(async () => {
    repo = new Repo(await testDb());
    messages = [];
    sender = {
      send: async (_chat, html, { silent }) => {
        messages.push({ id: messages.length + 1, html, silent, edits: 0 });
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
      kind: 'line',
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      weekdays: 31,
      windows: [{ start: 7 * 60, end: 9 * 60 }],
    });
  });

  it('pins the card while the window lasts and unpins it after', async () => {
    const pins: string[] = [];
    sender.pin = async (_chat, id) => void pins.push(`pin ${id}`);
    sender.unpin = async (_chat, id) => void pins.push(`unpin ${id}`);
    const w = watcher();
    await w.tick(feed({}, at('06:30')), at('06:30'));
    expect(pins).toEqual([`pin ${card()!.id}`]);
    await w.tick(feed({}, at('08:00')), at('08:00'));
    expect(pins).toHaveLength(1); // still the window: stays pinned, pinned once
    await w.tick(feed({}, at('09:30')), at('09:30'));
    expect(pins).toEqual([`pin ${card()!.id}`, `unpin ${card()!.id}`]);
    await w.tick(feed({}, at('09:31')), at('09:31'));
    expect(pins).toHaveLength(2); // unpinned once
  });

  it('follows a morning window: silent card, incident once, then its end', async () => {
    const w = watcher();
    await w.tick(feed({}, at('06:20')), at('06:20'));
    expect(messages).toEqual([]);

    // 06:30: 30 min before the window, the card arrives silently.
    await w.tick(feed({}, at('06:30')), at('06:30'));
    expect(card()?.silent).toBe(true);
    expect(card()!.html).toMatch(/R2S · Castelldefels ↔ Barcelona-Sants<\/b> · 7:00–9:00/);
    // The origin is named: "→ Sants: 06:32" read as the arrival time (5 Dec).
    expect(card()!.html).toContain('<b>Castelldefels → Sants</b>: 06:32');
    expect(card()!.html).toContain('<b>Sants → Castelldefels</b>:');

    // 07:00: trains on time, then a live incident at Gavà → one warning with sound.
    await w.tick(feed({ trains: { 28014: {}, 28015: {} } }, at('06:59')), at('06:59'));
    expect(card()!.html).toMatch(/✅ Trenes en hora/);
    const incident = alert('INC', 'Retrasos por una avería en Gavà.', at('06:58'));
    await w.tick(feed({ trains: { 28014: {} }, alerts: [incident] }, at('07:00')), at('07:00'));
    await w.tick(feed({ trains: { 28014: {} }, alerts: [incident] }, at('07:01')), at('07:01'));
    expect(notes()).toEqual([
      expect.stringMatching(
        /Incidencia en tu tramo.*R2S · Castelldefels ↔ Barcelona-Sants.*avería en Gavà/,
      ),
    ]);
    expect(messages.at(-1)!.silent).toBe(false);
    expect(card()!.html).toMatch(/Incidencia en tu tramo/);

    await w.tick(feed({ trains: { 28014: {} } }, at('07:10')), at('07:10'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ trains: { 28014: {} } }, later('07:10')), later('07:10'));
    expect(notes().at(-1)).toMatch(/Ya no aparece la incidencia/);

    // An incident on another section (Aeroport) or line is not theirs.
    const elsewhere = { ...alert('FAR', 'Avería en Aeroport.', at('07:10')), lines: ['R2N'] };
    await w.tick(feed({ trains: { 28014: {} }, alerts: [elsewhere] }, at('07:12')), at('07:12'));
    expect(notes()).toHaveLength(2);
  });

  it('warns once when the section runs badly, and when it recovers', async () => {
    const w = watcher();
    await w.tick(
      feed({ trains: { 28015: { delayMin: 15 }, 28016: { delayMin: 22 } } }, at('07:30')),
      at('07:30'),
    );
    expect(notes()).toEqual([]);
    expect(card()!.html).toMatch(/El tramo va mal/);
    await w.tick(
      feed({ trains: { 28015: { delayMin: 16 }, 28016: { delayMin: 20 } } }, at('07:31')),
      at('07:31'),
    );
    expect(notes()).toEqual([expect.stringMatching(/Tu tramo va mal ahora.*2 de 2 trenes.*\+20/s)]);
    await w.tick(feed({ trains: { 28016: { delayMin: 2 }, 28017: {} } }, at('07:50')), at('07:50'));
    expect(notes()).toHaveLength(1);
    await w.tick(
      feed({ trains: { 28016: { delayMin: 2 }, 28017: {} } }, later('07:50')),
      later('07:50'),
    );
    expect(notes().at(-1)).toMatch(/vuelve a ir casi con normalidad/);
  });

  it('says when Renfe stops sending data, never "no incidents", and when it is back', async () => {
    const w = watcher();
    await w.tick(feed({ trains: { 28015: {} } }, at('07:30')), at('07:30'));
    await w.tick(down(at('07:40')), at('07:42'));
    expect(notes()).toEqual([]); // a short outage is not news
    expect(card()!.html).toMatch(/Tiempo real de Renfe no disponible desde las 07:40/);
    expect(card()!.html).not.toMatch(/Sin incidencias/);
    await w.tick(down(at('07:40')), at('07:46'));
    expect(notes()).toEqual([
      expect.stringMatching(/no envía datos en tiempo real desde las 07:40/),
    ]);
    const [logged] = await repo.db.select().from(schema.notifications);
    expect(logged!.detectedAt).toEqual(at('07:40'));
    await w.tick(down(at('07:40')), at('07:47'));
    await w.tick(down(at('07:40')), at('07:48'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ trains: { 28016: {} } }, at('07:50')), at('07:50'));
    expect(notes()).toHaveLength(1);
    await w.tick(feed({ trains: { 28016: {} } }, later('07:50')), later('07:50'));
    expect(notes().at(-1)).toMatch(/Vuelvo a recibir/);
  });

  it('never repeats a warning after a restart', async () => {
    const incident = alert('INC', 'Avería en Gavà.', at('07:20'));
    await watcher().tick(feed({ alerts: [incident] }, at('07:20')), at('07:20'));
    await watcher().tick(feed({ alerts: [incident] }, at('07:21')), at('07:21'));
    expect(notes()).toHaveLength(1);
    expect(messages.filter((m) => m.html.startsWith('〰️'))).toHaveLength(1);
  });

  it('does not confirm an incident when the alerts feed has no freshness timestamp', async () => {
    const w = watcher();
    const incident = alert('INC', 'Avería en Gavà.', at('07:20'));
    const first = feed({ alerts: [incident] }, at('07:20'));
    first.snapshot!.alertsTimestamp = null;
    await w.tick(first, at('07:20'));
    const second = feed({ alerts: [incident] }, at('07:21'));
    second.snapshot!.alertsTimestamp = null;
    await w.tick(second, at('07:21'));
    expect(notes()).toEqual([]);
    expect(card()!.html).toMatch(/no puedo confirmar las incidencias/);
    const third = feed({ alerts: [incident] }, at('07:22'));
    third.snapshot!.alertsTimestamp = at('07:22').getTime() / 1000;
    await w.tick(third, at('07:22'));
    const fourth = feed({ alerts: [incident] }, at('07:23'));
    fourth.snapshot!.alertsTimestamp = at('07:23').getTime() / 1000;
    await w.tick(fourth, at('07:23'));
    expect(notes()).toHaveLength(1);
  });

  it('sends an incident once per user, even with a usual train on the same section', async () => {
    await repo.addTrip(userId, {
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '28015',
      departureMin: 7 * 60 + 32,
      weekdays: 31,
    });
    const incident = alert('INC', 'Avería en Gavà.', at('07:20'));
    await watcher().tick(
      feed({ trains: { 28015: {} }, alerts: [incident] }, at('07:20')),
      at('07:20'),
    );
    await watcher().tick(
      feed({ trains: { 28015: {} }, alerts: [incident] }, later('07:20')),
      later('07:20'),
    );
    await watcher().tick(feed({ trains: { 28015: {} } }, at('07:25')), at('07:25'));
    await watcher().tick(feed({ trains: { 28015: {} } }, later('07:25')), later('07:25'));
    expect(notes().filter((n) => /Incidencia en tu tramo/.test(n))).toHaveLength(1);
    expect(notes().filter((n) => /Ya no aparece/.test(n))).toHaveLength(1);
    // Both cards still show it while it lasts; only the sound warning is deduplicated.
    expect(messages.filter((m) => m.html.startsWith('🚆'))).toHaveLength(1);
  });

  it('stays quiet outside its windows and days; all-day watches warn without a card', async () => {
    const saturday = new Date('2026-12-05T08:00:00+01:00');
    const incident = alert('INC', 'Avería en Gavà.', at('07:00'));
    await watcher().tick(feed({ alerts: [incident] }, saturday), saturday);
    await watcher().tick(feed({ alerts: [incident] }, at('12:00')), at('12:00'));
    expect(messages).toEqual([]);
    await watcher().tick(feed({ alerts: [incident] }, later('12:00')), later('12:00'));
    expect(messages).toEqual([]);

    await repo.db.delete(schema.trips);
    await repo.addTrip(userId, {
      kind: 'line',
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      weekdays: 127,
      windows: null,
    });
    await watcher().tick(feed({ alerts: [incident] }, at('12:00')), at('12:00'));
    expect(messages).toEqual([]);
    await watcher().tick(feed({ alerts: [incident] }, later('12:00')), later('12:00'));
    expect(messages.map((m) => m.html)).toEqual([expect.stringMatching(/Incidencia en tu tramo/)]);
  });
});
