export type Item = { bucket: string; [key: string]: string | number | null };
export interface TimelineData {
  start: string;
  end: string;
  days: number;
  series: { turns: Item[]; warnings: Item[]; feed: Item[] };
}
const localDay = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
const stamp = (d: Date, hourly: boolean) =>
  hourly
    ? new Intl.DateTimeFormat('es-ES', {
        timeZone: 'Europe/Madrid',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'shortOffset',
      }).format(d)
    : localDay(d);
export function timeline(d: TimelineData) {
  const start = new Date(d.start).getTime(),
    end = new Date(d.end).getTime(),
    hourly = d.days === 1;
  const slots = new Map<
    string,
    { label: string; partial: boolean; turns?: Item; warnings?: Item; feed?: Item }
  >();
  for (let t = Math.floor(start / 3600000) * 3600000; t < end; t += 3600000) {
    const dt = new Date(t),
      key = hourly ? dt.toISOString() : localDay(dt);
    if (!slots.has(key))
      slots.set(key, {
        label: stamp(dt, hourly),
        partial: t < start || (!hourly && localDay(new Date(t - 1)) === key),
      });
  }
  const last = [...slots.values()].at(-1);
  if (last)
    last.partial ||= hourly
      ? end % 3600000 !== 0
      : localDay(new Date(end - 1)) === localDay(new Date(end));
  for (const kind of ['turns', 'warnings', 'feed'] as const)
    for (const row of d.series[kind]) {
      const dt = new Date(row.bucket),
        key = hourly ? dt.toISOString() : localDay(dt);
      const slot = slots.get(key);
      if (slot) slot[kind] = row;
    }
  return [...slots.values()];
}
