# ADR-0004: Confirm every change to a user's data before writing it

- **Date:** 2026-12-05
- **Status:** accepted

## Context
The trip dialog reads free text ("de Gavà a Sants a las 8, L-V", "el segundo", "todos menos el domingo"), and every real chat so far found a misreading (F7, F8, F12, F17). Until now the last answer saved the trip at once: a misread time or day list went straight into the watcher, and the user found out only from the "✅ Guardado" text, or from a warning about the wrong train. Pablo asked for a human in the loop at the moment of writing.

## Decision
Every write to a user's data goes through one pending action stored in the dialog (`{ kind: 'confirm', id, action }`), with five operations: `saveTrains`, `saveLine`, `setWindows`, `setDays`, `deleteTrip`. The bot shows a summary built by templates ("📝 Voy a guardar: 🚆 R2S de las 07:42, Gavà → Barcelona-Sants, de lunes a viernes. ¿Está bien?") with «Sí», «Corregir» and «Cancelar», and writes only on «Sí» or a typed yes ("sí", "vale, guárdalo", "d'acord", 👍).
- A typed correction is applied and asked again: days, hours, a new time (back to the train list), or other stations (the dialog restarts, keeping the other answers).
- «Corregir» goes back to the step for the chosen part, keeping the rest.
- A question while a change is pending goes to the agent; the change stays pending, with a note.
- `id` ties the buttons to one proposal: a «Sí» from an older message does nothing, so a correction can never be overridden by a stale tap.
- Two writes were already confirmations and stay as they are: `/borrar` (its own "¿Seguro?") and picking a trip after typing days with no dialog (the message names the days; the tap picks the trip).

## Alternatives considered
- **Confirm only new trips, not edits:** an edit typed after saving ("mejor a las 8") is the most likely to be misread, so it needs the check most.
- **Undo button after saving instead of asking first:** one tap less, but the watcher may act on wrong data in between, and "undo" is easy to miss in a chat.
- **Let the LLM read the correction:** slower and paid for a step the parsers already handle; the dialog stays deterministic code.

## Consequences
- One more tap per save. The QA runner taps «Sí» by itself (logged as `[auto]`); six profiles answer it by hand.
- `confirm proposed / accepted / fixed / cancelled` log lines give a misreading rate per operation: the dashboard can show it next to the dialog misses.
- Revisit if real users find the extra step tiresome: a trip written whole in one message could save directly with an undo button.
