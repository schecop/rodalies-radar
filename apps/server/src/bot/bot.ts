/**
 * The Telegram bot (grammY). Commands and the trip-setup dialog are deterministic code; free
 * text goes to the agent (`deps.ask`). No LLM on the warning path: that lives in the watcher.
 */
import {
  alertAffectsTrip,
  classifyAlert,
  lineMentioned,
  DAY_INITIALS,
  findStations,
  formatWindows,
  isRelabelledVariant,
  lineEnds,
  lineScope,
  parseTimeWindows,
  wantsLineWatch,
  type TimeWindow,
  formatMinutes,
  formatWeekdays,
  mentionsDays,
  normalizeText,
  parseTrainChoices,
  parseTimeOfDay,
  parseTripRequest,
  parseWeekdays,
  parseDayAnswer,
  dateOutOfRange,
  formatTripDays,
  serviceDateOf,
  takeDates,
  usualTrainOn,
  type TripRequest,
  resolveRoute,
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
  type TrainChoice,
} from '@rodalies-radar/core';
import { Bot, InlineKeyboard, type BotConfig, type Context, type Transformer } from 'grammy';

import type { Dialog, PendingAction, PickedTrain, Repo, Trip, TripDraft, User } from '../repo.ts';

type TimeDialog = Extract<Dialog, { step: 'time' }>;
import * as t from './texts.ts';
import { alternativeNote, clip } from './cards.ts';
import type { FeedView } from '../watcher.ts';

export interface BotDeps {
  token: string;
  repo: Repo;
  network: Network;
  timetable: () => Timetable;
  /** Renfe's live state, to say what is going on now on a section being saved. */
  feed?: () => FeedView;
  /** Send everything without sound (night testing). */
  quiet?: boolean;
  /** Answers free text (the agent). Missing → a polite "not available". */
  ask?: (input: { user: User; text: string; context?: string }) => Promise<string>;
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

