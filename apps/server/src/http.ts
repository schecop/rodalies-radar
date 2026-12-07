/**
 * HTTP API: /health (feed freshness, timetable date) and /api/stats for the dashboard. All
 * stats are aggregates. The operator's feedback inbox has its own authenticated endpoint.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Repo } from './repo.ts';
import { dashboard, reviewTurns } from './dashboard.ts';

export interface HttpDeps {
  repo: Repo;
  feedbackToken?: string;
  health: () => { ok: boolean } & Record<string, unknown>;
}

export async function createHttp(deps: HttpDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const hash = (value: string) => createHash('sha256').update(value).digest();
  const feedbackAuth = deps.feedbackToken ? hash(`Bearer ${deps.feedbackToken}`) : null;

  app.get('/health', async (_req, reply) => {
    const h = deps.health();
    return reply.code(h.ok ? 200 : 503).send(h);
  });

  app.get<{ Querystring: { days?: string; tests?: string } }>('/api/stats', async (req) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days ?? 7) || 7));
    return stats(deps.repo, days, req.query.tests === '1');
  });

  app.get<{ Querystring: { days?: string; tests?: string } }>(
    '/api/dashboard',
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const days = Number(req.query.days ?? 7);
      if (![1, 7, 30].includes(days)) return reply.code(400).send({ error: 'Invalid period' });
      return dashboard(deps.repo, days, req.query.tests === '1');
    },
  );

  app.get<{ Querystring: { days?: string; tests?: string; sample?: string } }>(
    '/api/review',
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!feedbackAuth) return reply.code(503).send({ error: 'Review is disabled' });
      if (!timingSafeEqual(feedbackAuth, hash(req.headers.authorization ?? ''))) {
        return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'Unauthorized' });
      }
      const days = Number(req.query.days ?? 7);
      if (![1, 7, 30].includes(days)) return reply.code(400).send({ error: 'Invalid period' });
      return reviewTurns(deps.repo, days, req.query.tests === '1', req.query.sample === '1');
    },
  );

  app.get<{ Querystring: { page?: string } }>('/api/feedback', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!feedbackAuth) return reply.code(503).send({ error: 'Feedback inbox is disabled' });
    if (!timingSafeEqual(feedbackAuth, hash(req.headers.authorization ?? ''))) {
      return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'Unauthorized' });
    }
    const page = Number(req.query.page ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) {
      return reply.code(400).send({ error: 'Invalid page' });
    }
    const pageSize = 25;
    const items = await deps.repo.listFeedback((page - 1) * pageSize, pageSize + 1);
    return { items: items.slice(0, pageSize), hasMore: items.length > pageSize };
  });

  return app;
}

type Row = Record<string, unknown>;

export async function stats(repo: Repo, days: number, includeTests = false) {
  const db = repo.db;
  // Test users (terminal checks, evals) have a "test_" pseudonym; hidden unless asked for.
  const real = includeTests ? sql`true` : sql`pseudonym not like 'test%'`;
  const since = sql`now() - make_interval(days => ${days})`;
  const rows = async (q: ReturnType<typeof sql>) => {
    const r = (await db.execute(q)) as unknown as Row[] | { rows: Row[] };
    return Array.isArray(r) ? r : r.rows;
  };

  const [users] = await rows(sql`
    select (select count(*)::int from users where ${real}) as users,
           (select count(distinct user_id)::int from trips) as with_trip,
           (select count(*)::int from users where last_seen_at > ${since} and ${real}) as active`);

  const [agent] = await rows(sql`
    select count(*)::int as turns,
           coalesce(sum(cost_usd), 0)::float8 as cost_usd,
           percentile_cont(0.5) within group (order by latency_ms)::int as p50_ms,
           percentile_cont(0.95) within group (order by latency_ms)::int as p95_ms,
           count(*) filter (where outcome <> 'ok')::int as failed
    from agent_turns where at > ${since} and outcome not like 'capped%' and ${real}`);

  const outcomes = await rows(sql`
    select outcome, count(*)::int as n from agent_turns where at > ${since} and ${real}
    group by outcome order by n desc`);

  const tools = await rows(sql`
    select t as tool, count(*)::int as n from agent_turns, jsonb_array_elements_text(tools) t
    where at > ${since} and ${real} group by t order by n desc`);

  const intents = await rows(sql`
    select intent, count(*)::int as n from questions where at > ${since} and ${real}
    group by intent order by n desc`);

  const perDay = await rows(sql`
    select to_char(date_trunc('day', at at time zone 'Europe/Madrid'), 'YYYY-MM-DD') as day,
           count(*)::int as turns, coalesce(sum(cost_usd), 0)::float8 as cost_usd
    from agent_turns where at > ${since} and ${real} group by 1 order by 1`);

  const [warnings] = await rows(sql`
    select count(*)::int as sent,
           percentile_cont(0.5) within group (order by extract(epoch from sent_at - detected_at) * 1000)::int as p50_ms,
           percentile_cont(0.95) within group (order by extract(epoch from sent_at - detected_at) * 1000)::int as p95_ms,
           percentile_cont(0.5) within group (order by extract(epoch from detected_at) - feed_timestamp)::int as feed_lag_p50_s
    from notifications where sent_at > ${since}`);

  const warningTypes = await rows(sql`
    select type, count(*)::int as n from notifications where sent_at > ${since}
    group by type order by n desc`);

  const [feed] = await rows(sql`
    select count(*)::int as polls,
           count(*) filter (where ok)::int as ok,
           percentile_cont(0.5) within group (order by fetch_ms)::int as fetch_p50_ms,
           percentile_cont(0.5) within group (order by feed_age_sec)::int as feed_age_p50_s,
           max(at) filter (where ok) as last_ok_at
    from feed_polls where at > ${since}`);

  return {
    days,
    generatedAt: new Date().toISOString(),
    users,
    agent: { ...agent, outcomes, tools, intents, perDay },
    warnings: { ...warnings, types: warningTypes },
    feed,
  };
}
