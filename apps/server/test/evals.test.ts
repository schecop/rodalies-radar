import { AGENT_TOOLS, formatMadridTime, madridClock } from '@rodalies-radar/core';
import { describe, expect, it } from 'vitest';
import { CASES, caseClock, expectedPatterns, expectInput } from '../src/evals/cases.ts';

/** The eval runner's free parts: case clocks and expected answers (the runs themselves are paid). */
describe('eval cases', () => {
  const SAT = new Date('2026-12-05T21:36:00+01:00');

  it('"sat 21:36" is the next Saturday after today; "sun 01:30" on the next Sunday', () => {
    const at = caseClock('sat 21:36', SAT);
    expect(madridClock(at).date).toBe('20261212');
    expect(formatMadridTime(at.getTime())).toBe('21:36');
    expect(madridClock(caseClock('sun 01:30', SAT)).date).toBe('20261206');
    expect(madridClock(caseClock('mon 07:00', SAT)).date).toBe('20261207');
    expect(() => caseClock('someday', SAT)).toThrow();
  });

  it('resolves "+N" dates against the case clock', () => {
    expect(expectInput({ from: 'Vic', date: '+2' }, SAT)).toEqual({
      from: 'Vic',
      date: '2026-12-07',
    });
    expect(expectInput({ from: 'Vic' }, SAT)).toEqual({ from: 'Vic' });
  });

  it('turns a departures result into the patterns the answer must contain', () => {
    const result = {
      total: 49,
      trains: [{ departs: '23:29' }, { departs: '00:00' }, { departs: '00:04' }],
      next_service: { departs: '05:08' },
    };
    const [last] = expectedPatterns(result, 'last');
    expect(last!.test('el R2N de las 0:04')).toBe(true);
    expect(last!.test('a las 00:04.')).toBe(true);
    expect(last!.test('a las 10:04')).toBe(false);
    expect(expectedPatterns(result, 'all')).toHaveLength(3);
    expect(expectedPatterns(result, 'second')[0]!.test('00:00')).toBe(true);
    expect(expectedPatterns(result, 'total')[0]!.test('Hay 49 trenes')).toBe(true);
    expect(expectedPatterns(result, 'total')[0]!.test('149')).toBe(false);
    expect(expectedPatterns(result, 'next_service')[0]!.test('a las 5:08')).toBe(true);
    expect(() => expectedPatterns({ trains: [] }, 'first')).toThrow(/no "first" time/);
    const [every] = expectedPatterns({ every_min: 15, trains: [] }, 'every_min');
    expect(every!.test('Pasa cada 15 minutos')).toBe(true);
    expect(every!.test('cada 115 min')).toBe(false);
    expect(() => expectedPatterns({ trains: [] }, 'every_min')).toThrow(/every_min/);
  });

  it('F28: by_line expects each line’s count, its directions summed, next to its name', () => {
    const result = {
      trains: [],
      by_line: [
        { line: 'R2S', towards: 'Aeroport', trains: 4 },
        { line: 'R11', trains: 4 },
        { line: 'R2S', towards: 'Sant Vicenç de Calders', trains: 2 },
        { line: 'R16', trains: 1 },
      ],
    };
    const patterns = expectedPatterns(result, 'by_line');
    expect(patterns).toHaveLength(3);
    const right = '6 de la R2S, R11: 4 y 1 de la R16.';
    for (const p of patterns) expect(p.test(right)).toBe(true);
    // The live failure: counted by hand from the rows.
    const wrong = '4 de la R2S, 3 de la R11, 2 de la R16.';
    expect(patterns.filter((p) => p.test(wrong))).toHaveLength(0);
    expect(() => expectedPatterns({ trains: [] }, 'by_line')).toThrow(/by_line/);
  });

  it('every case has a unique id and only asks for tools the agent has', () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const tools = new Set(AGENT_TOOLS.map((t) => t.name));
    for (const c of CASES) for (const t of c.tools ?? []) expect(tools).toContain(t);
  });
});
