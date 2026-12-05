import { describe, expect, it } from 'vitest';
import {
  alertAffectsTrip,
  classifyAlert,
  alternativeLines,
  lineNamedOnlyAsAlternative,
  decideNotifications,
  EMPTY_WATCH_STATE,
  stationsMentioned,
  type Alert,
  type Station,
  type TripScope,
  type WatchInput,
  type WatchState,
} from '../src/index.ts';

const NOW = 1_796_400_000; // seconds; any fixed instant

const alert = (over: Partial<Alert>): Alert => ({
  id: 'A',
  version: 'v1',
  text: '',
  lines: [],
  routeIds: [],
  stopIds: [],
  taggedAllLines: false,
  start: NOW - 600,
  end: null,
  ...over,
});

// Station ids are made up; names are Renfe's.
const stations: Station[] = [
  ['1', 'Castelldefels'],
  ['2', 'Gavà'],
  ['3', 'Barcelona-Sants'],
  ['4', 'Montcada Bifurcació'],
  ['5', 'Barcelona Fabra i Puig'],
  ['6', 'Cerdanyola del Vallès'],
  ['7', 'Cerdanyola Universitat'],
  ['8', 'Viladecans'],
  ['9', 'El Prat de Llobregat'],
].map(([id, name]) => ({ id: id!, name: name!, lat: 0, lon: 0, lines: [] }));

// A commuter on the R2S from Castelldefels to Sants.
const r2sCommuter: TripScope = { lines: ['R2S'], section: new Set(['1', '2', '8', '9', '3']) };
// A commuter on the R7 from Fabra i Puig to Cerdanyola Universitat.
const r7Commuter: TripScope = { lines: ['R7'], section: new Set(['5', '4', '6', '7']) };

// Real texts from Renfe's feed, 4 Dec 2026.
const MONTCADA =
  'Sin servicio ferroviario por obras en el entorno de Montcada Bifurcació. El trayecto entre Fabra i Puig y Montcada Bifurcació se realiza mediante los servicios de la línea R4. Servicio alternativo por carretera entre Cerdanyola del Vallès y Cerdanyola Universitat.';
const CASTELLDEFELS_R2 =
  'Por obras de Adif en el entorno de Castelldefels, del 12 de noviembre al 14 de diciembre se modifica temporalmente el servicio de la línea R2. Los trenes Granollers Centre - Castelldefels iniciarán y finalizarán su recorrido en Gavà.';

describe('alert kind', () => {
  it('treats works and long-running notices as planned, recent plain notices as live', () => {
    expect(classifyAlert(alert({ text: MONTCADA }), NOW)).toBe('planned');
    expect(classifyAlert(alert({ text: CASTELLDEFELS_R2 }), NOW)).toBe('planned');
    const breakdown = 'Retrasos por una avería en la infraestructura en Gavà.';
    expect(classifyAlert(alert({ text: breakdown }), NOW)).toBe('live');
    expect(classifyAlert(alert({ text: breakdown, start: NOW - 2 * 86400 }), NOW)).toBe('planned');
  });
});

describe('alert relevance', () => {
  it('finds station names in free text, without "Barcelona" and across accents', () => {
    expect([...stationsMentioned(MONTCADA, stations)].sort()).toEqual(['4', '5', '6', '7']);
  });

  it('needs the commuter line: an R2 notice does not hit an R2S commuter', () => {
    const a = alert({ text: CASTELLDEFELS_R2, lines: ['R2'] });
    expect(alertAffectsTrip(a, r2sCommuter, stations)).toBe(false);
    expect(alertAffectsTrip(a, { ...r2sCommuter, lines: ['R2'] }, stations)).toBe(true);
  });

  it('needs the section: a station-named alert off the commuter section is ignored', () => {
    const a = alert({ text: MONTCADA, lines: ['R7'] });
    expect(alertAffectsTrip(a, r7Commuter, stations)).toBe(true);
    const elsewhere = { lines: ['R7'], section: new Set(['3']) };
    expect(alertAffectsTrip(a, elsewhere, stations)).toBe(false);
  });

  it('a line alert naming no station affects the whole line', () => {
    const a = alert({ text: 'Retrasos de hasta 15 minutos por una incidencia.', lines: ['R2S'] });
    expect(alertAffectsTrip(a, r2sCommuter, stations)).toBe(true);
  });

  it('alerts tagged to every line count only if the text names the line or the section', () => {
    const all = { lines: ['R1', 'R2', 'R2N', 'R2S', 'R3', 'R4'], taggedAllLines: true };
    expect(alertAffectsTrip(alert({ ...all, text: MONTCADA }), r2sCommuter, stations)).toBe(false);
    expect(alertAffectsTrip(alert({ ...all, text: MONTCADA }), r7Commuter, stations)).toBe(true);
    // "R2" must not match an R2S commuter.
    const r2 = alert({ ...all, text: 'Incidencia en la línea R2.' });
    expect(alertAffectsTrip(r2, r2sCommuter, stations)).toBe(false);
    const r2s = alert({ ...all, text: 'Incidencia en la línea R2S.' });
    expect(alertAffectsTrip(r2s, r2sCommuter, stations)).toBe(true);
  });
});

