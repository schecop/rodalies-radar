/**
 * Anthropic adapter for LLMClient. Prompt caching: one breakpoint on the system prompt, which
 * covers the tool definitions too (tools render before the system prompt), so every turn after
 * the first reads ~1-2k stable tokens from cache.
 *
 * Thinking is off for the chat role: answers are short lookups over tool results and latency is
 * what a commuter on a platform feels. Effort stays configurable; evals decide (rule 7).
 */
import Anthropic from '@anthropic-ai/sdk';
import type { LLMBlock, LLMClient, LLMRequest, LLMResponse, StopReason } from './llm.ts';

export class AnthropicLLM implements LLMClient {
  readonly provider = 'anthropic';
  private readonly client: Anthropic;

  constructor(apiKey: string, opts: { timeoutMs?: number; fetch?: typeof fetch } = {}) {
    this.client = new Anthropic({
      apiKey,
      timeout: opts.timeoutMs ?? 30_000,
      maxRetries: 2,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      // The agent loop opens its own provider-neutral generation span per call; the SDK's own
      // spans would nest a second generation under it and Langfuse would count the cost twice.
      openTelemetry: false,
    });
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    const response = await this.client.messages.create({
      model: req.model,
      max_tokens: req.maxTokens,
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      tools: req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      })),
      messages: req.messages.map(toAnthropic),
      thinking: { type: 'disabled' },
      ...(req.effort ? { output_config: { effort: req.effort } } : {}),
    });

    const content: LLMBlock[] = [];
    for (const b of response.content) {
      if (b.type === 'text') content.push({ type: 'text', text: b.text });
      else if (b.type === 'tool_use')
        content.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input });
    }
    const u = response.usage;
    return {
      content,
      stopReason: stopReason(response.stop_reason),
      usage: {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      },
      model: response.model,
    };
  }
}

function toAnthropic(m: LLMRequest['messages'][number]): Anthropic.MessageParam {
  const content = m.content.map((b): Anthropic.ContentBlockParam => {
    switch (b.type) {
      case 'text':
        return { type: 'text', text: b.text };
      case 'tool_call':
        return {
          type: 'tool_use',
          id: b.id,
          name: b.name,
          input: b.input as Record<string, unknown>,
        };
      case 'tool_result':
        return { type: 'tool_result', tool_use_id: b.id, content: b.content, is_error: b.isError };
    }
  });
  return { role: m.role, content } as Anthropic.MessageParam;
}

function stopReason(r: string | null): StopReason {
  switch (r) {
    case 'end_turn':
    case 'stop_sequence':
      return 'end';
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'max_tokens';
    case 'refusal':
      return 'refusal';
    default:
      return 'other';
  }
}
