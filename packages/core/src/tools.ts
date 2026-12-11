/**
 * The agent's tools: pure functions over the timetable and the latest feed snapshot, with JSON
 * Schema inputs and compact JSON outputs. No LLM, database or Telegram here, so the same tools can
 * be served as-is by an MCP server (snake_case names, JSON out).
 *
 * Rule: the model never decides what is true. Every time, delay and incident in an answer comes
 * from one of these results; when the live feed is unavailable the result says so explicitly.
 */
import {
  alertAffectsTrip,
  classifyAlert,
  lineNamedOnlyAsAlternative,
  tripScope,
  type TripScope,
} from './policy.ts';
import { isDisrupted, lineScope, sectionHealth } from './line-watch.ts';
import {
  departuresOnDay,
  formatMadridTime,
  lineFamily,
  madridClock,
  nextTrains,
  serviceTimeToEpoch,
  departureGaps,
  shiftDate,
  summarizeDepartures,
  withLive,
  type Departure,
  type LiveDeparture,
} from './departures.ts';
import { weekdayBit } from './commute.ts';
import { planJourneys } from './journeys.ts';
import type { Network } from './network.ts';
import type { Alert, Snapshot } from './normalize.ts';
import type { Station, Timetable } from './static.ts';
import { findStations, stationTokens } from './stations.ts';
import { compareLines } from './static.ts';

export interface SavedTripInfo {
  /** 'train': one usual train. 'line': the section in both directions, any train. */
  kind: 'train' | 'line';
  from: string;
  to: string;
  line: string;
  trainNumber?: string;
  departure?: string;
  /** Line watches: when they travel ("07:00-09:00, 17:00-20:00" or "all day"). */
  hours?: string;
  days: string;
}

export interface ToolContext {
  timetable: Timetable;
  network: Network;
  /** Latest good snapshot, or null when the feed is down or stale. */
  snapshot: Snapshot | null;
  /** When the feed went down (epoch ms), while it is down. */
  feedDownSince: number | null;
  now: Date;
  /** The asking user's saved trips (already resolved to names). */
  myTrips: SavedTripInfo[];
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: Record<string, unknown>, ctx: ToolContext): unknown;
}

/** Thrown for bad input; the agent loop returns it to the model as an error result. */
export class ToolInputError extends Error {}

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────

type Resolved = { station: Station } | { error: string; candidates?: string[] };

/** A station id or a name. Ambiguous names return the candidates so the model can ask. */
function station(ctx: ToolContext, query: unknown, field: string): Resolved {
  if (typeof query !== 'string' || !query.trim()) throw new ToolInputError(`${field} is required`);
  const byId = ctx.timetable.stations.get(query.trim());
  if (byId) return { station: byId };
  const matches = findStations(ctx.timetable.stations.values(), query, 5, ctx.network);
  const [best, second] = matches;
  if (!best || best.score < 0.7)
    return {
      error: `no station matches "${query}"`,
      candidates: matches.map((m) => m.station.name),
    };
  if (second && second.score >= best.score)
    return {
      error: `"${query}" is ambiguous: ask which one`,
      candidates: matches.filter((m) => m.score >= best.score).map((m) => m.station.name),
    };
  return { station: best.station };
}

/**
 * A query that only names the city ("Barcelona", "BCN centre" is not one): every station whose
 * name carries the city word. "Vic → Barcelona" means "to any Barcelona station", not "which one?".
 */
function cityStations(ctx: ToolContext, query: unknown): Station[] | null {
  if (typeof query !== 'string') return null;
  const words = stationTokens(query);
  if (!words.length || !words.every((w) => ctx.network.cityWords.includes(w))) return null;
  const out = [...ctx.timetable.stations.values()].filter((s) =>
    stationTokens(s.name).some((w) => words.includes(w)),
  );
  return out.length ? out : null;
}

const WEEKDAY_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** "2026-12-07 Mon": the service day a result is for (weekend timetables differ). */
function dayLabel(at: Date): string {
  return dateLabel(madridClock(at).date);
}

