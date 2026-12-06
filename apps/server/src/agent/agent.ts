/**
 * The chat agent: a hand-written tool loop over LLMClient (no framework), with the tools from
 * packages/core. Every turn is one trace (OpenTelemetry → Langfuse) with a child per LLM call and
 * per tool call, and one row in agent_turns (the cost ledger behind the spend caps).
 *
 * Cost guards, in order: a per-user daily turn cap, a global daily USD cap, a max number of loop
 * iterations, a small max_tokens, and a short history (last few exchanges; only the latest keeps
 * its tool results, compacted).
 */
import {
  AGENT_TOOLS,
  compactForHistory,
  detectLanguage,
  formatMinutes,
  madridClock,
  resolveStation,
  runTool,
  type Network,
  type SavedTripInfo,
  type Timetable,
  type ToolContext,
} from '@rodalies-radar/core';
import { SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import { esc } from '../bot/texts.ts';
import type { Repo, User } from '../repo.ts';
import type { FeedView } from '../watcher.ts';
import {
  addUsage,
  costUsd,
  ZERO_USAGE,
  type LLMClient,
  type LLMMessage,
  type LLMUsage,
} from './llm.ts';
import { SYSTEM_PROMPT } from './prompt.ts';

export interface AgentConfig {
  model: string;
  effort?: 'low' | 'medium' | 'high';
  maxTokens: number;
  maxIterations: number;
  /** Turns per user per rolling 24 h. */
  userDailyTurns: number;
  /** USD for everyone since Madrid midnight. */
  globalDailyUsd: number;
  /** Exchanges (question + answer) kept as context, and for how long. */
  historyExchanges: number;
  historyTtlMs: number;
}

export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  model: 'claude-haiku-5-5',
  effort: 'low',
  maxTokens: 700,
  maxIterations: 5,
  userDailyTurns: 40,
  globalDailyUsd: 1,
  historyExchanges: 3,
  historyTtlMs: 30 * 60_000,
};

export interface AgentDeps {
  llm: LLMClient;
  repo: Repo;
  network: Network;
  timetable: () => Timetable;
  feed: () => FeedView;
  config?: Partial<AgentConfig>;
  now?: () => Date;
  log?: (message: string, extra?: Record<string, unknown>) => void;
}

export interface AgentAnswer {
  /** Telegram HTML. */
  html: string;
  outcome: 'ok' | 'max_iterations' | 'refusal' | 'error' | 'capped_user' | 'capped_global';
  tools: string[];
  /** The service days the trip tools answered for ("2026-12-07 Mon"), for evals. */
  days?: string[];
  llmCalls: number;
  usage: LLMUsage;
  costUsd: number;
  latencyMs: number;
  traceId: string | null;
}

