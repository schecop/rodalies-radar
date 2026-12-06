/**
 * Operator dashboard: what users ask, where the agent fails (with links to the traces), the
 * incident → warning latency, cost, and feed health. Reads /api/stats (pseudonymous aggregates).
 */
import { useEffect, useState } from 'react';
import { BarList, ColumnChart } from './charts.tsx';
import { FeedbackInbox } from './FeedbackInbox.tsx';

type N = number | null;
interface Stats {
  days: number;
  generatedAt: string;
  traceUrl: string | null;
  users: { users: number; with_trip: number; active: number };
  agent: {
    turns: number;
    cost_usd: number;
    p50_ms: N;
    p95_ms: N;
    failed: number;
    outcomes: { outcome: string; n: number }[];
    tools: { tool: string; n: number }[];
    intents: { intent: string; n: number }[];
    perDay: { day: string; turns: number; cost_usd: number }[];
    failures: {
      at: string;
      outcome: string;
      tools: string[];
      latency_ms: N;
      trace_id: string | null;
      error: string | null;
    }[];
  };
  warnings: {
    sent: number;
    p50_ms: N;
    p95_ms: N;
    feed_lag_p50_s: N;
    types: { type: string; n: number }[];
  };
  feed: {
    polls: number;
    ok: number;
    fetch_p50_ms: N;
    feed_age_p50_s: N;
    last_ok_at: string | null;
  };
}

interface Health {
  ok: boolean;
  feed: { lastOkAt: string | null; downSince: string | null };
  timetable: { until: string | null; lastError: string | null };
}

const RANGES = [1, 7, 30];
const sec = (ms: N) => (ms === null ? '—' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const time = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString('es-ES', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Madrid',
      })
    : '—';

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

export function App() {
  const [days, setDays] = useState(7);
  const [tests, setTests] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const [s, h] = await Promise.all([
          fetch(`/api/stats?days=${days}${tests ? '&tests=1' : ''}`).then((r) => {
            if (!r.ok) throw new Error(`stats ${r.status}`);
            return r.json() as Promise<Stats>;
          }),
          // /health answers 503 with a body when the feed is down: still JSON.
          fetch('/health').then((r) => r.json() as Promise<Health>),
        ]);
        if (live) {
          setStats(s);
          setHealth(h);
          setError(null);
        }
      } catch (e) {
        if (live) setError(String(e));
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [days, tests]);

  const a = stats?.agent;
  const w = stats?.warnings;
  const failRate = a && a.turns ? Math.round((100 * a.failed) / a.turns) : null;
  const costPerUser = stats && a && stats.users.active ? a.cost_usd / stats.users.active : null;

  return (
    <div className="viz-root">
      <header>
        <div>
          <h1>Rodalies Radar · panel</h1>
          <div className="muted">
            Bot no oficial · datos seudónimos ·{' '}
            {stats ? `actualizado ${time(stats.generatedAt)}` : 'cargando…'}
            {error && <span className="status bad"> · ⚠ {error}</span>}
          </div>
        </div>
        <div className="filters" role="group" aria-label="Periodo">
          {RANGES.map((d) => (
            <button key={d} aria-pressed={d === days} onClick={() => setDays(d)}>
              {d === 1 ? '24 h' : `${d} días`}
            </button>
          ))}
          <button
            aria-pressed={tests}
            onClick={() => setTests(!tests)}
            title="Incluir usuarios de prueba (evals, terminal)"
          >
            + pruebas
          </button>
        </div>
      </header>

      {health && (
        <div className="tile" style={{ marginBottom: 12 }}>
          {health.ok ? (
            <span className="status good">● Tiempo real de Renfe OK</span>
          ) : (
            <span className="status bad">
              ▲ Tiempo real de Renfe NO disponible desde {time(health.feed.downSince)}
            </span>
          )}
          <span className="muted">
            {' '}
            · último dato {time(health.feed.lastOkAt)} · horario hasta{' '}
            {health.timetable.until ?? '—'}
            {health.timetable.lastError ? ' · ⚠ fallo al refrescar el horario' : ''}
          </span>
        </div>
      )}

      <FeedbackInbox />

      {stats && a && w && (
        <>
          <div className="tiles">
            <Tile
              label="Usuarios"
              value={String(stats.users.users)}
              sub={`${stats.users.with_trip} con trayecto · ${stats.users.active} activos`}
            />
            <Tile
              label="Aviso: incidencia → Telegram (p95)"
              value={sec(w.p95_ms)}
              sub={`p50 ${sec(w.p50_ms)} · ${w.sent} avisos · Renfe tarda ~${w.feed_lag_p50_s ?? '—'} s en publicar`}
            />
            <Tile
              label="Respuesta del agente (p95)"
              value={sec(a.p95_ms)}
              sub={`p50 ${sec(a.p50_ms)} · ${a.turns} preguntas`}
            />
            <Tile
              label="Fallos del agente"
              value={failRate === null ? '—' : `${failRate}%`}
              sub={`${a.failed} de ${a.turns} turnos`}
            />
            <Tile
              label="Coste LLM"
              value={`$${a.cost_usd.toFixed(a.cost_usd < 0.1 ? 4 : 2)}`}
              sub={costPerUser === null ? '' : `$${costPerUser.toFixed(4)} por usuario activo`}
            />
            <Tile
              label="Feed de Renfe"
              value={
                stats.feed.polls ? `${Math.round((100 * stats.feed.ok) / stats.feed.polls)}%` : '—'
              }
              sub={`${stats.feed.polls} lecturas ok · descarga ${sec(stats.feed.fetch_p50_ms)} · antigüedad ${stats.feed.feed_age_p50_s ?? '—'} s`}
            />
          </div>

          <div className="panels">
            <div className="panel">
              <h2>Preguntas por día</h2>
              <ColumnChart data={a.perDay.map((d) => ({ label: d.day, value: d.turns }))} />
            </div>
            <div className="panel">
              <h2>Qué preguntan (primera herramienta del turno)</h2>
              <BarList data={a.intents.map((i) => ({ label: i.intent, value: i.n }))} />
            </div>
            <div className="panel">
              <h2>Herramientas llamadas (! = devolvió error)</h2>
              <BarList data={a.tools.map((t) => ({ label: t.tool, value: t.n }))} />
            </div>
            <div className="panel">
              <h2>Avisos enviados por tipo</h2>
              <BarList data={w.types.map((t) => ({ label: t.type, value: t.n }))} />
            </div>
          </div>

          <div className="panel">
            <h2>Dónde falla el agente (últimos 20)</h2>
            {a.failures.length === 0 ? (
              <div className="empty">Ningún turno fallido en este periodo.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Cuándo</th>
                    <th>Resultado</th>
                    <th>Herramientas</th>
                    <th className="num">Latencia</th>
                    <th>Error</th>
                    <th>Traza</th>
                  </tr>
                </thead>
                <tbody>
                  {a.failures.map((f, i) => (
                    <tr key={i}>
                      <td>
                        {new Date(f.at).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })}
                      </td>
                      <td>{f.outcome}</td>
                      <td>{f.tools.join(', ') || '—'}</td>
                      <td className="num">{sec(f.latency_ms)}</td>
                      <td>{f.error ?? ''}</td>
                      <td>
                        {f.trace_id && stats.traceUrl ? (
                          <a href={stats.traceUrl + f.trace_id} target="_blank" rel="noreferrer">
                            abrir
                          </a>
                        ) : (
                          (f.trace_id?.slice(0, 8) ?? '—')
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