/** "20261207" → "2026-12-07 Mon". */
function dateLabel(d: string): string {
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)} ${WEEKDAY_EN[Math.log2(weekdayBit(d))]}`;
}

/**
 * Today's service day and how far into it we are. Before the network's day start (04:00), today
 * is still yesterday's service: its last trains run past midnight.
 */
function serviceNow(ctx: ToolContext): { date: string; sec: number } {
  const { date, seconds } = madridClock(ctx.now);
  return seconds < ctx.network.serviceDayStartSec
    ? { date: shiftDate(date, -1), sec: seconds + 24 * 3600 }
    : { date, sec: seconds };
}

/** "2027-02-31" is not a day: never read it as 3 March or as a day without trains. */
function isCalendarDate([, y, mo, d]: RegExpExecArray): boolean {
  const at = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  return at.getUTCMonth() === Number(mo) - 1 && at.getUTCDate() === Number(d);
}

/**
 * The service day asked for ("YYYY-MM-DD", default today), checked against the loaded calendar:
 * a day the timetable does not cover is an error, never an empty list. An explicit date always
 * names that service day; only the default follows the service still running after midnight.
 */
function serviceDay(ctx: ToolContext, date: unknown): { date: string; isToday: boolean } {
  const today = serviceNow(ctx);
  let d = today.date;
  if (date !== undefined && date !== null && date !== '') {
    const m = typeof date === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim()) : null;
    if (!m || !isCalendarDate(m)) throw new ToolInputError('date must be a real YYYY-MM-DD date');
    d = `${m[1]}${m[2]}${m[3]}`;
  }
  const { firstServiceDate: first, lastServiceDate: last } = ctx.timetable;
  if (!first || !last || d < first || d > last)
    throw new ToolInputError(
      `timetable not loaded for ${dateLabel(d).slice(0, 10)}` +
        (first && last
          ? ` (it covers ${dateLabel(first).slice(0, 10)} to ${dateLabel(last).slice(0, 10)})`
          : ''),
    );
  return { date: d, isToday: d === today.date };
}

/**
 * "HH:MM" as seconds of the service day. Before the day start ("00:30") it means after midnight,
 * as does "24:30".
 */
function serviceTime(ctx: ToolContext, time: unknown, field: string): number | null {
  if (time === undefined || time === null || time === '') return null;
  const m = typeof time === 'string' ? /^(\d{1,2})[:.h](\d{2})$/.exec(time.trim()) : null;
  if (!m || Number(m[1]) > 27 || Number(m[2]) > 59)
    throw new ToolInputError(`${field} must be HH:MM`);
  const sec = Number(m[1]) * 3600 + Number(m[2]) * 60;
  return sec < ctx.network.serviceDayStartSec ? sec + 24 * 3600 : sec;
}

/** "now", or a Madrid date ("2026-12-07") and time ("07:30") given by the model. */
function when(ctx: ToolContext, date: unknown, time: unknown): Date {
  if (date === undefined && time === undefined) return ctx.now;
  const today = madridClock(ctx.now).date;
  let d = today;
  if (typeof date === 'string' && date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    if (!m || !isCalendarDate(m)) throw new ToolInputError('date must be a real YYYY-MM-DD date');
    d = `${m[1]}${m[2]}${m[3]}`;
    // A day the timetable does not cover is an error, never "no journey" (as in serviceDay).
    serviceDay(ctx, date);
  }
  let seconds = d === today ? madridClock(ctx.now).seconds : 0;
  if (typeof time === 'string' && time) {
    const m = /^(\d{1,2})[:.h](\d{2})$/.exec(time.trim());
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59)
      throw new ToolInputError('time must be HH:MM');
    seconds = Number(m[1]) * 3600 + Number(m[2]) * 60;
  }
  return new Date(serviceTimeToEpoch(d, seconds));
}

const KNOWN_LINES = new WeakMap<Timetable, Set<string>>();

/** Every line in the timetable (computed once per loaded timetable). */
function knownLines(ctx: ToolContext): Set<string> {
  let known = KNOWN_LINES.get(ctx.timetable);
  if (!known) {
    known = new Set<string>();
    for (const s of ctx.timetable.schedules.values()) known.add(s.line);
    KNOWN_LINES.set(ctx.timetable, known);
  }
  return known;
}

export function feedStatus(ctx: ToolContext): Record<string, unknown> {
  if (!ctx.snapshot)
    return {
      live_data: 'unavailable',
      since: ctx.feedDownSince ? formatMadridTime(ctx.feedDownSince) : null,
      note: 'Renfe real-time data is not available: say so; never claim trains are on time.',
    };
  const age =
    ctx.snapshot.feedTimestamp !== null
      ? Math.max(0, Math.round(ctx.now.getTime() / 1000 - ctx.snapshot.feedTimestamp))
      : null;
  return { live_data: 'ok', age_sec: age };
}

/**
 * Short codes for the model, which says them in the user's language. Never long English phrases:
 * the model copied "timetable" into Spanish answers.
 */
function liveText(d: LiveDeparture, nowMs?: number): string {
  if (d.live.kind === 'live' && d.live.cancelled) return 'cancelled';
  // Earlier today (first/last/all list the whole day): it has gone, whatever its delay was. Not
  // with the feed down: without live data we cannot know a late train has left.
  if (
    nowMs !== undefined &&
    d.live.kind !== 'feed_unavailable' &&
    d.expectedDeparture < nowMs - 60_000
  )
    return 'already left';
  switch (d.live.kind) {
    case 'live':
      return d.live.delaySec >= 60 ? `+${Math.round(d.live.delaySec / 60)} min` : 'on time';
    case 'not_started':
      return 'not started';
    case 'no_data':
      return 'no live data from Renfe';
    case 'feed_unavailable':
      return 'live data unavailable';
  }
}

/** A timetable row: what is true on any day. */
function scheduledJson(d: Departure, toName?: string) {
  return {
    line: d.trip.line,
    train: d.trip.trainNumber,
    towards: d.trip.headsign,
    departs: formatMadridTime(d.departsAt),
    ...(d.arrivesAt !== null ? { arrives: formatMadridTime(d.arrivesAt) } : {}),
    ...(toName ? { to: toName } : {}),
  };
}

/** A row with its live state. `nowMs`: say "already left" for trains that have gone. */
function departureJson(d: LiveDeparture, toName?: string, nowMs?: number) {
  const delayed = d.live.kind === 'live' && !d.live.cancelled && d.live.delaySec >= 60;
  return {
    ...scheduledJson(d, toName),
    live: liveText(d, nowMs),
    ...(delayed ? { expected_departure: formatMadridTime(d.expectedDeparture) } : {}),
    ...(delayed && d.expectedArrival !== null
      ? { expected_arrival: formatMadridTime(d.expectedArrival) }
      : {}),
  };
}

function alertJson(a: Alert, nowSec: number, maxText = Infinity) {
  const text = a.text.length > maxText ? `${a.text.slice(0, maxText - 1)}…` : a.text;
  // F41: the list used to be cut to its first 6 lines, alphabetically: an alert Renfe tags to
  // every line lost the very line asked about ("R1, R11, R13…" for an R2 notice).
  return { kind: classifyAlert(a, nowSec), lines: a.taggedAllLines ? 'all' : a.lines, text };
}

/** Alerts on the lines and stations between two stations (any line that links them). */
/**
 * The alerts on a section, or an explicit "unknown" when the feed is down: an empty list would read
 * as "no incidents" (architecture rule: never a silent fallback).
 */
function alertsField(
  ctx: ToolContext,
  fromId: string,
  toId: string | null,
  nowSec: number,
  cap?: { alerts: number; text: number },
) {
  if (!ctx.snapshot) return 'unknown: live data unavailable, incidents cannot be checked';
  return sectionAlerts(ctx, fromId, toId)
    .slice(0, cap?.alerts)
    .map((a) => alertJson(a, nowSec, cap?.text));
}

function sectionAlerts(ctx: ToolContext, fromId: string, toId: string | null): Alert[] {
  if (!ctx.snapshot) return [];
  const stations = [...ctx.timetable.stations.values()];
  const scope = toId
    ? tripScope(ctx.timetable, fromId, toId)
    : {
        lines: ctx.timetable.stations.get(fromId)?.lines ?? [],
        section: new Set([fromId]),
      };
  // No direct line (a change is needed): use every line at both ends.
  if (scope.lines.length === 0 && toId) {
    scope.lines = [
      ...new Set([
        ...(ctx.timetable.stations.get(fromId)?.lines ?? []),
        ...(ctx.timetable.stations.get(toId)?.lines ?? []),
      ]),
    ];
  }
  return [...ctx.snapshot.alerts.values()].filter((a) =>
    alertAffectsTrip(a, scope, stations, ctx.network),
  );
}

/**
 * Live check of a change: the timetable plan assumes trains are on time. With the first leg late
 * (or the second cancelled), say whether the connection still works.
 */
function connection(legs: LiveDeparture[]): { connection?: string } {
  const [first, second] = legs;
  if (!first || !second) return {};
  if (second.live.kind === 'live' && second.live.cancelled)
    return { connection: 'broken: the second train is cancelled' };
  if (first.live.kind === 'live' && first.live.cancelled)
    return { connection: 'broken: the first train is cancelled' };
  if (first.expectedArrival === null) return {};
  const slackMin = Math.floor((second.expectedDeparture - first.expectedArrival) / 60_000);
  if (slackMin < 0)
    return {
      connection: `missed with live delays (arrives ${-slackMin} min after the second train leaves)`,
    };
  if (slackMin < 3)
    return { connection: `at risk: only ${slackMin} min to change with live delays` };
  return {};
}

// ── Tools ────────────────────────────────────────────────────────────────────────────────────

const findStation: ToolDef = {
  name: 'find_station',
  description:
    'Find Rodalies stations by name (Spanish, Catalan or partial names). Returns the best matches with the lines that stop there. Use it when a station name is unclear.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Station name, e.g. "Sants", "Pl. Catalunya"' },
    },
    required: ['query'],
  },
  run(input, ctx) {
    if (typeof input.query !== 'string') throw new ToolInputError('query is required');
    const matches = findStations(ctx.timetable.stations.values(), input.query, 5, ctx.network);
    return {
      stations: matches.map((m) => ({
        id: m.station.id,
        name: m.station.name,
        lines: m.station.lines,
      })),
    };
  },
};

const PICKS = ['next', 'first', 'last', 'all'] as const;
type Pick = (typeof PICKS)[number];
/** Rows listed per pick: fixed, so the model never chooses a window (F26). */
const ROWS: Record<Pick, number> = { next: 4, first: 3, last: 3, all: 100 };

/**
 * Departures over a range of one service day. The result covers the whole range (default: now to
 * the end of service; first/last with no range: the whole day), counts every train in it, lists a
 * few rows chosen by `pick`, and summarises the range per line and direction. It always says what
 * it covered and whether trains exist outside the rows shown, so the end of a list is never
 * mistaken for the end of the day (F24, F26).
 */
const departuresTool: ToolDef = {
  name: 'departures',
  description:
    'Departures from a station on one service day, from the timetable, with live delays, cancellations and alerts for today. When a destination is requested, each row stops there: to names that stop and arrives is its scheduled arrival; towards is the train’s final destination and may be beyond it. One call answers next trains, first or last train, the latest of any line, trains between two times, how many and how often. The result says what it covers (day, times, lines) and whether there are more trains before or after the rows shown. Frequency is every_min only for equal intervals; gap_range_min gives the minimum and maximum minutes when intervals vary. Times are Europe/Madrid.',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Origin station name or id, as the user wrote it' },
      to: {
        type: 'string',
        description:
          'Only trains that stop later here (optional). A city ("Barcelona") means any of its stations',
      },
      line: {
        type: 'string',
        description: 'Only this line, e.g. "R2S"; "R2" covers R2, R2N and R2S (optional)',
      },
      date: {
        type: 'string',
        description:
          'YYYY-MM-DD service day exactly as requested (optional; omit for the service running now, including after midnight)',
      },
      after: {
        type: 'string',
        description:
          'HH:MM, start of the range (optional; default now today, start of service other days). After midnight: "00:30"',
      },
      before: {
        type: 'string',
        description: 'HH:MM, end of the range (optional; default end of service)',
      },
      pick: {
        type: 'string',
        enum: [...PICKS],
        description:
          'Which trains of the range to list. next (default): the soonest. first / last: the earliest / latest; with no after/before they cover the whole service day (first train, last train, latest of any line). all: every train in the range, earliest first (e.g. "between 22 and 23")',
      },
    },
    required: ['from'],
  },
  run(input, ctx) {
    const from = station(ctx, input.from, 'from');
    if ('error' in from) return from;
    let to: Station | null = null;
    let toIds: Set<string> | null = null;
    const city = cityStations(ctx, input.to);
    if (city) toIds = new Set(city.map((c) => c.id));
    else if (typeof input.to === 'string' && input.to.trim()) {
      const r = station(ctx, input.to, 'to');
      if ('error' in r) return r;
      to = r.station;
      toIds = new Set([to.id]);
    }

    // Never an empty list for a line that cannot be there: say why (F23).
    let lines: string[] | undefined;
    if (typeof input.line === 'string' && input.line.trim()) {
      const known = knownLines(ctx);
      const family = lineFamily(input.line, known).filter((l) => known.has(l));
      if (!family.length)
        return {
          error: `unknown line "${input.line}"`,
          lines: [...known].sort(compareLines),
        };
      lines = family.filter((l) => from.station.lines.includes(l));
      if (!lines.length)
        return {
          error: `${family.join('/')} does not stop at ${from.station.name}`,
          lines_here: from.station.lines,
        };
    }

    const pick: Pick =
      input.pick === undefined || input.pick === null ? 'next' : (input.pick as Pick);
    if (!PICKS.includes(pick)) throw new ToolInputError('pick must be next, first, last or all');
    const today = serviceNow(ctx);
    const { date, isToday } = serviceDay(ctx, input.date);
    const after = serviceTime(ctx, input.after, 'after');
    const before = serviceTime(ctx, input.before, 'before');
    if (after !== null && before !== null && after > before)
      throw new ToolInputError('after must be earlier than before');
    // "Next trains now": also trains that left up to 10 min ago, while they may still be late.
    const fromNow = isToday && after === null && (pick === 'next' || pick === 'all');
    const afterSec = after ?? (fromNow ? today.sec - (pick === 'next' ? 10 * 60 : 0) : 0);
    const beforeSec = before ?? 48 * 3600;
    // A range that starts now and ends before now ("before 08:00" asked at 09:00): say so.
    if (fromNow && before !== null && today.sec > beforeSec)
      throw new ToolInputError(
        `before is earlier than now (${formatMadridTime(ctx.now.getTime())}): pass after too, or a later before`,
      );

    const nowMs = ctx.now.getTime();
    const scheduled = departuresOnDay(
      ctx.timetable,
      from.station.id,
      toIds,
      { serviceDate: date, afterSec: 0, beforeSec: 48 * 3600 },
      lines,
    );
    // Today: live state on every row, in scheduled order (a late last train is still the last).
    const day: (Departure | LiveDeparture)[] = isToday
      ? withLive(scheduled, ctx.snapshot, ctx.now, ctx.feedDownSince)
      : scheduled;
    const inWindow = day.filter(
      (d) => d.from.departure >= afterSec && d.from.departure <= beforeSec,
    );
    const range =
      fromNow && pick === 'next'
        ? inWindow.filter((d) => (d as LiveDeparture).expectedDeparture >= nowMs - 60_000)
        : inWindow;
    const total = range.length;
    const n = ROWS[pick];
    const rows = pick === 'last' ? range.slice(-n) : range.slice(0, n);
    const moreBefore =
      day.some((d) => d.from.departure < afterSec) || range.length < inWindow.length;
    const moreAfter = day.some((d) => d.from.departure > beforeSec);

    const name = (d: Departure) =>
      d.to ? ctx.timetable.stations.get(d.to.stopId)?.name : undefined;
    const row = (d: Departure | LiveDeparture) =>
      'live' in d ? departureJson(d, name(d), nowMs) : scheduledJson(d, name(d));
    const hhmm = (sec: number) => formatMadridTime(serviceTimeToEpoch(date, sec));

    // The day's last train in scope, and whether it is cancelled: never skipped silently.
    let serviceEnds: Record<string, unknown> | undefined;
    const lastOfDay = day[day.length - 1];
    if (!moreAfter && lastOfDay) {
      const cancelled = (d: Departure | LiveDeparture) =>
        'live' in d && d.live.kind === 'live' && d.live.cancelled;
      const running = [...day].reverse().find((d) => !cancelled(d));
      serviceEnds = {
        last: formatMadridTime(lastOfDay.departsAt),
        ...(cancelled(lastOfDay)
          ? {
              last_cancelled: true,
              last_running: running ? formatMadridTime(running.departsAt) : null,
            }
          : {}),
      };
    }
    // Few or no trains left today: the first one of the next service day.
    let nextService: Record<string, unknown> | undefined;
    const nextDate = shiftDate(date, 1);
    if (
      pick === 'next' &&
      rows.length < n &&
      !moreAfter &&
      (!ctx.timetable.lastServiceDate || nextDate <= ctx.timetable.lastServiceDate)
    ) {
      const [first] = departuresOnDay(
        ctx.timetable,
        from.station.id,
        toIds,
        { serviceDate: nextDate, afterSec: 0, beforeSec: 48 * 3600 },
        lines,
      );
      if (first) nextService = { day: dateLabel(nextDate), ...scheduledJson(first, name(first)) };
    }
    // "¿El último de hoy?" asked after tonight's last train left (00:30): give the last one of
    // the new day too, or "today" is ambiguous and the model says it cannot see it.
    let nextDayLast: Record<string, unknown> | undefined;
    const lastRow = range.at(-1);
    if (
      pick === 'last' &&
      isToday &&
      lastRow &&
      lastRow.departsAt < nowMs &&
      (!ctx.timetable.lastServiceDate || nextDate <= ctx.timetable.lastServiceDate)
    ) {
      const last = departuresOnDay(
        ctx.timetable,
        from.station.id,
        toIds,
        { serviceDate: nextDate, afterSec: 0, beforeSec: 48 * 3600 },
        lines,
      ).at(-1);
      if (last) nextDayLast = { day: dateLabel(nextDate), ...scheduledJson(last, name(last)) };
    }
    const summary = summarizeDepartures(range);
    // How often, for the whole range: to a destination (any line) or in one direction. Never
    // across directions: a gap between trains going opposite ways is not a frequency (F28).
    const oneDirection = summary.groupedBy === 'direction' && summary.rows.length === 1;
    const gaps = toIds || oneDirection ? departureGaps(range) : null;
    // Per line and direction: when the rows do not show the whole range, and for any range or
    // "all" question even when they do, so "how many of each line" is never counted by hand (F28).
    const withByLine =
      total > 0 && (total > rows.length || pick === 'all' || after !== null || before !== null);
    const nowSec = nowMs / 1000;
    const wholeDay = after === null && before === null && !fromNow;
    return {
      from: from.station.name,
      ...(to ? { to: to.name } : city ? { to: `any ${input.to} station` } : {}),
      // After midnight the running service is yesterday's: say so, or the model tells the user
      // that the data 'is from Saturday' as if it were stale.
      day:
        isToday && date !== madridClock(ctx.now).date
          ? `${dateLabel(date)} (tonight's service, still running after midnight)`
          : dateLabel(date),
      covers: {
        ...(wholeDay
          ? { whole_day: true }
          : {
              after: after !== null ? hhmm(after) : fromNow ? hhmm(today.sec) : hhmm(0),
              ...(before !== null ? { before: hhmm(before) } : {}),
            }),
        lines: lines ?? 'all',
      },
      total,
      shown:
        rows.length === total
          ? `all ${total}`
          : `${pick === 'all' ? 'first' : pick} ${rows.length} of ${total}`,
      more_before: moreBefore,
      more_after: moreAfter,
      ...(serviceEnds ? { service_ends: serviceEnds } : {}),
      ...(nextService ? { next_service: nextService } : {}),
      ...(nextDayLast
        ? {
            next_day_last: nextDayLast,
            note_last:
              "Tonight's last train has already left; next_day_last is the last one of the new day.",
          }
        : {}),
      ...(isToday ? { feed: feedStatus(ctx) } : {}),
      ...(gaps && 'everyMin' in gaps ? { every_min: gaps.everyMin } : {}),
      ...(gaps && 'gapRangeMin' in gaps ? { gap_range_min: gaps.gapRangeMin } : {}),
      trains: rows.map(row),
      ...(withByLine
        ? {
            ...(summary.groupedBy === 'line' ? { by_line_grouping: 'line' } : {}),
            by_line: summary.rows.map((s) => ({
              line: s.line,
              ...(s.towards ? { towards: s.towards } : {}),
              trains: s.trains,
              first: s.first,
              last: s.last,
              ...(s.everyMin !== undefined ? { every_min: s.everyMin } : {}),
              ...(s.gapRangeMin ? { gap_range_min: s.gapRangeMin } : {}),
            })),
          }
        : {}),
      // No direct train all day, not just in the range: then a change is the way.
      ...(day.length === 0 && toIds ? { note: 'no direct train: try plan_journey' } : {}),
      ...(isToday
        ? {
            alerts: alertsField(ctx, from.station.id, to?.id ?? null, nowSec, {
              alerts: 3,
              text: 240,
            }),
          }
        : {}),
    };
  },
};

