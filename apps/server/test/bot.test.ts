import { RODALIES } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBot } from '../src/bot/bot.ts';
import { feedbackPrompt } from '../src/bot/texts.ts';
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
  /** Human in the loop: tap «Sí» on the pending "¿Está bien?". */
  const confirm = async () => {
    const yes = lastButtons(sent).find((b) => b.data.startsWith('cf:yes:'));
    expect(yes, 'a confirmation was asked').toBeDefined();
    await bot.handleUpdate(callbackUpdate(yes!.data));
  };

  beforeEach(async () => {
    asked.length = 0;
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

  it('accepts feedback alongside a trip dialog and deletes it with the account', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('/feedback'));
    expect(texts(sent).at(-1)).toBe(feedbackPrompt);
    expect(sent.at(-1)?.payload.reply_markup).toMatchObject({ force_reply: true });

    const update = textUpdate('El aviso llegó tarde.\n<Gracias>');
    Object.assign(update.message!, {
      reply_to_message: {
        message_id: 102,
        date: 0,
        chat: update.message!.chat,
        from: BOT_INFO,
        text: feedbackPrompt,
      },
    });
    await bot.handleUpdate(update);
    const send = lastButtons(sent).find((b) => b.data.startsWith('fb:send:'))!;
    expect(texts(sent).at(-1)).toContain('El aviso llegó tarde.\n<Gracias>');
    expect(await repo.listFeedback(0, 25)).toEqual([]);
    expect(asked).toEqual([]);

    await bot.handleUpdate(callbackUpdate(send.data));
    expect(texts(sent).at(-1)).toContain('Gracias, tu comentario ha llegado');
    await bot.handleUpdate(callbackUpdate(send.data));
    expect(await repo.listFeedback(0, 25)).toMatchObject([
      { text: 'El aviso llegó tarde.\n<Gracias>' },
    ]);

    await bot.handleUpdate(textUpdate('Gavà'));
    expect(texts(sent).at(-1)).toContain('Desde <b>Gavà</b>');
    await bot.handleUpdate(textUpdate('/borrar'));
    await bot.handleUpdate(callbackUpdate('borrar:yes'));
    expect(await repo.listFeedback(0, 25)).toEqual([]);
  });

  it('ignores stale confirmations, discards cancelled drafts and validates length', async () => {
    await bot.handleUpdate(textUpdate(`/feedback ${'a'.repeat(2001)}`));
    expect(texts(sent).at(-1)).toBe(feedbackPrompt);

    await bot.handleUpdate(textUpdate('/feedback Este es el primero'));
    const first = lastButtons(sent)[0]!.data;
    await bot.handleUpdate(textUpdate('/feedback Este es el segundo'));
    const [send, cancel] = lastButtons(sent);
    await bot.handleUpdate(callbackUpdate(first));
    expect(texts(sent).at(-1)).toContain('ya se ha resuelto');
    await bot.handleUpdate(callbackUpdate(cancel!.data));
    expect(texts(sent).at(-1)).toBe('Comentario cancelado.');
    await bot.handleUpdate(callbackUpdate(send!.data));
    expect(await repo.listFeedback(0, 25)).toEqual([]);
    expect(asked).toEqual([]);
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
    // One train, or the line at varying times?
    expect(texts(sent).at(-1)).toMatch(/Castelldefels ↔ Barcelona-Sants.*Cómo lo coges/s);
    expect(lastButtons(sent).map((b) => b.data)).toEqual(['mode:line', 'mode:train']);
    await bot.handleUpdate(callbackUpdate('mode:train'));
    expect(texts(sent).at(-1)).toMatch(/Castelldefels → Barcelona-Sants/);

    await bot.handleUpdate(textUpdate('a las 7:50'));
    const trains = lastButtons(sent);
    expect(trains.length).toBeGreaterThan(2);
    const at0732 = trains.find((b) => b.text.startsWith('07:32'))!;
    expect(at0732.data).toBe('tr:R2S:28015:452');

    await bot.handleUpdate(callbackUpdate(at0732.data));
    expect(lastButtons(sent).map((b) => b.data)).toEqual([
      'wdt:1',
      'wdt:2',
      'wdt:4',
      'wdt:8',
      'wdt:16',
      'wdt:32',
      'wdt:64',
      'wd:31',
      'wd:127',
      'wd:96',
    ]);

    await bot.handleUpdate(callbackUpdate('wd:31'));
    // Nothing saved until the user says yes.
    expect(texts(sent).at(-1)).toMatch(
      /Voy a guardar:.*R2S de las 07:32.*lunes a viernes.*Está bien/s,
    );
    expect(await repo.db.select().from(schema.trips)).toHaveLength(0);
    await confirm();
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
    // Just saved: a typed "lunes a miércoles" in the next minutes edits this trip.
    expect(user!.dialog).toMatchObject({ kind: 'saved', tripId: trips[0]!.id });
    // Quiet mode: nothing made a sound at night.
    expect(
      sent.filter((s) => s.method === 'sendMessage').every((s) => s.payload.disable_notification),
    ).toBe(true);
  });

  // F30, ADR-0006: "hoy" at the days step saves a trip for that day only.
  it('"avui" at the days step of a train saves a one-off trip for today', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('castelldefels'));
    await bot.handleUpdate(textUpdate('sants'));
    await bot.handleUpdate(callbackUpdate('mode:train'));
    await bot.handleUpdate(textUpdate('a las 7:50'));
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    expect(texts(sent).at(-1)).toMatch(/Qué días/);
    await bot.handleUpdate(textUpdate('avui'));
    expect(texts(sent).at(-1)).toMatch(
      /Voy a guardar:.*R2S de las 07:32.*<b>solo el viernes 4 de diciembre<\/b>/s,
    );
    expect(texts(sent).at(-1)).not.toMatch(/cada semana/);
    await confirm();
    expect(texts(sent).at(-1)).toMatch(
      /Guardado: .*solo el viernes 4 de diciembre<\/b>\. Pasado ese día, lo borro\./s,
    );
    const [user] = await repo.db.select().from(schema.users);
    expect(await repo.listTrips(user!.id)).toMatchObject([
      { weekdays: 16, onDate: '2026-12-04', trainNumber: '28015' },
    ]);
  });

  describe('one-off trips (ADR-0006)', () => {
    const user = async () => (await repo.db.select().from(schema.users))[0]!;

    it('one message: "/viaje … mañana" picks from that day\'s timetable and saves that day only', async () => {
      await bot.handleUpdate(textUpdate('/viaje de Castelldefels a Sants mañana a las 7:30'));
      expect(texts(sent).at(-1)).toMatch(/Trenes directos/);
      await bot.handleUpdate(callbackUpdate(lastButtons(sent)[0]!.data));
      // No days question: the date was in the message.
      expect(texts(sent).at(-1)).toMatch(/Voy a guardar:.*solo el sábado 5 de diciembre/s);
      await confirm();
      const [trip] = await repo.listTrips((await user()).id);
      expect(trip).toMatchObject({ kind: 'train', weekdays: 32, onDate: '2026-12-05' });
    });

    it('/mis_viajes shows the date, and the days can switch between one-off and weekly', async () => {
      const { user: u } = await repo.touchUser(42);
      const trip = await repo.addTrip(u.id, {
        fromStationId: '71705',
        toStationId: '71801',
        line: 'R2S',
        trainNumber: '28015',
        departureMin: 452,
        weekdays: 64,
        onDate: '2026-12-06',
      });
      await bot.handleUpdate(textUpdate('/mis_viajes'));
      expect(texts(sent).at(-1)).toMatch(/R2S de las 07:32.*, solo el domingo 6 de diciembre/);

      // One-off → weekly with the day buttons.
      await bot.handleUpdate(callbackUpdate(`days:${trip.id}`));
      await bot.handleUpdate(callbackUpdate('wd:31'));
      expect(texts(sent).at(-1)).toMatch(/cambiar los días .* a <b>de lunes a viernes<\/b>/);
      await confirm();
      expect(await repo.getTrip(u.id, trip.id)).toMatchObject({ weekdays: 31, onDate: null });

      // Weekly → one-off, typed right after ("solo el lunes 7").
      await bot.handleUpdate(textUpdate('solo el lunes 7'));
      expect(texts(sent).at(-1)).toMatch(/a <b>solo el lunes 7 de diciembre<\/b>/);
      await confirm();
      expect(texts(sent).at(-1)).toMatch(/queda <b>solo el lunes 7 de diciembre<\/b>/);
      expect(await repo.getTrip(u.id, trip.id)).toMatchObject({
        weekdays: 1,
        onDate: '2026-12-07',
      });
    });

    it('refuses several dates, and dates out of the timetable, and asks again', async () => {
      await bot.handleUpdate(textUpdate('/viaje'));
      await bot.handleUpdate(textUpdate('castelldefels'));
      await bot.handleUpdate(textUpdate('sants'));
      await bot.handleUpdate(callbackUpdate('mode:train'));
      await bot.handleUpdate(textUpdate('a las 7:50'));
      await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
      await bot.handleUpdate(textUpdate('hoy y mañana'));
      expect(texts(sent).at(-1)).toMatch(/un día suelto.*no varias fechas/s);
      // The test timetable ends on Monday 7 Dec.
      await bot.handleUpdate(textUpdate('el 20'));
      expect(texts(sent).at(-1)).toMatch(
        /No puedo vigilar el domingo 20 de diciembre: el horario de Renfe que tengo llega hasta el lunes 7 de diciembre/,
      );
      expect((await user()).dialog).toMatchObject({ kind: 'trip', step: 'weekdays' });
      await bot.handleUpdate(textUpdate('el domingo'));
      expect(texts(sent).at(-1)).toMatch(/Voy a guardar:.*<b>los domingos<\/b>/s);
    });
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
    expect(texts(sent).at(-1)).toMatch(/a distintas horas/);
    await bot.handleUpdate(textUpdate('siempre el mismo'));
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
    expect(texts(sent).at(-1)).toMatch(
      /1\. 🚆 R2S de las 07:32 \(Castelldefels → Barcelona-Sants\), de lunes a viernes/,
    );
    expect(lastButtons(sent).map((b) => b.data.split(':')[0])).toEqual([
      'days',
      'time',
      'del',
      'newtrip',
    ]);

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

  // F7: a real user saved "lunes a viernes", then typed "Lunes a miércoles": it went to the agent.
  it('edits the days with a typed answer right after saving', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('castelldefels'));
    await bot.handleUpdate(textUpdate('sants'));
    await bot.handleUpdate(textUpdate('7:30'));
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    await bot.handleUpdate(callbackUpdate('wd:31'));
    await confirm();
    await bot.handleUpdate(textUpdate('Lunes a miércoles'));
    expect(texts(sent).at(-1)).toMatch(/Voy a cambiar los días .* a <b>de lunes a miércoles/);
    await bot.handleUpdate(textUpdate('sí'));
    expect(texts(sent).at(-1)).toMatch(/Hecho: .* queda <b>de lunes a miércoles<\/b>/);
    const [user] = await repo.db.select().from(schema.users);
    expect((await repo.listTrips(user!.id))[0]!.weekdays).toBe(7);
    expect(asked).not.toContain('Lunes a miércoles');
  });

  it('takes days typed or ticked at the days step', async () => {
    await bot.handleUpdate(textUpdate('/viaje castelldefels a sants a las 7 y media'));
    expect(texts(sent).at(-1)).toMatch(/cerca de las 07:30/);
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    await bot.handleUpdate(callbackUpdate('wdt:1'));
    await bot.handleUpdate(callbackUpdate('wdt:4'));
    expect(lastButtons(sent).at(-1)).toEqual({
      text: '💾 Guardar: los lunes y miércoles',
      data: 'wd:5',
    });
    await bot.handleUpdate(textUpdate('L, X y V'));
    await confirm();
    expect(texts(sent).at(-1)).toMatch(/Guardado: .*<b>los lunes, miércoles y viernes<\/b>/s);
  });

  it('saves a whole trip written in one message, days included', async () => {
    await bot.handleUpdate(
      textUpdate('guarda mi tren de Castelldefels a Sants a las 7:30 de lunes a jueves'),
    );
    expect(texts(sent).at(-1)).toMatch(/Castelldefels → Barcelona-Sants<\/b> cerca de las 07:30/);
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    await confirm();
    expect(texts(sent).at(-1)).toMatch(/Guardado: .*<b>de lunes a jueves<\/b>/s);
    expect(asked.some((q) => q.startsWith('guarda mi tren'))).toBe(false);
  });

  it('understands spoken times and afternoon hours (F8)', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('sants'));
    await bot.handleUpdate(textUpdate('aeropuerto'));
    await bot.handleUpdate(textUpdate('6 de la tarde'));
    expect(texts(sent).at(-1)).toMatch(/cerca de las 18:00/);
  });

  it('lets a typed "cancelar" or a question leave the dialog', async () => {
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('cancelar'));
    expect(texts(sent).at(-1)).toMatch(/lo dejamos/);
    await bot.handleUpdate(textUpdate('/viaje'));
    await bot.handleUpdate(textUpdate('¿hay retrasos en la R2 ahora?'));
    expect(asked.at(-1)).toBe('¿hay retrasos en la R2 ahora?');
    expect(texts(sent).at(-1)).toMatch(/He dejado a medias/);
  });

  // The happy path (a return train exists) is in the QA profiles: this timetable has none.
  it('offers the return trip, and says so when it has no direct train', async () => {
    await bot.handleUpdate(textUpdate('/viaje castelldefels a sants 7:30 L-V'));
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    await confirm();
    const ret = lastButtons(sent).find((b) => b.data.startsWith('ret:'))!;
    await bot.handleUpdate(callbackUpdate(ret.data));
    expect(texts(sent).at(-1)).toMatch(
      /No hay trenes directos entre <b>Barcelona-Sants<\/b> y <b>Castelldefels/,
    );
  });

  // F12: Pablo's return trip takes a different train depending on the day.
  it('saves one trip per train when the train depends on the day', async () => {
    await bot.handleUpdate(textUpdate('/viaje castelldefels a sants a las 7:30'));
    await bot.handleUpdate(
      textUpdate('De lunes a miércoles cojo el primero, jueves y viernes el segundo'),
    );
    expect(texts(sent).at(-1)).toMatch(/Voy a guardar:\n🚆 .*\n🚆 /);
    await confirm();
    expect(texts(sent).at(-1)).toMatch(/Guardados 2 trenes/);
    const [user] = await repo.db.select().from(schema.users);
    const trips = await repo.listTrips(user!.id);
    expect(trips.map((t) => t.weekdays).sort((a, b) => a - b)).toEqual([7, 24]);
    expect(trips[0]!.trainNumber).not.toBe(trips[1]!.trainNumber);
    expect(asked.some((q) => q.startsWith('De lunes a miércoles cojo'))).toBe(false);
  });

  it('human in the loop: a correction, a cancel, a stale button and a removal all wait for "sí"', async () => {
    const trips = async () => repo.db.select().from(schema.trips);
    await bot.handleUpdate(textUpdate('/viaje castelldefels a sants 7:30 L-V'));
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    const first = lastButtons(sent).find((b) => b.data.startsWith('cf:yes:'))!;
    // A typed correction replaces the proposal and asks again.
    await bot.handleUpdate(textUpdate('no, solo de lunes a jueves'));
    expect(texts(sent).at(-1)).toMatch(/Voy a guardar:.*<b>de lunes a jueves<\/b>/s);
    // The «Sí» of the first proposal is stale: it must not save L-V.
    await bot.handleUpdate(callbackUpdate(first.data));
    expect(texts(sent).at(-1)).toMatch(/propuesta anterior/);
    expect(await trips()).toHaveLength(0);
    // Something unclear: ask again, save nothing.
    await bot.handleUpdate(textUpdate('hmm'));
    expect(texts(sent).at(-1)).toMatch(/No he entendido si lo hago/);
    await bot.handleUpdate(textUpdate('vale, guárdalo'));
    expect(await trips()).toMatchObject([{ weekdays: 15 }]);

    // Removing a trip asks first; «No» keeps it.
    await bot.handleUpdate(textUpdate('/mis_viajes'));
    const del = lastButtons(sent).find((b) => b.data.startsWith('del:'))!;
    await bot.handleUpdate(callbackUpdate(del.data));
    expect(texts(sent).at(-1)).toMatch(/Voy a quitar el R2S de las 07:32/);
    await bot.handleUpdate(callbackUpdate(lastButtons(sent).find((b) => b.text === 'No')!.data));
    expect(texts(sent).at(-1)).toMatch(/no he cambiado nada/);
    expect(await trips()).toHaveLength(1);
    await bot.handleUpdate(callbackUpdate(del.data));
    await confirm();
    expect(texts(sent).at(-1)).toMatch(/Trayecto quitado/);
    expect(await trips()).toHaveLength(0);

    // Cancelar on a new proposal writes nothing.
    await bot.handleUpdate(textUpdate('/viaje castelldefels a sants 7:30 L-V'));
    await bot.handleUpdate(callbackUpdate('tr:R2S:28015:452'));
    await bot.handleUpdate(
      callbackUpdate(lastButtons(sent).find((b) => b.data.startsWith('cf:no:'))!.data),
    );
    expect(await trips()).toHaveLength(0);
  });
});
