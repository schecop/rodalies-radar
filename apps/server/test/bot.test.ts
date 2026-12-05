import { RODALIES } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBot } from '../src/bot/bot.ts';
import { Repo } from '../src/repo.ts';
import { schema } from '../src/db/index.ts';
import {
  BOT_INFO,
  callbackUpdate,
  fakeTelegram,
  lastButtons,
  testDb,
  testTimetable,
  textUpdate,
  texts,
  type Sent,
} from './helpers.ts';

const timetable = testTimetable();
// Friday 4 Dec 2026, 21:00 in Madrid: the reference weekday for timetables is Monday 7.
const NOW = new Date('2026-12-04T20:00:00Z');

describe('bot', () => {
  let repo: Repo;
  let sent: Sent[];
  let bot: ReturnType<typeof createBot>;
  const asked: string[] = [];

  beforeEach(async () => {
    repo = new Repo(await testDb());
    const fake = fakeTelegram();
    sent = fake.sent;
    bot = createBot({
      transport: fake.transport,
      token: 'test',
      repo,
      network: RODALIES,
      timetable: () => timetable,
      botInfo: BOT_INFO,
      now: () => NOW,
      quiet: true,
      ask: async ({ text }) => {
        asked.push(text);
        return `respuesta a: ${text}`;
      },
    });
    await bot.init();
  });

  it('onboards: /start shows the unofficial notice, then saves a trip step by step', async () => {
    await bot.handleUpdate(textUpdate('/start'));
    const [welcome, privacy, askFrom] = texts(sent);
    expect(welcome).toMatch(/no oficial/);
    expect(privacy).toMatch(/\/borrar/);
    expect(askFrom).toMatch(/Desde qué estación/);

    await bot.handleUpdate(textUpdate('castelldefels'));
    expect(texts(sent).at(-1)).toMatch(/Desde <b>Castelldefels<\/b>/);

    await bot.handleUpdate(textUpdate('sants'));
    expect(texts(sent).at(-1)).toMatch(/Castelldefels → Barcelona-Sants/);

    await bot.handleUpdate(textUpdate('a las 7:50'));
    const trains = lastButtons(sent);
    expect(trains.length).toBeGreaterThan(2);
    const at0732 = trains.find((b) => b.text.startsWith('07:32'))!;
    expect(at0732.data).toBe('tr:R2S:28015:452');

    await bot.handleUpdate(callbackUpdate(at0732.data));
    expect(lastButtons(sent).map((b) => b.data)).toEqual(['wd:31', 'wd:127', 'wd:96']);

    await bot.handleUpdate(callbackUpdate('wd:31'));
    expect(texts(sent).at(-1)).toMatch(/Guardado: <b>R2S de las 07:32<\/b>.*lunes a viernes/s);

    const [user] = await repo.db.select().from(schema.users);
    const trips = await repo.listTrips(user!.id);
    expect(trips).toMatchObject([
      {
        fromStationId: '71705',
        toStationId: '71801',
        line: 'R2S',
        trainNumber: '28015',
        departureMin: 452,
        weekdays: 31,
      },
    ]);
    expect(user!.dialog).toBeNull();
    // Quiet mode: nothing made a sound at night.
    expect(
      sent.filter((s) => s.method === 'sendMessage').every((s) => s.payload.disable_notification),
    ).toBe(true);
  });

  it('asks with buttons when a station name is ambiguous, and refuses trips with no direct train', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('barcelona'));
    expect(texts(sent).at(-1)).toMatch(/varias estaciones/);
    const options = lastButtons(sent).map((b) => b.text);
    expect(options).toContain('Barcelona-Sants');
    await bot.handleUpdate(callbackUpdate('st:f:71801'));
    expect(texts(sent).at(-1)).toMatch(/Desde <b>Barcelona-Sants<\/b>/);
    await bot.handleUpdate(textUpdate('castelldefels')); // wrong direction: no direct train
    expect(texts(sent).at(-1)).toMatch(/No hay trenes directos/);
  });

  it('says so when it cannot find a station or understand a time', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('madrid atocha'));
    expect(texts(sent).at(-1)).toMatch(/No encuentro ninguna estación/);
    await bot.handleUpdate(textUpdate('castelldefels'));
    await bot.handleUpdate(textUpdate('sants'));
    await bot.handleUpdate(textUpdate('pronto'));
    expect(texts(sent).at(-1)).toMatch(/No entiendo esa hora/);
  });

  it('lists and removes trips, and /borrar deletes everything after confirming', async () => {
    const { user } = await repo.touchUser(42);
    await repo.addTrip(user.id, {
      fromStationId: '71705',
      toStationId: '71801',
      line: 'R2S',
      trainNumber: '28015',
      departureMin: 452,
      weekdays: 31,
    });
    await bot.handleUpdate(textUpdate('/mis_viajes'));
    const del = lastButtons(sent).find((b) => b.data.startsWith('del:'))!;
    expect(del.text).toMatch(/R2S 07:32 Castelldefels → Barcelona-Sants, de lunes a viernes/);

    await bot.handleUpdate(textUpdate('/borrar'));
    expect(lastButtons(sent).map((b) => b.data)).toEqual(['borrar:yes', 'borrar:no']);
    await bot.handleUpdate(callbackUpdate('borrar:no'));
    expect(await repo.listTrips(user.id)).toHaveLength(1);
    await bot.handleUpdate(callbackUpdate('borrar:yes'));
    expect(texts(sent).at(-1)).toMatch(/borrado todos tus datos/);
    expect(await repo.db.select().from(schema.users)).toHaveLength(0);
    expect(await repo.db.select().from(schema.trips)).toHaveLength(0);
  });

  it('sends free text to the agent when no dialog is open', async () => {
    await bot.handleUpdate(textUpdate('¿cómo voy a Sants?'));
    expect(asked.at(-1)).toBe('¿cómo voy a Sants?');
    expect(texts(sent).at(-1)).toBe('respuesta a: ¿cómo voy a Sants?');
  });
});
