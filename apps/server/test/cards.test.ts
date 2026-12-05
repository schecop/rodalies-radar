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
});
