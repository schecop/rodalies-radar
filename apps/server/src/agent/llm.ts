/**
 * The provider-neutral LLM interface (rule 7: no default model). The agent loop only speaks this;
 * adapters translate it to a provider's API (Anthropic today; others when the evals ask for them).
 * Tool calls and results are normalised here, so the loop never sees provider formats.
 */

export type LLMBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; content: string; isError: boolean };

export interface LLMMessage {
  role: 'user' | 'assistant';
  content: LLMBlock[];
}

export interface LLMTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LLMRequest {
  model: string;
  /** Stable across turns, so providers can cache it with the tools. */
  system: string;
  tools: LLMTool[];
  messages: LLMMessage[];
  maxTokens: number;
  effort?: 'low' | 'medium' | 'high';
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface LLMResponse {
  content: LLMBlock[];
  stopReason: StopReason;
  usage: LLMUsage;
  /** The model that actually answered (providers may resolve aliases). */
  model: string;
}

export interface LLMClient {
  readonly provider: string;
  complete(request: LLMRequest): Promise<LLMResponse>;
}

/** USD per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Prices from docs/model-research.md (checked 2026-12-04). Cache reads are 0.1× input and
 * 5-minute cache writes 1.25×. Unknown models cost as the most expensive one listed, so a
 * misconfiguration can only make the spend cap stricter.
 */
export const PRICES: Record<string, ModelPrice> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

export function costUsd(model: string, u: LLMUsage): number {
  const p = PRICES[model] ?? Object.values(PRICES).reduce((a, b) => (b.output > a.output ? b : a));
  return (
    (u.inputTokens * p.input +
      u.outputTokens * p.output +
      u.cacheReadTokens * p.cacheRead +
      u.cacheWriteTokens * p.cacheWrite) /
    1e6
  );
}

export const addUsage = (a: LLMUsage, b: LLMUsage): LLMUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
});

export const ZERO_USAGE: LLMUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

/**
 * What every provider requires of tool blocks (Anthropic rejects anything else): each tool call
 * is answered by a result with its id in the very next message, a user message, and every result
 * answers a call in the message just before it. Returns the problem, or null.
 */
export function toolPairingProblem(messages: LLMMessage[]): string | null {
  for (const [i, m] of messages.entries()) {
    const calls = m.content.filter((b) => b.type === 'tool_call').map((b) => b.id);
    const next = messages[i + 1];
    if (calls.length && m.role !== 'assistant') return `message ${i}: tool call from the user`;
    if (calls.length && !next) return `message ${i}: tool call with no result after it`;
    const answered = new Set(
      (next?.content ?? []).filter((b) => b.type === 'tool_result').map((b) => b.id),
    );
    for (const id of calls) {
      if (next?.role !== 'user' || !answered.has(id)) return `message ${i}: call ${id} unanswered`;
    }
    const prev = messages[i - 1];
    const asked = new Set(
      (prev?.content ?? []).filter((b) => b.type === 'tool_call').map((b) => b.id),
    );
    for (const b of m.content) {
      if (b.type === 'tool_result' && (m.role !== 'user' || !asked.has(b.id)))
        return `message ${i}: result ${b.id} answers no call`;
    }
  }
  return null;
}

/** A scripted client for tests: returns the queued responses in order and records requests. */
export class FakeLLM implements LLMClient {
  readonly provider = 'fake';
  readonly requests: LLMRequest[] = [];
  constructor(
    private readonly script: (Omit<LLMResponse, 'usage' | 'model'> & Partial<LLMResponse>)[],
  ) {}

  async complete(request: LLMRequest): Promise<LLMResponse> {
    // Fail the test the way a real provider would fail the request.
    const problem = toolPairingProblem(request.messages);
    if (problem) throw new Error(`FakeLLM: invalid tool blocks: ${problem}`);
    this.requests.push(structuredClone(request));
    const next = this.script.shift();
    if (!next) throw new Error('FakeLLM: no scripted response left');
    return {
      usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
      model: request.model,
      ...next,
    };
  }
}

export const say = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  stopReason: 'end' as const,
});
export const call = (name: string, input: unknown, id = `call_${name}`) => ({
  content: [{ type: 'tool_call' as const, id, name, input }],
  stopReason: 'tool_use' as const,
});
