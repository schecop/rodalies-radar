/**
 * The nine scenes of the script (private/DEMO-VIDEO-PLAN.md, section 4), in Spanish. Frame
 * numbers are relative to each scene's Sequence.
 */
import type { ReactNode } from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame } from 'remotion';
import {
  AFFECTS_ID,
  AGENT,
  ALERT_COUNTS,
  ALERTS,
  CARD_ON_TIME,
  CARD_PLUS12,
  CARD_PLUS6,
  FEED,
  MCP,
  R7_BOTH,
  R7_FOLLOW,
  R7_WORKS_ID,
  SAVED,
  TRIP_MESSAGE,
  WARN_PLUS12,
} from './data.ts';
import { C, FONT, MONO } from './theme.ts';
import {
  Bubble,
  CardText,
  Counter,
  ease,
  FloatCard,
  Logo,
  Phone,
  Title,
  Toggle,
  ToolChip,
  Typed,
  typedFrames,
  useSpring,
} from './ui.tsx';

function Fade({ children, dur, bg }: { children: ReactNode; dur: number; bg: string }) {
  const f = useCurrentFrame();
  const o = Math.min(ease(f, 0, 8), ease(f, dur - 8, dur, 1, 0));
  return (
    <AbsoluteFill style={{ background: bg, fontFamily: FONT }}>
      <AbsoluteFill style={{ opacity: o }}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
}

// ── 1 · Gancho: la promesa, tecleada ──────────────────────────────────────────────────────────
export const HOOK = 135;
export function Hook() {
  const f = useCurrentFrame();
  const sent = f > 20 + typedFrames(TRIP_MESSAGE, 30) + 12;
  return (
    <Fade dur={HOOK} bg={C.navy}>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 22,
            width: 1700,
            background: C.white,
            borderRadius: 60,
            padding: '32px 40px',
            fontSize: 46,
            fontWeight: 600,
            color: C.ink,
            boxShadow: '0 30px 90px rgba(0,0,0,0.45)',
            transform: sent ? `translateY(${-ease(f, 115, 135) * 40}px)` : 'none',
          }}
        >
          <Logo size={72} />
          <div style={{ flex: 1 }}>
            <Typed text={TRIP_MESSAGE} start={20} cps={30} caret={!sent} />
          </div>
          <div
            style={{
              width: 74,
              height: 74,
              borderRadius: 37,
              background: sent ? C.turquoise : '#d9dbe6',
              color: C.navy,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 40,
            }}
          >
            ➤
          </div>
        </div>
      </AbsoluteFill>
    </Fade>
  );
}

