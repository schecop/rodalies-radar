# Rodalies Radar — instructions for coding agents (Claude Code, Codex)

This file is the single source of truth for every agent. `CLAUDE.md` only imports it; Codex reads it natively. Edit rules here, never in two places.

## What this is
A personal incident agent for Rodalies de Catalunya commuters, on Telegram. It knows your trip (line, stations, time), watches Renfe's real-time feeds (GTFS-RT alerts, trip updates, vehicle positions), warns you **before you leave** when something affects your train, and answers "how do I get to Sants now?" with alternatives from the timetable. Commuters hear about incidents late, through generic notices that do not know their trip. Later: B2B for hybrid offices ("4 people on your team are hit by the R2 Sud incident; move the 9:00 meeting").

**Why observability is the edge:** with real users, every conversation is product research and every failure is a bug report. Traces turn both into a dashboard and regression tests, so the agent improves from real traffic, not guesses. A warning loses value minute by minute: **incident → warning latency is the product metric.**

Part of a 4-PoC sprint ("NNN", November 2026): one week, one working product, one lead skill.

- **Week:** 4 (30 Nov – Tue 8 Dec 2026; build started Fri 4 Dec) · **Budget:** ~20h · **Type:** portfolio build
- **Lead skill:** observability + live debugging of an agent with real users
- **Core skills repeated here:** hand-written agent loop (3rd pass, first in TypeScript), APIs + webhooks, real-time (GTFS-RT polling and diffing), evals built from production traces, React/TS (2nd), Node.js (1st), deployment
- **Must scope:** GTFS-RT polling (~30 s) → protobuf decode → diff against the last state → events; static GTFS (Cercanías, núcleo 51) for timetables and alternatives; Telegram bot (grammY) with trip profiles in Postgres; agent loop on the Anthropic TS SDK with tools (line status, next trains, alternatives); OpenTelemetry traces exported to Langfuse; React dashboard (what users ask, where the agent fails, incident → warning latency, cost); deployed; ≥5 real failures logged (found in traces → cause → fix → regression eval case); launch to 20-50 real users with a visible "unofficial bot" notice.
- **Stretch:** MCP server over `packages/core` (HTTP, no auth, snake_case tools, JSON out: fits reforma-digital's library); replay a past conversation against a new prompt; cost and latency alerts.
- **Done when:** the bot has served real users for several days, the dashboard shows real numbers, and `FAILURES.md` has ≥5 real failures fixed with a regression case each.

Key files: `FAILURES.md` (real failures and fixes), `docs/model-research.md` (model choice), `docs/adr/` (lasting decisions), `.env.example` (keys).

Operator context (plan, progress, teach-back) lives in `private/`, a separate private repo that is gitignored here:

Read `private/CLAUDE.md` at session start if it exists (it is gitignored, so it may be absent on a fresh clone; Claude Code imports it automatically, Codex must open it).

## Architecture rules (non-negotiable)
- **The incident → warning path has no LLM.** Diff, dedupe, relevance and the message are code and templates: it is the latency-critical path. A small model enters only if an eval shows the rules fail, and never blocks delivery.
- **Never a silent fallback.** If a feed fails or is stale, the answer is "not available (since HH:MM)", never "no incidents". Feed freshness is measured and shown.
- **`packages/core` is pure:** GTFS-RT decoding, static GTFS, diffing, relevance and tool logic, with no Postgres, Telegram or tracing imports. It must be portable as-is to an MCP package.
- **The last feed state is persisted,** so a restart or deploy never re-sends warnings already sent.
- **Relevance beats coverage.** Renfe tags some alerts to every line and repeats alert ids; a warning goes to a user only if it touches their line *and* their section (stations named in the text, or no section named), and the same alert is sent once per user.
- **Be gentle with Renfe:** one request per feed per poll, backoff on errors, stop on blocks. Static GTFS refreshed once a day.
- **Personal data:** trips are movement habits. Store the minimum, `/borrar` deletes everything for a user, and traces carry a pseudonymous user id, never names or usernames.

## How we work: fast mode, demo first
Pablo learns by seeing things work, then reasoning about why, then rebuilding with more understanding. This is a one-week build, so speed matters, but nothing should stay a black box.

1. **The agent builds most of the code; Pablo directs, runs, breaks and fixes.** No tutor mode, no guided exercises (that is Market Desk's job).
2. **Demo first, then why.** When a piece works, show it running (a command, a test, an output), then explain in 5-10 lines how it works and *why it's built this way*: the main alternative and why not. Point to the 2-3 lines that matter most.
3. **Small vertical slices.** Each step ends in something runnable. Prefer a rough end-to-end path over a polished half.
4. **Ask before big forks.** Library, provider, data model or architecture choices: give a recommendation with one line of trade-offs and wait for a yes. Everything else: proceed.
5. **Product first, not a time box (Pablo, 4 Dec).** This PoC is the start of a product Pablo wants to keep extending. Wherever a feature or detail adds real value, propose it and build it; never drop or shrink something just to save time. Order still matters: the must scope ships first, because real users generate the traces the week is about, and every extra goes on top of it. Keep a product backlog in `private/PLAN.md`.

## Rule 7: no default model
Latency and cost matter as much as quality. Any model is allowed: open-source, free, cheap or frontier.
- **Day 1:** fill `docs/model-research.md`: per role (chat agent with tools, alternatives planner, alert classifier if ever needed, eval judge) 3-5 candidates with price in/out, latency (time to first token, tokens/s), context, tool-use quality, Spanish and Catalan, hosting. Search for current data; never answer from memory.
- **Model-agnostic code:** everything goes through the `LLMClient` interface (rewritten in TypeScript); the model for each role lives in config, never in code. Provider adapters normalise tool-use formats.
- **Organise for cost:** no LLM where deterministic code works; small fast model by default, a stronger one only for planning alternatives if evals show it pays; prompt caching; trim context; per-user daily cap and a global daily spend cap.
- **Decide with evals:** compare 2-3 models per role on quality, latency p50/p95 and cost; record the choice in an ADR `model-choice` with the table.
- **Product metrics:** cost per user-month; p95 response latency in Telegram; incident → warning latency.

## Records (keep them as you go, not at the end)
- **`FAILURES.md`:** every real failure: symptom, how it was found (trace, log, user report, dashboard), root cause class (feed, static GTFS, relevance, agent, tool, model, bot, infra), fix, regression test or eval case added.
- **`docs/adr/`:** one short ADR per lasting decision (copy `0000-template.md`).

## Conventions
- Node 24, TypeScript strict, ESM, pnpm workspaces: `packages/core` (pure logic), `apps/server` (Fastify + grammY + Drizzle + poller + agent), `apps/web` (Vite + React + TypeScript).
- Vitest for tests; ESLint + Prettier; `pnpm check` runs typecheck, lint and tests.
- Observability from day 1: OpenTelemetry for every agent turn, LLM call, tool call and warning delivery, exported to Langfuse. The 30 s poller is **not** traced in Langfuse (it would burn the free quota): its metrics go to Postgres and logs.
- Tests never call live external APIs (Renfe, Telegram, model providers); recorded feed fixtures and a scripted fake `LLMClient` stand in. Live checks are separate, marked, and run on purpose.
- Never commit secrets. Keys in `.env` (gitignored), listed in `.env.example`. Every key is new for this project, never reused.
- Never commit on your own: show `git status`, propose a conventional commit (`feat:`, `fix:`, `test:`, `docs:`, `chore:`) with a why-body, commit on Pablo's go-ahead.
- Public repo: docs describe the product and what was learned.

## Working agreements carried over from Claude memory (apply to every agent)
- **Product owner mindset:** propose and build features that add real value; never drop one only because of the week's time budget. Ship the must scope first, keep extras in the backlog in `private/PLAN.md`.
- **Schedule:** the week runs to Tue 8 Dec 2026 inclusive (December bank holiday).
- **Several independent bot failures:** one subagent per failure, each in its own git worktree, told not to commit or edit `FAILURES.md`. The coordinator integrates the diffs (`git apply --3way`) into one branch, resolves conflicts, runs `pnpm check`, writes the `FAILURES.md` rows and asks before committing or restarting. Remove agent worktrees after merging (Windows long paths: delete with the `\?\` prefix in PowerShell).
- **Commit trailer:** end commits with the `Co-Authored-By:` line for the agent that wrote the change (the harness supplies it); do not copy another agent's trailer.

## Safety
- **API spend: $15 total, hard cap.** The agent never runs an eval sweep or a batch against a paid model without stating the expected cost first.
- **Real users:** never message users, broadcast or change their data without Pablo's explicit go-ahead; test on Pablo's own Telegram account first.
- **Accounts and hosting** (Telegram bot, Langfuse, Supabase, Fly/Railway, domains): Pablo creates them; nothing that costs money without his yes.
- The bot always says it is unofficial and not affiliated with Renfe or Rodalies de Catalunya.
