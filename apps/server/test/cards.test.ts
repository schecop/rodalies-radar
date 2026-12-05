import { describe, expect, it } from 'vitest';
import { clip, renderLineCard } from '../src/bot/cards.ts';

// The planned-works text Renfe sent on 5 Dec 2026 (R4 users saw it cut before "de la línea R4").
const MONTCADA =
  'Sin servicio ferroviario por obras en el entorno de Montcada Bifurcació. El trayecto entre Fabra i Puig y Montcada Bifurcació se realiza mediante los servicios de la línea R4. Servicio alternativo por carretera entre Cerdanyola del Vallès y Cerdanyola Universitat.';

describe('cards', () => {
  it('F19: clips alerts at a sentence end, never mid-sentence', () => {
    expect(clip(MONTCADA, 320)).toBe(MONTCADA);
    expect(clip(MONTCADA, 200)).toBe(
      'Sin servicio ferroviario por obras en el entorno de Montcada Bifurcació. El trayecto entre Fabra i Puig y Montcada Bifurcació se realiza mediante los servicios de la línea R4. (…)',
    );
    // One long sentence: cut at the limit, with an ellipsis.
    expect(clip('a'.repeat(50), 20)).toBe(`${'a'.repeat(19)}…`);
  });

  it('F18: a line card with a +8 train does not say "en hora"', () => {
    const html = renderLineCard({
      lines: ['R4'],
      aName: 'Barcelona-Sants',
      bName: 'Barberà del Vallès',
      window: { start: 19 * 60, end: 20 * 60 },
      liveIncidents: [],
      plannedNotices: [],
      health: { trains: 9, live: 9, late: 0, cancelled: 0, worstDelayMin: 8 },
      there: [],
      back: [],
      feed: { timestamp: null, fetchedAt: new Date() },
      now: new Date(),
    });
    expect(html).toMatch(/🟡 Retrasos leves \(hasta \+8 min\)/);
    expect(html).not.toMatch(/en hora/);
  });

  it('F21: an R7 card points at the R4 when Renfe sends R7 riders to it', () => {
    const notice = {
      id: 'm',
      version: 'v',
      text: MONTCADA,
      lines: ['R3', 'R4', 'R7'],
      routeIds: [],
      stopIds: [],
      taggedAllLines: true,
      start: null,
      end: null,
    };
    const card = (lines: string[]) =>
      renderLineCard({
        lines,
        sectionLines: ['R4', 'R7'],
        aName: 'Barcelona Fabra i Puig',
        bName: 'Cerdanyola del Vallès',
        window: { start: 17 * 60, end: 22 * 60 },
        liveIncidents: [],
        plannedNotices: [notice],
        health: null,
        there: [],
        back: [],
        feed: { timestamp: null, fetchedAt: new Date() },
        now: new Date(),
      });
    expect(card(['R7'])).toContain('↪️ La <b>R4</b> sí pasa por tu tramo');
    // Following both: nothing to point at.
    expect(card(['R4', 'R7'])).not.toMatch(/↪️/);
  });
});
