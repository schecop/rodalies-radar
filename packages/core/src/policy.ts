import { RODALIES, type Network } from './network.ts';
import { stationTokens } from './stations.ts';
import type { Alert } from './normalize.ts';
import type { Station, Timetable } from './static.ts';

/**
 * The warning policy: which alerts matter to a commuter's trip, and when a change is worth a
 * notification. `core` only reports numbers (delays, cancellations, alerts); this module decides,
 * per user, with defaults that can be tuned per user later.
 *
 * Principle: notify only when the commuter's next action changes. Everything else goes on the
 * silent train card, which is edited live without a notification.
 */

// ── Alerts: planned works vs live incidents ─────────────────────────────────────────────────

/** Spanish and Catalan wording of planned works and long-running service changes. */
const PLANNED_RE =
  /\b(obras?|obres|trabajos|treballs|temporalmente|temporalment|del \d{1,2} de \w+ al|a partir del?|des del|desde el)\b/i;
const LIVE_MAX_AGE_SEC = 12 * 3600;

export type AlertKind = 'planned' | 'live';

/**
 * Renfe mixes weeks-old planned works with live incidents in the same feed, with no field to
 * tell them apart. Heuristic: planned wording, or active for more than 12 h, means planned.
 * Planned works go on the card; only live incidents notify.
 */
export function classifyAlert(alert: Alert, nowSec: number): AlertKind {
  if (PLANNED_RE.test(alert.text)) return 'planned';
  if (alert.start !== null && nowSec - alert.start > LIVE_MAX_AGE_SEC) return 'planned';
  return 'live';
}

// ── Alerts: relevance to a trip ─────────────────────────────────────────────────────────────

export interface TripScope {
  /** Lines the commuter can take for this trip, e.g. ["R2S"] or ["R2", "R2N"]. */
  lines: string[];
  /** Station ids from origin to destination, inclusive, on any of those lines. */
  section: Set<string>;
}

/**
 * The lines and stations a trip uses, from every timetabled train that calls at `fromId` and later
 * at `toId` (both directions are separate trips: a return trip is its own scope).
 */
export function tripScope(timetable: Timetable, fromId: string, toId: string): TripScope {
  const lines = new Set<string>();
  const section = new Set<string>([fromId, toId]);
  for (const { schedule, index } of timetable.callsByStation.get(fromId) ?? []) {
    const end = schedule.stops.findIndex((s, i) => i > index && s.stopId === toId);
    if (end === -1) continue;
    lines.add(schedule.line);
    for (const s of schedule.stops.slice(index, end + 1)) section.add(s.stopId);
  }
  return { lines: [...lines].sort(), section };
}

/** Stations whose name appears in a text ("…entre Fabra i Puig y Montcada Bifurcació…"). */
export function stationsMentioned(
  text: string,
  stations: Iterable<Station>,
  network: Network = RODALIES,
): Set<string> {
  const haystack = ` ${stationTokens(text).join(' ')} `;
  const out = new Set<string>();
  for (const s of stations) {
    const words = stationTokens(s.name).filter((w) => !network.cityWords.includes(w));
    if (words.length === 0) continue;
    if (haystack.includes(` ${words.join(' ')} `)) out.add(s.id);
  }
  return out;
}

/** "línea R2" must not match R2S or R2N: line names are whole words. */
function textNamesLine(text: string, line: string): boolean {
  return new RegExp(`(^|[^A-Z0-9])${line}($|[^A-Z0-9])`).test(text);
}

/** "mediante los servicios de la línea R4", "utilicen la R4", "mitjançant la R4": the substitute. */
const ALTERNATIVE_LINE =
  /(?:mediante|a trav[eé]s de|utilic\w*|utiliz\w*|mitjan[cç]ant|alternativ\w* (?:por|en|con|amb|per))\s+(?:(?:los|las|els|les)\s+)?(?:(?:servicios|serveis|trenes|trens)\s+(?:de\s+)?)?(?:(?:la|las|les)\s+)?(?:(?:l[ií]neas?|l[ií]nies?)\s+)?(R\d+[NS]?)(?![A-Z0-9])/giu;

/** The text names this line only as the alternative to use, never as the one in trouble. */
export function lineNamedOnlyAsAlternative(text: string, line: string): boolean {
  const asAlternative = [...text.matchAll(ALTERNATIVE_LINE)].some(
    (m) => m[1]!.toUpperCase() === line,
  );
  return asAlternative && !textNamesLine(text.replace(ALTERNATIVE_LINE, ' '), line);
}

/** The lines a notice offers as the way round ("mediante la línea R4" → ["R4"]). */
export function alternativeLines(text: string): string[] {
  const lines = [...text.matchAll(ALTERNATIVE_LINE)].map((m) => m[1]!.toUpperCase());
  return [...new Set(lines)].filter((l) => lineNamedOnlyAsAlternative(text, l));
}

/**
 * An alert affects a trip when it touches one of the trip's lines *and* its section: stations
 * named in the text (or tagged) overlap the section, or no station is named at all.
 * Alerts tagged to every line count only when their text names the commuter's line or stations.
 */
