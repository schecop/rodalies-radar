import { describe, expect, it } from 'vitest';
import {
  formatWeekdays,
  formatWindows,
  detectLanguage,
  lineMentioned,
  parseTimeWindows,
  parseTimeOfDay,
  parseTripRequest,
  parseTrainChoices,
  parseWeekdays,
  resolveRoute,
  type Station,
} from '../src/index.ts';

const MON = 1,
  TUE = 2,
  WED = 4,
  THU = 8,
  FRI = 16,
  SAT = 32,
  SUN = 64;

describe('parseWeekdays', () => {
  it.each([
    ['Lunes a miércoles', MON | TUE | WED], // F7: what a real user typed after saving
    ['de lunes a jueves', 15],
    ['lunes, miércoles y viernes', MON | WED | FRI],
    ['solo martes y jueves', TUE | THU],
    ['L-V', 31],
    ['L, X y V', MON | WED | FRI],
    ['LMXJ', 15],
    ['entre semana', 31],
    ['días laborables', 31],
    ['todos los días', 127],
    ['todos los días menos el domingo', 63],
    ['todos menos el viernes', 127 & ~FRI],
    ['entre semana excepto los viernes', 15],
    ['menos los viernes', 15],
    ['fines de semana', SAT | SUN],
    ['finde', SAT | SUN],
    ['sábados y domingos', SAT | SUN],
    ['dilluns, dimecres i divendres', MON | WED | FRI],
    ['de dilluns a dijous', 15],
    ['cada dia', 127],
    ['caps de setmana', 96],
    ['Monday to Thursday', 15],
    ['weekends only', 96],
    ['weekdays', 31],
    ['viernes a lunes', FRI | SAT | SUN | MON],
    ['no, lunes a miércoles', 7],
    ['en realidad solo los lunes', MON],
  ])('%s', (text, mask) => {
    expect(parseWeekdays(text)).toBe(mask);
  });

  it.each([
    '¿hay tren el lunes?',
    'gracias',
    'hola',
    'Castelldefels',
    '7:50',
    'cuándo pasa el próximo',
    'qué pasa con la R2 el lunes por la mañana',
  ])('is not a days answer: %s', (text) => {
    expect(parseWeekdays(text)).toBeNull();
  });
});

describe('formatWeekdays', () => {
  it.each([
    [31, 'de lunes a viernes'],
    [7, 'de lunes a miércoles'],
    [127, 'todos los días'],
    [96, 'los fines de semana'],
    [MON | WED | FRI, 'los lunes, miércoles y viernes'],
    [TUE | THU, 'los martes y jueves'],
    [MON, 'los lunes'],
    [63, 'de lunes a sábado'],
    [79, 'de domingo a jueves'],
  ])('%i → %s', (mask, text) => {
    expect(formatWeekdays(mask)).toBe(text);
  });
});

describe('parseTimeOfDay', () => {
  it.each([
    ['7:50', 470],
    ['07.50', 470],
    ['7h50', 470],
    ['750', 470],
    ['a las 8', 480],
    ['sobre las 7 y media', 450], // F8: was read as 07:00
    ['a las 8 menos cuarto', 465],
    ['7 y cuarto', 435],
    ['las siete y media', 450],
    ['6 de la tarde', 1080], // F8: was read as 06:00
    ['7pm', 1140],
    ['19h', 1140],
    ['18:05', 1085],
    ['cojo la R2 a las 7:50', 470], // was read as 02:00 (the 2 of R2)
    ['a les vuit i quart', 495],
    ['8 menos 10', 470],
    ['mediodía', 720],
  ])('%s', (text, min) => {
    expect(parseTimeOfDay(text)).toBe(min);
  });

  it.each(['pronto', 'cuando pueda', '25:00', 'R2'])('no time: %s', (text) => {
    expect(parseTimeOfDay(text)).toBeNull();
  });
});

