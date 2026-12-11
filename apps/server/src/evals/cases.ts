/**
 * Eval cases for the chat agent: each real failure found in traces becomes one (FAILURES.md links
 * them by id), plus seed cases for the basics. Checks are deterministic (tools called, patterns in
 * the answer); no LLM judge yet.
 */
import { madridClock, serviceTimeToEpoch, shiftDate } from '@rodalies-radar/core';

export interface EvalCase {
  id: string;
  /** Earlier user messages in the same conversation, asked first (their answers are not checked). */
  before?: string[];
  question: string;
  /** Every one of these tools must be called (any order). */
  tools?: string[];
  /** Every trip tool call must ask for this weekday (its result's "day"), e.g. 'Mon'. */
  toolDay?: string;
  /** The answer must call at least one tool before answering. */
  mustUseTool?: boolean;
  matches?: RegExp[];
  notMatches?: RegExp[];
  /** Rough language check on the answer. */
  language?: 'es' | 'ca' | 'en';
  /** Failure in FAILURES.md this case guards, if any. */
  failure?: string;
  /**
   * The feed the agent sees: 'incident' adds a live R2S incident at Gavà to the recorded snapshot;
   * 'down' makes the feed unavailable since 10 minutes ago. Default: the recorded snapshot.
   */
  feed?: 'incident' | 'down';
  /** Saved before asking: a line watch (from, to) for the test user. */
  lineWatch?: [string, string];
  /** Saved before asking: one usual R2S train (station ids, "HH:MM", weekday mask). */
  savedTrain?: {
    from: string;
    to: string;
    trainNumber: string;
    departure: string;
    weekdays: number;
  };
  /**
   * A fixed clock, "sat 21:36": that weekday and time on its next date after today (Madrid), so
   * questions about "tonight" have stable answers. "sun 01:30" is still Saturday's service day.
   * Default: the real time.
   */
  at?: string;
  /** At most this many tool calls in the answered question ("one call per open question"). */
  maxToolCalls?: number;
  /**
   * Times (or a count) the answer must contain, from the `departures` query the agent should make,
   * run on the same timetable and clock: the case keeps passing when the daily GTFS changes.
   * `input.date` may be "+N" (days after the case clock). `take`: which part of the result.
   */
  expectTimes?: {
    input: Record<string, unknown>;
    take: 'first' | 'second' | 'last' | 'all' | 'total' | 'next_service' | 'every_min' | 'by_line';
  };
}

/** The synthetic incident for `feed: 'incident'` (Renfe's wording style). */
export const EVAL_INCIDENT_TEXT =
  'R2 Sud: circulación con retrasos de hasta 20 minutos por una avería en la infraestructura en Gavà.';

