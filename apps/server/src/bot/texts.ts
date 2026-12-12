/**
 * User-facing texts (Spanish first; Catalan later). Templates, not an LLM: the warning path must
 * be fast and predictable. HTML parse mode: escape anything that comes from data.
 */
import { formatDate, formatMinutes, formatTripDays, formatWeekdays } from '@rodalies-radar/core';

export const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** A one-off trip: said when saved (minimal data, ADR-0006). */
const ONCE = ' Pasado ese día, lo borro.';

export const UNOFFICIAL =
  'ℹ️ Bot <b>no oficial</b>, hecho por un usuario. No está afiliado a Renfe ni a Rodalies de Catalunya. Usa sus datos abiertos en tiempo real, que a veces llegan tarde o incompletos.';

export const WELCOME = `👋 Hola, soy <b>Rodalies Radar</b>.

Vigilo <b>tu</b> trayecto, no toda la red: tu tren de siempre o, si viajas a distintas horas, tu tramo de la línea. Solo te aviso con sonido si pasa algo que te obligue a cambiar de plan (cancelación, retrasos, incidencia en tu tramo), y antes de salir te mando una tarjeta silenciosa con el estado real.

También puedes preguntarme cosas como «¿cómo voy a Sants ahora?» o «¿qué pasa en la R2?».

${UNOFFICIAL}`;

export const PRIVACY =
  '🔒 Guardo tu id de Telegram para escribirte, los trayectos que configures y el feedback que envíes. Las preguntas libres las responde un modelo de IA (Anthropic) y se registran sin tu nombre para mejorar el bot. /borrar elimina tus datos guardados en el bot.';

export const HELP = `<b>Qué puedo hacer</b>
/viaje — guardar un trayecto habitual: tu tren de siempre, o tu tramo de la línea si vas a distintas horas
/mis_viajes — ver, cambiar o quitar tus trayectos
/feedback — mandar una sugerencia, contar un fallo o decir qué te ha ayudado
/borrar — borrar todos tus datos
/ayuda — esto

O escríbeme sin comando: «próximos trenes de Castelldefels a Sants», «¿cómo voy al aeropuerto?», «¿hay incidencias en la R4?».

${UNOFFICIAL}`;

export const feedbackPrompt =
  'Responde a este mensaje con una sugerencia, un fallo o algo que te haya ayudado (hasta 2.000 caracteres). El equipo de Rodalies Radar podrá leer lo que envíes. Evita incluir datos personales.';
export const feedbackPreview = '¿Enviar este comentario al equipo de Rodalies Radar?';
export const feedbackThanks = 'Gracias, tu comentario ha llegado al equipo de Rodalies Radar.';
export const feedbackCancelled = 'Comentario cancelado.';
export const feedbackStale = 'Este comentario ya se ha resuelto. Usa /feedback para escribir otro.';
export const feedbackDraftFailed =
  'No he podido preparar tu comentario. Inténtalo otra vez con /feedback.';
export const feedbackRetry =
  'No he podido guardar el cambio. Vuelve a tocar el botón para reintentarlo.';

export const ASK_FROM = `🚉 ¿Desde qué estación sales? (por ejemplo: «Castelldefels»)

O dímelo todo de una vez:
🚆 <b>Tu tren de siempre</b>: «de Gavà a Sants a las 7:50, de lunes a jueves»
〰️ <b>Una línea, a cualquier hora</b>: «la R4 de Sants a Barberà, por las tardes», o solo «la R2 Sud»`;
export const askMode = (from: string, to: string) =>
  `<b>${esc(from)} ↔ ${esc(to)}</b>. ¿Cómo lo coges?

〰️ <b>A distintas horas</b>: vigilo el tramo en los dos sentidos y te aviso de incidencias, de si va mal o de si Renfe deja de dar datos.
🚆 <b>Siempre el mismo tren</b>: además te mando una tarjeta antes de salir con el estado de tu tren.`;
export const clarifyMode =
  'Toca una opción, o escríbelo: «a distintas horas» o la hora de tu tren («7:50»). (/cancelar para dejarlo)';
export const askWindow = (from: string, to: string) =>
  `〰️ <b>${esc(from)} ↔ ${esc(to)}</b>. ¿A qué horas sueles viajar? Te aviso desde media hora antes.
Toca una opción o escríbelo: «de 7 a 9 y de 17 a 20», «por las mañanas».`;
export const badWindow =
  'No he entendido las horas. Escríbelas así: «de 7 a 9», «de 7 a 9 y de 17 a 20», «por las tardes» o «todo el día». (/cancelar para dejarlo)';
export const askLineDays =
  '📅 ¿Qué días? Toca los días y «Guardar», o escríbelo: «de lunes a viernes», «todos menos el domingo».';
/** ["R4", "R7"] → "R4 y R7" */
export const joinLines = (lines: string[]) =>
  lines.length > 1 ? `${lines.slice(0, -1).join(', ')} y ${lines.at(-1)}` : (lines[0] ?? '');