// ── 2 · El dolor, medido: avisos genéricos ────────────────────────────────────────────────────
export const PAIN = 300;
export function Pain() {
  const f = useCurrentFrame();
  const shown = Math.min(ALERTS.length, Math.floor(ease(f, 10, 100, 0, ALERTS.length + 0.99)));
  const tagAt = 130;
  const dimAt = 200;
  return (
    <Fade dur={PAIN} bg={C.paper}>
      <div style={{ position: 'absolute', left: 90, top: 80 }}>
        <Title color={C.ink} size={58}>
          Los avisos de Rodalies son para todos.
        </Title>
        {f > dimAt + 20 ? (
          <Title color={C.ink} size={58} style={{ marginTop: 8 }}>
            Solo uno es de tu tramo.
          </Title>
        ) : null}
      </div>
      <div style={{ position: 'absolute', right: 90, top: 210 }}>
        <Counter
          parts={[
            { n: shown, label: 'avisos' },
            {
              n: f > tagAt ? ALERT_COUNTS.allLines : '–',
              label: 'para todas las líneas',
              color: C.red,
            },
            {
              n: f > dimAt ? ALERT_COUNTS.yourSection : '–',
              label: 'sobre tu tramo',
              color: C.green,
            },
          ]}
        />
      </div>
      <div
        style={{
          position: 'absolute',
          left: 90,
          right: 90,
          top: 330,
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 22,
        }}
      >
        {ALERTS.slice(0, shown).map((a, i) => {
          const mine = a.id === AFFECTS_ID;
          const dim = f > dimAt && !mine;
          const pop = ease(f, 10 + i * 10, 22 + i * 10);
          return (
            <div
              key={a.id}
              style={{
                position: 'relative',
                background: C.white,
                borderRadius: 20,
                padding: '20px 24px',
                fontSize: 21,
                lineHeight: 1.35,
                color: C.ink,
                height: 200,
                overflow: 'hidden',
                opacity: dim ? 0.22 : pop,
                transform: `translateY(${(1 - pop) * 30}px) scale(${mine && f > dimAt ? 1.04 : 1})`,
                boxShadow:
                  mine && f > dimAt
                    ? `0 0 0 4px ${C.green}, 0 20px 50px rgba(43,217,107,0.25)`
                    : '0 8px 30px rgba(10,16,80,0.08)',
                transition: 'none',
              }}
            >
              {a.taggedAllLines && f > tagAt ? (
                <div
                  style={{
                    display: 'inline-block',
                    marginBottom: 8,
                    background: C.red,
                    color: C.white,
                    fontWeight: 700,
                    fontSize: 17,
                    borderRadius: 10,
                    padding: '4px 10px',
                  }}
                >
                  etiquetado a todas las líneas
                </div>
              ) : null}
              <div>{a.text}</div>
            </div>
          );
        })}
      </div>
      <div style={{ position: 'absolute', left: 90, bottom: 40, fontSize: 18, color: C.inkSoft }}>
        Textos reales de Renfe, feed de avisos del 11 dic 2026. Tramo: Calafell ↔ Passeig de Gràcia.
      </div>
    </Fade>
  );
}

// ── 3 · Dato propio: el tiempo real de Renfe, vigilado ───────────────────────────────────────
export const FEEDS = 165;
export function Feeds() {
  const f = useCurrentFrame();
  const lines = Math.floor(ease(f, 8, 70, 0, FEED.log.length + 0.99));
  return (
    <Fade dur={FEEDS} bg={C.paper}>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div
          style={{
            width: 1180,
            background: C.navyDeep,
            borderRadius: 32,
            padding: '44px 56px',
            color: C.white,
            boxShadow: '0 40px 100px rgba(0,0,0,0.35)',
          }}
        >
          <div style={{ fontSize: 40, fontWeight: 800, marginBottom: 26 }}>
            El tiempo real de Renfe, vigilado
          </div>
          {FEED.log.slice(0, lines).map(([when, feed, err]) => (
            <div
              key={when}
              style={{ display: 'flex', gap: 28, fontFamily: MONO, fontSize: 26, padding: '5px 0' }}
            >
              <span style={{ opacity: 0.6, width: 230 }}>{when}</span>
              <span style={{ width: 170 }}>{feed}</span>
              <span
                style={{
                  background: 'rgba(255,77,94,0.18)',
                  color: C.red,
                  borderRadius: 8,
                  padding: '0 12px',
                }}
              >
                {err}
              </span>
            </div>
          ))}
          {f > 80 ? (
            <div
              style={{
                marginTop: 30,
                display: 'flex',
                alignItems: 'baseline',
                gap: 20,
                opacity: ease(f, 80, 92),
              }}
            >
              <span style={{ fontSize: 120, fontWeight: 800, color: C.red, lineHeight: 1 }}>
                {FEED.failed}
              </span>
              <span style={{ fontSize: 40, fontWeight: 700 }}>
                de {String(FEED.polls).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} lecturas sin respuesta
              </span>
            </div>
          ) : null}
          {f > 112 ? (
            <div
              style={{
                marginTop: 18,
                fontSize: 30,
                color: C.turquoise,
                fontWeight: 600,
                opacity: ease(f, 112, 124),
              }}
            >
              Cuando falla, el bot lo dice: «no disponible desde las 07:15». Nunca «todo en hora».
            </div>
          ) : null}
        </div>
      </AbsoluteFill>
    </Fade>
  );
}