  // Private chats only.
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== 'private' || !ctx.from) return;
    await next();
  });

  async function userOf(ctx: Context): Promise<{ user: User; isNew: boolean }> {
    return deps.repo.touchUser(ctx.from!.id, ctx.from!.language_code);
  }

  const stations = () => deps.timetable().stations.values();
  const stationName = (id: string) => deps.timetable().stations.get(id)?.name ?? id;
  const label = (trip: Trip) =>
    trip.kind === 'line' || trip.departureMin === null
      ? t.lineLabel(
          trip.line,
          stationName(trip.fromStationId),
          stationName(trip.toStationId),
          formatWindows(trip.windows),
        )
      : t.tripLabel(
          trip.line,
          trip.departureMin,
          stationName(trip.fromStationId),
          stationName(trip.toStationId),
        );
  const draftOf = (d: TripDraft): TripDraft => {
    const out: TripDraft = {};
    if (d.toQuery !== undefined) out.toQuery = d.toQuery;
    if (d.mode !== undefined) out.mode = d.mode;
    if (d.lines !== undefined) out.lines = d.lines;
    if (d.namedLines !== undefined) out.namedLines = d.namedLines;
    if (d.windows !== undefined) out.windows = d.windows;
    if (d.minutes !== undefined) out.minutes = d.minutes;
    if (d.weekdays !== undefined) out.weekdays = d.weekdays;
    if (d.onDate !== undefined) out.onDate = d.onDate;
    if (d.replaceTripId !== undefined) out.replaceTripId = d.replaceTripId;
    return out;
  };

  /** Resolves a typed station; asks with buttons when ambiguous. Returns null if it asked. */
  async function station(
    ctx: Context,
    query: string,
    role: 'f' | 't',
  ): Promise<Station | 'asked' | 'none'> {
    const exact = resolveStation(stations(), query, deps.network);
    if (exact) return exact;
    const candidates = findStations(stations(), query, 5, deps.network);
    if (candidates.length === 0) return 'none';
    const kb = new InlineKeyboard();
    for (const c of candidates) kb.text(c.station.name, `st:${role}:${c.station.id}`).row();
    await ctx.reply(t.pickStation(query), { ...html, reply_markup: kb });
    return 'asked';
  }

  /**
   * The date whose timetable to show: a one-off trip's own date, else the next date after today
   * on the trip's days (a weekday when it has any), as a typical timetable.
   */
  function referenceDate(weekdays?: number, onDate?: string): string {
    if (onDate) return serviceDateOf(onDate);
    let d = shiftDate(madridClock(now()).date, 1);
    const wanted = weekdays && weekdays & 31 ? weekdays & 31 : (weekdays ?? 31);
    for (let i = 0; i < 7 && !(weekdayBit(d) & wanted); i++) d = shiftDate(d, 1);
    return d;
  }

  function daysKeyboard(selected: number): InlineKeyboard {
    const kb = new InlineKeyboard();
    DAY_INITIALS.forEach((d, i) => kb.text(selected & (1 << i) ? `✅${d}` : d, `wdt:${1 << i}`));
    kb.row().text('Lunes a viernes', 'wd:31').text('Todos los días', 'wd:127').row();
    kb.text('Fines de semana', 'wd:96');
    if (selected) kb.row().text(`💾 Guardar: ${formatWeekdays(selected)}`, `wd:${selected}`);
    return kb;
  }

  // ── One-off dates (ADR-0006): "hoy", "mañana", "el 12" watch that day only ─────────────────

  /** One date we can watch, or null after telling the user why not (several, past, no timetable). */
  async function checkDate(ctx: Context, dates: string[]): Promise<string | null> {
    if (dates.length > 1) {
      await ctx.reply(t.oneDateOnly, html);
      return null;
    }
    const date = dates[0]!;
    const tt = deps.timetable();
    if (dateOutOfRange(date, tt, now())) {
      await ctx.reply(t.dateOutOfRange(date, tt.lastServiceDate), html);
      return null;
    }
    return date;
  }

  /**
   * A days answer: weekly days (`onDate` null) or one checked date. 'refused' when it named a date
   * we cannot watch (the user was told), null when it is not a days answer.
   */
  async function daysFrom(
    ctx: Context,
    text: string,
  ): Promise<{ weekdays: number; onDate: string | null } | 'refused' | null> {
    const d = parseDayAnswer(text, now());
    if (!d) return null;
    if (!d.dates.length) return { weekdays: d.weekdays, onDate: null };
    const onDate = await checkDate(ctx, d.dates);
    return onDate ? { weekdays: weekdayBit(serviceDateOf(onDate)), onDate } : 'refused';
  }

  /**
   * A one-off date anywhere in a message ("de 7 a 9, mañana"), checked, and the text without it,
   * so "mañana" is not read as "por las mañanas" afterwards.
   */
  async function dateIn(
    ctx: Context,
    text: string,
  ): Promise<{ onDate: string | null; refused: boolean; rest: string }> {
    if (/\?/.test(text)) return { onDate: null, refused: false, rest: text };
    const taken = takeDates(normalizeText(text), madridClock(now()).date);
    if (!taken.dates.length) return { onDate: null, refused: false, rest: text };
    const rest = taken.rest
      .replace(/\bonedate\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const onDate = await checkDate(ctx, taken.dates);
    return { onDate, refused: !onDate, rest };
  }

  /** The days of a one-message trip into the draft: weekly days win over a date. */
  async function draftDays(ctx: Context, draft: TripDraft, req: TripRequest) {
    if (req.weekdays !== null) {
      draft.weekdays = req.weekdays;
      delete draft.onDate;
    } else if (req.dates.length) {
      const onDate = await checkDate(ctx, req.dates);
      if (onDate) {
        draft.onDate = onDate;
        draft.weekdays = weekdayBit(serviceDateOf(onDate));
      }
    }
  }

  async function afterFrom(ctx: Context, user: User, from: Station, draft: TripDraft) {
    if (draft.toQuery) {
      const { toQuery, ...rest } = draft;
      await deps.repo.setDialog(user.id, { kind: 'trip', step: 'to', fromId: from.id, ...rest });
      const to = await station(ctx, toQuery, 't');
      if (typeof to === 'object') return afterTo(ctx, user, from.id, to, rest);
      if (to === 'none') await ctx.reply(t.askTo(from.name), html);
      return;
    }
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'to', fromId: from.id, ...draft });
    await ctx.reply(t.askTo(from.name), html);
  }

  async function afterTo(ctx: Context, user: User, fromId: string, to: Station, draft: TripDraft) {
    if (to.id === fromId) return void (await ctx.reply(t.sameStation, html));
    const line = draft.mode === 'line';
    const scope = line
      ? lineScope(deps.timetable(), fromId, to.id)
      : tripScope(deps.timetable(), fromId, to.id);
    if (scope.lines.length === 0) {
      return void (await ctx.reply(t.noDirect(stationName(fromId), to.name), html));
    }
    if (line) return afterLineMode(ctx, user, fromId, to.id, draft);
    // No time and no "sin hora fija": ask whether it is one train or the line at varying times.
    if (draft.minutes === undefined && draft.mode === undefined && !draft.replaceTripId) {
      await deps.repo.setDialog(user.id, {
        kind: 'trip',
        step: 'mode',
        fromId,
        toId: to.id,
        ...draft,
      });
      const kb = new InlineKeyboard()
        .text('〰️ A distintas horas', 'mode:line')
        .row()
        .text('🚆 Siempre el mismo tren', 'mode:train');
      return void (await ctx.reply(t.askMode(stationName(fromId), to.name), {
        ...html,
        reply_markup: kb,
      }));
    }
    const { minutes, ...rest } = draft;
    await deps.repo.setDialog(user.id, {
      kind: 'trip',
      step: 'time',
      fromId,
      toId: to.id,
      ...rest,
    });
    if (minutes !== undefined) {
      return afterTime(
        ctx,
        user,
        { kind: 'trip', step: 'time', fromId, toId: to.id, ...rest },
        minutes,
      );
    }
    await ctx.reply(t.askTime(stationName(fromId), to.name), html);
  }

  // ── Line watches: the section in both directions, at varying times ──────────────────────────

  const WINDOW_PRESETS: Record<string, TimeWindow[] | null> = {
    m: [{ start: 6 * 60, end: 10 * 60 }],
    t: [{ start: 16 * 60, end: 21 * 60 }],
    mt: [
      { start: 6 * 60, end: 10 * 60 },
      { start: 16 * 60, end: 21 * 60 },
    ],
    all: null,
  };

  const windowKeyboard = () =>
    new InlineKeyboard()
      .text('🌅 Mañanas (6–10)', 'win:m')
      .text('🌆 Tardes (16–21)', 'win:t')
      .row()
      .text('Mañana y tarde', 'win:mt')
      .text('🕐 Todo el día', 'win:all');

  async function afterLineMode(
    ctx: Context,
    user: User,
    fromId: string,
    toId: string,
    draft: TripDraft,
  ) {
    const rest = { ...draftOf(draft), mode: 'line' as const };
    delete rest.minutes;
    // Several lines on the section (R4 and R7 from Fabra i Puig to Cerdanyola): always ask, even
    // when they named one, because the other serves them just as well. "Both" comes first.
    const all = lineScope(deps.timetable(), fromId, toId).lines;
    const chosen = (draft.lines ?? []).filter((l) => all.includes(l));
    if (chosen.length) rest.lines = chosen;
    else if (all.length > 1) return askLines(ctx, user, fromId, toId, rest, all);
    else rest.lines = all;
    if (draft.windows !== undefined) {
      return afterWindows(ctx, user, fromId, toId, draft.windows, rest);
    }
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'window', fromId, toId, ...rest });
    const kb = windowKeyboard();
    await ctx.reply(t.askWindow(stationName(fromId), stationName(toId)), {
      ...html,
      reply_markup: kb,
    });
  }

  async function askLines(
    ctx: Context,
    user: User,
    fromId: string,
    toId: string,
    draft: TripDraft,
    all: string[],
    note = '',
  ) {
    const rest = { ...draftOf(draft) };
    delete rest.lines;
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'lines', fromId, toId, ...rest });
    const named = (draft.namedLines ?? []).filter((l) => all.includes(l));
    const ordered = [...named, ...all.filter((l) => !named.includes(l))];
    const kb = new InlineKeyboard()
      .text(`✅ ${all.length > 2 ? 'Todas' : 'Las dos'} (${t.joinLines(all)})`, 'ln:all')
      .row();
    for (const l of ordered) kb.text(`Solo la ${l}`, `ln:${l}`);
    await ctx.reply(note + t.askLines(stationName(fromId), stationName(toId), all, named), {
      ...html,
      reply_markup: kb,
    });
  }

  /** "la R7", "las dos", "cualquiera": the lines to follow, or null. */
  function linesOf(text: string, all: string[]): string[] | null {
    const norm = normalizeText(text);
    const named = [...norm.matchAll(/\br\s?(\d{1,2})\s*(n|s|nord|norte|sud|sur)?\b/g)]
      .map((m) => lineMentioned(m[0]))
      .filter((l): l is string => !!l && all.includes(l));
    if (named.length) return [...new Set(named)];
    // "todos" is left out: "todos los días" answers another question.
    return ANY_LINE.test(norm) ? all : null;
  }

  /** The answer without its line words: "las dos" must not read as 2:00 (F22). */
  const withoutLines = (text: string) =>
    normalizeText(text)
      .replace(/\br\s?\d{1,2}\s*(?:n|s|nord|norte|sud|sur)?\b/g, ' ')
      .replace(ANY_LINE, ' ')
      .replace(/\b(?:solo|nomes|only|la|las|les)\b/g, ' ');

  async function afterWindows(
    ctx: Context,
    user: User,
    fromId: string,
    toId: string,
    windows: TimeWindow[] | null,
    draft: TripDraft,
  ) {
    // Editing the hours of a saved line watch.
    if (draft.replaceTripId) {
      return propose(ctx, user, { op: 'setWindows', tripId: draft.replaceTripId, windows });
    }
    if (draft.weekdays) {
      return saveLine(ctx, user, fromId, toId, windows, draft.weekdays, draft.lines, draft.onDate);
    }
    await deps.repo.setDialog(user.id, {
      kind: 'trip',
      step: 'lineDays',
      fromId,
      toId,
      ...draftOf(draft),
      windows,
      selected: 0,
    });
    await ctx.reply(t.askLineDays, { ...html, reply_markup: daysKeyboard(0) });
  }

  /** All answers in: show what will be saved and wait for "sí". */
  function saveLine(
    ctx: Context,
    user: User,
    fromId: string,
    toId: string,
    windows: TimeWindow[] | null,
    weekdays: number,
    lines?: string[],
    onDate?: string | null,
  ) {
    return propose(ctx, user, {
      op: 'saveLine',
      fromId,
      toId,
      windows,
      weekdays,
      ...(onDate ? { onDate } : {}),
      ...(lines?.length ? { lines } : {}),
    });
  }

  /**
   * What Renfe says now about the section, for the confirmation: an R7 rider saving the R7 learns
   * that it is closed for works and that the R4 runs (5 Dec 2026). Empty when nothing applies.
   */
  function sectionNow(fromId: string, toId: string, lines: string[]): string {
    const feed = deps.feed?.();
    if (!feed) return '';
    if (!feed.snapshot || feed.downSince) {
      return t.nowOnSection(['Ahora no recibo datos en tiempo real de Renfe.']);
    }
    const section = lineScope(deps.timetable(), fromId, toId);
    const stations = [...deps.timetable().stations.values()];
    const nowSec = now().getTime() / 1000;
    const items = [...feed.snapshot.alerts.values()]
      .filter((al) => alertAffectsTrip(al, { ...section, lines }, stations, deps.network))
      .slice(0, 3)
      .map(
        (al) =>
          `${classifyAlert(al, nowSec) === 'live' ? '⚠️' : '🚧'} ${t.esc(clip(al.text, 320))}${alternativeNote(al.text, { lines, sectionLines: section.lines, aName: '', bName: '' })}`,
      );
    return items.length ? t.nowOnSection(items) : '';
  }

  /** The lines a watch follows: the ones chosen, else every line on the section. */
  const watchedLines = (fromId: string, toId: string, chosen?: string[]) => {
    const all = lineScope(deps.timetable(), fromId, toId).lines;
    const kept = (chosen ?? []).filter((l) => all.includes(l));
    return kept.length ? kept : all;
  };

  async function doSaveLine(
    ctx: Context,
    user: User,
    {
      fromId,
      toId,
      windows,
      weekdays,
      lines: chosen,
      onDate,
    }: Extract<PendingAction, { op: 'saveLine' }>,
  ) {
    const lines = watchedLines(fromId, toId, chosen).join('/');
    const trip = await deps.repo.addTrip(user.id, {
      kind: 'line',
      fromStationId: fromId,
      toStationId: toId,
      line: lines,
      weekdays,
      onDate: onDate ?? null,
      windows,
    });
    await deps.repo.setDialog(user.id, { kind: 'saved', tripId: trip.id, at: now().getTime() });
    log('line watch saved', {
      pseudonym: user.pseudonym,
      lines,
      windows: windows?.length ?? 0,
      oneOff: !!onDate,
    });
    const kb = new InlineKeyboard()
      .text('📅 Cambiar días', `days:${trip.id}`)
      .text('🕐 Cambiar horas', `time:${trip.id}`);
    await ctx.reply(
      t.lineSaved(
        lines,
        stationName(fromId),
        stationName(toId),
        formatWindows(windows),
        weekdays,
        onDate,
      ),
      { ...html, reply_markup: kb },
    );
  }

  /** "de 7 a 9", "por las mañanas", "todo el día", or a single time ("a las 8" → 7:00-9:00). */
  function windowsOf(
    text: string,
  ): { windows: TimeWindow[] | null; weekdays: number | null } | null {
    if (/\?/.test(text)) return null;
    const parsed = parseTimeWindows(text);
    const req = parseTripRequest(text);
    const windows = parsed ?? req.windows;
    if (windows) return { windows: windows === 'all' ? null : windows, weekdays: req.weekdays };
    const minutes = req.minutes ?? parseTimeOfDay(text);
    if (minutes === null) return null;
    return {
      windows: [{ start: Math.max(0, minutes - 60), end: minutes + 60 }],
      weekdays: req.weekdays,
    };
  }

  async function editWindows(ctx: Context, user: User, trip: Trip) {
    await deps.repo.setDialog(user.id, {
      kind: 'trip',
      step: 'window',
      fromId: trip.fromStationId,
      toId: trip.toStationId,
      mode: 'line',
      weekdays: trip.weekdays,
      ...(trip.onDate ? { onDate: trip.onDate } : {}),
      replaceTripId: trip.id,
    });
    const kb = windowKeyboard();
    await ctx.reply(t.askWindow(stationName(trip.fromStationId), stationName(trip.toStationId)), {
      ...html,
      reply_markup: kb,
    });
  }

  /** Offers the trains near a time as buttons, and remembers them for "el segundo". */
  async function afterTime(ctx: Context, user: User, dialog: TimeDialog, minutes: number) {
    const { fromId, toId, weekdays, onDate } = dialog;
    const date = referenceDate(weekdays, onDate);
    const at = new Date(serviceTimeToEpoch(date, Math.max(0, minutes - 45) * 60));
    const trains = nextTrains(deps.timetable(), fromId, toId, at, {
      limit: 12,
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
    const offered: PickedTrain[] = shown.map((d) => ({
      line: d.trip.line,
      trainNumber: d.trip.trainNumber,
      departureMin: Math.round(d.from.departure / 60),
    }));
    await deps.repo.setDialog(user.id, { ...dialog, shown: offered });
    await ctx.reply(
      `${t.pickTrain(stationName(fromId), stationName(toId), minutes)}\n${t.pickHint}`,
      { ...html, reply_markup: kb },
    );
  }

  /** A train leaving at exactly this minute between the two stations on a typical day. */
  function trainAt(
    fromId: string,
    toId: string,
    minutes: number,
    weekdays?: number,
    onDate?: string,
  ) {
    const date = referenceDate(weekdays, onDate);
    return nextTrains(
      deps.timetable(),
      fromId,
      toId,
      new Date(serviceTimeToEpoch(date, Math.max(0, minutes - 1) * 60)),
      { limit: 10, horizonSec: 3 * 60 },
    ).find((d) => d.trip.serviceDate === date && Math.round(d.from.departure / 60) === minutes);
  }

  const asPicked = (d: {
    trip: { line: string; trainNumber: string };
    from: { departure: number };
  }) => ({
    line: d.trip.line,
    trainNumber: d.trip.trainNumber,
    departureMin: Math.round(d.from.departure / 60),
  });

  /** "el segundo" / "el de las 19:29" / "el 25555" → a train, from the list shown or the timetable. */
  function resolveChoice(dialog: TimeDialog, c: TrainChoice): PickedTrain | null {
    const shown = dialog.shown ?? [];
    if (c.ordinal !== undefined) {
      return (c.ordinal === -1 ? shown.at(-1) : shown[c.ordinal - 1]) ?? null;
    }
    if (c.minutes !== undefined) {
      const listed = shown.find((x) => x.departureMin === c.minutes);
      if (listed) return listed;
      const d = trainAt(dialog.fromId, dialog.toId, c.minutes, dialog.weekdays, dialog.onDate);
      return d ? asPicked(d) : null;
    }
    if (c.trainNumber !== undefined) {
      const listed = shown.find((x) => x.trainNumber === c.trainNumber);
      if (listed) return listed;
      const d = trainByNumber(
        dialog.fromId,
        dialog.toId,
        c.trainNumber,
        dialog.weekdays,
        dialog.onDate,
      );
      return d ? asPicked(d) : null;
    }
    return null;
  }

  /** Several trains for one route, each on its own days: one saved trip per train (after "sí"). */
  function saveTrips(
    ctx: Context,
    user: User,
    dialog: TimeDialog,
    items: (PickedTrain & { weekdays: number })[],
  ) {
    return propose(ctx, user, {
      op: 'saveTrains',
      fromId: dialog.fromId,
      toId: dialog.toId,
      items,
      ...(dialog.replaceTripId ? { replaceTripId: dialog.replaceTripId } : {}),
    });
  }

  async function doSaveTrains(
    ctx: Context,
    user: User,
    dialog: Extract<PendingAction, { op: 'saveTrains' }>,
  ) {
    const { items } = dialog;
    if (items.length === 1) return doSaveTrip(ctx, user, dialog, items[0]!);
    if (dialog.replaceTripId) await deps.repo.deleteTrip(user.id, dialog.replaceTripId);
    const saved: Trip[] = [];
    for (const item of items) {
      saved.push(
        await deps.repo.addTrip(user.id, {
          fromStationId: dialog.fromId,
          toStationId: dialog.toId,
          line: item.line,
          trainNumber: item.trainNumber,
          departureMin: item.departureMin,
          weekdays: item.weekdays,
          onDate: item.onDate ?? null,
        }),
      );
    }
    await deps.repo.setDialog(user.id, null);
    log('trip saved', {
      pseudonym: user.pseudonym,
      trains: items.length,
      replaced: !!dialog.replaceTripId,
    });
    const trips = await deps.repo.listTrips(user.id);
    const hasReturn = trips.some(
      (x) => x.fromStationId === dialog.toId && x.toStationId === dialog.fromId,
    );
    const kb = new InlineKeyboard();
    if (!hasReturn) kb.text('↩️ Guardar la vuelta', `ret:${saved[0]!.id}`);
    await ctx.reply(
      t.tripsSaved(
        stationName(dialog.fromId),
        stationName(dialog.toId),
        items.map((i) => ({ line: i.line, time: i.departureMin, weekdays: i.weekdays })),
      ),
      { ...html, ...(hasReturn ? {} : { reply_markup: kb }) },
    );
  }

  /** The train with this number between the two stations on a typical day, if any. */
  function trainByNumber(
    fromId: string,
    toId: string,
    number: string,
    weekdays?: number,
    onDate?: string,
  ) {
    const date = referenceDate(weekdays, onDate);
    return nextTrains(deps.timetable(), fromId, toId, new Date(serviceTimeToEpoch(date, 0)), {
      limit: 400,
      horizonSec: 28 * 3600,
    }).find((d) => d.trip.serviceDate === date && d.trip.trainNumber === number);
  }

  async function pickedTrain(
    ctx: Context,
    user: User,
    dialog: TimeDialog,
    train: PickedTrain,
    weekdays?: number | null,
  ) {
    const next: Dialog = {
      kind: 'trip',
      step: 'weekdays',
      fromId: dialog.fromId,
      toId: dialog.toId,
      ...train,
      ...draftOf(dialog),
    };
    // Days picked with the train ("de lunes a miércoles el primero") are weekly.
    if (weekdays) return saveTrip(ctx, user, next, weekdays);
    if (dialog.weekdays) return saveTrip(ctx, user, next, dialog.weekdays, dialog.onDate);
    await deps.repo.setDialog(user.id, { ...next, selected: 0 });
    await ctx.reply(t.askWeekdays, { ...html, reply_markup: daysKeyboard(0) });
  }

  function saveTrip(
    ctx: Context,
    user: User,
    d: Extract<Dialog, { step: 'weekdays' }>,
    weekdays: number,
    onDate?: string | null,
  ) {
    let train: PickedTrain = {
      line: d.line,
      trainNumber: d.trainNumber,
      departureMin: d.departureMin,
    };
    // A one-off date: the train picked from a typical day may not run that day (a Sunday). Save
    // the one that does, closest to the time picked.
    if (onDate) {
      const there = usualTrainOn(
        deps.timetable(),
        { fromStationId: d.fromId, toStationId: d.toId, ...train, weekdays, watchBeforeMin: 60 },
        serviceDateOf(onDate),
      );
      if (there?.match === 'nearest') train = asPicked(there.departure);
    }
    return propose(ctx, user, {
      op: 'saveTrains',
      fromId: d.fromId,
      toId: d.toId,
      items: [{ ...train, weekdays, ...(onDate ? { onDate } : {}) }],
      ...(d.replaceTripId ? { replaceTripId: d.replaceTripId } : {}),
    });
  }

  async function doSaveTrip(
    ctx: Context,
    user: User,
    a: Extract<PendingAction, { op: 'saveTrains' }>,
    item: PickedTrain & { weekdays: number; onDate?: string },
  ) {
    const d = { ...a, ...item };
    const { weekdays } = item;
    const onDate = item.onDate ?? null;
    if (d.replaceTripId) await deps.repo.deleteTrip(user.id, d.replaceTripId);
    const trip = await deps.repo.addTrip(user.id, {
      fromStationId: d.fromId,
      toStationId: d.toId,
      line: d.line,
      trainNumber: d.trainNumber,
      departureMin: d.departureMin,
      weekdays,
      onDate,
    });
    await deps.repo.setDialog(user.id, { kind: 'saved', tripId: trip.id, at: now().getTime() });
    log('trip saved', {
      pseudonym: user.pseudonym,
      line: d.line,
      edited: !!d.replaceTripId,
      oneOff: !!onDate,
    });
    const trips = await deps.repo.listTrips(user.id);
    const hasReturn = trips.some((x) => x.fromStationId === d.toId && x.toStationId === d.fromId);
    const kb = new InlineKeyboard().text('📅 Cambiar días', `days:${trip.id}`);
    if (!hasReturn) kb.text('↩️ Guardar la vuelta', `ret:${trip.id}`);
    await ctx.reply(
      t.tripSaved(
        stationName(d.fromId),
        stationName(d.toId),
        d.line,
        d.departureMin,
        weekdays,
        onDate,
      ),
      { ...html, reply_markup: kb },
    );
  }

  /** New days for a saved trip: weekly (clears a one-off date) or one date (ADR-0006). */
  function setDays(
    ctx: Context,
    user: User,
    tripId: string,
    weekdays: number,
    onDate: string | null = null,
  ) {
    return propose(ctx, user, { op: 'setDays', tripId, weekdays, onDate });
  }

  // ── Human in the loop: show the change, do it only on "sí" ─────────────────────────────────

  function confirmKeyboard(action: PendingAction, id: string): InlineKeyboard {
    if (action.op === 'deleteTrip') {
      return new InlineKeyboard().text('🗑️ Sí, quitar', `cf:yes:${id}`).text('No', `cf:no:${id}`);
    }
    return new InlineKeyboard()
      .text('✅ Sí', `cf:yes:${id}`)
      .text('✏️ Corregir', `cf:fix:${id}`)
      .text('✖️ Cancelar', `cf:no:${id}`);
  }

  async function confirmText(user: User, a: PendingAction): Promise<string | null> {
    const tripLabel = async (id: string) => {
      const trip = await deps.repo.getTrip(user.id, id);
      return trip ? label(trip) : null;
    };
    switch (a.op) {
      case 'saveTrains': {
        const replacing = a.replaceTripId ? await tripLabel(a.replaceTripId) : null;
        return t.confirmSaveTrains(
          stationName(a.fromId),
          stationName(a.toId),
          a.items.map((i) => ({
            line: i.line,
            time: i.departureMin,
            weekdays: i.weekdays,
            onDate: i.onDate ?? null,
          })),
          replacing,
        );
      }
      case 'saveLine': {
        const lines = watchedLines(a.fromId, a.toId, a.lines);
        return t.confirmSaveLine(
          lines.join('/'),
          stationName(a.fromId),
          stationName(a.toId),
          formatWindows(a.windows),
          a.weekdays,
          sectionNow(a.fromId, a.toId, lines),
          a.onDate,
        );
      }
      case 'setWindows': {
        const trip = await tripLabel(a.tripId);
        return trip && t.confirmSetWindows(trip, formatWindows(a.windows));
      }
      case 'setDays': {
        const trip = await tripLabel(a.tripId);
        return trip && t.confirmSetDays(trip, a.weekdays, a.onDate);
      }
      case 'deleteTrip': {
        const trip = await tripLabel(a.tripId);
        return trip && t.confirmDeleteTrip(trip);
      }
    }
  }

  /** `note` goes above the confirmation, e.g. how «hoy» was understood (F30). */
  async function propose(ctx: Context, user: User, action: PendingAction, note?: string) {
    const body = await confirmText(user, action);
    const text = body && note ? `${note}\n\n${body}` : body;
    if (!text) {
      await deps.repo.setDialog(user.id, null);
      return void (await ctx.reply(t.noTrips, html));
    }
    const id = Math.random().toString(36).slice(2, 8);
    await deps.repo.setDialog(user.id, { kind: 'confirm', id, action });
    log('confirm proposed', { pseudonym: user.pseudonym, op: action.op });
    await ctx.reply(text, { ...html, reply_markup: confirmKeyboard(action, id) });
  }

  async function execute(ctx: Context, user: User, a: PendingAction) {
    log('confirm accepted', { pseudonym: user.pseudonym, op: a.op });
    switch (a.op) {
      case 'saveTrains':
        return doSaveTrains(ctx, user, a);
      case 'saveLine':
        return doSaveLine(ctx, user, a);
      case 'setDays':
        return doSetDays(ctx, user, a.tripId, a.weekdays, a.onDate ?? null);
      case 'setWindows': {
        const trip = await deps.repo.updateTrip(user.id, a.tripId, { windows: a.windows });
        await deps.repo.setDialog(
          user.id,
          trip ? { kind: 'saved', tripId: trip.id, at: now().getTime() } : null,
        );
        if (!trip) return void (await ctx.reply(t.noTrips, html));
        log('line watch hours changed', { pseudonym: user.pseudonym });
        return void (await ctx.reply(
          t.windowsUpdated(label(trip), formatWindows(a.windows)),
          html,
        ));
      }
      case 'deleteTrip': {
        // Its card leaves the top of the chat with it.
        for (const p of await deps.repo.pinnedCards(a.tripId)) {
          if (p.cardMessageId !== null) {
            await ctx.api.unpinChatMessage(p.telegramId, p.cardMessageId).catch(() => {});
          }
        }
        const ok = await deps.repo.deleteTrip(user.id, a.tripId);
        await deps.repo.setDialog(user.id, null);
        // Observability: a trip vanishing from the DB must be explainable from the log.
        log('trip deleted', { pseudonym: user.pseudonym, ok });
        return void (await ctx.reply(ok ? t.tripDeleted : t.noTrips, html));
      }
    }
  }

  async function cancelPending(ctx: Context, user: User, a: PendingAction) {
    log('confirm cancelled', { pseudonym: user.pseudonym, op: a.op });
    await deps.repo.setDialog(user.id, null);
    await ctx.reply(t.confirmCancelled, html);
  }

  /** "Corregir": which part? Edits of one field go straight to that field. */
  async function offerFix(ctx: Context, user: User, d: Extract<Dialog, { kind: 'confirm' }>) {
    const a = d.action;
    if (a.op === 'setDays' || a.op === 'setWindows') return fix(ctx, user, a, 'time');
    if (a.op === 'deleteTrip') return cancelPending(ctx, user, a);
    const kb = new InlineKeyboard()
      .text(a.op === 'saveLine' ? '🚉 Tramo' : '🚉 Estaciones', `cfx:st:${d.id}`)
      .text(
        a.op === 'saveLine' ? '🕐 Horas' : a.items.length > 1 ? '🕐 Trenes' : '🕐 Tren',
        `cfx:time:${d.id}`,
      );
    if (a.op === 'saveLine' || a.items.length === 1) kb.text('📅 Días', `cfx:days:${d.id}`);
    if (a.op === 'saveLine' && lineScope(deps.timetable(), a.fromId, a.toId).lines.length > 1) {
      kb.text('🚆 Líneas', `cfx:lines:${d.id}`);
    }
    kb.row().text('✖️ Cancelar', `cf:no:${d.id}`);
    await ctx.reply(t.whatToFix, { ...html, reply_markup: kb });
  }

  /** Goes back to the step that sets this part, keeping every other answer. */
  async function fix(ctx: Context, user: User, a: PendingAction, what: string) {
    log('confirm fixed', { pseudonym: user.pseudonym, op: a.op, what });
    if (a.op === 'setDays') {
      const trip = await deps.repo.getTrip(user.id, a.tripId);
      if (!trip) return void (await ctx.reply(t.noTrips, html));
      await deps.repo.setDialog(user.id, { kind: 'days', tripId: trip.id, selected: 0 });
      return void (await ctx.reply(t.askEditDays(label(trip)), {
        ...html,
        reply_markup: daysKeyboard(0),
      }));
    }
    if (a.op === 'setWindows') {
      const trip = await deps.repo.getTrip(user.id, a.tripId);
      return trip ? editWindows(ctx, user, trip) : void (await ctx.reply(t.noTrips, html));
    }
    if (a.op === 'deleteTrip') return cancelPending(ctx, user, a);
    const single = a.op === 'saveTrains' && a.items.length === 1 ? a.items[0]! : null;
    const weekdays = a.op === 'saveLine' ? a.weekdays : single?.weekdays;
    const onDate = a.op === 'saveLine' ? a.onDate : single?.onDate;
    const dated = onDate ? { onDate } : {};
    const replace =
      a.op === 'saveTrains' && a.replaceTripId ? { replaceTripId: a.replaceTripId } : {};
    if (what === 'lines' && a.op === 'saveLine') {
      const all = lineScope(deps.timetable(), a.fromId, a.toId).lines;
      const base: TripDraft = { mode: 'line', windows: a.windows, weekdays: a.weekdays, ...dated };
      return askLines(ctx, user, a.fromId, a.toId, base, all);
    }
    if (what === 'st') {
      const base: TripDraft =
        a.op === 'saveLine'
          ? { mode: 'line', windows: a.windows, weekdays: a.weekdays, ...dated }
          : { mode: 'train', ...replace, ...(weekdays ? { weekdays } : {}), ...dated };
      return startTrip(ctx, user, '', base);
    }
    if (what === 'days') {
      if (a.op === 'saveLine') {
        await deps.repo.setDialog(user.id, {
          kind: 'trip',
          step: 'lineDays',
          fromId: a.fromId,
          toId: a.toId,
          mode: 'line',
          windows: a.windows,
          selected: 0,
        });
        return void (await ctx.reply(t.askLineDays, { ...html, reply_markup: daysKeyboard(0) }));
      }
      if (single) {
        await deps.repo.setDialog(user.id, {
          kind: 'trip',
          step: 'weekdays',
          fromId: a.fromId,
          toId: a.toId,
          line: single.line,
          trainNumber: single.trainNumber,
          departureMin: single.departureMin,
          ...replace,
          selected: 0,
        });
        return void (await ctx.reply(t.askWeekdays, { ...html, reply_markup: daysKeyboard(0) }));
      }
    }
    // The train (or the hours of a line watch).
    if (a.op === 'saveLine') {
      await deps.repo.setDialog(user.id, {
        kind: 'trip',
        step: 'window',
        fromId: a.fromId,
        toId: a.toId,
        mode: 'line',
        weekdays: a.weekdays,
        ...dated,
      });
      return void (await ctx.reply(t.askWindow(stationName(a.fromId), stationName(a.toId)), {
        ...html,
        reply_markup: windowKeyboard(),
      }));
    }
    await deps.repo.setDialog(user.id, {
      kind: 'trip',
      step: 'time',
      fromId: a.fromId,
      toId: a.toId,
      ...replace,
      ...(weekdays ? { weekdays } : {}),
      ...dated,
    });
    await ctx.reply(t.askTime(stationName(a.fromId), stationName(a.toId)), html);
  }

  /** A typed answer to "¿Está bien?": sí, no, or the correction itself ("mejor a las 8"). */
  async function confirmStep(
    ctx: Context,
    user: User,
    d: Extract<Dialog, { kind: 'confirm' }>,
    text: string,
  ) {
    const a = d.action;
    const n = normalizeText(text)
      .replace(/[^a-z0-9' ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (YES.test(n) || /^\s*(?:👍|👌|✅)+\s*$/u.test(text)) return execute(ctx, user, a);
    if (/^(?:no|nope|non)$/.test(n)) {
      return a.op === 'deleteTrip' ? cancelPending(ctx, user, a) : offerFix(ctx, user, d);
    }
    const asks = /\?/.test(text);
    if (!asks && a.op !== 'deleteTrip') {
      // A correction typed straight away: apply it and ask again. A date ("mejor mañana") makes
      // it a one-off trip; weekly days ("de lunes a jueves") make it weekly again (ADR-0006).
      const date = await dateIn(ctx, text);
      if (date.refused) return;
      const rest = date.rest;
      const weekly = date.onDate ? null : parseWeekdays(rest);
      const days = date.onDate !== null ? weekdayBit(serviceDateOf(date.onDate)) : weekly;
      /** The days part of a proposal: a date, or weekly days that drop any date. */
      const withDays = <T extends { weekdays: number; onDate?: string }>(
        x: T,
        mask: number,
        onDate: string | null,
      ) => {
        const { onDate: _drop, ...weeklyX } = x;
        void _drop;
        return onDate ? { ...x, weekdays: mask, onDate } : { ...weeklyX, weekdays: mask };
      };
      if (a.op === 'saveLine') {
        // "solo la R7", "la R7 de 8 a 10", "de lunes a jueves": every part they changed at once.
        const all = lineScope(deps.timetable(), a.fromId, a.toId).lines;
        const lines = all.length > 1 ? linesOf(rest, all) : null;
        const w = windowsOf(rest);
        if (lines || w || days !== null) {
          const next = {
            ...a,
            ...(lines ? { lines } : {}),
            ...(w ? { windows: w.windows } : {}),
          };
          // Weekly days written with the hours ("de 8 a 10 de lunes a jueves") win over a date.
          if (w?.weekdays != null) return propose(ctx, user, withDays(next, w.weekdays, null));
          return propose(ctx, user, days === null ? next : withDays(next, days, date.onDate));
        }
      }
      if (a.op === 'setWindows') {
        const w = windowsOf(rest);
        if (w) return propose(ctx, user, { ...a, windows: w.windows });
      }
      if (a.op === 'setDays' && days !== null) {
        return propose(ctx, user, { ...a, weekdays: days, onDate: date.onDate });
      }
      if (a.op === 'saveTrains') {
        const req = parseTripRequest(rest);
        const minutes = req.minutes ?? parseTimeOfDay(rest);
        const single = a.items.length === 1 ? a.items[0]! : null;
        if (minutes !== null) {
          const weekdays = days ?? single?.weekdays;
          const onDate = days !== null ? date.onDate : single?.onDate;
          return afterTime(
            ctx,
            user,
            {
              kind: 'trip',
              step: 'time',
              fromId: a.fromId,
              toId: a.toId,
              ...(a.replaceTripId ? { replaceTripId: a.replaceTripId } : {}),
              ...(weekdays ? { weekdays } : {}),
              ...(onDate ? { onDate } : {}),
            },
            minutes,
          );
        }
        if (days !== null && single) {
          return propose(ctx, user, { ...a, items: [withDays(single, days, date.onDate)] });
        }
      }
      // Other stations: start over with them, keeping the rest.
      if (a.op === 'saveTrains' || a.op === 'saveLine') {
        const route = resolveRoute(stations(), parseTripRequest(text).route, deps.network);
        if (route) {
          const base: TripDraft =
            a.op === 'saveLine'
              ? {
                  mode: 'line',
                  windows: a.windows,
                  weekdays: a.weekdays,
                  ...(a.onDate ? { onDate: a.onDate } : {}),
                }
              : { mode: 'train', ...(a.replaceTripId ? { replaceTripId: a.replaceTripId } : {}) };
          return startTrip(ctx, user, text, base);
        }
      }
    }
    if (asks || looksLikeQuestion(text)) return toAgent(ctx, user, text, t.stillPending);
    miss(user, 'confirm', 'unclear');
    await ctx.reply(t.confirmUnclear, { ...html, reply_markup: confirmKeyboard(a, d.id) });
  }

  async function doSetDays(
    ctx: Context,
    user: User,
    tripId: string,
    weekdays: number,
    onDate: string | null = null,
  ) {
    const trip = await deps.repo.updateTrip(user.id, tripId, { weekdays, onDate });
    // Keep listening for a few more edits ("y mejor de 8 a 10").
    await deps.repo.setDialog(
      user.id,
      trip ? { kind: 'saved', tripId: trip.id, at: now().getTime() } : null,
    );
    if (!trip) return void (await ctx.reply(t.noTrips, html));
    log('trip days changed', { pseudonym: user.pseudonym, oneOff: !!onDate });
    await ctx.reply(t.daysUpdated(label(trip), weekdays, onDate), html);
  }

  async function editTime(ctx: Context, user: User, trip: Trip) {
    await deps.repo.setDialog(user.id, {
      kind: 'trip',
      step: 'time',
      fromId: trip.fromStationId,
      toId: trip.toStationId,
      weekdays: trip.weekdays,
      ...(trip.onDate ? { onDate: trip.onDate } : {}),
      replaceTripId: trip.id,
    });
    await ctx.reply(
      t.askNewTime(stationName(trip.fromStationId), stationName(trip.toStationId)),
      html,
    );
  }

  async function startTrip(ctx: Context, user: User, text = '', base: TripDraft = {}) {
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'from', ...base });
    if (text.trim()) {
      const handled = await fromStep(ctx, user, text, base);
      if (handled) return;
    }
    await ctx.reply(t.ASK_FROM, html);
  }

  /**
   * The answer to "¿desde qué estación?": one station, or the whole trip in one message ("de Gavà
   * a Sants a las 8, L-V"). Returns false when it is not about stations at all.
   */
  async function fromStep(
    ctx: Context,
    user: User,
    text: string,
    base: TripDraft = {},
  ): Promise<boolean> {
    const req = parseTripRequest(text, now());
    const draft: TripDraft = { ...base };
    if (req.minutes !== null) draft.minutes = req.minutes;
    await draftDays(ctx, draft, req);
    if (req.windows !== null) draft.windows = req.windows === 'all' ? null : req.windows;
    if (req.line) draft.namedLines = [req.line];
    // Hours without a train time ("por las mañanas") mean a line watch too.
    if (req.mode === 'line' || (req.windows !== null && req.minutes === null)) draft.mode = 'line';
    // "cojo toda la línea, de principio a fin" (F25): the line end to end, as a line watch.
    const whole =
      WHOLE_LINE.test(normalizeText(text)) &&
      !/\?/.test(text) &&
      !resolveRoute(stations(), req.route, deps.network) // "toda la R4 de Sants a Barberà"
        ? (req.line ?? base.namedLines?.[0])
        : undefined;
    const ends = whole ? lineEnds(deps.timetable(), whole) : null;
    const end = ends ? deps.timetable().stations.get(ends.bId) : undefined;
    if (ends && end) {
      draft.mode = 'line';
      await deps.repo.setDialog(user.id, { kind: 'trip', step: 'to', fromId: ends.aId, ...draft });
      await afterTo(ctx, user, ends.aId, end, draft);
      return true;
    }
    // A variant Renfe now runs under its base label ("R2S" → R2) has no ends to take (F42): ask
    // for the section, never save a stray train's run or hand the dialog to the agent.
    if (whole && !ends && isRelabelledVariant(deps.timetable(), whole)) {
      draft.mode = 'line';
      await deps.repo.setDialog(user.id, { kind: 'trip', step: 'from', ...draft });
      await ctx.reply(t.askSectionNoWholeLine(whole), html);
      return true;
    }
    const route = resolveRoute(stations(), req.route, deps.network);
    // "la R2 Sud" alone, or "quiero darle seguimiento a la línea R4": which section?
    const leftover = req.route.trim();
    if (
      !route &&
      req.line &&
      !/\?/.test(text) && // "¿hay retrasos en la R2?" is a question, not a line to follow
      (!leftover || !resolveStation(stations(), leftover, deps.network))
    ) {
      await deps.repo.setDialog(user.id, { kind: 'trip', step: 'from', ...draft, mode: 'line' });
      await ctx.reply(t.askSectionForLine(req.line), html);
      return true;
    }
    const query = route ? route.from : req.route || text;
    if (route) draft.toQuery = route.to;
    await deps.repo.setDialog(user.id, { kind: 'trip', step: 'from', ...draft });
    const from = await station(ctx, query, 'f');
    if (typeof from === 'object') await afterFrom(ctx, user, from, draft);
    else if (from === 'none') return false;
    return true;
  }

  /** A dialog answer the bot could not use: logged without the text, to find gaps (F7). */
  const miss = (user: User, step: string, reason: string) =>
    log('dialog miss', { pseudonym: user.pseudonym, step, reason });

  async function toAgent(ctx: Context, user: User, text: string, note?: string) {
    if (note) {
      const d = user.dialog as Dialog | null;
      miss(user, d?.kind === 'trip' ? d.step : (d?.kind ?? '-'), 'left for the agent');
    }
    if (!deps.ask) return void (await ctx.reply(t.agentUnavailable, html));
    await ctx.replyWithChatAction('typing').catch(() => {});
    // The model must know what the bot just did, or it contradicts it (F25: "usa /viaje" to a
    // user who was in /viaje, then "no puedo guardar viajes").
    const context =
      note === t.leftDialog
        ? 'Bot context: the user was saving a trip with /viaje and this message did not answer its question, so that flow was closed. Answer the message; if it was about the trip, tell them to send /viaje again followed by the whole trip in one message, written for them from this conversation (e.g. "/viaje la R2S de Sants a Calafell por las tardes").'
        : note === t.stillPending
          ? 'Bot context: a change to the user\'s trips is waiting for their confirmation (buttons above). Answer the message; they confirm with "sí" or say what to change.'
          : undefined;
    const answer = await deps.ask({ user, text, ...(context ? { context } : {}) });
    await ctx.reply(note ? `${answer}\n\n${note}` : answer, html);
  }

  /** A message that is clearly not an answer to the dialog's question. */
  const looksLikeQuestion = (text: string) =>
    /\?/.test(text) || (text.split(/\s+/).length > 6 && !/\d/.test(text) && !mentionsDays(text));
  const isCancel = (text: string) =>
    /^(cancela|cancelar|cancel|dejalo|olvidalo|olvidate|nada|salir|stop|para|da igual|deixa-ho|res)$/.test(
      normalizeText(text).replace(/[.!]/g, ''),
    );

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

  const feedbackReply = { reply_markup: { force_reply: true as const } };
  async function previewFeedback(ctx: Context, text: string) {
    if (!text || text.length > 2000) {
      await ctx.reply(t.feedbackPrompt, feedbackReply);
      return;
    }
    const { user } = await userOf(ctx);
    const messageId = ctx.message!.message_id;
    try {
      await deps.repo.setFeedbackDraft(user.id, { messageId, text });
    } catch {
      log('feedback draft failed');
      await ctx.reply(t.feedbackDraftFailed);
      return;
    }
    const keyboard = new InlineKeyboard()
      .text('Enviar comentario', `fb:send:${messageId}`)
      .text('Cancelar', `fb:cancel:${messageId}`);
    await ctx.reply(`${t.feedbackPreview}\n\n${text}`, {
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    });
  }

  bot.command('feedback', (ctx) => previewFeedback(ctx, ctx.match.trim()));

  bot.command(['viaje', 'nuevo'], async (ctx) => {
    const { user } = await userOf(ctx);
    const text = typeof ctx.match === 'string' ? ctx.match : '';
    await startTrip(ctx, user, text);
  });

  bot.command(['cancelar', 'cancel'], async (ctx) => {
    const { user } = await userOf(ctx);
    await deps.repo.setDialog(user.id, null);
    await ctx.reply(user.dialog ? t.dialogCancelled : t.nothingToCancel, html);
  });

  bot.command(['mis_viajes', 'viajes'], async (ctx) => {
    const { user } = await userOf(ctx);
    const trips = await deps.repo.listTrips(user.id);
    if (trips.length === 0) return void (await ctx.reply(t.noTrips, html));
    const kb = new InlineKeyboard();
    const lines = trips.map(
      (trip, i) =>
        `${i + 1}. ${trip.kind === 'line' ? '〰️ ' : '🚆 '}${label(trip)}, ${formatTripDays(trip.weekdays, trip.onDate)}`,
    );
    trips.forEach((trip, i) => {
      kb.text(`${i + 1} · 📅 Días`, `days:${trip.id}`)
        .text(`${i + 1} · 🕐 ${trip.kind === 'line' ? 'Horas' : 'Hora'}`, `time:${trip.id}`)
        .text(`${i + 1} · 🗑️ Quitar`, `del:${trip.id}`)
        .row();
    });
    kb.text('➕ Añadir otro', 'newtrip');
    await ctx.reply(t.tripsHeader(lines), { ...html, reply_markup: kb });
  });

  bot.command('borrar', async (ctx) => {
    await userOf(ctx);
    const kb = new InlineKeyboard().text('Sí, borrar todo', 'borrar:yes').text('No', 'borrar:no');
    await ctx.reply(t.confirmDelete, { ...html, reply_markup: kb });
  });

  bot.callbackQuery(/^fb:(send|cancel):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery().catch(() => {});
    const send = ctx.match[1] === 'send';
    let resolved: boolean;
    try {
      resolved = await deps.repo.resolveFeedbackDraft(ctx.from.id, Number(ctx.match[2]), send);
    } catch {
      log('feedback confirmation failed');
      await ctx.reply(t.feedbackRetry);
      return;
    }
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ctx.reply(resolved ? (send ? t.feedbackThanks : t.feedbackCancelled) : t.feedbackStale);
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
        await ctx.unpinAllChatMessages().catch(() => {});
        await deps.repo.deleteUser(user.id);
        log('deleted user', { pseudonym: user.pseudonym });
        await ctx.reply(t.deleted, html);
      } else await ctx.reply(t.deleteCancelled, html);
      return;
    }
    if (kind === 'cf' || kind === 'cfx') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (dialog?.kind !== 'confirm' || dialog.id !== b) {
        return void (await ctx.reply(t.confirmStale, html));
      }
      if (kind === 'cfx') return fix(ctx, user, dialog.action, a ?? 'time');
      if (a === 'yes') return execute(ctx, user, dialog.action);
      if (a === 'fix') return offerFix(ctx, user, dialog);
      return cancelPending(ctx, user, dialog.action);
    }
    if (kind === 'newtrip') return startTrip(ctx, user);
    if (kind === 'del' && a) {
      await ctx.editMessageReplyMarkup().catch(() => {});
      return propose(ctx, user, { op: 'deleteTrip', tripId: a });
    }
    if ((kind === 'days' || kind === 'time' || kind === 'ret') && a) {
      const trip = await deps.repo.getTrip(user.id, a);
      if (!trip) return void (await ctx.reply(t.noTrips, html));
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (kind === 'time') {
        return trip.kind === 'line' ? editWindows(ctx, user, trip) : editTime(ctx, user, trip);
      }
      if (kind === 'ret') {
        await deps.repo.setDialog(user.id, {
          kind: 'trip',
          step: 'time',
          fromId: trip.toStationId,
          toId: trip.fromStationId,
          weekdays: trip.weekdays,
          ...(trip.onDate ? { onDate: trip.onDate } : {}),
        });
        const back = tripScope(deps.timetable(), trip.toStationId, trip.fromStationId);
        if (back.lines.length === 0) {
          await deps.repo.setDialog(user.id, null);
          return void (await ctx.reply(
            t.noDirect(stationName(trip.toStationId), stationName(trip.fromStationId)),
            html,
          ));
        }
        return void (await ctx.reply(
          t.askReturnTime(stationName(trip.toStationId), stationName(trip.fromStationId)),
          html,
        ));
      }
      await deps.repo.setDialog(user.id, {
        kind: 'days',
        tripId: trip.id,
        selected: trip.weekdays,
      });
      await ctx.reply(t.askEditDays(label(trip)), {
        ...html,
        reply_markup: daysKeyboard(trip.weekdays),
      });
      return;
    }
    if (kind === 'wdset' && a && b) {
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (a === 'no')
        return void (await ctx.reply(t.deleteCancelled.replace('borrado', 'cambiado'), html));
      // Already a confirmation: the message names the days and the user tapped the trip.
      log('confirm accepted', { pseudonym: user.pseudonym, op: 'setDays' });
      return doSetDays(ctx, user, a, Number(b));
    }
    if (kind === 'st' && b && dialog?.kind === 'trip') {
      const s = deps.timetable().stations.get(b);
      if (!s) return;
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (a === 'f' && dialog.step === 'from') return afterFrom(ctx, user, s, draftOf(dialog));
      if (a === 't' && dialog.step === 'to') {
        return afterTo(ctx, user, dialog.fromId, s, draftOf(dialog));
      }
      return;
    }
    if (kind === 'tr' && a && b && c && dialog?.kind === 'trip' && dialog.step === 'time') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      return pickedTrain(ctx, user, dialog, { line: a, trainNumber: b, departureMin: Number(c) });
    }
    if (kind === 'mode' && dialog?.kind === 'trip' && dialog.step === 'mode') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      const to = deps.timetable().stations.get(dialog.toId);
      if (!to) return;
      const draft = {
        ...draftOf(dialog),
        mode: a === 'line' ? ('line' as const) : ('train' as const),
      };
      return afterTo(ctx, user, dialog.fromId, to, draft);
    }
    if (kind === 'ln' && a && dialog?.kind === 'trip' && dialog.step === 'lines') {
      await ctx.editMessageReplyMarkup().catch(() => {});
      const all = lineScope(deps.timetable(), dialog.fromId, dialog.toId).lines;
      const lines = a === 'all' ? all : [a];
      return afterLineMode(ctx, user, dialog.fromId, dialog.toId, { ...draftOf(dialog), lines });
    }
    if (
      kind === 'win' &&
      a &&
      a in WINDOW_PRESETS &&
      dialog?.kind === 'trip' &&
      dialog.step === 'window'
    ) {
      await ctx.editMessageReplyMarkup().catch(() => {});
      return afterWindows(
        ctx,
        user,
        dialog.fromId,
        dialog.toId,
        WINDOW_PRESETS[a]!,
        draftOf(dialog),
      );
    }
    const daysDialog =
      dialog?.kind === 'days' ||
      (dialog?.kind === 'trip' && (dialog.step === 'weekdays' || dialog.step === 'lineDays'))
        ? dialog
        : null;
    if (kind === 'wdt' && a && daysDialog) {
      const selected = (daysDialog.selected ?? 0) ^ Number(a);
      await deps.repo.setDialog(user.id, { ...daysDialog, selected });
      await ctx.editMessageReplyMarkup({ reply_markup: daysKeyboard(selected) }).catch(() => {});
      return;
    }
    if (kind === 'wd' && a && daysDialog) {
      const weekdays = Number(a);
      if (!weekdays) return void (await ctx.reply(t.noDaysSelected, html));
      await ctx.editMessageReplyMarkup().catch(() => {});
      if (daysDialog.kind === 'days') return setDays(ctx, user, daysDialog.tripId, weekdays);
      if (daysDialog.step === 'lineDays') {
        return saveLine(
          ctx,
          user,
          daysDialog.fromId,
          daysDialog.toId,
          daysDialog.windows,
          weekdays,
          daysDialog.lines,
        );
      }
      return saveTrip(ctx, user, daysDialog, weekdays);
    }
  });

  bot.on('message', async (ctx, next) => {
    const original = ctx.message.reply_to_message;
    if (original?.from?.id !== ctx.me.id || original.text !== t.feedbackPrompt) return next();
    await previewFeedback(ctx, ctx.message.text?.trim() ?? '');
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return void (await ctx.reply(t.HELP, html));
    const { user } = await userOf(ctx);
    let dialog = user.dialog as Dialog | null;

    if (dialog?.kind === 'confirm') {
      if (isCancel(text)) return cancelPending(ctx, user, dialog.action);
      return confirmStep(ctx, user, dialog, text);
    }
    if (dialog && isCancel(text)) {
      await deps.repo.setDialog(user.id, null);
      return void (await ctx.reply(t.dialogCancelled, html));
    }

    // Just saved, or editing days: a short answer naming days or a time edits the trip.
    if (dialog?.kind === 'saved' && now().getTime() - dialog.at > 30 * 60_000) dialog = null;
    if (dialog?.kind === 'saved' || dialog?.kind === 'days') {
      // "solo hoy", "el 12": a one-off date; "lunes a jueves": weekly (ADR-0006).
      const days = await daysFrom(ctx, text);
      if (days === 'refused') return;
      if (days) return setDays(ctx, user, dialog.tripId, days.weekdays, days.onDate);
      const saved =
        dialog.kind === 'saved' ? await deps.repo.getTrip(user.id, dialog.tripId) : null;
      if (saved?.kind === 'line' && !looksLikeQuestion(text)) {
        const w = windowsOf(text);
        if (w) {
          return afterWindows(ctx, user, saved.fromStationId, saved.toStationId, w.windows, {
            replaceTripId: saved.id,
          });
        }
      }
      const minutes = looksLikeQuestion(text) ? null : parseTimeOfDay(text);
      if (minutes !== null && dialog.kind === 'saved' && saved?.kind !== 'line') {
        const trip = saved;
        if (trip) {
          return afterTime(
            ctx,
            user,
            {
              kind: 'trip',
              step: 'time',
              fromId: trip.fromStationId,
              toId: trip.toStationId,
              weekdays: trip.weekdays,
              ...(trip.onDate ? { onDate: trip.onDate } : {}),
              replaceTripId: trip.id,
            },
            minutes,
          );
        }
      }
      await deps.repo.setDialog(user.id, null);
      return toAgent(ctx, user, text);
    }

    if (dialog?.kind === 'trip') {
      if (dialog.step === 'from') {
        if (await fromStep(ctx, user, text, draftOf(dialog))) return;
        if (looksLikeQuestion(text)) {
          await deps.repo.setDialog(user.id, null);
          return toAgent(ctx, user, text, t.leftDialog);
        }
        miss(user, dialog.step, 'no station');
        return void (await ctx.reply(t.noStation(text), html));
      }
      if (dialog.step === 'to') {
        const req = parseTripRequest(
          text.replace(/^\s*(a|al|hasta|hacia|to|cap a|fins a)\s+/i, ''),
          now(),
        );
        const draft = draftOf(dialog);
        if (req.minutes !== null) draft.minutes = req.minutes;
        await draftDays(ctx, draft, req);
        if (req.windows !== null) draft.windows = req.windows === 'all' ? null : req.windows;
        if (req.line) draft.namedLines = [req.line];
        if (req.mode === 'line' || (req.windows !== null && req.minutes === null))
          draft.mode = 'line';
        await deps.repo.setDialog(user.id, { ...dialog, ...draft });
        const s = await station(ctx, req.route || text, 't');
        if (typeof s === 'object') return afterTo(ctx, user, dialog.fromId, s, draft);
        if (s === 'asked') return;
        if (looksLikeQuestion(text)) {
          await deps.repo.setDialog(user.id, null);
          return toAgent(ctx, user, text, t.leftDialog);
        }
        miss(user, dialog.step, 'no station');
        return void (await ctx.reply(t.noStation(text), html));
      }
      if (dialog.step === 'time') {
        // "el segundo", "el de las 19:29", "de lunes a miércoles el primero, jueves y viernes el segundo".
        // With the list shown, a bare "el 2" is the second train, not the 2nd of the month.
        const nth = dialog.shown ? /^\s*(?:el\s+)?([1-6])\s*$/i.exec(text) : null;
        const choices = nth
          ? [{ weekdays: null, ordinal: Number(nth[1]) }]
          : parseTrainChoices(text);
        const bareTime = choices?.length === 1 && choices[0]!.minutes !== undefined;
        // Before any list is shown, a bare time means "around then", not "that exact train".
        if (choices && !(bareTime && !dialog.shown)) {
          const picked = choices.map((c) => ({ c, train: resolveChoice(dialog, c) }));
          const missing = picked.find((p) => !p.train);
          if (!missing) {
            if (picked.length === 1) {
              return pickedTrain(ctx, user, dialog, picked[0]!.train!, picked[0]!.c.weekdays);
            }
            if (picked.some((p) => p.c.weekdays === null)) {
              miss(user, 'time', 'trains without days');
              return void (await ctx.reply(t.clarifyDays, html));
            }
            return saveTrips(
              ctx,
              user,
              dialog,
              picked.map((p) => ({ ...p.train!, weekdays: p.c.weekdays! })),
            );
          }
          if (!bareTime) {
            miss(user, 'time', 'train not found');
            const m = missing.c.minutes;
            return void (await ctx.reply(
              m !== undefined ? t.trainNotListed(formatMinutes(m)) : t.clarifyTrain,
              html,
            ));
          }
          // A bare time with no train at that minute: a new time to search around (below).
        }
        // Days alone ("de lunes a jueves", "mañana"): note them, the train comes next.
        const date = await dateIn(ctx, text);
        if (date.refused) return;
        const days = date.onDate ? null : parseWeekdays(text);
        if (days !== null) {
          const { onDate: _drop, ...weekly } = dialog;
          void _drop;
          await deps.repo.setDialog(user.id, { ...weekly, weekdays: days });
          return void (await ctx.reply(t.daysNoted(days), html));
        }
        const dated = date.onDate
          ? { weekdays: weekdayBit(serviceDateOf(date.onDate)), onDate: date.onDate }
          : null;
        const req = parseTripRequest(date.rest);
        const minutes = req.minutes ?? parseTimeOfDay(date.rest);
        if (dated && minutes === null) {
          await deps.repo.setDialog(user.id, { ...dialog, ...dated });
          return void (await ctx.reply(t.daysNoted(dated.weekdays, dated.onDate), html));
        }
        if (minutes !== null && !/\?/.test(text)) {
          const next =
            req.weekdays !== null
              ? { ...dialog, weekdays: req.weekdays }
              : dated
                ? { ...dialog, ...dated }
                : dialog;
          return afterTime(ctx, user, next, minutes);
        }
        if (looksLikeQuestion(text)) {
          await deps.repo.setDialog(user.id, null);
          return toAgent(ctx, user, text, t.leftDialog);
        }
        miss(user, 'time', dialog.shown ? 'no train' : 'no time');
        return void (await ctx.reply(dialog.shown ? t.clarifyTrain : t.badTime, html));
      }
      if (dialog.step === 'mode') {
        const to = deps.timetable().stations.get(dialog.toId);
        if (!to) return;
        const w = parseTimeWindows(text);
        if (wantsLineWatch(text) || w) {
          const draft: TripDraft = { ...draftOf(dialog), mode: 'line' };
          if (w) draft.windows = w === 'all' ? null : w;
          return afterTo(ctx, user, dialog.fromId, to, draft);
        }
        // A train number ("el 25506"): that train.
        const choice = parseTrainChoices(text);
        if (choice?.length === 1 && choice[0]!.trainNumber !== undefined) {
          const timeDialog: TimeDialog = {
            kind: 'trip',
            step: 'time',
            fromId: dialog.fromId,
            toId: dialog.toId,
            ...draftOf(dialog),
            mode: 'train',
          };
          const d = trainByNumber(
            dialog.fromId,
            dialog.toId,
            choice[0]!.trainNumber,
            dialog.weekdays,
            dialog.onDate,
          );
          if (d) return pickedTrain(ctx, user, timeDialog, asPicked(d), choice[0]!.weekdays);
        }
        const minutes = /\?/.test(text) ? null : parseTimeOfDay(text);
        if (minutes !== null) {
          return afterTo(ctx, user, dialog.fromId, to, {
            ...draftOf(dialog),
            mode: 'train',
            minutes,
          });
        }
        if (
          /\b(?:mismo|siempre|same|always|sempre|mateix|concreto|fijo|fixe?d?|un tren)\b/.test(
            normalizeText(text),
          )
        ) {
          return afterTo(ctx, user, dialog.fromId, to, { ...draftOf(dialog), mode: 'train' });
        }
        if (looksLikeQuestion(text)) {
          await deps.repo.setDialog(user.id, null);
          return toAgent(ctx, user, text, t.leftDialog);
        }
        miss(user, 'mode', 'no mode');
        return void (await ctx.reply(t.clarifyMode, html));
      }
      if (dialog.step === 'lines') {
        const all = lineScope(deps.timetable(), dialog.fromId, dialog.toId).lines;
        const lines = /\?/.test(text) ? null : linesOf(text, all);
        // Hours or days may come with the answer, or instead of it ("entre semana", "hoy"): keep them.
        const date = await dateIn(ctx, withoutLines(text));
        if (date.refused) return;
        const rest = date.rest;
        const w = /\?/.test(text) ? null : windowsOf(rest);
        const days = parseWeekdays(rest);
        const draft: TripDraft = { ...draftOf(dialog) };
        if (date.onDate) {
          draft.onDate = date.onDate;
          draft.weekdays = weekdayBit(serviceDateOf(date.onDate));
        }
        if (w) {
          draft.windows = w.windows;
          if (w.weekdays !== null) draft.weekdays = w.weekdays;
        } else if (days !== null) draft.weekdays = days;
        // Weekly days named win over a date.
        if ((w?.weekdays ?? days) !== null) delete draft.onDate;
        if (lines) return afterLineMode(ctx, user, dialog.fromId, dialog.toId, { ...draft, lines });
        if (w || days !== null || date.onDate) {
          return askLines(ctx, user, dialog.fromId, dialog.toId, draft, all, t.noted);
        }
        if (looksLikeQuestion(text)) {
          await deps.repo.setDialog(user.id, null);
          return toAgent(ctx, user, text, t.leftDialog);
        }
        miss(user, 'lines', 'no line');
        return void (await ctx.reply(t.clarifyLines(all), html));
      }
      if (dialog.step === 'window') {
        // "de 7 a 9, mañana": the date first, so "mañana" is not read as the morning.
        const date = await dateIn(ctx, text);
        if (date.refused) return;
        const w = windowsOf(date.rest);
        if (w) {
          const draft = draftOf(dialog);
          if (date.onDate) {
            draft.onDate = date.onDate;
            draft.weekdays = weekdayBit(serviceDateOf(date.onDate));
          } else if (w.weekdays !== null) {
            draft.weekdays = w.weekdays;
            delete draft.onDate;
          }
          return afterWindows(ctx, user, dialog.fromId, dialog.toId, w.windows, draft);
        }
        if (looksLikeQuestion(text)) {
          await deps.repo.setDialog(user.id, null);
          return toAgent(ctx, user, text, t.leftDialog);
        }
        miss(user, 'window', 'no hours');
        return void (await ctx.reply(t.badWindow, html));
      }
      // "hoy por la mañana", "mañana", "el 12": that day only (F30, ADR-0006); weekdays: weekly.
      if (dialog.step === 'lineDays') {
        const days = await daysFrom(ctx, text);
        if (days === 'refused') return;
        if (days !== null) {
          return saveLine(
            ctx,
            user,
            dialog.fromId,
            dialog.toId,
            dialog.windows,
            days.weekdays,
            dialog.lines,
            days.onDate,
          );
        }
        if (mentionsDays(text) && !/\?/.test(text)) {
          miss(user, 'lineDays', 'no days');
          return void (await ctx.reply(t.askLineDays, {
            ...html,
            reply_markup: daysKeyboard(dialog.selected ?? 0),
          }));
        }
      }
      if (dialog.step === 'weekdays') {
        const days = await daysFrom(ctx, text);
        if (days === 'refused') return;
        if (days !== null) return saveTrip(ctx, user, dialog, days.weekdays, days.onDate);
        if (mentionsDays(text) && !/\?/.test(text)) {
          miss(user, 'weekdays', 'no days');
          return void (await ctx.reply(t.askWeekdays, {
            ...html,
            reply_markup: daysKeyboard(dialog.selected ?? 0),
          }));
        }
      }
      // Something else: they moved on.
      await deps.repo.setDialog(user.id, null);
      return toAgent(ctx, user, text, t.leftDialog);
    }

    // No dialog. "solo martes y jueves": days for a saved trip, confirmed with a button.
    const weekdays = parseWeekdays(text);
    if (weekdays !== null) {
      const trips = await deps.repo.listTrips(user.id);
      if (trips.length) {
        const kb = new InlineKeyboard();
        for (const trip of trips) kb.text(label(trip), `wdset:${trip.id}:${weekdays}`).row();
        kb.text('No, nada', 'wdset:no:0');
        return void (await ctx.reply(t.pickTripForDays(weekdays), { ...html, reply_markup: kb }));
      }
    }
    // "guarda mi tren de Gavà a Sants a las 8": the trip dialog, already filled in.
    // "quiero darle seguimiento a la línea R4", "vigílame la R2 Sud de Gavà a Sants": the trip
    // dialog, already filled in. A question about a line ("¿cómo va la R4?") stays with the agent.
    const norm = normalizeText(text);
    const asks =
      /\?/.test(text) && !/\b(?:puedes|podrias|pots|podries|can you|could you)\b/.test(norm);
    if (!asks && (SAVE_INTENT.test(norm) || WATCH_INTENT.test(norm))) {
      const req = parseTripRequest(text);
      const route = resolveRoute(stations(), req.route, deps.network);
      if (route || req.line) return startTrip(ctx, user, text);
    }
    return toAgent(ctx, user, text);
  });

  bot.catch((err) => {
    log('bot error', { error: String(err.error), update: err.ctx.update.update_id });
  });

  return bot;
}

