/**
 * User-facing texts (Spanish first; Catalan later). Templates, not an LLM: the warning path must
 * be fast and predictable. HTML parse mode: escape anything that comes from data.
 */
import { formatMinutes, formatWeekdays } from '@rodalies-radar/core';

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
  '🚉 ¿Desde qué estación sales? (por ejemplo: «Castelldefels»)\n\nTambién puedes darme el trayecto entero: «de Gavà a Sants a las 7:50, de lunes a jueves».';
export const askTo = (from: string) => `Desde <b>${esc(from)}</b>. ¿A qué estación vas?`;
export const askTime = (from: string, to: string) =>
  `<b>${esc(from)} → ${esc(to)}</b>. ¿A qué hora sueles salir? (por ejemplo: «7:50», «7 y media», «6 de la tarde»)`;
export const askReturnTime = (from: string, to: string) =>
  `↩️ La vuelta: <b>${esc(from)} → ${esc(to)}</b>. ¿A qué hora sueles salir?`;
export const askNewTime = (from: string, to: string) =>
  `🕐 <b>${esc(from)} → ${esc(to)}</b>. ¿A qué hora sales ahora?`;
export const pickStation = (query: string) =>
  `Hay varias estaciones que encajan con «${esc(query)}». ¿Cuál es?`;
export const noStation = (query: string) =>
  `No encuentro ninguna estación de Rodalies que se parezca a «${esc(query)}». Prueba con otro nombre.`;
export const sameStation = 'Origen y destino son la misma estación. ¿A qué estación vas?';
export const noDirect = (from: string, to: string) =>
  `No hay trenes directos entre <b>${esc(from)}</b> y <b>${esc(to)}</b>. De momento solo vigilo trayectos directos; para trayectos con transbordo, pregúntame «¿cómo voy de ${esc(from)} a ${esc(to)}?». ¿A qué otra estación vas?`;
export const badTime =
  'No entiendo esa hora. Escríbela así: «7:50», «7 y media» o «18:05». (/cancelar para dejarlo)';
export const pickTrain = (from: string, to: string, time: number) =>
  `Trenes directos <b>${esc(from)} → ${esc(to)}</b> cerca de las ${formatMinutes(time)}. ¿Cuál es el tuyo?`;
export const pickHint =
  '<i>Toca tu tren, o escríbelo: «el segundo», «el de las 7:38». Si cambia según el día: «de lunes a miércoles el primero, jueves y viernes el segundo».</i>';
export const clarifyTrain =
  'No he entendido qué tren. Toca uno de la lista, o escríbelo así: «el de las 7:38», «el segundo», o «de lunes a miércoles el primero, jueves y viernes el segundo». (/cancelar para dejarlo)';
export const clarifyDays =
  'No he entendido los días de cada tren. Escríbelo así: «de lunes a miércoles el primero, jueves y viernes el segundo».';
export const trainNotListed = (time: string) =>
  `No veo ningún tren directo que salga a las ${time}. Toca uno de la lista o dime otra hora.`;
export const daysNoted = (mask: number) =>
  `Vale, <b>${formatWeekdays(mask)}</b>. Ahora toca tu tren en la lista (o escríbelo: «el de las 7:38»).`;
export const tripsSaved = (
  from: string,
  to: string,
  items: { line: string; time: number; weekdays: number }[],
) =>
  `✅ Guardados ${items.length} trenes, ${esc(from)} → ${esc(to)}:
${items
  .map(
    (i) => `• <b>${esc(i.line)} de las ${formatMinutes(i.time)}</b>, ${formatWeekdays(i.weekdays)}`,
  )
  .join('\n')}

Cada día vigilaré el que toca, con una tarjeta <b>silenciosa</b> una hora antes, y solo te avisaré con sonido si algo te obliga a cambiar de plan. Para cambiarlos: /mis_viajes.`;
export const noTrainsNear = (time: number) =>
  `No hay trenes directos cerca de las ${formatMinutes(time)} (±45 min). Prueba con otra hora.`;
export const askWeekdays =
  '📅 ¿Qué días lo coges? Toca los días y «Guardar», o escríbelo: «lunes a miércoles», «L, X y V», «todos menos el viernes».';
export const askEditDays = (trip: string) =>
  `📅 ¿Qué días coges el ${trip}? Toca los días y «Guardar», o escríbelo («lunes a jueves»).`;
export const daysUpdated = (trip: string, mask: number) =>
  `✏️ Hecho: el ${trip} queda <b>${formatWeekdays(mask)}</b>.`;
export const pickTripForDays = (mask: number) =>
  `¿A qué trayecto le pongo <b>${formatWeekdays(mask)}</b>?`;
export const noDaysSelected = 'Marca al menos un día.';
export const leftDialog =
  '<i>(He dejado a medias el alta del trayecto; /viaje para empezarla de nuevo.)</i>';
export const tripSaved = (from: string, to: string, line: string, time: number, weekdays: number) =>
  `✅ Guardado: <b>${esc(line)} de las ${formatMinutes(time)}</b>, ${esc(from)} → ${esc(to)}, <b>${formatWeekdays(weekdays)}</b>.

Te mandaré una tarjeta <b>silenciosa</b> una hora antes con el estado real de tu tren, y solo te avisaré con sonido si algo te obliga a cambiar de plan.

¿Algo no cuadra? Escríbeme los días («solo lunes y martes») o la hora («mejor a las 8») y lo cambio.`;

/** "R2S de las 07:37 (Castelldefels → Sants)". */
export const tripLabel = (line: string, time: number, from: string, to: string) =>
  `${esc(line)} de las ${formatMinutes(time)} (${esc(from)} → ${esc(to)})`;

export const noTrips = 'No tienes trayectos guardados. Usa /viaje para añadir uno.';
export const tripsHeader = (lines: string[]) =>
  `<b>Tus trayectos</b>
${lines.join('\n')}

Toca un botón para cambiar los días (📅), la hora (🕐) o quitarlo (🗑️).`;
export const tripDeleted = '🗑️ Trayecto quitado.';
export const confirmDelete =
  '⚠️ Esto borra tu cuenta, tus trayectos y el historial de avisos. No se puede deshacer. ¿Seguro?';
export const deleted =
  '🗑️ Hecho: he borrado todos tus datos. Si vuelves a escribirme, empezaré de cero.';
export const deleteCancelled = 'Vale, no he borrado nada.';
export const dialogCancelled = 'Vale, lo dejamos. Escribe /viaje cuando quieras.';
export const nothingToCancel = 'No había nada a medias. /ayuda para ver qué puedo hacer.';
export const agentUnavailable =
  'Ahora mismo no puedo responder preguntas libres. Puedes usar /viaje o /mis_viajes, y los avisos de tu tren siguen funcionando.';
export const rateLimited =
  'Has hecho muchas preguntas hoy; mañana vuelvo a responder. Los avisos de tu tren siguen funcionando.';
