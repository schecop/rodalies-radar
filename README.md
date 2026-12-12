# Rodalies Radar

**A Telegram bot that knows your train.** Tell it your usual Rodalies trip once (Castelldefels → Sants, the 07:32, weekdays). Every morning it keeps a silent live card for that train, and it warns you **before you leave** if the train is late, cancelled or hit by an incident on your section. It also answers questions like "¿cómo voy a Sants ahora?" from Renfe's timetable and live data.

> Unofficial. Not affiliated with Renfe or Rodalies de Catalunya. Data: Renfe's open GTFS and GTFS-RT feeds.

Status (12 Dec 2026): works end to end on Pablo's own Telegram; not yet launched to other commuters. The same tools run as an MCP server for any agent (`packages/mcp`), and a hosted one is being proposed to reforma-digital. Part of a one-week build sprint whose lead skill is **observability and live debugging of an agent with real users**.

---

## Why it exists

Rodalies commuters hear about incidents late, through notices written for the whole network. The useful question is narrower: *does this affect my train, today, on my section?* A warning loses value minute by minute, so **incident → warning latency is the product metric**, and it is measured on every warning.

## What it does

| | |
|---|---|
| **Your train card** | From 60 min before departure, one silent message per trip, edited in place: live delay, expected times, incidents on your section, planned works, the next trains, and how fresh Renfe's data is. |
| **Warnings that matter** | Sound only when your plan changes: cancelled; late by 5+ min (then each +5, and once when back under 3); a live incident on your line *and* your section; Renfe has no data 15 min before you leave. Planned works and alerts for other lines stay off your phone. |
| **Timetable changes in advance** | Renfe republishes the timetable every night. If your usual train moves or stops serving your section on one of your days, you hear it days ahead. |
| **Ask in your words** | Spanish, Catalan or English: next trains, journeys with one change (with a live check that the connection still works), line status. Every fact comes from a tool over Renfe data; the model never invents a train. |
| **Honest when blind** | If Renfe's feed is down or stale the bot says "no disponible desde HH:MM", never "no incidents". |
| **Feedback** | Use `/feedback` to report a problem, suggest an improvement or share what helped. Review the message and tap «Enviar comentario». |
| **Privacy** | Stores a Telegram id, saved trips and feedback. Traces use a random pseudonym. `/borrar` deletes the account, trips and feedback from the bot database. |

## Ask from any agent (MCP)

The bot's tools also run as a local MCP server, so Claude Code, Claude Desktop or any MCP client can ask about Rodalies:

```bash
claude mcp add rodalies -- npx -y @rodalies-radar/mcp
```

Five read-only tools (`find_station`, `departures`, `plan_journey`, `line_status`, `line_alerts`) over the same tested code as the bot. Gentle with Renfe: the timetable is downloaded once a day, live feeds at most every 30 s. Why a server here as well as in reforma-digital: [ADR-0010](docs/adr/0010-own-stdio-mcp-server.md). Package README: [`packages/mcp`](packages/mcp/README.md).

## How it works

```
Renfe GTFS-RT (alerts, trip updates) ─30 s─▶ poller ─▶ diff ─▶ watcher ─▶ policy ─▶ Telegram card + warnings
Renfe static GTFS ─nightly─▶ timetable (in memory) ─▶ diff vs yesterday ─▶ advance notices
Telegram question ─▶ agent loop (LLMClient) ─▶ tools over timetable + live state ─▶ answer
                         │                                  │
                         └──── OpenTelemetry ──▶ Langfuse ◀─┘      Postgres: users, trips, watch state, ledger
```

