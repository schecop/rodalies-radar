/**
 * Ask the real agent from the terminal, with the live feed state from Postgres (written by the
 * running server or `pnpm poll`). Uses a test user (telegram id -1): no Telegram message is sent.
 * Every question is a real paid model call (~$0.0005 with Haiku 5.5) and a trace in Langfuse.
 *
 * Run: pnpm ask "próximos trenes de Gavà a Sants"   (several questions: one per argument)
 */
import { deserializeSnapshot, type SerializedSnapshot } from '@rodalies-radar/core';
import { eq } from 'drizzle-orm';
import { Agent } from './agent/agent.ts';
import { AnthropicLLM } from './agent/anthropic.ts';
import { config, requireEnv } from './config.ts';
import { connect, runMigrations, schema } from './db/index.ts';
import { TimetableService } from './gtfs.ts';
import { Repo } from './repo.ts';
import { startTracing } from './tracing.ts';

const questions = process.argv.slice(2);
if (!questions.length) {
  console.error('usage: pnpm ask "question" ["follow-up" ...]');
  process.exit(1);
}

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
const fresh = row && Date.now() - row.fetchedAt.getTime() < 3 * 60_000;

const agent = new Agent({
  llm: new AnthropicLLM(requireEnv('ANTHROPIC_API_KEY')),
  repo,
  network: config.network,
  timetable: () => timetables.timetable,
  feed: () => ({
    snapshot,
    fetchedAt: row?.fetchedAt ?? null,
    downSince: fresh ? null : (row?.fetchedAt ?? new Date()),
  }),
  ...(process.env.AGENT_MODEL ? { config: { model: process.env.AGENT_MODEL } } : {}),
});
const user = await repo.testUser(-1, 'cli');

let total = 0;
for (const q of questions) {
  const a = await agent.ask({ user, text: q });
  total += a.costUsd;
  console.log(`\n> ${q}\n${a.html}`);
  console.log(
    `  [${a.outcome} · ${a.latencyMs} ms · tools ${a.tools.join(', ') || '-'} · in ${a.usage.inputTokens} (+${a.usage.cacheReadTokens} cached, ${a.usage.cacheWriteTokens} written) out ${a.usage.outputTokens} · $${a.costUsd.toFixed(5)} · trace ${a.traceId}]`,
  );
}
console.log(`\ntotal $${total.toFixed(5)}`);
await tracing.shutdown();
await close();
