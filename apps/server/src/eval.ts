/**
 * Runs the agent eval cases against a real model (paid: ~$0.0004 per case with Haiku 5.5) on the
 * live feed state, and prints pass/fail, latency p50/p95 and cost. Each case runs as a fresh test
 * user, so no history leaks between cases. Traces go to Langfuse tagged as test users.
 *
 * Run: pnpm eval            AGENT_MODEL=claude-sonnet-5-5 pnpm eval     EVAL_ONLY=vic-to-barcelona pnpm eval
 */
import { deserializeSnapshot, runTool, type SerializedSnapshot } from '@rodalies-radar/core';
import { eq } from 'drizzle-orm';
import { Agent } from './agent/agent.ts';
import { AnthropicLLM } from './agent/anthropic.ts';
import { config, requireEnv } from './config.ts';
import { connect, runMigrations, schema } from './db/index.ts';
import {
  CASES,
  caseClock,
  EVAL_INCIDENT_TEXT,
  expectedPatterns,
  expectInput,
  guessLanguage,
  type EvalCase,
} from './evals/cases.ts';
import { TimetableService } from './gtfs.ts';
import { Repo } from './repo.ts';
import { startTracing } from './tracing.ts';

const tracing = startTracing();
const { db, close } = connect();
await runMigrations(db);
const repo = new Repo(db);
const timetables = new TimetableService(config.dataDir + 'gtfs/', {
  network: config.network,
  log: () => {},
});
await timetables.start();
const [row] = await db.select().from(schema.feedState).where(eq(schema.feedState.id, 'latest'));
const snapshot = row ? deserializeSnapshot(row.snapshot as SerializedSnapshot) : null;

const model = process.env.AGENT_MODEL ?? 'claude-haiku-5-5';
const only = process.env.EVAL_ONLY?.split(',');
const cases = CASES.filter((c) => !only || only.includes(c.id));
const llm = new AnthropicLLM(requireEnv('ANTHROPIC_API_KEY'));

/** The feed a case sees: the recorded snapshot, with a synthetic incident, or down. */
function feedFor(c: EvalCase) {
  const fetchedAt = row?.fetchedAt ?? null;
  if (c.feed === 'down') {
    return { snapshot: null, fetchedAt, downSince: new Date(Date.now() - 10 * 60_000) };
  }
  if (c.feed === 'incident' && snapshot) {
    const alerts = new Map(snapshot.alerts);
    alerts.set('EVAL-INC', {
      id: 'EVAL-INC',
      version: EVAL_INCIDENT_TEXT,
      text: EVAL_INCIDENT_TEXT,
      lines: ['R2S'],
      routeIds: [],
      stopIds: [],
      taggedAllLines: false,
      start: Date.now() / 1000 - 600,
      end: null,
    });
    return { snapshot: { ...snapshot, alerts }, fetchedAt, downSince: null };
  }
  return { snapshot, fetchedAt, downSince: null };
}

/**
 * The patterns an `expectTimes` case requires: the same `departures` query the agent should make,
 * on the same timetable, feed and clock.
 */
function expected(c: EvalCase, view: ReturnType<typeof feedFor>, at: Date): RegExp[] {
  if (!c.expectTimes) return [];
  const { result, isError } = runTool('departures', expectInput(c.expectTimes.input, at), {
    timetable: timetables.timetable,
    network: config.network,
    snapshot: view.downSince ? null : view.snapshot,
    feedDownSince: view.downSince?.getTime() ?? null,
    now: at,
    myTrips: [],
  });
  if (isError) throw new Error(`eval ${c.id}: expectTimes query failed: ${JSON.stringify(result)}`);
  return expectedPatterns(result, c.expectTimes.take);
}

