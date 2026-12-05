# ADR-0003: Line watches as a kind of saved trip

- **Date:** 2026-12-05
- **Status:** accepted

## Context
Every saved trip was one usual train (line + number + time). Pablo pointed out that many commuters
ride the same section every day but not on the same train ("cojo la R2 Sud, pero no siempre a la
misma hora"), and that this is probably the most common profile. With no train to follow they got no
warning at all: only answers when they asked.

## Decision
A saved trip has a `kind`: `'train'` (as before) or `'line'`. A line watch is a section (two
stations), **both directions**, on some weekdays, with optional time windows (`windows` jsonb; null
= all day). `train_number` and `departure_min` become nullable; `line` keeps the section's lines
("R2/R2S") for display.

During a window (from 30 min before), the watcher sends with sound, once each, deduplicated per
user across all their trips and watches (3 h):
- a live incident on the section, and its end;
- "the section runs badly": 2+ cancellations, or 2+ trains (and at least half of those with live
  data) 10+ min late in the next hour, both ways; "back to normal" once ≤ 1 late and none cancelled;
- Renfe's feed down for 5+ min, and when it is back. Nothing is ever reported as resolved while the
  feed is down.

With windows, a silent status card (state, incidents, next trains each way) is kept up to date like
the train card. All-day watches only warn. State per watch and window in `watches`
(`service_date` = `YYYYMMDD#window`), so restarts never repeat. All logic is pure, in
`core/line-watch.ts`; no LLM.

The bot asks "¿Cómo lo coges? A distintas horas / Siempre el mismo tren" when the user gave no time,
and accepts it all in one message ("de Calafell a Passeig de Gràcia, sin hora fija, de 7 a 9 y de 18
a 20, L-V", "sigue la R2 Sud…", "la R4" → "¿entre qué estaciones?").

## Alternatives considered
- **A separate `line_watches` table:** cleaner columns, but it duplicates `/mis_viajes`, days and
  hours editing, deletion, `/borrar` cascades and the `notifications.trip_id` link. One table with a
  kind reuses all of it; TypeScript guards (`isTrainTrip`, `isLineWatch`) keep the nullable fields
  safe.
- **Watch the whole line:** Renfe tags some alerts to every line and the R2 alone spans 80 km.
  It would break "relevance beats coverage". The bot asks for the section instead.
- **A small model to judge "the section runs badly":** counts and thresholds are enough and testable;
  the warning path stays LLM-free.

## Consequences
- The agent's `my_trips` returns each line watch with its section's live status, computed with the
  same functions as the warnings: the chat and the warnings cannot disagree.
- Thresholds (10 min, 2 trains, half) are guesses: tune them with real traces, per user later.
- Revisit when a watch needs a change of trains (two sections) or per-direction windows (mornings
  one way, evenings the other).
