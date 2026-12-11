/**
 * The one hook the demo uses to replace Renfe's feeds (`pnpm demo`). Unset in production:
 * main.ts then polls the real feeds. Set before main.ts is imported.
 */
import type { Network, Snapshot, Timetable } from '@rodalies-radar/core';

export type FeedSource = (ctx: { timetable: Timetable; network: Network }) => Promise<Snapshot>;

let override: FeedSource | null = null;

export function setFeedSourceOverride(source: FeedSource): void {
  override = source;
}

export function feedSourceOverride(): FeedSource | null {
  return override;
}