/** Old tool names, still runnable so past traces can be replayed (not offered to the model). */
const LEGACY: Record<
  string,
  (input: Record<string, unknown>) => [string, Record<string, unknown>]
> = {
  next_trains: ({ time, last, ...rest }) => {
    delete rest.limit;
    return [
      'departures',
      { ...rest, ...(time !== undefined ? { after: time } : {}), pick: last ? 'last' : 'next' },
    ];
  },
};

const planJourney: ToolDef = {
  name: 'plan_journey',
  description:
    'Ways to get from one station to another with at most one change, earliest arrival first, with live delays and alerts on the section. Use it for "how do I get to X" or when the usual train is cancelled or very late.',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Origin station name or id' },
      to: { type: 'string', description: 'Destination station name or id' },
      date: { type: 'string', description: 'YYYY-MM-DD (optional)' },
      time: { type: 'string', description: 'HH:MM, leave from this time (optional)' },
    },
    required: ['from', 'to'],
  },
  run(input, ctx) {
    const from = station(ctx, input.from, 'from');
    if ('error' in from) return from;
    // "To Barcelona": whichever of its stations comes first, never "which one?" (F2, F26).
    const city = cityStations(ctx, input.to);
    let to: Station | null = null;
    if (!city) {
      const r = station(ctx, input.to, 'to');
      if ('error' in r) return r;
      to = r.station;
    }
    const at = when(ctx, input.date, input.time);
    const journeys = planJourneys(
      ctx.timetable,
      from.station.id,
      to ? to.id : new Set(city!.map((c) => c.id)),
      at,
      { limit: 3 },
    );
    const name = (id: string) => ctx.timetable.stations.get(id)?.name ?? id;
    const nowSec = ctx.now.getTime() / 1000;
    // Nothing in the next 3 hours (at night, or a line that stopped): the first journey of the
    // next service day, so "no journey" never reads as "no train goes there" (F26).
    let nextService: Record<string, unknown> | undefined;
    if (journeys.length === 0) {
      const clock = madridClock(at);
      const sd =
        clock.seconds < ctx.network.serviceDayStartSec ? shiftDate(clock.date, -1) : clock.date;
      const nextDate = shiftDate(sd, 1);
      if (!ctx.timetable.lastServiceDate || nextDate <= ctx.timetable.lastServiceDate) {
        const [first] = planJourneys(
          ctx.timetable,
          from.station.id,
          to ? to.id : new Set(city!.map((c) => c.id)),
          new Date(serviceTimeToEpoch(nextDate, ctx.network.serviceDayStartSec)),
          { limit: 1 },
        );
        if (first)
          nextService = {
            day: dateLabel(nextDate),
            departs: formatMadridTime(first.departsAt),
            arrives: formatMadridTime(first.arrivesAt),
            ...(first.changeAt ? { change_at: name(first.changeAt) } : {}),
          };
      }
    }
    return {
      from: from.station.name,
      to: to ? to.name : `any ${input.to} station`,
      day: dayLabel(at),
      feed: feedStatus(ctx),
      journeys: journeys.map((j) => {
        const legs = withLive(j.legs, ctx.snapshot, ctx.now, ctx.feedDownSince);
        return {
          departs: formatMadridTime(j.departsAt),
          arrives: formatMadridTime(j.arrivesAt),
          minutes: Math.round((j.arrivesAt - j.departsAt) / 60_000),
          ...(j.changeAt ? { change_at: name(j.changeAt) } : {}),
          ...connection(legs),
          legs: legs.map((l) => departureJson(l, l.to ? name(l.to.stopId) : undefined)),
        };
      }),
      ...(journeys.length === 0
        ? {
            note: nextService
              ? 'No journey with at most one change in the next 3 hours. next_service is the first timetable journey found for the next service day; check the alerts.'
              : 'No journey with at most one change in the next 3 hours. Check the alerts.',
            ...(nextService ? { next_service: nextService } : {}),
            // With no route, its intermediate stations are unknown. Preserve notices for lines
            // serving the origin as context, without claiming they affect this particular trip.
            ...(ctx.snapshot
              ? {
                  origin_line_alerts: [...ctx.snapshot.alerts.values()]
                    .filter((a) =>
                      from.station.lines.some(
                        (line) =>
                          a.lines.includes(line) &&
                          (!a.taggedAllLines ||
                            new RegExp(`(^|[^A-Z0-9])${line}($|[^A-Z0-9])`).test(a.text)) &&
                          !lineNamedOnlyAsAlternative(a.text, line),
                      ),
                    )
                    .map((a) => alertJson(a, nowSec)),
                  origin_line_alerts_scope:
                    'Notices on lines serving the origin; relevance to this journey is unverified.',
                }
              : {}),
          }
        : {}),
      alerts: alertsField(ctx, from.station.id, to?.id ?? null, nowSec),
    };
  },
};

