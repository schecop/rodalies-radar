/**
 * The whole server in one process: timetable (nightly refresh), feed poller (30 s), watcher
 * (cards and warnings), Telegram bot (long polling), chat agent, and an HTTP API for /health and
 * the dashboard.
 *
 * Run: pnpm start   ·   QUIET=1 sends every message without sound (night testing).
 */
import {
  formatMadridTime,
  type ScheduleChange,
  type Snapshot,
  type Timetable,
} from '@rodalies-radar/core';
import { trace } from '@opentelemetry/api';
import { Agent } from './agent/agent.ts';
import { AnthropicLLM } from './agent/anthropic.ts';
import { createBot, BOT_COMMANDS } from './bot/bot.ts';
import { config, requireEnv } from './config.ts';
import { connect, runMigrations } from './db/index.ts';
import { TimetableService } from './gtfs.ts';
import { feedSourceOverride } from './feed-source.ts';
import { createHttp } from './http.ts';
import { Poller } from './poller.ts';
import { Repo } from './repo.ts';
import { notifyScheduleChanges, queueScheduleChanges } from './schedule-notices.ts';
import { startTracing } from './tracing.ts';
import { Watcher, type FeedView, type Sender } from './watcher.ts';

const log = (message: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg: message, ...extra }));

const QUIET = process.env.QUIET === '1';
/** Treat the feed as unavailable when the last good poll is older than this. */
const STALE_MS = 3 * 60_000;

const tracing = startTracing();
log('starting', { network: config.network.id, quiet: QUIET, tracing: tracing.enabled });

const { db, close } = connect();
await runMigrations(db);
const repo = new Repo(db);

let ready = false;
const pendingChanges: [ScheduleChange[], Timetable, Date][] = [];
let flushingChanges = false;
async function flushChanges(): Promise<void> {
  if (flushingChanges) return;
  flushingChanges = true;
  for (let next = pendingChanges.shift(); next; next = pendingChanges.shift()) {
    const [changes, timetable, readAt] = next;
    watcher.timetableChanged();
    try {
      const sent = await notifyScheduleChanges(changes, timetable, {
        repo,
        sender,
        quiet: QUIET,
        log,
        readAt,
      });
      log('schedule changes', { changes: changes.length, notified: sent });
    } catch (error) {
      log('schedule change notices failed', { error: String(error) });
      pendingChanges.unshift(next);
      break;
    }
  }
  flushingChanges = false;
}

const timetables: TimetableService = new TimetableService(config.dataDir + 'gtfs/', {
  network: config.network,
  log: (m) => log(`timetable: ${m}`),
  onBeforeCommit: (changes, timetable, readAt) =>
    queueScheduleChanges(changes, timetable, repo, readAt),
  // start() may refresh (file a day old) before the watcher and the bot exist: queue until ready.
  onChanges: (changes, timetable): void => {
    pendingChanges.push([changes, timetable, timetables.fetchedAt]);
    if (ready) void flushChanges();
  },
});
await timetables.start();
timetables.scheduleDaily();
log('timetable ready', {
  schedules: timetables.timetable.schedules.size,
  until: timetables.timetable.lastServiceDate,
});

/** What the watcher and the agent see: never a stale snapshot presented as current. */
let alertsUnknownSince: Date | null = null;

function feedView(now = new Date()): FeedView {
  const snapshot: Snapshot | null = poller.current;
  const fetchedAt = poller.lastOkAt;
  const feedAt = snapshot?.feedTimestamp ? new Date(snapshot.feedTimestamp * 1000) : null;
  const alertsAt = snapshot?.alertsTimestamp ? new Date(snapshot.alertsTimestamp * 1000) : null;
  const downSince =
    poller.downSince ??
    alertsUnknownSince ??
    (fetchedAt && now.getTime() - fetchedAt.getTime() > STALE_MS ? fetchedAt : null) ??
    (feedAt && now.getTime() - feedAt.getTime() > STALE_MS ? feedAt : null) ??
    (alertsAt && now.getTime() - alertsAt.getTime() > STALE_MS ? alertsAt : null) ??
    (snapshot ? null : now);
  return { snapshot, fetchedAt, downSince };
}

// ── Telegram ────────────────────────────────────────────────────────────────────────────────
const llm = new AnthropicLLM(requireEnv('ANTHROPIC_API_KEY'));
const agent = new Agent({
  llm,
  repo,
  network: config.network,
  timetable: () => timetables.timetable,
  feed: () => feedView(),
  config: {
    ...(process.env.AGENT_MODEL ? { model: process.env.AGENT_MODEL } : {}),
    ...(process.env.AGENT_DAILY_USD ? { globalDailyUsd: Number(process.env.AGENT_DAILY_USD) } : {}),
  },
  log,
});

