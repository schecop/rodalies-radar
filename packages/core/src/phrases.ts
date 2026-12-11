/**
 * How commuters write days, times and trips, in Spanish, Catalan and English: "de lunes a
 * miércoles", "L, X y V", "dilluns i dimecres", "weekends", "todos menos el viernes", "7 y media",
 * "8 menos cuarto", "6 de la tarde", "de Gavà a Sants a las 8 entre semana".
 *
 * Deterministic and strict on purpose: a phrase either parses to one clear answer or returns null
 * (the bot then asks with buttons). A question that happens to mention a day ("¿hay tren el
 * lunes?") is not a weekday answer.
 */
import { findStations, type StationMatch } from './stations.ts';
import type { Network } from './network.ts';
import { RODALIES } from './network.ts';
import type { Station } from './static.ts';
import { madridClock, shiftDate } from './departures.ts';
import { weekdayBit } from './commute.ts';

/** Lowercase, no accents, apostrophes and punctuation as spaces (keeps ':' '.' '-' for times and ranges). */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’'`´]/g, ' ')
    .replace(/[¿?¡!;"«»()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------------------------
// Weekdays. Bitmask: Monday = 1 … Sunday = 64 (as in Commute.weekdays).

const DAY_WORDS: Record<string, number> = {};
const addDays = (names: string[][]) =>
  names.forEach((words, i) => words.forEach((w) => (DAY_WORDS[w] = 1 << i)));
addDays([
  ['lunes', 'lun', 'dilluns', 'dl', 'monday', 'mon', 'mondays'],
  ['martes', 'mar', 'dimarts', 'dt', 'tuesday', 'tue', 'tues', 'tuesdays'],
  ['miercoles', 'mie', 'mier', 'dimecres', 'dc', 'wednesday', 'wed', 'wednesdays'],
  ['jueves', 'jue', 'dijous', 'dj', 'thursday', 'thu', 'thur', 'thurs', 'thursdays'],
  ['viernes', 'vie', 'divendres', 'dv', 'friday', 'fri', 'fridays'],
  ['sabado', 'sabados', 'sab', 'dissabte', 'dissabtes', 'ds', 'saturday', 'sat', 'saturdays'],
  ['domingo', 'domingos', 'dom', 'diumenge', 'diumenges', 'dg', 'sunday', 'sun', 'sundays'],
]);
/** One-letter Spanish initials, only accepted when the whole answer is initials ("L-V", "L X V"). */
const INITIALS: Record<string, number> = { l: 1, m: 2, x: 4, j: 8, v: 16, s: 32, d: 64 };

/** Multi-word sets, longest first. */
const DAY_SETS: [RegExp, number][] = [
  [
    /\b(todos los dias|cada dia|a diario|diario|diariamente|tots els dies|cada dia|every ?day|daily|all week|toda la semana|tota la setmana)\b/g,
    127,
  ],
  [/\b(fines? de semana|finde|findes|caps? de setmana|weekends?)\b/g, 96],
  [
    /\b(entre semana|dias laborables|laborables|laborable|dias de diario|de diario|feiners|dies feiners|entre setmana|weekdays|working days|workdays)\b/g,
    31,
  ],
];
const RANGE = new Set([
  'a',
  'al',
  'hasta',
  'fins',
  'to',
  'through',
  'thru',
  'till',
  'until',
  '-',
  'hacia',
]);
const LIST = new Set(['y', 'e', 'i', 'and', ',', '/', '+']);
const EXCEPT = new Set(['menos', 'excepto', 'salvo', 'except', 'menys', 'excepte', 'sin', 'but']);
/** Words that can surround a days answer without changing it. */
const FILLER = new Set([
  'de',
  'del',
  'los',
  'las',
  'el',
  'la',
  'els',
  'les',
  'the',
  'on',
  'only',
  'just',
  'solo',
  'solamente',
  'nomes',
  'sols',
  'tambien',
  'tambe',
  'also',
  'dias',
  'dia',
  'dies',
  'days',
  'day',
  'cada',
  'every',
  'todos',
  'tots',
  'all',
  'en',
  'realidad',
  'mejor',
  'pues',
  'vale',
  'ok',
  'si',
  'lo',
  'cojo',
  'agafo',
  'voy',
  'vaig',
  'trabajo',
  'treballo',
  'curro',
  'semana',
  'setmana',
  'week',
  'from',
  'desde',
  'des',
  'por',
  'per',
  'que',
  'es',
  'son',
  'perdon',
  'perdo',
  'sorry',
  'quiero',
  'vull',
  'cambia',
  'cambiar',
  'canvia',
  'canviar',
  'change',
  'it',
  'to',
  'a',
  'mismo',
  'mateix',
  'mis',
  'meus',
  'my',
  'ponlo',
  'ponme',
  'posa',
  'para',
  'nada',
  'mas',
  'any',
  'no',
  'sino',
  'nope',
]);

function dayTokens(text: string): string[] {
  return normalizeText(text)
    .replace(/([,/+])/g, ' $1 ')
    .replace(/(\p{L})-(\p{L})/gu, '$1 - $2')
    .replace(/\./g, ' ')
    .split(' ')
    .filter(Boolean);
}

// ---------------------------------------------------------------------------------------------
// One-off dates: "hoy", "mañana", "demà", "pasado mañana", "el 12", "el martes 8", "12/12",
// "el 12 de diciembre", "December 12". A trip with a date is watched that day only (ADR-0006).

/** Relative days, as days from today (Madrid date). */
const RELATIVE_DAYS: Record<string, number> = {
  hoy: 0,
  avui: 0,
  today: 0,
  tonight: 0,
  manana: 1,
  dema: 1,
  tomorrow: 1,
  'pasado manana': 2,
  'passat dema': 2,
  'the day after tomorrow': 2,
  'day after tomorrow': 2,
};
/**
 * "mañana" also means "morning": "por la mañana", "de mañana", "esta mañana", "al matí" are a
 * part of the day, not tomorrow (F30). They become one placeholder token, which still counts as
 * an unknown word, as "mañana" did before.
 */
const MORNING =
  /\b(?:(?:por|de|a|en|para) la manana|esta manana|la manana|de manana|(?:al|pel|del|de|aquest) mati|in the morning|this morning)\b/g;

const MONTHS: Record<string, number> = {};
[
  ['enero', 'ene', 'gener', 'january', 'jan'],
  ['febrero', 'febrer', 'february', 'feb'],
  ['marzo', 'marc', 'march'],
  ['abril', 'april', 'apr'],
  ['mayo', 'maig', 'may'],
  ['junio', 'juny', 'june', 'jun'],
  ['julio', 'juliol', 'july', 'jul'],
  ['agosto', 'agost', 'august', 'aug', 'ago'],
  ['septiembre', 'setiembre', 'setembre', 'september', 'sept', 'sep'],
  ['octubre', 'october', 'oct'],
  ['noviembre', 'novembre', 'november', 'nov'],
  ['diciembre', 'desembre', 'december', 'dic', 'dec'],
].forEach((words, i) => words.forEach((w) => (MONTHS[w] = i + 1)));

const byLength = (words: string[]) => [...words].sort((a, b) => b.length - a.length).join('|');
const MONTH_ALT = byLength(Object.keys(MONTHS));
const WEEKDAY_ALT = byLength(Object.keys(DAY_WORDS).filter((w) => w.length > 2));
const RELATIVE_ALT = byLength(Object.keys(RELATIVE_DAYS)).replaceAll(' ', '\\s+');
/** Words before a day number that make it a date: "el 12", "el día 12", "the 12th". */
const DATE_PREFIX = String.raw`(?:(?:el|the|on|dia|day|per|para|for)\s+)*`;
const ORDINAL = String.raw`(?:st|nd|rd|th|o|er)?`;
/** A day number that is not a time: not "8:10", "8h", "8 de la tarde", "8 y media". */
const NOT_TIME = String.raw`(?![\d\p{L}])(?!\s*[:.h]\s*\d)(?!\s*(?:h|am|pm|de la|del mati|y media|y cuarto|menos|i mitja|i quart|menys)(?![\p{L}]))`;

const DATE_PATTERNS: { re: RegExp; parts: (m: RegExpExecArray) => DateParts }[] = [
  {
    // "el martes 8 de diciembre", "12 de desembre", "12 d'agost de 2027", "8 dec".
    re: new RegExp(
      String.raw`(?<![\p{L}\d])${DATE_PREFIX}(?:(${WEEKDAY_ALT})\s+)?(\d{1,2})${ORDINAL}\s+(?:de\s+|d\s+|of\s+)?(${MONTH_ALT})(?![\p{L}])(?:\s+(?:de\s+|del\s+)?(\d{4}))?`,
      'gu',
    ),
    parts: (m) => ({ weekday: m[1], day: m[2]!, month: m[3], year: m[4] }),
  },
  {
    // "December 12", "on Tuesday, Dec 8th".
    re: new RegExp(
      String.raw`(?<![\p{L}\d])${DATE_PREFIX}(?:(${WEEKDAY_ALT})\s*,?\s+)?(${MONTH_ALT})\s+(\d{1,2})${ORDINAL}(?![\p{L}\d])(?:\s*,?\s+(\d{4}))?`,
      'gu',
    ),
    parts: (m) => ({ weekday: m[1], month: m[2], day: m[3]!, year: m[4] }),
  },
  {
    // "12/12", "el 8/12/2026".
    re: new RegExp(
      String.raw`(?<![\p{L}\d/])${DATE_PREFIX}(\d{1,2})\s*/\s*(\d{1,2})(?:\s*/\s*(\d{2,4}))?(?![\d/])`,
      'gu',
    ),
    parts: (m) => ({ day: m[1]!, monthNumber: m[2], year: m[3] }),
  },
  {
    // "el martes 8", "dimarts 8", "Tuesday 8th" (not "de lunes a viernes 8").
    re: new RegExp(
      String.raw`(?<![\p{L}\d])(?<!\b(?:a|al|hasta|to|fins|till|until|-)\s)${DATE_PREFIX}(${WEEKDAY_ALT})\s+(?:(?:dia|day|the)\s+)?(\d{1,2})${ORDINAL}${NOT_TIME}`,
      'gu',
    ),
    parts: (m) => ({ weekday: m[1], day: m[2]! }),
  },
  {
    // "el 12", "el día 12", "dia 12", "the 12th".
    re: new RegExp(
      String.raw`(?<![\p{L}\d])(?:el\s+dia|el|dia|day|the|on\s+the)\s+(\d{1,2})${ORDINAL}${NOT_TIME}`,
      'gu',
    ),
    parts: (m) => ({ day: m[1]! }),
  },
];
/** "hoy", "mañana" (but not the "mañana" of "por la mañana"), "demà", "pasado mañana". */
const RELATIVE_RE = new RegExp(
  String.raw`(?<!\b(?:la|de|esta|aquesta|of|this)\s)(?<![\p{L}])(${RELATIVE_ALT})(?![\p{L}])(?:\s+mismo)?`,
  'gu',
);

interface DateParts {
  day: string;
  month?: string | undefined;
  monthNumber?: string | undefined;
  year?: string | undefined;
  weekday?: string | undefined;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const isoOf = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;
function validDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * The next date (from `today`, "YYYYMMDD", included) that fits the parts: "el 5" on the 6th is
 * next month's 5th, "el 2 de enero" in December is next year's, "el martes 8" is the next
 * Tuesday the 8th. Null when nothing fits (31 February, a 13th month).
 */
function resolveDate(p: DateParts, today: string): string | null {
  const ty = Number(today.slice(0, 4));
  const tm = Number(today.slice(4, 6));
  const day = Number(p.day);
  const month = p.month ? MONTHS[p.month] : p.monthNumber ? Number(p.monthNumber) : undefined;
  const year = p.year ? (p.year.length === 2 ? 2000 + Number(p.year) : Number(p.year)) : undefined;
  const weekday = p.weekday ? DAY_WORDS[p.weekday] : undefined;
  if (day < 1 || day > 31 || (month !== undefined && (month < 1 || month > 12))) return null;
  const fits = (y: number, m: number) => {
    if (!validDate(y, m, day)) return false;
    const ymd = `${y}${pad2(m)}${pad2(day)}`;
    if (year === undefined && ymd < today) return false;
    return weekday === undefined || weekdayBit(ymd) === weekday;
  };
  if (year !== undefined && month !== undefined) {
    return fits(year, month) ? isoOf(year, month, day) : null;
  }
  for (let i = 0; i < 8 * 12; i++) {
    const y = month !== undefined ? ty + i : ty + Math.floor((tm - 1 + i) / 12);
    const m = month !== undefined ? month : ((tm - 1 + i) % 12) + 1;
    if (month !== undefined && i > 8) break;
    if (fits(y, m)) return isoOf(y, m, day);
  }
  return null;
}

/**
 * Takes the one-off dates out of a normalised text: each becomes the token "onedate". `today` is
 * the Madrid date ("YYYYMMDD"). `invalid` when a date was written but none fits ("el 31 de
 * febrero", "el lunes 8" when no Monday 8th is near).
 */
export function takeDates(
  norm: string,
  today: string,
): { dates: string[]; rest: string; invalid: boolean } {
  const dates: string[] = [];
  let invalid = false;
  let s = norm;
  for (const { re, parts } of DATE_PATTERNS) {
    s = s.replace(re, (...args: unknown[]) => {
      const m = args.slice(0, -2) as unknown as RegExpExecArray;
      const date = resolveDate(parts(m), today);
      if (date) dates.push(date);
      else invalid = true;
      return ' onedate ';
    });
  }
  s = s.replace(RELATIVE_RE, (_w, word: string) => {
    const days = RELATIVE_DAYS[word.replace(/\s+/g, ' ')]!;
    const d = shiftDate(today, days);
    dates.push(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`);
    return ' onedate ';
  });
  return { dates: [...new Set(dates)].sort(), rest: s.replace(/\s+/g, ' ').trim(), invalid };
}

/** "2026-12-06" → "20261206" (a GTFS service date). */
export const serviceDateOf = (iso: string) => iso.replaceAll('-', '');

/**
 * Whether a one-off date cannot be watched: before today (Madrid) or outside the timetable's
 * calendar (Renfe publishes a few weeks ahead).
 */
export function dateOutOfRange(
  iso: string,
  calendar: { firstServiceDate: string | null; lastServiceDate: string | null },
  now: Date,
): boolean {
  const d = serviceDateOf(iso);
  if (d < madridClock(now).date) return true;
  if (calendar.firstServiceDate && d < calendar.firstServiceDate) return true;
  return Boolean(calendar.lastServiceDate && d > calendar.lastServiceDate);
}

const WEEKDAY_SINGULAR = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
const MONTH_NAMES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** "2026-12-06" → "el domingo 6 de diciembre". */
export function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const bit = weekdayBit(`${y}${pad2(m)}${pad2(d)}`);
  return `el ${WEEKDAY_SINGULAR[Math.log2(bit)]} ${d} de ${MONTH_NAMES[m - 1]}`;
}

/** The days of a saved trip: "solo el domingo 6 de diciembre", or "de lunes a viernes". */
export function formatTripDays(weekdays: number, onDate?: string | null): string {
  return onDate ? `solo ${formatDate(onDate)}` : formatWeekdays(weekdays);
}

/**
 * A days answer: weekly days ("de lunes a viernes", `dates` empty), or one-off dates ("hoy",
 * "mañana", "el 12", "el martes 8": `dates` as "YYYY-MM-DD", `weekdays` their weekdays). Dates
 * need `now` (Madrid date); without it they are unknown words, as before. Mixing a date with
 * weekly days ("hoy y los lunes") is not a clear answer: null.
 */
export function parseDayAnswer(
  text: string,
  now?: Date,
): { weekdays: number; dates: string[] } | null {
  if (/\?/.test(text)) return null;
  let norm = normalizeText(text);
  let dates: string[] = [];
  if (norm && now) {
    const taken = takeDates(norm, madridClock(now).date);
    if (taken.invalid) return null;
    dates = taken.dates;
    norm = taken.rest.replace(MORNING, ' partofday ').replace(/\s+/g, ' ').trim();
  }
  if (dates.length) {
    if (norm.split(' ').length > 14) return null;
    let unknown = 0;
    for (const tok of dayTokens(norm)) {
      if (tok === 'onedate' || LIST.has(tok) || FILLER.has(tok)) continue;
      if (DAY_WORDS[tok] !== undefined || INITIALS[tok] !== undefined) return null;
      unknown++;
    }
    if (unknown > 1 || DAY_SETS.some(([re]) => new RegExp(re.source).test(` ${norm} `))) {
      return null;
    }
    const weekdays = dates.reduce((m, d) => m | weekdayBit(serviceDateOf(d)), 0);
    return { weekdays, dates };
  }
  const weekly = parseWeeklyDays(norm);
  return weekly === null ? null : { weekdays: weekly, dates: [] };
}

/** Weekly days in a normalised answer, as a bitmask, or null. */
function parseWeeklyDays(norm: string): number | null {
  if (!norm || norm.split(' ').length > 14) return null;

  // Compact initials: "LMXJV", "L-V", "L X V", "L,X,V".
  const compact = norm.replace(/[\s,]/g, '');
  if (
    /^[lmxjvsd](-[lmxjvsd])?$/.test(compact) ||
    /^[lmxjvsd]{2,7}$/.test(compact) ||
    /^([lmxjvsd]\s*[,y]?\s*)+$/.test(norm)
  ) {
    const m = /^([lmxjvsd])-([lmxjvsd])$/.exec(compact);
    if (m) return range(INITIALS[m[1]!]!, INITIALS[m[2]!]!);
    let mask = 0;
    for (const ch of compact.replace(/y/g, '')) mask |= INITIALS[ch] ?? 0;
    if (mask) return mask;
  }

  // Sets ("entre semana") become placeholder tokens.
  let s = ` ${norm} `;
  for (const [re, mask] of DAY_SETS) s = s.replace(re, ` #${mask} `);
  const tokens = dayTokens(s.replace(/#(\d+)/g, 'set$1'));

  let include = 0;
  let exclude = 0;
  let excepting = false;
  let pendingRange: number | null = null;
  let last: number | null = null;
  let unknown = 0;
  let any = false;
  let everyWord = false;

  const add = (mask: number) => {
    any = true;
    if (excepting) exclude |= mask;
    else include |= mask;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const set = /^set(\d+)$/.exec(tok);
    const day = set ? Number(set[1]) : DAY_WORDS[tok];
    if (day !== undefined) {
      if (pendingRange !== null && last !== null && !set) {
        add(range(last, day));
        pendingRange = null;
      } else add(day);
      last = set ? null : day;
      continue;
    }
    if (RANGE.has(tok) && last !== null) {
      // "lunes a viernes", but not the "a" of "a las 8".
      const next = tokens[i + 1];
      const after = next === 'el' || next === 'la' || next === 'los' ? tokens[i + 2] : next;
      if (after && DAY_WORDS[after] !== undefined) {
        // Undo the single day just added: the range replaces it.
        if (excepting) exclude &= ~last;
        else include &= ~last;
        pendingRange = last;
        continue;
      }
    }
    if (EXCEPT.has(tok)) {
      excepting = true;
      last = null;
      continue;
    }
    if (tok === 'todos' || tok === 'tots' || tok === 'all' || tok === 'every') everyWord = true;
    if (LIST.has(tok) || FILLER.has(tok)) continue;
    unknown++;
  }
  if (!any || unknown > 1) return null;
  // "menos el viernes" alone: from a commuter's week; "todos menos el viernes": from all seven.
  if (!include && exclude) include = everyWord ? 127 : 31;
  const mask = include & ~exclude;
  return mask > 0 ? mask : null;
}

/**
 * The weekdays a short answer names, as a bitmask, or null when it does not clearly name days.
 * "lunes a miércoles" → 7, "L, X y V" → 21, "todos menos el viernes" → 111, "weekends" → 96.
 * With `now`, a date ("hoy", "mañana", "el 12") names that date's weekday (see parseDayAnswer).
 */
export function parseWeekdays(text: string, now?: Date): number | null {
  return parseDayAnswer(text, now)?.weekdays ?? null;
}

/** Whether a message talks about days at all ("lunes", "entre semana", "L-V"), parsed or not. */
export function mentionsDays(text: string): boolean {
  const norm = ` ${normalizeText(text)} `;
  if (DAY_SETS.some(([re]) => new RegExp(re.source).test(norm))) return true;
  return dayTokens(norm).some((tok) => DAY_WORDS[tok] !== undefined && tok.length > 2);
}

/** Days from `a` to `b` inclusive (bits), wrapping past Sunday: viernes a lunes → V S D L. */
function range(a: number, b: number): number {
  let mask = 0;
  let bit = a;
  for (let i = 0; i < 7; i++) {
    mask |= bit;
    if (bit === b) break;
    bit = bit === 64 ? 1 : bit << 1;
  }
  return mask;
}

const DAY_NAMES = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados', 'domingos'];
export const DAY_INITIALS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

/** "de lunes a viernes", "todos los días", "los lunes, miércoles y viernes", "de lunes a miércoles". */
export function formatWeekdays(mask: number): string {
  if (mask === 127) return 'todos los días';
  if (mask === 96) return 'los fines de semana';
  const days = DAY_NAMES.filter((_, i) => mask & (1 << i));
  // A run of three or more consecutive days, also across Sunday: "de domingo a jueves".
  const name = (i: number) => (i < 5 ? DAY_NAMES[i]! : DAY_NAMES[i]!.slice(0, -1));
  const count = days.length;
  for (let start = 0; start < 7 && count >= 3 && count < 7; start++) {
    if (!(mask & (1 << start)) || mask & (1 << ((start + 6) % 7))) continue;
    let n = 0;
    while (n < 7 && mask & (1 << ((start + n) % 7))) n++;
    if (n === count) return `de ${name(start)} a ${name((start + n - 1) % 7)}`;
  }
  if (days.length === 1) return `los ${days[0]}`;
  return `los ${days.slice(0, -1).join(', ')} y ${days.at(-1)}`;
}

// ---------------------------------------------------------------------------------------------
// Times of day.

const NUMBER_WORDS: Record<string, number> = {
  una: 1,
  uno: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  onze: 11,
  dotze: 12,
  quatre: 4,
  cinc: 5,
  sis: 6,
  set: 7,
  vuit: 8,
  nou: 9,
  deu: 10,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

/**
 * The time of day in a short answer, in minutes after midnight, or null. Accepts "7:50", "07.50",
 * "7h50", "750", "a las 8", "sobre las 7 y media", "8 menos cuarto", "6 de la tarde", "7pm",
 * "19h", "las siete y cuarto". Ignores line names and train numbers ("la R2 a las 7:50" → 7:50).
 */
export function parseTimeOfDay(text: string): number | null {
  let s = normalizeText(text)
    .replace(/\b(?:r\d{1,2}[a-z]?|rg\d|rt\d|rl\d)\b/g, ' ') // line names
    .replace(/\b\d{5,}\b/g, ' ') // train numbers
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/(?<=^|\b(?:las|la|les|a|at|sobre|around) )(\p{L}+)(?!\p{L})/gu, (w) =>
    NUMBER_WORDS[w] !== undefined ? String(NUMBER_WORDS[w]) : w,
  );
  let h: number;
  let min = 0;
  const hm = /\b(\d{1,2})\s*[:.h]\s*(\d{2})\b/.exec(s) ?? /^(\d{1,2}) (\d{2})$/.exec(s);
  const compact = /^(\d{1,2})(\d{2})\s*h?$/.exec(s);
  if (hm ?? compact) {
    const m = (hm ?? compact)!;
    h = Number(m[1]);
    min = Number(m[2]);
  } else {
    const m = /(?<!\d)(\d{1,2})(?!\d)/.exec(s);
    if (!m) return /\b(?:mediodia|migdia|noon)\b/.test(s) ? 12 * 60 : null;
    h = Number(m[1]);
    const rest = s.slice(m.index + m[0].length);
    if (/^\s*(?:y media|i mitja|y treinta)\b/.test(rest) || /\bhalf past\b/.test(s)) min = 30;
    else if (/^\s*(?:y cuarto|i quart)\b/.test(rest) || /\bquarter past\b/.test(s)) min = 15;
    else if (/^\s*(?:menos cuarto|menys quart)\b/.test(rest) || /\bquarter to\b/.test(s)) {
      h -= 1;
      min = 45;
    } else {
      const less = /^\s*(?:menos|menys) (\d{1,2})\b/.exec(rest);
      const plus = /^\s*(?:y|i) (\d{1,2})\b/.exec(rest);
      if (less) {
        h -= 1;
        min = 60 - Number(less[1]);
      } else if (plus) min = Number(plus[1]);
    }
  }
  const pm = /(?<![a-z])(?:pm|p m|tarde|tarda|noche|nit|evening|afternoon|night)\b/.test(s);
  if (pm && h < 12) h += 12;
  if (/(?<![a-z])(?:am|a m)\b/.test(s) && h === 12) h = 0;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

// ---------------------------------------------------------------------------------------------
// A whole trip in one message: "de Gavà a Sants a las 8 de lunes a viernes".

export interface TripRequest {
  /** What is left once time and days are taken out: one station, or "A a B". */
  route: string;
  minutes: number | null;
  weekdays: number | null;
  /** "de 7 a 9", "por las mañanas", "todo el día": a line watch's time windows. */
  windows: TimeWindow[] | 'all' | null;
  /** 'line': "toda la línea", "sin hora fija", "a distintas horas": watch the section, not a train. */
  mode: 'line' | null;
  /** A line named in the message ("la R2 Sud" → "R2S"), if any. */
  line: string | null;
  /**
   * One-off dates named ("hoy", "mañana", "el 12": "YYYY-MM-DD", Madrid), only with `now`. Empty
   * for a weekly trip. More than one is the caller's to refuse.
   */
  dates: string[];
}

const ROUTE_SEP = /\s+(?:a|al|hasta|hacia|fins a|fins|cap a|to|-|–|—)\s+|\s*(?:->|=>|→|>)\s*/g;
const DAY_ALTERNATIVES = [
  ...Object.keys(DAY_WORDS).filter((w) => w.length > 2),
  'entre semana',
  'laborables',
  'fines? de semana',
  'finde',
  'weekends?',
  'weekdays',
  'todos los dias',
  'cada dia',
  'tots els dies',
  'feiners',
  'caps? de setmana',
  'every ?day',
  'daily',
  '[lmxjvsd] ?- ?[lmxjvsd]',
  '[lmxjvsd](?: ?, ?[lmxjvsd])+(?: y [lmxjvsd])?',
];
const DAYS_SPAN = new RegExp(
  `(?:^|\\s)((?:de |los |las |el |els |cada |solo |only |on |todos |tots )*(?:${DAY_ALTERNATIVES.join('|')})\\b.*)$`,
);
const TIME_SPAN =
  /(?:^|\s)((?:a las|a la|a les|sobre las|hacia las|cap a les|at|around)?\s*\d{1,2}(?:\s*[:.h]\s*\d{2})?\s*(?:h|am|pm)?(?:\s+(?:y media|y cuarto|menos cuarto|i mitja|i quart|(?:y|i|menos|menys) \d{1,2}(?!\s*[:.h]?\d)|de la (?:manana|tarde|noche|tarda|nit)|del mati))?)(?=[\s,.]|$)/;

// F40: "quiero darle seguimiento a la R7 entre…", "vull fer el seguiment de…", "I want to track…",
// "¿puedes avisarme de…": the request to be kept informed, said before the trip. Normalised text.
const WATCH_VERB =
  // seguimiento / seguiment, with its verb: "darle seguimiento a", "fer el seguiment de"
  '(?:(?:dar|darle|darles|hacer|hacerle|hazle|haz|llevar|tener|fer|fer li|fes|fes li|donar|donar li|portar)\\s+)?(?:un |el |l )?(?:seguimiento|seguiment)|' +
  'seguir(?:la|le|lo|me)?|sigue(?:me|s)?|sigas|segueix(?:i|in|me| m)?|seguim|' +
  'vigila(?:r|rla|rle|rme|me|s| m)?|vigiles|vigilis|vigilar m|' +
  'avisa(?:r|rme|me|s| m)?|avisar m|avises|avisis|notifica(?:r|rme|me| m)?|alerta(?:r|rme|me| m)?|' +
  'informa(?:r|rme|me| m)?|mantenme informado|mantingues me informat|' +
  'monitoriza(?:r|rla)?|monitoritza(?:r)?|controla(?:r|rla|me)?|' +
  'track|watch|follow|monitor|keep an eye on|keep me (?:posted|updated|informed)|alert me|notify me|warn me|let me know';
const WATCH_PREAMBLE = new RegExp(
  '^(?:(?:hola|hi|hey|buenas|bon dia|buenos dias|oye|ey|porfa|por favor|si us plau|sisplau|please)[\\s,]+)*' +
    '(?:(?:puedes|podrias|pots|podries|can you|could you|would you)\\s+)?' +
    '(?:(?:yo |jo )?(?:quiero|quisiera|me gustaria|necesito|vull|voldria|m agradaria|necessito|' +
    'i want|i d like|i would like|i need|i wanna)(?: you)?(?: to)?\\s+)?' +
    '(?:que\\s+)?(?:(?:me|em|m)\\s+)?' +
    `(?:${WATCH_VERB})` +
    '(?:\\s+(?:a|al|de|del|d|sobre|en|on|about|of|for|si hay|si hi ha))?\\b\\s*',
);
/**
 * "entre Calafell y Passeig de Gràcia" → "calafell a passeig de gracia". "y" and "and" never occur
 * inside a station name, so the first one is the cut (F40: "entre Fabra i Puig y Cerdanyola"). A
 * Catalan "i" can ("Fabra i Puig i Cerdanyola"): with one it is the cut; with several the text
 * stays "entre …" and `resolveRoute` tries each.
 */
function betweenToRoute(s: string): string {
  const m = /^(?:entre|between)\s+/.exec(s);
  if (!m) return s;
  const body = s.slice(m[0].length);
  const cut =
    /\s+(?:y|and)\s+/.exec(body) ??
    (body.match(/\s+i\s+/g)?.length === 1 ? /\s+i\s+/.exec(body) : null);
  return cut ? `${body.slice(0, cut.index)} a ${body.slice(cut.index + cut[0].length)}` : s;
}

/** Watch words that mean following a section ("seguimiento", "track"), not one train. */
const FOLLOW_WORD = /\b(?:segui|sigue|sigas|segueix|seguim|follow|track|monitor|keep an eye)/;

/**
 * Takes a trip written in one message apart: "guarda mi tren de Gavà a Sants a las 8 de lunes a
 * viernes" → route "gava a sants", 08:00, Monday-Friday. Stations are matched by `resolveRoute`.
 */
export function parseTripRequest(text: string, now?: Date): TripRequest {
  const watch = WATCH_PREAMBLE.exec(normalizeText(text));
  let s = normalizeText(text)
    .slice(watch?.[0].length ?? 0)
    .replace(
      /^(?:guarda(?:me)?|guardar|apunta(?:me)?|anade|desa(?:m)?|save|vigila(?:me)?|avisame|avisa(?:m)?)\b\s*/,
      '',
    )
    .replace(/^(?:voy|vaig|cojo|agafo|salgo|surto|i go|i take|suelo ir|solc anar)\s+/, '')
    .replace(
      /^(?:mi|el meu|my)\s+(?:tren|trayecto|viaje|trajecte|train|trip|commute)\b\s*(?:es|is|habitual)?\s*/,
      '',
    )
    .replace(/^(?:el|un)?\s*(?:tren|trayecto|viaje|trajecte)\b\s*/, '')
    .trim();
  const line = lineMentioned(s);
  let mode: 'line' | null =
    LINE_MODE.test(s) ||
    (watch !== null && /\b(?:sigue|seguir|segueix|follow|monitoriza)\b/.test(watch[0])) ||
    /^(?:sigue|seguir|segueix|follow|monitoriza|quiero seguir|vull seguir)\b/.test(s) ||
    /^(?:toda |tota |the )?(?:la |el )?(?:linea|linia|line|tramo|tram)\b/.test(s)
      ? 'line'
      : null;
  s = s
    .replace(LINE_MODE_G, ' ')
    .replace(
      /^(?:sigue(?:me)?|seguir|segueix|follow|monitoriza(?:r)?|vigila(?:r)?|quiero seguir|vull seguir)\b\s*/,
      '',
    )
    .replace(LINE_NAME_G, ' ')
    .replace(
      /^\s*(?:toda |tota |the )?(?:la |el |l )?(?:linea|linia|line|tramo|tram|section)\b\s*/,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();
  // Dates first: "mañana" must not read as "por las mañanas" (a window), nor "el 12" as a time.
  let dates: string[] = [];
  if (now) {
    const taken = takeDates(s, madridClock(now).date);
    dates = taken.dates;
    s = taken.rest
      .replace(/\bonedate\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const win = takeWindows(s);
  s = win.rest;
  let weekdays: number | null = null;
  const days = DAYS_SPAN.exec(s);
  if (days) {
    const parsed = parseWeekdays(days[1]!);
    if (parsed !== null) {
      weekdays = parsed;
      s = s.slice(0, days.index).trim();
    }
  }
  let minutes: number | null = null;
  const time = TIME_SPAN.exec(s);
  if (time && /\d/.test(time[1]!)) {
    const parsed = parseTimeOfDay(time[1]!);
    if (parsed !== null) {
      minutes = parsed;
      s = `${s.slice(0, time.index)} ${s.slice(time.index + time[0].length)}`.trim();
    }
  }
  s = s
    .replace(/[\s,.]+$/, '')
    .replace(/\s+(?:a las|a la|a les|sobre las|at|las|y|i|and)$/, '')
    .replace(/^(?:de|desde|des de|from|del)\s+/, '')
    .replace(/[\s,.]+$/, '')
    .trim();
  s = betweenToRoute(s);
  // A line named with no time ("la R2 Sud de Gavà a Sants"): the commuter follows the line.
  if (line && minutes === null) mode = 'line';
  // "quiero darle seguimiento de Gavà a Sants" with no time: the section too. With a time ("track
  // my train at 8") it stays one train.
  if (watch && FOLLOW_WORD.test(watch[0]) && minutes === null) mode = 'line';
  return { route: s, minutes, weekdays, windows: win.windows, mode, line, dates };
}

// ---------------------------------------------------------------------------------------------
// Language of a message (Spanish, Catalan, English), for the agent's reply. Words that only one
// of the three uses; null when unsure (the model then decides).

const LANGUAGE_WORDS: Record<'es' | 'ca' | 'en', Set<string>> = {
  es: new Set(
    'como cuando donde que voy hay sale salen llega llegan hoy manana proximo proxima desde hasta tengo puedo quiero ir el los esta estan va van tren trenes ahora retraso retrasos lunes martes miercoles jueves viernes sabado domingo por favor gracias hola cual cuales mi vuelta'.split(
      ' ',
    ),
  ),
  ca: new Set(
    'com quan on vaig hi surt surten arriba arriben avui dema proper propera des fins tinc puc vull anar els aquest aquesta va van tren trens ara retard retards dilluns dimarts dimecres dijous divendres dissabte diumenge sisplau gracies hola quin quina quins meu tornada amb del dels'.split(
      ' ',
    ),
  ),
  en: new Set(
    'how when where what is are the next from to get go train trains now late delay delays today tomorrow monday tuesday wednesday thursday friday saturday sunday please thanks hello which my back there any'.split(
      ' ',
    ),
  ),
};

/**
 * "Com vaig de Sitges a Passeig de Gràcia?" → 'ca'. Scores words that belong to one language
 * only (shared words like "va", "tren" or "hola" count for none). Null when no language leads.
 */
export function detectLanguage(text: string): 'es' | 'ca' | 'en' | null {
  const words = normalizeText(text).split(/[\s,.:]+/);
  const score = { es: 0, ca: 0, en: 0 };
  for (const w of words) {
    const in_ = (['es', 'ca', 'en'] as const).filter((l) => LANGUAGE_WORDS[l].has(w));
    if (in_.length === 1) score[in_[0]!]++;
  }
  const ranked = (['es', 'ca', 'en'] as const).slice().sort((a, b) => score[b] - score[a]);
  const [top, second] = ranked;
  return score[top!] > score[second!] ? top! : null;
}

// ---------------------------------------------------------------------------------------------
// Line watches: "sin hora fija", "toda la R2 Sud", "de 7 a 9 y de 17 a 20", "por las mañanas".

/** Minutes after midnight; `end` may pass 24:00 (1440) for late trains. */
export interface TimeWindow {
  start: number;
  end: number;
}

const LINE_MODE_WORDS =
  'toda la linea|tota la linia|the whole line|la linea entera|cualquier tren|qualsevol tren|any train|' +
  'no siempre (?:el mismo|a la misma hora)|no sempre|sin hora fija|sin horario fijo|no tengo hora fija|' +
  'no tinc hora fixa|sense hora fixa|a distintas horas|a diferentes horas|a horas distintas|a hores diferents|' +
  'depende del dia|depen del dia|no fixed time|at different times|it varies|varia|varia segun|el tramo|el tram';
const LINE_MODE = new RegExp(`\\b(?:${LINE_MODE_WORDS})\\b`);
const LINE_MODE_G = new RegExp(`\\b(?:${LINE_MODE_WORDS})\\b`, 'g');

const LINE_NAME =
  /\b(?:la |the )?(r ?\d{1,2}|rg ?\d|rt ?\d|rl ?\d)(?: ?(n|s|nord|sud|norte|north|south))?\b/;
const LINE_NAME_G = new RegExp(LINE_NAME.source, 'g');

/** "la R2 Sud" → "R2S", "r4" → "R4", "RG1" → "RG1". Null when no line is named. */
export function lineMentioned(text: string): string | null {
  const m = LINE_NAME.exec(normalizeText(text));
  if (!m) return null;
  const base = m[1]!.replace(' ', '').toUpperCase();
  const dir = m[2] ? (/^(?:n|nord|norte|north)$/.test(m[2]) ? 'N' : 'S') : '';
  return base + dir;
}

/** Whether a message asks to watch the line or section rather than one train. */
export function wantsLineWatch(text: string): boolean {
  return LINE_MODE.test(normalizeText(text));
}

const CLOCK_RE = String.raw`\d{1,2}(?:\s*[:.h]\s*\d{2})?`;
const RANGE_RE = new RegExp(
  String.raw`(?:^|\s)(?:(de|desde|des de|from|entre|between)\s+)?(?:(?:las|les|the)\s+)?(${CLOCK_RE})\s*h?\s*` +
    String.raw`(a|-|–|to|hasta|fins a|fins|y|i|and)\s*(?:(?:las|les)\s+)?(${CLOCK_RE})\s*h?` +
    String.raw`(?:\s*(de la manana|del mati|am|de la tarde|de la tarda|de la noche|de la nit|pm))?(?=[\s,.]|$)`,
  'g',
);
const NAMED_WINDOWS: [RegExp, number, number][] = [
  [/\b(?:mananas?|mati|matins|mornings?)\b/, 6 * 60, 10 * 60],
  [/\b(?:mediodia|migdia|midday|lunchtime)\b/, 12 * 60, 16 * 60],
  [/\b(?:tardes?|tarda|tardes|afternoons?|evenings?)\b/, 16 * 60, 21 * 60],
  [/\b(?:noches?|nit|nits|nights?)\b/, 21 * 60, 24 * 60],
];
const ALL_DAY =
  /\b(?:todo el dia|tot el dia|all day|a cualquier hora|cualquier hora|a qualsevol hora|qualsevol hora|any ?time|todo el rato|a todas horas)\b/;

function clockOf(s: string): number | null {
  const m = /^(\d{1,2})(?:\s*[:.h]\s*(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  return h <= 24 && min <= 59 ? h * 60 + min : null;
}

/** Sorted, merged, sane windows (each at least 30 minutes, ending by 26:00). */
function tidy(windows: TimeWindow[]): TimeWindow[] {
  const out: TimeWindow[] = [];
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else out.push({ ...w });
  }
  return out;
}

/** Takes the time-window phrases out of a normalised text. */
function takeWindows(s: string): { windows: TimeWindow[] | 'all' | null; rest: string } {
  if (ALL_DAY.test(s))
    return { windows: 'all', rest: s.replace(ALL_DAY, ' ').replace(/\s+/g, ' ').trim() };
  const windows: TimeWindow[] = [];
  let rest = s.replace(
    RANGE_RE,
    (whole, pre?: string, a?: string, sep?: string, b?: string, suffix?: string) => {
      // "a las 8 y 20" is a time; "entre las 8 y las 9" is a window.
      if (/^(?:y|i|and)$/.test(sep ?? '') && !/^(?:entre|between)$/.test(pre ?? '')) return whole;
      let start = clockOf(a ?? '');
      let end = clockOf(b ?? '');
      if (start === null || end === null) return whole;
      const pm = suffix && /tarde|tarda|noche|nit|pm/.test(suffix);
      if (pm && start < 12 * 60) start += 12 * 60;
      if (pm && end < 12 * 60) end += 12 * 60;
      // "de 5 a 8" in the evening is rare; "de 7 a 9" and "de 17 a 20" are the norm. "de 11 a 1": past midnight.
      if (end <= start && end + 12 * 60 > start) end += 12 * 60;
      if (end <= start || end - start < 15 || end > 26 * 60) return whole;
      windows.push({ start, end });
      return ' ';
    },
  );
  // Named parts of the day, but not "las 6 de la tarde" (a time) — that one stays for parseTimeOfDay.
  const withoutTimes = rest.replace(
    /\d{1,2}(?:\s*[:.h]\s*\d{2})?\s*(?:h\s*)?(?:de la|del|in the)\s+\p{L}+/gu,
    ' ',
  );
  for (const [re, start, end] of NAMED_WINDOWS) {
    if (re.test(withoutTimes)) {
      windows.push({ start, end });
      rest = rest.replace(
        new RegExp(
          String.raw`(?:(?:por|per|in|a|en)\s+)?(?:(?:la|las|les|el|els|the)\s+)?${re.source}`,
          'g',
        ),
        ' ',
      );
    }
  }
  rest = rest.replace(/\s+/g, ' ').trim();
  return { windows: windows.length ? tidy(windows) : null, rest };
}

const WINDOW_FILLER = new Set([
  'y',
  'i',
  'and',
  'e',
  ',',
  'de',
  'del',
  'por',
  'per',
  'la',
  'las',
  'les',
  'el',
  'els',
  'en',
  'a',
  'solo',
  'normalmente',
  'normalment',
  'suelo',
  'sobre',
  'in',
  'the',
  'on',
  'only',
  'usually',
  'tambien',
  'tambe',
  'also',
  'mas',
  'o',
  'menos',
  'or',
  'entre',
  'semana',
  'cojo',
  'agafo',
  'viajo',
  'viatjo',
  'voy',
  'vaig',
  'travel',
  'go',
  'lo',
  'el',
  'tren',
  'pues',
  'bueno',
  'vale',
  'si',
  'yes',
]);

/**
 * The time windows in a short answer: "de 7 a 9", "7-9 y 17-20", "entre las 7 y las 9", "por las
 * mañanas", "mañana y tarde", "todo el día" ('all'). Null when the answer is not clearly windows.
 */
export function parseTimeWindows(text: string): TimeWindow[] | 'all' | null {
  if (/\?/.test(text)) return null;
  const s = normalizeText(text).replace(/,/g, ' , ');
  if (s.split(' ').length > 16) return null;
  const { windows, rest } = takeWindows(s);
  if (!windows) return null;
  const unknown = rest.split(' ').filter((w) => w && !WINDOW_FILLER.has(w));
  return unknown.length <= 1 ? windows : null;
}

const hhmm = (min: number) => `${Math.floor(min / 60) % 24}:${String(min % 60).padStart(2, '0')}`;

/** "de 6:00 a 10:00 y de 16:00 a 21:00", or "todo el día" for null. */
export function formatWindows(windows: TimeWindow[] | null): string {
  if (!windows || windows.length === 0) return 'todo el día';
  const parts = windows.map((w) => `de ${hhmm(w.start)} a ${hhmm(w.end)}`);
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
}

export interface ResolvedRoute {
  from: string;
  to: string;
  fromMatches: StationMatch[];
  toMatches: StationMatch[];
}

/**
 * The best way to cut "castelldefels a passeig de gracia" into two station queries: every
 * separator is tried, and the cut whose two sides match stations best wins. Null when no cut gives
 * two plausible stations.
 */
export function resolveRoute(
  stations: Iterable<Station>,
  text: string,
  network: Network = RODALIES,
): ResolvedRoute | null {
  const all = [...stations];
  let best: (ResolvedRoute & { score: number }) | null = null;
  // "entre fabra i puig i cerdanyola" (left so by `parseTripRequest`): every "i" is a possible cut.
  const between = /^(?:entre|between)\s+/.exec(text);
  const route = between ? text.slice(between[0].length) : text;
  const seps = between
    ? [...route.matchAll(/\s+(?:y|i|and)\s+/g), ...route.matchAll(ROUTE_SEP)]
    : route.matchAll(ROUTE_SEP);
  for (const sep of seps) {
    const from = route.slice(0, sep.index).trim();
    const to = route
      .slice(sep.index + sep[0].length)
      .trim()
      .replace(/^(?:la|el|l)\s+/, '');
    if (!from || !to) continue;
    const fromMatches = findStations(all, from, 5, network);
    const toMatches = findStations(all, to, 5, network);
    if (!fromMatches[0] || !toMatches[0]) continue;
    const score = fromMatches[0].score + toMatches[0].score;
    if (!best || score > best.score) best = { from, to, fromMatches, toMatches, score };
  }
  if (!best || best.fromMatches[0]!.score < 0.7 || best.toMatches[0]!.score < 0.7) return null;
  return { from: best.from, to: best.to, fromMatches: best.fromMatches, toMatches: best.toMatches };
}

// ---------------------------------------------------------------------------------------------
// Which train, from a list the bot showed: "el primero", "el de las 19:29", "el 25555", with days:
// "de lunes a miércoles el primero, jueves y viernes el segundo".

export interface TrainChoice {
  /** Days for this train; null when the segment names none. */
  weekdays: number | null;
  /** 1-based position in the list shown ("el segundo"); -1 for "el último". */
  ordinal?: number;
  minutes?: number;
  trainNumber?: string;
}

const ORDINALS: [RegExp, number][] = [
  [/\b(?:primer[oa]?|primer|1(?:o|º|er|r)|first|1st)\b/, 1],
  [/\b(?:segund[oa]|segon[a]?|2(?:o|º|n)|second|2nd)\b/, 2],
  [/\b(?:tercer[oa]?|3(?:o|º|r)|third|3rd)\b/, 3],
  [/\b(?:cuart[oa]|quart[a]?|4(?:o|º|t)|fourth|4th)\b/, 4],
  [/\b(?:quint[oa]|cinque|5(?:o|º|e)|fifth|5th)\b/, 5],
  [/\b(?:sext[oa]|sise|6(?:o|º|e)|sixth|6th)\b/, 6],
  [/\b(?:ultimo|darrer[a]?|last)\b/, -1],
];
const CLOCK =
  /\b(?:(?:el|la|els|the) )?(?:de |delle |of )?(?:las |les |the )?(\d{1,2})\s*[:.h]\s*(\d{2})\b/;
const NUMBER = /\b(\d{4,6})\b/;

function refOf(segment: string): { ref: Omit<TrainChoice, 'weekdays'>; rest: string } | null {
  const clock = CLOCK.exec(segment);
  if (clock) {
    const minutes = Number(clock[1]) * 60 + Number(clock[2]);
    if (Number(clock[1]) < 24 && Number(clock[2]) < 60) {
      return { ref: { minutes }, rest: segment.replace(clock[0], ' ') };
    }
  }
  const number = NUMBER.exec(segment);
  if (number) return { ref: { trainNumber: number[1]! }, rest: segment.replace(number[0], ' ') };
  for (const [re, ordinal] of ORDINALS) {
    const m = re.exec(segment);
    if (m) return { ref: { ordinal }, rest: segment.replace(m[0], ' ') };
  }
  return null;
}

/**
 * The trains a commuter picks in words, each with its days, or null if the text picks none.
 * "De lunes a miércoles cojo el primero, jueves y viernes el segundo" → [{7, 1st}, {24, 2nd}].
 */
export function parseTrainChoices(text: string): TrainChoice[] | null {
  if (/\?/.test(text)) return null;
  const norm = normalizeText(text);
  // Commas and semicolons always separate; "y" / "i" / "and" only between two picked trains.
  const pieces: string[] = [];
  for (const part of norm.split(/\s*[;,]\s*|\s+(?:pero|but|però)\s+/)) {
    let rest = part;
    for (;;) {
      const joins = [...rest.matchAll(/\s(?:y|i|and|e)\s/g)];
      const cut = joins.find(
        (j) => refOf(rest.slice(0, j.index)) && refOf(rest.slice(j.index + j[0].length)),
      );
      if (!cut) break;
      pieces.push(rest.slice(0, cut.index));
      rest = rest.slice(cut.index + cut[0].length);
    }
    pieces.push(rest);
  }
  const choices: TrainChoice[] = [];
  for (const piece of pieces.map((p) => p.trim()).filter(Boolean)) {
    const found = refOf(piece);
    if (!found) {
      // A piece with days only ("jueves y viernes") belongs to the next train named.
      const days = parseWeekdays(piece);
      if (days === null) return null;
      choices.push({ weekdays: days });
      continue;
    }
    const rest = found.rest
      .replace(
        /\b(?:cojo|agafo|take|tomo|pillo|el|la|els|les|the|de|del|tren|train|one|uno|un)\b/g,
        ' ',
      )
      .replace(/\s+/g, ' ')
      .trim();
    const weekdays = rest ? parseWeekdays(rest) : null;
    if (rest && weekdays === null) return null;
    choices.push({ weekdays, ...found.ref });
  }
  // Merge "jueves y viernes, el segundo": days-only pieces go with the train after them.
  const merged: TrainChoice[] = [];
  let pendingDays: number | null = null;
  for (const c of choices) {
    if (c.ordinal === undefined && c.minutes === undefined && c.trainNumber === undefined) {
      pendingDays = (pendingDays ?? 0) | (c.weekdays ?? 0);
      continue;
    }
    if (pendingDays !== null && c.weekdays === null) c.weekdays = pendingDays;
    pendingDays = null;
    merged.push(c);
  }
  if (!merged.length || pendingDays !== null) return null;
  return merged;
}
