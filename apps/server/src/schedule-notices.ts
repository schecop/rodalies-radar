/**
 * Advance notice of timetable changes: after the nightly refresh, tell each user whose usual train
 * changes on one of their days ("from Monday your 07:32 leaves at 07:40", "on the 9th it does not
 * run Castelldefels → Sants; the nearest is the 08:02"). The next independent download must
 * confirm the change before a notice is sent.
 *
 * Templates only, no LLM. One message per trip and change, deduped through the notifications log
 * (a restart or a re-run of the same refresh never repeats it).
 */
import {
  changeForTrip,
  formatMadridTime,
  formatMinutes,
  lineFamily,
  madridClock,
  runsOn,
  usualTrainOn,
  type ScheduleChange,
  type Timetable,
} from '@rodalies-radar/core';
import { esc } from './bot/texts.ts';
import type { Repo } from './repo.ts';
import type { Sender } from './watcher.ts';

export interface ScheduleNoticeDeps {
  repo: Repo;
  sender: Sender;
  quiet?: boolean;
  log?: (message: string, extra?: Record<string, unknown>) => void;
  now?: () => Date;
  /** Time of this particular download; retries must reuse it. */
  readAt?: Date;
}

const WEEKDAY = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTH = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** "lun 7 dic, mar 8 dic y 3 días más". */
export function formatDates(dates: string[], max = 4): string {
  const one = (d: string) => {
    const date = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T12:00:00Z`);
    return `${WEEKDAY[date.getUTCDay()]} ${date.getUTCDate()} ${MONTH[date.getUTCMonth()]}`;
  };
  const shown = dates.slice(0, max).map(one);
  const rest = dates.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} y ${rest} día${rest > 1 ? 's' : ''} más`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} y ${shown.at(-1)}` : shown[0]!;
}

/**
 * The change is about the saved train: same number, and its line or the label Renfe moved it to
 * (a trip saved as R2S whose train is now published as R2, F37). Without this, a real change to a
 * relabelled train never reaches its riders.
 */
function isSavedTrain(
  trip: { line: string; trainNumber: string },
  line: string,
  trainNumber: string,
  timetable: Timetable,
): boolean {
  if (trip.trainNumber !== trainNumber) return false;
  if (trip.line === line) return true;
  const lines = new Set<string>();
  for (const s of timetable.schedules.values()) lines.add(s.line);
  return lineFamily(trip.line, lines).includes(line);
}

const shift = (sec: number) => {
  const min = Math.round(sec / 60);
  return min > 0 ? `${min} min más tarde` : `${-min} min antes`;
};

export async function notifyScheduleChanges(
  changes: ScheduleChange[],
  timetable: Timetable,
  deps: ScheduleNoticeDeps,
): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const readAt = deps.readAt ?? now();
  const today = madridClock(now()).date;
  const name = (id: string) => esc(timetable.stations.get(id)?.name ?? id);
  const trips = await deps.repo.activeTrips();
  const byId = new Map(trips.map((trip) => [trip.id, trip]));
  let sent = 0;

  // Pending changes came from an earlier download. Only a later download of the timetable can
  // confirm them; a restart or reprocessing the same read cannot do so.
  for (const pending of await deps.repo.pendingScheduleNotices()) {
    if (pending.detectedAt.getTime() >= readAt.getTime()) continue;
    const trip = byId.get(pending.tripId);
    const p = pending.payload;
    const dates = p.dates.filter((date) => date >= today && trip && runsOn(trip, date));
    const matches =
      trip &&
      isSavedTrain(trip, p.line, p.trainNumber, timetable) &&
      trip.fromStationId === p.fromStationId &&
      trip.toStationId === p.toStationId &&
      trip.departureMin === p.departureMin &&
      dates.length > 0 &&
      dates.every((date) => {
        const current = [...timetable.schedules.values()].find(
          (s) => s.line === p.line && s.trainNumber === p.trainNumber && s.dates.has(date),
        );
        if ((current?.id ?? null) !== p.afterId) return false;
        // Still their train on their section under another line label (R2S → R2, F37): the
        // train did not stop serving them, whatever the per-line comparison said.
        return !(
          p.effect.kind === 'no_longer_serves' &&
          usualTrainOn(timetable, trip, date)?.match === 'usual'
        );
      });
    if (!matches || !trip) {
      await deps.repo.deletePendingScheduleNotice(pending.tripId, pending.changeKey);
      continue;
    }
    if (await deps.repo.notificationSent(trip.id, pending.changeKey)) {
      await deps.repo.deletePendingScheduleNotice(trip.id, pending.changeKey);
      continue;
    }
    const mine = `tu ${esc(trip.line)} ${esc(trip.trainNumber)} de las ${formatMinutes(trip.departureMin)} (${name(trip.fromStationId)} → ${name(trip.toStationId)})`;
    let text: string;
    if (p.effect.kind === 'no_longer_serves') {
      const sub = usualTrainOn(timetable, trip, dates[0]!);
      // Never promise a train to watch that the timetable does not have (works with a bus, F38).
      const alt = !sub
        ? ' El horario no tiene ningún tren que haga tu trayecto cerca de esa hora; si Renfe pone autobús, no sale en el horario.'
        : `${sub.match === 'nearest' ? ` El más cercano ese día: ${esc(sub.departure.trip.line)} de las ${formatMadridTime(sub.departure.departsAt)}.` : ''} Ese día vigilaré el tren más cercano.`;
      text = `📅 <b>Cambio de horario de Renfe:</b> ${mine} no hará tu trayecto el ${formatDates(dates)}.${alt}`;
    } else {
      const newTime = formatMinutes(
        Math.round((trip.departureMin * 60 + p.effect.departureShiftSec) / 60),
      );
      text = `📅 <b>Cambio de horario de Renfe:</b> ${mine} saldrá a las <b>${newTime}</b> (${shift(p.effect.departureShiftSec)}) el ${formatDates(dates)}.`;
    }
    text += '\n<i>Según el horario publicado; puede volver a cambiar.</i>';
    await deps.sender.send(trip.telegramId, text, { silent: deps.quiet ?? false });
    await deps.repo.logNotification({
      userId: trip.userId,
      tripId: trip.id,
      type: 'schedule_change',
      alertId: pending.changeKey,
      trainNumber: trip.trainNumber,
      detectedAt: pending.detectedAt,
      sentAt: now(),
    });
    await deps.repo.deletePendingScheduleNotice(trip.id, pending.changeKey);
    deps.log?.('schedule change notified', { pseudonym: trip.pseudonym, kind: p.effect.kind });
    sent++;
  }

  await queueScheduleChanges(changes, timetable, deps.repo, readAt);
  return sent;
}

/** Persist candidates before replacing the timetable file, so a crash cannot lose the first read. */
export async function queueScheduleChanges(
  changes: ScheduleChange[],
  timetable: Timetable,
  repo: Repo,
  readAt: Date,
) {
  const today = madridClock(readAt).date;
  for (const trip of await repo.activeTrips()) {
    for (const change of changes) {
      if (!isSavedTrain(trip, change.line, change.trainNumber, timetable)) continue;
      const dates = change.dates.filter((date) => date >= today && runsOn(trip, date));
      if (!dates.length) continue;
      const effect = changeForTrip(change, trip.fromStationId, trip.toStationId);
      if (effect.kind === 'unaffected' || effect.kind === 'new_option') continue;
      // Express a shift against the user's saved train, not an intermediate timetable that may
      // itself have been an unconfirmed transient change.
      const afterDeparture = change.after?.stops.find(
        (stop) => stop.stopId === trip.fromStationId,
      )?.departure;
      const confirmedEffect =
        effect.kind === 'time_changed' && afterDeparture !== undefined
          ? { ...effect, departureShiftSec: afterDeparture - trip.departureMin * 60 }
          : effect;
      if (confirmedEffect.kind === 'time_changed' && confirmedEffect.departureShiftSec === 0)
        continue;
      const key = `schedule:${change.before?.id ?? '-'}>${change.after?.id ?? '-'}`;
      if (await repo.notificationSent(trip.id, key)) continue;
      await repo.addPendingScheduleNotice({
        tripId: trip.id,
        changeKey: key,
        payload: {
          line: change.line,
          trainNumber: change.trainNumber,
          fromStationId: trip.fromStationId,
          toStationId: trip.toStationId,
          departureMin: trip.departureMin,
          dates,
          afterId: change.after?.id ?? null,
          effect: confirmedEffect,
        },
        detectedAt: readAt,
      });
    }
  }
}
