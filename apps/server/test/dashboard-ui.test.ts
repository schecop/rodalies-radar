import { describe, expect, it } from 'vitest';
import { timeline } from '../../web/src/timeline.ts';

describe('Madrid time axis', () => {
  it('distinguishes the repeated hour and marks partial bounds', () => {
    const slots = timeline({
      start: '2026-10-24T02:30:00Z',
      end: '2026-10-25T02:30:00Z',
      days: 1,
      series: { turns: [], warnings: [], feed: [] },
    } as never);
    expect(slots.some((x) => x.label.includes('GMT+2'))).toBe(true);
    expect(slots.some((x) => x.label.includes('GMT+1'))).toBe(true);
    expect(slots[0]?.partial).toBe(true);
    expect(slots.at(-1)?.partial).toBe(true);
  });
  it.each([7, 30])('marks full days correctly at Madrid midnight for %s days', (days) => {
    const end = Date.parse('2026-12-08T23:00:00Z');
    const make = (offset: number) =>
      timeline({
        start: new Date(end - days * 86400000 + offset).toISOString(),
        end: new Date(end).toISOString(),
        days,
        series: { turns: [], warnings: [], feed: [] },
      } as never);
    expect(make(0)[0]?.partial).toBe(false);
    expect(make(0).at(-1)?.partial).toBe(false);
    expect(make(3600000)[0]?.partial).toBe(true);
    const nonMidnight = timeline({
      start: new Date(end - days * 86400000 + 3600000).toISOString(),
      end: new Date(end + 3600000).toISOString(),
      days,
      series: { turns: [], warnings: [], feed: [] },
    } as never);
    expect(nonMidnight.at(-1)?.partial).toBe(true);
  });
});
