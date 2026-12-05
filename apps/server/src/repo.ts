/**
 * Data access for the bot. Keeps personal data minimal: a Telegram id to reply to, trips, and a
 * random pseudonym for traces. `deleteUser` removes everything (cascades to trips, watches and
 * notifications).
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { schema, type Db } from './db/index.ts';

export type User = typeof schema.users.$inferSelect;
export type Trip = typeof schema.trips.$inferSelect;
export type NewTrip = Omit<typeof schema.trips.$inferInsert, 'id' | 'userId' | 'createdAt'>;

/** What the user already said, carried through the steps ("de Gavà a Sants a las 8 L-V"). */
export interface TripDraft {
  toQuery?: string;
  minutes?: number;
  weekdays?: number;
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
  /** Changing the days of a saved trip. */
  | { kind: 'days'; tripId: string; selected: number }
  /** Just saved a trip: for a while, "lunes a miércoles" or "mejor a las 8" edits it. */
  | { kind: 'saved'; tripId: string; at: number };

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
      .orderBy(schema.trips.departureMin);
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
    patch: Partial<Pick<Trip, 'weekdays'>>,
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

  /** Every active trip with its owner's Telegram id and pseudonym (for the watcher). */
  async activeTrips(): Promise<(Trip & { telegramId: number; pseudonym: string })[]> {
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
          updatedAt: new Date(),
        },
      });
  }

  async logNotification(row: typeof schema.notifications.$inferInsert): Promise<void> {
    await this.db.insert(schema.notifications).values(row);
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
    await this.db.update(schema.users).set({ pseudonym }).where(eq(schema.users.id, user.id));
    return { ...user, pseudonym };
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
