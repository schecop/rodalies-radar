/**
 * Data access for the bot. Keeps personal data minimal: a Telegram id to reply to, trips, and a
 * random pseudonym for traces. `deleteUser` removes everything (cascades to trips, watches and
 * notifications).
 */
import { and, desc, eq, gte, isNotNull, lt, sql } from 'drizzle-orm';
import { schema, type Db } from './db/index.ts';

export type User = typeof schema.users.$inferSelect;
export type Trip = typeof schema.trips.$inferSelect;
export type NewTrip = Omit<typeof schema.trips.$inferInsert, 'id' | 'userId' | 'createdAt'>;
/** A saved usual train. */
export type TrainTrip = Trip & { kind: 'train'; trainNumber: string; departureMin: number };
/** A saved line watch: a section, both directions, at varying times. */
export type LineWatch = Trip & { kind: 'line' };
export const isTrainTrip = (t: Trip): t is TrainTrip =>
  t.kind === 'train' && t.trainNumber !== null && t.departureMin !== null;
export const isLineWatch = (t: Trip): t is LineWatch => t.kind === 'line';
type Owner = { telegramId: number; pseudonym: string };

/** What the user already said, carried through the steps ("de Gavà a Sants a las 8 L-V"). */
export interface TripDraft {
  toQuery?: string;
  /** Watch the section at any time (a line watch), not one train. */
  mode?: 'line' | 'train';
  /** Line watch: the lines to follow when several serve the section ("la R7" of R4/R7). */
  lines?: string[];
  /** A line named in the message ("la R7"): offered first, but the others on the section are asked too. */
  namedLines?: string[];
  /** Line watch windows; null = all day. */
  windows?: { start: number; end: number }[] | null;
  minutes?: number;
  weekdays?: number;
  /** A one-off trip ("hoy", "el 12"): this date only, "YYYY-MM-DD"; `weekdays` is its weekday. */
  onDate?: string;
  /** Editing the time of this saved trip: the new train replaces it. */
  replaceTripId?: string;
}

export interface PickedTrain {
  line: string;
  trainNumber: string;
  departureMin: number;
}

/** Multi-step dialog state, stored on the user row. */
export type Dialog =
  | ({ kind: 'trip'; step: 'from' } & TripDraft)
  | ({ kind: 'trip'; step: 'to'; fromId: string } & TripDraft)
  | ({
      kind: 'trip';
      step: 'time';
      fromId: string;
      toId: string;
      /** The trains last offered as buttons, so "el segundo" or "el de las 19:29" can pick one. */
      shown?: PickedTrain[];
    } & TripDraft)
  | ({
      kind: 'trip';
      step: 'weekdays';
      fromId: string;
      toId: string;
      line: string;
      trainNumber: string;
      departureMin: number;
      /** Days ticked so far with the L M X J V S D buttons. */
      selected?: number;
    } & TripDraft)
  /** Train or line watch? Asked when the user did not say. */
  | ({ kind: 'trip'; step: 'mode'; fromId: string; toId: string } & TripDraft)
  /** Line watch: several lines serve the section; which ones? */
  | ({ kind: 'trip'; step: 'lines'; fromId: string; toId: string } & TripDraft)
  /** Line watch: when do they travel? */
  | ({ kind: 'trip'; step: 'window'; fromId: string; toId: string } & TripDraft)
  /** Line watch: which days? */
  | ({
      kind: 'trip';
      step: 'lineDays';
      fromId: string;
      toId: string;
      windows: { start: number; end: number }[] | null;
      selected?: number;
    } & TripDraft)
  /** Changing the days of a saved trip. */
  | { kind: 'days'; tripId: string; selected: number }
  /** Just saved a trip: for a while, "lunes a miércoles" or "mejor a las 8" edits it. */
  | { kind: 'saved'; tripId: string; at: number }
  /**
   * Human in the loop: every write to a user's data is shown first and done only on "sí".
   * `id` ties the buttons to this proposal, so a stale "Sí" from an older message does nothing.
   */
  | { kind: 'confirm'; id: string; action: PendingAction };