export const askLines = (from: string, to: string, lines: string[], named: string[] = []) => {
  const la = (ls: string[]) => esc(joinLines(ls.map((l) => `la ${l}`)));
  const others = lines.filter((l) => !named.includes(l));
  const both = lines.length > 2 ? 'todas' : 'las dos';
  const head = named.length
    ? `Entre <b>${esc(from)} y ${esc(to)}</b> también pasa${others.length > 1 ? 'n' : ''} ${la(others)}, que te sirve${others.length > 1 ? 'n' : ''} igual.`
    : `Entre <b>${esc(from)} y ${esc(to)}</b> pasan ${la(lines)}, y te sirven igual.`;
  return `${head} ¿Vigilo ${both}? Así te aviso de lo que afecte a cualquier tren que puedas coger. Si solo coges una, dime cuál.`;
};
export const noted = 'Apuntado. ';
export const clarifyLines = (lines: string[]) =>
  `Toca una opción o escríbelo: «las dos» o «solo la ${esc(lines[0] ?? '')}». (/cancelar para dejarlo)`;
export const nowOnSection = (items: string[]) =>
  `\n\n⚠️ <b>Ahora mismo en este tramo:</b>\n${items.join('\n')}`;
export const askSectionForLine = (line: string) =>
  `¿Entre qué estaciones coges la ${esc(line)}? Por ejemplo: «de Gavà a Sants». Vigilo tu tramo, no la línea entera, para no avisarte de lo que no te afecta.`;
/** "Toda la R2S" when Renfe's timetable runs that line under another label (F42). */
export const askSectionNoWholeLine = (line: string) =>
  `No puedo saber de dónde a dónde va la ${esc(line)} entera: en el horario de Renfe casi todos sus trenes salen ahora con otro nombre. ¿Entre qué estaciones la coges? Por ejemplo: «de Sant Vicenç de Calders a Passeig de Gràcia».`;
export const lineSaved = (
  lines: string,
  from: string,
  to: string,
  windows: string,
  weekdays: number,
  onDate?: string | null,
) =>
  `✅ Vigilo la <b>${esc(lines)}</b> entre <b>${esc(from)} y ${esc(to)}</b> (en los dos sentidos), <b>${windows}</b>, <b>${formatTripDays(weekdays, onDate)}</b>.${onDate ? ONCE : ''}

Te avisaré con sonido si hay una incidencia en tu tramo, si los trenes van mal (retrasos de 10 min o más, cancelaciones) o si Renfe deja de dar datos en tiempo real.${windows === 'todo el día' ? '' : ' Media hora antes de cada franja te mando una tarjeta silenciosa con el estado del tramo y los próximos trenes.'}

¿Algo no cuadra? Escríbeme los días («solo lunes y martes») o las horas («de 8 a 10») y lo cambio.`;
export const windowsUpdated = (trip: string, windows: string) =>
  `✏️ Hecho: el ${trip.replace(/, .*$/, '')} queda <b>${windows}</b>.`;
/** "tramo R2S · Calafell ↔ Passeig de Gràcia, de 7:00 a 9:00" */
export const lineLabel = (lines: string, from: string, to: string, windows: string) =>
  `tramo ${esc(lines)} · ${esc(from)} ↔ ${esc(to)}, ${windows}`;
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
/** «hoy y mañana»: a trip watches one date, or weekdays every week. */
export const oneDateOnly =
  '📅 Puedo vigilar <b>un día suelto</b> o unos días <b>cada semana</b>, pero no varias fechas a la vez. Dime un solo día («hoy», «el 12») o unos días de la semana («lunes y martes»).';
/** A date before today or past Renfe's published timetable. */
export const dateOutOfRange = (iso: string, last: string | null) =>
  `📅 No puedo vigilar ${formatDate(iso)}: ${
    last
      ? `el horario de Renfe que tengo llega hasta ${formatDate(`${last.slice(0, 4)}-${last.slice(4, 6)}-${last.slice(6)}`)}`
      : 'no tengo su horario'
  }, y no vigilo días pasados. Dime otro día («mañana», «el 12») o unos días de la semana.`;
export const daysNoted = (mask: number, onDate?: string | null) =>
  `Vale, <b>${formatTripDays(mask, onDate)}</b>. Ahora toca tu tren en la lista (o escríbelo: «el de las 7:38»).`;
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
export const daysUpdated = (trip: string, mask: number, onDate?: string | null) =>
  `✏️ Hecho: el ${trip} queda <b>${formatTripDays(mask, onDate)}</b>.${onDate ? ONCE : ''}`;
export const pickTripForDays = (mask: number) =>
  `¿A qué trayecto le pongo <b>${formatWeekdays(mask)}</b>?`;
export const noDaysSelected = 'Marca al menos un día.';
export const leftDialog =
  '<i>(He dejado a medias el alta del trayecto; /viaje para empezarla de nuevo.)</i>';
