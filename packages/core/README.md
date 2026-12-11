# @rodalies-radar/core

Pure logic for Rodalies de Catalunya: static GTFS timetable, GTFS-RT alerts and trip updates, alert relevance, and the tools behind the [Rodalies Radar](https://github.com/schecop/rodalies-radar) Telegram bot and its MCP server.

**Unofficial.** Not affiliated with Renfe, Adif or Rodalies de Catalunya. Data comes from Renfe's public open-data feeds.

No database, no network beyond Renfe's feeds, no framework: the same code runs in the bot and in a stateless MCP server.

## Use

```ts
import {
  MCP_TOOLS,
  RODALIES,
  buildSnapshot,
  fetchFeed,
  fetchStaticGtfs,
  loadTimetableFromZip,
  runTool,
} from '@rodalies-radar/core';

const timetable = await loadTimetableFromZip(await fetchStaticGtfs(), RODALIES);
const snapshot = buildSnapshot(
  await fetchFeed('alerts'),
  await fetchFeed('tripUpdates'),
  new Set(timetable.stations.keys()),
  RODALIES,
);

const ctx = { timetable, network: RODALIES, snapshot, feedDownSince: null, now: new Date(), myTrips: [] };
const result = runTool('departures', { from: 'Castelldefels', to: 'Sants' }, ctx, MCP_TOOLS);
```

`MCP_TOOLS` holds `find_station`, `departures`, `plan_journey`, `line_status` and `line_alerts`, each with a name, a description and a JSON Schema for its input, ready to register in an MCP server. `MCP_TOOLS_ES` is the same list with descriptions and parameter help in Spanish. Results are plain JSON.

## Rules the tools keep

- **Never a silent fallback.** A missing or stale feed (older than 3 minutes) is reported as unavailable, with the time since when, never as "no incidents".
- **Relevance over coverage.** An alert counts for a journey only if it touches its line and its section.
- Times are Europe/Madrid. The timetable covers the weeks Renfe publishes. Replacement buses are not in it.

Download the static GTFS (about 30 MB) at most once a day. The bot refreshes it at 05:15 Madrid, and `msUntilNextRefresh()` gives the wait until then.

## License

MIT