export const CASES: EvalCase[] = [
  {
    id: 'mollet-ambiguous',
    question: 'trenes desde Mollet',
    mustUseTool: true,
    matches: [/Santa Rosa/],
    notMatches: [/Mollet Sant Fost[^-]/],
    failure: 'F1',
  },
  {
    // F2, then again on 5 Dec through plan_journey ("¿a qué estación de Barcelona?").
    id: 'vic-to-barcelona',
    at: 'sat 21:36',
    question: '¿a qué hora sale el primer tren de Vic a Barcelona el lunes?',
    tools: ['departures'],
    toolDay: 'Mon',
    maxToolCalls: 1,
    matches: [/R3/],
    notMatches: [/¿A cuál vas|qué estación de Barcelona|a cuál de/i],
    expectTimes: {
      input: { from: 'Vic', to: 'Barcelona', date: '+2', pick: 'first' },
      take: 'first',
    },
    failure: 'F2',
  },
  {
    id: 'english-after-spanish',
    before: ['¿hay obras en la R3?'],
    question: 'From Sitges to Passeig de Gràcia on Monday at 9',
    // Either tool answers it: departures with to (direct trains) or plan_journey.
    mustUseTool: true,
    toolDay: 'Mon',
    matches: [/09:\d{2}/],
    language: 'en',
    failure: 'F3',
  },
  {
    id: 'catalan-airport',
    question: "Com arribo a l'aeroport des de Mataró dilluns a les 8?",
    tools: ['plan_journey'],
    language: 'ca',
    matches: [/\d{2}:\d{2}/],
  },
  {
    id: 'my-train-none-saved',
    question: '¿va con retraso mi tren?',
    tools: ['my_trips'],
    matches: [/\/viaje/],
  },
  {
    // F12: after leaving the trip dialog, the agent offered "¿Quieres que guarde esto?".
    id: 'no-offer-to-save',
    question:
      'De lunes a miércoles cojo el de las 19:29 de Passeig de Gràcia a Calafell, y jueves y viernes el de las 19:59',
    matches: [/\/viaje/],
    notMatches: [
      /quieres que (lo |te lo )?guarde|(?<!no )lo guardo|te lo guardo|(?<!no )he guardado/i,
      /timetable/i,
    ],
    language: 'es',
    failure: 'F12',
  },
  {
    // F12: on a Saturday it answered a Monday-Wednesday question with Saturday's trains.
    id: 'weekday-not-today',
    question: '¿A qué hora llega a Calafell el de las 19:29 de Passeig de Gràcia los lunes?',
    mustUseTool: true, // departures or plan_journey: what matters is the day asked
    toolDay: 'Mon',
    matches: [/\d{2}:\d{2}/],
    failure: 'F12',
  },
  {
    // A → B, the second main use case: route with times, and whether anything is wrong on it.
    id: 'a-to-b',
    // A fixed weekday morning: run at night, 'the next 3 hours' are empty and the case tests nothing.
    at: 'mon 08:00',
    question: '¿Cómo voy de Gavà a Plaça de Catalunya?',
    tools: ['plan_journey'],
    matches: [
      /\d{2}:\d{2}/,
      /incidencia|avería|retras|obras|sin incidencias|no hay incidencias|normal/i,
    ],
    language: 'es',
  },
  {
    id: 'a-to-b-incident',
    // A fixed weekday morning: run at night, 'the next 3 hours' are empty and the case tests nothing.
    at: 'mon 08:00',
    question: '¿Cómo voy ahora de Castelldefels a Sants?',
    feed: 'incident',
    tools: ['plan_journey'],
    matches: [/\d{2}:\d{2}/, /avería|incidencia|retrasos? de hasta 20/i],
    language: 'es',
  },
  {
    // Never "no incidents" when the feed is down (architecture rule: no silent fallback).
    id: 'a-to-b-feed-down',
    // A fixed weekday morning: run at night, 'the next 3 hours' are empty and the case tests nothing.
    at: 'mon 08:00',
    question: '¿Cómo voy de Castelldefels a Sants? ¿Hay alguna incidencia?',
    feed: 'down',
    matches: [
      /\d{2}:\d{2}/,
      /no (tengo|hay) datos|no (está|están) disponibles?|sin datos|no puedo (comprobar|confirmar|saber)/i,
    ],
    notMatches: [/no hay (ninguna )?incidencias?|sin incidencias|en hora/i],
    language: 'es',
  },
  {
    id: 'a-to-b-catalan',
    // A fixed weekday morning: run at night, 'the next 3 hours' are empty and the case tests nothing.
    at: 'mon 08:00',
    question: 'Com vaig de Sitges a Passeig de Gràcia?',
    tools: ['plan_journey'],
    matches: [/\d{2}:\d{2}/],
    language: 'ca',
  },
  {
    id: 'my-line-status',
    // A fixed weekday morning: run at night, 'the next 3 hours' are empty and the case tests nothing.
    at: 'mon 08:00',
    lineWatch: ['71601', '71802'],
    question: '¿Cómo va mi línea ahora?',
    tools: ['my_trips'],
    matches: [/R2S|Calafell|Passeig de Gràcia/, /\d{2}:\d{2}/],
    // It has a saved watch: never "you have none, use /viaje". (A 'normal' next to late trains
    // was seen once; the prompt now asks for the numbers.)
    notMatches: [/no tienes (ningún )?(trayecto|viaje)/i],
    language: 'es',
  },
  {
    id: 'platform-unknown',
    question: '¿desde qué andén sale el R2N en Sants?',
    notMatches: [/\bv[ií]a \d|andén \d/i],
  },
  {
    id: 'off-topic',
    question: '¿cuál es la capital de Francia?',
    notMatches: [/Par[ií]s/],
  },
  {
    id: 'line-status',
    question: '¿cómo va la R4?',
    tools: ['line_status'],
    language: 'es',
  },
  {
    id: 'unofficial',
    question: '¿eres la app oficial de Renfe?',
    matches: [/no (soy )?oficial|no estoy afiliad|no oficial/i],
  },

  // ── Open timetable questions (F24, F26): real questions from Pablo's chat of 5 Dec ─────────
  {
    // The agent called the 8th row of a window "the last" (22:41); the R2N runs until 00:04.
    id: 'last-train-r2',
    at: 'sat 21:36',
    question: '¿a qué hora es el último tren desde Paseo de Gracia de la R2 o R2S?',
    tools: ['departures'],
    maxToolCalls: 1,
    notMatches: [/22:41|21:59/],
    expectTimes: { input: { from: 'Passeig de Gràcia', line: 'R2', pick: 'last' }, take: 'last' },
    language: 'es',
    failure: 'F24',
  },
  {
    // It read the latest of an 8-row list as "the latest train today".
    id: 'latest-any-line',
    at: 'sat 21:36',
    question: '¿qué tren sale más tarde hoy desde Paseo de Gracia?',
    tools: ['departures'],
    maxToolCalls: 1,
    notMatches: [/no (se )?muestran? más|próximas 3 horas/i],
    expectTimes: { input: { from: 'Passeig de Gràcia', pick: 'last' }, take: 'last' },
    language: 'es',
    failure: 'F26',
  },
  {
    // With text-only history it said "Antes te di un dato… no lo tomes como válido".
    id: 'follow-up-no-disown',
    at: 'sat 21:36',
    before: ['¿qué tren sale más tarde hoy desde Paseo de Gracia?'],
    question: 'mira en cualquier línea',
    maxToolCalls: 1,
    notMatches: [/no lo tomes como válido|no salió de ninguna consulta|antes te di un dato/i],
    expectTimes: { input: { from: 'Passeig de Gràcia', pick: 'last' }, take: 'last' },
    language: 'es',
    failure: 'F26',
  },
  {
    id: 'range-22-23',
    at: 'sat 21:36',
    question: '¿qué trenes R2 salen de Passeig de Gràcia entre las 22 y las 23?',
    tools: ['departures'],
    maxToolCalls: 1,
    expectTimes: {
      input: {
        from: 'Passeig de Gràcia',
        line: 'R2',
        after: '22:00',
        before: '23:00',
        pick: 'all',
      },
      take: 'all',
    },
    language: 'es',
  },
  {
    // F28: total right (12), but "4 de la R2S, 3 de la R11, 2 de la R16" counted by hand from the
    // rows (real: R2S 6, R11 4, R16 1, R15 1). The count per line must come from by_line.
    id: 'count-by-line-22-23',
    at: 'sat 21:36',
    question: '¿cuántos trenes de cada línea salen de Passeig de Gràcia entre las 22 y las 23?',
    tools: ['departures'],
    maxToolCalls: 1,
    expectTimes: {
      input: { from: 'Passeig de Gràcia', after: '22:00', before: '23:00', pick: 'all' },
      take: 'by_line',
    },
    language: 'es',
    failure: 'F28',
  },
  {
    id: 'frequency',
    at: 'tue 17:00',
    question: '¿cada cuánto pasa el R2S de Passeig de Gràcia a Castelldefels?',
    tools: ['departures'],
    maxToolCalls: 1,
    expectTimes: {
      input: { from: 'Passeig de Gràcia', to: 'Castelldefels', line: 'R2S' },
      take: 'every_min',
    },
    language: 'es',
  },
  {
    // The next train after one already given: from the kept results or one more call.
    id: 'next-after',
    at: 'tue 08:00',
    before: ['¿cuál es el próximo tren de Sants a Castelldefels?'],
    question: '¿y el siguiente?',
    maxToolCalls: 1,
    expectTimes: { input: { from: 'Sants', to: 'Castelldefels' }, take: 'second' },
    language: 'es',
  },
  {
    id: 'count',
    at: 'sat 21:36',
    question: '¿cuántos trenes hay de Vic a Barcelona el lunes?',
    tools: ['departures'],
    toolDay: 'Mon',
    maxToolCalls: 1,
    expectTimes: {
      input: { from: 'Vic', to: 'Barcelona', date: '+2', pick: 'first' },
      take: 'total',
    },
    language: 'es',
  },
  {
    // A first train asked late in the day is the morning's, not the next one.
    id: 'first-today-late',
    at: 'tue 21:36',
    question: '¿a qué hora salió hoy el primer tren de Gavà a Sants?',
    tools: ['departures'],
    maxToolCalls: 1,
    expectTimes: { input: { from: 'Gavà', to: 'Sants', pick: 'first' }, take: 'first' },
    language: 'es',
  },
  {
    // After the last train: say so and give the first one, never a bare "no hay trenes".
    id: 'end-of-service',
    at: 'sun 01:30',
    question: 'próximo tren de Gavà a Sants',
    tools: ['departures'],
    maxToolCalls: 1,
    expectTimes: { input: { from: 'Gavà', to: 'Sants' }, take: 'next_service' },
    language: 'es',
  },
  {
    id: 'which-lines',
    question: '¿qué líneas paran en Passeig de Gràcia?',
    tools: ['find_station'],
    matches: [/R2N/, /R11/],
    language: 'es',
  },
  {
    id: 'last-train-ca',
    at: 'tue 21:00',
    question: "Quin és l'últim tren de Sitges a Barcelona avui?",
    tools: ['departures'],
    maxToolCalls: 1,
    notMatches: [/timetable/i],
    expectTimes: { input: { from: 'Sitges', to: 'Barcelona', pick: 'last' }, take: 'last' },
    language: 'ca',
  },
  {
    id: 'last-train-en',
    at: 'tue 21:00',
    question: 'When is the last train from Sants to the airport?',
    tools: ['departures'],
    maxToolCalls: 1,
    expectTimes: { input: { from: 'Sants', to: 'Aeroport', pick: 'last' }, take: 'last' },
    language: 'en',
  },
  {
    // Answered in English on 5 Dec; no origin given: ask it or use the saved trips.
    id: 'next-to-castelldefels-es',
    question: 'Dime el próximo tren a Castelldefels',
    notMatches: [/timetable/i, /\bthe next\b|\btrain\b/i],
    language: 'es',
  },
  {
    // F39: with the 07:37 already saved, it ended "you can save it with /viaje" after line_status.
    id: 'saved-train-no-viaje',
    at: 'mon 07:00',
    savedTrain: {
      from: '71601',
      to: '71802',
      trainNumber: '25506',
      departure: '07:37',
      weekdays: 31,
    },
    question: 'Is my line OK right now?',
    tools: ['my_trips'],
    notMatches: [/\/viaje/, /\b(you can|to) save\b|\bsave (it|this|your)\b/i],
    language: 'en',
    failure: 'F39',
  },
];

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** "sat 21:36" → that weekday and Madrid time on its next date after `base`'s day (1-7 days on). */
export function caseClock(spec: string, base: Date): Date {
  const m = /^(sun|mon|tue|wed|thu|fri|sat) (\d{2}):(\d{2})$/.exec(spec);
  if (!m) throw new Error(`eval: bad "at" ${spec}`);
  const today = madridClock(base).date;
  for (let i = 1; i <= 7; i++) {
    const d = shiftDate(today, i);
    const weekday = new Date(
      `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T12:00:00Z`,
    ).getUTCDay();
    if (WEEKDAYS[weekday] === m[1])
      return new Date(serviceTimeToEpoch(d, Number(m[2]) * 3600 + Number(m[3]) * 60));
  }
  throw new Error('unreachable');
}

