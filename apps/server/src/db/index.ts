import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { config } from '../config.ts';
import * as schema from './schema.ts';

export function connect(url = config.databaseUrl) {
  const client = postgres(url, { max: 5, onnotice: () => {} });
  return { db: drizzle(client, { schema }), close: () => client.end() };
}

export type Db = ReturnType<typeof connect>['db'];

export async function runMigrations(db: Db) {
  await migrate(db, {
    migrationsFolder: new URL('../../drizzle', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'),
  });
}

export { schema };
