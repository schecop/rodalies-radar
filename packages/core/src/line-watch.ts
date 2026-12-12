/**
 * Line watches: a commuter who rides a section of a line every day but not always on the same
 * train ("Calafell ↔ Passeig de Gràcia, mornings and evenings, Monday to Friday"). There is no
 * train to follow, so the watch is about the section: live incidents on it, how its trains are
 * running right now, and whether Renfe's feed is up. Pure logic: the server's watcher feeds it.
 *
 * Same principle as the train watch: notify only when the commuter's plan may change, once per
 * change, and never present "no data" as "no incidents".
 */
import { runsOn } from './commute.ts';
import {
  lineFamily,
  madridClock,
  serviceTimeToEpoch,
  shiftDate,
  type LiveDeparture,
} from './departures.ts';
import type { Alert } from './normalize.ts';
import type { TimeWindow } from './phrases.ts';
import { tripScope, type TripScope } from './policy.ts';
import type { Timetable } from './static.ts';

/**
 * A variant label below this share of its base line's trips is a leftover of a relabel, not a
 * line: Renfe's 11 Dec 2026 file runs 2 R2S trips and 91 R2N ones against 8199 R2 (F42), while a
 * variant that still is the line runs thousands.
 */
const STRAY_VARIANT_SHARE = 0.1;

/**
 * A letter variant ("R2S", "R2N") whose trains Renfe now runs under its base label (R2): gone from
 * the timetable (F37) or left on a stray minority of trains (F42).
 */
export function isRelabelledVariant(timetable: Timetable, line: string): boolean {
  const wanted = line.trim().toUpperCase().replace(/\s+/g, '');
  if (!/\d[A-Z]$/.test(wanted)) return false;
  const base = wanted.slice(0, -1);
  let own = 0;
  let baseTrips = 0;
  for (const s of timetable.schedules.values())
    if (s.line === wanted) own += s.dates.size;
    else if (s.line === base) baseTrips += s.dates.size;
  return baseTrips > 0 && own < baseTrips * STRAY_VARIANT_SHARE;
}

/**
 * The two ends of a whole line ("toda la R2S, de principio a fin"), as its longest run in the
 * timetable: a line watch over every station of it (F25). Null for a line with no trips, and for
 * a relabelled variant, so the bot asks for the section.
 */
export function lineEnds(
  timetable: Timetable,
  line: string,
): { line: string; aId: string; bId: string } | null {
  const known = new Set<string>();
  for (const s of timetable.schedules.values()) known.add(s.line);
  const [wanted, ...rest] = lineFamily(line, known);
  // A relabelled variant ("R2S", now R2, F38) has no whole line of its own: the base's longest
  // run may be the other branch, and the few trains Renfe still labels R2S or R2N run elsewhere
  // (Reus → Sant Vicenç, Portbou → Granollers, F42), so their ends are not the stretch riders
  // mean. Which part of the R2 was the Sud is not in the timetable: null.
  const family = new Set(
    isRelabelledVariant(timetable, wanted!)
      ? []
      : known.has(wanted!)
        ? [wanted]
        : /\d[A-Z]$/.test(wanted!)
          ? []
          : rest,
  );
  let best: { line: string; stops: { stopId: string }[] } | null = null;
  for (const s of timetable.schedules.values())
    if (family.has(s.line) && (!best || s.stops.length > best.stops.length)) best = s;
  if (!best || best.stops.length < 2) return null;
  return { line: best.line, aId: best.stops[0]!.stopId, bId: best.stops.at(-1)!.stopId };
}

/** Both directions of a section: lines that run it either way, and every station in between. */
export function lineScope(timetable: Timetable, aId: string, bId: string): TripScope {
  const there = tripScope(timetable, aId, bId);
  const back = tripScope(timetable, bId, aId);
  return {
    lines: [...new Set([...there.lines, ...back.lines])].sort(),
    section: new Set([...there.section, ...back.section]),
  };
}

/** Service hours when a watch has no windows ("todo el día"): 05:00 to 00:30. */
export const ALL_DAY_WINDOW: TimeWindow = { start: 5 * 60, end: 24 * 60 + 30 };

export interface ActiveLineWindow {
  /** Service date ("YYYYMMDD") the window belongs to. */
  date: string;
  /** Index in the watch's windows (0 when all day), part of the stored state's key. */
  index: number;
  window: TimeWindow;
  /** Epoch ms when watching starts (window start minus the lead) and ends. */
  startsAt: number;
  endsAt: number;
}

/**
 * The window of a line watch that is active at `now`, if any. Watching starts `leadMin` before the
 * window, so an incident is known before the commuter leaves home.
 */
