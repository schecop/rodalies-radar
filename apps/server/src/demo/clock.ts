/**
 * Shifts the whole process's clock for the demo: `new Date()` and `Date.now()` start at `start`
 * and run at real speed, so cards, warnings and the agent's "[now: …]" all live on the demo's
 * Monday morning. Timers (setTimeout) are untouched: a 30 s poll is still 30 s.
 */
export function installDemoClock(start: Date): void {
  const RealDate = Date;
  const realStart = RealDate.now();
  const now = () => start.getTime() + (RealDate.now() - realStart);
  const DemoDate = function (...args: unknown[]) {
    if (!new.target) return new RealDate(now()).toString();
    return Reflect.construct(RealDate, args.length ? args : [now()], new.target) as Date;
  } as unknown as DateConstructor;
  Object.setPrototypeOf(DemoDate, RealDate); // Date.UTC, Date.parse
  Object.defineProperty(DemoDate, 'prototype', { value: RealDate.prototype }); // instanceof Date
  Object.defineProperty(DemoDate, 'now', { value: now });
  globalThis.Date = DemoDate;
}
