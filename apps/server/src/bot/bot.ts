/**
 * The Telegram bot (grammY). Commands and the trip-setup dialog are deterministic code; free
 * text goes to the agent (`deps.ask`). No LLM on the warning path: that lives in the watcher.
 */
import {
  findStations,
  madridClock,
  nextTrains,
  resolveStation,
  serviceTimeToEpoch,
  shiftDate,
  tripScope,
  weekdayBit,
  formatMadridTime,
  type Network,
  type Station,
  type Timetable,
} from '@rodalies-radar/core';
import { Bot, InlineKeyboard, type BotConfig, type Context, type Transformer } from 'grammy';

import type { Dialog, Repo, User } from '../repo.ts';
import * as t from './texts.ts';

export interface BotDeps {
  token: string;
  repo: Repo;
  network: Network;
  timetable: () => Timetable;
  /** Send everything without sound (night testing). */
  quiet?: boolean;
  /** Answers free text (the agent). Missing → a polite "not available". */
  ask?: (input: { user: User; text: string }) => Promise<string>;
  /** For tests: skip getMe. */
  botInfo?: BotConfig<Context>['botInfo'];
  /** For tests: replaces the network transport (installed below every other transformer). */
  transport?: Transformer;
  now?: () => Date;
  log?: (message: string, extra?: Record<string, unknown>) => void;
}

