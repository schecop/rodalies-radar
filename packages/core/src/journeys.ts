import { nextTrains, serviceTimeToEpoch, type Departure } from './departures.ts';
import type { Timetable } from './static.ts';

/**
 * Journeys with at most one change, earliest arrival first. Enough for Rodalies: almost every
 * pair of stations is one train or one change at a Barcelona hub (Sants, Passeig de Gràcia,
 * Clot, Plaça de Catalunya…). Deterministic: the agent presents these, it does not invent routes.
 */

export interface Journey {
  legs: Departure[];
  departsAt: number;
  arrivesAt: number;
  /** Station id where the change happens, if any. */
  changeAt: string | null;
}

export interface JourneyOptions {
  limit?: number;
  /** Minimum time to change trains, seconds. */
  minChangeSec?: number;
  horizonSec?: number;
}

/**
 * `toId`: one station, or a set meaning whichever of them comes first ("to Barcelona": any of its
 * stations), searched in one pass.
 */
export function planJourneys(
  timetable: Timetable,
  fromId: string,
  toId: string | ReadonlySet<string>,
  now: Date,
  { limit = 3, minChangeSec = 4 * 60, horizonSec = 3 * 3600 }: JourneyOptions = {},
): Journey[] {
  const journeys: Journey[] = [];
  const isTo =
    typeof toId === 'string' ? (id: string) => id === toId : (id: string) => toId.has(id);

  for (const d of nextTrains(timetable, fromId, toId, now, { limit: 50, horizonSec })) {
    journeys.push({ legs: [d], departsAt: d.departsAt, arrivesAt: d.arrivesAt!, changeAt: null });
  }

  // One change: ride any train from A to an intermediate station X, then any train X → B.
  const firstLegs = nextTrains(timetable, fromId, null, now, { limit: 200, horizonSec });
  const bestPerTrip = new Map<string, Journey>();
  for (const first of firstLegs) {
    const trip = first.trip;
    const startIndex = trip.stops.indexOf(first.from);
    for (const stop of trip.stops.slice(startIndex + 1)) {
      if (isTo(stop.stopId)) break; // direct, already counted
      const arriveX = serviceTimeToEpoch(trip.serviceDate, stop.arrival);
      const [second] = nextTrains(
        timetable,
        stop.stopId,
        toId,
        new Date(arriveX + minChangeSec * 1000),
        {
          limit: 1,
          horizonSec: 90 * 60,
        },
      );
      if (!second || second.trip.tripId === trip.tripId) continue;
      const journey: Journey = {
        legs: [{ ...first, to: stop, arrivesAt: arriveX }, second],
        departsAt: first.departsAt,
        arrivesAt: second.arrivesAt!,
        changeAt: stop.stopId,
      };
      const best = bestPerTrip.get(trip.tripId);
      if (!best || journey.arrivesAt < best.arrivesAt) bestPerTrip.set(trip.tripId, journey);
    }
  }
  journeys.push(...bestPerTrip.values());

  return keepUseful(journeys, limit);
}

/** Only journeys nobody beats: a later departure must arrive earlier to be worth listing. */
function keepUseful(journeys: Journey[], limit: number): Journey[] {
  journeys.sort((a, b) => a.arrivesAt - b.arrivesAt || b.departsAt - a.departsAt);
  const useful: Journey[] = [];
  for (const j of journeys) {
    if (useful.some((u) => u.departsAt >= j.departsAt && u.arrivesAt <= j.arrivesAt)) continue;
    useful.push(j);
  }
  return useful.sort((a, b) => a.departsAt - b.departsAt).slice(0, limit);
}
