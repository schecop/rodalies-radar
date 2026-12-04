# Model research (rule 7)

No default model. Each role gets the model that wins on its own job, on quality, latency and cost. Data gathered on 2026-12-04; every verdict below is a **hypothesis with the test that settles it**. The evals decide, recorded in an ADR `model-choice` (planned for Mon 7, built from real conversations).

**Budget: $15 total in paid API calls, hard cap.** Development and tests use a scripted fake `LLMClient`; real models run only in live chat and in eval runs announced with their cost.
**Product metrics:** cost per user-month, p95 response latency in Telegram, and incident → warning latency (which has no model on its path).

## What is different from Licita

- **Interactive, not batch.** A commuter on a platform waits for the answer, so latency matters more than in any earlier PoC. Batch APIs do not apply; prompt caching does, because the system prompt and tool definitions are identical on every turn.
- **Short turns, many of them.** Questions like "¿va con retraso mi R2?" or "com arribo a Sants?" give ~2-4k tokens in (system + tools + a short history + tool results) and ~100-300 out per call, with 1-3 calls per turn when tools are used.
- **Spanish and Catalan.** Users write in both, often mixed, with station names in Catalan ("Plaça de Catalunya", "Sant Vicenç de Calders"). Renfe's alert texts are in Spanish, some in Catalan.
- **The model never decides what is true.** Line status, next trains and alternatives come from tools over Renfe data. The model picks the tools and phrases the answer. Inventing a train or a time is the worst failure.

## Roles

| Role | What it does | Model? | What matters most |
|---|---|---|---|
| **Warning path** | Alert or delay → affected users → message | **No model** (architecture rule) | Latency, relevance, no duplicates |
| **Chat agent** | Understands the question, calls tools (line status, next trains, alternatives, my trip), answers in the user's language | Yes, every chat turn | Tool-use reliability, latency (TTFT + total), Spanish and Catalan, never inventing data, cost |
| **Alternatives planner** | Builds a route around an incident | **Code first:** the timetable search is deterministic (static GTFS); the chat model only presents it | A stronger model only if evals show the chat model mishandles complex alternatives |
| **Alert classifier** | Incident vs planned works; affected section | **Code first** (age, keywords, station names from the static GTFS) | A small model only if rule misses show up in real traffic |
| **Eval judge** | Grades answers from real conversations offline (faithful to tool results, right language, helpful) | Yes, offline | Agreement with Pablo's labels; ideally another family than the chat model |

## Chat agent: candidates

| Model | Price in / out per 1M | Cache read | Notes | What it must show / what rules it out |
|---|---|---|---|---|
| **Claude Haiku 5.5** (`claude-haiku-5-5`) | $0.10 / $0.50 (prompts ≤100k; $0.50 / $2.50 above) | yes (prefix caching) | 1M context; adaptive thinking on by default, effort default `medium` (set it explicitly); refusals have no server-side fallback | **Favourite.** Right tools on the first call, faithful answers, Catalan replies to Catalan users, p95 latency in Telegram. Set effort `low` for chat and measure whether quality holds |
| **GPT-6 Luna** | $0.10 / $0.50 (third-party sources, released 2026-09-22; one aggregator lists $0.13 / $0.65) | $0.01 | 1.05M context; higher rates above 272k (irrelevant here) | Same price as Haiku, other family. Tool-call quality and latency unmeasured; needs an OpenAI adapter in `LLMClient` |
| **Gemini 3.8 Flash** | $0.75 / $3.75 (intro rate until 2026-12-31; $1.50 / $7.50 from 2027-01-01; third-party sources) | $0.075 | Thinking tokens bill as output | 7× Haiku's price: only if it clearly wins on Catalan or tool use. Price doubles in January, bad for a demo that keeps running |
| **Claude Sonnet 5.5** (`claude-sonnet-5-5`) | $2 / $10 | $0.10 | `between_tools` thinking mode; effort default `high` | **Diagnostic ceiling only:** run on the eval cases to tell model errors from tool/prompt errors. Not a production candidate at 20× Haiku |

- **Dropped:** Opus 5.5 ($4 / $20) and Fable 5.2 ($8 / $40), far above what a chat turn needs. Mistral Small (good EU/Iberian reputation, but no current price verified today; revisit only if Catalan quality fails on all of the above). Gemini Flash-Lite 3.8 (no official price found).
- **No Catalan benchmark** compares these models head-to-head (searched 2026-12-04; IberoBench and a SIGUL 2026 paper cover small open models). **Our own eval decides:** ~10 Catalan questions in the eval set from day one, more from real traffic.

## Cost estimate (to be replaced by the ledger)

Assumptions: a chat turn = 2 calls × ~3k tokens in (≈2k of them cached system + tools) + ~250 out.

| Model | Per turn | 50 users × 5 turns/day × 5 days (1,250 turns) | Per user-month (5 turns × 22 days) |
|---|---|---|---|
| Haiku 5.5 | ~$0.0005 | ~$0.6 | ~$0.06 |
| GPT-6 Luna | ~$0.0005 | ~$0.6 | ~$0.06 |
| Gemini 3.8 Flash (intro) | ~$0.004 | ~$5 | ~$0.45 |
| Sonnet 5.5 | ~$0.01 | ~$12 | ~$1.10 |

Even with 3× more traffic than planned, Haiku or Luna keep live chat under $2 for the week, which leaves most of the $15 for evals. A per-user daily cap and a global daily cap stop runaway spend either way.

## Latency

No source gives tool-calling latency for these models (searched 2026-12-04). We measure it: every LLM call records time to first token and total duration in its trace, and the dashboard shows p50/p95 per model. Levers, in order: prompt caching (stable system + tools first), effort `low` on the chat route, short history (last ~6 turns), streaming the reply into Telegram only if p95 is bad.

## Eval plan (Mon 7)

1. **Cases from production:** every failure found in traces becomes a case (question, tool results, expected behaviour). Plus ~20 seed cases written on Sat 5 (Spanish, Catalan, ambiguous station names, "my train" without a trip saved, feed down).
2. **Compare Haiku 5.5 vs GPT-6 Luna** on those cases (and Sonnet 5.5 as the ceiling): correct tool calls, faithfulness to tool results, language, latency p50/p95, cost. Expected cost: ~40 cases × 3 models × 2 repeats ≈ $0.30.
3. **Record the choice** in ADR `model-choice` with the table.

## Sources

- Claude models and prices: Anthropic model table as of 2026-11-03 (via the claude-api reference); confirm on [Anthropic pricing](https://docs.anthropic.com/en/docs/about-claude/pricing) before the README.
- GPT-6 Luna: [pricepertoken](https://pricepertoken.com/pricing-page/model/openai-gpt-6-luna), [apidog cost math](https://apidog.com/blog/gpt-6-luna-high-volume-api-workloads/), [The New Stack](https://thenewstack.io/openai-gpt-6-sol-luna-release/); outlier [AIML API](https://aimlapi.com/models/gpt-6-luna).
- Gemini 3.8 Flash: [apidog](https://apidog.com/blog/gemini-3-8-flash-pricing/), [tech-insider](https://tech-insider.org/gemini-3-8-flash-launch-pricing-2026/), [Google pricing page](https://ai.google.dev/pricing) (to confirm).
- Catalan: [IberoBench](https://citius.gal/es/research/publications/iberobench-a-benchmark-for-llm-evaluation-in-iberian-languages/), [SIGUL 2026 paper](https://aclanthology.org/2026.sigul-1.27/).
