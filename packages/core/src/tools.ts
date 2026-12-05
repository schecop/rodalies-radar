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
} from './policy.ts';
import { isDisrupted, lineScope, sectionHealth } from './line-watch.ts';
import {
  formatMadridTime,
  lineFamily,
  madridClock,
  nextTrains,
  serviceTimeToEpoch,
  withLive,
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
  const d = madridClock(at).date;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)} ${WEEKDAY_EN[Math.log2(weekdayBit(d))]}`;
}

/** "now", or a Madrid date ("2026-12-07") and time ("07:30") given by the model. */
function when(ctx: ToolContext, date: unknown, time: unknown): Date {
  if (date === undefined && time === undefined) return ctx.now;
  const today = madridClock(ctx.now).date;
  let d = today;
  if (typeof date === 'string' && date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    if (!m) throw new ToolInputError('date must be YYYY-MM-DD');
    d = `${m[1]}${m[2]}${m[3]}`;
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

/** Every line in the timetable. */
function knownLines(ctx: ToolContext): Set<string> {
  const known = new Set<string>();
  for (const s of ctx.timetable.schedules.values()) known.add(s.line);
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

function liveText(d: LiveDeparture): string {
  switch (d.live.kind) {
    case 'live':
      if (d.live.cancelled) return 'cancelled';
      return d.live.delaySec >= 60 ? `+${Math.round(d.live.delaySec / 60)} min` : 'on time';
    case 'not_started':
      return 'not started yet (timetable only)';
    case 'no_data':
      return 'no live data from Renfe';
    case 'feed_unavailable':
      return 'live data unavailable';
  }
}

function departureJson(d: LiveDeparture, toName?: string) {
  const delayed = d.live.kind === 'live' && d.live.delaySec >= 60;
  return {
    line: d.trip.line,
    train: d.trip.trainNumber,
    towards: d.trip.headsign,
    departs: formatMadridTime(d.departsAt),
    ...(d.arrivesAt !== null ? { arrives: formatMadridTime(d.arrivesAt) } : {}),
    ...(toName ? { to: toName } : {}),
    live: liveText(d),
    ...(delayed ? { expected_departure: formatMadridTime(d.expectedDeparture) } : {}),
    ...(delayed && d.expectedArrival !== null
      ? { expected_arrival: formatMadridTime(d.expectedArrival) }
      : {}),
  };
}

function alertJson(a: Alert, nowSec: number) {
  return { kind: classifyAlert(a, nowSec), lines: a.lines.slice(0, 6), text: a.text };
}

/** Alerts on the lines and stations between two stations (any line that links them). */
/**
 * The alerts on a section, or an explicit "unknown" when the feed is down: an empty list would read
 * as "no incidents" (architecture rule: never a silent fallback).
 */
function alertsField(ctx: ToolContext, fromId: string, toId: string | null, nowSec: number) {
  if (!ctx.snapshot) return 'unknown: live data unavailable, incidents cannot be checked';
  return sectionAlerts(ctx, fromId, toId).map((a) => alertJson(a, nowSec));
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

const limitOf = (v: unknown, def: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(1, Math.min(max, Math.floor(v))) : def;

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

const nextTrainsTool: ToolDef = {
  name: 'next_trains',
  description:
    'Next departures from a station (optionally only those that stop later at a destination), with live delays and cancellations from Renfe, plus alerts on that section. Default: from now. Times are Europe/Madrid.',
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Origin station name or id' },
      to: {
        type: 'string',
        description:
          'Destination station name or id, or a city ("Barcelona") for any of its stations (optional)',
      },
      line: {
        type: 'string',
        description: 'Only this line, e.g. "R2S"; "R2" covers R2, R2N and R2S (optional)',
      },
      last: {
        type: 'boolean',
        description:
          'The LAST departures of that service day instead of the next ones: use it for "último tren", "l’últim tren", "last train" (optional)',
      },
      date: { type: 'string', description: 'YYYY-MM-DD, for another day (optional)' },
      time: { type: 'string', description: 'HH:MM, departures from this time (optional)' },
      limit: { type: 'integer', description: 'How many, default 4, max 8' },
    },
    required: ['from'],
  },
  run(input, ctx) {
    const from = station(ctx, input.from, 'from');
    if ('error' in from) return from;
    let to: Station | null = null;
    const city = cityStations(ctx, input.to);
    if (!city && input.to !== undefined && input.to !== null && input.to !== '') {
      const r = station(ctx, input.to, 'to');
      if ('error' in r) return r;
      to = r.station;
    }
    const at = when(ctx, input.date, input.time);
    const isNow = input.date === undefined && input.time === undefined;
    const known = knownLines(ctx);
    const family =
      typeof input.line === 'string' && input.line ? lineFamily(input.line, known) : undefined;
    const served = family?.filter((l) => known.has(l));
    const line = family && (served?.length ? served : family);
    const last = input.last === true;
    const limit = limitOf(input.limit, last ? 3 : 4, 8);
    // The last trains of a day: everything left on that service day (its trips run past
    // midnight, "24:30:00"), keeping the end of the list, not its start (F24).
    const serviceDay = madridClock(at).date;
    const dayEnd = serviceTimeToEpoch(serviceDay, 30 * 3600);
    let scheduled = nextTrains(ctx.timetable, from.station.id, to?.id ?? null, at, {
      limit: city || last ? 500 : limit,
      // From now, also show trains that left a few minutes ago: they may be running late.
      lookBackSec: isNow && !last ? 10 * 60 : 0,
      ...(last ? { horizonSec: Math.max(0, (dayEnd - at.getTime()) / 1000) } : {}),
      ...(line ? { line } : {}),
    });
    if (last) scheduled = scheduled.filter((d) => d.trip.serviceDate === serviceDay);
    if (city) {
      // To the city: trains that reach any of its stations; arrival at the first one.
      const ids = new Set(city.map((c) => c.id));
      scheduled = scheduled
        .flatMap((d) => {
          const i = d.trip.stops.indexOf(d.from);
          const stop = d.trip.stops.slice(i + 1).find((st) => ids.has(st.stopId));
          return stop
            ? [{ ...d, to: stop, arrivesAt: serviceTimeToEpoch(d.trip.serviceDate, stop.arrival) }]
            : [];
        })
        .slice(0, last ? undefined : limit);
    }
    if (last) scheduled = scheduled.slice(-limit);
    const departures = withLive(scheduled, ctx.snapshot, ctx.now, ctx.feedDownSince).filter(
      (d) => !isNow || d.expectedDeparture >= ctx.now.getTime() - 60_000,
    );
    const nowSec = ctx.now.getTime() / 1000;
    return {
      from: from.station.name,
      ...(to ? { to: to.name } : city ? { to: `any ${input.to} station` } : {}),
      day: dayLabel(at),
      ...(line && line.length > 1 ? { lines: line } : {}),
      ...(last && departures.length
        ? {
            note_last:
              'These are the last departures of the service day: the final one is the last train.',
          }
        : {}),
      feed: feedStatus(ctx),
      trains: departures.map((d) =>
        departureJson(d, city && d.to ? ctx.timetable.stations.get(d.to.stopId)?.name : undefined),
      ),
      ...(departures.length === 0
        ? {
            note: to
              ? 'No direct train in the next 3 hours: try plan_journey (one change), and check the alerts (works may replace trains with buses, which are not in the timetable).'
              : 'No departures in the next 3 hours.',
          }
        : {}),
      alerts: alertsField(ctx, from.station.id, to?.id ?? null, nowSec),
    };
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
    if (cityStations(ctx, input.to))
      return {
        error: `"${input.to}" has many stations: ask which one, or use next_trains with to="${input.to}" for trains reaching any of them`,
        candidates: [
          'Barcelona-Sants',
          'Barcelona-Passeig de Gràcia',
          'Barcelona Plaça de Catalunya',
          'Barcelona El Clot',
        ],
      };
    const to = station(ctx, input.to, 'to');
    if ('error' in to) return to;
    const at = when(ctx, input.date, input.time);
    const journeys = planJourneys(ctx.timetable, from.station.id, to.station.id, at, { limit: 3 });
    const name = (id: string) => ctx.timetable.stations.get(id)?.name ?? id;
    const nowSec = ctx.now.getTime() / 1000;
    return {
      from: from.station.name,
      to: to.station.name,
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
        ? { note: 'No journey with at most one change in the next 3 hours. Check the alerts.' }
        : {}),
      alerts: alertsField(ctx, from.station.id, to.station.id, nowSec),
    };
  },
};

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
      (a) =>
        !asked ||
        family.some(
          (l) =>
            a.lines.includes(l) &&
            (!a.taggedAllLines || a.text.includes(l)) &&
            !lineNamedOnlyAsAlternative(a.text, l),
        ),
    );
    const trains = [...ctx.snapshot.trains.values()].filter(
      (t) => !asked || family.includes(t.line),
    );
    const late = trains.filter((t) => !t.cancelled && (t.delaySec ?? 0) >= 5 * 60);
    return {
      line,
      ...(family.length > 1 ? { lines: family } : {}),
      feed: feedStatus(ctx),
      trains_running: trains.length,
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

const myTrips: ToolDef = {
  name: 'my_trips',
  description:
    'The user\'s saved trips: usual trains (kind "train") and followed line sections (kind "line": both directions, any train, during "hours"). For a line section it also returns its live status now: how its trains are running, incidents on it, and the next departures each way. Use it when they say "my train", "mi tren", "mi línea", "el meu tren" or ask without naming stations.',
  inputSchema: { type: 'object', properties: {} },
  run(_input, ctx) {
    if (!ctx.myTrips.length)
      return { trips: [], note: 'No saved trips. They can add one with /viaje.' };
    return { trips: ctx.myTrips.map((t) => (t.kind === 'line' ? withSectionStatus(t, ctx) : t)) };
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
  nextTrainsTool,
  planJourney,
  lineStatus,
  findStation,
  myTrips,
];

/** Runs a tool by name; bad input and unknown tools come back as `{ error }`, never thrown. */
export function runTool(
  name: string,
  input: unknown,
  ctx: ToolContext,
): { result: unknown; isError: boolean } {
  const tool = AGENT_TOOLS.find((t) => t.name === name);
  if (!tool) return { result: { error: `unknown tool ${name}` }, isError: true };
  try {
    const result = tool.run((input ?? {}) as Record<string, unknown>, ctx);
    const isError = typeof result === 'object' && result !== null && 'error' in result;
    return { result, isError };
  } catch (error) {
    if (error instanceof ToolInputError) return { result: { error: error.message }, isError: true };
    throw error;
  }
}