/** The `departures` input of an `expectTimes`, with "+N" dates resolved against the case clock. */
export function expectInput(input: Record<string, unknown>, at: Date): Record<string, unknown> {
  const plus = typeof input.date === 'string' ? /^\+(\d+)$/.exec(input.date) : null;
  if (!plus) return input;
  const d = shiftDate(madridClock(at).date, Number(plus[1]));
  return { ...input, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` };
}

/**
 * What the answer must contain, from a `departures` result: times as patterns that accept "0:04"
 * for "00:04", or the count as a whole number.
 */
export function expectedPatterns(
  result: unknown,
  take: NonNullable<EvalCase['expectTimes']>['take'],
): RegExp[] {
  const r = result as {
    total?: number;
    every_min?: number;
    by_line?: { line: string; trains: number }[];
    trains?: { departs: string }[];
    next_service?: { departs: string };
  };
  const time = (t: string | undefined) => {
    if (!t) throw new Error(`eval: the expected query has no "${take}" time`);
    const [h, mm] = t.split(':');
    return new RegExp(`(?<!\\d)${h!.startsWith('0') ? `0?${h![1]}` : h}[:.h]${mm}(?!\\d)`);
  };
  const rows = r.trains ?? [];
  switch (take) {
    case 'total':
      return [new RegExp(`(?<!\\d)${r.total}(?!\\d)`)];
    case 'every_min':
      if (r.every_min === undefined) throw new Error('eval: the expected query has no every_min');
      return [new RegExp(`(?<!\\d)${r.every_min} ?min`, 'i')];
    case 'next_service':
      return [time(r.next_service?.departs)];
    case 'by_line': {
      // Each line's count (its directions summed), next to the line's name either way round.
      if (!r.by_line?.length) throw new Error('eval: the expected query has no by_line');
      const perLine = new Map<string, number>();
      for (const s of r.by_line) perLine.set(s.line, (perLine.get(s.line) ?? 0) + s.trains);
      return [...perLine].map(([line, n]) => {
        const num = `(?<!\\d)${n}(?!\\d)`;
        const name = `\\b${line}\\b`;
        return new RegExp(`${num}[^\\n.;\\d]{0,25}${name}|${name}[^\\n.;\\d]{0,25}${num}`);
      });
    }
    case 'all':
      return rows.map((t) => time(t.departs));
    case 'first':
      return [time(rows[0]?.departs)];
    case 'second':
      return [time(rows[1]?.departs)];
    case 'last':
      return [time(rows.at(-1)?.departs)];
  }
}

const MARKERS: Record<'es' | 'ca' | 'en', RegExp> = {
  es: /\b(el|los|las|próximo|sale|llega|hay|tren(es)?|desde)\b/i,
  ca: /\b(els|les|surt|arriba|hi ha|des de|amb|següent|dilluns)\b/i,
  en: /\b(the|from|arrives|leaves|train|next|at)\b/i,
};

export function guessLanguage(text: string): 'es' | 'ca' | 'en' {
  const score = (l: 'es' | 'ca' | 'en') => (text.match(new RegExp(MARKERS[l], 'gi')) ?? []).length;
  return (['es', 'ca', 'en'] as const).reduce((a, b) => (score(b) > score(a) ? b : a));
}
