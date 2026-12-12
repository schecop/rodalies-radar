# Rodalies Radar

**A Telegram bot that knows your train.** Tell it your usual Rodalies trip once (Castelldefels → Sants, the 07:32, weekdays). Every morning it keeps one quiet Telegram message for that train, updated as its status changes, and it warns you **before you leave** if the train is late, cancelled or hit by an incident on your section. It also answers questions like "¿cómo voy a Sants ahora?" from Renfe's timetable and live data.

> **Status: finished as a portfolio build, not deployed.** It works end to end on the author's own Telegram. No commuter has used it: there is no hosted bot and no pilot. The [MCP server](#ask-from-any-agent-mcp) (the same tools for Claude Code and other AI assistants) is published on npm and anyone can use it.
>
> TypeScript · Node.js · React · Postgres · OpenTelemetry + Langfuse · 449 automated tests.

https://github.com/user-attachments/assets/3df0bfbd-fa15-4ab2-a4d8-42235b0e6f1c

<sub>▶ 49-second demo (Spanish). Recorded on the real bot with a scripted feed built from the real timetable and Renfe's real alerts of 11 Dec.</sub>

> Unofficial. Not affiliated with Renfe or Rodalies de Catalunya. Data: Renfe's open timetable and real-time feeds.

Built in one week as a sprint on **observability and debugging of an AI agent**. With no real users, the failures it learned from came from the author's own chats, simulated conversations and recorded demos (see [Observability](#observability-how-failures-become-tests)).

---

## Why it exists

Rodalies commuters hear about incidents late, through notices written for the whole network. The useful question is narrower: *does this affect my train, today, on my section?* A warning loses value minute by minute, so the product metric is **incident → warning latency**, measured here from the first time the incident shows up in Renfe's feed to the Telegram message being sent.

## What it does

| | |
|---|---|
| **Your train message** | From 60 min before departure, one silent message per trip, edited in place: live delay, expected times, incidents on your section, planned works, the next trains, and how fresh Renfe's data is. |
| **Warnings that matter** | Sound only when your plan changes: cancelled; late by 5+ min (then each +5, and once when back under 3); a live incident on your line *and* your section; Renfe has no data 15 min before you leave. Planned works and alerts for other lines stay off your phone. |
| **Timetable changes in advance** | Renfe republishes the timetable every night. If your usual train moves or stops serving your section on one of your days, you hear it days ahead. |
| **Ask in your words** | Spanish, Catalan or English: next trains, journeys with one change (with a live check that the connection still works), line status. Facts come from tools over Renfe data, not from the model's memory. |
| **Honest when blind** | If Renfe's feed is down or stale the bot says "no disponible desde HH:MM", never "no incidents". |
| **Feedback** | `/feedback` reports a problem or an idea; you review the message before sending it. |

## Privacy

It stores a Telegram id, your saved trips and any feedback you send. Questions you ask go to an AI model provider; the logs keep what the question was about (intent, stations, hour), and traces carry a random pseudonym, never a name or username. `/borrar` deletes your account, trips and feedback from the bot database.

## How it works

<p align="center">
  <img src="docs/media/how-it-works.svg" alt="Three flows. 1: Renfe real-time feeds, polled every 30 s, diffed, confirmed by a second reading and filtered by relevance, with no model, into a silent Telegram message and warnings. 2: each night the timetable is compared with the previous one, and users whose train changes get an advance notice once a later download confirms it. 3: a question goes to an agent loop that calls tools over the timetable and live state; the same core tools run as an MCP server for external AI assistants. Agent turns and warnings are traced to Langfuse; users, trips, watch state, poll metrics and the cost ledger are in Postgres, and the dashboard reads them." width="100%">
</p>

