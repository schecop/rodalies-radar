/**
 * `pnpm demo`: the whole server on the demo bot, the demo database and a scripted feed, on a
 * shifted clock (a weekday morning), for recording the demo video. Phases are switched from
 * the keyboard. Never touches the real bot, its database or its timetable files.
 *
 * `pnpm demo --reset` empties the demo database first: every take starts from a fresh /start.
 *
 * Env (all optional): DEMO_CLOCK (ISO, default Fri 11 Dec 2026 06:50 Madrid), DEMO_FROM,
 * DEMO_TO, DEMO_AFTER ("07:30": the train that gets delayed), DEMO_TRAIN (train number).
 *
 * Why Friday 11 Dec: the saved alerts are that day's, and saving a "Monday to Friday" trip looks
 * up trains on the next weekday, Mon 14, which runs normally. From Mon 14 the next weekday is
 * Tue 15, when works cut every direct Calafell → Passeig de Gràcia train (the bot says so).
 */
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, utimes } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { installDemoClock } from './clock.ts';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
process.env.RODALIES_ENV = 'demo';
process.env.DATA_DIR ??= `${ROOT}data/demo/`;
process.env.PORT ??= '3001'; // the real bot may be running on 3000
process.env.QUIET ??= '0'; // warnings with sound: that is what the video shows

const clockStart = new Date(process.env.DEMO_CLOCK ?? '2026-12-11T06:50:00+01:00');
if (Number.isNaN(clockStart.getTime())) throw new Error('DEMO_CLOCK is not a valid date');
installDemoClock(clockStart);

// Imported after the env and the clock are set (static imports would run first).
const { config } = await import('../config.ts');
const core = await import('@rodalies-radar/core');
const { setFeedSourceOverride } = await import('../feed-source.ts');
const { scenarioSnapshot, pickTrain } = await import('./scenario.ts');
type Phase = import('./scenario.ts').Phase;

// ── Safety: never the real bot, never the real database ─────────────────────────────────────
const realEnv = existsSync(`${ROOT}.env`) ? parseEnv(readFileSync(`${ROOT}.env`, 'utf8')) : {};
const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error('TELEGRAM_BOT_TOKEN is empty in .env.demo');
if (token === realEnv.TELEGRAM_BOT_TOKEN)
  throw new Error('.env.demo has the REAL bot token: the demo needs its own bot');
if (!/_demo$/.test(new URL(config.databaseUrl).pathname))
  throw new Error(`the demo database name must end in _demo (got ${config.databaseUrl})`);

if (process.argv.includes('--reset')) {
  const { default: postgres } = await import('postgres');
  const sql = postgres(config.databaseUrl, { max: 1, onnotice: () => {} });
  // main.ts migrates it again from scratch. Only ever a *_demo database (checked above).
  await sql.unsafe(
    'DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;',
  );
  await sql.end();
  console.log('🎬 base de demo vaciada');
}

// ── Timetable: a private copy, dated "now" so the demo never downloads or rotates files ─────
const gtfsDir = `${config.dataDir}gtfs/`;
await mkdir(gtfsDir, { recursive: true });
await copyFile(`${ROOT}data/gtfs/fomento_transit.zip`, `${gtfsDir}fomento_transit.zip`);
await utimes(`${gtfsDir}fomento_transit.zip`, new Date(), new Date());

// ── Alerts: Renfe's real texts, saved on 11 Dec 2026 ────────────────────────────────────────
const saved = JSON.parse(
  readFileSync(new URL('../../demo/snapshot-2026-12-11.json', import.meta.url), 'utf8'),
) as { snapshot: import('@rodalies-radar/core').SerializedSnapshot };
const alerts = core.deserializeSnapshot(saved.snapshot).alerts;

