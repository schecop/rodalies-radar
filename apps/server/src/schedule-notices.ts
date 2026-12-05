/**
 * Advance notice of timetable changes: after the nightly refresh, tell each user whose usual train
 * changes on one of their days ("from Monday your 07:32 leaves at 07:40", "on the 9th it does not
 * run Castelldefels → Sants; the nearest is the 08:02"). Days ahead, not on the platform.
 *
 * Templates only, no LLM. One message per trip and change, deduped through the notifications log
 * (a restart or a re-run of the same refresh never repeats it).
 */
import {
  changeForTrip,
  formatMadridTime,
  formatMinutes,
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

const shift = (sec: number) => {
  const min = Math.round(sec / 60);
  return min > 0 ? `${min} min más tarde` : `${-min} min antes`;
};

export async function notifyScheduleChanges(
  changes: ScheduleChange[],
  timetable: Timetable,
  deps: ScheduleNoticeDeps,
): Promise<number> {
  if (!changes.length) return 0;
  const now = deps.now ?? (() => new Date());
  const name = (id: string) => esc(timetable.stations.get(id)?.name ?? id);
  let sent = 0;

  for (const trip of await deps.repo.activeTrips()) {
    for (const change of changes) {
      if (change.line !== trip.line || change.trainNumber !== trip.trainNumber) continue;
      const dates = change.dates.filter((d) => runsOn(trip, d));
      if (!dates.length) continue;
      const effect = changeForTrip(change, trip.fromStationId, trip.toStationId);
      if (effect.kind === 'unaffected' || effect.kind === 'new_option') continue;

      const key = `schedule:${change.before?.id ?? '-'}>${change.after?.id ?? '-'}`;
      if (await deps.repo.notificationSent(trip.id, key)) continue;

      const mine = `tu ${esc(trip.line)} ${esc(trip.trainNumber)} de las ${formatMinutes(trip.departureMin)} (${name(trip.fromStationId)} → ${name(trip.toStationId)})`;
      let text: string;
      if (effect.kind === 'no_longer_serves') {
        // The nearest replacement on the first affected day, from the new timetable.
        const sub = usualTrainOn(timetable, trip, dates[0]!);
        const alt =
          sub && sub.match === 'nearest'
            ? ` El más cercano ese día: ${esc(sub.departure.trip.line)} de las ${formatMadridTime(sub.departure.departsAt)}.`
            : '';
        text = `📅 <b>Cambio de horario de Renfe:</b> ${mine} no hará tu trayecto el ${formatDates(dates)}.${alt} Ese día vigilaré el tren más cercano.`;
      } else {
        const newTime = formatMinutes(
          Math.round((trip.departureMin * 60 + effect.departureShiftSec) / 60),
        );
        text = `📅 <b>Cambio de horario de Renfe:</b> ${mine} saldrá a las <b>${newTime}</b> (${shift(effect.departureShiftSec)}) el ${formatDates(dates)}.`;
      }
      text += '\n<i>Según el horario publicado; puede volver a cambiar.</i>';

      await deps.sender.send(trip.telegramId, text, { silent: deps.quiet ?? false });
      const at = now();
      await deps.repo.logNotification({
        userId: trip.userId,
        tripId: trip.id,
        type: 'schedule_change',
        alertId: key,
        trainNumber: trip.trainNumber,
        detectedAt: at,
        sentAt: at,
      });
      deps.log?.('schedule change notified', { pseudonym: trip.pseudonym, kind: effect.kind });
      sent++;
    }
  }
  return sent;
}
