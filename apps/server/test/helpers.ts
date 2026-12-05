/**
 * Test helpers: in-memory Postgres (PGlite), a tiny Rodalies timetable, and a fake Telegram that
 * records what the bot sends. No network, no Docker.
 */
import { PGlite } from '@electric-sql/pglite';
import { createTimetableBuilder, RODALIES, type Timetable } from '@rodalies-radar/core';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Transformer } from 'grammy';
import type { Update } from 'grammy/types';
import { MIGRATIONS_FOLDER, schema, type Db } from '../src/db/index.ts';

export async function testDb(): Promise<Db> {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return db as unknown as Db;
}

/**
 * R2S Castelldefels → Gavà → Sants every 30 min from 06:02 to 22:32, Friday 4 to Monday 7 Dec
 * 2026; R2N Sants → Aeroport; R1 Clot → Sants. Train numbers: 28000 (R2S), 25000 (R2N) and 25600
 * (R1) + minute of day / 30, the same every day.
 */
export function testTimetable(): Timetable {
  const b = createTimetableBuilder(RODALIES);
  b.routes('route_id\n51T0007R2S\n51T0003R2N\n51T0001R1\n');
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
    'stop_id,stop_name,stop_lat,stop_lon\n71705,Castelldefels,0,0\n71706,Gavà,0,0\n71801,Barcelona-Sants,0,0\n72400,El Prat Aeroport,0,0\n79009,Barcelona El Clot,0,0\n',
  );
  const trips: string[] = ['route_id,service_id,trip_id'];
  const stopTimes: string[] = ['trip_id,arrival_time,departure_time,stop_id,stop_sequence'];
  const hhmm = (min: number) =>
    `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:00`;
  for (const [svc] of days) {
    for (let min = 6 * 60 + 2; min <= 22 * 60 + 32; min += 30) {
      const r2s = `${svc}${28000 + Math.floor(min / 30)}R2S`;
      trips.push(`51T0007R2S,${svc},${r2s}`);
      stopTimes.push(`${r2s},${hhmm(min)},${hhmm(min)},71705,1`);
      stopTimes.push(`${r2s},${hhmm(min + 10)},${hhmm(min + 10)},71706,2`);
      stopTimes.push(`${r2s},${hhmm(min + 23)},${hhmm(min + 23)},71801,3`);
      const r2n = `${svc}${25000 + Math.floor(min / 30)}R2N`;
      trips.push(`51T0003R2N,${svc},${r2n}`);
      stopTimes.push(`${r2n},${hhmm(min + 30)},${hhmm(min + 30)},71801,1`);
      stopTimes.push(`${r2n},${hhmm(min + 47)},${hhmm(min + 47)},72400,2`);
      const r1 = `${svc}${25600 + Math.floor(min / 30)}R1`;
      trips.push(`51T0001R1,${svc},${r1}`);
      stopTimes.push(`${r1},${hhmm(min + 5)},${hhmm(min + 5)},79009,1`);
      stopTimes.push(`${r1},${hhmm(min + 15)},${hhmm(min + 15)},71801,2`);
    }
  }
  for (const line of stopTimes) b.stopTimeLine(line);
  b.trips(trips.join('\n'));
  return b.build();
}

export const BOT_INFO = {
  id: 1,
  is_bot: true,
  first_name: 'Rodalies Radar',
  username: 'rodalies_radar_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as never;

export interface Sent {
  method: string;
  payload: Record<string, unknown>;
}

/** A Bot API transport that records every call: nothing leaves the process. */
export function fakeTelegram(): { sent: Sent[]; transport: Transformer } {
  const sent: Sent[] = [];
  let messageId = 100;
  const transport: Transformer = async (_prev, method, payload) => {
    sent.push({ method, payload: payload as Record<string, unknown> });
    const result =
      method === 'sendMessage' || method === 'editMessageText'
        ? { message_id: ++messageId, date: 0, chat: { id: 42, type: 'private' }, text: '' }
        : true;
    return { ok: true, result } as never;
  };
  return { sent, transport };
}

const USER = { id: 42, is_bot: false, first_name: 'Test', language_code: 'es' };
let updateId = 1;

export function textUpdate(text: string): Update {
  const entities = text.startsWith('/')
    ? [{ type: 'bot_command' as const, offset: 0, length: text.split(' ')[0]!.length }]
    : undefined;
  return {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: 42, type: 'private', first_name: 'Test' },
      from: USER,
      text,
      ...(entities ? { entities } : {}),
    },
  } as Update;
}

export function callbackUpdate(data: string): Update {
  return {
    update_id: updateId++,
    callback_query: {
      id: String(updateId),
      from: USER,
      chat_instance: 'x',
      data,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: 42, type: 'private', first_name: 'Test' },
        text: '',
      },
    },
  } as Update;
}

/** Texts of the messages the bot sent, in order. */
export const texts = (sent: Sent[]) =>
  sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.payload.text));

/** Callback data of the inline buttons in the last message that had any. */
export function lastButtons(sent: Sent[]): { text: string; data: string }[] {
  for (let i = sent.length - 1; i >= 0; i--) {
    const kb = (
      sent[i]!.payload.reply_markup as {
        inline_keyboard?: { text: string; callback_data: string }[][];
      }
    )?.inline_keyboard;
    if (kb) return kb.flat().map((b) => ({ text: b.text, data: b.callback_data }));
  }
  return [];
}
