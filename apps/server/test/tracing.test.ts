import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { RODALIES } from '@rodalies-radar/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent } from '../src/agent/agent.ts';
import { AnthropicLLM } from '../src/agent/anthropic.ts';
import { Repo } from '../src/repo.ts';
import { testDb, testTimetable } from './helpers.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

/** A canned Messages API: first a tool call, then a text answer. No network. */
function fakeAnthropic(): typeof fetch {
  let n = 0;
  return (async () => {
    n++;
    const content =
      n === 1
        ? [{ type: 'tool_use', id: 'tu_1', name: 'line_status', input: { line: 'R2S' } }]
        : [{ type: 'text', text: 'La R2S va bien.' }];
    const body = {
      id: `msg_${n}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content,
      stop_reason: n === 1 ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: 100,
        output_tokens: 20,
        cache_read_input_tokens: 1800,
        cache_creation_input_tokens: 0,
      },
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json', 'request-id': `req_${n}` },
    });
  }) as typeof fetch;
}

describe('tracing', () => {
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(provider);
  });
  afterAll(() => {
    trace.disable();
    context.disable();
  });

  it('one agent trace: one generation per LLM call (no SDK duplicates, F6), tools nested, pseudonym only', async () => {
    const repo = new Repo(await testDb());
    const { user } = await repo.touchUser(42);
    const agent = new Agent({
      llm: new AnthropicLLM('test-key', { fetch: fakeAnthropic() }),
      repo,
      network: RODALIES,
      timetable: testTimetable,
      feed: () => ({ snapshot: null, fetchedAt: null, downSince: new Date() }),
    });
    const a = await agent.ask({ user, text: '¿cómo va la R2S?' });
    expect(a.outcome).toBe('ok');

    const spans = exporter.getFinishedSpans();
    const type = (s: (typeof spans)[number]) => s.attributes['langfuse.observation.type'];
    expect(spans.map((s) => `${type(s) ?? '-'} ${s.name}`).sort()).toEqual([
      'agent agent.turn',
      'generation llm.anthropic',
      'generation llm.anthropic',
      'tool tool.line_status',
    ]);
    const root = spans.find((s) => s.name === 'agent.turn')!;
    for (const s of spans) {
      expect(s.spanContext().traceId).toBe(root.spanContext().traceId);
      expect(s.attributes['langfuse.user.id']).toBe(user.pseudonym);
    }
    const gen = spans.find((s) => s.name === 'llm.anthropic')!;
    expect(JSON.parse(String(gen.attributes['langfuse.observation.usage_details']))).toEqual({
      input: 100,
      output: 20,
      cache_read_input_tokens: 1800,
      cache_creation_input_tokens: 0,
    });
    // No Telegram id or name anywhere in the trace.
    expect(JSON.stringify(spans.map((s) => s.attributes))).not.toContain('"42"');
  });
});
