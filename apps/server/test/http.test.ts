import { describe, expect, it } from 'vitest';
import { createHttp } from '../src/http.ts';
import { Repo } from '../src/repo.ts';
import { schema } from '../src/db/index.ts';
import { testDb } from './helpers.ts';

describe('http', () => {
  it('keeps feedback private and pages confirmed comments newest first', async () => {
    const repo = new Repo(await testDb());
    const { user } = await repo.touchUser(42);
    await repo.setFeedbackDraft(user.id, { messageId: 99, text: 'BORRADOR' });
    await repo.db.insert(schema.feedback).values(
      Array.from({ length: 26 }, (_, index) => ({
        userId: user.id,
        messageId: index + 1,
        text: `Comentario ${index + 1}`,
        createdAt: new Date(Date.UTC(2026, 11, 6, 12, index)),
      })),
    );
    const deps = { repo, health: () => ({ ok: true }) };
    const disabled = await createHttp(deps);
    expect((await disabled.inject('/api/feedback')).statusCode).toBe(503);

    const app = await createHttp({ ...deps, feedbackToken: 'test-token' });
    expect((await app.inject('/api/feedback')).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/api/feedback', headers: { authorization: 'Bearer wrong' } }))
        .statusCode,
    ).toBe(401);
    const headers = { authorization: 'Bearer test-token' };
    const first = await app.inject({ url: '/api/feedback', headers });
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json().items).toHaveLength(25);
    expect(first.json().items[0]).toEqual({
      text: 'Comentario 26',
      at: '2026-12-06T12:25:00.000Z',
    });
    expect(first.json().hasMore).toBe(true);
    expect((await app.inject({ url: '/api/feedback?page=2', headers })).json()).toEqual({
      items: [{ text: 'Comentario 1', at: '2026-12-06T12:00:00.000Z' }],
      hasMore: false,
    });
    expect((await app.inject({ url: '/api/feedback?page=-1', headers })).statusCode).toBe(400);
    expect((await app.inject('/api/stats')).body).not.toContain('Comentario');
  });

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
    expect(s.agent).not.toHaveProperty('failures');
    expect(JSON.stringify(s)).not.toContain('boom');
    expect(s.warnings).toMatchObject({ sent: 1, p50_ms: 400, feed_lag_p50_s: 30 });
  });
});
