/**
 * Live demo of the feed slice: polls Renfe every 30 s, prints Rodalies events, and persists the
 * last state in Postgres (docker compose up -d). Stop it and start it again: the first poll after
 * a restart reports only what changed meanwhile, never the whole feed again.
 * Run: pnpm poll   (Ctrl+C to stop; POLL_ONCE=1 for a single poll)
 */
import { type FeedEvent } from '@rodalies-radar/core';
import { config } from './config.ts';
import { connect, runMigrations } from './db/index.ts';
import { TimetableService } from './gtfs.ts';
import { Poller } from './poller.ts';

function describe(e: FeedEvent): string {
  switch (e.type) {
    case 'alert_new':
    case 'alert_updated':
    case 'alert_cleared': {
      const lines = e.alert.taggedAllLines
        ? `ALL (${e.alert.lines.length})`
        : e.alert.lines.join(',') || 'stops';
      return `${e.type.padEnd(15)} ${e.alert.id} [${lines}] ${e.alert.text.slice(0, 100)}`;
    }
    case 'train_delay_changed':
      return `delay           ${e.train.line} ${e.train.trainNumber} ${e.previousDelaySec === null ? 'new' : `+${Math.round(e.previousDelaySec / 60)}`} → +${Math.round((e.train.delaySec ?? 0) / 60)} min, next stop ${e.train.nextStopId}`;
    case 'train_cancelled':
      return `cancelled       ${e.train.line} ${e.train.trainNumber} next stop ${e.train.nextStopId}`;
  }
}

const { db, close } = connect();
await runMigrations(db);
const timetables = new TimetableService(config.dataDir + 'gtfs/', { network: config.network });
await timetables.start();
const timetable = timetables.timetable;
const stamp = () => new Date().toLocaleTimeString('es-ES');

const poller = new Poller(db, {
  network: config.network,
  networkStops: new Set(timetable.stations.keys()),
  onPoll: ({ snapshot, events, fetchMs, feedAgeSec }) => {
    console.log(
      `\n[${stamp()}] ${snapshot.trains.size} Rodalies trains, ${snapshot.alerts.size} alerts · feed age ${feedAgeSec ?? '?'} s · fetch ${fetchMs} ms · ${events.length} events`,
    );
    for (const e of events) console.log('  ' + describe(e));
  },
  onUnavailable: (error, since) => {
    // Never "no incidents": say the data is missing, since when, and keep the last good state.
    console.log(
      `\n[${stamp()}] NOT AVAILABLE since ${since.toLocaleTimeString('es-ES')}: ${error.message} · retry in ${Math.round(poller.nextDelayMs() / 1000)} s`,
    );
  },
});
const restoredAt = await poller.restore();
console.log(
  restoredAt
    ? `restored the last state from ${restoredAt.toLocaleTimeString('es-ES')} (${poller.current?.alerts.size} alerts, ${poller.current?.trains.size} trains)`
    : 'no saved state: the first poll reports everything as new',
);

if (process.env.POLL_ONCE) {
  await poller.pollOnce();
  await close();
} else {
  poller.start();
  process.on('SIGINT', () => {
    poller.stop();
    void close().then(() => process.exit(0));
  });
}
