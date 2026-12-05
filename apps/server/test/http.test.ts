import { describe, expect, it } from 'vitest';
import { createHttp } from '../src/http.ts';
import { Repo } from '../src/repo.ts';
import { testDb } from './helpers.ts';

describe('http', () => {
  it('serves /health (503 when the feed is down) and aggregate stats', async () => {
    const repo = new Repo(await testDb());
    const { user } = await repo.touchUser(42);
    await repo.logAgentTurn({
      pseudonym: user.pseudonym,
      model: 'm',
      outcome: 'ok',
      tools: ['next_trains'],
      costUsd: 0.001,
      latencyMs: 1200,
    });
    await repo.logAgentTurn({
      pseudonym: user.pseudonym,
      model: 'm',
      outcome: 'error',
      costUsd: 0,
      latencyMs: 300,
      error: 'boom',
    });
    const detectedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 2000); // whole seconds: the lag is exact
    await repo.logNotification({
      userId: user.id,
      type: 'delayed',
      detectedAt,
      feedTimestamp: Math.floor(detectedAt.getTime() / 1000) - 30,
      sentAt: new Date(detectedAt.getTime() + 400),
    });

    let ok = true;
    const app = await createHttp({ repo, health: () => ({ ok }) });
    expect((await app.inject('/health')).statusCode).toBe(200);
    ok = false;
    expect((await app.inject('/health')).statusCode).toBe(503);

    const s = (await app.inject('/api/stats?days=7')).json();
    expect(s.users).toMatchObject({ users: 1, with_trip: 0 });
    expect(s.agent).toMatchObject({ turns: 2, failed: 1, tools: [{ tool: 'next_trains', n: 1 }] });
    expect(s.agent.cost_usd).toBeCloseTo(0.001);
    expect(s.agent.failures).toHaveLength(1);
    expect(s.warnings).toMatchObject({ sent: 1, p50_ms: 400, feed_lag_p50_s: 30 });
  });
});