const bot = createBot({
  token: requireEnv('TELEGRAM_BOT_TOKEN'),
  repo,
  network: config.network,
  timetable: () => timetables.timetable,
  feed: () => feedView(),
  quiet: QUIET,
  ask: async (input) => {
    const a = await agent.ask(input);
    log('agent turn', {
      pseudonym: input.user.pseudonym,
      outcome: a.outcome,
      tools: a.tools,
      ms: a.latencyMs,
      usd: Number(a.costUsd.toFixed(6)),
    });
    return a.html;
  },
  log,
});

const html = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };
const sender: Sender = {
  send: async (chatId, text, { silent }) =>
    (await bot.api.sendMessage(chatId, text, { ...html, disable_notification: silent })).message_id,
  edit: async (chatId, messageId, text) => {
    try {
      await bot.api.editMessageText(chatId, messageId, text, html);
    } catch (error) {
      // "message is not modified" is fine; anything else (deleted card) → send a new one.
      if (!String(error).includes('message is not modified')) throw error;
    }
  },
  pin: async (chatId, messageId) => {
    await bot.api.pinChatMessage(chatId, messageId, { disable_notification: true });
  },
  unpin: async (chatId, messageId) => {
    await bot.api.unpinChatMessage(chatId, messageId);
  },
};

const tracer = trace.getTracer('rodalies-radar.warnings');
const watcher: Watcher = new Watcher({
  repo,
  timetable: () => timetables.timetable,
  timetableFetchedAt: () => timetables.fetchedAt,
  network: config.network,
  sender,
  quiet: QUIET,
  log,
  // One trace per warning, spanning detection → delivery: the product's latency metric.
  onNotified: ({ pseudonym, type, detectedAt, sentAt, line }) => {
    const span = tracer.startSpan('warning', { startTime: detectedAt });
    span.setAttributes({
      'langfuse.trace.name': `warning.${type}`,
      'langfuse.user.id': pseudonym,
      'langfuse.trace.tags': ['warning', type, line],
      'langfuse.trace.metadata.line': line,
      'warning.latency_ms': sentAt.getTime() - detectedAt.getTime(),
    });
    span.end(sentAt);
  },
});

// feedView() reads it; it is only called once polling and the bot have started.
const demoSource = feedSourceOverride();
const poller: Poller = new Poller(db, {
  network: config.network,
  ...(demoSource
    ? { source: () => demoSource({ timetable: timetables.timetable, network: config.network }) }
    : {}),
  networkStops: new Set(timetables.timetable.stations.keys()),
  onPoll: async ({ snapshot, detectedAt, events, feedAgeSec, fetchMs }) => {
    if (pendingChanges.length) void flushChanges();
    if (events.length) log('poll', { events: events.length, feedAgeSec, fetchMs });
    if (snapshot.alertsTimestamp === null) alertsUnknownSince ??= detectedAt;
    else alertsUnknownSince = null;
    const r = await watcher.tick(
      {
        snapshot,
        fetchedAt: detectedAt,
        downSince:
          alertsUnknownSince ??
          (feedAgeSec !== null && feedAgeSec > STALE_MS / 1000 && snapshot.feedTimestamp
            ? new Date(snapshot.feedTimestamp * 1000)
            : snapshot.alertsTimestamp &&
                detectedAt.getTime() - snapshot.alertsTimestamp * 1000 > STALE_MS
              ? new Date(snapshot.alertsTimestamp * 1000)
              : null),
      },
      detectedAt,
      detectedAt,
    );
    if (r.cards || r.notifications) log('watch', r);
  },
  onUnavailable: async (error, since) => {
    log('feed unavailable', { since: formatMadridTime(since.getTime()), error: error.message });
    await watcher.tick(feedView(), new Date());
  },
});
await poller.restore();
if (poller.current && poller.current.alertsTimestamp == null)
  alertsUnknownSince = poller.lastOkAt ?? new Date();
log('feed state restored', { from: poller.lastOkAt });
poller.start();

await bot.api.setMyCommands(BOT_COMMANDS);
log('bot commands set');
ready = true;
void flushChanges();
void bot.start({
  drop_pending_updates: false,
  onStart: (me) => log('bot started', { username: me.username }),
});

// ── HTTP: /health and the dashboard API ────────────────────────────────────────────────────
const http = await createHttp({
  repo,
  feedbackToken: process.env.FEEDBACK_ADMIN_TOKEN ?? '',
  health: () => {
    const f = feedView();
    return {
      ok: !f.downSince,
      feed: {
        lastOkAt: poller.lastOkAt,
        downSince: f.downSince,
        feedTimestamp: poller.current?.feedTimestamp ?? null,
      },
      timetable: {
        fetchedAt: timetables.fetchedAt,
        until: timetables.timetable.lastServiceDate,
        lastError: timetables.lastError,
      },
      tracing: tracing.enabled,
      quiet: QUIET,
    };
  },
});
const port = Number(process.env.PORT ?? 3000);
await http.listen({ port, host: '0.0.0.0' });
log('http listening', { port });

async function shutdown(signal: string) {
  log('shutting down', { signal });
  poller.stop();
  timetables.stop();
  await bot.stop();
  await http.close();
  await tracing.shutdown();
  await close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