/** The alert is about one of these lines (not only naming it as the substitute to use). */
function alertOnLines(a: Alert, lines: string[]): boolean {
  return lines.some(
    (l) =>
      a.lines.includes(l) &&
      (!a.taggedAllLines || a.text.includes(l)) &&
      !lineNamedOnlyAsAlternative(a.text, l),
  );
}

const lineStatus: ToolDef = {
  name: 'line_status',
  description:
    'Current state of a line (or of all lines): live incidents and planned works from Renfe, and how many trains are running late or cancelled right now.',
  inputSchema: {
    type: 'object',
    properties: {
      line: { type: 'string', description: 'Line, e.g. "R2S", "R4". Omit for every line.' },
    },
  },
  run(input, ctx) {
    const asked = typeof input.line === 'string' && input.line ? input.line.toUpperCase() : null;
    const known = knownLines(ctx);
    // "R2" with no plain R2 in the timetable: the R2N and R2S (F23).
    const family = asked ? lineFamily(asked, known).filter((l) => known.has(l)) : [];
    if (asked && family.length === 0)
      return { error: `unknown line "${asked}"`, lines: [...known].sort(compareLines) };
    const line = family.length === 1 ? family[0]! : asked;
    if (!ctx.snapshot) return { line, feed: feedStatus(ctx) };
    const nowSec = ctx.now.getTime() / 1000;
    const alerts = [...ctx.snapshot.alerts.values()].filter(
      (a) => !asked || alertOnLines(a, family),
    );
    const trains = [...ctx.snapshot.trains.values()].filter(
      (t) => !asked || family.includes(t.line),
    );
    const late = trains.filter((t) => !t.cancelled && (t.delaySec ?? 0) >= 5 * 60);
    return {
      line,
      ...(family.length > 1 ? { lines: family } : {}),
      feed: feedStatus(ctx),
      // A cancelled train is in the feed but not running (it counts under `cancelled`).
      trains_running: trains.filter((t) => !t.cancelled).length,
      late_5min_or_more: late.length,
      cancelled: trains.filter((t) => t.cancelled).length,
      worst_delays: late
        .sort((a, b) => (b.delaySec ?? 0) - (a.delaySec ?? 0))
        .slice(0, 5)
        .map((t) => ({
          line: t.line,
          train: t.trainNumber,
          delay_min: Math.round((t.delaySec ?? 0) / 60),
        })),
      alerts: alerts.slice(0, 8).map((a) => alertJson(a, nowSec)),
    };
  },
};

