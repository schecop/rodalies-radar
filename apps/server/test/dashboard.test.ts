import { describe, expect, it } from 'vitest';
import { createHttp } from '../src/http.ts';
import { Repo } from '../src/repo.ts';
import { schema } from '../src/db/index.ts';
import { testDb } from './helpers.ts';

describe('dashboard contract', () => {
  it('filters users, separates clocks and protects review', async () => {
    const repo = new Repo(await testDb());
    const { user } = await repo.touchUser(1001);
    const { user: testUser } = await repo.touchUser(1002);
    await repo.db
      .update(schema.users)
      .set({ pseudonym: 'test_fixture' })
      .where((await import('drizzle-orm')).eq(schema.users.id, testUser.id));
    await repo.db.insert(schema.trips).values({
      userId: user.id,
      kind: 'line',
      fromStationId: 'a',
      toStationId: 'b',
      line: 'R1',
      onDate: '2000-01-01',
    });
    const now = new Date();
    await repo.db.insert(schema.agentTurns).values([
      {
        pseudonym: user.pseudonym,
        model: 'm',
        outcome: 'error',
        tools: ['line_status!'],
        latencyMs: 100,
        costUsd: 0.01,
        error: 'PRIVATE',
        traceId: 'trace-123',
      },
      { pseudonym: user.pseudonym, model: 'm', outcome: 'capped_user', latencyMs: null },
      { pseudonym: 'test_fixture', model: 'm', outcome: 'ok', latencyMs: 200 },
    ]);
    await repo.db.insert(schema.notifications).values([
      {
        userId: user.id,
        type: 'delayed',
        detectedAt: new Date(now.getTime() - 2000),
        sentAt: new Date(now.getTime() - 1000),
        feedTimestamp: null,
      },
      {
        userId: user.id,
        type: 'schedule_change',
        detectedAt: new Date(now.getTime() - 3000),
        sentAt: new Date(now.getTime() - 1000),
      },
      {
        userId: testUser.id,
        type: 'delayed',
        detectedAt: new Date(now.getTime() - 2000),
        sentAt: new Date(now.getTime() - 1000),
      },
    ]);
    await repo.db.insert(schema.questions).values([
      { pseudonym: user.pseudonym, intent: 'chat', line: 'PRIVATE' },
      { pseudonym: user.pseudonym, intent: 'chat', line: 'PRIVATE' },
      { pseudonym: user.pseudonym, intent: 'chat', line: 'PRIVATE' },
    ]);
    await repo.db.insert(schema.agentTurns).values([
      { pseudonym: user.pseudonym, model: 'm', outcome: 'ok', traceId: null },
      {
        pseudonym: user.pseudonym,
        model: 'm',
        outcome: 'ok',
        traceId: '0123456789abcdef0123456789abcdef',
      },
    ]);
    const app = await createHttp({ repo, feedbackToken: 'secret', health: () => ({ ok: false }) });
    const res = await app.inject('/api/dashboard?days=1');
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.users.watching).toBe(0);
    expect(data.agent).toMatchObject({ turns: 3, failed: 1, latency_n: 1 });
    expect(data.warnings).toMatchObject({
      sent: 2,
      recipients: 1,
      latency_n: 1,
      feed_lag_n: 0,
      p50_ms: 1000,
    });
    expect(data.feed).toMatchObject({ polls: 0, ok: 0, errors: 0 });
    expect(data.users.topics).toContainEqual({ topic: 'sin herramienta', questions: 3, users: 1 });
    expect(data.users.lines).toEqual([]);
    expect(res.body).not.toContain('PRIVATE');
    expect(res.body).not.toContain('trace-123');
    expect((await app.inject('/api/dashboard?days=31')).statusCode).toBe(400);
    expect((await app.inject('/api/dashboard?days=1&tests=1')).json().warnings.sent).toBe(3);
    expect((await app.inject('/api/review')).statusCode).toBe(401);
    const review = await app.inject({
      url: '/api/review',
      headers: { authorization: 'Bearer secret' },
    });
    expect(review.statusCode).toBe(200);
    expect(review.headers['cache-control']).toBe('no-store');
    expect(review.body).not.toContain('PRIVATE');
    expect(review.json().items).toHaveLength(1);
    process.env.LANGFUSE_PROJECT_ID = 'fixture';
    const sample = await app.inject({
      url: '/api/review?sample=1',
      headers: { authorization: 'Bearer secret' },
    });
    expect(sample.json().items).toHaveLength(1);
    delete process.env.LANGFUSE_PROJECT_ID;
    expect(
      (await (await createHttp({ repo, health: () => ({ ok: true }) })).inject('/api/review'))
        .statusCode,
    ).toBe(503);
  }, 30000);
  it('uses a half-open 24-hour window and separates the repeated Madrid hour', async () => {
    const repo = new Repo(await testDb());
    const { user } = await repo.touchUser(12345);
    const end = new Date('2026-10-25T02:30:00Z');
    await repo.db.insert(schema.agentTurns).values([
      {
        pseudonym: user.pseudonym,
        model: 'm',
        outcome: 'ok',
        at: new Date('2026-10-24T02:30:00Z'),
      },
      {
        pseudonym: user.pseudonym,
        model: 'm',
        outcome: 'ok',
        at: new Date('2026-10-25T00:15:00Z'),
      },
      {
        pseudonym: user.pseudonym,
        model: 'm',
        outcome: 'ok',
        at: new Date('2026-10-25T01:15:00Z'),
      },
      { pseudonym: user.pseudonym, model: 'm', outcome: 'ok', at: end },
    ]);
    await repo.db.insert(schema.feedPolls).values([
      { at: new Date('2026-10-25T00:15:00Z'), ok: true },
      { at: new Date('2026-10-25T01:15:00Z'), ok: false },
    ]);
    await repo.db.insert(schema.notifications).values({
      userId: user.id,
      type: 'delayed',
      detectedAt: new Date('2026-10-25T01:00:10Z'),
      sentAt: new Date('2026-10-25T01:00:12Z'),
      feedTimestamp: Date.parse('2026-10-25T01:00:00Z') / 1000,
    });
    const { dashboard } = await import('../src/dashboard.ts');
    const data = await dashboard(repo, 1, false, end);
    expect(data.agent).toMatchObject({ turns: 3 });
    expect(data.feed).toMatchObject({ polls: 2, ok: 1, errors: 1 });
    expect(data.warnings).toMatchObject({
      latency_n: 1,
      p50_ms: 2000,
      feed_lag_n: 1,
      feed_lag_p50_s: 10,
    });
    expect(data.series.turns.map((x) => new Date(x.bucket as string).toISOString())).toContain(
      '2026-10-25T00:00:00.000Z',
    );
    expect(data.series.turns.map((x) => new Date(x.bucket as string).toISOString())).toContain(
      '2026-10-25T01:00:00.000Z',
    );
  }, 30000);
});