// ── 4 · Interruptor ───────────────────────────────────────────────────────────────────────────
export const SWITCH = 75;
export function Switch() {
  return (
    <Fade dur={SWITCH} bg={C.paper}>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Toggle left="Avisos de Renfe" right="Rodalies Radar" flipAt={28} />
      </AbsoluteFill>
    </Fade>
  );
}

// ── 5 · Tu viaje una vez → tarjeta en vivo → aviso ────────────────────────────────────────────
export const TRIP = 480;
export function Trip() {
  const f = useCurrentFrame();
  const card = f < 190 ? CARD_ON_TIME : f < 250 ? CARD_PLUS6 : CARD_PLUS12;
  const clock = f < 190 ? '07:12' : f < 250 ? '07:13' : '07:14';
  const locked = f >= 285 && f < 420;
  const copy =
    f < 95
      ? ['Dile tu viaje una vez.', 'Con tus palabras.']
      : f < 285
        ? ['Una hora antes, una tarjeta', 'silenciosa con tu tren.']
        : f < 420
          ? ['Si algo cambia,', 'te avisa. Antes de salir.']
          : ['Solo tu tren.', 'Solo tu tramo.'];
  return (
    <Fade dur={TRIP} bg={C.navy}>
      <div
        style={{
          position: 'absolute',
          left: 230,
          top: 28,
          transform: 'scale(0.82)',
          transformOrigin: 'top left',
        }}
      >
        {locked ? (
          <LockScreen start={285} />
        ) : (
          <Phone
            clock={clock}
            pinned={f >= 120 ? '🚆 R2 25506 · Calafell 07:37 → Barcelo…' : undefined}
          >
            {f < 120 ? (
              <>
                <Bubble out start={8} time="06:50">
                  {TRIP_MESSAGE}
                </Bubble>
                <Bubble
                  start={40}
                  time="06:50"
                  buttons={['📅 Cambiar días', '↩️ Guardar la vuelta']}
                >
                  {SAVED}
                </Bubble>
              </>
            ) : (
              <>
                <Bubble start={120} time="07:14" highlight={f > 190 && f < 280}>
                  <CardText text={card} />
                </Bubble>
                {f >= 420 ? (
                  <Bubble start={420} time="07:14">
                    {WARN_PLUS12}
                  </Bubble>
                ) : null}
              </>
            )}
          </Phone>
        )}
      </div>
      <div style={{ position: 'absolute', left: 900, top: 300, width: 900 }}>
        <Title key={copy[0]} size={66}>
          {copy[0]}
          <br />
          <span style={{ color: C.turquoise }}>{copy[1]}</span>
        </Title>
      </div>
      {f > 150 && f < 285 ? (
        <div
          style={{
            position: 'absolute',
            left: 900,
            top: 520,
            fontFamily: MONO,
            fontSize: 30,
            color: 'rgba(255,255,255,0.7)',
          }}
        >
          ⏩ reloj acelerado · {clock}
        </div>
      ) : null}
      <FloatCard start={330} style={{ left: 900, top: 560 }}>
        <div style={{ fontSize: 26, color: C.inkSoft }}>Viernes · 07:14</div>
        <div style={{ fontSize: 46, fontWeight: 800 }}>Aún en casa.</div>
        <div style={{ fontSize: 24, color: C.inkSoft, marginTop: 6 }}>
          Aviso confirmado con dos lecturas del feed: ~30 s
        </div>
      </FloatCard>
    </Fade>
  );
}