const SAVE_INTENT =
  /^(?:guarda|guardar|guardame|apunta|apuntame|anade|desa|desam|save|vigila|vigilame|avisame|avisam|sigue|seguir|segueix|follow|monitoriza|quiero seguir|vull seguir)\b|\bmi (?:tren|trayecto|linea) (?:es|habitual)\b/;

/** "sí", "vale, guárdalo", "perfecto gracias", "d'acord": a yes to the pending change. */
const YES =
  /^(?:(?:si|s|sip|vale|ok|okay|okey|oki|correcto|perfecto|exacto|eso es|eso|confirmo|confirmado|confirmar|guarda|guardalo|guardar|hazlo|adelante|dale|venga|claro|genial|bien|esta bien|todo bien|de acuerdo|yes|y|yep|yeah|sure|correct|right|d'acord|dacord|d acord|endavant|fet|molt be|perfecte)\s*)+(?:gracias|por favor|please|thanks|merci|grcs)?$/;

/** "toda la línea", "de principio a fin", "la linia sencera": the whole line (F25). */
const WHOLE_LINE =
  /\b(?:toda la linea|linea entera|linea completa|entera|de principio a fin|de punta a punta|todo el recorrido|tota la linia|linia sencera|whole line|entire line|end to end)\b/;

/** "las dos", "cualquiera", "both": every line on the section. */
const ANY_LINE =
  /\b(?:ambas|ambos|las dos|los dos|les dues|els dos|todas|totes|cualquiera|qualsevol|both|any|either|all of them|me da igual|da igual)\b/;

/** Asking to be kept informed, anywhere in the message (F17: "quiero darle seguimiento a…"). */
const WATCH_INTENT =
  /\b(?:seguimiento|seguiment|seguir|sigue|segueix|vigila|vigilar|vigilame|vigilam|monitoriza|monitorizar|controla|controlar|avisame|avisarme|avisam|avisa ?me|notificame|alertame|follow|track|watch|keep an eye|keep me posted)\b/;

export const BOT_COMMANDS = [
  { command: 'viaje', description: 'Guardar tu tren o seguir una línea' },
  { command: 'mis_viajes', description: 'Ver o quitar tus trayectos' },
  { command: 'feedback', description: 'Enviar una sugerencia o avisar de un fallo' },
  { command: 'ayuda', description: 'Qué puedo hacer' },
  { command: 'borrar', description: 'Borrar todos tus datos' },
];
