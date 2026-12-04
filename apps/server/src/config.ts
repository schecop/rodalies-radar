/**
 * Server configuration from the environment (`.env` at the repo root, gitignored).
 * Only the local Postgres URL has a default; secrets never do.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getNetwork } from '@rodalies-radar/core';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const envFile = `${ROOT}.env`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const LOCAL_DATABASE_URL = 'postgres://rodalies:rodalies@localhost:5432/rodalies';

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? LOCAL_DATABASE_URL,
  dataDir: `${ROOT}data/`,
  /** The network this instance serves. Launch: Rodalies only (Pablo, 4 Dec). */
  network: getNetwork(process.env.NETWORK ?? 'rodalies'),
};

/** For secrets: fail loudly at startup instead of half-working. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: copy .env.example to .env and fill it in`);
  return value;
}