const TEXTS = {
  cappedUser:
    'Has hecho muchas preguntas hoy; mañana vuelvo a responder. Los avisos de tu tren siguen funcionando.',
  cappedGlobal:
    'Hoy he llegado a mi límite de preguntas (es un proyecto personal y gratuito). Los avisos de tu tren siguen funcionando; mañana vuelvo a responder.',
  error:
    'No he podido responder ahora (fallo del modelo de IA). Los avisos de tu tren siguen funcionando. Prueba en un momento.',
  maxIterations:
    'No he conseguido una respuesta fiable a eso. ¿Puedes concretar estaciones y hora? Ej.: «próximos trenes de Gavà a Sants».',
  refusal: 'No puedo ayudar con eso. Pregúntame por trenes de Rodalies, horarios o incidencias.',
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const tracer = trace.getTracer('rodalies-radar.agent');

export class Agent {
  private readonly config: AgentConfig;
  /** Per user: the last exchanges (question, tool calls and results, answer), oldest first. */
  private readonly history = new Map<
    string,
    { at: number; exchanges: LLMMessage[][]; lang: Language | null }
  >();
  private readonly now: () => Date;
  private readonly log: NonNullable<AgentDeps['log']>;

  constructor(private readonly deps: AgentDeps) {
    this.config = { ...DEFAULT_AGENT_CONFIG, ...deps.config };
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? (() => {});
  }

  /** Forget a user's context (after /borrar). */
  forget(pseudonym: string): void {
    this.history.delete(pseudonym);
  }

  /**
   * `context`: what the bot knows and the model should, e.g. that the user just left the /viaje
   * flow (F25). It goes in the bracketed line, never shown as the user's words.
   */
  async ask({
    user,
    text,
    context,
  }: {
    user: User;
    text: string;
    context?: string;
  }): Promise<AgentAnswer> {
    return tracer.startActiveSpan('agent.turn', async (span) => {
      const started = Date.now();
      setTraceAttrs(span, user.pseudonym);
      span.setAttributes({
        'langfuse.trace.name': 'chat',
        'langfuse.observation.type': 'agent',
        'langfuse.observation.input': JSON.stringify(text),
        'langfuse.trace.metadata.network': this.deps.network.id,
      });
      const traceId = span.spanContext().traceId;
      let answer: AgentAnswer;
      try {
        answer = await this.turn(user, text, span, started, traceId, context);
      } catch (error) {
        // Never surface an exception to the user: answer, log, and mark the trace as failed.
        span.recordException(error as Error);
        span.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
        this.log('agent error', { pseudonym: user.pseudonym, error: String(error) });
        answer = {
          html: esc(TEXTS.error),
          outcome: 'error',
          tools: [],
          llmCalls: 0,
          usage: ZERO_USAGE,
          costUsd: 0,
          latencyMs: Date.now() - started,
          traceId,
        };
        await this.record(user, answer, String(error)).catch(() => {});
      }
      span.setAttributes({
        'langfuse.observation.output': JSON.stringify(answer.html),
        'langfuse.trace.metadata.outcome': answer.outcome,
        'langfuse.trace.tags': [answer.outcome],
        'agent.cost_usd': answer.costUsd,
      });
      span.end();
      return answer;
    });
  }

  private async turn(
    user: User,
    text: string,
    span: Span,
    started: number,
    traceId: string,
    context?: string,
  ): Promise<AgentAnswer> {
    const now = this.now();
    // A short follow-up ("mira en cualquier línea") names no language: keep the user's last one,
    // or the model drifts to the English of the stored tool results (F26).
    const before = this.history.get(user.pseudonym);
    /** The language of this message's own words: the only one worth a retry (a carried one is a hint). */
    const asked = detectLanguage(text);
    const lang =
      asked ??
      (before && now.getTime() - before.at < this.config.historyTtlMs ? before.lang : null) ??
      null;
    const head = (at: Date) => `${clockLine(at, text, lang)}${context ? `\n[${context}]` : ''}`;
    const capped = await this.capped(user, now);
    if (capped) {
      const answer: AgentAnswer = {
        html: esc(capped === 'capped_user' ? TEXTS.cappedUser : TEXTS.cappedGlobal),
        outcome: capped,
        tools: [],
        llmCalls: 0,
        usage: ZERO_USAGE,
        costUsd: 0,
        latencyMs: Date.now() - started,
        traceId,
      };
      await this.record(user, answer);
      return answer;
    }

    const tt = this.deps.timetable();
    const feed = this.deps.feed();
    const ctx: ToolContext = {
      timetable: tt,
      network: this.deps.network,
      snapshot: feed.downSince ? null : feed.snapshot,
      feedDownSince: feed.downSince?.getTime() ?? null,
      now,
      myTrips: await this.myTrips(user, tt),
    };

    const stored = this.history.get(user.pseudonym);
    const past =
      stored && now.getTime() - stored.at < this.config.historyTtlMs ? stored.exchanges : [];
    // The latest exchange keeps its compacted tool results, so the model can trust what it said
    // (F26); older ones are text only, to keep the input small.
    const messages: LLMMessage[] = past.flatMap((ex, i) =>
      i === past.length - 1 ? ex : ex.filter((m) => m.content.every((b) => b.type === 'text')),
    );
    messages.push({
      role: 'user',
      content: [{ type: 'text', text: `${head(now)}\n${text}` }],
    });
    const firstNew = messages.length - 1;

    let usage = ZERO_USAGE;
    let llmCalls = 0;
    const tools: string[] = [];
    const days: string[] = [];
    let reply: string | null = null;
    let outcome: AgentAnswer['outcome'] = 'max_iterations';
    /** Index of an answer in the wrong language, while its rewrite is asked for. */
    let retryAt: number | null = null;
    /** That first answer's text: the fallback if the rewrite never comes back as an answer. */
    let firstAnswer = '';

    for (let i = 0; i < this.config.maxIterations; i++) {
      const response = await tracer.startActiveSpan(`llm.${this.deps.llm.provider}`, async (s) => {
        setTraceAttrs(s, user.pseudonym);
        s.setAttributes({
          'langfuse.observation.type': 'generation',
          'langfuse.observation.model.name': this.config.model,
          'langfuse.observation.input': JSON.stringify(messages.slice(firstNew)),
          'langfuse.observation.model.parameters': JSON.stringify({
            max_tokens: this.config.maxTokens,
            effort: this.config.effort ?? null,
          }),
        });
        try {
          const r = await this.deps.llm.complete({
            model: this.config.model,
            system: SYSTEM_PROMPT,
            tools: AGENT_TOOLS.map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema,
            })),
            messages,
            maxTokens: this.config.maxTokens,
            ...(this.config.effort ? { effort: this.config.effort } : {}),
          });
          s.setAttributes({
            'langfuse.observation.output': JSON.stringify(r.content),
            'langfuse.observation.usage_details': JSON.stringify({
              input: r.usage.inputTokens,
              output: r.usage.outputTokens,
              cache_read_input_tokens: r.usage.cacheReadTokens,
              cache_creation_input_tokens: r.usage.cacheWriteTokens,
            }),
            'langfuse.observation.cost_details': JSON.stringify({
              total: costUsd(this.config.model, r.usage),
            }),
            'llm.stop_reason': r.stopReason,
          });
          return r;
        } catch (error) {
          s.recordException(error as Error);
          s.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
          throw error;
        } finally {
          s.end();
        }
      });
      usage = addUsage(usage, response.usage);
      llmCalls++;
      messages.push({ role: 'assistant', content: response.content });
      const text = response.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();

      if (response.stopReason === 'refusal') {
        outcome = 'refusal';
        reply = TEXTS.refusal;
        break;
      }
      const calls = response.content.filter((b) => b.type === 'tool_call');
      if (calls.length === 0 || response.stopReason === 'max_tokens') {
        // F26: Haiku sometimes answers in English (the language of the tool results) even with
        // "user language: Spanish" in the clock line. Checked in code, not trusted to the prompt:
        // ask once for the same answer in the user's language, then drop that detour.
        const wrote = text ? detectLanguage(text) : null;
        if (
          asked &&
          wrote &&
          wrongLanguage(asked, wrote) &&
          retryAt === null &&
          response.stopReason !== 'max_tokens' &&
          i < this.config.maxIterations - 1
        ) {
          retryAt = messages.length - 1;
          firstAnswer = text;
          this.log('agent language retry', { pseudonym: user.pseudonym, wanted: asked, wrote });
          messages.push({
            role: 'user',
            content: [
              {
                type: 'text',
                text: `[Bot: that answer is not in ${LANGUAGE_NAMES[asked]}. Write the same answer in ${LANGUAGE_NAMES[asked]}, nothing else.]`,
              },
            ],
          });
          continue;
        }
        if (retryAt !== null) messages.splice(retryAt, 2);
        // max_tokens with a tool call means truncated input: never run it; answer with any text.
        outcome = text ? 'ok' : 'max_iterations';
        reply = text || null;
        break;
      }
      const results: LLMMessage['content'] = [];
      for (const c of calls) {
        const r = tracer.startActiveSpan(`tool.${c.name}`, (s) => {
          setTraceAttrs(s, user.pseudonym);
          s.setAttributes({
            'langfuse.observation.type': 'tool',
            'langfuse.observation.input': JSON.stringify(c.input),
          });
          try {
            const out = runTool(c.name, c.input, ctx);
            s.setAttribute('langfuse.observation.output', JSON.stringify(out.result));
            if (out.isError) s.setAttribute('langfuse.observation.level', 'WARNING');
            return out;
          } catch (error) {
            s.recordException(error as Error);
            s.setStatus({ code: SpanStatusCode.ERROR, message: String(error) });
            return { result: { error: 'internal error in the tool' }, isError: true };
          } finally {
            s.end();
          }
        });
        tools.push(r.isError ? `${c.name}!` : c.name);
        const day = (r.result as { day?: unknown }).day;
        if (typeof day === 'string') days.push(day);
        results.push({
          type: 'tool_result',
          id: c.id,
          content: JSON.stringify(r.result),
          isError: r.isError,
        });
      }
      messages.push({ role: 'user', content: results });
    }

    // The rewrite went off calling tools until the loop ran out: the first answer, in the wrong
    // language, beats "no reliable answer". The detour is dropped, so the history ends with it.
    if (outcome === 'max_iterations' && retryAt !== null && firstAnswer) {
      messages.splice(retryAt + 1);
      outcome = 'ok';
      reply = firstAnswer;
    }
    if (outcome !== 'ok') span.setAttribute('langfuse.observation.level', 'WARNING');
    const finalText = reply ?? TEXTS.maxIterations;
    const answer: AgentAnswer = {
      html: toTelegramHtml(finalText),
      outcome,
      tools,
      days,
      llmCalls,
      usage,
      costUsd: costUsd(this.config.model, usage),
      latencyMs: Date.now() - started,
      traceId,
    };

    // Context for the next question: this exchange with its tool calls and compacted results
    // (timetable facts, no live data), then the answer as text. Calls and results stay in pairs:
    // the loop answered every call before the final message, which is replaced by its text.
    if (outcome === 'ok') {
      const exchange: LLMMessage[] = [
        messages[firstNew]!,
        ...messages.slice(firstNew + 1, -1).map((m): LLMMessage => ({
          role: m.role,
          content: m.content.map((b) =>
            b.type === 'tool_result'
              ? { ...b, content: JSON.stringify(compactForHistory(JSON.parse(b.content), now)) }
              : b,
          ),
        })),
        { role: 'assistant', content: [{ type: 'text', text: finalText }] },
      ];
      this.history.set(user.pseudonym, {
        at: now.getTime(),
        exchanges: [...past, exchange].slice(-this.config.historyExchanges),
        lang,
      });
    }

    await this.record(user, answer);
    await this.logQuestion(user, messages.slice(firstNew), tt, now).catch((e: unknown) =>
      this.log('question log failed', { error: String(e) }),
    );
    return answer;
  }

  private async capped(user: User, now: Date): Promise<AgentAnswer['outcome'] | null> {
    const day = new Date(now.getTime() - 24 * 3600_000);
    const mine = await this.deps.repo.agentUsageSince(day, user.pseudonym);
    if (mine.turns >= this.config.userDailyTurns) return 'capped_user';
    const { seconds } = madridClock(now);
    const midnight = new Date(now.getTime() - seconds * 1000);
    const all = await this.deps.repo.agentUsageSince(midnight);
    if (all.costUsd >= this.config.globalDailyUsd) return 'capped_global';
    return null;
  }

  private async myTrips(user: User, tt: Timetable): Promise<SavedTripInfo[]> {
    const name = (id: string) => tt.stations.get(id)?.name ?? id;
    const days: Record<number, string> = { 31: 'Mon-Fri', 127: 'every day', 96: 'weekends' };
    const WEEKDAY_EN = [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ];
    const hhmm = (m: number) => formatMinutes(m % 1440);
    return (await this.deps.repo.listTrips(user.id)).map((t) => {
      const base = {
        from: name(t.fromStationId),
        to: name(t.toStationId),
        line: t.line,
        // A one-off trip (ADR-0006) is watched that date only, then deleted.
        days: t.onDate
          ? `only on ${t.onDate} (${WEEKDAY_EN[Math.log2(t.weekdays)] ?? '?'}), not weekly`
          : (days[t.weekdays] ?? `mask ${t.weekdays}`),
      };
      if (t.kind === 'line' || t.trainNumber === null || t.departureMin === null) {
        const hours = t.windows?.length
          ? t.windows.map((w) => `${hhmm(w.start)}-${hhmm(w.end)}`).join(', ')
          : 'all day';
        return { kind: 'line' as const, ...base, hours };
      }
      return {
        kind: 'train' as const,
        ...base,
        trainNumber: t.trainNumber,
        departure: formatMinutes(t.departureMin),
      };
    });
  }

  private async record(user: User, a: AgentAnswer, error?: string): Promise<void> {
    await this.deps.repo.logAgentTurn({
      at: this.now(),
      pseudonym: user.pseudonym,
      model: this.config.model,
      outcome: a.outcome,
      llmCalls: a.llmCalls,
      tools: a.tools,
      inputTokens: a.usage.inputTokens,
      outputTokens: a.usage.outputTokens,
      cacheReadTokens: a.usage.cacheReadTokens,
      cacheWriteTokens: a.usage.cacheWriteTokens,
      costUsd: a.costUsd,
      latencyMs: a.latencyMs,
      traceId: a.traceId,
      error: error ?? null,
    });
  }

  /** What was asked, without the text: the first tool and the stations it was about. */
  private async logQuestion(user: User, turn: LLMMessage[], tt: Timetable, now: Date) {
    const call = turn.flatMap((m) => m.content).find((b) => b.type === 'tool_call');
    const input = (call?.type === 'tool_call' ? call.input : {}) as Record<string, unknown>;
    const id = (q: unknown) =>
      typeof q === 'string'
        ? (tt.stations.get(q)?.id ??
          resolveStation(tt.stations.values(), q, this.deps.network)?.id ??
          null)
        : null;
    const { date, seconds } = madridClock(now);
    const weekday = new Date(
      `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T12:00:00Z`,
    ).getUTCDay();
    await this.deps.repo.logQuestion({
      at: now,
      pseudonym: user.pseudonym,
      intent: call?.type === 'tool_call' ? call.name : 'chat',
      line: typeof input.line === 'string' ? input.line.toUpperCase() : null,
      fromStationId: id(input.from),
      toStationId: id(input.to),
      hour: Math.floor(seconds / 3600),
      weekday,
    });
  }
}

