/**
 * Postgres schema (Drizzle). Personal data is kept to the minimum: a Telegram id to reply to,
 * the trips the user saved, and what was sent. `/borrar` deletes the user row and everything
 * cascades. Traces and analytics use `pseudonym`, never the Telegram id or a name.
 *
 * The static timetable is not here: it is rebuilt in memory from Renfe's zip once a day (~3 s),
 * which is faster to query and has nothing to migrate.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  telegramId: bigint('telegram_id', { mode: 'number' }).notNull().unique(),
  /** Random id used in traces, logs and the dashboard. Never derived from the Telegram id. */
  pseudonym: text('pseudonym')
    .notNull()
    .unique()
    .default(sql`'u_' || substr(md5(random()::text), 1, 10)`),
  /** Everything is free at launch; the field exists so plans need no redesign later. */
  plan: text('plan').notNull().default('free'),
  language: text('language').notNull().default('es'),
  /** Delay thresholds etc.; null = DEFAULT_WARNING_POLICY. */
  policy: jsonb('policy'),
  /** Where the user is in a multi-step dialog (trip setup), or null. */
  dialog: jsonb('dialog'),
  feedbackDraft: jsonb('feedback_draft').$type<{ messageId: number; text: string }>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
});

export const feedback = pgTable(
  'feedback',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: integer('message_id').notNull(),
    text: text('text').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.messageId] }),
    index('feedback_at_idx').on(t.createdAt),
  ],
);

export const trips = pgTable(
  'trips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /**
     * 'train': one usual train (live card + delay warnings). 'line': a section of a line the user
     * rides at varying times, in both directions (incidents, disruption, feed outages).
     */
    kind: text('kind').$type<'train' | 'line'>().notNull().default('train'),
    fromStationId: text('from_station_id').notNull(),
    toStationId: text('to_station_id').notNull(),
    /**
     * The usual train: line + number + departure time, not a schedule id, so it survives
     * schedule variants (ADR-0001). If that number does not run on a day, the nearest
     * departure on the same section is watched instead, and the card says so.
     */
    line: text('line').notNull(),
    trainNumber: text('train_number'),
    /** Usual departure from the origin, minutes after local midnight (07:50 → 470). */
    departureMin: smallint('departure_min'),
    /** Line watches only: when the user travels, minutes after midnight. Null = all day. */
    windows: jsonb('windows').$type<{ start: number; end: number }[]>(),
    /** Bitmask, Monday = 1 … Sunday = 64. Weekdays = 31. A one-off trip: its date's weekday. */
    weekdays: smallint('weekdays').notNull().default(31),
    /**
     * A one-off trip (ADR-0006): watched only on this Madrid service date, "YYYY-MM-DD", and
     * deleted once it has passed. Null = every week on `weekdays`.
     */
    onDate: text('on_date'),
    /** Start watching this many minutes before departure. */
    watchBeforeMin: smallint('watch_before_min').notNull().default(60),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('trips_user_idx').on(t.userId)],
);

/** One row per trip per day it is watched: what was notified, and the live card's message. */
export const watches = pgTable(
  'watches',
  {
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    serviceDate: text('service_date').notNull(),
    /** The timetabled train being watched (may change if the user picks another). */
    watchedTripId: text('watched_trip_id'),
    state: jsonb('state').notNull(),
    cardMessageId: bigint('card_message_id', { mode: 'number' }),
    /** The card is pinned in the chat; unpinned once the watch is over. */
    pinned: boolean('pinned').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tripId, t.serviceDate] })],
);

/** Observations of a watched train passing the user's origin, retained if a one-off trip expires. */
export const watchedDepartures = pgTable(
  'watched_departures',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    watchedTripId: text('watched_trip_id').notNull(),
    serviceDate: text('service_date').notNull(),
    fromStationId: text('from_station_id').notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    scheduledDeparture: timestamp('scheduled_departure', { withTimezone: true }).notNull(),
    delaySec: integer('delay_sec'),
  },
  (t) => [primaryKey({ columns: [t.userId, t.watchedTripId, t.serviceDate, t.fromStationId] })],
);

/** Timetable changes awaiting the next independent daily download. */
export const pendingScheduleNotices = pgTable(
  'pending_schedule_notices',
  {
    tripId: uuid('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    changeKey: text('change_key').notNull(),
    payload: jsonb('payload').notNull().$type<{
      line: string;
      trainNumber: string;
      fromStationId: string;
      toStationId: string;
      departureMin: number;
      dates: string[];
      afterId: string | null;
      effect: { kind: 'no_longer_serves' } | { kind: 'time_changed'; departureShiftSec: number };
    }>(),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.tripId, t.changeKey] })],
);

/** The last good feed snapshot, so a restart never re-sends warnings. Single row. */
export const feedState = pgTable('feed_state', {
  id: text('id').primaryKey().default('latest'),
  snapshot: jsonb('snapshot').notNull(),
  feedTimestamp: bigint('feed_timestamp', { mode: 'number' }),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
});

/** Poller metrics (not traced in Langfuse: 2,880 polls a day would burn the free quota). */
export const feedPolls = pgTable(
  'feed_polls',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    ok: boolean('ok').notNull(),
    fetchMs: integer('fetch_ms'),
    feedAgeSec: integer('feed_age_sec'),
    trains: integer('trains'),
    alerts: integer('alerts'),
    events: integer('events'),
    error: text('error'),
  },
  (t) => [index('feed_polls_at_idx').on(t.at)],
);

/** Every notification sent: the dashboard's incident → warning latency comes from here. */
export const notifications = pgTable(
  'notifications',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tripId: uuid('trip_id').references(() => trips.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    alertId: text('alert_id'),
    trainNumber: text('train_number'),
    /** When the poller first saw the change in Renfe's feed. */
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull(),
    /** Renfe's own timestamp for the feed that carried it (seconds), if known. */
    feedTimestamp: bigint('feed_timestamp', { mode: 'number' }),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('notifications_sent_idx').on(t.sentAt)],
);

/**
 * What users ask, pseudonymised: line, station and hour only (product research and, later,
 * learned routes with consent). No message text.
 */
export const questions = pgTable(
  'questions',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    pseudonym: text('pseudonym').notNull(),
    intent: text('intent').notNull(),
    line: text('line'),
    fromStationId: text('from_station_id'),
    toStationId: text('to_station_id'),
    hour: smallint('hour'),
    weekday: smallint('weekday'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('questions_at_idx').on(t.at)],
);

/**
 * One row per agent turn: the cost ledger (daily spend cap), latency and outcome for the
 * dashboard. No message text here: questions and answers live only in the traces (pseudonymous).
 */
export const agentTurns = pgTable(
  'agent_turns',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    pseudonym: text('pseudonym').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    model: text('model').notNull(),
    /** ok | max_iterations | refusal | error | capped_user | capped_global */
    outcome: text('outcome').notNull(),
    llmCalls: smallint('llm_calls').notNull().default(0),
    /** Tool names in call order, with "!" appended when the tool returned an error. */
    tools: jsonb('tools').$type<string[]>().notNull().default([]),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    latencyMs: integer('latency_ms'),
    traceId: text('trace_id'),
    error: text('error'),
  },
  (t) => [index('agent_turns_at_idx').on(t.at)],
);
