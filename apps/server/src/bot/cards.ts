/**
 * The live train card and the notification texts. Templates only (no LLM on the warning path).
 */
import {
  alternativeLines,
  formatMadridTime,
  isDisrupted,
  type LineNotification,
  type SectionHealth,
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
  departure?: { observedAt: string; delaySec: number | null } | null;
  pending?: boolean;
  alertsUnavailable?: boolean;
  /** Renfe's feed timestamp (seconds) and when we fetched it, or the outage start. */
  feed: { timestamp: number | null; fetchedAt: Date } | { downSince: Date };
  now: Date;
}

/**
 * Shortens an alert at a sentence end, so a cut never flips its meaning (F19: "Sin servicio… se
 * realiza mediante los servicios…" hid "de la línea R4"). Mid-sentence only if the first sentence
 * alone is too long.
 */
export function clip(s: string, n: number): string {
  if (s.length <= n) return s;
  let out = '';
  for (const sentence of s.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) ?? [s]) {
    if ((out + sentence).trimEnd().length > n - 2) break;
    out += sentence;
  }
  out = out.trimEnd();
  return out ? `${out} (…)` : `${s.slice(0, n - 1).trimEnd()}…`;
}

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
  if (c.departure) {
    if (d.live.kind === 'live' && d.live.cancelled) lines.push(statusText(d.live, d));
    const delay =
      c.departure.delaySec === null
        ? 'sin retraso comunicado'
        : `último retraso comunicado: +${Math.max(0, Math.round(c.departure.delaySec / 60))} min`;
    lines.push(
      `🚉 Renfe indicó a las ${formatMadridTime(new Date(c.departure.observedAt).getTime())} que el tren ya había pasado por ${esc(c.fromName)} (${delay}).`,
    );
  } else {
    lines.push(statusText(d.live, d));
  }
  if (c.pending) lines.push('⏳ Cambio en observación, pendiente de confirmar.');
  if (c.alertsUnavailable)
    lines.push('⚠️ Renfe no indica la fecha de sus alertas: no puedo confirmar las incidencias.');
  for (const a of c.liveIncidents)
    lines.push(`⚠️ <b>Incidencia en tu tramo:</b> ${esc(clip(a.text, 280))}`);
  for (const a of c.plannedNotices) lines.push(`🚧 ${esc(clip(a.text, 320))}`);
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
    case 'restored':
      return `✅ Renfe vuelve a mostrar ${mine} sin cancelación.`;
    case 'delayed': {
      const delayMs = i.n.delayMin * 60_000;
      const arr = d.arrivesAt ? `, llegada ~${formatMadridTime(d.arrivesAt + delayMs)}` : '';
      return `⏱️ ${cap(mine)} va con al menos <b>+${i.n.delayMin} min</b>: salida ~${formatMadridTime(d.departsAt + delayMs)}${arr}.${i.n.previousMin !== null ? ` (antes +${i.n.previousMin})` : ''}`;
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

// ── Line watches ────────────────────────────────────────────────────────────────────────────

export interface LineSection {
  /** The lines the user follows. */
  lines: string[];
  /** Every line serving the section (R4 and R7), to point at the one still running. */
  sectionLines?: string[];
  aName: string;
  bName: string;
}

/**
 * A notice that sends riders to a line the user does not follow but that serves their section
 * ("mediante los servicios de la línea R4" to an R7 rider): say they can take it.
 */
export function alternativeNote(text: string, s: LineSection): string {
  const alt = alternativeLines(text).filter(
    (l) => (s.sectionLines ?? []).includes(l) && !s.lines.includes(l),
  );
  if (alt.length === 0) return '';
  const names = alt.map((l) => `la <b>${esc(l)}</b>`).join(' y ');
  return `\n↪️ ${names.charAt(0).toUpperCase()}${names.slice(1)} sí ${alt.length > 1 ? 'pasan' : 'pasa'} por tu tramo: puedes cogerla.`;
}

const sectionLabel = (s: LineSection) =>
  `${esc(s.lines.join('/'))} · ${esc(s.aName)} ↔ ${esc(s.bName)}`;

/** "Barcelona-Passeig de Gràcia" → "Passeig de Gràcia": the city is obvious on a short line. */
const short = (name: string) => name.replace(/^Barcelona[- ](?=\S)/, '');

/**
 * "Passeig de Gràcia → Calafell: 21:29 ✓ · 21:59 ✓": departures from the origin. It is named because
 * "→ Calafell: 21:29" read as the time the train reaches Calafell (Pablo, 5 Dec). The line goes
 * on each train only when the list mixes lines.
 */
function departuresLine(from: string, to: string, list: LiveDeparture[]): string {
  const head = `<b>${esc(short(from))} → ${esc(short(to))}</b>`;
  if (!list.length) return `${head}: ninguno en la próxima hora`;
  const mixed = new Set(list.map((d) => d.trip.line)).size > 1;
  return `${head}: ${list
    .map(
      (d) =>
        `${formatMadridTime(d.departsAt)}${mixed ? ` ${esc(d.trip.line)}` : ''}${shortLive(d)}`,
    )
    .join(' · ')}`;
}

export interface LineCardInput extends LineSection {
  window: { start: number; end: number };
  liveIncidents: Alert[];
  plannedNotices: Alert[];
  health: SectionHealth | null;
  there: LiveDeparture[];
  back: LiveDeparture[];
  feed: { timestamp: number | null; fetchedAt: Date } | { downSince: Date };
  now: Date;
  pending?: boolean;
  alertsUnavailable?: boolean;
}

function healthText(h: SectionHealth | null, downSince: Date | null): string {
  if (!h) {
    return `⚠️ Tiempo real de Renfe no disponible${downSince ? ` desde las ${formatMadridTime(downSince.getTime())}` : ''}: no puedo confirmar cómo va el tramo.`;
  }
  if (h.live === 0) return '⏳ Aún no hay trenes con datos en vivo en tu tramo.';
  if (isDisrupted(h)) {
    return `🔴 <b>El tramo va mal:</b> ${healthCounts(h)}.`;
  }
  if (h.late || h.cancelled) return `🟡 Algún retraso: ${healthCounts(h)}.`;
  // F18: "en hora" next to a +8 train read as a contradiction.
  if (h.worstDelayMin >= 5) return `🟡 Retrasos leves (hasta +${h.worstDelayMin} min).`;
  return `✅ Trenes en hora (${h.live} con datos en vivo).`;
}

function healthCounts(h: SectionHealth): string {
  const parts: string[] = [];
  if (h.late)
    parts.push(`${h.late} de ${h.live} trenes con +10 min o más (hasta +${h.worstDelayMin})`);
  if (h.cancelled) parts.push(`${h.cancelled} cancelado${h.cancelled > 1 ? 's' : ''}`);
  return parts.join(', ') || 'sin retrasos importantes';
}

export function renderLineCard(c: LineCardInput): string {
  const lines: string[] = [];
  const w = `${formatMinutesShort(c.window.start)}–${formatMinutesShort(c.window.end)}`;
  lines.push(`〰️ <b>${sectionLabel(c)}</b> · ${w}`);
  lines.push(healthText(c.health, 'downSince' in c.feed ? c.feed.downSince : null));
  if (c.pending) lines.push('⏳ Cambio en observación, pendiente de confirmar.');
  if (c.alertsUnavailable)
    lines.push('⚠️ Renfe no indica la fecha de sus alertas: no puedo confirmar las incidencias.');
  for (const a of c.liveIncidents)
    lines.push(
      `⚠️ <b>Incidencia en tu tramo:</b> ${esc(clip(a.text, 280))}${alternativeNote(a.text, c)}`,
    );
  if (c.health && !c.alertsUnavailable && c.liveIncidents.length === 0)
    lines.push('Sin incidencias en tu tramo ahora.');
  for (const a of c.plannedNotices) {
    lines.push(`🚧 ${esc(clip(a.text, 320))}${alternativeNote(a.text, c)}`);
  }
  lines.push(departuresLine(c.aName, c.bName, c.there));
  lines.push(departuresLine(c.bName, c.aName, c.back));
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

export interface LineNotificationInput extends LineSection {
  n: LineNotification;
  there: LiveDeparture[];
  back: LiveDeparture[];
}

export function renderLineNotification(i: LineNotificationInput): string {
  const where = `(${sectionLabel(i)})`;
  switch (i.n.type) {
    case 'incident':
      return `⚠️ <b>Incidencia en tu tramo</b> ${where}: ${esc(clip(i.n.alert.text, 500))}${alternativeNote(i.n.alert.text, i)}`;
    case 'incident_resolved':
      return `✅ Ya no aparece la incidencia en tu tramo ${where}: «${esc(clip(i.n.text, 120))}»`;
    case 'disrupted':
      return `🔴 <b>Tu tramo va mal ahora</b> ${where}: ${healthCounts(i.n.health)}.\n${departuresLine(i.aName, i.bName, i.there.slice(0, 3))}\n${departuresLine(i.bName, i.aName, i.back.slice(0, 3))}`;
    case 'disruption_over':
      return `✅ Tu tramo vuelve a ir casi con normalidad ${where}.`;
    case 'feed_down':
      return `⚠️ Renfe no envía datos en tiempo real desde las ${formatMadridTime(i.n.since)}: ahora no puedo saber si hay incidencias o retrasos en tu tramo ${where}. Te aviso cuando vuelvan.`;
    case 'feed_back':
      return `✅ Vuelvo a recibir los datos en tiempo real de Renfe ${where}.`;
  }
}

const formatMinutesShort = (min: number) =>
  `${Math.floor(min / 60) % 24}:${String(min % 60).padStart(2, '0')}`;