const SEND_METHODS = new Set(['sendMessage', 'editMessageText', 'sendPhoto', 'sendLocation']);

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token, deps.botInfo ? { botInfo: deps.botInfo } : {});
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  const html = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };

  if (deps.transport) bot.api.config.use(deps.transport);
  if (deps.quiet) {
    bot.api.config.use((prev, method, payload, signal) => {
      if (SEND_METHODS.has(method)) Object.assign(payload, { disable_notification: true });
      return prev(method, payload, signal);
    });
  }

  // Every update: find or create the user (private chats only).
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || !ctx.from) return;
    await next();
  });

  async function userOf(ctx: Context): Promise<{ user: User; isNew: boolean }> {
    return deps.repo.touchUser(ctx.from!.id, ctx.from!.language_code);
  }

  const stations = () => deps.timetable().stations.values();
  const stationName = (id: string) => deps.timetable().stations.get(id)?.name ?? id;

  /** Resolves a typed station; asks with buttons when ambiguous. Returns null if it asked. */
  async function station(ctx: Context, query: string, role: 'f' | 't'): Promise<Station | null> {
    const exact = resolveStation(stations(), query, deps.network);
    if (exact) return exact;
    const candidates = findStations(stations(), query, 5, deps.network);
    if (candidates.length === 0) {
      await ctx.reply(t.noStation(query), html);
      return null;
    }
    const kb = new InlineKeyboard();
    for (const c of candidates) kb.text(c.station.name, `st:${role}:${c.station.id}`).row();
    await ctx.reply(t.pickStation(query), { ...html, reply_markup: kb });
    return null;
  }

  /** Next Monday-Friday date after today, to show a typical weekday timetable. */
  function referenceDate(): string {
    let d = shiftDate(madridClock(now()).date, 1);
    while (weekdayBit(d) & 96) d = shiftDate(d, 1);
    return d;
  }

  async function afterFrom(ctx: Context, user: User, from: Station) {
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'to', fromId: from.id });
    await ctx.reply(t.askTo(from.name), html);
  }

  async function afterTo(ctx: Context, user: User, fromId: string, to: Station) {
    if (to.id === fromId) return void (await ctx.reply(t.sameStation, html));
    const scope = tripScope(deps.timetable(), fromId, to.id);
    if (scope.lines.length === 0) {
      return void (await ctx.reply(t.noDirect(stationName(fromId), to.name), html));
    }
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'time', fromId, toId: to.id });
    await ctx.reply(t.askTime(stationName(fromId), to.name), html);
  }

  async function afterTime(ctx: Context, fromId: string, toId: string, minutes: number) {
    const date = referenceDate();
    const at = new Date(serviceTimeToEpoch(date, Math.max(0, minutes - 45) * 60));
    const trains = nextTrains(deps.timetable(), fromId, toId, at, {
      limit: 8,
      horizonSec: 90 * 60,
    }).filter((d) => d.trip.serviceDate === date);
    if (trains.length === 0) return void (await ctx.reply(t.noTrainsNear(minutes), html));
    // The closest six to the time they gave, in time order.
    const usual = serviceTimeToEpoch(date, minutes * 60);
    const shown = trains
      .sort((a, b) => Math.abs(a.departsAt - usual) - Math.abs(b.departsAt - usual))
      .slice(0, 6)
      .sort((a, b) => a.departsAt - b.departsAt);
    const kb = new InlineKeyboard();
    for (const d of shown) {
      const depMin = Math.round(d.from.departure / 60);
      kb.text(
        `${formatMadridTime(d.departsAt)} ${d.trip.line} → llega ${formatMadridTime(d.arrivesAt!)}`,
        `tr:${d.trip.line}:${d.trip.trainNumber}:${depMin}`,
      ).row();
    }
    await ctx.reply(t.pickTrain(stationName(fromId), stationName(toId), minutes), {
      ...html,
      reply_markup: kb,
    });
  }

  async function startTrip(ctx: Context, user: User) {
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'from' });
    await ctx.reply(t.ASK_FROM, html);
  }

  bot.command('start', async (ctx) => {
    const { user, isNew } = await userOf(ctx);
    log('start', { pseudonym: user.pseudonym, isNew });
    await ctx.reply(t.WELCOME, html);
    await ctx.reply(t.PRIVACY, html);
    const trips = await deps.repo.listTrips(user.id);
    if (trips.length === 0) await startTrip(ctx, user);
    else await ctx.reply(t.HELP, html);
  });

  bot.command(['ayuda', 'help'], async (ctx) => {
    await ctx.reply(t.HELP, html);
  });

  bot.command(['viaje', 'nuevo'], async (ctx) => {
    const { user } = await userOf(ctx);
    await startTrip(ctx, user);
  });

  bot.command(['cancelar', 'cancel'], async (ctx) => {
    const { user } = await userOf(ctx);
    await deps.repo.setDialog(user.id, null);
    await ctx.reply(t.dialogCancelled, html);
  });

  bot.command(['mis_viajes', 'viajes'], async (ctx) => {
    const { user } = await userOf(ctx);
    const trips = await deps.repo.listTrips(user.id);
    if (trips.length === 0) return void (await ctx.reply(t.noTrips, html));
    const kb = new InlineKeyboard();
    for (const trip of trips) {
      const days = t.WEEKDAY_LABELS[trip.weekdays] ?? 'días elegidos';
      kb.text(
        `🗑️ ${trip.line} ${String(Math.floor(trip.departureMin / 60)).padStart(2, '0')}:${String(trip.departureMin % 60).padStart(2, '0')} ${stationName(trip.fromStationId)} → ${stationName(trip.toStationId)}, ${days}`,
        `del:${trip.id}`,
      ).row();
    }
    kb.text('➕ Añadir otro', 'newtrip');
    await ctx.reply(t.tripsHeader, { ...html, reply_markup: kb });
  });

  bot.command('borrar', async (ctx) => {
    await userOf(ctx);
    const kb = new InlineKeyboard().text('Sí, borrar todo', 'borrar:yes').text('No', 'borrar:no');
    await ctx.reply(t.confirmDelete, { ...html, reply_markup: kb });
  });

  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;
    const { user } = await userOf(ctx);
    const dialog = user.dialog as Dialog | null;
    await ctx.answerCallbackQuery().catch(() => {});
    const [kind, a, b, c] = data.split(':');

    if (kind === 'borrar') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (a === 'yes') {
        await deps.repo.deleteUser(user.id);
        log('deleted user', { pseudonym: user.pseudonym });
        await ctx.reply(t.deleted, html);
      } else await ctx.reply(t.deleteCancelled, html);
      return;
    }
    if (kind === 'newtrip') return startTrip(ctx, user);
    if (kind === 'del' && a) {
      const ok = await deps.repo.deleteTrip(user.id, a);
      await ctx.editMessageReplyMarkup().catch(() => {});
      await ctx.reply(ok ? t.tripDeleted : t.noTrips, html);
      return;
    }
    if (kind === 'st' && b && dialog?.kind === 'trip') {
      const s = deps.timetable().stations.get(b);
      if (!s) return;
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (a === 'f' && dialog.step === 'from') return afterFrom(ctx, user, s);
      if (a === 't' && dialog.step === 'to') return afterTo(ctx, user, dialog.fromId, s);
      return;
    }
    if (kind === 'tr' && a && b && c && dialog?.kind === 'trip' && dialog.step === 'time') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      await deps.repo.setDialog(user.id, {
        kind: 'trip',
        step: 'weekdays',
        fromId: dialog.fromId,
        toId: dialog.toId,
        line: a,
        trainNumber: b,
        departureMin: Number(c),
      });
      const kb = new InlineKeyboard()
        .text('Lunes a viernes', 'wd:31')
        .row()
        .text('Todos los días', 'wd:127')
        .row()
        .text('Fines de semana', 'wd:96');
      await ctx.reply(t.askWeekdays, { ...html, reply_markup: kb });
      return;
    }
    if (kind === 'wd' && a && dialog?.kind === 'trip' && dialog.step === 'weekdays') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      const weekdays = Number(a);
      await deps.repo.addTrip(user.id, {
        fromStationId: dialog.fromId,
        toStationId: dialog.toId,
        line: dialog.line,
        trainNumber: dialog.trainNumber,
        departureMin: dialog.departureMin,
        weekdays,
      });
      await deps.repo.setDialog(user.id, null);
      log('trip saved', { pseudonym: user.pseudonym, line: dialog.line });
      await ctx.reply(
        t.tripSaved(
          stationName(dialog.fromId),
          stationName(dialog.toId),
          dialog.line,
          dialog.departureMin,
          t.WEEKDAY_LABELS[weekdays] ?? 'los días elegidos',
        ),
        html,
      );
    }
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return void (await ctx.reply(t.HELP, html));
    const { user } = await userOf(ctx);
    const dialog = user.dialog as Dialog | null;
    if (dialog?.kind === 'trip') {
      if (dialog.step === 'from') {
        const s = await station(ctx, text, 'f');
        if (s) await afterFrom(ctx, user, s);
        return;
      }
      if (dialog.step === 'to') {
        const s = await station(ctx, text, 't');
        if (s) await afterTo(ctx, user, dialog.fromId, s);
        return;
      }
      if (dialog.step === 'time') {
        const minutes = parseClockLoose(text);
        if (minutes === null) return void (await ctx.reply(t.badTime, html));
        await afterTime(ctx, dialog.fromId, dialog.toId, minutes);
        return;
      }
      // Waiting for a weekday button: a typed message means they moved on.
      await deps.repo.setDialog(user.id, null);
    }
    if (!deps.ask) return void (await ctx.reply(t.agentUnavailable, html));
    await ctx.replyWithChatAction('typing').catch(() => {});
    const answer = await deps.ask({ user, text });
    await ctx.reply(answer, html);
  });

  bot.catch((err) => {
    log('bot error', { error: String(err.error), update: err.ctx.update.update_id });
  });

  return bot;
}

/** parseClock, tolerant of "a las 7:50", "7:50h", "sobre las 8". */
function parseClockLoose(text: string): number | null {
  const m = /(\d{1,2})(?:[:.h,'](\d{2}))?/.exec(text);
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

export const BOT_COMMANDS = [
  { command: 'viaje', description: 'Guardar un trayecto habitual' },
  { command: 'mis_viajes', description: 'Ver o quitar tus trayectos' },
  { command: 'ayuda', description: 'Qué puedo hacer' },
  { command: 'borrar', description: 'Borrar todos tus datos' },
];