export function activeLineWindow(
  watch: { weekdays: number; onDate?: string | null; windows: TimeWindow[] | null },
  now: Date,
  leadMin = 30,
): ActiveLineWindow | null {
  const windows = watch.windows?.length ? watch.windows : [ALL_DAY_WINDOW];
  const today = madridClock(now).date;
  const t = now.getTime();
  for (const date of [today, shiftDate(today, -1)]) {
    if (!runsOn(watch, date)) continue;
    for (const [index, window] of windows.entries()) {
      const startsAt = serviceTimeToEpoch(date, (window.start - leadMin) * 60);
      const endsAt = serviceTimeToEpoch(date, window.end * 60);
      if (t >= startsAt && t <= endsAt) return { date, index, window, startsAt, endsAt };
    }
  }
  return null;
}

// ── How the section's trains are running ───────────────────────────────────────────────────

export interface SectionHealth {
  /** Departures considered (both directions, the next hour). */
  trains: number;
  /** Of those, with live data from Renfe. */
  live: number;
  /** Running at least `lateMin` late. */
  late: number;
  cancelled: number;
  worstDelayMin: number;
}

export function sectionHealth(departures: LiveDeparture[], lateMin = 10): SectionHealth {
  let live = 0;
  let late = 0;
  let cancelled = 0;
  let worst = 0;
  for (const d of departures) {
    if (d.live.kind !== 'live') continue;
    live++;
    if (d.live.cancelled) {
      cancelled++;
      continue;
    }
    const min = Math.round(d.live.delaySec / 60);
    worst = Math.max(worst, min);
    if (min >= lateMin) late++;
  }
  return { trains: departures.length, live, late, cancelled, worstDelayMin: worst };
}

/**
 * "The section is running badly": two or more cancellations, or at least two trains (and at least
 * half of those with live data) running 10+ minutes late. Over once nothing is cancelled and at
 * most one train is late (hysteresis, so it does not flap).
 */
export function isDisrupted(h: SectionHealth): boolean {
  return h.cancelled >= 2 || (h.late >= 2 && h.late * 2 >= h.live);
}
function disruptionOver(h: SectionHealth): boolean {
  return h.cancelled === 0 && h.late <= 1;
}

// ── Notifications ──────────────────────────────────────────────────────────────────────────

export interface LineWatchState {
  incidents: Record<string, { version: string; text: string }>;
  disrupted: boolean;
  feedDownNotified: boolean;
}

export const EMPTY_LINE_WATCH_STATE: LineWatchState = {
  incidents: {},
  disrupted: false,
  feedDownNotified: false,
};

export type LineNotification =
  | { type: 'incident'; alert: Alert }
  | { type: 'incident_resolved'; alertId: string; text: string }
  | { type: 'disrupted'; health: SectionHealth }
  | { type: 'disruption_over'; health: SectionHealth }
  | { type: 'feed_down'; since: number }
  | { type: 'feed_back' };

export interface LineWatchInput {
  /** Live incidents on the section (already filtered); null when the feed is down. */
  incidents: Alert[] | null;
  /** Null when the feed is down. */
  health: SectionHealth | null;
  /** Epoch ms when the feed went down, while it is down. */
  feedDownSince: number | null;
  now: number;
}

/** Pure state machine for one line watch window: what to send now, and the new state. */
export function decideLineNotifications(
  state: LineWatchState,
  input: LineWatchInput,
): { notifications: LineNotification[]; state: LineWatchState } {
  const out: LineNotification[] = [];
  const next: LineWatchState = { ...state, incidents: { ...state.incidents } };

  if (input.feedDownSince !== null) {
    if (!state.feedDownNotified) {
      out.push({ type: 'feed_down', since: input.feedDownSince });
      next.feedDownNotified = true;
    }
    // Nothing else is known: keep incidents and disruption as they were, never "resolved".
    return { notifications: out, state: next };
  }
  if (state.feedDownNotified) {
    out.push({ type: 'feed_back' });
    next.feedDownNotified = false;
  }

  if (input.incidents) {
    const current = new Set(input.incidents.map((a) => a.id));
    for (const alert of input.incidents) {
      if (!(alert.id in state.incidents)) out.push({ type: 'incident', alert });
      next.incidents[alert.id] = { version: alert.version, text: alert.text };
    }
    for (const [id, notified] of Object.entries(state.incidents)) {
      if (!current.has(id)) {
        out.push({ type: 'incident_resolved', alertId: id, text: notified.text });
        delete next.incidents[id];
      }
    }
  }

  if (input.health) {
    if (!state.disrupted && isDisrupted(input.health)) {
      out.push({ type: 'disrupted', health: input.health });
      next.disrupted = true;
    } else if (state.disrupted && disruptionOver(input.health)) {
      out.push({ type: 'disruption_over', health: input.health });
      next.disrupted = false;
    }
  }
  return { notifications: out, state: next };
}
