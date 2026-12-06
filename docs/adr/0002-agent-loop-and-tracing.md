# ADR-0002: Hand-written agent loop, tools in core, own spans to Langfuse

- **Date:** 2026-12-05
- **Status:** accepted (model choice still provisional until the evals on real traffic, ADR model-choice)

## Context
The chat agent answers commuters on a platform: latency matters, every fact must come from Renfe data, and every failure must be visible in a trace and turn into a regression case. Rule 7: no default model, so the loop cannot be tied to one provider. The $15 budget for the week needs hard spend limits.

## Decision
- **Loop:** our own tool loop over an `LLMClient` interface (normalised text / tool_call / tool_result blocks, usage, stop reason). One Anthropic adapter today; the SDK's beta tool runner was not used, so the loop, its limits and its spans stay provider-neutral and visible.
- **Tools live in `packages/core`** (`next_trains`, `plan_journey`, `line_status`, `find_station`, `my_trips`): pure functions, snake_case, JSON out, so the same code serves an MCP server later. Tools resolve station names themselves and return candidates on ambiguity; they state feed outages and attach the alerts on the section. *(5 Dec: `next_trains` became `departures`, a range-shaped tool that states its coverage, and the latest exchange now keeps its compacted tool results in the history; see ADR-0005.)*
- **Model:** Claude Haiku 5.5, thinking disabled, effort `low`, `max_tokens` 700. The system prompt and tools are stable and cached (one breakpoint); the current time travels in each user message as a language-neutral prefix.
- **Limits:** max 5 loop iterations; history of the last 3 exchanges, text only, 30 min; per-user cap of 40 turns a day; global cap of $1 a day (`AGENT_DAILY_USD`), enforced from a ledger row per turn (`agent_turns`).
- **Tracing:** OpenTelemetry SDK 3 → Langfuse over OTLP/HTTP. Our own spans: `agent.turn` (agent), `llm.<provider>` (generation, with usage and cost), `tool.<name>` (tool), each carrying the pseudonymous user id. The Anthropic SDK's own spans are turned off: they nested a second generation under ours and doubled cost (F6). Warnings get a span from detection to delivery. The poller is not traced.
- **Evals:** deterministic checks (tools called, patterns, language) on real-model runs, `pnpm eval`; each model-behaviour failure in `FAILURES.md` adds a case.

## Alternatives considered
- **SDK tool runner:** less code, but beta, Anthropic-only, and its spans would not match other providers' runs.
- **The SDK's built-in OpenTelemetry spans instead of ours:** richer request detail, but provider-specific; comparing models in Langfuse needs one span shape for all of them.
- **Thinking on (adaptive):** better on hard planning questions, but slower; the hard part (routes, connections) is deterministic code in the tools. Revisit if evals show reasoning failures.
- **LLM judge for evals:** later, for answer quality; deterministic checks catch the failures seen so far and cost nothing.

## Consequences
- Adding a provider is one adapter plus its prices in `PRICES`; traces, ledger, caps and evals work unchanged.
- Message text appears in Langfuse traces (needed to debug); the privacy notice says questions go to an AI model and are logged without names. Postgres keeps no message text.
- Haiku 5.5 at ~$0.00026 a turn: the $1/day cap is ~3,800 turns, far above launch traffic.
