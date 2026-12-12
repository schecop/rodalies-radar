import { createTimetableBuilder, RODALIES, type Timetable } from '@rodalies-radar/core';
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

/**
 * F40: R7 Fabra i Puig → Cerdanyola del Vallès → Cerdanyola Universitat (real stop ids), hourly
 * from 06:05 to 22:05, Friday 4 to Monday 7 Dec 2026.
 */
function r7Timetable(): Timetable {
  const b = createTimetableBuilder(RODALIES);
  b.routes('route_id\n51T0025R7\n');
  const days = [
    ['5137V', '20261204'],
    ['5138S', '20261205'],
    ['5139D', '20261206'],
    ['5140L', '20261207'],
  ] as const;
  b.calendar(
    'service_id,start_date,end_date\n' + days.map(([s, d]) => `${s},${d},${d}`).join('\n'),
  );
  b.stops(
    'stop_id,stop_name,stop_lat,stop_lon\n78802,Barcelona Fabra i Puig,0,0\n78706,Cerdanyola del Vallès,0,0\n72503,Cerdanyola Universitat,0,0\n',
  );
  const trips = ['route_id,service_id,trip_id'];
  b.stopTimeLine('trip_id,arrival_time,departure_time,stop_id,stop_sequence');
  for (const [svc] of days) {
    for (let h = 6; h <= 22; h++) {
      const id = `${svc}${27000 + h}R7`;
      trips.push(`51T0025R7,${svc},${id}`);
      const at = (m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
      b.stopTimeLine(`${id},${at(5)},${at(5)},78802,1`);
      b.stopTimeLine(`${id},${at(20)},${at(20)},78706,2`);
      b.stopTimeLine(`${id},${at(25)},${at(25)},72503,3`);
    }
  }
  b.trips(trips.join('\n'));
  return b.build();
}
const r7 = r7Timetable();

describe('bot: line watches (a section at varying times)', () => {
  let repo: Repo;
  let sent: Sent[];
  let bot: ReturnType<typeof createBot>;
  let asked: string[];
  let contexts: (string | undefined)[];

  const say = (text: string) => bot.handleUpdate(textUpdate(text));
  const tap = (data: string) => bot.handleUpdate(callbackUpdate(data));
  const last = () => texts(sent).at(-1)!;
  const confirm = async () => {
    const yes = lastButtons(sent).find((b) => b.data.startsWith('cf:yes:'));
    expect(yes, 'a confirmation was asked').toBeDefined();
    await tap(yes!.data);
  };
  const saved = async () => {
    const [user] = await repo.db.select().from(schema.users);
    return { user: user!, trips: await repo.listTrips(user!.id) };
  };

  beforeEach(async () => {
    repo = new Repo(await testDb());
    asked = [];
    contexts = [];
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
      ask: async ({ text, context }) => {
        asked.push(text);
        contexts.push(context);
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
    expect(last()).toMatch(/Voy a vigilar:.*R2S.*Castelldefels y Barcelona-Sants/s);
    expect(await repo.db.select().from(schema.trips)).toHaveLength(0);
    await confirm();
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
    await confirm();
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
    await confirm();
    expect(last()).toMatch(/de 6:00 a 10:00.*de lunes a sábado/s);
    expect((await saved()).trips[0]).toMatchObject({ kind: 'line', weekdays: 63 });
  });

  // F30 (6 Dec 2026): "Hoy por la mañana" at the days step left the dialog for the agent.
  // ADR-0006: it now saves a watch for that day only.
  it('"hoy por la mañana" at the days step saves a one-off watch for today', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await tap('mode:line');
    await tap('win:m');
    expect(last()).toMatch(/Qué días/);
    await say('Hoy por la mañana');
    expect(asked).toEqual([]);
    // NOW is Friday 4 Dec in Madrid.
    expect(last()).toMatch(/Voy a vigilar:.*📅 <b>solo el viernes 4 de diciembre<\/b>/s);
    expect(last()).not.toMatch(/cada semana/);
    await confirm();
    expect(last()).toMatch(/de 6:00 a 10:00<\/b>, <b>solo el viernes 4 de diciembre<\/b>/);
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      weekdays: 16,
      onDate: '2026-12-04',
    });
  });

  it('"mañana" alone at the days step is tomorrow, that day only', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await tap('mode:line');
    await tap('win:m');
    await say('mañana');
    expect(last()).toMatch(/solo el sábado 5 de diciembre/);
    await confirm();
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      weekdays: 32,
      onDate: '2026-12-05',
    });
  });

  it('one message: a line watch for one day ("por las mañanas, el lunes 7")', async () => {
    await say('/viaje la R2S de Castelldefels a Sants, por las mañanas, el lunes 7');
    expect(last()).toMatch(
      /Voy a vigilar:.*🕐 <b>de 6:00 a 10:00<\/b>.*📅 <b>solo el lunes 7 de diciembre<\/b>/s,
    );
    await confirm();
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      windows: [{ start: 360, end: 600 }],
      weekdays: 1,
      onDate: '2026-12-07',
    });
    await say('/mis_viajes');
    expect(last()).toMatch(/〰️ tramo R2S .*de 6:00 a 10:00, solo el lunes 7 de diciembre/);
  });

  it('a typed correction at the confirmation switches between one day and weekly', async () => {
    await say('/viaje la R2S de Castelldefels a Sants, por las mañanas, de lunes a viernes');
    expect(last()).toMatch(/📅 <b>de lunes a viernes<\/b>/);
    await say('mejor solo mañana');
    expect(last()).toMatch(/🕐 <b>de 6:00 a 10:00<\/b>.*📅 <b>solo el sábado 5 de diciembre<\/b>/s);
    await say('no, de lunes a jueves');
    expect(last()).toMatch(/📅 <b>de lunes a jueves<\/b>/);
    await confirm();
    expect((await saved()).trips[0]).toMatchObject({ weekdays: 15, onDate: null });
  });

  it('"mañana" in the hours answer is the date, not the morning', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await tap('mode:line');
    await say('de 17 a 19, mañana');
    expect(last()).toMatch(/🕐 <b>de 17:00 a 19:00<\/b>.*solo el sábado 5 de diciembre/s);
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
    await confirm();
    expect(last()).toMatch(/todo el día/);
    expect((await saved()).trips[0]).toMatchObject({ kind: 'line', windows: null });
  });

  it('"sigue la R2S…" with no command starts the watch', async () => {
    await say('sigue la R2S de Castelldefels a Sants por las tardes');
    expect(last()).toMatch(/Qué días/);
    await say('de lunes a jueves');
    await confirm();
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      weekdays: 15,
      windows: [{ start: 960, end: 1260 }],
    });
  });

  it('edits the hours and days of a saved watch, typed or from /mis_viajes', async () => {
    await say('/viaje de Castelldefels a Sants a distintas horas, por las mañanas, L-V');
    await confirm();
    await say('de 8 a 10');
    expect(last()).toMatch(/Voy a cambiar las horas .* a <b>de 8:00 a 10:00/);
    await confirm();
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
    await confirm();
    expect(last()).toMatch(/queda <b>todo el día/);
    await say('solo los lunes');
    await confirm();
    const { trips } = await saved();
    expect(trips).toHaveLength(1);
    expect(trips[0]).toMatchObject({ kind: 'line', windows: null, weekdays: 1 });
  });

  it('F17: "quiero darle seguimiento a la línea…" starts the watch; a question stays with the agent', async () => {
    await say('quiero darle seguimiento a la linea R2 Sud');
    expect(last()).toMatch(/Entre qué estaciones coges la R2S/);
    await say('de Castelldefels a Sants');
    expect(last()).toMatch(/A qué horas sueles viajar/);
    await say('/cancelar');
    await say('¿cómo va la R2 Sud?');
    await say('avísame si hay problemas en la R2 Sud');
    expect(asked).toEqual(['¿cómo va la R2 Sud?']);
    expect(last()).toMatch(/Entre qué estaciones coges la R2S/);
  });

  it('lets a question leave the dialog', async () => {
    await say('/viaje');
    await say('castelldefels');
    await say('sants');
    await say('¿hay incidencias ahora en la R2 Sud?');
    expect(asked).toEqual(['¿hay incidencias ahora en la R2 Sud?']);
  });

  it('F25: "toda la línea, de principio a fin" watches the line end to end', async () => {
    await say('/viaje la R2 Sud');
    expect(last()).toMatch(/Entre qué estaciones coges la R2S/);
    await say('cojo toda la linea, de principio a fin');
    expect(asked).toEqual([]);
    expect(last()).toMatch(/A qué horas sueles viajar/);
    await say('todo el día');
    await say('L-V');
    expect(last()).toMatch(/Castelldefels y Barcelona-Sants/);
    await confirm();
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      fromStationId: '71705',
      toStationId: '71801',
    });
  });

  // F40 (11 Dec 2026): the watch request was left in the route, so the section was asked again.
  /** The same bot on a timetable with the R7 Fabra i Puig → Cerdanyola. */
  const onR7 = () => on(r7);
  const on = async (tt: Timetable) => {
    const fake = fakeTelegram();
    sent = fake.sent;
    bot = createBot({
      transport: fake.transport,
      token: 'test',
      repo,
      network: RODALIES,
      timetable: () => tt,
      botInfo: BOT_INFO,
      now: () => NOW,
      ask: async ({ text }) => {
        asked.push(text);
        return 'respuesta';
      },
    });
    await bot.init();
  };

  it('F40: "quiero darle seguimiento a la R7 entre Fabra i Puig y Cerdanyola" reads the section', async () => {
    await onR7();
    await say('quiero darle seguimiento a la R7 entre Fabra i Puig y Cerdanyola');
    expect(texts(sent).join('\n')).not.toMatch(/Entre qué estaciones/);
    // "Cerdanyola" alone is two stations: the usual pick, then straight to the hours.
    expect(last()).toMatch(/varias estaciones que encajan con «cerdanyola»/);
    const pick = lastButtons(sent).find((b) => b.text === 'Cerdanyola del Vallès');
    expect(pick).toBeDefined();
    await tap(pick!.data);
    expect(last()).toMatch(/Fabra i Puig ↔ Cerdanyola del Vallès.*A qué horas sueles viajar/s);
    await tap('win:all');
    await tap('wd:127');
    await confirm();
    expect(asked).toEqual([]);
    expect((await saved()).trips[0]).toMatchObject({
      kind: 'line',
      line: 'R7',
      fromStationId: '78802',
      toStationId: '78706',
    });
  });

  it('F40: "…de Fabra i Puig a Cerdanyola del Vallès" goes straight to the hours', async () => {
    await onR7();
    await say('quiero darle seguimiento a la R7 de Fabra i Puig a Cerdanyola del Vallès');
    expect(texts(sent)).toHaveLength(1);
    expect(last()).toMatch(/Fabra i Puig ↔ Cerdanyola del Vallès.*A qué horas sueles viajar/s);
    expect(asked).toEqual([]);
  });

  // F42 (12 Dec 2026): Renfe runs the R2 Sud as R2, and the one train still labelled R2S runs
  // Reus → Sant Vicenç; "toda la línea" saved that train's ends instead of the R2 Sud.
  it('F42: "toda la línea" of a variant left on one stray train asks for the section', async () => {
    const r2s = [...timetable.schedules.values()].filter((s) => s.line === 'R2S');
    const stray = r2s[0]!;
    await on({
      ...timetable,
      schedules: new Map(
        [...timetable.schedules].map(([id, s]) => [
          id,
          s.line !== 'R2S'
            ? s
            : s === stray
              ? { ...s, stops: s.stops.slice(1, 3) }
              : { ...s, line: 'R2' },
        ]),
      ),
    });
    await say('/viaje la R2 Sud');
    await say('cojo toda la linea, de principio a fin');
    expect(asked).toEqual([]);
    expect(last()).toMatch(/R2S.*Entre qué estaciones/s);
    await say('de Castelldefels a Sants');
    expect(last()).toMatch(/A qué horas sueles viajar/);
  });

  it('F25: leaving /viaje tells the agent, so it does not say "use /viaje" blind', async () => {
    await say('/viaje');
    await say('no sé muy bien desde dónde la verdad de todo esto');
    expect(asked).toHaveLength(1);
    expect(contexts[0]).toContain('was saving a trip with /viaje');
    expect(last()).toMatch(/He dejado a medias/);
  });
});
