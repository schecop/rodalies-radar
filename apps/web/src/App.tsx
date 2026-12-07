import { useEffect, useRef, useState } from 'react';
import { FeedbackInbox } from './FeedbackInbox.tsx';
import { timeline, type Item } from './timeline.ts';

type Num = number | null;
interface Dashboard {
  start: string;
  end: string;
  days: number;
  users: {
    signups: number;
    active: number;
    cohort_watching: number;
    watching: number;
    watches: { kind: string; n: number }[];
    recurrence: { users: number; recurring: number };
    topics: { topic: string; questions: number; users: number }[];
    hours: { slot: string; n: number }[];
    lines: { line: string; questions: number; users: number }[];
    questionCoverage: { total: number; with_line: number };
  };
  agent: {
    turns: number;
    failed: number;
    latency_n: number;
    p50_ms: Num;
    p95_ms: Num;
    cost_usd: Num;
    outcomes: { outcome: string; n: number }[];
    tools: { tool: string; total: number; failed: number }[];
  };
  warnings: {
    sent: number;
    recipients: number;
    latency_n: number;
    p50_ms: Num;
    p95_ms: Num;
    feed_lag_n: number;
    feed_lag_p50_s: Num;
    types: { type: string; n: number }[];
  };
  feed: {
    polls: number;
    ok: number;
    errors: number;
    fetch_p50_ms: Num;
    feed_age_p50_s: Num;
    feed_age_p95_s: Num;
  };
  series: { turns: Item[]; warnings: Item[]; feed: Item[] };
}
interface Health {
  ok: boolean;
  feed: { lastOkAt: string | null; downSince: string | null };
  timetable: { until: string | null; lastError: string | null };
}
type View = 'Resumen' | 'Uso y necesidades' | 'Renfe y avisos' | 'Calidad del agente';
const views: View[] = ['Resumen', 'Uso y necesidades', 'Renfe y avisos', 'Calidad del agente'];
const date = (x: string | null) =>
  x
    ? new Date(x).toLocaleString('es-ES', {
        timeZone: 'Europe/Madrid',
        dateStyle: 'short',
        timeStyle: 'short',
      })
    : 'sin dato';
const duration = (x: Num) =>
  x == null ? 'sin muestra' : x < 1000 ? `${Math.round(x)} ms` : `${(x / 1000).toFixed(2)} s`;
const ratio = (x: number, n: number) =>
  n ? `${x}/${n} (${((100 * x) / n).toFixed(0)} %)` : 'sin datos (0/0)';
