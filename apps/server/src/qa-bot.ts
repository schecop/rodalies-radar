/**
 * QA the bot as real commuters would, on the real timetable: scripted conversations (typed text
 * and button taps) through the real bot, an in-memory Postgres and a fake Telegram. Free text that
 * reaches the agent is stubbed (no model call, no cost); nothing leaves the machine.
 *
 * Run: pnpm qa            (all profiles)   ·   pnpm qa returning   (profiles whose name matches)
 * Prints each transcript; read them like a user would.
 */
import { existsSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Transformer } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot } from './bot/bot.ts';
import { config } from './config.ts';
import { MIGRATIONS_FOLDER, schema, type Db } from './db/index.ts';
import { loadTimetable } from './gtfs.ts';
import { Repo } from './repo.ts';

type Step = string | { tap: RegExp };
interface Profile {
  name: string;
  steps: Step[];
  /** Check after the conversation: trips saved (from → to, hh:mm, weekdays mask). */
  expect?: { trips: string[] };
  /** Bot lines that must never appear (a wrong reading the user would see). */
  never?: RegExp[];
  /** 'manual': the profile answers the "¿Está bien?" itself; otherwise the runner taps «Sí». */
  confirm?: 'manual';
}

// Renfe's live state in QA: one real notice (5 Dec 2026), tagged to every line as Renfe does.
const MONTCADA_WORKS = {
  id: 'montcada',
  version: 'v1',
  text: 'Sin servicio ferroviario por obras en el entorno de Montcada Bifurcació. El trayecto entre Fabra i Puig y Montcada Bifurcació se realiza mediante los servicios de la línea R4. Servicio alternativo por carretera entre Cerdanyola del Vallès y Cerdanyola Universitat.',
  lines: ['R1', 'R11', 'R2', 'R2N', 'R2S', 'R3', 'R4', 'R7', 'R8', 'RG1'],
  routeIds: [],
  stopIds: [],
  taggedAllLines: true,
  start: null,
  end: null,
};

// Friday 11 Dec 2026, 21:00 in Madrid: "lunes a viernes" looks up Monday 14, a normal weekday.
const NOW = new Date('2026-12-11T20:00:00Z');

/**
 * The timetable QA runs on: a pinned copy of Renfe's file, not the one the bot refreshes every
 * night. The expectations name real train numbers, and Renfe's daily file drops past days and
 * relabels lines (F37: R2S → R2), so QA on the live file went red for reasons outside the bot.
 * To move QA to a newer file: copy data/gtfs/fomento_transit.zip to data/qa/ under a new date,
 * point this at it, set NOW inside its dates, and update the expectations that change.
 */
const QA_TIMETABLE = process.env.QA_GTFS ?? `${config.dataDir}qa/fomento_transit-2026-12-11.zip`;