/** Alerts listed per kind: the rest is counted, never dropped silently. */
const ALERTS_PER_KIND = 10;

/**
 * The incidents and planned works Renfe publishes, for a line, for a section between two stations
 * (the same relevance rule as the warnings: it touches the line and the section, or names no
 * section), or for the whole network. Split into live incidents and planned works. With the feed
 * down it says so; an empty list would read as "no incidents".
 */
const lineAlerts: ToolDef = {
  name: 'line_alerts',
  description:
    'Live incidents and planned works published by Renfe, split in two lists. Filter by line ("R2S"; "R2" covers R2, R2N and R2S), by a section (from + to, both directions: only alerts that touch the lines and stations between them, as the warnings do) or both; with no filter, the whole network. Texts are Renfe’s own, in Spanish or Catalan. When live data is unavailable the result says so and has no lists: never read that as no incidents.',
  inputSchema: {
    type: 'object',
    properties: {
      line: { type: 'string', description: 'Line, e.g. "R2S", "R4" (optional)' },
      from: {
        type: 'string',
        description: 'One end of a section, station name or id (optional; needs to)',
      },
      to: {
        type: 'string',
        description: 'The other end of the section, station name or id (optional; needs from)',
      },
    },
  },
  run(input, ctx) {
    const given = (v: unknown) => typeof v === 'string' && v.trim() !== '';
    if (given(input.from) !== given(input.to))
      throw new ToolInputError('from and to go together: pass both for a section, or neither');
    const asked = given(input.line) ? (input.line as string).trim().toUpperCase() : null;
    const known = knownLines(ctx);
    let family = asked ? lineFamily(asked, known).filter((l) => known.has(l)) : [];
    if (asked && family.length === 0)
      return { error: `unknown line "${asked}"`, lines: [...known].sort(compareLines) };

    let section: { from: Station; to: Station; scope: TripScope } | null = null;
    if (given(input.from)) {
      const from = station(ctx, input.from, 'from');
      if ('error' in from) return from;
      const to = station(ctx, input.to, 'to');
      if ('error' in to) return to;
      const scope = lineScope(ctx.timetable, from.station.id, to.station.id);
      if (scope.lines.length === 0)
        return {
          error: `no line runs directly between ${from.station.name} and ${to.station.name}: use plan_journey, or ask for each line`,
        };
      if (asked) {
        family = family.filter((l) => scope.lines.includes(l));
        if (family.length === 0)
          return {
            error: `${asked} does not run between ${from.station.name} and ${to.station.name}`,
            lines_here: scope.lines,
          };
        scope.lines = family;
      }
      section = { from: from.station, to: to.station, scope };
    }

    const out = {
      ...(asked ? { line: asked, ...(family.length > 1 ? { lines: family } : {}) } : {}),
      ...(section
        ? { from: section.from.name, to: section.to.name, lines_on_section: section.scope.lines }
        : {}),
      feed: feedStatus(ctx),
    };
    if (!ctx.snapshot) return out;

    const nowSec = ctx.now.getTime() / 1000;
    const stations = [...ctx.timetable.stations.values()];
    const matching = [...ctx.snapshot.alerts.values()].filter((a) =>
      section
        ? alertAffectsTrip(a, section.scope, stations, ctx.network)
        : !asked || alertOnLines(a, family),
    );
    const live = matching.filter((a) => classifyAlert(a, nowSec) === 'live');
    const planned = matching.filter((a) => classifyAlert(a, nowSec) === 'planned');
    const list = (alerts: Alert[]) =>
      alerts.slice(0, ALERTS_PER_KIND).map((a) => alertJson(a, nowSec));
    return {
      ...out,
      live_total: live.length,
      live: list(live),
      planned_total: planned.length,
      planned: list(planned),
    };
  },
};