describe('a whole trip in one message', () => {
  const stations: Station[] = [
    ['71705', 'Castelldefels'],
    ['71706', 'Gavà'],
    ['71801', 'Barcelona-Sants'],
    ['71802', 'Barcelona-Passeig de Gràcia'],
    ['78805', 'Barcelona Plaça de Catalunya'],
    ['79400', 'Granollers Centre'],
    ['71600', 'Sant Vicenç de Calders'],
    ['71500', 'Vilanova i la Geltrú'],
  ].map(([id, name]) => ({ id, name, lat: 0, lon: 0 }) as unknown as Station);

  it.each([
    [
      'De Granollers Centre a Plaça Catalunya a las 8',
      'granollers centre',
      'placa catalunya',
      480,
      null,
    ],
    ['Sant Vicenç de Calders - Sants 6:45 L-V', 'sant vicenc de calders', 'sants', 405, 31],
    [
      'guarda mi tren de Vilanova i la Geltrú a Sants a las 7:10 de lunes a viernes',
      'vilanova i la geltru',
      'sants',
      430,
      31,
    ],
    ['castelldefels → passeig de gràcia', 'castelldefels', 'passeig de gracia', null, null],
    ['Gavà a Sants 7 y media, lunes a miércoles', 'gava', 'sants', 450, 7],
  ])('%s', (text, from, to, minutes, weekdays) => {
    const req = parseTripRequest(text);
    expect(req.minutes).toBe(minutes);
    expect(req.weekdays).toBe(weekdays);
    const route = resolveRoute(stations, req.route);
    expect(route).toMatchObject({ from, to });
  });

  it('a single station is not a route', () => {
    expect(resolveRoute(stations, parseTripRequest('Castelldefels').route)).toBeNull();
  });
});

describe('parseTrainChoices', () => {
  it.each([
    // F12: what a real user typed at the train list.
    [
      'De lunes a miércoles cojo el primero, jueves y viernes el segundo',
      [
        { weekdays: 7, ordinal: 1 },
        { weekdays: 24, ordinal: 2 },
      ],
    ],
    [
      'De lunes a miércoles el de las 19:29, jueves y viernes el de las 19:59',
      [
        { weekdays: 7, minutes: 1169 },
        { weekdays: 24, minutes: 1199 },
      ],
    ],
    [
      'el primero de lunes a miércoles y el segundo jueves y viernes',
      [
        { weekdays: 7, ordinal: 1 },
        { weekdays: 24, ordinal: 2 },
      ],
    ],
    ['el segundo', [{ weekdays: null, ordinal: 2 }]],
    ['el de las 7:38', [{ weekdays: null, minutes: 458 }]],
    ['el 25506', [{ weekdays: null, trainNumber: '25506' }]],
    [
      'dilluns i dimarts el primer, dijous el segon',
      [
        { weekdays: 3, ordinal: 1 },
        { weekdays: 8, ordinal: 2 },
      ],
    ],
    ['el último', [{ weekdays: null, ordinal: -1 }]],
    // A bare time is a pick too: the bot takes it as a train if one leaves then, else as a new time.
    ['7:30', [{ weekdays: null, minutes: 450 }]],
  ])('%s', (text, expected) => {
    expect(parseTrainChoices(text)).toEqual(expected);
  });

  it.each(['gracias', '¿cuál es más rápido?', 'de lunes a viernes'])(
    'picks nothing: %s',
    (text) => {
      expect(parseTrainChoices(text)).toBeNull();
    },
  );
});