- **No LLM on the warning path.** Diff, relevance, dedupe and the message are code and templates: it is the latency-critical path.
- **`packages/core` is pure** (decoding, timetable, journeys, relevance, warning policy, agent tools), with no database, Telegram or tracing imports, so it can be served as an MCP server as is. It is published on npm as [`@rodalies-radar/core`](https://www.npmjs.com/package/@rodalies-radar/core) (MIT) ([ADR-0009](docs/adr/0009-mcp-npm-package.md)).
- **State survives restarts:** the last feed snapshot and each trip's watch state are saved in Postgres, so after a restart the bot does not resend warnings it already recorded (a crash between sending and recording could still repeat one).
- **Model-agnostic agent:** a hand-written tool loop over an `LLMClient` interface; the model per role is config. Today: Claude Haiku 5.5, thinking off, prompt caching on the system prompt and tools ([ADR-0011](docs/adr/0011-model-choice.md), [research](docs/model-research.md)).
- **Cost guards:** per-user daily turn cap, global daily USD cap from a ledger of every turn, max loop iterations, short history.

## Ask from any agent (MCP)

The bot's read-only tools also run as a local MCP server, so Claude Code, Claude Desktop or any MCP client can ask about Rodalies, with no account or key:

```bash
claude mcp add rodalies -- npx -y @rodalies-radar/mcp
```

Five tools: `find_station`, `departures`, `plan_journey` (one change, with a live check on the connection), `line_status` and `line_alerts`. Try: *"¿Hay incidencias en la R2 entre Gavà y Sants? ¿Y el próximo tren?"*

How it treats Renfe: the timetable is downloaded once a day; live feeds are fetched on demand and cached for 30 s; after a 403 or 429 it stops asking for 10 minutes; if a feed is missing or stale the answer says so instead of "no incidents". Every answer credits Renfe's open data (CC BY 4.0). Setup for other clients, limits and examples: [`packages/mcp`](packages/mcp/README.md). Why a server here as well as in reforma-digital: [ADR-0010](docs/adr/0010-own-stdio-mcp-server.md). The bot is closed; the MCP package is published.

## Developer setup

Node 24, pnpm, Docker.

```bash
cp .env.example .env          # Telegram bot token, Anthropic key, Langfuse keys
docker compose up -d          # Postgres
pnpm install
pnpm check                    # typecheck, lint, tests (no network: recorded feeds, fake model)
QUIET=1 pnpm start            # poller + watcher + bot + agent + API on :3000 (QUIET: no sound)
pnpm web                      # dashboard on :5173
pnpm ask "próximos trenes de Gavà a Sants"   # one real agent turn from the terminal (paid, reports its cost)
pnpm eval                     # eval cases against the real model (paid, reports its cost)
```

Demo and QA (no real users touched):

```bash
pnpm demo --reset             # whole server on a separate demo bot + database, shifted clock, scripted feed
pnpm demo:stats               # feed reliability and alert relevance on the saved demo data
pnpm qa                       # scripted commuters on a pinned timetable, no model calls
```

`pnpm demo` needs its own bot token and a `_demo` database (copy `.env.demo.example`) and a timetable downloaded by a normal server start. `pnpm qa` needs the pinned timetable at `data/qa/fomento_transit-2026-12-11.zip` (gitignored; set `QA_GTFS` to point elsewhere).

To read the feedback inbox, set a random `FEEDBACK_ADMIN_TOKEN` in `.env`, start the server, and enter it under **Feedback de Telegram** in the dashboard. Use the local dashboard or HTTPS when accessing it remotely.

## Observability: how failures become tests

Every agent turn is one trace in Langfuse: the turn, one generation per model call (tokens, cache hits, cost), and one span per tool call with its input and output. Every live warning is a span from detection to delivery. The 30 s poller is not traced (about 2,880 polls a day): its metrics go to Postgres. The dashboard (`apps/web`) shows what users ask, where the agent fails (with links to the traces), incident → warning latency, agent latency p50/p95, cost per active user and feed health.

[`FAILURES.md`](FAILURES.md) records 43 findings from the author's own use, simulated conversations and demo recordings, each with its root cause and, where one could be written, a regression test or eval case. Three of them:

| | Symptom | Cause | Guard |
|---|---|---|---|
| F1 | The bot offered "Mollet-Sant Fost" and "Mollet Sant Fost" as two stations: one was invented | The model answered a station name from memory | eval `mollet-ambiguous` |
| F4 | Offered a connection a live delay had already broken | Journeys planned on the timetable only | core test |
| F6 | Langfuse showed twice the cost in the ledger | The Anthropic SDK's own spans nested under the loop's | span-tree test |

**Numbers** (tests and evals, not usage): 449 tests pass; `pnpm qa` passes 60/60 scripted commuter profiles on a pinned timetable. On 5 Dec Haiku 5.5 passed all 16 eval cases then defined, on live Renfe data: agent latency p50 2.6 s / p95 3.4 s, $0.0043 for the whole run. The set has since grown to 31 cases; those figures are from that earlier run.

## What was not done

The goal was a bot serving real users for several days, a dashboard with real numbers and at least five failures found in other people's conversations. The build stopped before that:

- **Not deployed.** It runs on the author's PC with Docker Postgres; neither starts by itself after a reboot ([F43](FAILURES.md)). The Dockerfile builds; hosting options (Railway, Fly.io, Render, Hetzner) were compared but nothing was bought or migrated.
- **No pilot users,** so the dashboard has only the author's data and incident → warning latency was never measured on real traffic.
- **No model comparison.** Haiku 5.5 was chosen from research and ran every eval; the 2–3 model sweep was not run ([ADR-0011](docs/adr/0011-model-choice.md)).

To resume: deploy with an isolated test bot first, run `pnpm eval` and `pnpm qa` there, then invite a few commuters and review their traces.

## Layout

- `packages/core`: feeds, timetable, journeys, relevance and warning policy, agent tools (pure).
- `packages/mcp`: the MCP server over stdio, on core.
- `apps/server`: Fastify API, grammY bot, Drizzle + Postgres, poller, watcher, agent loop, tracing, evals.
- `apps/web`: the dashboard (Vite + React).
- `apps/video`: the demo video (Remotion); how it was made is in its [README](apps/video/README.md).
- `docs/adr`: lasting decisions. `FAILURES.md`: every failure and its fix.