export function alertAffectsTrip(
  alert: Alert,
  scope: TripScope,
  stations: Iterable<Station>,
  network: Network = RODALIES,
): boolean {
  // "El trayecto … se realiza mediante los servicios de la línea R4" (5 Dec 2026): for R4 riders
  // that is the way round someone else's works, not a problem on their line, even though the
  // stations named lie on their section and Renfe tags the alert to R4 (F20). Only the R4 is
  // left out: an R4/R7 watch still gets it for its R7 (F21).
  const substitutes = scope.lines.filter((l) => lineNamedOnlyAsAlternative(alert.text, l));
  if (substitutes.length > 0) {
    const rest = scope.lines.filter((l) => !substitutes.includes(l));
    if (rest.length === 0) return false;
    scope = { ...scope, lines: rest };
  }
  const named = stationsMentioned(alert.text, stations, network);
  alert.stopIds.forEach((id) => named.add(id));
  const touchesSection = [...named].some((id) => scope.section.has(id));

  if (alert.taggedAllLines) {
    return scope.lines.some((l) => textNamesLine(alert.text, l)) || touchesSection;
  }
  const onLine = scope.lines.some((l) => alert.lines.includes(l));
  if (!onLine) return alert.lines.length === 0 && touchesSection; // stop-only alert
  return named.size === 0 || touchesSection;
}

// ── Notifications for one watched train ─────────────────────────────────────────────────────

export interface WarningPolicy {
  /** First delay notification at this many minutes. */
  delayThresholdMin: number;
  /** Then only when the delay grows by this much since the last notification. */
  delayStepMin: number;
  /** "Back to normal" once the delay falls below this (hysteresis: below the threshold). */
  recoveredBelowMin: number;
  /** If Renfe has no data for the train this close to departure, say so once. */
  noDataBeforeDepartureMin: number;
}

export const DEFAULT_WARNING_POLICY: WarningPolicy = {
  delayThresholdMin: 5,
  delayStepMin: 5,
  recoveredBelowMin: 3,
  noDataBeforeDepartureMin: 15,
};

/** What has been notified for one watched departure. Persisted, so restarts never repeat. */
export interface WatchState {
  /** Delay (minutes) in the last delay notification, or null if none is standing. */
  notifiedDelayMin: number | null;
  cancelledNotified: boolean;
  noDataNotified: boolean;
  /** Live incidents notified for this trip, by alert id, with the text last notified. */
  incidents: Record<string, { version: string; text: string }>;
}

export const EMPTY_WATCH_STATE: WatchState = {
  notifiedDelayMin: null,
  cancelledNotified: false,
  noDataNotified: false,
  incidents: {},
};

export type Notification =
  | { type: 'cancelled' }
  | { type: 'restored' }
  | { type: 'delayed'; delayMin: number; previousMin: number | null }
  | { type: 'recovered'; delayMin: number }
  | { type: 'incident'; alert: Alert }
  | { type: 'incident_resolved'; alertId: string; text: string }
  | { type: 'no_data' };

export interface WatchInput {
  /**
   * The watched train's live state. 'not_started': not in the feed yet, which is normal shortly
   * before it leaves its origin. null: Renfe has no data for it, or the feed is down.
   */
  train: { delaySec: number; cancelled: boolean } | 'not_started' | null;
  /** Minutes until the scheduled departure (negative once it has left). */
  minutesToDeparture: number;
  /**
   * Live incidents affecting the trip right now (already filtered by relevance and kind).
   * null when unknown (feed down): notified incidents are kept, never reported as resolved.
   */
  incidents: Alert[] | null;
}

/**
 * Pure state machine: given what was notified before and what is true now, returns the
 * notifications to send and the new state. Call it on every poll for every watched departure.
 */
export function decideNotifications(
  state: WatchState,
  input: WatchInput,
  policy: WarningPolicy = DEFAULT_WARNING_POLICY,
): { notifications: Notification[]; state: WatchState } {
  const out: Notification[] = [];
  const next: WatchState = { ...state, incidents: { ...state.incidents } };

  if (input.train && input.train !== 'not_started') {
    if (input.train.cancelled) {
      if (!state.cancelledNotified) out.push({ type: 'cancelled' });
      next.cancelledNotified = true;
    } else {
      if (state.cancelledNotified) {
        out.push({ type: 'restored' });
        next.cancelledNotified = false;
      }
      // Renfe reports whole minutes in practice; round to be safe.
      const delayMin = Math.round(input.train.delaySec / 60);
      const last = state.notifiedDelayMin;
      if (last === null && delayMin >= policy.delayThresholdMin) {
        out.push({ type: 'delayed', delayMin, previousMin: null });
        next.notifiedDelayMin = delayMin;
      } else if (last !== null && delayMin >= last + policy.delayStepMin) {
        out.push({ type: 'delayed', delayMin, previousMin: last });
        next.notifiedDelayMin = delayMin;
      } else if (last !== null && delayMin < policy.recoveredBelowMin) {
        out.push({ type: 'recovered', delayMin });
        next.notifiedDelayMin = null;
      }
    }
    next.noDataNotified = false;
  } else if (
    input.train === null &&
    !state.noDataNotified &&
    input.minutesToDeparture <= policy.noDataBeforeDepartureMin &&
    input.minutesToDeparture > -5
  ) {
    out.push({ type: 'no_data' });
    next.noDataNotified = true;
  }

  if (input.incidents === null) return { notifications: out, state: next };
  const current = new Map(input.incidents.map((a) => [a.id, a]));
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
  return { notifications: out, state: next };
}