describe('line watches', () => {
  it.each([
    ['de 7 a 9', [{ start: 420, end: 540 }]],
    [
      '7-9 y 17-20',
      [
        { start: 420, end: 540 },
        { start: 1020, end: 1200 },
      ],
    ],
    ['entre las 7 y las 9', [{ start: 420, end: 540 }]],
    [
      'de 7:30 a 9 y de 18 a 20:30',
      [
        { start: 450, end: 540 },
        { start: 1080, end: 1230 },
      ],
    ],
    ['de 5 a 8 de la tarde', [{ start: 1020, end: 1200 }]],
    ['por las mañanas', [{ start: 360, end: 600 }]],
    [
      'mañana y tarde',
      [
        { start: 360, end: 600 },
        { start: 960, end: 1260 },
      ],
    ],
    ['per la tarda', [{ start: 960, end: 1260 }]],
    [
      'mornings and evenings',
      [
        { start: 360, end: 600 },
        { start: 960, end: 1260 },
      ],
    ],
    ['todo el día', 'all'],
    ['a cualquier hora', 'all'],
    ['de 7 a 10 y de 9 a 11', [{ start: 420, end: 660 }]],
  ])('%s', (text, windows) => {
    expect(parseTimeWindows(text)).toEqual(windows);
  });

  it.each(['a las 8 y 20', '¿de 7 a 9 hay trenes?', 'gracias', 'Castelldefels', '7:50'])(
    'not windows: %s',
    (text) => {
      expect(parseTimeWindows(text)).toBeNull();
    },
  );

  it.each([
    ['la R2 Sud', 'R2S'],
    ['r4', 'R4'],
    ['RG1', 'RG1'],
    ['la r2 nord', 'R2N'],
    ['Castelldefels', null],
  ])('line in %s', (text, line) => {
    expect(lineMentioned(text)).toBe(line);
  });

  it('formats windows', () => {
    expect(formatWindows(null)).toBe('todo el día');
    expect(
      formatWindows([
        { start: 360, end: 600 },
        { start: 960, end: 1260 },
      ]),
    ).toBe('de 6:00 a 10:00 y de 16:00 a 21:00');
  });

  const stations: Station[] = [
    ['71705', 'Castelldefels'],
    ['71801', 'Barcelona-Sants'],
    ['71802', 'Barcelona-Passeig de Gràcia'],
    ['71604', 'Calafell'],
    ['71706', 'Gavà'],
  ].map(([id, name]) => ({ id, name, lat: 0, lon: 0 }) as unknown as Station);

  it.each([
    [
      'sigue la R2 Sud de Calafell a Passeig de Gràcia',
      'calafell',
      'passeig de gracia',
      'line',
      null,
      'R2S',
    ],
    [
      'vigila la línea entre Gavà y Sants de 7 a 9 y de 17 a 20',
      'gava',
      'sants',
      'line',
      [
        { start: 420, end: 540 },
        { start: 1020, end: 1200 },
      ],
      null,
    ],
    [
      'Castelldefels a Sants, sin hora fija, entre semana',
      'castelldefels',
      'sants',
      'line',
      null,
      null,
    ],
    [
      'de Gavà a Sants por las mañanas de lunes a viernes',
      'gava',
      'sants',
      null,
      [{ start: 360, end: 600 }],
      null,
    ],
    ['de Gavà a Sants a las 8 y 20', 'gava', 'sants', null, null, null],
  ])('%s', (text, from, to, mode, windows, line) => {
    const req = parseTripRequest(text);
    expect(req.mode).toBe(mode);
    expect(req.windows).toEqual(windows);
    expect(req.line).toBe(line);
    expect(resolveRoute(stations, req.route)).toMatchObject({ from, to });
  });

  it('keeps the time of a train trip', () => {
    const req = parseTripRequest('de Gavà a Sants a las 8 y 20');
    expect(req.minutes).toBe(500);
    expect(parseTripRequest('Gavà a Sants a las 6 de la tarde').windows).toBeNull();
    expect(parseTripRequest('Gavà a Sants a las 6 de la tarde').minutes).toBe(1080);
  });
});

describe('detectLanguage', () => {
  it.each([
    ['Com vaig de Sitges a Passeig de Gràcia?', 'ca'],
    ["Com arribo a l'aeroport des de Mataró dilluns a les 8?", 'ca'],
    ['Quan surt el proper tren de Sants?', 'ca'],
    ['¿Cómo voy de Gavà a Plaça de Catalunya?', 'es'],
    ['¿hay obras en la R3?', 'es'],
    ['¿cuándo sale el próximo de Sants?', 'es'],
    ['From Sitges to Passeig de Gràcia on Monday at 9', 'en'],
    ['how do I get to the airport', 'en'],
    ['R2S', null],
    ['Sants', null],
  ])('%s', (text, lang) => {
    expect(detectLanguage(text)).toBe(lang);
  });
});
