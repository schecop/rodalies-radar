/**
 * Everything the video says comes from here, and everything here comes from the real system:
 * - Telegram texts: the second real take on Telegram (data/telegram-take-2026-12-11-b.json),
 *   bot, watcher and agent unmodified on `pnpm demo`.
 * - Claude Code + MCP: a real `claude -p` session on Renfe's live feeds (data/mcp-take-2026-12-12.json).
 * - Alerts: Renfe's own texts, saved from the live feed on 11 Dec 2026 (apps/server/demo/).
 * - Numbers: `pnpm demo:stats`, 11 Dec 2026 20:04 (recorded in private/DEMO-VIDEO-PLAN.md).
 * Nothing here is invented; if a number changes, change it here and say where it came from.
 */
import mcpTake from '../data/mcp-take-2026-12-12.json';
import take from '../data/telegram-take-2026-12-11-b.json';
import snapshot from '../../server/demo/snapshot-2026-12-11.json';

type Ev = { at: string; from: string; text?: string; kind?: string; tools?: string[]; ms?: number };
const events = take.events as Ev[];
const bot = (pred: (e: Ev) => boolean) => {
  const e = events.find(pred);
  if (!e?.text) throw new Error('video data: event not found in the take');
  return e.text;
};

export const TRIP_MESSAGE = 'De Calafell a Passeig de Gràcia a las 7:37 de lunes a viernes';
export const SAVED = bot((e) => e.from === 'bot' && !!e.text?.startsWith('✅ Guardado'));
export const CARD_ON_TIME =
  '🚆 R2 25506 · Calafell 07:37 → Barcelona-Passeig de Gràcia 08:40\n✅ En hora\n🚧 Por obras de Adif en el entorno de Castelldefels, del 12 de noviembre al 14 de diciembre se modifica temporalmente el servicio de la línea R2. Los trenes Granollers Centre - Castelldefels iniciarán y finalizarán su recorrido en Gavà.\nSiguientes: 08:07 R2 · 08:37 R2';
export const CARD_PLUS6 = bot((e) => e.kind === 'card-edit' && !!e.text?.includes('+6 min'));
export const CARD_PLUS12 =
  '🚆 R2 25506 · Calafell 07:37 → Barcelona-Passeig de Gràcia 08:40\n⏱️ +12 min (sale ~07:49, llega ~08:52)\n🚧 Por obras de Adif en el entorno de Castelldefels, del 12 de noviembre al 14 de diciembre se modifica temporalmente el servicio de la línea R2. Los trenes Granollers Centre - Castelldefels iniciarán y finalizarán su recorrido en Gavà.\nSiguientes: 08:07 R2 · 08:37 R2';
export const WARN_PLUS6 = bot((e) => e.kind === 'warning' && !!e.text?.includes('+6 min'));
export const WARN_PLUS12 = bot((e) => e.kind === 'warning' && !!e.text?.includes('+12 min'));
/** The trip card when Renfe's real-time feed stops answering (same take, phase 4). */
export const CARD_DOWN = bot(
  (e) => e.kind === 'card-edit' && !!e.text?.startsWith('🚆') && e.text.includes('no disponible'),
);
/** Detection → send, logged by the watcher for both delay warnings in the take. */
export const WARN_LATENCY_S = 30;

export const AGENT = (['plan_journey', 'departures', 'my_trips'] as const).map((tool) => {
  const i = events.findIndex((e) => e.kind === 'agent' && e.tools?.includes(tool));
  const a = events[i]!;
  const q = events
    .slice(0, i)
    .reverse()
    .find((e) => e.from === 'user' && e.text)!;
  return { tool, tools: a.tools!, ms: a.ms!, question: q.text!, answer: a.text! };
});

/** First sentence of a text (Renfe alerts and agent answers are long; the video shows the lead). */
export const lead = (text: string) => text.split(/(?<=\.)\s/)[0]!;

/** Set to the bot's @username once it is deployed: the close then invites to try it on Telegram. */
export const TELEGRAM_BOT: string | null = null;

export const R7_FOLLOW = 'quiero darle seguimiento a la R7 entre Fabra i Puig y Cerdanyola';
export const R7_BOTH = bot((e) => !!e.text?.startsWith('Entre Barcelona Fabra i Puig'));

type Alert = { id: string; text: string; lines: string[]; taggedAllLines: boolean };
const raw = snapshot.snapshot.alerts as unknown as (Alert | [string, Alert])[];
export const ALERTS: Alert[] = raw.map((a) => (Array.isArray(a) ? a[1] : a));
/** `pnpm demo:stats` for Calafell ↔ Passeig de Gràcia on that snapshot. */
export const ALERT_COUNTS = { total: 9, allLines: 2, yourSection: 1 };
export const AFFECTS_ID = 'AVISO_525563'; // Castelldefels works: crosses the section
export const R7_WORKS_ID = 'AVISO_526429'; // tagged to every line, only the R7 stretch

/** `pnpm demo:stats`: polls made 4–11 Dec 2026 (the server was not always on: never "24 h"). */
export const FEED = {
  polls: 7408,
  failed: 75,
  log: [
    ['07 dic 05:23', 'avisos', 'sin respuesta'],
    ['07 dic 07:05', 'avisos', 'sin respuesta'],
    ['09 dic 21:13', 'avisos', 'sin respuesta'],
    ['09 dic 21:38', 'avisos', 'timeout'],
    ['10 dic 05:37', 'avisos', 'sin respuesta'],
    ['10 dic 05:50', 'avisos', 'sin respuesta'],
    ['11 dic 17:15', 'avisos', 'sin respuesta'],
    ['11 dic 17:53', 'trenes', 'sin respuesta'],
  ],
};

type McpEv = { kind: string; tool?: string; input?: Record<string, string>; text?: string };
const mcpEvents = mcpTake.events as McpEv[];
export const MCP = {
  setup: mcpTake.setup,
  question: mcpTake.question,
  calls: mcpEvents
    .filter((e) => e.kind === 'tool_call')
    .map((e) => ({ tool: e.tool!, input: e.input! })),
  answer: mcpEvents.find((e) => e.kind === 'answer')!.text!,
  seconds: Math.round(mcpTake.meta.durationMs / 1000),
};
