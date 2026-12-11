/**
 * Server configuration from the environment (`.env` at the repo root, gitignored).
 * Only the local Postgres URL has a default; secrets never do.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getNetwork } from '@rodalies-radar/core';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * `RODALIES_ENV=demo` loads `.env.demo` first (demo bot token, demo database), so the
 * demo never touches the real bot or its users. `loadEnvFile` never overrides a variable
 * already set, so `.env` then only fills what the profile left out (API keys).
 */
const profile = process.env.RODALIES_ENV;
if (profile) {
  const profileFile = `${ROOT}.env.${profile}`;
  if (!existsSync(profileFile)) throw new Error(`RODALIES_ENV=${profile} but ${profileFile} does not exist`);
  process.loadEnvFile(profileFile);
}
const envFile = `${ROOT}.env`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

export const LOCAL_DATABASE_URL = 'postgres://rodalies:rodalies@localhost:5432/rodalies';

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? LOCAL_DATABASE_URL,
  /** The demo points this elsewhere so it never rotates the real bot's timetable files. */
  dataDir: process.env.DATA_DIR ?? `${ROOT}data/`,
  /** The network this instance serves. Launch: Rodalies only (Pablo, 4 Dec). */
  network: getNetwork(process.env.NETWORK ?? 'rodalies'),
};

/** For secrets: fail loudly at startup instead of half-working. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: copy .env.example to .env and fill it in`);
  return value;
}
