import { RODALIES } from '@rodalies-radar/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Agent, toTelegramHtml, type AgentConfig } from '../src/agent/agent.ts';
import { call, FakeLLM, say, type LLMClient } from '../src/agent/llm.ts';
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
      call('next_trains', { from: 'Castelldefels', to: 'Sants', limit: 1 }),
      say('El próximo es el **R2S de las 07:32**. Ahora no tengo datos en vivo de Renfe.'),
    ]);
    const a = await agent(llm).ask({ user, text: '¿próximo tren a Sants desde Castelldefels?' });

    expect(a.outcome).toBe('ok');
    expect(a.html).toBe(
      'El próximo es el <b>R2S de las 07:32</b>. Ahora no tengo datos en vivo de Renfe.',
    );
    expect(a.tools).toEqual(['next_trains']);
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
    expect(JSON.parse((result as { content: string }).content)).toMatchObject({
      feed: { live_data: 'unavailable', since: '07:24' },
      trains: [{ departs: '07:32', live: 'live data unavailable' }],
    });

    const [turn] = await repo.db.select().from(schema.agentTurns);
    expect(turn).toMatchObject({
      pseudonym: user.pseudonym,
      outcome: 'ok',
      llmCalls: 2,
      tools: ['next_trains'],
      inputTokens: 2000,
      outputTokens: 200,
    });
    expect(turn!.costUsd).toBeCloseTo((2000 * 0.1 + 200 * 0.5) / 1e6);
    const [q] = await repo.db.select().from(schema.questions);
    expect(q).toMatchObject({
      intent: 'next_trains',
      fromStationId: '71705',
      toStationId: '71801',
      hour: 7,
      weekday: 1,
    });
  });

  it('keeps a short text-only history between questions', async () => {
    const llm = new FakeLLM([
      call('line_status', { line: 'R2S' }),
      say('No hay incidencias en la R2S.'),
      say('De nada.'),
    ]);
    const ag = agent(llm);
    await ag.ask({ user, text: '¿Cómo va la R2S?' });
    await ag.ask({ user, text: 'gracias' });
    const last = llm.requests.at(-1)!.messages;
    expect(last.map((m) => m.content.map((b) => b.type).join())).toEqual(['text', 'text', 'text']);
    expect(last[1]!.content[0]).toMatchObject({ text: 'No hay incidencias en la R2S.' });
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
    const llm = new FakeLLM([call('next_trains', { from: 'Narnia' }), say('¿Qué estación?')]);
    const a = await agent(llm).ask({ user, text: 'trenes desde Narnia' });
    expect(a.tools).toEqual(['next_trains!']);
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
