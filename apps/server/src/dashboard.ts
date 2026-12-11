import { sql } from 'drizzle-orm';
import type { Repo } from './repo.ts';

type Row = Record<string, unknown>;
const live = sql`('delayed','cancelled','restored','recovered','incident','incident_resolved','disrupted','disruption_over')`;
async function query(repo: Repo, q: ReturnType<typeof sql>): Promise<Row[]> {
  const result = (await repo.db.execute(q)) as unknown as Row[] | { rows: Row[] };
  return Array.isArray(result) ? result : result.rows;
}

/** Historical facts use a single half-open window; snapshots use the same end instant. */
export async function dashboard(repo: Repo, days: number, tests: boolean, end = new Date()) {
  const start = new Date(end.getTime() - days * 86_400_000);
  const startIso = start.toISOString();
  const endIso = end.toISOString();
  const real = tests ? sql`true` : sql`pseudonym not like 'test%'`;
  const realUser = tests ? sql`true` : sql`u.pseudonym not like 'test%'`;
  const active = sql`t.active and (t.on_date is null or t.on_date >= to_char(${endIso}::timestamptz at time zone 'Europe/Madrid', 'YYYY-MM-DD'))`;
  const window = (column: ReturnType<typeof sql>) =>
    sql`${column} >= ${startIso} and ${column} < ${endIso}`;
  const bucket = (column: ReturnType<typeof sql>) =>
    days === 1
      ? sql`date_trunc('hour', ${column})`
      : sql`date_trunc('day', ${column} at time zone 'Europe/Madrid') at time zone 'Europe/Madrid'`;
  const [users] = await query(
    repo,
    sql`select count(*) filter (where ${window(sql`created_at`)})::int as signups,
    count(*) filter (where ${window(sql`last_seen_at`)})::int as active,
    count(*) filter (where ${window(sql`created_at`)} and exists (select 1 from trips t where t.user_id=u.id and ${active}))::int as cohort_watching,
    count(*) filter (where exists (select 1 from trips t where t.user_id=u.id and ${active}))::int as watching
    from users u where ${realUser}`,
  );
  const watches = await query(
    repo,
    sql`select t.kind, count(*)::int as n from trips t join users u on u.id=t.user_id where ${realUser} and ${active} group by t.kind`,
  );
  const [recurrence] = await query(
    repo,
    sql`select count(*)::int as users, count(*) filter (where dates >= 2)::int as recurring from
    (select pseudonym, count(distinct (at at time zone 'Europe/Madrid')::date) as dates from agent_turns where ${window(sql`at`)} and ${real} group by pseudonym) x`,
  );
  const topics = await query(
    repo,
    sql`select case when intent in ('next_trains','departures') then 'horarios y salidas' when intent='plan_journey' then 'rutas y alternativas' when intent='line_status' then 'estado de la línea' when intent='my_trips' then 'mis trayectos' when intent='find_station' then 'estaciones' when intent is null or intent in ('','none','no_tool','chat') then 'sin herramienta' else 'otras' end as topic, count(*)::int as questions, count(distinct pseudonym)::int as users from questions where ${window(sql`at`)} and ${real} group by 1 order by 2 desc`,
  );
  const hours = await query(
    repo,
    sql`select case when extract(hour from at at time zone 'Europe/Madrid') < 6 then '00–05' when extract(hour from at at time zone 'Europe/Madrid') < 10 then '06–09' when extract(hour from at at time zone 'Europe/Madrid') < 16 then '10–15' when extract(hour from at at time zone 'Europe/Madrid') < 20 then '16–19' else '20–23' end as slot, count(*)::int as n from questions where ${window(sql`at`)} and ${real} group by 1 order by 1`,
  );
  const lines = await query(
    repo,
    sql`select line, count(*)::int as questions, count(distinct pseudonym)::int as users from questions where ${window(sql`at`)} and ${real} and line in ('R1','R2','R2N','R2S','R3','R4','R7','R8','R11','R12','R13','R14','R15','R16','R17','RG1','RL1','RL2','RL3','RL4','RT1','RT2') group by line having count(distinct pseudonym)>=3 order by questions desc`,
  );
  const [questionCoverage] = await query(
    repo,
    sql`select count(*)::int as total, count(*) filter (where line is not null)::int as with_line from questions where ${window(sql`at`)} and ${real}`,
  );
  const [agent] = await query(
    repo,
    sql`select count(*) filter (where outcome not like 'capped%')::int as turns, count(*) filter (where outcome in ('error','max_iterations'))::int as failed, count(latency_ms) filter (where outcome not like 'capped%' and latency_ms>=0)::int as latency_n, percentile_cont(.5) within group (order by latency_ms) filter (where outcome not like 'capped%' and latency_ms>=0)::float8 as p50_ms, percentile_cont(.95) within group (order by latency_ms) filter (where outcome not like 'capped%' and latency_ms>=0)::float8 as p95_ms, sum(cost_usd)::float8 as cost_usd from agent_turns where ${window(sql`at`)} and ${real}`,
  );
  const outcomes = await query(
    repo,
    sql`select outcome, count(*)::int as n from agent_turns where ${window(sql`at`)} and ${real} group by outcome`,
  );
  const tools = await query(
    repo,
    sql`select rtrim(t,'!') as tool, count(*)::int as total, count(*) filter (where right(t,1)='!')::int as failed from agent_turns, jsonb_array_elements_text(tools) t where ${window(sql`at`)} and ${real} group by 1`,
  );
  const [warnings] = await query(
    repo,
    sql`select count(*)::int as sent, count(distinct n.user_id)::int as recipients,
    count(*) filter (where n.type in ${live} and n.sent_at>=n.detected_at)::int as latency_n,
    percentile_cont(.5) within group (order by extract(epoch from n.sent_at-n.detected_at)*1000) filter (where n.type in ${live} and n.sent_at>=n.detected_at)::float8 as p50_ms,
    percentile_cont(.95) within group (order by extract(epoch from n.sent_at-n.detected_at)*1000) filter (where n.type in ${live} and n.sent_at>=n.detected_at)::float8 as p95_ms,
    count(*) filter (where n.type in ${live} and n.feed_timestamp is not null and extract(epoch from n.detected_at)>=n.feed_timestamp)::int as feed_lag_n,
    percentile_cont(.5) within group (order by extract(epoch from n.detected_at)-n.feed_timestamp) filter (where n.type in ${live} and n.feed_timestamp is not null and extract(epoch from n.detected_at)>=n.feed_timestamp)::float8 as feed_lag_p50_s
    from notifications n join users u on u.id=n.user_id where ${window(sql`n.sent_at`)} and ${realUser}`,
  );
  const warningTypes = await query(
    repo,
    sql`select n.type, count(*)::int as n from notifications n join users u on u.id=n.user_id where ${window(sql`n.sent_at`)} and ${realUser} group by n.type`,
  );
  const [feed] = await query(
    repo,
    sql`select count(*)::int as polls, count(*) filter (where ok)::int as ok, count(*) filter (where not ok)::int as errors, percentile_cont(.5) within group (order by fetch_ms)::float8 as fetch_p50_ms, percentile_cont(.5) within group (order by feed_age_sec)::float8 as feed_age_p50_s, percentile_cont(.95) within group (order by feed_age_sec)::float8 as feed_age_p95_s, max(at) filter (where ok) as last_ok_at from feed_polls where ${window(sql`at`)}`,
  );
  const turnsSeries = await query(
    repo,
    sql`select ${bucket(sql`at`)} as bucket, count(*)::int as turns, count(distinct pseudonym)::int as users, count(*) filter (where outcome in ('error','max_iterations'))::int as failed, count(latency_ms) filter (where outcome not like 'capped%' and latency_ms>=0)::int as latency_n, percentile_cont(.95) within group (order by latency_ms) filter (where outcome not like 'capped%' and latency_ms>=0)::float8 as p95_ms from agent_turns where ${window(sql`at`)} and ${real} group by 1 order by 1`,
  );
  const warningSeries = await query(
    repo,
    sql`select ${bucket(sql`n.sent_at`)} as bucket, count(*)::int as sent, count(*) filter (where n.type in ${live} and n.sent_at>=n.detected_at)::int as latency_n, percentile_cont(.95) within group (order by extract(epoch from n.sent_at-n.detected_at)*1000) filter (where n.type in ${live} and n.sent_at>=n.detected_at)::float8 as p95_ms from notifications n join users u on u.id=n.user_id where ${window(sql`n.sent_at`)} and ${realUser} group by 1 order by 1`,
  );
  const feedSeries = await query(
    repo,
    sql`select ${bucket(sql`at`)} as bucket, count(*) filter (where ok)::int as ok, count(*) filter (where not ok)::int as errors from feed_polls where ${window(sql`at`)} group by 1 order by 1`,
  );
  return {
    start: start.toISOString(),
    end: end.toISOString(),
    days,
    timezone: 'Europe/Madrid',
    users: { ...users, watches, recurrence, topics, hours, lines, questionCoverage },
    agent: { ...agent, outcomes, tools },
    warnings: { ...warnings, types: warningTypes },
    feed,
    series: { turns: turnsSeries, warnings: warningSeries, feed: feedSeries },
  };
}