/** A change to the user's data, waiting for their "sí". */
export type PendingAction =
  | {
      op: 'saveTrains';
      fromId: string;
      toId: string;
      items: (PickedTrain & { weekdays: number; onDate?: string })[];
      replaceTripId?: string;
    }
  | {
      op: 'saveLine';
      fromId: string;
      toId: string;
      windows: { start: number; end: number }[] | null;
      weekdays: number;
      /** A one-off watch: this date only. */
      onDate?: string;
      /** The lines followed; missing = every line serving the section. */
      lines?: string[];
    }
  | { op: 'setWindows'; tripId: string; windows: { start: number; end: number }[] | null }
  /** New days: weekly (`onDate` missing or null clears a date) or one date. */
  | { op: 'setDays'; tripId: string; weekdays: number; onDate?: string | null }
  | { op: 'deleteTrip'; tripId: string };

export class Repo {
  constructor(readonly db: Db) {}

  /** Finds or creates the user for a Telegram id, and marks them as seen. */
  async touchUser(telegramId: number, language?: string): Promise<{ user: User; isNew: boolean }> {
    const [existing] = await this.db
      .update(schema.users)
      .set({ lastSeenAt: new Date() })
      .where(eq(schema.users.telegramId, telegramId))
      .returning();
    if (existing) return { user: existing, isNew: false };
    const [user] = await this.db
      .insert(schema.users)
      .values({ telegramId, language: language?.startsWith('ca') ? 'ca' : 'es' })
      .onConflictDoUpdate({ target: schema.users.telegramId, set: { lastSeenAt: new Date() } })
      .returning();
    return { user: user!, isNew: true };
  }

  async setDialog(userId: string, dialog: Dialog | null): Promise<void> {
    await this.db.update(schema.users).set({ dialog }).where(eq(schema.users.id, userId));
  }

  async deleteUser(userId: string): Promise<void> {
    await this.db.delete(schema.users).where(eq(schema.users.id, userId));
  }

  async setFeedbackDraft(userId: string, draft: NonNullable<User['feedbackDraft']>): Promise<void> {
    await this.db
      .update(schema.users)
      .set({ feedbackDraft: draft })
      .where(eq(schema.users.id, userId));
  }