function LockScreen({ start }: { start: number }) {
  const s = useSpring(start + 30, 14);
  const f = useCurrentFrame();
  return (
    <div
      style={{
        width: 600,
        height: 1250,
        borderRadius: 86,
        background: '#000',
        padding: 16,
        boxShadow: '0 40px 120px rgba(0,0,0,0.55), 0 0 0 3px #2b2b33',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: 72,
          overflow: 'hidden',
          background: `radial-gradient(120% 80% at 30% 20%, ${C.navySoft}, ${C.navyDeep})`,
          fontFamily: FONT,
          color: C.white,
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: 120,
            width: '100%',
            textAlign: 'center',
            fontSize: 30,
            fontWeight: 600,
            opacity: 0.85,
          }}
        >
          viernes, 11 de diciembre
        </div>
        <div
          style={{
            position: 'absolute',
            top: 150,
            width: '100%',
            textAlign: 'center',
            fontSize: 170,
            fontWeight: 700,
            letterSpacing: -4,
          }}
        >
          07:14
        </div>
        {f >= start + 30 ? (
          <div
            style={{
              position: 'absolute',
              left: 18,
              right: 18,
              bottom: 190 - (1 - s) * 120,
              opacity: s,
              background: 'rgba(60,60,70,0.78)',
              borderRadius: 34,
              padding: '22px 24px',
              display: 'flex',
              gap: 18,
            }}
          >
            <Img
              src={staticFile('avatar.png')}
              style={{ width: 70, height: 70, borderRadius: 18 }}
            />
            <div style={{ flex: 1 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 23,
                  fontWeight: 700,
                }}
              >
                <span>Rodalies Radar</span>
                <span style={{ fontWeight: 400, opacity: 0.6 }}>ahora</span>
              </div>
              <div style={{ fontSize: 23, lineHeight: 1.3, marginTop: 4 }}>{WARN_PLUS12}</div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── 6 · El agente: pregúntale lo que quieras ──────────────────────────────────────────────────
export const AGENT_DUR = 600;
const PER_Q = 200;
const AGENT_COPY = [
  ['Pregúntale lo que quieras.', 'Horarios reales, retrasos en directo.'],
  ['En castellano, en català…', 'Responde en tu idioma.'],
  ['…or in English.', 'Sabe cuál es tu tren.'],
];
export function Agent() {
  const f = useCurrentFrame();
  const q = Math.min(AGENT.length - 1, Math.floor(f / PER_Q));
  const a = AGENT[q]!;
  const base = q * PER_Q;
  const copy = AGENT_COPY[q]!;
  return (
    <Fade dur={AGENT_DUR} bg={C.navy}>
      <div
        style={{
          position: 'absolute',
          left: 230,
          top: 28,
          transform: 'scale(0.82)',
          transformOrigin: 'top left',
        }}
      >
        <Phone clock="06:51" pinned="🚆 R2 25506 · Calafell 07:37 → Barcelo…">
          <Bubble key={`q${q}`} out start={base + 6} time="06:51">
            {a.question}
          </Bubble>
          {f > base + 22 && f < base + 40 ? (
            <Bubble start={base + 22} time="">
              <span style={{ letterSpacing: 6 }}>···</span>
            </Bubble>
          ) : null}
          <Bubble key={`a${q}`} start={base + 40} time="06:51">
            {a.answer}
          </Bubble>
          <ToolChip key={`t${q}`} tools={a.tools} ms={a.ms} start={base + 52} />
        </Phone>
      </div>
      <div style={{ position: 'absolute', left: 900, top: 300, width: 900 }}>
        <Title key={copy[0]} size={66}>
          {copy[0]}
          <br />
          <span style={{ color: C.turquoise }}>{copy[1]}</span>
        </Title>
        <div
          style={{ marginTop: 36, fontSize: 28, color: 'rgba(255,255,255,0.72)', lineHeight: 1.4 }}
        >
          Un agente sobre el horario de Renfe y su feed en directo. Debajo de cada respuesta, la
          herramienta que usó y lo que tardó.
        </div>
      </div>
    </Fade>
  );
}

// ── 6b · Vigilar una línea: entiende la red ───────────────────────────────────────────────────
export const LINE = 180;
export function LineWatch() {
  return (
    <Fade dur={LINE} bg={C.navy}>
      <div
        style={{
          position: 'absolute',
          left: 230,
          top: 28,
          transform: 'scale(0.82)',
          transformOrigin: 'top left',
        }}
      >
        <Phone clock="06:52" pinned="🚆 R2 25506 · Calafell 07:37 → Barcelo…">
          <Bubble out start={6} time="06:52">
            {R7_FOLLOW}
          </Bubble>
          <Bubble
            start={40}
            time="06:52"
            buttons={['✅ Las dos (R4 y R7)', 'Solo la R7']}
            highlight
          >
            {R7_BOTH}
          </Bubble>
        </Phone>
      </div>
      <div style={{ position: 'absolute', left: 900, top: 330, width: 900 }}>
        <Title size={66}>
          ¿Sin tren fijo?
          <br />
          <span style={{ color: C.turquoise }}>Vigila tu tramo de línea.</span>
        </Title>
        <div
          style={{ marginTop: 36, fontSize: 28, color: 'rgba(255,255,255,0.72)', lineHeight: 1.4 }}
        >
          Y conoce la red: si otra línea te sirve igual en ese tramo, te lo dice.
        </div>
      </div>
    </Fade>
  );
}

// ── 7 · Insight: etiquetado a todas las líneas ────────────────────────────────────────────────
export const INSIGHT = 360;
const R2 = ['Calafell', 'Sitges', 'Castelldefels', 'Gavà', 'Sants', 'Pg. de Gràcia'];
const R7 = ['Fabra i Puig', 'Montcada Bif.', 'Cerdanyola V.', 'Cerdanyola Univ.'];
export function Insight() {
  const f = useCurrentFrame();
  const r7Alert = ALERTS.find((a) => a.id === R7_WORKS_ID)!;
  const castell = ALERTS.find((a) => a.id === AFFECTS_ID)!;
  const phase = f < 120 ? 0 : f < 250 ? 1 : 2;
  const red = ease(f, 40, 80);
  const green = ease(f, 130, 170);
  return (
    <Fade dur={INSIGHT} bg={C.paper}>
      <div style={{ position: 'absolute', left: 110, top: 70, width: 1700 }}>
        <Title key={phase} color={C.ink} size={56}>
          {phase === 0
            ? 'Renfe etiqueta este aviso a todas las líneas.'
            : phase === 1
              ? 'Rodalies Radar lee qué estaciones nombra y lo cruza con tu tramo.'
              : 'Este otro sí cruza tu tramo: este te llega.'}
        </Title>
      </div>
      <div
        style={{
          position: 'absolute',
          left: 110,
          top: 220,
          width: 1700,
          background: C.white,
          borderRadius: 20,
          padding: '20px 26px',
          fontSize: 24,
          color: C.ink,
          lineHeight: 1.4,
          boxShadow: '0 10px 30px rgba(10,16,80,0.08)',
          display: 'flex',
          gap: 18,
          alignItems: 'flex-start',
        }}
      >
        <span
          style={{
            background: C.red,
            color: C.white,
            fontWeight: 700,
            fontSize: 18,
            borderRadius: 10,
            padding: '4px 10px',
            whiteSpace: 'nowrap',
          }}
        >
          19 líneas
        </span>
        <span>{phase < 2 ? r7Alert.text : castell.text}</span>
      </div>
      <svg width={1920} height={560} style={{ position: 'absolute', top: 430, left: 0 }}>
        <LineDiagram
          y={140}
          stations={R2}
          label="Tu tramo · R2"
          color={C.inkSoft}
          hi={phase >= 1 ? [0, 5] : null}
          hiColor={C.green}
          hiT={green}
          mark={phase === 2 ? 2 : null}
        />
        <LineDiagram
          y={380}
          stations={R7}
          label="R7"
          color={C.inkSoft}
          hi={[0, 3]}
          hiColor={C.red}
          hiT={phase < 2 ? red : 0.25}
          mark={null}
        />
      </svg>
      {phase === 1 && f > 190 ? (
        <FloatCard start={190} style={{ left: 110, bottom: 50 }}>
          <div style={{ fontSize: 44, fontWeight: 800 }}>Sin aviso.</div>
          <div style={{ fontSize: 26, color: C.inkSoft }}>No te afecta.</div>
        </FloatCard>
      ) : null}
      {phase === 2 ? (
        <FloatCard start={270} style={{ left: 110, bottom: 50 }}>
          <div style={{ fontSize: 26, color: C.inkSoft }}>Castelldefels está en tu tramo</div>
          <div style={{ fontSize: 44, fontWeight: 800 }}>Te llega.</div>
        </FloatCard>
      ) : null}
    </Fade>
  );
}

function LineDiagram({
  y,
  stations,
  label,
  color,
  hi,
  hiColor,
  hiT,
  mark,
}: {
  y: number;
  stations: string[];
  label: string;
  color: string;
  hi: [number, number] | null;
  hiColor: string;
  hiT: number;
  mark: number | null;
}) {
  const x0 = 380;
  const x1 = 1640;
  const x = (i: number) => x0 + ((x1 - x0) * i) / (stations.length - 1);
  return (
    <g fontFamily={FONT}>
      <text x={110} y={y + 10} fontSize={30} fontWeight={700} fill={C.ink}>
        {label}
      </text>
      <line
        x1={x0}
        y1={y}
        x2={x1}
        y2={y}
        stroke={color}
        strokeOpacity={0.3}
        strokeWidth={10}
        strokeLinecap="round"
      />
      {hi ? (
        <line
          x1={x(hi[0])}
          y1={y}
          x2={x(hi[0]) + (x(hi[1]) - x(hi[0])) * hiT}
          y2={y}
          stroke={hiColor}
          strokeWidth={14}
          strokeLinecap="round"
        />
      ) : null}
      {stations.map((s, i) => (
        <g key={s}>
          <circle
            cx={x(i)}
            cy={y}
            r={mark === i ? 22 : 15}
            fill={mark === i ? C.orange : C.white}
            stroke={C.ink}
            strokeWidth={4}
          />
          <text x={x(i)} y={y + 58} fontSize={26} textAnchor="middle" fill={C.ink}>
            {s}
          </text>
        </g>
      ))}
    </g>
  );
}

// ── 8 · Desde cualquier agente: MCP en Claude Code ────────────────────────────────────────────
export const MCP_DUR = 420;
function stripMd(s: string) {
  return s.replace(/\*\*/g, '').replace(/_/g, '');
}
export function McpScene() {
  const f = useCurrentFrame();
  const answer = stripMd(MCP.answer).split('\n');
  const tableEnd = answer.findIndex((l, i) => i > 0 && l.startsWith('| 07:33'));
  const shownAnswer = answer
    .slice(0, tableEnd + 1)
    .concat(['| …        |       |                  |']);
  const toggleOut = f > 50;
  const tStart = 55;
  const qStart = tStart + typedFrames(MCP.setup, 45) + 15;
  const callsAt = qStart + typedFrames(MCP.question, 40) + 12;
  const answerAt = callsAt + 50;
  const lines = Math.floor(ease(f, answerAt, answerAt + 90, 0, shownAnswer.length + 0.99));
  return (
    <Fade dur={MCP_DUR} bg={C.navy}>
      {!toggleOut ? (
        <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
          <Toggle left="Telegram" right="Tu agente" flipAt={18} />
        </AbsoluteFill>
      ) : (
        <>
          <div
            style={{
              position: 'absolute',
              left: 90,
              top: 70,
              width: 1150,
              height: 940,
              background: C.term,
              borderRadius: 24,
              boxShadow: '0 40px 100px rgba(0,0,0,0.5)',
              fontFamily: MONO,
              fontSize: 22,
              color: '#E6E8EF',
              padding: '26px 34px',
              overflow: 'hidden',
            }}
          >
            <div style={{ display: 'flex', gap: 10, marginBottom: 20 }}>
              {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
                <div key={c} style={{ width: 16, height: 16, borderRadius: 8, background: c }} />
              ))}
              <span style={{ marginLeft: 16, opacity: 0.5, fontSize: 18 }}>Claude Code</span>
            </div>
            <div>
              <span style={{ color: C.turquoise }}>$ </span>
              <Typed text={MCP.setup} start={tStart} cps={45} caret={f < qStart} />
            </div>
            {f > qStart - 8 ? (
              <div style={{ opacity: 0.55, marginTop: 6 }}>Added stdio MCP server rodalies</div>
            ) : null}
            {f > qStart ? (
              <div
                style={{
                  marginTop: 22,
                  border: `1px solid ${C.termLine}`,
                  borderRadius: 10,
                  padding: '10px 14px',
                }}
              >
                <span style={{ opacity: 0.6 }}>&gt; </span>
                <Typed text={MCP.question} start={qStart} cps={40} caret={f < callsAt} />
              </div>
            ) : null}
            {MCP.calls.map((c, i) =>
              f > callsAt + i * 14 ? (
                <div key={c.tool} style={{ marginTop: i === 0 ? 20 : 8 }}>
                  <span style={{ color: C.green }}>●</span>{' '}
                  <span style={{ color: C.turquoise, fontWeight: 700 }}>rodalies · {c.tool}</span>
                  <span style={{ opacity: 0.7 }}>
                    (
                    {Object.entries(c.input)
                      .map(([k, v]) => `${k}: "${v}"`)
                      .join(', ')}
                    )
                  </span>
                </div>
              ) : null,
            )}
            <div style={{ marginTop: 18, whiteSpace: 'pre-wrap', lineHeight: 1.45, fontSize: 21 }}>
              {shownAnswer.slice(0, lines).map((l, i) => (
                <div key={i} style={{ minHeight: 14 }}>
                  {l}
                </div>
              ))}
            </div>
          </div>
          <div style={{ position: 'absolute', left: 1300, top: 140, width: 560 }}>
            <Title size={58}>
              El mismo núcleo,
              <br />
              <span style={{ color: C.turquoise }}>como servidor MCP.</span>
            </Title>
            <div
              style={{
                marginTop: 26,
                fontSize: 28,
                color: 'rgba(255,255,255,0.75)',
                lineHeight: 1.4,
              }}
            >
              Cualquier agente puede preguntar por Rodalies: las mismas herramientas probadas que
              usa el bot.
            </div>
          </div>
          <FloatCard start={answerAt + 70} style={{ left: 1310, top: 600, width: 500 }}>
            <div style={{ fontSize: 24, color: C.inkSoft }}>Lunes 14 · Gavà → Sants · R2</div>
            <div style={{ fontSize: 50, fontWeight: 800, marginTop: 4 }}>07:47 → 08:04</div>
            <div style={{ fontSize: 22, color: C.inkSoft, marginTop: 6 }}>
              Horario de Renfe + avisos en directo · {MCP.seconds} s
            </div>
          </FloatCard>
        </>
      )}
    </Fade>
  );
}

// ── 9 · Cierre: Star en GitHub ────────────────────────────────────────────────────────────────
export const CLOSE = 210;
export function Close() {
  const f = useCurrentFrame();
  const starred = f > 120;
  const press = ease(f, 112, 120) - ease(f, 120, 128);
  return (
    <Fade dur={CLOSE} bg={C.navy}>
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          color: C.white,
          textAlign: 'center',
        }}
      >
        <Logo size={170} />
        <div style={{ fontSize: 110, fontWeight: 800, letterSpacing: -3, marginTop: 30 }}>
          Rodalies Radar
        </div>
        <div style={{ fontSize: 40, fontWeight: 500, marginTop: 6, opacity: 0.9 }}>
          Tus trenes de Rodalies, en Telegram y en tu agente.
        </div>
        <div
          style={{
            display: 'flex',
            gap: 22,
            alignItems: 'center',
            marginTop: 56,
            fontFamily: MONO,
            fontSize: 32,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              background: C.white,
              color: C.ink,
              borderRadius: 14,
              padding: '12px 22px',
              fontFamily: FONT,
              fontWeight: 700,
              transform: `scale(${1 - press * 0.08})`,
            }}
          >
            <span style={{ color: starred ? C.amber : C.inkSoft }}>{starred ? '★' : '☆'}</span>
            {starred ? 'Starred' : 'Star'}
          </div>
          <span>github.com/schecop/rodalies-radar</span>
        </div>
        <div style={{ position: 'absolute', bottom: 70, fontSize: 24, opacity: 0.7 }}>
          Proyecto independiente, no oficial. Sin relación con Renfe ni con Rodalies de Catalunya.
        </div>
      </AbsoluteFill>
    </Fade>
  );
}