const money = (x: Num) => (x == null ? 'sin datos' : `$${x.toFixed(4)}`);
function Tile({
  label,
  value,
  sub,
  onClick,
}: {
  label: string;
  value: string;
  sub: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className="label">{label}</span>
      <strong className="value">{value}</strong>
      <span className="sub">{sub}</span>
    </>
  );
  return onClick ? (
    <button className="tile metric" onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="tile metric">{content}</div>
  );
}
function Bars({ rows }: { rows: { label: string; value: number; extra?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return rows.length ? (
    <div className="bars">
      {rows.map((r, i) => (
        <div key={i}>
          <div className="bar-label">
            <span>{r.label}</span>
            <span>
              {r.value} {r.extra}
            </span>
          </div>
          <div className="bar-track">
            <div style={{ width: `${(100 * r.value) / max}%` }} />
          </div>
        </div>
      ))}
    </div>
  ) : (
    <p className="empty">Sin datos en este periodo.</p>
  );
}
function Series({ d, kind }: { d: Dashboard; kind: 'activity' | 'feed' | 'quality' | 'people' }) {
  const rows = timeline(d);
  const series =
    kind === 'activity'
      ? [
          { label: 'Turnos', value: (r: (typeof rows)[number]) => Number(r.turns?.turns ?? 0) },
          { label: 'Avisos', value: (r: (typeof rows)[number]) => Number(r.warnings?.sent ?? 0) },
        ]
      : kind === 'people'
        ? [{ label: 'Personas', value: (r: (typeof rows)[number]) => Number(r.turns?.users ?? 0) }]
        : kind === 'feed'
          ? [
              {
                label: 'Lecturas OK',
                value: (r: (typeof rows)[number]) => (r.feed ? Number(r.feed.ok) : null),
              },
              {
                label: 'Errores',
                value: (r: (typeof rows)[number]) => (r.feed ? Number(r.feed.errors) : null),
              },
            ]
          : [
              {
                label: 'Fallos técnicos',
                value: (r: (typeof rows)[number]) => Number(r.turns?.failed ?? 0),
              },
              {
                label: 'p95 agente (ms)',
                value: (r: (typeof rows)[number]) =>
                  r.turns?.p95_ms == null ? null : Number(r.turns.p95_ms),
              },
            ];
  return (
    <>
      <div className="trend" aria-hidden="true">
        {series.map((s) => {
          const max = Math.max(1, ...rows.map((r) => s.value(r) ?? 0));
          return (
            <div key={s.label}>
              <strong>{s.label}</strong>
              <div className="trend-bars">
                {rows.map((r, i) => (
                  <div
                    key={i}
                    title={`${r.label}: ${s.value(r) ?? 'sin muestra'}`}
                    className={s.value(r) == null ? 'missing' : ''}
                    style={{
                      height: `${s.value(r) == null ? 0 : (100 * (s.value(r) ?? 0)) / max}%`,
                    }}
                  />
                ))}
              </div>
              <span className="muted">Escala 0–{max} · hueco: sin muestra</span>
              <div className="axis">
                <span>{rows[0]?.label}</span>
                <span>{rows[Math.floor(rows.length / 2)]?.label}</span>
                <span>{rows.at(-1)?.label}</span>
              </div>
            </div>
          );
        })}
      </div>
      <details>
        <summary>Ver como tabla</summary>
        <div className="table-wrap">
          <table>
            <caption>Valores por intervalo · hora de Madrid · * intervalo parcial</caption>
            <thead>
              <tr>
                <th>Intervalo</th>
                {(kind === 'activity'
                  ? ['Turnos', 'Avisos']
                  : kind === 'people'
                    ? ['Personas']
                    : kind === 'feed'
                      ? ['Lecturas OK', 'Errores']
                      : ['Personas', 'Fallos', 'p95 agente', 'N']
                ).map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td>
                    {r.label}
                    {r.partial ? ' *' : ''}
                  </td>
                  {kind === 'activity' ? (
                    <>
                      <td>{r.turns?.turns ?? 0}</td>
                      <td>{r.warnings?.sent ?? 0}</td>
                    </>
                  ) : kind === 'people' ? (
                    <td>{r.turns?.users ?? 0}</td>
                  ) : kind === 'feed' ? (
                    <>
                      <td>{r.feed?.ok ?? 'sin lecturas'}</td>
                      <td>{r.feed?.errors ?? 'sin lecturas'}</td>
                    </>
                  ) : (
                    <>
                      <td>{r.turns?.users ?? 0}</td>
                      <td>{r.turns?.failed ?? 0}</td>
                      <td>{duration((r.turns?.p95_ms as Num) ?? null)}</td>
                      <td>{r.turns?.latency_n ?? 0}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
function Review({ token, days, tests }: { token: string; days: number; tests: boolean }) {
  const [sample, setSample] = useState(false);
  const [items, setItems] = useState<
    | { at: string; outcome: string; tools: string[]; latency_ms: Num; traceUrl: string | null }[]
    | null
  >(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    setItems(null);
    setError('');
    setBusy(false);
    request.current++;
    return () => {
      request.current++;
    };
  }, [token, days, tests, sample]);
  async function load() {
    const current = ++request.current;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(
        `/api/review?days=${days}&tests=${tests ? '1' : '0'}&sample=${sample ? '1' : '0'}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' },
      );
      if (!r.ok)
        throw new Error(
          r.status === 401
            ? 'Token no válido'
            : r.status === 503
              ? 'Revisión deshabilitada: configura FEEDBACK_ADMIN_TOKEN'
              : `Error ${r.status}`,
        );
      const result = await r.json();
      if (current === request.current) setItems(result.items);
    } catch (e) {
      if (current === request.current) setError(e instanceof Error ? e.message : 'Error de red');
    } finally {
      if (current === request.current) setBusy(false);
    }
  }
  return (
    <section className="panel" id="revision" tabIndex={-1}>
      <h2>Revisión de turnos</h2>
      <div className="filters">
        <button aria-pressed={!sample} onClick={() => setSample(false)}>
          Fallos técnicos
        </button>
        <button aria-pressed={sample} onClick={() => setSample(true)}>
          Muestra de respuestas
        </button>
        <button disabled={!token || busy} onClick={() => void load()}>
          Cargar revisión
        </button>
      </div>
      {!token && <p>Introduce el token de operador para consultar el detalle.</p>}
      {error && (
        <p role="alert" className="status bad">
          {error}
        </p>
      )}
      {items &&
        (items.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Resultado</th>
                  <th>Herramientas</th>
                  <th>Latencia</th>
                  <th>Traza</th>
                </tr>
              </thead>
              <tbody>
                {items.map((x, i) => (
                  <tr key={i}>
                    <td>{date(x.at)}</td>
                    <td>{x.outcome}</td>
                    <td>{x.tools.join(', ') || '—'}</td>
                    <td>{duration(x.latency_ms)}</td>
                    <td>
                      {x.traceUrl ? (
                        <a href={x.traceUrl} target="_blank" rel="noreferrer">
                          Abrir Langfuse
                        </a>
                      ) : (
                        'sin traza'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Sin turnos revisables en este periodo.</p>
        ))}
    </section>
  );
}
export function App() {
  const [view, setView] = useState<View>('Resumen'),
    [days, setDays] = useState(7),
    [tests, setTests] = useState(false),
    [token, setToken] = useState('');
  const [dataTests, setDataTests] = useState(false);
  const [loading, setLoading] = useState(true);
  const [destination, setDestination] = useState('');
  useEffect(() => {
    if (destination) {
      document.getElementById(destination)?.focus();
      setDestination('');
    }
  }, [view, destination]);
  const navigate = (next: View, target: string) => {
    setDestination(target);
    setView(next);
  };
  const [data, setData] = useState<Dashboard | null>(null),
    [health, setHealth] = useState<Health | null>(null),
    [error, setError] = useState(''),
    [healthError, setHealthError] = useState('');
  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const params = `days=${days}&tests=${tests ? '1' : '0'}`;
      const [d, h] = await Promise.allSettled([
        fetch(`/api/dashboard?${params}`, { cache: 'no-store' }).then((r) => {
          if (!r.ok) throw new Error(`Métricas: ${r.status}`);
          return r.json() as Promise<Dashboard>;
        }),
        fetch('/health', { cache: 'no-store' }).then((r) => {
          if (!r.ok && r.status !== 503) throw new Error(`Estado: ${r.status}`);
          return r.json() as Promise<Health>;
        }),
      ]);
      if (!active) return;
      setLoading(false);
      if (d.status === 'fulfilled') {
        setData(d.value);
        setDataTests(tests);
        setError('');
      } else setError('No se pudieron cargar las métricas.');
      if (h.status === 'fulfilled') {
        setHealth(h.value);
        setHealthError('');
      } else setHealthError('Error de red al consultar el estado actual.');
    }
    void load();
    const timer = setInterval(() => void load(), 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [days, tests]);
  const u = data?.users,
    a = data?.agent,
    w = data?.warnings,
    f = data?.feed;
  const period = data?.days === 1 ? '24 h' : `${data?.days ?? days} días`;
  return (
    <div className="viz-root">
      <header>
        <div>
          <h1>
            Rodalies Radar <span className="muted">/ panel de operaciones</span>
          </h1>
          <p className="muted">
            Bot no oficial ·{' '}
            {data ? `actualizado ${date(data.end)}` : loading ? 'cargando métricas…' : 'sin datos'}
          </p>
        </div>
        <div className="filters" aria-label="Periodo">
          {[1, 7, 30].map((n) => (
            <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>
              {n === 1 ? '24 h' : `${n} días`}
            </button>
          ))}
          <button aria-pressed={tests} onClick={() => setTests(!tests)}>
            Incluir pruebas
          </button>
        </div>
      </header>
      <nav className="filters nav" aria-label="Vistas del panel">
        {views.map((v) => (
          <button key={v} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>
            {v}
          </button>
        ))}
      </nav>
      {loading && (
        <p role="status">
          {data ? 'Actualizando; se muestran los resultados anteriores.' : 'Cargando métricas…'}
        </p>
      )}
      {error && (
        <p role="alert" className="status bad">
          {error} {data ? 'Se muestran los resultados anteriores.' : 'No hay datos anteriores.'}
        </p>
      )}
      {healthError && (
        <p role="alert" className="status bad">
          {healthError}
        </p>
      )}
      <section className="health panel" aria-label="Estado actual">
        {health ? (
          <>
            <strong className={health.ok ? 'status good' : 'status bad'}>
              {health.ok ? 'Tiempo real disponible' : 'Tiempo real no disponible'}
            </strong>
            <span>
              Último dato válido: {date(health.feed?.lastOkAt)}
              {!health.ok && health.feed?.lastOkAt
                ? ` · hace ${Math.max(0, Math.floor((Date.now() - new Date(health.feed.lastOkAt).getTime()) / 60000))} min`
                : ''}
            </span>
            <span>Horario vigente hasta: {health.timetable?.until ?? 'sin dato'}</span>
            <span>
              {health.timetable?.lastError
                ? 'Error al refrescar horario'
                : 'Sin error de refresco registrado'}
            </span>
          </>
        ) : (
          <span>Estado actual: {healthError ? 'sin conexión' : 'cargando…'}</span>
        )}
      </section>
      {data && u && a && w && f && (
        <>
          <h2 className="view-title">{view}</h2>
          <p className="muted">
            Periodo: {period} · {dataTests ? 'incluye pruebas' : 'sin usuarios de prueba'} ·{' '}
            {date(data.start)} – {date(data.end)}
          </p>
          {view === 'Resumen' && (
            <>
              <div className="tiles">
                <Tile
                  label="Usuarios con actividad registrada"
                  value={String(u.active)}
                  sub={`${u.signups} altas · ${u.watching} con vigilancia ahora`}
                  onClick={() => setView('Uso y necesidades')}
                />
                <Tile
                  label="Personas avisadas"
                  value={String(w.recipients)}
                  sub={`${w.sent} avisos aceptados`}
                  onClick={() => setView('Renfe y avisos')}
                />
                <Tile
                  label="Envío en directo · p95"
                  value={duration(w.p95_ms)}
                  sub={`N=${w.latency_n}${w.latency_n > 0 && w.latency_n < 10 ? ' · estimación con pocas muestras' : ''}`}
                  onClick={() => setView('Renfe y avisos')}
                />
                <Tile
                  label="Turnos con fallo técnico"
                  value={String(a.failed)}
                  sub={`${ratio(a.failed, a.turns)} turnos ejecutados`}
                  onClick={() => setView('Calidad del agente')}
                />
              </div>
              <section className="panel">
                <h2>Actividad por intervalo</h2>
                <p>
                  Turnos y avisos se muestran juntos para localizar cambios de actividad; no implica
                  causalidad.
                </p>
                <Series d={data} kind="activity" />
              </section>
              <div className="actions">
                {health && !health.ok && (
                  <button onClick={() => setView('Renfe y avisos')}>Revisar Renfe</button>
                )}
                {a.failed > 0 && (
                  <button onClick={() => navigate('Calidad del agente', 'revision')}>
                    Revisar turnos fallidos
                  </button>
                )}
                <button onClick={() => navigate('Uso y necesidades', 'feedback-title')}>
                  Leer feedback
                </button>
              </div>
            </>
          )}
          {view === 'Uso y necesidades' && (
            <>
              <div className="tiles">
                <Tile label="Altas" value={String(u.signups)} sub={period} />
                <Tile
                  label="Actividad registrada"
                  value={String(u.active)}
                  sub="Incluye comandos"
                />
                <Tile
                  label="Personas que consultaron"
                  value={String(u.recurrence.users)}
                  sub="Al menos un turno"
                />
                <Tile
                  label="Consultas recurrentes"
                  value={ratio(u.recurrence.recurring, u.recurrence.users)}
                  sub="Personas con turnos en ≥2 fechas locales"
                />
              </div>
              <div className="panels">
                <section className="panel">
                  <h2>Vigilancia de la cohorte</h2>
                  <Bars
                    rows={[
                      { label: 'Altas', value: u.signups },
                      {
                        label: 'Con vigilancia activa actual',
                        value: u.cohort_watching,
                        extra: ratio(u.cohort_watching, u.signups),
                      },
                    ]}
                  />
                  <p>
                    Ahora: {u.watching} personas con vigilancia activa. Una vigilancia puede haber
                    sido eliminada o caducado.
                  </p>
                  <Bars
                    rows={u.watches.map((x) => ({
                      label: x.kind === 'line' ? 'Línea' : 'Tren concreto',
                      value: x.n,
                    }))}
                  />
                </section>
                <section className="panel">
                  <h2>Qué vienen a resolver</h2>
                  <p> Aproximación por primera herramienta; no mide necesidades insatisfechas.</p>
                  <Bars
                    rows={u.topics.map((x) => ({
                      label: x.topic,
                      value: x.questions,
                      extra: `· ${x.users} personas`,
                    }))}
                  />
                </section>
                <section className="panel">
                  <h2>Preguntas por franja local</h2>
                  <p>{u.questionCoverage.total} preguntas registradas.</p>
                  <Bars rows={u.hours.map((x) => ({ label: x.slot, value: x.n }))} />
                </section>
                <section className="panel">
                  <h2>Líneas observadas</h2>
                  <p>
                    {u.questionCoverage.with_line} de {u.questionCoverage.total} preguntas llevan
                    línea. Se ocultan líneas con menos de tres personas.
                  </p>
                  {u.lines.length ? (
                    <Bars
                      rows={u.lines.map((x) => ({
                        label: x.line,
                        value: x.questions,
                        extra: `· ${x.users} personas`,
                      }))}
                    />
                  ) : (
                    <p className="empty">No hay datos suficientes para mostrar líneas.</p>
                  )}
                </section>
              </div>
              <section className="panel">
                <h2>Personas que consultaron por intervalo</h2>
                <Series d={data} kind="people" />
              </section>
              <FeedbackInbox token={token} setToken={setToken} />
            </>
          )}
          {view === 'Renfe y avisos' && (
            <>
              <div className="tiles">
                <Tile
                  label="Lecturas correctas"
                  value={ratio(f.ok, f.polls)}
                  sub={`${f.ok} OK · ${f.errors} errores · ${f.polls} intentos`}
                />
                <Tile
                  label="Descarga · p50"
                  value={duration(f.fetch_p50_ms)}
                  sub="Duración de la lectura"
                />
                <Tile
                  label="Antigüedad del feed"
                  value={
                    f.feed_age_p50_s == null ? 'sin muestra' : `${f.feed_age_p50_s.toFixed(0)} s`
                  }
                  sub={`p95 ${f.feed_age_p95_s == null ? 'sin muestra' : `${f.feed_age_p95_s.toFixed(0)} s`}`}
                />
                <Tile
                  label="Avisos aceptados"
                  value={String(w.sent)}
                  sub={`${w.recipients} personas · ${w.recipients ? (w.sent / w.recipients).toFixed(1) : 'sin datos'} por destinatario`}
                />
              </div>
              <div className="panels">
                <section className="panel">
                  <h2>Lecturas por intervalo</h2>
                  <p>
                    Sin lecturas no prueba una caída. El porcentaje de lecturas correctas no es
                    uptime.
                  </p>
                  <Series d={data} kind="feed" />
                </section>
                <section className="panel">
                  <h2>Avisos por tipo</h2>
                  <Bars rows={w.types.map((x) => ({ label: x.type, value: x.n }))} />
                </section>
              </div>
              <section className="panel">
                <h2>Del feed a Telegram</h2>
                <div className="latency">
                  <div>
                    <strong>Marca temporal del feed → detección</strong>
                    <p>
                      p50{' '}
                      {w.feed_lag_p50_s == null
                        ? 'sin muestra'
                        : `${w.feed_lag_p50_s.toFixed(1)} s`}{' '}
                      · N={w.feed_lag_n}
                    </p>
                  </div>
                  <div>
                    <strong>Detección → aceptación por Telegram</strong>
                    <p>
                      p50 {duration(w.p50_ms)} · p95 {duration(w.p95_ms)} · N={w.latency_n}
                      {w.latency_n > 0 && w.latency_n < 10
                        ? ' · p95 estimado con pocas muestras'
                        : ''}
                    </p>
                  </div>
                </div>
                <p>
                  La marca del feed no es la hora de publicación; la aceptación de Telegram no
                  confirma lectura. Los cambios de horario quedan fuera de estas muestras.
                </p>
              </section>
            </>
          )}
          {view === 'Calidad del agente' && (
            <>
              <div className="tiles">
                <Tile
                  label="Latencia del agente · p95"
                  value={duration(a.p95_ms)}
                  sub={`p50 ${duration(a.p50_ms)} · N=${a.latency_n}`}
                />
                <Tile
                  label="Coste del modelo"
                  value={money(a.cost_usd)}
                  sub={`${a.turns ? money((a.cost_usd ?? 0) / a.turns) : 'sin datos'} por turno ejecutado`}
                />
                <Tile
                  label="Fallos técnicos"
                  value={ratio(a.failed, a.turns)}
                  sub="error y max_iterations"
                />
              </div>
              <div className="panels">
                <section className="panel">
                  <h2>Resultados</h2>
                  <p>
                    Los límites son intentos limitados, no fallos técnicos. OK indica terminación
                    normal.
                  </p>
                  <Bars rows={a.outcomes.map((x) => ({ label: x.outcome, value: x.n }))} />
                </section>
                <section className="panel">
                  <h2>Llamadas a herramientas</h2>
                  <Bars
                    rows={a.tools.map((x) => ({
                      label: x.tool,
                      value: x.total,
                      extra: `· ${x.failed} fallidas`,
                    }))}
                  />
                </section>
              </div>
              <section className="panel">
                <h2>Latencia y fallos por intervalo</h2>
                <Series d={data} kind="quality" />
              </section>
              <section className="panel">
                <h2>Acceso de operador</h2>
                <label>
                  Token{' '}
                  <input
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </label>
                <p className="muted">Se conserva solo en esta página mientras está abierta.</p>
              </section>
              <Review token={token} days={days} tests={tests} />
            </>
          )}
        </>
      )}
    </div>
  );
}
