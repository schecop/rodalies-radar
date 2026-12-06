# ADR-0006: One-day trips ("hoy", "mañana", "el 12")

- **Date:** 2026-12-06
- **Status:** accepted

## Context
Trips were a weekday bitmask only. F30: a user answered the days question with "Hoy por la mañana" for a one-off journey, and the bot could only save "los domingos, cada semana" with a note telling them to delete it afterwards. Pablo (6 Dec): a user must be able to follow a trip for one specific day and get warnings only that day.

## Decision
- `trips.on_date` (text "YYYY-MM-DD", Madrid service date, nullable; migration `0005_one_day_trips`). Null = weekly, as before. With a date, `weekdays` holds that date's weekday bit, so every reader of `weekdays` keeps working.
- Dates mean one-off, weekday names mean weekly. `parseDayAnswer(text, now)` (core, pure) returns `{ weekdays, dates }`: "hoy/avui/today", "mañana/demà/tomorrow", "pasado mañana/passat demà", "el 12", "el día 12", "el martes 8", "12/12", "el 12 de diciembre", "December 12". A date resolves to the next such date in Madrid time, never the past ("el 5" on the 6th is next month's 5th). "por la mañana" / "al matí" stay the morning. `parseTripRequest(text, now)` does the same for the one-message `/viaje`, before reading time windows.
- The bot refuses, with a reason, several dates at once ("hoy y mañana") and dates before today or past the loaded timetable's calendar. It confirms "solo el domingo 6 de diciembre" (ADR-0004) and picks the train from that date's timetable.
- `runsOn` (core) checks `onDate` before the weekday mask, so the watcher, line watches and schedule notices follow the date with the same service-day logic (a trip after midnight still belongs to its date). Cards unpin when the watch ends, as for weekly trips.
- Expiry: on each watcher pass, one-off trips whose service day is over (from 04:00 Madrid the next day) are deleted with their watches; the log line is `trip expired` with the pseudonym only. The user is not messaged.
- Editing days switches freely: weekly days clear the date, a date sets it.

## Alternatives considered
- **Keep weekly-only with the "cada semana" note (F30's first fix):** the user had to remember to delete it, and got warnings on later weeks they did not travel.
- **A date range (`from`/`until`) or a list of dates:** covers trips and holidays, but every parser and text gets harder; one date covers the reported case. Several dates are refused politely; revisit if users ask.
- **Mark expired trips inactive instead of deleting:** keeps history for the dashboard, but trips are movement habits and the rule is to store the minimum.

## Consequences
- `notifications.trip_id` is `on delete set null` (migration 0005): an expired or removed trip no longer takes its notification rows with it, so the incident → warning latency history survives. The rows hold no trip details; `/borrar` still deletes them through the user.
- Texts are Spanish only, like the rest of `texts.ts`.
- A one-off trip saved for a train number that does not run that day is saved with the nearest train on that date.
