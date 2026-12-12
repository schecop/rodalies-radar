# ADR-0011: Model for the chat agent

- **Date:** 2026-12-12
- **Status:** accepted for the closed project, with the comparison **not run** (see Consequences)

## Context
Rule 7 asks for no default model: compare 2–3 candidates per role on quality, latency p50/p95 and cost, and record the table. The only role with a model is the chat agent; the incident → warning path has none by design, and the alternatives planner and alert classifier are code. Candidates and prices were researched on 4 Dec ([`docs/model-research.md`](../model-research.md)).

## Decision
**Claude Haiku 5.5** (`claude-haiku-5-5`, thinking off, effort low, cached system prompt and tools) for the chat agent. The model lives in config (`AGENT_MODEL`), behind the `LLMClient` interface, so changing it touches no logic.

| Model | Price in / out per 1M | Measured here |
|---|---|---|
| Claude Haiku 5.5 | $0.10 / $0.50 | 5 Dec: 16/16 cases (the set had 16 then, 31 now) on live data, p50 2.6 s, p95 3.4 s, $0.0043 for the run; ~75% of input from cache in the first 37 test turns |
| GPT-6 Luna | $0.10 / $0.50 | not run (no OpenAI adapter) |
| Gemini 3.8 Flash | $0.75 / $3.75 (doubles on 1 Jan 2027) | not run |
| Claude Sonnet 5.5 | $2 / $10 | not run as the planned diagnostic ceiling |

## Alternatives considered
- **GPT-6 Luna:** same price, other family; needs a new adapter, and nothing in the evals suggested Haiku's tool use was the bottleneck.
- **Gemini 3.8 Flash:** seven times the price, and the price doubles in January.
- **Sonnet 5.5:** twenty times the price; meant only as a diagnostic ceiling to tell model errors from tool or prompt errors.

## Consequences
- Most failures found (F1–F43) were tool, prompt, parsing or data problems, not a model limit, which supports a small model; but that is an observation, not a head-to-head result.
- The sweep was not run because no real traffic existed to build the cases from, and it would have spent part of the $15 cap on a decision with no users behind it.
- Revisit with real conversations: take the failed and slow turns from the traces, run them on Haiku, Luna and Sonnet, and record quality, p50/p95 and cost here.
