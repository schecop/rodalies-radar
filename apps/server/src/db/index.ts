import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { config } from '../config.ts';
import * as schema from './schema.ts';

export const MIGRATIONS_FOLDER = new URL('../../drizzle', import.meta.url).pathname.replace(
  /^\/(\w:)/,
  '$1',
);

export function connect(url = config.databaseUrl) {
  const client = postgres(url, { max: 5, onnotice: () => {} });
  const db = drizzle(client, { schema });
  return { db, close: () => client.end() };
}

/** Any Postgres driver (postgres-js in the app, PGlite in tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export async function runMigrations(db: ReturnType<typeof connect>['db']) {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

export { schema };