const myTrips: ToolDef = {
  name: 'my_trips',
  description:
    'The user\'s saved trips: usual trains (kind "train") and followed line sections (kind "line": both directions, any train, during "hours"). For a line section it also returns its live status now: how its trains are running, incidents on it, and the next departures each way. Use it when they say "my train", "mi tren", "mi línea", "el meu tren" or ask without naming stations.',
  inputSchema: { type: 'object', properties: {} },
  run(_input, ctx) {
    if (!ctx.myTrips.length)
      return { trips: [], note: 'No saved trips. They can add one with /viaje.' };
    return {
      trips: ctx.myTrips.map((t) => (t.kind === 'line' ? withSectionStatus(t, ctx) : t)),
      // F39: without this, the model pointed users to /viaje for a trip already saved.
      note: 'These trips are already saved and watched: the user gets a card before leaving and warnings when something affects them. Never tell them to save these with /viaje.',
    };
  },
};

/** A line watch with its section's live status: the same view the warnings use. */
function withSectionStatus(t: SavedTripInfo, ctx: ToolContext) {
  const a = station(ctx, t.from, 'from');
  const b = station(ctx, t.to, 'to');
  if ('error' in a || 'error' in b) return t;
  const nowSec = ctx.now.getTime() / 1000;
  const next = (from: Station, to: Station) =>
    withLive(
      nextTrains(ctx.timetable, from.id, to.id, ctx.now, { limit: 3 }),
      ctx.snapshot,
      ctx.now,
      ctx.feedDownSince,
    ).map((d) => departureJson(d, to.name));
  const hour = withLive(
    [
      ...nextTrains(ctx.timetable, a.station.id, b.station.id, ctx.now, {
        limit: 6,
        horizonSec: 3600,
      }),
      ...nextTrains(ctx.timetable, b.station.id, a.station.id, ctx.now, {
        limit: 6,
        horizonSec: 3600,
      }),
    ],
    ctx.snapshot,
    ctx.now,
    ctx.feedDownSince,
  );
  // Only the lines the user follows ("R7" of R4/R7); older watches list every line on the section.
  const section = lineScope(ctx.timetable, a.station.id, b.station.id);
  const chosen = t.line.split('/').filter((l) => section.lines.includes(l));
  const scope = { ...section, lines: chosen.length ? chosen : section.lines };
  const health = sectionHealth(hour.filter((d) => scope.lines.includes(d.trip.line)));
  const stations = [...ctx.timetable.stations.values()];
  return {
    ...t,
    status_now: {
      feed: feedStatus(ctx),
      next_hour: ctx.snapshot
        ? {
            trains: health.trains,
            with_live_data: health.live,
            late_10min_or_more: health.late,
            cancelled: health.cancelled,
            worst_delay_min: health.worstDelayMin,
            running_badly: isDisrupted(health),
          }
        : 'unknown: live data unavailable',
      alerts: ctx.snapshot
        ? [...ctx.snapshot.alerts.values()]
            .filter((al) => alertAffectsTrip(al, scope, stations, ctx.network))
            .map((al) => alertJson(al, nowSec))
        : 'unknown: live data unavailable, incidents cannot be checked',
      [`next_to_${b.station.name}`]: next(a.station, b.station),
      [`next_to_${a.station.name}`]: next(b.station, a.station),
    },
  };
}

