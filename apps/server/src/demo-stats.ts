/**
 * Real numbers for the demo video (private/DEMO-VIDEO-PLAN.md, section 5). Read-only: it
 * reads the live database and the timetable file, writes nothing, sends nothing.
 * Run: pnpm demo:stats [from] [to]   (default Calafell → Passeig de Gràcia)
 */
import {
  alertAffectsTrip,
  deserializeSnapshot,
  resolveStation,
  tripScope,
  type Alert,
  type SerializedSnapshot,
} from '@rodalies-radar/core';
import { desc, sql } from 'drizzle-orm';
import { config } from './config.ts';
import { connect, schema } from './db/index.ts';
import { loadTimetable } from './gtfs.ts';

const [fromQuery = 'Calafell', toQuery = 'Passeig de Gràcia'] = process.argv.slice(2);

const { db, close } = connect();
try {
  // 1. Feed reliability: every poll the server has made, with its gaps (the server was not
  //    always running, so this is "of the polls made", never "24/7").
  const [polls] = await db
    .select({
      total: sql<number>`count(*)::int`,
      failed: sql<number>`(count(*) filter (where not ${schema.feedPolls.ok}))::int`,
      stale: sql<number>`(count(*) filter (where ${schema.feedPolls.ok} and ${schema.feedPolls.feedAgeSec} > 180))::int`,
      first: sql<string>`min(${schema.feedPolls.at})::text`,
      last: sql<string>`max(${schema.feedPolls.at})::text`,
    })
    .from(schema.feedPolls);
  if (!polls) throw new Error('no feed_polls rows');
  const errors = await db
    .select({
      error: schema.feedPolls.error,
      n: sql<number>`count(*)::int`,
    })
    .from(schema.feedPolls)
    .where(sql`not ${schema.feedPolls.ok}`)
    .groupBy(schema.feedPolls.error)
    .orderBy(desc(sql`count(*)`));
  const recent = await db
    .select({ at: schema.feedPolls.at, error: schema.feedPolls.error })
    .from(schema.feedPolls)
    .where(sql`not ${schema.feedPolls.ok}`)
    .orderBy(desc(schema.feedPolls.at))
    .limit(8);

  // 2. Alerts right now, judged with the same relevance rule as the warnings.
  const [state] = await db.select().from(schema.feedState).limit(1);
  const snapshot = state ? deserializeSnapshot(state.snapshot as SerializedSnapshot) : undefined;
  const timetable = await loadTimetable(
    `${config.dataDir}gtfs/fomento_transit.zip`,
    config.network,
  );
  const stations = [...timetable.stations.values()];
  const from = resolveStation(stations, fromQuery, config.network);
  const to = resolveStation(stations, toQuery, config.network);
  if (!from || !to) throw new Error(`station not found: ${!from ? fromQuery : toQuery}`);
  const scope = tripScope(timetable, from.id, to.id);
  const alerts: Alert[] = snapshot ? [...snapshot.alerts.values()] : [];
  const onLines = alerts.filter((a) => a.lines.some((l) => scope.lines.includes(l)));
  const affecting = alerts.filter((a) => alertAffectsTrip(a, scope, stations, config.network));

  const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)} %` : '-');
  console.log(`\n# Demo stats · ${new Date().toISOString()}\n`);
  console.log('## Renfe real-time feed (polls made by this server)');
  console.log(`- ${polls.total} polls from ${polls.first} to ${polls.last}`);
  console.log(
    `- failed: ${polls.failed} (${pct(polls.failed, polls.total)}) · stale > 3 min: ${polls.stale}`,
  );
  for (const e of errors) console.log(`  - ${e.n} × ${e.error}`);
  console.log('- latest failures (for the on-screen log):');
  for (const r of recent) console.log(`  - ${r.at.toISOString()} ${r.error}`);

  console.log(
    `\n## Alerts in the last snapshot (fetched ${state?.fetchedAt.toISOString() ?? 'never'})`,
  );
  console.log(
    `- trip: ${from.name} → ${to.name} · lines ${scope.lines.join(', ')} · ${scope.section.size} stations`,
  );
  console.log(`- active alerts: ${alerts.length}`);
  console.log(`- tagged to every line: ${alerts.filter((a) => a.taggedAllLines).length}`);
  console.log(`- tagged to one of the trip's lines: ${onLines.length}`);
  console.log(`- affect this trip (line AND section): ${affecting.length}`);
  for (const a of alerts) {
    const mark = affecting.includes(a) ? 'AFFECTS' : onLines.includes(a) ? 'line only' : '-';
    console.log(
      `  - [${mark}] ${a.id} · ${a.lines.length} lines${a.taggedAllLines ? ' (all)' : ''} · ${a.text.slice(0, 140)}`,
    );
  }
} finally {
  await close();
}
