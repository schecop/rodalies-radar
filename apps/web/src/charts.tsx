/**
 * Two small single-series bar charts, plain SVG: vertical (per day) and horizontal (ranked
 * categories). One series each, so no legend (the panel title names it); a hover tooltip per
 * bar with a hit target larger than the mark, and a table view for every chart.
 */
import { useState } from 'react';

export interface Datum {
  label: string;
  value: number;
}

const fmt = (v: number, unit: string) =>
  unit === '$' ? `$${v.toFixed(v < 0.01 ? 4 : 2)}` : `${v.toLocaleString('es-ES')}${unit}`;

/** A bar whose data end (top) has 4 px rounded corners and whose base sits flat on the axis. */
function columnPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, h / 2, w);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v)!;
}

export function ColumnChart({ data, unit = '' }: { data: Datum[]; unit?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className="empty">Sin datos en este periodo.</div>;
  const W = 520;
  const H = 180;
  const left = 36;
  const bottom = 22;
  const max = niceMax(Math.max(...data.map((d) => d.value)));
  const slot = (W - left) / data.length;
  const gap = 2;
  const bw = Math.min(28, slot - gap);
  const y = (v: number) => (H - bottom) * (1 - v / max);
  const ticks = [0, max / 2, max];
  const labelEvery = Math.ceil(data.length / 8);
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Gráfico de columnas">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={left} x2={W} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
            <text x={left - 6} y={y(t) + 4} textAnchor="end">
              {unit === '$' ? `$${t < 1 ? t.toFixed(3) : t}` : t}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = left + i * slot + (slot - bw) / 2;
          const h = H - bottom - y(d.value);
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={left + i * slot} y={0} width={slot} height={H - bottom} fill="transparent" />
              {d.value > 0 && (
                <path
                  d={columnPath(x, y(d.value), bw, Math.max(h, 1))}
                  fill="var(--series-1)"
                  opacity={hover === null || hover === i ? 1 : 0.55}
                />
              )}
              {i % labelEvery === 0 && (
                <text x={x + bw / 2} y={H - 6} textAnchor="middle">
                  {d.label.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div
          className="tooltip"
          style={{
            left: `${((left + hover * slot + slot / 2) / W) * 100}%`,
            top: `${(y(data[hover]!.value) / H) * 100}%`,
          }}
        >
          <b>{data[hover]!.label}</b> · {fmt(data[hover]!.value, unit)}
        </div>
      )}
      <TableView data={data} unit={unit} />
    </div>
  );
}

export function BarList({ data, unit = '' }: { data: Datum[]; unit?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className="empty">Sin datos en este periodo.</div>;
  const W = 520;
  const row = 24;
  const labelW = 150;
  const H = data.length * row;
  const max = Math.max(...data.map((d) => d.value));
  const total = data.reduce((s, d) => s + d.value, 0);
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Gráfico de barras">
        {data.map((d, i) => {
          const w = ((W - labelW - 60) * d.value) / max;
          return (
            <g key={d.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={0} y={i * row} width={W} height={row} fill="transparent" />
              <text x={labelW - 8} y={i * row + 16} textAnchor="end">
                {d.label}
              </text>
              <path
                d={barPath(labelW, i * row + 4, Math.max(w, 2), row - 8)}
                fill="var(--series-1)"
                opacity={hover === null || hover === i ? 1 : 0.55}
              />
              <text x={labelW + w + 6} y={i * row + 16}>
                {fmt(d.value, unit)}
              </text>
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="tooltip" style={{ left: '60%', top: `${((hover * row) / H) * 100}%` }}>
          <b>{data[hover]!.label}</b> · {fmt(data[hover]!.value, unit)} ·{' '}
          {Math.round((100 * data[hover]!.value) / total)}%
        </div>
      )}
      <TableView data={data} unit={unit} />
    </div>
  );
}

function TableView({ data, unit }: { data: Datum[]; unit: string }) {
  return (
    <details>
      <summary>Ver como tabla</summary>
      <table>
        <tbody>
          {data.map((d) => (
            <tr key={d.label}>
              <td>{d.label}</td>
              <td className="num">{fmt(d.value, unit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
