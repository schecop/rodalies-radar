import { detectLanguage, RODALIES } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Agent, toTelegramHtml, wrongLanguage, type AgentConfig } from '../src/agent/agent.ts';
import {
  call,
  FakeLLM,
  say,
  toolPairingProblem,
  type LLMClient,
  type LLMMessage,
} from '../src/agent/llm.ts';
import { schema } from '../src/db/index.ts';
import { Repo, type User } from '../src/repo.ts';
import { testDb, testTimetable } from './helpers.ts';

const timetable = testTimetable();
const NOW = new Date('2026-12-07T07:25:00+01:00');

describe('agent', () => {
  let repo: Repo;
  let user: User;

  const agent = (llm: LLMClient, config: Partial<AgentConfig> = {}) =>
    new Agent({
      llm,
      repo,
      network: RODALIES,
      timetable: () => timetable,
      feed: () => ({
        snapshot: null,
        fetchedAt: null,
        downSince: new Date(NOW.getTime() - 60_000),
      }),
      config,
      now: () => NOW,
    });

  beforeEach(async () => {
    repo = new Repo(await testDb());
    user = (await repo.touchUser(42)).user;
  });

  it('runs the tool loop, answers in Telegram HTML and records cost and the question', async () => {
    const llm = new FakeLLM([
      call('departures', { from: 'Castelldefels', to: 'Sants' }),
      say('El próximo es el **R2S de las 07:32**. Ahora no tengo datos en vivo de Renfe.'),
    ]);
    const a = await agent(llm).ask({ user, text: '¿próximo tren a Sants desde Castelldefels?' });

    expect(a.outcome).toBe('ok');
    expect(a.html).toBe(
      'El próximo es el <b>R2S de las 07:32</b>. Ahora no tengo datos en vivo de Renfe.',
    );
    expect(a.tools).toEqual(['departures']);
    // The current time travels in the user message, so the system prompt stays cacheable.
    const first = llm.requests[0]!;
    expect(first.messages[0]!.content[0]).toMatchObject({
      // …with the language when its words make it clear ("próximo" is Spanish only).
      text: expect.stringMatching(
        /^\[2026-12-07 Mon 07:25 Europe\/Madrid · user language: Spanish\]\n¿próximo/,
      ),
    });
    // The tool result went back to the model, with the feed outage stated.
    const result = llm.requests[1]!.messages[2]!.content[0]!;
    expect(result).toMatchObject({ type: 'tool_result', isError: false });
    const sent = JSON.parse((result as { content: string }).content);
    expect(sent).toMatchObject({ feed: { live_data: 'unavailable', since: '07:24' } });
    expect(sent.trains[0]).toMatchObject({ departs: '07:32', live: 'live data unavailable' });

    const [turn] = await repo.db.select().from(schema.agentTurns);
    expect(turn).toMatchObject({
      pseudonym: user.pseudonym,
      outcome: 'ok',
      llmCalls: 2,
      tools: ['departures'],
      inputTokens: 2000,
      outputTokens: 200,
    });
    expect(turn!.costUsd).toBeCloseTo((2000 * 0.1 + 200 * 0.5) / 1e6);
    const [q] = await repo.db.select().from(schema.questions);
    expect(q).toMatchObject({
      intent: 'departures',
      fromStationId: '71705',
      toStationId: '71801',
      hour: 7,
      weekday: 1,
    });
  });

  it('F26: the latest exchange keeps its tool results, compacted; older ones are text only', async () => {
    const llm = new FakeLLM([
      call('departures', { from: 'Castelldefels', to: 'Sants', pick: 'last' }),
      say('El último es el **R2S de las 22:32**.'),
      say('De nada.'),
      say('Vale.'),
    ]);
    const ag = agent(llm);
    await ag.ask({ user, text: '¿Cuál es el último tren de Castelldefels a Sants?' });
    await ag.ask({ user, text: '¿y el siguiente?' });
    const second = llm.requests.at(-1)!.messages;
    const types = (ms: typeof second) => ms.map((m) => m.content.map((b) => b.type).join());
    expect(types(second)).toEqual(['text', 'tool_call', 'tool_result', 'text', 'text']);
    // The kept result has the timetable facts and the live state as of 07:25 (F27).
    const kept = JSON.parse((second[2]!.content[0] as { content: string }).content);
    expect(kept).toMatchObject({
      from: 'Castelldefels',
      to: 'Barcelona-Sants',
      feed: expect.any(Object),
      stored: expect.stringMatching(
        /^07:25: your earlier answer was checked with this data; live values .* as of 07:25/,
      ),
    });
    expect(kept.trains[0]).toHaveProperty('live');
    expect(second[3]!.content[0]).toMatchObject({ text: 'El último es el **R2S de las 22:32**.' });

    // A turn without tools becomes the latest: the earlier tool pair is dropped, text stays.
    await ag.ask({ user, text: 'gracias' });
    expect(types(llm.requests.at(-1)!.messages)).toEqual(['text', 'text', 'text', 'text', 'text']);
  });

  it('a final answer cut off with a pending tool call is kept as text only (valid pairs)', async () => {
    const llm = new FakeLLM([
      {
        content: [
          { type: 'text', text: 'El próximo sale a las 07:32.' },
          { type: 'tool_call', id: 'c1', name: 'line_status', input: {} },
        ],
        stopReason: 'max_tokens',
      },
      say('De nada.'),
    ]);
    const ag = agent(llm);
    expect((await ag.ask({ user, text: '¿próximo a Sants?' })).outcome).toBe('ok');
    // FakeLLM rejects unpaired tool blocks, as the providers do.
    expect((await ag.ask({ user, text: 'gracias' })).outcome).toBe('ok');
    expect(toolPairingProblem(llm.requests.at(-1)!.messages)).toBeNull();
  });

  it('toolPairingProblem catches what the providers reject', () => {
    const u = (content: LLMMessage['content']): LLMMessage => ({ role: 'user', content });
    const asst = (content: LLMMessage['content']): LLMMessage => ({ role: 'assistant', content });
    const callA = { type: 'tool_call' as const, id: 'a', name: 'x', input: {} };
    const resA = { type: 'tool_result' as const, id: 'a', content: '{}', isError: false };
    expect(
      toolPairingProblem([u([{ type: 'text', text: 'q' }]), asst([callA]), u([resA])]),
    ).toBeNull();
    expect(toolPairingProblem([u([{ type: 'text', text: 'q' }]), asst([callA])])).toMatch(
      /no result/,
    );
    expect(toolPairingProblem([u([resA])])).toMatch(/answers no call/);
  });

  it('F26: an answer in the wrong language is rewritten once, and the detour is not kept', async () => {
    const llm = new FakeLLM([
      say('I need the origin station. Where are you leaving from?'),
      say('¿Desde qué estación sales?'),
      say('Vale.'),
    ]);
    const ag = agent(llm);
    const a = await ag.ask({ user, text: 'Dime el próximo tren a Castelldefels' });
    expect(a.html).toBe('¿Desde qué estación sales?');
    expect(a.llmCalls).toBe(2);
    expect(llm.requests[1]!.messages.at(-1)!.content[0]).toMatchObject({
      text: expect.stringContaining('Write the same answer in Spanish'),
    });
    // The next turn ("mira en cualquier línea" names no language) keeps Spanish, and its history
    // holds the Spanish answer only.
    await ag.ask({ user, text: 'desde Sants' });
    const next = llm.requests.at(-1)!.messages;
    expect(JSON.stringify(next)).not.toContain('I need the origin');
    expect(next.at(-1)!.content[0]).toMatchObject({
      text: expect.stringContaining('user language: Spanish'),
    });
  });

  it('no language retry for a Catalan answer to a Catalan question (word lists mix es/ca)', async () => {
    const answer = 'El tren que va a Sants és el de les 07:32.';
    expect(detectLanguage(answer)).toBe('es'); // the misreading that caused needless retries
    const llm = new FakeLLM([say(answer)]);
    const a = await agent(llm).ask({ user, text: 'Quan surt el proper tren de Gavà?' });
    expect(a.llmCalls).toBe(1);
    expect(wrongLanguage('ca', 'es')).toBe(false);
    expect(wrongLanguage('es', 'en')).toBe(true);
    expect(wrongLanguage('en', 'ca')).toBe(true);
  });

  it('a carried-over language is a hint only: no retry when this message names none', async () => {
    const llm = new FakeLLM([say('¿Desde qué estación sales?'), say('Sants: next at 07:32.')]);
    const ag = agent(llm);
    await ag.ask({ user, text: 'Dime el próximo tren a Castelldefels' });
    const a = await ag.ask({ user, text: 'Sants' });
    expect(a.llmCalls).toBe(1);
    expect(llm.requests.at(-1)!.messages.at(-1)!.content[0]).toMatchObject({
      text: expect.stringContaining('user language: Spanish'),
    });
  });

  it('a rewrite that calls a tool keeps valid pairs, and only its final answer is stored', async () => {
    const llm = new FakeLLM([
      say('The next train leaves at 07:32.'),
      call('departures', { from: 'Castelldefels', to: 'Sants' }),
      say('El próximo sale a las **07:32**.'),
      say('De nada.'),
    ]);
    const ag = agent(llm);
    const a = await ag.ask({ user, text: '¿Cuál es el próximo tren de Castelldefels a Sants?' });
    expect(a).toMatchObject({ html: 'El próximo sale a las <b>07:32</b>.', llmCalls: 3 });
    expect(a.tools).toEqual(['departures']);
    await ag.ask({ user, text: 'gracias' });
    const next = llm.requests.at(-1)!.messages;
    expect(toolPairingProblem(next)).toBeNull();
    expect(JSON.stringify(next)).not.toMatch(/The next train|Write the same answer/);
    expect(next.map((m) => m.content.map((b) => b.type).join())).toEqual([
      'text',
      'tool_call',
      'tool_result',
      'text',
      'text',
    ]);
  });

  it('a rewrite that never answers falls back to the first answer, not "no reliable answer"', async () => {
    const llm = new FakeLLM([
      say('The next train leaves at 07:32.'),
      call('departures', { from: 'Castelldefels', to: 'Sants' }),
      call('departures', { from: 'Castelldefels', to: 'Sants' }, 'call_2'),
      say('De nada.'),
    ]);
    const ag = agent(llm, { maxIterations: 3 });
    const a = await ag.ask({ user, text: '¿Cuál es el próximo tren de Castelldefels a Sants?' });
    expect(a).toMatchObject({ outcome: 'ok', html: 'The next train leaves at 07:32.' });
    await ag.ask({ user, text: 'gracias' });
    const next = llm.requests.at(-1)!.messages;
    expect(toolPairingProblem(next)).toBeNull();
    expect(next.map((m) => m.content.map((b) => b.type).join())).toEqual(['text', 'text', 'text']);
  });

  it('F25: what the bot just did reaches the model, after the clock line', async () => {
    const llm = new FakeLLM([say('Vale.')]);
    await agent(llm).ask({ user, text: 'sigue con ello', context: 'Bot context: left /viaje' });
    const [msg] = llm.requests[0]!.messages;
    expect(msg!.content[0]).toMatchObject({
      text: expect.stringMatching(/^\[2026.*\]\n\[Bot context: left \/viaje\]\nsigue con ello$/),
    });
  });

  it('feeds tool errors back to the model instead of failing', async () => {
    const llm = new FakeLLM([call('departures', { from: 'Narnia' }), say('¿Qué estación?')]);
    const a = await agent(llm).ask({ user, text: 'trenes desde Narnia' });
    expect(a.tools).toEqual(['departures!']);
    expect(llm.requests[1]!.messages[2]!.content[0]).toMatchObject({ isError: true });
    expect(a.outcome).toBe('ok');
  });

  it('stops after the max number of iterations with an honest answer', async () => {
    const llm = new FakeLLM(Array.from({ length: 3 }, () => call('line_status', {})));
    const a = await agent(llm, { maxIterations: 3 }).ask({ user, text: '?' });
    expect(a.outcome).toBe('max_iterations');
    expect(a.html).toMatch(/No he conseguido una respuesta fiable/);
  });

  it('caps questions per user and total daily spend, without calling the model', async () => {
    const llm = new FakeLLM([say('Hola.')]);
    const ag = agent(llm, { userDailyTurns: 1 });
    await ag.ask({ user, text: 'hola' });
    const capped = await ag.ask({ user, text: 'otra' });
    expect(capped.outcome).toBe('capped_user');
    expect(llm.requests).toHaveLength(1);

    const other = (await repo.touchUser(43)).user;
    const global = await agent(llm, { globalDailyUsd: 0.000001 }).ask({
      user: other,
      text: 'hola',
    });
    expect(global.outcome).toBe('capped_global');
    expect(llm.requests).toHaveLength(1);
  });

  it('answers politely when the model API fails, and records the error', async () => {
    const broken: LLMClient = {
      provider: 'broken',
      complete: async () => {
        throw new Error('529 overloaded');
      },
    };
    const a = await agent(broken).ask({ user, text: 'hola' });
    expect(a.outcome).toBe('error');
    expect(a.html).toMatch(/No he podido responder/);
    const [turn] = await repo.db.select().from(schema.agentTurns);
    expect(turn).toMatchObject({ outcome: 'error', error: 'Error: 529 overloaded' });
  });

  it('escapes model text for Telegram HTML', () => {
    expect(toTelegramHtml('## R2 <b>x</b> & **ok**')).toBe(
      'R2 &lt;b&gt;x&lt;/b&gt; &amp; <b>ok</b>',
    );
  });
});