// ── Phases, switched from the keyboard ──────────────────────────────────────────────────────
let target = process.env.DEMO_TRAIN ?? null;
let key = '0';
const phases: Record<string, (train: string) => Phase> = {
  '0': () => ({ name: 'todo en hora', delays: {} }),
  '1': (t) => ({ name: `tren ${t} +6 min`, delays: { [t]: 6 } }),
  '2': (t) => ({ name: `tren ${t} +12 min`, delays: { [t]: 12 } }),
  '3': (t) => ({ name: `tren ${t} cancelado`, delays: {}, cancelled: [t] }),
  '4': () => ({ name: 'feed de Renfe caído', delays: {}, down: true }),
};

let demoTimetable: import('@rodalies-radar/core').Timetable | null = null;

setFeedSourceOverride(async ({ timetable, network }) => {
  demoTimetable = timetable;
  if (!target) {
    const stations = [...timetable.stations.values()];
    const from = core.resolveStation(stations, process.env.DEMO_FROM ?? 'Calafell', network);
    const to = core.resolveStation(stations, process.env.DEMO_TO ?? 'Passeig de Gràcia', network);
    const [h, m] = (process.env.DEMO_AFTER ?? '07:30').split(':').map(Number);
    const picked =
      from && to
        ? pickTrain(
            timetable,
            from.id,
            to.id,
            core.madridClock(new Date()).date,
            h! * 3600 + m! * 60,
          )
        : null;
    if (!picked) throw new Error('demo: no train found for DEMO_FROM / DEMO_TO / DEMO_AFTER');
    target = picked.trainNumber;
    say(
      `tren objetivo: ${picked.line} ${target}, sale de ${from!.name} a las ${core.formatMinutes(Math.round(picked.departure / 60))}`,
    );
  }
  return scenarioSnapshot(timetable, alerts, new Date(), phases[key]!(target));
});

// ── The same scripted feed for the MCP server (`RODALIES_MCP_DEMO_URL`), with the demo's clock ─
const FEED_PORT = Number(process.env.DEMO_FEED_PORT ?? 3002);
createServer((req, res) => {
  // POST /phase/2: the same as typing 2, for a script that drives a recording.
  const phase = req.method === 'POST' ? /^\/phase\/(\d)$/.exec(req.url ?? '')?.[1] : undefined;
  if (phase !== undefined) {
    if (!(phase in phases)) {
      res.writeHead(404).end();
      return;
    }
    key = phase;
    say(`fase: ${phases[key]!(target ?? '?').name}`);
    res.writeHead(204).end();
    return;
  }
  if (req.url !== '/feed' || !demoTimetable || !target) {
    res.writeHead(req.url === '/feed' ? 503 : 404).end();
    return;
  }
  let snapshot: import('@rodalies-radar/core').SerializedSnapshot | null = null;
  try {
    snapshot = core.serializeSnapshot(
      scenarioSnapshot(demoTimetable, alerts, new Date(), phases[key]!(target)),
    );
  } catch (error) {
    if (!(error instanceof core.FeedUnavailableError)) throw error; // phase 4: feed down
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ now: new Date().toISOString(), snapshot }));
}).listen(FEED_PORT, '127.0.0.1');

function say(message: string): void {
  console.log(`\n🎬 [${core.formatMadridTime(Date.now())}] ${message}`);
}

const HELP = `Comandos (y Enter):
  0  todo en hora        1  tu tren +6 min      2  tu tren +12 min
  3  tu tren cancelado   4  feed de Renfe caído
  t <número>  cambiar el tren objetivo          ?  ayuda
Los avisos se confirman con una segunda lectura: tardan 30-60 s en llegar.`;

createInterface({ input: process.stdin }).on('line', (raw) => {
  const line = raw.trim();
  if (line in phases) {
    key = line;
    say(`fase: ${phases[key]!(target ?? '?').name}`);
  } else if (/^t\s+\d+$/.test(line)) {
    target = line.split(/\s+/)[1]!;
    say(`tren objetivo: ${target}`);
  } else if (line) console.log(HELP);
});

say(
  `demo · reloj ${clockStart.toISOString()} · base ${new URL(config.databaseUrl).pathname.slice(1)}`,
);
console.log(HELP);
console.log(`Feed para el MCP: RODALIES_MCP_DEMO_URL=http://127.0.0.1:${FEED_PORT}/feed`);
await import('../main.ts');