export const AGENT_TOOLS: ToolDef[] = [
  departuresTool,
  planJourney,
  lineStatus,
  findStation,
  myTrips,
];

/**
 * The tools an MCP server offers: the bot's read-only ones plus line_alerts. No my_trips (MCP has
 * no user or auth). The bot keeps offering AGENT_TOOLS, so its evals do not move.
 */
export const MCP_TOOLS: ToolDef[] = [
  findStation,
  departuresTool,
  planJourney,
  lineStatus,
  lineAlerts,
];

/**
 * Runs a tool by name (from `tools`, default the bot's); bad input and unknown tools come back as
 * `{ error }`, never thrown.
 */
export function runTool(
  name: string,
  input: unknown,
  ctx: ToolContext,
  tools: readonly ToolDef[] = AGENT_TOOLS,
): { result: unknown; isError: boolean } {
  let args = (input ?? {}) as Record<string, unknown>;
  const legacy = LEGACY[name];
  if (legacy) [name, args] = legacy(args);
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { result: { error: `unknown tool ${name}` }, isError: true };
  try {
    const result = tool.run(args, ctx);
    const isError = typeof result === 'object' && result !== null && 'error' in result;
    return { result, isError };
  } catch (error) {
    if (error instanceof ToolInputError) return { result: { error: error.message }, isError: true };
    throw error;
  }
}

