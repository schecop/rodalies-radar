# @rodalies-radar/mcp

An MCP server for **Rodalies de Catalunya** (Barcelona's commuter rail): stations, departures,
journeys with live connection checks, line status and live incidents, from Renfe's open data.
It runs locally over stdio, so it works with any MCP client.

> Unofficial. Not affiliated with Renfe or Rodalies de Catalunya.

## Use it

Claude Code:

```sh
claude mcp add rodalies -- npx -y @rodalies-radar/mcp
```

Any other client (Claude Desktop, Cursor…):

```json
{
  "mcpServers": {
    "rodalies": { "command": "npx", "args": ["-y", "@rodalies-radar/mcp"] }
  }
}
```

Then ask your agent, for example: *"¿Hay incidencias en la R2 entre Gavà y Sants? ¿Y el próximo tren?"*

Node 24 or newer. The first call downloads Renfe's timetable (~16 MB, kept on disk for the day):
it takes a few seconds; later calls are instant.

## Tools

All read-only.

| Tool | What it does |
| --- | --- |
| `find_station` | Stations by name (Spanish or Catalan, typos allowed) |
| `departures` | Departures between two stations, with live delays and cancellations |
| `plan_journey` | A → B with up to one change, flagging connections a live delay breaks |
| `line_status` | A line's live state: late and cancelled trains, incidents |
| `line_alerts` | Renfe's alerts on a line or a section, live incidents apart from planned works |

When Renfe's real-time feed is down or stale, results say *"live data unavailable since HH:MM"*,
never "no incidents".

## How it works

The tools are [`@rodalies-radar/core`](https://www.npmjs.com/package/@rodalies-radar/core), the same
tested code behind the Rodalies Radar Telegram bot. Gentle with Renfe: the timetable is downloaded at
most once a day (refreshed after 05:15 Madrid), the live feeds at most once every 30 s, and requests
pause for 10 minutes if Renfe rate-limits.

Environment (optional): `RODALIES_MCP_CACHE_DIR` (where the timetable zip is kept; default the OS temp
folder), `RODALIES_MCP_GTFS_FILE` (a local GTFS zip instead of downloading).

## Data

Renfe open data ([data.renfe.com](https://data.renfe.com)): Cercanías timetable (GTFS) and real-time
alerts and trip updates (GTFS-RT), licence [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Every result credits the source.

Source: [github.com/schecop/rodalies-radar](https://github.com/schecop/rodalies-radar). MIT licence.