function check(
  c: EvalCase,
  html: string,
  tools: string[],
  days: string[] = [],
  expect: RegExp[] = [],
): string[] {
  const problems: string[] = [];
  const called = tools.map((t) => t.replace(/!$/, ''));
  for (const t of c.tools ?? []) if (!called.includes(t)) problems.push(`did not call ${t}`);
  if (c.mustUseTool && called.length === 0) problems.push('answered without a tool');
  if (c.maxToolCalls !== undefined && called.length > c.maxToolCalls)
    problems.push(`${called.length} tool calls > ${c.maxToolCalls}`);
  for (const r of expect) if (!r.test(html)) problems.push(`missing expected ${r}`);
  if (c.toolDay && (!days.length || days.some((d) => !d.endsWith(c.toolDay!)))) {
    problems.push(`asked for ${days.join(', ') || 'no day'}, not ${c.toolDay}`);
  }
  for (const r of c.matches ?? []) if (!r.test(html)) problems.push(`missing ${r}`);
  for (const r of c.notMatches ?? []) if (r.test(html)) problems.push(`has ${r}`);
  if (c.language && guessLanguage(html) !== c.language)
    problems.push(`language ${guessLanguage(html)} ≠ ${c.language}`);
  return problems;
}

const results: { id: string; ok: boolean; ms: number; usd: number }[] = [];
for (const c of cases) {
  const user = await repo.testUser(-100 - CASES.indexOf(c), `eval_${c.id}`);
  for (const t of await repo.listTrips(user.id)) await repo.deleteTrip(user.id, t.id);
  if (c.lineWatch) {
    await repo.addTrip(user.id, {
      kind: 'line',
      fromStationId: c.lineWatch[0],
      toStationId: c.lineWatch[1],
      line: 'R2S',
      weekdays: 127,
      windows: null,
    });
  }
  if (c.savedTrain) {
    const [h, m] = c.savedTrain.departure.split(':').map(Number);
    await repo.addTrip(user.id, {
      kind: 'train',
      fromStationId: c.savedTrain.from,
      toStationId: c.savedTrain.to,
      line: 'R2S',
      trainNumber: c.savedTrain.trainNumber,
      departureMin: h! * 60 + m!,
      weekdays: c.savedTrain.weekdays,
      windows: null,
    });
  }
  const view = feedFor(c);
  const at = c.at ? caseClock(c.at, new Date()) : new Date();
  const agent = new Agent({
    llm,
    repo,
    network: config.network,
    timetable: () => timetables.timetable,
    feed: () => view,
    config: { model, userDailyTurns: 1000 },
    ...(c.at ? { now: () => at } : {}),
  });
  for (const q of c.before ?? []) await agent.ask({ user, text: q });
  const a = await agent.ask({ user, text: c.question });
  let problems: string[];
  try {
    problems =
      a.outcome === 'ok'
        ? check(c, a.html, a.tools, a.days, expected(c, view, at))
        : [`outcome ${a.outcome}`];
  } catch (error) {
    problems = [String(error)]; // a broken expectation fails the case, not the run
  }
  results.push({ id: c.id, ok: problems.length === 0, ms: a.latencyMs, usd: a.costUsd });
  // Evals share the app's database: a test trip left behind would be watched live.
  for (const t of await repo.listTrips(user.id)) await repo.deleteTrip(user.id, t.id);
  console.log(
    `${problems.length ? '✗' : '✓'} ${c.id.padEnd(24)} ${String(a.latencyMs).padStart(5)} ms  tools ${a.tools.join(',') || '-'}${problems.length ? `\n    ${problems.join('; ')}\n    ${a.html.replace(/\n/g, '\n    ')}` : ''}`,
  );
}

const ms = results.map((r) => r.ms).sort((a, b) => a - b);
const pct = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
const usd = results.reduce((s, r) => s + r.usd, 0);
console.log(
  `\n${model}: ${results.filter((r) => r.ok).length}/${results.length} passed · p50 ${pct(0.5)} ms · p95 ${pct(0.95)} ms · $${usd.toFixed(4)}`,
);
await tracing.shutdown();
await close();
process.exit(results.every((r) => r.ok) ? 0 : 1);