- **No LLM on the warning path.** Diff, relevance, dedupe and the message are code and templates: it is the latency-critical path.
- **`packages/core` is pure** (decoding, timetable, journeys, relevance, warning policy, agent tools), with no database, Telegram or tracing imports, so it can be served as an MCP server as is. It is published on npm as [`@rodalies-radar/core`](https://www.npmjs.com/package/@rodalies-radar/core) (MIT) for an MCP server in [reforma-digital](https://github.com/samuelcorsan/reforma-digital) ([ADR-0009](docs/adr/0009-mcp-npm-package.md)).
- **State survives restarts:** the last feed snapshot and each trip's watch state are persisted, so a deploy never repeats a warning.
- **Model-agnostic agent:** a hand-written tool loop over an `LLMClient` interface; the model per role is config. Today: Claude Haiku 5.5, thinking off, prompt caching on the system prompt and tools (decision process in [`docs/model-research.md`](docs/model-research.md)).
- **Cost guards:** per-user daily turn cap, global daily USD cap from a ledger of every turn, max loop iterations, short history.

## Observability: how failures become tests

Every agent turn is one trace: the turn, one generation per model call (tokens, cache hits, cost), and one span per tool call with its input and output. Every warning is a span from detection to delivery. The poller is not traced (2,880 polls a day): its metrics go to Postgres. The dashboard (`apps/web`) shows what users ask, where the agent fails (with links to the traces), incident → warning latency, agent latency p50/p95, cost per active user and feed health.

Each failure found in traces goes to [`FAILURES.md`](FAILURES.md) with its root cause and a regression case: a unit test, or an eval case run against the real model with `pnpm eval`. From the first live run, before launch:

| | Symptom | Cause | Guard |
|---|---|---|---|
| F1 | Asked "Mollet-Sant Fost or Mollet Sant Fost?": an invented station | Model answered a station name from memory | eval `mollet-ambiguous` |
| F2 | "Vic to Barcelona" asked "which Barcelona station?" | Tool treated a city as an ambiguous station | core test + eval |
| F3 | English question, Spanish answer | Spanish time prefix in every message | eval `english-after-spanish` |
| F4 | Offered a connection a live delay had already broken | Journeys planned on the timetable only | core test |
| F6 | Langfuse cost was double the ledger | Anthropic SDK spans nested under the loop's own | span-tree test |

**Numbers so far** (pre-launch, eval set of 9 cases on live Renfe data): 9/9 pass on Haiku 5.5, agent latency p50 1.7 s / p95 4.0 s, $0.00026 per question on average, 75% of input tokens served from the prompt cache (37 test turns, $0.0095 in total). Real-user numbers will replace these.

## Run it

Node 24, pnpm, Docker.

```bash
cp .env.example .env          # Telegram bot token, Anthropic key, Langfuse keys
docker compose up -d          # Postgres
pnpm install
pnpm check                    # typecheck, lint, tests (no network: recorded feeds, fake model)
QUIET=1 pnpm start            # poller + watcher + bot + agent + API on :3000 (QUIET: no sound)
pnpm web                      # dashboard on :5173
pnpm ask "próximos trenes de Gavà a Sants"   # one real agent turn from the terminal (paid, ~$0.0003)
pnpm eval                     # eval cases against the real model (paid, ~$0.002)
```

Demo and QA (no real users touched):

```bash
pnpm demo --reset             # whole server on a separate demo bot + database, shifted clock, scripted feed
pnpm demo:stats               # real numbers: feed reliability, alerts judged with the warnings' relevance rule
pnpm qa                       # scripted commuters on a pinned timetable (data/qa/), no model calls
```

Set a random `FEEDBACK_ADMIN_TOKEN` in the server's `.env`, start the server, and enter the token under **Feedback de Telegram** in the dashboard. The inbox shows confirmed comments newest first. Collecting comments works independently of the token. Use the local dashboard or HTTPS when accessing the inbox remotely.

## The demo video

Made as code with [Remotion](https://www.remotion.dev) in `apps/video`, and every text in it comes from the real system: two takes of the script on real Telegram (`pnpm demo`: the unmodified bot, watcher and agent on a scripted feed with Renfe's real alerts), a real Claude Code session with the MCP server on Renfe's live feeds, and the numbers from `pnpm demo:stats`. The takes are in `apps/video/data/`. The takes found three real failures (F39–F41), fixed and retaken before the final cut. The cut was then reworked from two rounds of cold-viewer reviews (six simulated first-time viewers, from a commuter to an engineering manager): it opens on the warning, follows one traveller, and enlarges every message that matters. `pnpm --filter @rodalies-radar/video render` builds the 16:9 MP4 and `render:vertical` the 9:16 one. The music is licensed separately and is not in the repo: without it the video renders silent.

## Layout

- `packages/core`: feeds, timetable, journeys, relevance and warning policy, agent tools (pure).
- `packages/mcp`: the MCP server over stdio, on core.
- `apps/server`: Fastify API, grammY bot, Drizzle + Postgres, poller, watcher, agent loop, tracing, evals.
- `apps/web`: the dashboard (Vite + React).
- `apps/video`: the demo video (Remotion), with the real takes it is built from.
- `docs/adr`: lasting decisions. `FAILURES.md`: every real failure and its fix.