export async function reviewTurns(repo: Repo, days: number, tests: boolean, sample: boolean) {
  const start = new Date(Date.now() - days * 86_400_000);
  if (sample && !process.env.LANGFUSE_PROJECT_ID) return { items: [] };
  const real = tests ? sql`true` : sql`pseudonym not like 'test%'`;
  const condition = sample
    ? sql`outcome = 'ok' and trace_id ~ '^[a-zA-Z0-9-]+$'`
    : sql`outcome in ('error','max_iterations')`;
  const items = await query(
    repo,
    sql`select at, outcome, tools, latency_ms, trace_id from agent_turns where at >= ${start.toISOString()} and at < now() and ${real} and ${condition} order by at desc limit ${sample ? 5 : 20}`,
  );
  const base = (process.env.LANGFUSE_BASE_URL ?? 'https://cloud.langfuse.com').replace(/\/$/, '');
  const project = process.env.LANGFUSE_PROJECT_ID;
  return {
    items: items.map((item) => ({
      at: item.at,
      outcome: item.outcome,
      tools: Array.isArray(item.tools)
        ? item.tools
            .slice(0, 10)
            .map((tool: unknown) =>
              [
                'next_trains',
                'departures',
                'plan_journey',
                'line_status',
                'my_trips',
                'find_station',
              ].includes(String(tool).replace(/!$/, ''))
                ? String(tool)
                : 'other',
            )
        : [],
      latency_ms: item.latency_ms,
      traceUrl:
        project && typeof item.trace_id === 'string' && /^[a-zA-Z0-9-]+$/.test(item.trace_id)
          ? `${base}/project/${encodeURIComponent(project)}/traces/${item.trace_id}`
          : null,
    })),
  };
}