describe('a line named as the alternative (F20)', () => {
  // Pablo's R4 watch, Sants ↔ Barberà: it runs through Fabra i Puig and Montcada Bifurcació.
  const r4Commuter: TripScope = { lines: ['R4'], section: new Set(['3', '5', '4']) };

  it('the R4 doing the job of a closed line is not an incident on the R4', () => {
    expect(lineNamedOnlyAsAlternative(MONTCADA, 'R4')).toBe(true);
    // Renfe tags it to many lines, or to R4 among a few: either way it is not about R4.
    const all = { lines: ['R1', 'R2', 'R2N', 'R2S', 'R3', 'R4', 'R7'], taggedAllLines: true };
    expect(alertAffectsTrip(alert({ ...all, text: MONTCADA }), r4Commuter, stations)).toBe(false);
    const some = { lines: ['R3', 'R4', 'R7'] };
    expect(alertAffectsTrip(alert({ ...some, text: MONTCADA }), r4Commuter, stations)).toBe(false);
    // Still relevant to the R7 riders whose trains are gone.
    expect(alertAffectsTrip(alert({ ...some, text: MONTCADA }), r7Commuter, stations)).toBe(true);
  });

  it('F21: a watch on R4 and R7 keeps the alert for its R7; the R4 is named as the way round', () => {
    // Renfe's real tagging: every line (taggedAllLines).
    const all = { lines: ['R1', 'R2', 'R3', 'R4', 'R7'], taggedAllLines: true };
    const both: TripScope = { lines: ['R4', 'R7'], section: new Set(['5', '4', '6']) };
    expect(alertAffectsTrip(alert({ ...all, text: MONTCADA }), both, stations)).toBe(true);
    expect(alertAffectsTrip(alert({ ...all, text: MONTCADA }), r7Commuter, stations)).toBe(true);
    expect(alertAffectsTrip(alert({ ...all, text: MONTCADA }), r4Commuter, stations)).toBe(false);
    expect(alternativeLines(MONTCADA)).toEqual(['R4']);
  });

  it('an alert about the R4 that also names it as the way round still counts', () => {
    const text =
      'Retrasos en la línea R4 por una avería en Montcada Bifurcació. Se recomienda utilizar la R3.';
    expect(lineNamedOnlyAsAlternative(text, 'R4')).toBe(false);
    expect(alertAffectsTrip(alert({ text, lines: ['R4'] }), r4Commuter, stations)).toBe(true);
    expect(lineNamedOnlyAsAlternative(text, 'R3')).toBe(true);
    expect(
      lineNamedOnlyAsAlternative('Els viatgers poden fer el trajecte mitjançant la R4.', 'R4'),
    ).toBe(true);
  });
});

describe('notifications for a watched train', () => {
  const run = (delaysMin: (number | 'cancelled' | null)[], minutesToDeparture = 30) => {
    let state: WatchState = EMPTY_WATCH_STATE;
    const log: string[] = [];
    for (const d of delaysMin) {
      const input: WatchInput = {
        train:
          d === null
            ? null
            : d === 'cancelled'
              ? { delaySec: 0, cancelled: true }
              : { delaySec: d * 60, cancelled: false },
        minutesToDeparture,
        incidents: [],
      };
      const r = decideNotifications(state, input);
      state = r.state;
      log.push(
        r.notifications
          .map((n) => (n.type === 'delayed' ? `delayed ${n.delayMin}` : n.type))
          .join(',') || '-',
      );
    }
    return log;
  };

  it('does not flap when a delay oscillates around the threshold (R2S 28380: +5, +4, +5)', () => {
    expect(run([0, 5, 4, 5, 4, 5])).toEqual(['-', 'delayed 5', '-', '-', '-', '-']);
  });

  it('notifies again only per +5 min, and once when it is back below 3 min', () => {
    expect(run([6, 8, 11, 12, 7, 2, 1, 6])).toEqual([
      'delayed 6',
      '-',
      'delayed 11',
      '-',
      '-',
      'recovered',
      '-',
      'delayed 6',
    ]);
  });

  it('notifies a cancellation once', () => {
    expect(run([0, 'cancelled', 'cancelled'])).toEqual(['-', 'cancelled', '-']);
  });

  it('says "no data" once, only close to departure', () => {
    expect(run([null, null], 40)).toEqual(['-', '-']);
    expect(run([null, null, 0, null], 10)).toEqual(['no_data', '-', '-', 'no_data']);
  });

  it('notifies a live incident once, again never for edits, and once when resolved', () => {
    const inc = alert({ id: 'X', text: 'Avería en Gavà', lines: ['R2S'] });
    const base = { train: { delaySec: 0, cancelled: false }, minutesToDeparture: 30 };
    const a = decideNotifications(EMPTY_WATCH_STATE, { ...base, incidents: [inc] });
    expect(a.notifications.map((n) => n.type)).toEqual(['incident']);
    const b = decideNotifications(a.state, {
      ...base,
      incidents: [{ ...inc, version: 'v2', text: 'Avería en Gavà, se restablece' }],
    });
    expect(b.notifications).toEqual([]);
    const c = decideNotifications(b.state, { ...base, incidents: [] });
    expect(c.notifications).toEqual([
      { type: 'incident_resolved', alertId: 'X', text: 'Avería en Gavà, se restablece' },
    ]);
  });
});

describe('notifications: unknown is not the same as fine', () => {
  it('does not say "no data" for a train that has not started yet', () => {
    const r = decideNotifications(EMPTY_WATCH_STATE, {
      train: 'not_started',
      minutesToDeparture: 10,
      incidents: [],
    });
    expect(r.notifications).toEqual([]);
  });

  it('keeps notified incidents while the feed is down (unknown, not resolved)', () => {
    const inc = alert({ id: 'X', text: 'Avería', lines: ['R2S'] });
    const base = { train: null, minutesToDeparture: 30 } as const;
    const a = decideNotifications(EMPTY_WATCH_STATE, { ...base, incidents: [inc] });
    const down = decideNotifications(a.state, { ...base, incidents: null });
    expect(down.notifications).toEqual([]);
    expect(Object.keys(down.state.incidents)).toEqual(['X']);
  });
});
