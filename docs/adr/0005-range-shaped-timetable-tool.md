# ADR-0005: One range-shaped timetable tool that states its coverage

- **Date:** 2026-12-05
- **Status:** accepted

## Context
Users ask open questions about the timetable: the last train from a station, the latest of any line tonight, the first one on Monday, trains between 22 and 23, how often, how many, the next one after a given train. The agent had `next_trains`, which returned at most 8 departures within 3 hours, with the window chosen by the model (`time`, `limit`). It answered aggregates with a window and presented the edge of the window as a fact ("el último es el de las 22:41"; the R2N runs until 00:04), and nothing in the result said the list was cut short (F24, F26). Each new kind of question needed a flag and a prompt rule (`last: true` was the first). History kept only text, so on the next question the model disowned its own earlier answer.

## Decision
- **`departures` replaces `next_trains` for the agent.** It covers a range of one service day: by default from now to the end of service; for `pick: first | last` with no range, the whole day; or `after` / `before`. It counts every train in the range, lists a fixed number of rows chosen by `pick` (next 4, first 3, last 3, all up to 12; the model sets no limit), and summarises the range per line and direction (`by_line`: trains, first, last, usual gap) when the rows do not show it all, and always for `pick: all` or an `after` / `before` range (F28: with all 12 rows shown and no summary, the model counted per line by hand and got it wrong). A direction is the line plus the next stop, not the terminus: R2S trains to Vilanova and to Sant Vicenç run the same way, and their combined gap is the frequency a rider sees. Over 8 directions it falls back to one row per line (`by_line_grouping: "line"`, no gap: both directions interleave). A top-level `every_min` gives the frequency of the whole range when it has a destination or one direction (never across directions, also in the per-line fallback).
- **Every result states its coverage:** `covers` (whole day or times, lines), `total`, `shown` ("last 3 of 140"), `more_before`, `more_after`, `service_ends` (with `last_cancelled` / `last_running` when the last train is cancelled), and `next_service` (first train of the next service day) when few or none are left.
- **Service days are explicit:** they start at `Network.serviceDayStartSec` (04:00 for Rodalies). Before it, "today" is yesterday's service, "00:30" means after that day's midnight, and today's calendar date passed explicitly means that same running service (so it keeps its live data).
- **Live layer unchanged for "next from now":** trains that left up to 10 min ago stay while they may still be late, and rows are filtered by expected departure. Lists over the whole day keep scheduled order and mark each row live (`cancelled`, `already left`, `+8 min`, `not started`).
- **No silent empty lists:** an unknown line, a line that does not stop at the station, a day the loaded timetable does not cover (today included), or a range that ends before now is an error that says so. "No direct train: try plan_journey" appears only when the whole day has no direct train, not for an empty range.
- **History:** the latest exchange keeps its tool calls and results, compacted by `compactForHistory` (timetable facts plus the live values as a snapshot "as of HH:MM", alert texts shortened to 80 characters, at most 1,600 characters, enough for three journeys with live legs; F27: dropping the live values made the agent disown its own delays); older exchanges stay text only.
- `next_trains` stays as an alias in `runTool` (not offered to the model) so old traces can be replayed. Core `nextTrains` / `withLive` are unchanged for the bot cards and the watcher.

## Alternatives considered
- **Keep patching `next_trains`:** one flag and one prompt rule per question kind; the model still picks windows and truncation stays invisible.
- **A generic `query_timetable` (filters, group by, aggregate, order, limit):** the model has to compose the query right every time, the schema costs more cached tokens, and it still needs coverage fields. `pick` plus an always-on summary covers the questions seen.
- **Text-to-SQL or code execution:** needs the timetable in a database or a sandbox, breaks `packages/core` purity and MCP portability, adds generated-code tokens and a round trip, and service-day semantics (24:xx times, calendars) are where generated queries go wrong.
- **One tool per question (`first_train`, `last_train`, `frequency`…):** more definitions in the cached prefix and routing mistakes between near-identical tools.
- **The whole day in every result:** 275 rows at Passeig de Gràcia ≈ 8k tokens per call.

## Consequences
- One call answers first/last/latest/between/how many/how often. Real payloads (5 Dec, Passeig de Gràcia): last R2 trains 1.44k characters, latest of any line 1.47k, Vic → Barcelona on Monday 0.75k, R2 between 22 and 23 1.25k; 5–25 ms per call.
- `plan_journey` to a city searches once with the set of its stations (same results as planning to each station and merging, checked on 27 real cases, about 7× faster).
- The prompt loses its "last train", "R2 family" and "Barcelona" rules and gains one coverage rule.
- The dashboard's tool counts show `next_trains` for turns before this change and `departures` after.
- Revisit if evals show the model still lists rows as complete when `more_after` is true, or if `by_line` per direction grows too long at big stations (it falls back to one row per line over 8 directions).

## Later
- **Per-day epoch precompute:** `departuresOnDay` converts every departure to epoch ms with `serviceTimeToEpoch` (an `Intl` call each); one offset per service day would make a whole-day scan cheaper. Not needed at 5–25 ms per call.
- **`logQuestion` for city destinations:** the question log resolves `to: "Barcelona"` to no station id, so the dashboard misses city questions; log the city (or its first station) instead.
