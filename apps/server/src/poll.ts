/**
 * Live demo of the feed slice: polls Renfe every 30 s and prints Rodalies events.
 * Run: pnpm poll   (Ctrl+C to stop). The first poll prints every current alert as "new".
 */
import {
  buildSnapshot,
  diffSnapshots,
  fetchFeed,
  FeedUnavailableError,
  type FeedEvent,
  type Snapshot,
} from '@rodalies-radar/core';

const INTERVAL_MS = 30_000;
let previous: Snapshot | null = null;

function describe(e: FeedEvent): string {
  switch (e.type) {
    case 'alert_new':
    case 'alert_updated':
    case 'alert_cleared': {
      const lines = e.alert.taggedAllLines
        ? `ALL (${e.alert.lines.length})`
        : e.alert.lines.join(',') || 'stops';
      return `${e.type.padEnd(15)} ${e.alert.id} [${lines}] ${e.alert.text.slice(0, 110)}`;
    }
    case 'train_delayed':
      return `${e.type.padEnd(15)} ${e.train.line} ${e.train.trainNumber} +${Math.round((e.train.delaySec ?? 0) / 60)} min (before ${e.previousDelaySec === null ? 'unseen' : `+${Math.round(e.previousDelaySec / 60)}`}) next stop ${e.train.nextStopId}`;
    case 'train_recovered':
      return `${e.type.padEnd(15)} ${e.train.line} ${e.train.trainNumber} back to +${Math.round((e.train.delaySec ?? 0) / 60)} min`;
    case 'train_cancelled':
      return `${e.type.padEnd(15)} ${e.train.line} ${e.train.trainNumber} next stop ${e.train.nextStopId}`;
  }
}

async function pollOnce(): Promise<void> {
  const started = Date.now();
  const stamp = new Date().toLocaleTimeString('es-ES');
  try {
    const [alerts, tripUpdates] = await Promise.all([
      fetchFeed('alerts'),
      fetchFeed('tripUpdates'),
    ]);
    const next = buildSnapshot(alerts, tripUpdates);
    const events = diffSnapshots(previous, next);
    const lagSec = next.feedTimestamp ? Math.round(Date.now() / 1000 - next.feedTimestamp) : null;
    console.log(
      `\n[${stamp}] ${next.trains.size} Rodalies trains, ${next.alerts.size} alerts · feed age ${lagSec ?? '?'} s · fetch ${Date.now() - started} ms · ${events.length} events`,
    );
    for (const e of events) console.log('  ' + describe(e));
    previous = next;
  } catch (error) {
    if (error instanceof FeedUnavailableError) {
      // Never "no incidents": say the data is missing and keep the last good state.
      console.log(`\n[${stamp}] NOT AVAILABLE: ${error.message} (keeping the last good state)`);
    } else throw error;
  }
}

await pollOnce();
setInterval(() => void pollOnce(), INTERVAL_MS);