export const PROFILES: Profile[] = [
  // ── Line watches: commuters who ride a section every day at varying times ──────────────────
  {
    // Pablo's case: R2 Sud Calafell ↔ Passeig de Gràcia, no fixed train.
    name: 'line-no-fixed-time',
    steps: [
      '/viaje',
      'Calafell',
      'Passeig de Gràcia',
      { tap: /distintas horas/ },
      { tap: /Mañana y tarde/ },
      { tap: /Lunes a viernes/ },
    ],
    expect: { trips: ['Calafell → Barcelona-Passeig de Gràcia LINE mask 31'] },
    never: [/agente/],
  },
  {
    // F17: Pablo's third real chat, word for word at the start.
    name: 'line-follow-request-r4',
    steps: [
      'quiero darle seguimiento a la linea R4',
      'de Sants a Barberà del Vallès',
      'de 19 a 20',
      'todos los días',
    ],
    expect: { trips: ['Barcelona-Sants → Barberà del Vallès LINE mask 127'] },
    never: [/agente/],
  },
  {
    name: 'line-one-message',
    steps: [
      '/viaje de Calafell a Passeig de Gràcia, sin hora fija, de 7 a 9 y de 18 a 20, L-V',
      'las dos',
    ],
    expect: { trips: ['Calafell → Barcelona-Passeig de Gràcia LINE mask 31'] },
    never: [/agente/, /A qué horas/],
  },
  {
    name: 'line-typed-steps',
    steps: [
      '/viaje',
      'Gavà',
      'Sants',
      'depende del día',
      'la R2 Sud',
      'entre las 7 y las 10',
      'todos los días menos el domingo',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants LINE mask 63'] },
    never: [/agente/],
  },
  {
    name: 'line-free-text-follow',
    steps: [
      'quiero seguir la R2 Sud entre Castelldefels y Sants por las mañanas',
      'entre semana',
      'las dos',
    ],
    expect: { trips: ['Castelldefels → Barcelona-Sants LINE mask 31'] },
    never: [/agente/],
  },
  {
    name: 'line-name-only',
    steps: ['/viaje la R4', 'de Terrassa Est a Sants', 'todo el día', 'L-V'],
    expect: { trips: ['/Terrassa/ → Barcelona-Sants LINE mask 31'] },
    never: [/agente/],
  },
  {
    name: 'line-catalan',
    steps: [
      '/viaje de Mataró a Plaça de Catalunya',
      'a hores diferents',
      'per la tarda',
      'de dilluns a divendres',
    ],
    expect: { trips: ['Mataró → Barcelona Plaça de Catalunya LINE mask 31'] },
    never: [/agente/],
  },
  {
    name: 'line-english',
    steps: ['/viaje Sitges to Passeig de Gràcia, any train, mornings and evenings, weekdays'],
    expect: { trips: ['Sitges → Barcelona-Passeig de Gràcia LINE mask 31'] },
    never: [/agente/],
  },
  {
    name: 'line-edit-hours-after-save',
    steps: [
      '/viaje de Gavà a Sants a distintas horas por las mañanas L-V',
      'mejor de 8 a 11',
      'solo lunes y martes',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants LINE mask 3'] },
    never: [/agente/],
  },
  {
    name: 'same-train-after-mode-question',
    steps: ['/viaje', 'Gavà', 'Sants', 'siempre el mismo', '8:00', 'el de las 08:06', 'L-V'],
    expect: { trips: ['Gavà → Barcelona-Sants R2 28272 mask 31'] },
    never: [/agente/],
  },
  {
    name: 'line-no-direct-train',
    steps: ['/viaje de Granollers Centre a Plaça de Catalunya sin hora fija'],
    never: [/Vigilo la/],
  },
  {
    name: 'line-question-at-hours',
    steps: ['/viaje de Gavà a Sants sin hora fija', '¿hay obras este finde en la R2 Sud?'],
    never: [/No he entendido las horas/],
  },
  {
    // F12: Pablo's second real chat, the return with a train that depends on the day.
    name: 'split-days-by-ordinal',
    steps: [
      '/viaje',
      'Passeig de Gràcia',
      'Calafell',
      '19:30',
      'De lunes a miércoles cojo el primero, jueves y viernes el segundo',
    ],
    expect: {
      trips: [
        'Barcelona-Passeig de Gràcia → Calafell mask 7',
        'Barcelona-Passeig de Gràcia → Calafell mask 24',
      ],
    },
    never: [/agente/],
  },
  {
    name: 'split-days-by-time',
    steps: [
      '/viaje Passeig de Gràcia a Calafell a las 19:30',
      'De lunes a miércoles el de las 19:29, jueves y viernes el de las 19:59',
    ],
    expect: {
      trips: [
        'Barcelona-Passeig de Gràcia → Calafell R2 25555 mask 7',
        'Barcelona-Passeig de Gràcia → Calafell R2 25557 mask 24',
      ],
    },
    never: [/agente/],
  },
  {
    name: 'pick-by-ordinal-then-days',
    steps: ['/viaje', 'Calafell', 'Passeig de Gràcia', '7:30', 'el segundo', 'L-V'],
    expect: { trips: ['Calafell → Barcelona-Passeig de Gràcia mask 31'] },
  },
  {
    name: 'days-before-train',
    steps: ['/viaje', 'Gavà', 'Sants', '8:00', 'de lunes a jueves', 'el de las 08:06'],
    expect: { trips: ['Gavà → Barcelona-Sants R2 28272 mask 15'] },
  },
  {
    name: 'split-return-after-save',
    steps: [
      '/viaje Calafell a Passeig de Gràcia 7:30 L-V',
      'el primero',
      { tap: /vuelta/i },
      '19:30',
      'lunes a miércoles el primero y jueves y viernes el segundo',
    ],
    expect: {
      trips: [
        'Calafell → Barcelona-Passeig de Gràcia mask 31',
        'Barcelona-Passeig de Gràcia → Calafell mask 7',
        'Barcelona-Passeig de Gràcia → Calafell mask 24',
      ],
    },
    never: [/agente/],
  },
  {
    name: 'unlisted-time-pick',
    steps: ['/viaje', 'Gavà', 'Sants', '8:00', 'el de las 8:01'],
    expect: { trips: [] },
    never: [/agente/],
  },
  {
    name: 'pablo-days-after-save',
    steps: [
      '/start',
      'Castelldefels',
      'Passeig de Gràcia',
      '7:37',
      { tap: /^07:3/ },
      { tap: /Lunes a viernes/ },
      'Lunes a miércoles',
    ],
    expect: { trips: ['Castelldefels → Barcelona-Passeig de Gràcia mask 7'] },
  },
  {
    name: 'days-typed-at-days-step',
    steps: ['/viaje', 'Gavà', 'Sants', '8:00', { tap: /^0[78]:/ }, 'de lunes a jueves'],
    expect: { trips: ['Gavà → Barcelona-Sants mask 15'] },
  },
  {
    name: 'catalan-days',
    steps: [
      '/viaje',
      'Mataró',
      'Plaça de Catalunya',
      '7:15',
      { tap: /^07:/ },
      'dilluns, dimecres i divendres',
    ],
    expect: { trips: ['Mataró → Barcelona Plaça de Catalunya mask 21'] },
  },
  {
    name: 'one-shot-route',
    steps: [
      '/viaje',
      // Was Granollers Centre: the R2 Nord is cut at Montcada until 14 Dec 2026 (real works).
      'De Sitges a Passeig de Gràcia a las 8',
      { tap: /^0[78]:/ },
      'entre semana',
    ],
    expect: { trips: ['Sitges → Barcelona-Passeig de Gràcia mask 31'] },
  },
  {
    name: 'one-shot-command-args',
    steps: ['/viaje Sant Vicenç de Calders - Sants 6:45 L-V', { tap: /^0[67]:/ }],
    expect: { trips: ['Sant Vicenç de Calders → Barcelona-Sants mask 31'] },
  },
  {
    name: 'spoken-times',
    steps: [
      '/viaje',
      'Badalona',
      'Arc de Triomf',
      'sobre las 7 y media',
      { tap: /^07:/ },
      { tap: /Lunes a viernes/ },
    ],
    expect: { trips: ['Badalona → Barcelona Arc de Triomf mask 31'] },
  },
  {
    name: 'afternoon-time',
    steps: [
      '/viaje',
      'Sants',
      'Castelldefels',
      '6 de la tarde',
      { tap: /^18:/ },
      'todos los días menos el domingo',
    ],
    expect: { trips: ['Barcelona-Sants → Castelldefels mask 63'] },
  },
  {
    name: 'menos-cuarto',
    steps: ['/viaje', 'Terrassa Est', 'Sants', 'a las 8 menos cuarto', { tap: /^07:/ }, 'L, X y V'],
    expect: { trips: ['Terrassa Est → Barcelona-Sants mask 21'] },
  },
  {
    name: 'train-number',
    steps: ['/viaje', 'Castelldefels', 'Sants', '25506', { tap: /Lunes a viernes/ }],
    expect: { trips: ['Castelldefels → Barcelona-Sants R2 25506 mask 31'] },
  },
  {
    name: 'line-in-time-answer',
    steps: ['/viaje', 'Castelldefels', 'Sants', 'cojo la R2 a las 7:50', { tap: /^07:4/ }, 'L-V'],
    expect: { trips: ['Castelldefels → Barcelona-Sants mask 31'] },
    never: [/cerca de las 02:00/],
  },
  {
    name: 'question-mid-dialog',
    steps: ['/viaje', '¿hay retrasos en la R2 ahora?'],
    expect: { trips: [] },
    never: [/No encuentro/],
  },
  {
    name: 'typed-cancel',
    steps: ['/viaje', 'Vic', 'cancelar', 'hola'],
    expect: { trips: [] },
    never: [/No encuentro/],
  },
  {
    name: 'airport',
    steps: ['/viaje', 'aeropuerto', 'Passeig de Gracia', '9:00', { tap: /^09:0/ }, 'laborables'],
    expect: { trips: ['El Prat Aeroport → Barcelona-Passeig de Gràcia mask 31'] },
  },
  {
    name: 'time-change-after-save',
    steps: [
      '/viaje',
      'Gavà',
      'Sants',
      '7:30',
      { tap: /^07:/ },
      { tap: /Lunes a viernes/ },
      'mejor a las 8',
      { tap: /^08:0/ },
    ],
    expect: { trips: ['Gavà → Barcelona-Sants mask 31'] },
  },
  {
    name: 'toggle-days',
    steps: [
      '/viaje',
      'Gavà',
      'Sants',
      '7:30',
      { tap: /^07:/ },
      { tap: /^L$/ },
      { tap: /^X$/ },
      { tap: /^V$/ },
      { tap: /Guardar/ },
    ],
    expect: { trips: ['Gavà → Barcelona-Sants mask 21'] },
  },
  {
    name: 'question-after-save',
    steps: [
      '/viaje',
      'Gavà',
      'Sants',
      '7:30',
      { tap: /^07:/ },
      { tap: /Lunes a viernes/ },
      '¿hay retrasos hoy en la R2 Sud?',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants mask 31'] },
    never: [/Hecho:/],
  },
  {
    name: 'ambiguous-one-shot',
    // Was "Mollet": both Mollets are on lines cut at Montcada until 14 Dec 2026 (real works).
    steps: ['/viaje Sabadell a Sants a las 7', { tap: /Centre/ }, { tap: /^07:/ }, 'entre semana'],
    expect: { trips: ['/Sabadell/ → Barcelona-Sants mask 31'] },
  },
  {
    name: 'catalan-one-shot',
    steps: [
      '/viaje',
      'Vaig de Mataró a Arc de Triomf a les 8 i quart, de dilluns a divendres',
      { tap: /^08:/ },
    ],
    expect: { trips: ['Mataró → Barcelona Arc de Triomf mask 31'] },
  },
  {
    name: 'english-one-shot',
    steps: ['/viaje from Sants to Airport at 7am weekdays', { tap: /^0[67]:/ }],
    expect: { trips: ['Barcelona-Sants → El Prat Aeroport mask 31'] },
  },
  {
    name: 'typo-station',
    steps: [
      '/viaje',
      'Castelldefells',
      'Sanst',
      '7:30',
      { tap: /^07:/ },
      { tap: /Lunes a viernes/ },
    ],
    expect: { trips: ['Castelldefels → Barcelona-Sants mask 31'] },
  },
  {
    name: 'night-shift',
    steps: ['/viaje', 'Sants', 'Castelldefels', '23:30', { tap: /^23:/ }, 'de domingo a jueves'],
    expect: { trips: ['Barcelona-Sants → Castelldefels mask 79'] },
  },
  {
    name: 'days-without-trips-goes-to-agent',
    steps: ['de lunes a viernes'],
    expect: { trips: [] },
  },
  {
    name: 'return-trip',
    steps: [
      '/viaje',
      'Castelldefels',
      'Sants',
      '7:30',
      { tap: /^07:/ },
      { tap: /Lunes a viernes/ },
      { tap: /vuelta/i },
      '18:15',
      { tap: /^18:/ },
    ],
    expect: {
      trips: ['Castelldefels → Barcelona-Sants mask 31', 'Barcelona-Sants → Castelldefels mask 31'],
    },
  },
  {
    name: 'save-in-free-text',
    steps: [
      'guarda mi tren de Vilanova i la Geltrú a Sants a las 7:10 de lunes a viernes',
      { tap: /^07:/ },
    ],
    expect: { trips: ['Vilanova i la Geltrú → Barcelona-Sants mask 31'] },
  },
  {
    name: 'weekend-worker-english',
    steps: ['/viaje', 'Sabadell Centre', 'Sants', '10:00', { tap: /^(09|10):/ }, 'weekends only'],
    expect: { trips: ['Sabadell Centre → Barcelona-Sants mask 96'] },
  },
  {
    name: 'edit-days-later',
    steps: [
      '/viaje',
      'Gavà',
      'Sants',
      '8:00',
      { tap: /^0[78]:/ },
      { tap: /Lunes a viernes/ },
      'gracias',
      '/mis_viajes',
      { tap: /Días/ },
      { tap: /^✅V$/ },
      { tap: /Guardar/ },
    ],
    expect: { trips: ['Gavà → Barcelona-Sants mask 15'] },
  },
  {
    name: 'free-text-days-no-dialog',
    steps: [
      '/viaje',
      'Gavà',
      'Sants',
      '8:00',
      { tap: /^0[78]:/ },
      { tap: /Lunes a viernes/ },
      'gracias',
      'solo martes y jueves',
      { tap: /Gavà/ },
    ],
    expect: { trips: ['Gavà → Barcelona-Sants mask 10'] },
  },
  // ── The examples in the /viaje prompt must work when copied as they are ───────────────────
  {
    name: 'prompt-example-line',
    steps: ['/viaje', 'la R4 de Sants a Barberà, por las tardes', 'todos los días'],
    expect: { trips: ['Barcelona-Sants → Barberà del Vallès LINE mask 127'] },
    never: [/agente/, /No encuentro/],
  },
  {
    name: 'prompt-example-train',
    steps: ['/viaje', 'de Gavà a Sants a las 7:50, de lunes a jueves', 'el primero'],
    expect: { trips: ['Gavà → Barcelona-Sants mask 15'] },
    never: [/agente/, /No encuentro/],
  },
  {
    name: 'prompt-example-line-only',
    steps: ['/viaje', 'la R2 Sud', 'de Castelldefels a Sants', 'todo el día', 'L-V'],
    expect: { trips: ['Castelldefels → Barcelona-Sants LINE mask 31'] },
    never: [/agente/, /No encuentro/],
  },
  // ── Several lines on one section (5 Dec 2026: Pablo wanted the R7 and got R4/R7) ─────────
  {
    name: 'line-named-r7-only',
    steps: [
      'quiero seguir la R7 de Fabra i Puig a Cerdanyola del Vallès',
      { tap: /Solo la R7/ },
      'de 6 a 10 y de 17 a 22',
      'de viernes a domingo',
    ],
    expect: { trips: ['Barcelona Fabra i Puig → Cerdanyola del Vallès LINE R7 mask 112'] },
    never: [/agente/],
  },
  {
    // Named the R7, but the R4 serves the same stretch: offered, and "las dos" taken.
    name: 'line-named-r7-takes-both',
    steps: [
      'quiero seguir la R7 de Fabra i Puig a Cerdanyola del Vallès, por las tardes, L-V',
      'las dos',
    ],
    expect: { trips: ['Barcelona Fabra i Puig → Cerdanyola del Vallès LINE R4/R7 mask 31'] },
    never: [/agente/],
  },
  {
    // F40: the real chat of 11 Dec 2026, word for word. The section was asked for again.
    name: 'line-follow-request-r7-section',
    steps: [
      'quiero darle seguimiento a la R7 entre Fabra i Puig y Cerdanyola',
      { tap: /Cerdanyola del Vallès/ },
      { tap: /Solo la R7/ },
      { tap: /Tardes/ },
      { tap: /Todos los días/ },
    ],
    expect: { trips: ['Barcelona Fabra i Puig → Cerdanyola del Vallès LINE R7 mask 127'] },
    never: [/agente/, /Entre qué estaciones/],
  },
  {
    name: 'line-asks-which-line',
    steps: [
      '/viaje de Fabra i Puig a Cerdanyola del Vallès, sin hora fija',
      { tap: /Solo la R7/ },
      { tap: /Tardes/ },
      { tap: /Todos los días/ },
    ],
    expect: { trips: ['Barcelona Fabra i Puig → Cerdanyola del Vallès LINE R7 mask 127'] },
    never: [/agente/],
  },
  {
    // F25: the real chat of 5 Dec 2026, 21:07.
    name: 'line-whole-line',
    steps: [
      '/viaje la R2S',
      // F42: Renfe now runs the R2 Sud as R2 and keeps "R2S" on one stray Reus → Sant Vicenç
      // train, so the timetable no longer says where the R2 Sud starts and ends: the bot asks
      // for the section (it used to save the stray train's ends). The rider names it, and the
      // watch is on the R2 that serves it.
      'cojo toda la linea, de principio a fin',
      'de Sant Vicenç de Calders a Estació de França',
      { tap: /^Solo la R2$/ },
      { tap: /Todo el día/ },
      { tap: /Todos los días/ },
    ],
    expect: { trips: ['Sant Vicenç de Calders → Barcelona Estació de França LINE R2 mask 127'] },
    never: [/agente/, /Reus/],
  },
  {
    name: 'line-fix-lines-at-confirm',
    confirm: 'manual',
    steps: [
      '/viaje de Fabra i Puig a Cerdanyola del Vallès, sin hora fija, por las tardes, L-V',
      'cualquiera',
      'no, solo la R7',
      'sí',
    ],
    expect: { trips: ['Barcelona Fabra i Puig → Cerdanyola del Vallès LINE R7 mask 31'] },
    never: [/agente/, /No he entendido/],
  },
  // ── Human in the loop: nothing is saved until the user says "sí" ────────────────────────────
  {
    name: 'confirm-typed-fix-days',
    confirm: 'manual',
    steps: [
      '/viaje de Gavà a Sants, sin hora fija, por las mañanas, L-V',
      'no, solo de lunes a jueves',
      'sí',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants LINE mask 15'] },
    never: [/agente/],
  },
  {
    name: 'confirm-cancel-saves-nothing',
    confirm: 'manual',
    steps: ['/viaje de Gavà a Sants, sin hora fija, por las mañanas, L-V', { tap: /Cancelar/ }],
    expect: { trips: [] },
  },
  {
    name: 'confirm-fix-button-hours',
    confirm: 'manual',
    steps: [
      '/viaje de Gavà a Sants, sin hora fija, por las mañanas, L-V',
      { tap: /Corregir/ },
      { tap: /Horas/ },
      'de 7 a 9',
      'vale, guárdalo',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants LINE mask 31'] },
    never: [/agente/, /No he entendido/],
  },
  {
    name: 'confirm-train-new-time',
    confirm: 'manual',
    steps: [
      '/viaje de Gavà a Sants a las 8, L-V',
      'el primero',
      'mejor a las 7',
      'el primero',
      'sí',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants mask 31'] },
    never: [/agente/],
  },
  {
    name: 'confirm-question-keeps-pending',
    confirm: 'manual',
    steps: [
      '/viaje de Gavà a Sants, sin hora fija, por las mañanas, L-V',
      '¿hay retrasos ahora en la R2 Sud?',
      'sí',
    ],
    expect: { trips: ['Gavà → Barcelona-Sants LINE mask 31'] },
  },
  {
    name: 'confirm-delete-trip',
    confirm: 'manual',
    steps: [
      '/viaje de Gavà a Sants, sin hora fija, por las mañanas, L-V',
      'ok',
      '/mis_viajes',
      { tap: /Quitar/ },
      { tap: /Sí, quitar/ },
    ],
    expect: { trips: [] },
  },
];

interface Button {
  text: string;
  data: string;
}

async function run(profile: Profile, timetable: Awaited<ReturnType<typeof loadTimetable>>) {
  const db = drizzle(new PGlite(), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  const repo = new Repo(db as unknown as Db);
  const out: string[] = [];
  let buttons: Button[] = [];
  let messageId = 100;
  const seen = { confirm: false }; // the last reply asked "¿Está bien?"
  const transport: Transformer = async (_prev, method, payload) => {
    const p = payload as Record<string, unknown>;
    if (method === 'sendMessage' || method === 'editMessageText') {
      const kb = (p.reply_markup as { inline_keyboard?: Button[][] } | undefined)?.inline_keyboard;
      if (kb) {
        buttons = kb.flat().map((b) => ({
          text: b.text,
          data: (b as unknown as { callback_data?: string }).callback_data ?? '',
        }));
        seen.confirm = buttons.some((b) => b.data.startsWith('cf:yes:'));
      }
      const text = String(p.text).replace(/<[^>]+>/g, '');
      out.push(
        `  bot${method === 'editMessageText' ? ' (edit)' : ''}: ${text.replaceAll('\n', '\n       ')}`,
      );
      if (kb)
        out.push(
          `       [${kb.map((row) => row.map((b) => b.text).join(' | ')).join(']\n       [')}]`,
        );
    } else if (method === 'editMessageReplyMarkup') {
      const kb = (p.reply_markup as { inline_keyboard?: Button[][] } | undefined)?.inline_keyboard;
      if (kb?.length) {
        buttons = kb.flat().map((b) => ({
          text: b.text,
          data: (b as unknown as { callback_data?: string }).callback_data ?? '',
        }));
        out.push(
          `  bot (buttons): [${kb.map((row) => row.map((b) => b.text).join(' | ')).join(']\n       [')}]`,
        );
      }
    }
    const result =
      method === 'sendMessage' || method === 'editMessageText'
        ? { message_id: ++messageId, date: 0, chat: { id: 42, type: 'private' }, text: '' }
        : true;
    return { ok: true, result } as never;
  };
  const bot = createBot({
    transport,
    token: 'qa',
    repo,
    network: config.network,
    timetable: () => timetable,
    feed: () => ({
      snapshot: {
        feedTimestamp: NOW.getTime() / 1000,
        alerts: new Map([[MONTCADA_WORKS.id, MONTCADA_WORKS]]),
        trains: new Map(),
      },
      fetchedAt: NOW,
      downSince: null,
    }),
    botInfo: { id: 1, is_bot: true, first_name: 'QA', username: 'qa_bot' } as never,
    now: () => NOW,
    ask: async ({ text }) => `🤖 [agente] «${text}»`,
    log: (m, extra) => {
      if (m.includes('error')) out.push(`  !! ${m} ${JSON.stringify(extra)}`);
    },
  });
  await bot.init();
  let id = 1;
  const from = { id: 42, is_bot: false, first_name: 'QA', language_code: 'es' };
  const tap = (data: string): Update =>
    ({
      update_id: id++,
      callback_query: {
        id: String(id),
        from,
        chat_instance: '1',
        data,
        message: {
          message_id: messageId,
          date: 0,
          chat: { id: 42, type: 'private', first_name: 'QA' },
          text: '',
        },
      },
    }) as Update;
  for (const step of profile.steps) {
    let update: Update;
    if (typeof step === 'string') {
      out.push(`user: ${step}`);
      const cmd = step.startsWith('/') ? step.split(' ')[0]!.length : 0;
      update = {
        update_id: id++,
        message: {
          message_id: id,
          date: 0,
          chat: { id: 42, type: 'private', first_name: 'QA' },
          from,
          text: step,
          ...(cmd ? { entities: [{ type: 'bot_command', offset: 0, length: cmd }] } : {}),
        },
      } as Update;
    } else {
      const b = buttons.find((x) => step.tap.test(x.text));
      if (!b) {
        out.push(`user: (tap ${step.tap}) ✗ NO SUCH BUTTON`);
        break;
      }
      out.push(`user: (tap «${b.text}»)`);
      update = {
        update_id: id++,
        callback_query: {
          id: String(id),
          from,
          chat_instance: '1',
          data: b.data,
          message: {
            message_id: messageId,
            date: 0,
            chat: { id: 42, type: 'private', first_name: 'QA' },
            text: '',
          },
        },
      } as Update;
    }
    seen.confirm = false;
    await bot.handleUpdate(update);
    // A real user confirms what they asked for: tap «Sí» unless the profile answers itself.
    while (seen.confirm && profile.confirm !== 'manual') {
      seen.confirm = false;
      const yes = buttons.find((b) => b.data.startsWith('cf:yes:'))!;
      out.push(`user: (tap «${yes.text}») [auto]`);
      await bot.handleUpdate(tap(yes.data));
    }
  }
  const name = (s: string) => timetable.stations.get(s)?.name ?? s;
  const trips = await db.select().from(schema.trips);
  const saved = trips.map(
    (t) =>
      `${name(t.fromStationId)} → ${name(t.toStationId)} ${t.kind === 'line' ? `LINE ${t.line} ${JSON.stringify(t.windows)}` : `${t.line} ${t.trainNumber} ${String(Math.floor(t.departureMin! / 60)).padStart(2, '0')}:${String(t.departureMin! % 60).padStart(2, '0')}`} mask ${t.weekdays}`,
  );
  out.push(`SAVED: ${saved.join(' ; ') || '(none)'}`);
  let ok = true;
  if (profile.expect) {
    out.push(`WANTED: ${profile.expect.trips.join(' ; ')}`);
    ok =
      saved.length === profile.expect.trips.length &&
      profile.expect.trips.every((w) => {
        const [route, mask] = w.split(' mask ');
        const [from, toLine] = route!.split(' → ');
        const to = toLine!.replace(/ LINE.*$/, '');
        const re = (t: string) => (t.startsWith('/') ? new RegExp(t.slice(1, -1)) : null);
        return saved.some((x) => {
          const [sf, rest] = x.split(' → ');
          const fromOk = re(from!)?.test(sf!) ?? sf === from;
          const toOk = rest!.startsWith(`${to} `);
          // "A → B LINE R7 mask 127": the followed lines must match too.
          const lines = / LINE (\S+)$/.exec(route!)?.[1];
          const linesOk = !lines || x.includes(` LINE ${lines} `);
          return fromOk && toOk && linesOk && x.endsWith(` mask ${mask}`);
        });
      });
  }
  if (out.some((l) => l.includes('✗') || l.includes('!!'))) ok = false;
  for (const bad of profile.never ?? []) {
    if (out.some((l) => l.startsWith('  bot') && bad.test(l))) ok = false;
  }
  out.push(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
  return { text: out.join('\n'), ok };
}

const filter = process.argv[2];
if (!existsSync(QA_TIMETABLE))
  throw new Error(
    `QA timetable ${QA_TIMETABLE} is missing: copy data/gtfs/fomento_transit.zip there (see QA_TIMETABLE)`,
  );
const timetable = await loadTimetable(QA_TIMETABLE, config.network);
const results: [string, boolean][] = [];
for (const p of PROFILES.filter((p) => !filter || p.name.includes(filter))) {
  const { text, ok } = await run(p, timetable);
  console.log(`\n=== ${p.name} ===\n${text}`);
  results.push([p.name, ok]);
}
const failed = results.filter(([, ok]) => !ok);
console.log(
  `\n${results.length - failed.length}/${results.length} profiles pass${failed.length ? `; failing: ${failed.map(([n]) => n).join(', ')}` : ''}`,
);
process.exitCode = failed.length ? 1 : 0;
