/* global process, URL, Buffer, console */
// Isolated dashboard demo: in-memory synthetic data, no bot, database or external requests.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const port = Number(process.env.DEMO_PORT || 4179);
const root = resolve('apps/web/dist');
let mode = process.env.DEMO_MODE || 'normal';
const end = new Date(),
  ago = (ms) => new Date(end.getTime() - ms).toISOString(),
  bucket = (hours) =>
    new Date(Math.floor((end.getTime() - hours * 3600000) / 3600000) * 3600000).toISOString();
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__fixture') {
    mode = url.searchParams.get('mode') || 'normal';
    return json(res, 200, { mode });
  }
  if (url.pathname === '/health')
    return json(res, mode === 'down' ? 503 : 200, {
      ok: mode !== 'down',
      feed: { lastOkAt: ago(3600000), downSince: mode === 'down' ? ago(1800000) : null },
      timetable: { until: '2027-01-31', lastError: null },
    });
  if (url.pathname === '/api/dashboard') {
    if (mode === 'error') return json(res, 500, { error: 'fixture' });
    const days = Number(url.searchParams.get('days') || 7),
      empty = mode === 'empty';
    const n = (value) => (empty ? 0 : value);
    return json(res, 200, {
      start: ago(days * 86400000),
      end: end.toISOString(),
      days,
      timezone: 'Europe/Madrid',
      users: {
        signups: n(8),
        active: n(12),
        cohort_watching: n(5),
        watching: n(7),
        watches: empty
          ? []
          : [
              { kind: 'line', n: 4 },
              { kind: 'train', n: 3 },
            ],
        recurrence: { users: n(9), recurring: n(4) },
        topics: empty
          ? []
          : [
              { topic: 'horarios y salidas', questions: 12, users: 5 },
              { topic: 'sin herramienta', questions: 4, users: 3 },
            ],
        hours: empty
          ? []
          : [
              { slot: '06–09', n: 9 },
              { slot: '16–19', n: 7 },
            ],
        lines: empty ? [] : [{ line: 'R2S', questions: 8, users: 4 }],
        questionCoverage: { total: n(16), with_line: n(8) },
      },
      agent: {
        turns: n(16),
        failed: n(2),
        latency_n: n(15),
        p50_ms: empty ? null : 2100,
        p95_ms: empty ? null : 5100,
        cost_usd: empty ? null : 0.034,
        outcomes: empty
          ? []
          : [
              { outcome: 'ok', n: 14 },
              { outcome: 'error', n: 2 },
            ],
        tools: empty ? [] : [{ tool: 'next_trains', total: 11, failed: 1 }],
      },
      warnings: {
        sent: n(6),
        recipients: n(4),
        latency_n: n(5),
        p50_ms: empty ? null : 1400,
        p95_ms: empty ? null : 2900,
        feed_lag_n: n(4),
        feed_lag_p50_s: empty ? null : 12,
        types: empty
          ? []
          : [
              { type: 'delayed', n: 5 },
              { type: 'schedule_change', n: 1 },
            ],
      },
      feed: {
        polls: n(20),
        ok: n(18),
        errors: n(2),
        fetch_p50_ms: empty ? null : 330,
        feed_age_p50_s: empty ? null : 14,
        feed_age_p95_s: empty ? null : 27,
      },
      series: {
        turns: empty
          ? []
          : [
              {
                bucket: bucket(days === 1 ? 3 : 60),
                turns: 5,
                users: 3,
                failed: 1,
                latency_n: 5,
                p95_ms: 3500,
              },
              {
                bucket: bucket(days === 1 ? 2 : 36),
                turns: 7,
                users: 4,
                failed: 0,
                latency_n: 7,
                p95_ms: 4100,
              },
              {
                bucket: bucket(days === 1 ? 1 : 12),
                turns: 4,
                users: 3,
                failed: 1,
                latency_n: 3,
                p95_ms: 5100,
              },
            ],
        warnings: empty
          ? []
          : [
              { bucket: bucket(days === 1 ? 3 : 60), sent: 2, latency_n: 2, p95_ms: 1400 },
              { bucket: bucket(days === 1 ? 2 : 36), sent: 1, latency_n: 1, p95_ms: 1700 },
              { bucket: bucket(days === 1 ? 1 : 12), sent: 3, latency_n: 2, p95_ms: 2900 },
            ],
        feed: empty
          ? []
          : [
              { bucket: bucket(days === 1 ? 3 : 60), ok: 6, errors: 1 },
              { bucket: bucket(days === 1 ? 2 : 36), ok: 6, errors: 0 },
              { bucket: bucket(days === 1 ? 1 : 12), ok: 6, errors: 1 },
            ],
      },
    });
  }
  if (url.pathname === '/api/review' || url.pathname === '/api/feedback') {
    if (req.headers.authorization !== 'Bearer demo')
      return json(res, 401, { error: 'Unauthorized' });
    return json(
      res,
      200,
      url.pathname.endsWith('feedback')
        ? {
            items: [{ at: ago(3600000), text: 'El aviso me ayudó a salir antes.' }],
            hasMore: false,
          }
        : {
            items: [
              {
                at: ago(3600000),
                outcome: 'error',
                tools: ['next_trains!'],
                latency_ms: 1800,
                traceUrl: null,
              },
            ],
          },
    );
  }
  try {
    const file = resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + sep)) throw Error('path');
    let data = await readFile(file);
    if (extname(file) === '.html')
      data = Buffer.from(
        data
          .toString()
          .replace(
            '<body>',
            '<body><div style="background:#ffdf80;color:#111;padding:8px;text-align:center;font-family:sans-serif">DEMO LOCAL — DATOS FICTICIOS</div>',
          ),
      );
    res.writeHead(200, {
      'content-type':
        { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[extname(file)] ||
        'application/octet-stream',
    });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
server.listen(port, '127.0.0.1', () =>
  console.log(`Demo ${mode}: http://127.0.0.1:${port} (token demo)`),
);