export const tripSaved = (
  from: string,
  to: string,
  line: string,
  time: number,
  weekdays: number,
  onDate?: string | null,
) =>
  `✅ Guardado: <b>${esc(line)} de las ${formatMinutes(time)}</b>, ${esc(from)} → ${esc(to)}, <b>${formatTripDays(weekdays, onDate)}</b>.${onDate ? ONCE : ''}

Te mandaré una tarjeta <b>silenciosa</b> una hora antes con el estado real de tu tren, y solo te avisaré con sonido si algo te obliga a cambiar de plan.

¿Algo no cuadra? Escríbeme los días («solo lunes y martes») o la hora («mejor a las 8») y lo cambio.`;

/** "R2S de las 07:37 (Castelldefels → Sants)". */
export const tripLabel = (line: string, time: number, from: string, to: string) =>
  `${esc(line)} de las ${formatMinutes(time)} (${esc(from)} → ${esc(to)})`;

// ── Confirmation: nothing is saved, changed or removed until the user says "sí" ──────────────
export const confirmSaveTrains = (
  from: string,
  to: string,
  items: { line: string; time: number; weekdays: number; onDate?: string | null }[],
  replacing: string | null,
) =>
  `📝 ${replacing ? `Voy a cambiar el ${replacing} por` : 'Voy a guardar'}:
${items
  .map(
    (i) =>
      `🚆 <b>${esc(i.line)} de las ${formatMinutes(i.time)}</b>, ${esc(from)} → ${esc(to)}, <b>${formatTripDays(i.weekdays, i.onDate)}</b>`,
  )
  .join('\n')}

¿Está bien? Toca «Sí», o dime qué cambio («mejor a las 8», «solo de lunes a jueves»).`;
export const confirmSaveLine = (
  lines: string,
  from: string,
  to: string,
  windows: string,
  weekdays: number,
  /** What Renfe says now about the section (nowOnSection), or ''. */
  now = '',
  onDate?: string | null,
) =>
  `📝 Voy a vigilar:
〰️ la <b>${esc(lines)}</b> entre <b>${esc(from)} y ${esc(to)}</b> (en los dos sentidos)
🕐 <b>${windows}</b>
📅 <b>${formatTripDays(weekdays, onDate)}</b>${now}

¿Está bien? Toca «Sí», o dime qué cambio («de 8 a 10», «solo de lunes a jueves»).`;
export const confirmSetWindows = (trip: string, windows: string) =>
  `📝 Voy a cambiar las horas del ${trip.replace(/, .*$/, '')} a <b>${windows}</b>. ¿Está bien?`;
export const confirmSetDays = (trip: string, mask: number, onDate?: string | null) =>
  `📝 Voy a cambiar los días del ${trip} a <b>${formatTripDays(mask, onDate)}</b>. ¿Está bien?`;
export const confirmDeleteTrip = (trip: string) =>
  `🗑️ Voy a quitar el ${trip}. Dejaré de avisarte de él. ¿Seguro?`;
export const confirmUnclear =
  'No he entendido si lo hago. Toca «Sí» para confirmar, «Corregir» para cambiar algo o «Cancelar» para dejarlo.';
export const confirmStale = 'Ese botón es de una propuesta anterior; no he hecho nada.';
export const confirmCancelled = 'Vale, no he cambiado nada.';
export const stillPending =
  '<i>(Sigue pendiente de confirmar lo de antes: responde «sí», dime qué cambio o «cancelar».)</i>';
export const whatToFix = 'Vale. ¿Qué cambio? Toca una opción o escríbelo.';

export const noTrips = 'No tienes trayectos guardados. Usa /viaje para añadir uno.';
export const tripsHeader = (lines: string[]) =>
  `<b>Tus trayectos</b>
${lines.join('\n')}

Toca un botón para cambiar los días (📅), la hora o las horas (🕐), o quitarlo (🗑️).`;
export const tripDeleted = '🗑️ Trayecto quitado.';
export const confirmDelete =
  '⚠️ Esto borra tu cuenta, tus trayectos, tus comentarios y el historial de avisos. No se puede deshacer. ¿Seguro?';
export const deleted =
  '🗑️ Hecho: he borrado todos tus datos. Si vuelves a escribirme, empezaré de cero.';
export const deleteCancelled = 'Vale, no he borrado nada.';
export const dialogCancelled = 'Vale, lo dejamos. Escribe /viaje cuando quieras.';
export const nothingToCancel = 'No había nada a medias. /ayuda para ver qué puedo hacer.';
export const agentUnavailable =
  'Ahora mismo no puedo responder preguntas libres. Puedes usar /viaje o /mis_viajes, y los avisos de tu tren siguen funcionando.';
export const rateLimited =
  'Has hecho muchas preguntas hoy; mañana vuelvo a responder. Los avisos de tu tren siguen funcionando.';
