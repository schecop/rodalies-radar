import { RODALIES } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBot } from '../src/bot/bot.ts';
import { schema } from '../src/db/index.ts';
import { Repo } from '../src/repo.ts';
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
const NOW = new Date('2026-12-04T20:00:00Z');

describe('bot: line watches (a section at varying times)', () => {
  let repo: Repo;
  let sent: Sent[];
  let bot: ReturnType<typeof createBot>;
  let asked: string[];

  const say = (text: string) => bot.handleUpdate(textUpdate(text));
  const tap = (data: string) => bot.handleUpdate(callbackUpdate(data));
  const last = () => texts(sent).at(-1)!;
  const saved = async () => {
    const [user] = await repo.db.select().from(schema.users);
    return { user: user!, trips: await repo.listTrips(user!.id) };
  };

  beforeEach(async () => {
    repo = new Repo(await testDb());
    asked = [];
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
      ask: async ({ text }) => {
        asked.push(text);
        return `respuesta a: ${text}`;
      },
    });
    await bot.init();
  });

  it('saves a line watch with buttons: mode, hours, days', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await tap('mode:line');
    expect(last()).toMatch(/A qué horas sueles viajar/);
    expect(lastButtons(sent).map((b) => b.data)).toEqual(['win:m', 'win:t', 'win:mt', 'win:all']);
    await tap('win:mt');
    expect(last()).toMatch(/Qué días/);
    await tap('wd:31');
    expect(last()).toMatch(
      /Vigilo la <b>R2S<\/b> entre <b>Castelldefels y Barcelona-Sants<\/b>.*de 6:00 a 10:00 y de 16:00 a 21:00.*de lunes a viernes/s,
    );
    const { trips, user } = await saved();
    expect(trips).toMatchObject([
      {
        kind: 'line',
        line: 'R2S',
        fromStationId: '71705',
        toStationId: '71801',
        trainNumber: null,
        departureMin: null,
        weekdays: 31,
        windows: [
          { start: 360, end: 600 },
          { start: 960, end: 1260 },
        ],
      },
    ]);
    expect(user.dialog).toMatchObject({ kind: 'saved' });
  });

  it('saves a whole line watch written in one message', async () => {
    await say(
      '/viaje de Castelldefels a Sants, sin hora fija, de 7 a 9 y de 17 a 20, entre semana',
    );
    expect(last()).toMatch(
      /Vigilo la <b>R2S<\/b>.*de 7:00 a 9:00 y de 17:00 a 20:00.*lunes a viernes/s,
    );
    expect((await saved()).trips[0]).toMatchObject({ kind: 'line', weekdays: 31 });
  });

  it('understands typed answers at every step', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await say('no tengo hora fija');
    expect(last()).toMatch(/A qué horas/);
    await say('pronto');
    expect(last()).toMatch(/No he entendido las horas/);
    await say('por las mañanas');
    await say('todos menos el domingo');
    expect(last()).toMatch(/de 6:00 a 10:00.*de lunes a sábado/s);
    expect((await saved()).trips[0]).toMatchObject({ kind: 'line', weekdays: 63 });
  });

  it('a time at the mode question means one train', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await say('7:30');
    expect(last()).toMatch(/Trenes directos/);
    expect(lastButtons(sent)[0]!.data).toMatch(/^tr:R2S:/);
  });

  it('asks for the section when only a line is named', async () => {
    await say('/viaje la R2 Sud');
    expect(last()).toMatch(/Entre qué estaciones coges la R2S/);
    await say('de Castelldefels a Sants');
    expect(last()).toMatch(/A qué horas sueles viajar/);
    await say('todo el día');
    await say('L-V');
    expect(last()).toMatch(/todo el día/);
    expect((await saved()).trips[0]).toMatchObject({ kind: 'line', windows: null });
  });

  it('"sigue la R2S…" with no command starts the watch', async () => {
    await say('sigue la R2S de Castelldefels a Sants por las tardes');
    expect(last()).toMatch(/Qué días/);
    await say('de lunes a jueves');
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      weekdays: 15,
      windows: [{ start: 960, end: 1260 }],
    });
  });

  it('edits the hours and days of a saved watch, typed or from /mis_viajes', async () => {
    await say('/viaje de Castelldefels a Sants a distintas horas, por las mañanas, L-V');
    await say('de 8 a 10');
    expect(last()).toMatch(
      /Hecho: el tramo R2S · Castelldefels ↔ Barcelona-Sants queda <b>de 8:00 a 10:00/,
    );
    await say('/mis_viajes');
    expect(last()).toMatch(
      /1\. 〰️ tramo R2S · Castelldefels ↔ Barcelona-Sants, de 8:00 a 10:00, de lunes a viernes/,
    );
    const hours = lastButtons(sent).find((b) => b.text.includes('Horas'))!;
    await tap(hours.data);
    await tap('win:all');
    expect(last()).toMatch(/queda <b>todo el día/);
    await say('solo los lunes');
    const kb = lastButtons(sent);
    await tap(kb[0]!.data);
    const { trips } = await saved();
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ kind: 'line', windows: null, weekdays: 1 });
  });

  it('lets a question leave the dialog', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await say('¿hay incidencias ahora en la R2 Sud?');
    expect(asked).toEqual(['¿hay incidencias ahora en la R2 Sud?']);
  });
});