/** Alert texts in a stored result: enough to recall what the incident was. */
const STORED_ALERT_TEXT = 80;
const STORED_ALERTS = 3;

/**
 * A tool result as kept in the chat history for the next question, under `cap` characters: the
 * timetable facts AND the live values (delays, feed, connection, line counts) as a snapshot of
 * when it ran, with alert texts shortened. Without the live values the model saw its own answer
 * quoting "+12 min" next to a result without delays and disowned it (F27); without the timetable
 * facts it did the same with times (F26). The `stored` note says the values are from then: call
 * again only for the current state.
 */
export function compactForHistory(result: unknown, storedAt: Date, cap = 1600): unknown {
  if (typeof result !== 'object' || result === null || 'error' in result) return result;
  const shorten = (v: unknown, key?: string): unknown => {
    if (Array.isArray(v))
      return (key === 'alerts' ? v.slice(0, STORED_ALERTS) : v).map((x) =>
        shorten(x, key === 'alerts' ? 'alert' : undefined),
      );
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [
          k,
          key === 'alert' && k === 'text' && typeof x === 'string' && x.length > STORED_ALERT_TEXT
            ? `${x.slice(0, STORED_ALERT_TEXT - 1)}…`
            : shorten(x, k),
        ]),
      );
    return v;
  };
  const out = shorten(result) as Record<string, unknown>;
  const at = formatMadridTime(storedAt.getTime());
  out.stored = `${at}: your earlier answer was checked with this data; live values (delays, alerts, feed) as of ${at}, trust what you said from them. Call again only for the current state`;
  // Over the cap: drop the summary first, then rows, keeping the end of a "last" list.
  let dropped = 0;
  const fromEnd = typeof out.shown !== 'string' || !out.shown.startsWith('last');
  while (JSON.stringify(out).length > cap) {
    const arrays = Object.entries(out).filter(
      (e): e is [string, unknown[]] => Array.isArray(e[1]) && e[1].length > 0,
    );
    const target =
      arrays.find(([k]) => k === 'by_line') ??
      arrays.sort((a, b) => JSON.stringify(b[1]).length - JSON.stringify(a[1]).length)[0];
    if (!target) break;
    if (fromEnd || target[0] !== 'trains') target[1].pop();
    else target[1].shift();
    dropped++;
  }
  if (dropped) out.rows_dropped = dropped;
  if (JSON.stringify(out).length <= cap) return out;
  // Still too long (no lists to shorten): keep the short fields, what the result covered and the
  // feed state it was checked with.
  return Object.fromEntries(
    Object.entries(out).filter(
      ([k, v]) =>
        typeof v !== 'object' ||
        v === null ||
        k === 'covers' ||
        k === 'service_ends' ||
        k === 'feed',
    ),
  );
}
