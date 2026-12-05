/**
 * User-facing texts (Spanish first; Catalan later). Templates, not an LLM: the warning path must
 * be fast and predictable. HTML parse mode: escape anything that comes from data.
 */
import { formatMinutes } from '@rodalies-radar/core';

export const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const UNOFFICIAL =
  'ℹ️ Bot <b>no oficial</b>, hecho por un usuario. No está afiliado a Renfe ni a Rodalies de Catalunya. Usa sus datos abiertos en tiempo real, que a veces llegan tarde o incompletos.';

export const WELCOME = `👋 Hola, soy <b>Rodalies Radar</b>.

Vigilo <b>tu</b> tren, no toda la red: te mando una tarjeta silenciosa antes de salir con el estado real de tu tren, y solo te aviso con sonido si pasa algo que te obligue a cambiar de plan (cancelación, retraso que crece, incidencia en tu tramo).

También puedes preguntarme cosas como «¿cómo voy a Sants ahora?» o «¿qué pasa en la R2?».

${UNOFFICIAL}`;

export const PRIVACY =
  '🔒 Guardo lo mínimo: tu id de Telegram (para escribirte) y los trayectos que me des. Nada de nombres ni ubicación. Las preguntas libres las responde un modelo de IA (Anthropic) y se registran sin tu nombre para mejorar el bot. /borrar lo elimina todo cuando quieras.';

export const HELP = `<b>Qué puedo hacer</b>
/viaje — guardar un trayecto habitual
/mis_viajes — ver o quitar tus trayectos
/borrar — borrar todos tus datos
/ayuda — esto

O escríbeme sin comando: «próximos trenes de Castelldefels a Sants», «¿cómo voy al aeropuerto?», «¿hay incidencias en la R4?».

${UNOFFICIAL}`;

export const ASK_FROM =
  '🚉 ¿Desde qué estación sales? (por ejemplo: «Castelldefels», «Sants», «Pl. Catalunya»)';
export const askTo = (from: string) => `Desde <b>${esc(from)}</b>. ¿A qué estación vas?`;
export const askTime = (from: string, to: string) =>
  `<b>${esc(from)} → ${esc(to)}</b>. ¿A qué hora sueles salir? (por ejemplo: «7:50»)`;
export const pickStation = (query: string) =>
  `Hay varias estaciones que encajan con «${esc(query)}». ¿Cuál es?`;
export const noStation = (query: string) =>
  `No encuentro ninguna estación de Rodalies que se parezca a «${esc(query)}». Prueba con otro nombre.`;
export const sameStation = 'Origen y destino son la misma estación. ¿A qué estación vas?';
export const noDirect = (from: string, to: string) =>
  `No hay trenes directos entre <b>${esc(from)}</b> y <b>${esc(to)}</b>. De momento solo vigilo trayectos directos; para trayectos con transbordo, pregúntame «¿cómo voy de ${esc(from)} a ${esc(to)}?». ¿A qué otra estación vas?`;
export const badTime = 'No entiendo esa hora. Escríbela así: «7:50» o «18:05».';
export const pickTrain = (from: string, to: string, time: number) =>
  `Trenes directos <b>${esc(from)} → ${esc(to)}</b> cerca de las ${formatMinutes(time)}. ¿Cuál es el tuyo?`;
export const noTrainsNear = (time: number) =>
  `No hay trenes directos cerca de las ${formatMinutes(time)} (±45 min). Prueba con otra hora.`;
export const askWeekdays = '📅 ¿Qué días lo coges?';
export const tripSaved = (from: string, to: string, line: string, time: number, days: string) =>
  `✅ Guardado: <b>${esc(line)} de las ${formatMinutes(time)}</b>, ${esc(from)} → ${esc(to)}, ${days}.

Te mandaré una tarjeta <b>silenciosa</b> una hora antes con el estado real de tu tren, y solo te avisaré con sonido si algo te obliga a cambiar de plan.`;

export const WEEKDAY_LABELS: Record<number, string> = {
  31: 'de lunes a viernes',
  127: 'todos los días',
  96: 'los fines de semana',
};

export const noTrips = 'No tienes trayectos guardados. Usa /viaje para añadir uno.';
export const tripsHeader = '<b>Tus trayectos</b> (toca uno para quitarlo):';
export const tripDeleted = '🗑️ Trayecto quitado.';
export const confirmDelete =
  '⚠️ Esto borra tu cuenta, tus trayectos y el historial de avisos. No se puede deshacer. ¿Seguro?';
export const deleted =
  '🗑️ Hecho: he borrado todos tus datos. Si vuelves a escribirme, empezaré de cero.';
export const deleteCancelled = 'Vale, no he borrado nada.';
export const dialogCancelled = 'Vale, lo dejamos. Escribe /viaje cuando quieras.';
export const agentUnavailable =
  'Ahora mismo no puedo responder preguntas libres. Puedes usar /viaje o /mis_viajes, y los avisos de tu tren siguen funcionando.';
export const rateLimited =
  'Has hecho muchas preguntas hoy; mañana vuelvo a responder. Los avisos de tu tren siguen funcionando.';