  async resolveFeedbackDraft(
    telegramId: number,
    messageId: number,
    send: boolean,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const { users, feedback } = schema;
      // Lock the draft until it is consumed, so simultaneous taps can only resolve it once.
      const [user] = await tx
        .select({ id: users.id, draft: users.feedbackDraft })
        .from(users)
        .where(eq(users.telegramId, telegramId))
        .for('update');
      if (user?.draft?.messageId !== messageId) return false;
      if (send) {
        await tx
          .insert(feedback)
          .values({ userId: user.id, ...user.draft })
          .onConflictDoNothing();
      }
      await tx.update(users).set({ feedbackDraft: null }).where(eq(users.id, user.id));
      return true;
    });
  }

  async listFeedback(offset: number, limit: number) {
    const { feedback } = schema;
    return this.db
      .select({ text: feedback.text, at: feedback.createdAt })
      .from(feedback)
      .orderBy(desc(feedback.createdAt), desc(feedback.userId), desc(feedback.messageId))
      .limit(limit)
      .offset(offset);
  }

  async addTrip(userId: string, trip: NewTrip): Promise<Trip> {
    const [row] = await this.db
      .insert(schema.trips)
      .values({ ...trip, userId })
      .returning();
    return row!;
  }

  async listTrips(userId: string): Promise<Trip[]> {
    return this.db
      .select()
      .from(schema.trips)
      .where(eq(schema.trips.userId, userId))
      .orderBy(schema.trips.kind, schema.trips.departureMin, schema.trips.createdAt);
  }

  async getTrip(userId: string, tripId: string): Promise<Trip | null> {
    const [row] = await this.db
      .select()
      .from(schema.trips)
      .where(and(eq(schema.trips.id, tripId), eq(schema.trips.userId, userId)));
    return row ?? null;
  }

  async updateTrip(
    userId: string,
    tripId: string,
    patch: Partial<Pick<Trip, 'weekdays' | 'windows' | 'onDate'>>,
  ): Promise<Trip | null> {
    const [row] = await this.db
      .update(schema.trips)
      .set(patch)
      .where(and(eq(schema.trips.id, tripId), eq(schema.trips.userId, userId)))
      .returning();
    return row ?? null;
  }

  async deleteTrip(userId: string, tripId: string): Promise<boolean> {
    const rows = await this.db
      .delete(schema.trips)
      .where(and(eq(schema.trips.id, tripId), eq(schema.trips.userId, userId)))
      .returning({ id: schema.trips.id });
    return rows.length > 0;
  }

  /**
   * One-off trips whose date is before `beforeDate` ("YYYY-MM-DD"), with the owner's pseudonym:
   * past their day, they are deleted (minimal data, ADR-0006).
   */
  async oneOffTripsBefore(beforeDate: string): Promise<{ id: string; pseudonym: string }[]> {
    return this.db
      .select({ id: schema.trips.id, pseudonym: schema.users.pseudonym })
      .from(schema.trips)
      .innerJoin(schema.users, eq(schema.trips.userId, schema.users.id))
      .where(and(isNotNull(schema.trips.onDate), lt(schema.trips.onDate, beforeDate)));
  }

  /** Deletes a trip whoever owns it (expiry); watches and notifications cascade. */
  async deleteTripById(tripId: string): Promise<boolean> {
    const rows = await this.db
      .delete(schema.trips)
      .where(eq(schema.trips.id, tripId))
      .returning({ id: schema.trips.id });
    return rows.length > 0;
  }

  /** Every active usual train with its owner's Telegram id and pseudonym (for the watcher). */
  async activeTrips(): Promise<(TrainTrip & Owner)[]> {
    return (await this.activeAll()).filter((t): t is TrainTrip & Owner => isTrainTrip(t));
  }

  /** Every active line watch with its owner. */
  async activeLineWatches(): Promise<(LineWatch & Owner)[]> {
    return (await this.activeAll()).filter((t): t is LineWatch & Owner => isLineWatch(t));
  }

  private async activeAll(): Promise<(Trip & Owner)[]> {
    const rows = await this.db
      .select({
        trip: schema.trips,
        telegramId: schema.users.telegramId,
        pseudonym: schema.users.pseudonym,
      })
      .from(schema.trips)
      .innerJoin(schema.users, eq(schema.trips.userId, schema.users.id))
      .where(eq(schema.trips.active, true));
    return rows.map((r) => ({ ...r.trip, telegramId: r.telegramId, pseudonym: r.pseudonym }));
  }

  async getWatch(tripId: string, serviceDate: string) {
    const [row] = await this.db
      .select()
      .from(schema.watches)
      .where(and(eq(schema.watches.tripId, tripId), eq(schema.watches.serviceDate, serviceDate)));
    return row ?? null;
  }

  async saveWatch(row: typeof schema.watches.$inferInsert): Promise<void> {
    await this.db
      .insert(schema.watches)
      .values(row)
      .onConflictDoUpdate({
        target: [schema.watches.tripId, schema.watches.serviceDate],
        set: {
          state: row.state,
          watchedTripId: row.watchedTripId,
          cardMessageId: row.cardMessageId,
          ...(row.pinned !== undefined ? { pinned: row.pinned } : {}),
          updatedAt: new Date(),
        },
      });
  }

  async recordWatchedDeparture(row: typeof schema.watchedDepartures.$inferInsert) {
    await this.db.insert(schema.watchedDepartures).values(row).onConflictDoNothing();
    const [saved] = await this.db
      .select()
      .from(schema.watchedDepartures)
      .where(
        and(
          eq(schema.watchedDepartures.userId, row.userId),
          eq(schema.watchedDepartures.watchedTripId, row.watchedTripId),
          eq(schema.watchedDepartures.serviceDate, row.serviceDate),
          eq(schema.watchedDepartures.fromStationId, row.fromStationId),
        ),
      );
    return saved!;
  }

  /** Cards still pinned in a chat, with the chat to unpin them from. */
  async pinnedCards(tripId?: string) {
    return this.db
      .select({
        tripId: schema.watches.tripId,
        serviceDate: schema.watches.serviceDate,
        cardMessageId: schema.watches.cardMessageId,
        telegramId: schema.users.telegramId,
      })
      .from(schema.watches)
      .innerJoin(schema.trips, eq(schema.watches.tripId, schema.trips.id))
      .innerJoin(schema.users, eq(schema.trips.userId, schema.users.id))
      .where(
        tripId
          ? and(eq(schema.watches.pinned, true), eq(schema.watches.tripId, tripId))
          : eq(schema.watches.pinned, true),
      );
  }

  async setUnpinned(tripId: string, serviceDate: string): Promise<void> {
    await this.db
      .update(schema.watches)
      .set({ pinned: false })
      .where(and(eq(schema.watches.tripId, tripId), eq(schema.watches.serviceDate, serviceDate)));
  }

  async logNotification(row: typeof schema.notifications.$inferInsert): Promise<void> {
    await this.db.insert(schema.notifications).values(row);
  }

  async pendingScheduleNotices() {
    return this.db.select().from(schema.pendingScheduleNotices);
  }

  async addPendingScheduleNotice(row: typeof schema.pendingScheduleNotices.$inferInsert) {
    await this.db.insert(schema.pendingScheduleNotices).values(row).onConflictDoNothing();
  }

  async deletePendingScheduleNotice(tripId: string, changeKey: string) {
    await this.db
      .delete(schema.pendingScheduleNotices)
      .where(
        and(
          eq(schema.pendingScheduleNotices.tripId, tripId),
          eq(schema.pendingScheduleNotices.changeKey, changeKey),
        ),
      );
  }

  async logQuestion(row: typeof schema.questions.$inferInsert): Promise<void> {
    await this.db.insert(schema.questions).values(row);
  }

  async countUsers(): Promise<{ users: number; withTrip: number }> {
    const [u] = await this.db.select({ n: sql<number>`count(*)::int` }).from(schema.users);
    const [t] = await this.db
      .select({ n: sql<number>`count(distinct ${schema.trips.userId})::int` })
      .from(schema.trips);
    return { users: u!.n, withTrip: t!.n };
  }

  async logAgentTurn(row: typeof schema.agentTurns.$inferInsert): Promise<void> {
    await this.db.insert(schema.agentTurns).values(row);
  }

  /** Agent spend and turns since `since`: everyone's, or one pseudonym's. */
  async agentUsageSince(
    since: Date,
    pseudonym?: string,
  ): Promise<{ turns: number; costUsd: number }> {
    const where = pseudonym
      ? and(gte(schema.agentTurns.at, since), eq(schema.agentTurns.pseudonym, pseudonym))
      : gte(schema.agentTurns.at, since);
    const [r] = await this.db
      .select({
        turns: sql<number>`count(*)::int`,
        costUsd: sql<number>`coalesce(sum(${schema.agentTurns.costUsd}), 0)::float8`,
      })
      .from(schema.agentTurns)
      .where(where);
    return { turns: r!.turns, costUsd: Number(r!.costUsd) };
  }

  /** A user for terminal checks and evals: pseudonym "test_…", excluded from the dashboard. */
  async testUser(telegramId: number, name: string): Promise<User> {
    const { user } = await this.touchUser(telegramId, 'es');
    const pseudonym = `test_${name}`;
    if (user.pseudonym === pseudonym) return user;
    // An older test user may hold this name under another id (eval cases were renumbered).
    await this.db.delete(schema.users).where(eq(schema.users.pseudonym, pseudonym));
    await this.db.update(schema.users).set({ pseudonym }).where(eq(schema.users.id, user.id));
    return { ...user, pseudonym };
  }

  /**
   * Whether this user already got this kind of notification for this alert since `since`, from any
   * of their trips or line watches: the same incident is sent once per user, not once per trip.
   */
  async userNotifiedAlert(
    userId: string,
    type: string,
    alertId: string,
    since: Date,
  ): Promise<boolean> {
    const [row] = await this.db
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(
        and(
          eq(schema.notifications.userId, userId),
          eq(schema.notifications.type, type),
          eq(schema.notifications.alertId, alertId),
          gte(schema.notifications.detectedAt, since),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** Whether a notification with this key (alert id) was already sent for a trip. */
  async notificationSent(tripId: string, alertId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(
        and(eq(schema.notifications.tripId, tripId), eq(schema.notifications.alertId, alertId)),
      )
      .limit(1);
    return Boolean(row);
  }
}