function setTraceAttrs(span: Span, pseudonym: string) {
  // Langfuse filters on trace-level fields only when every span carries them.
  span.setAttributes({ 'langfuse.user.id': pseudonym, 'langfuse.session.id': pseudonym });
}

/**
 * "[2026-12-07 Mon 07:25 Europe/Madrid · user language: Catalan]": per message, so the system prompt
 * stays cacheable. English only: a Spanish prefix made the model answer English questions in
 * Spanish (F3).
 */
export function clockLine(
  now: Date,
  text = '',
  lang: Language | null = detectLanguage(text),
): string {
  const { date, seconds } = madridClock(now);
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
  const weekday = WEEKDAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
  // The language, when the words make it clear: short Catalan questions got Spanish answers.
  const hint = lang ? ` · user language: ${LANGUAGE_NAMES[lang]}` : '';
  return `[${iso} ${weekday} ${formatMinutes(Math.floor(seconds / 60))} Europe/Madrid${hint}]`;
}

const LANGUAGE_NAMES = { es: 'Spanish', ca: 'Catalan', en: 'English' } as const;
type Language = keyof typeof LANGUAGE_NAMES;

/**
 * Whether an answer is clearly in the wrong language. Only English against Spanish or Catalan
 * counts: the word lists cannot tell Catalan from Spanish reliably ("el", "que" are both), and a
 * retry on a right Catalan answer costs a call for nothing.
 */
export function wrongLanguage(wanted: Language, wrote: Language): boolean {
  return wanted === 'en' ? wrote !== 'en' : wrote === 'en';
}

/** The model writes plain text with **bold**; Telegram gets escaped HTML. */
export function toTelegramHtml(text: string): string {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/^#+\s*/gm, '')
    .slice(0, 3900);
}
