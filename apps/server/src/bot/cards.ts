/**
 * The live train card and the notification texts. Templates only (no LLM on the warning path).
 */
import {
  formatMadridTime,
  type Alert,
  type LiveDeparture,
  type LiveState,
  type Notification,
} from '@rodalies-radar/core';
import { esc } from './texts.ts';

export interface CardInput {
  train: LiveDeparture;
  fromName: string;
  toName: string;
  /** The usual train does not run today: this one replaces it. */
  substitute: { line: string; trainNumber: string; usualTime: string } | null;
  liveIncidents: Alert[];
  plannedNotices: Alert[];
  next: LiveDeparture[];
  /** Renfe's feed timestamp (seconds) and when we fetched it, or the outage start. */
  feed: { timestamp: number | null; fetchedAt: Date } | { downSince: Date };
  now: Date;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function statusText(live: LiveState, d: LiveDeparture): string {
  switch (live.kind) {
    case 'live': {
      if (live.cancelled) return '❌ <b>CANCELADO</b>';
      const min = Math.round(live.delaySec / 60);
      if (min < 1) return '✅ En hora';
      const arr = d.expectedArrival ? `, llega ~${formatMadridTime(d.expectedArrival)}` : '';
      return `⏱️ <b>+${min} min</b> (sale ~${formatMadridTime(d.expectedDeparture)}${arr})`;
    }
    case 'not_started':
      return '⏳ Aún no ha salido de origen (sin datos en vivo todavía)';
    case 'no_data':
      return '❓ Renfe no da datos en vivo de este tren';
    case 'feed_unavailable':
      return `⚠️ Tiempo real de Renfe no disponible${live.since ? ` desde las ${formatMadridTime(live.since)}` : ''}`;
  }
}

function shortLive(d: LiveDeparture): string {
  if (d.live.kind !== 'live') return '';
  if (d.live.cancelled) return ' ❌';
  const min = Math.round(d.live.delaySec / 60);
  return min >= 1 ? ` (+${min})` : ' ✓';
}

export function renderCard(c: CardInput): string {
  const d = c.train;
  const lines: string[] = [];
  lines.push(
    `🚆 <b>${esc(d.trip.line)} ${esc(d.trip.trainNumber)}</b> · ${esc(c.fromName)} ${formatMadridTime(d.departsAt)} → ${esc(c.toName)} ${d.arrivesAt ? formatMadridTime(d.arrivesAt) : ''}`,
  );
  if (c.substitute) {
    lines.push(
      `ℹ️ Tu tren habitual (${esc(c.substitute.line)} ${esc(c.substitute.trainNumber)} de las ${c.substitute.usualTime}) no circula hoy: vigilo este.`,
    );
  }
  lines.push(statusText(d.live, d));
  for (const a of c.liveIncidents)
    lines.push(`⚠️ <b>Incidencia en tu tramo:</b> ${esc(clip(a.text, 280))}`);
  for (const a of c.plannedNotices) lines.push(`🚧 ${esc(clip(a.text, 160))}`);
  if (c.next.length) {
    lines.push(
      `Siguientes: ${c.next.map((n) => `${formatMadridTime(n.departsAt)} ${esc(n.trip.line)}${shortLive(n)}`).join(' · ')}`,
    );
  }
  const updated = formatMadridTime(c.now.getTime());
  if ('downSince' in c.feed) {
    lines.push(
      `<i>Actualizado ${updated} · sin datos de Renfe desde las ${formatMadridTime(c.feed.downSince.getTime())}</i>`,
    );
  } else {
    const age = c.feed.timestamp
      ? Math.max(0, Math.round(c.feed.fetchedAt.getTime() / 1000 - c.feed.timestamp))
      : null;
    lines.push(
      `<i>Actualizado ${updated}${age !== null ? ` · datos de Renfe de hace ${age} s` : ''}</i>`,
    );
  }
  return lines.join('\n');
}

export interface NotificationInput {
  n: Notification | { type: 'substitute' };
  train: LiveDeparture;
  fromName: string;
  toName: string;
  next: LiveDeparture[];
  usual: { line: string; trainNumber: string; usualTime: string };
}

export function renderNotification(i: NotificationInput): string {
  const d = i.train;
  const mine = `tu ${esc(d.trip.line)} de las ${formatMadridTime(d.departsAt)} (${esc(i.fromName)} → ${esc(i.toName)})`;
  const alt = i.next.find(
    (n) => n.trip.tripId !== d.trip.tripId && !(n.live.kind === 'live' && n.live.cancelled),
  );
  const altText = alt
    ? ` Siguiente: ${formatMadridTime(alt.departsAt)} ${esc(alt.trip.line)}${shortLive(alt)}.`
    : '';
  switch (i.n.type) {
    case 'cancelled':
      return `❌ <b>Cancelado</b> ${mine}.${altText}`;
    case 'delayed': {
      const arr = d.expectedArrival ? `, llegada ~${formatMadridTime(d.expectedArrival)}` : '';
      return `⏱️ ${cap(mine)} va con <b>+${i.n.delayMin} min</b>: sale ~${formatMadridTime(d.expectedDeparture)}${arr}.${i.n.previousMin !== null ? ` (antes +${i.n.previousMin})` : ''}`;
    }
    case 'recovered':
      return `✅ ${cap(mine)} vuelve a ir casi en hora (+${i.n.delayMin} min).`;
    case 'incident':
      return `⚠️ <b>Incidencia en tu tramo</b> (${esc(d.trip.line)}): ${esc(clip(i.n.alert.text, 500))}`;
    case 'incident_resolved':
      return `✅ Ya no aparece la incidencia en tu tramo: «${esc(clip(i.n.text, 120))}»`;
    case 'no_data':
      return `❓ Renfe no da datos en vivo de ${mine}, y sale en menos de 15 min. Puede ir bien, pero no lo puedo confirmar.`;
    case 'substitute':
      return `ℹ️ Hoy tu tren habitual (${esc(i.usual.line)} ${esc(i.usual.trainNumber)} de las ${i.usual.usualTime}) no circula en tu tramo. El más cercano es ${mine}.`;
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
