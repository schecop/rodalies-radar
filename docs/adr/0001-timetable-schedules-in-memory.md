# ADR-0001: Timetable as schedules + calendar, in memory

- **Date:** 2026-12-04
- **Status:** accepted

## Context
Renfe's static GTFS lists one trip per train per day: ~41k Rodalies trips over the ~30 days it covers. The bot needs to answer for today and for future dates (plan a route for next Tuesday, premium plans later), to know that "the 7:50 train" on Monday and on Tuesday is the same train, and to notice when Renfe changes a train on some dates (works, new variants) so the affected users can be told. Renfe republishes the file every night. Memory matters: the cheapest always-on hosts have 256-512 MB.

Measured on the 4 Dec file: 40,933 trips but only 2,896 distinct schedules (1,556 trains run one schedule all month, 550 have two variants, 79 three or more).

## Decision
- Store **schedules**: a train number with its exact stops and times, plus the set of dates it runs and Renfe's trip id per date (the real-time join key). A train that changes on some dates has several schedules (its variants), with the same line and train number.
- Schedule ids are a **content hash**, stable across daily files, so `diffTimetables(yesterday, today)` returns which trains change on which dates, and `changeForTrip` says whether that matters for a given section.
- Keep the timetable **in memory** (rebuilt from the zip in ~3 s), not in Postgres. Refresh nightly at 05:15 Madrid (Renfe publishes ~04:08), keep the previous zip, compare, swap; on failure keep the old file and retry hourly.
- Ids kept from the source texts are copied and interned: V8 substrings otherwise keep whole 64 KB chunks and the 20 MB trips.txt alive.

## Alternatives considered
- **One object per trip per day (first version):** simplest and matches the file, but 103 MB retained, no notion of "the same train", and a daily diff would report every changed day separately.
- **Timetable in Postgres:** durable, but slower to query for every message, more code (schema, migrations, indexes) for data that is fully rebuilt every day.
- **Only load today ± 1 day:** small, but loses route planning for future dates and the daily comparison.

## Consequences
- Retained memory 12 MB (was 103 MB).
- Load peak, iterated on 4 Dec (process RSS): 390 MB at first. Streaming trips.txt and turning each trip into its pattern as soon as its rows end (never holding the 490k stop_times rows) → ~320 MB. Loading in a **worker thread** with its own small heap (96 MB old / 4 MB young) → ~166 MB, and the main thread no longer freezes ~3 s during the nightly refresh (worst stall 16 ms). V8 flags on the whole process (`--optimize-for-size` 109 MB, `--max-old-space-size=128` 172 MB) were rejected: they would slow the bot and agent too.
- The builder relies on Renfe listing each trip's stop_times rows together; if that ever breaks, the load fails loudly and the previous timetable stays.
- Queries check "does this schedule run on this date"; the public API (`nextTrains`, `planJourneys`, `withLive`) is unchanged, and future dates work the same as today.
- Beyond Renfe's ~4 weeks there is no data. Projecting a schedule further (by weekday) must be shown as provisional; not built yet.
- Users' trips should be stored by line + train number + approximate time, not by schedule id, so they survive variants; when a train is renumbered, fall back to the nearest departure on the same section.
