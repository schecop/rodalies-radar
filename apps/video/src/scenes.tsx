/**
 * The scenes, in Spanish. Second cut (12 Dec 2026), rebuilt from six cold-viewer reviews
 * (private/DEMO-VIDEO-PLAN.md, "Revisión en frío"): open on the payoff (the warning while still at
 * home), one traveller and one story (tell it once → it watches → it warns → ask it), the relevance
 * proof right after, every message that matters zoomed out of the phone, no jargon on screen.
 * Frame numbers are relative to each scene's Sequence.
 */
import type { ReactNode } from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  AFFECTS_ID,
  AGENT,
  ALERTS,
  CARD_DOWN,
  CARD_ON_TIME,
  CARD_PLUS12,
  CARD_PLUS6,
  FEED,
  lead,
  MCP,
  R7_WORKS_ID,
  SAVED,
  TELEGRAM_BOT,
  TRIP_MESSAGE,
  WARN_PLUS12,
} from './data.ts';
import { C, FONT, MONO } from './theme.ts';
import {
  Bubble,
  CardText,
  ease,
  FloatCard,
  Logo,
  Phone,
  Title,
  ToolChip,
  useSpring,
} from './ui.tsx';

/** True in the vertical (9:16) composition: same scenes and timing, stacked layout. */
function useV() {
  const { width, height } = useVideoConfig();
  return height > width;
}

function Fade({ children, dur, bg }: { children: ReactNode; dur: number; bg: string }) {
  const f = useCurrentFrame();
  const o = Math.min(ease(f, 0, 6), ease(f, dur - 6, dur, 1, 0));
  return (
    <AbsoluteFill style={{ background: bg, fontFamily: FONT }}>
      <AbsoluteFill style={{ opacity: o }}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
}

/** The phone on the left of every Telegram scene. */
function PhoneSlot({ children, vTop = 690 }: { children: ReactNode; vTop?: number }) {
  const v = useV();
  return (
    <div
      style={{
        position: 'absolute',
        left: v ? 315 : 200,
        top: v ? vTop : 28,
        transform: v ? 'scale(0.75)' : 'scale(0.82)',
        transformOrigin: 'top left',
      }}
    >
      {children}
    </div>
  );
}

/** Step label + headline on the right of the phone. */
function Copy({ step, top, bottom }: { step?: string; top: string; bottom: string }) {
  const v = useV();
  return (
    <div
      style={{
        position: 'absolute',
        left: v ? 70 : 820,
        top: v ? 100 : 130,
        width: v ? 940 : 1020,
      }}
    >
      {step ? (
        <div
          style={{
            fontSize: 30,
            fontWeight: 700,
            color: C.turquoise,
            letterSpacing: 2,
            marginBottom: 14,
          }}
        >
          {step}
        </div>
      ) : null}
      <Title key={top} size={v ? 74 : 76}>
        {top}
        <br />
        <span style={{ color: C.turquoise }}>{bottom}</span>
      </Title>
    </div>
  );
}

/** The one message of the scene, zoomed out of the phone so it reads on a small screen. */
function Zoom({
  start,
  children,
  top = 470,
}: {
  start: number;
  children: ReactNode;
  top?: number;
}) {
  const v = useV();
  return (
    <FloatCard
      start={start}
      style={{ left: v ? 60 : 820, top: v ? 380 : top, width: 960, padding: '30px 38px' }}
    >
      {children}
    </FloatCard>
  );
}

// ── 1 · Gancho: el aviso, con el viajero aún en casa ─────────────────────────────────────────
export const HOOK = 150;
export function Hook() {
  const f = useCurrentFrame();
  const v = useV();
  return (
    <Fade dur={HOOK} bg={C.navy}>
      <PhoneSlot vTop={820}>
        <LockScreen notifyAt={6} />
      </PhoneSlot>
      <div
        style={{
          position: 'absolute',
          left: v ? 70 : 820,
          top: v ? 110 : 170,
          width: v ? 940 : 1020,
        }}
      >
        <Title size={v ? 84 : 90}>Tu tren de las 7:37 sale 12 minutos tarde.</Title>
        {f > 18 ? (
          <Title size={66} color={C.turquoise} style={{ marginTop: 26 }}>
            Son las 07:14. Aún estás en casa.
          </Title>
        ) : null}
        {f > 45 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 22,
              marginTop: v ? 44 : 70,
              opacity: ease(f, 45, 57),
              color: C.white,
            }}
          >
            <Logo size={84} />
            <div>
              <div style={{ fontSize: 44, fontWeight: 800 }}>Rodalies Radar</div>
              <div style={{ fontSize: 38, fontWeight: 600, color: C.turquoise }}>
                Un bot de Telegram que vigila tu tren
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Fade>
  );
}

function LockScreen({ notifyAt }: { notifyAt: number }) {
  const s = useSpring(notifyAt, 14);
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
        {f >= notifyAt ? (
          <div
            style={{
              position: 'absolute',
              left: 18,
              right: 18,
              top: 470 + (1 - s) * 120,
              opacity: s,
              background: 'rgba(60,60,70,0.85)',
              borderRadius: 34,
              padding: '24px 26px',
              display: 'flex',
              gap: 18,
            }}
          >
            <Img
              src={staticFile('avatar.png')}
              style={{ width: 72, height: 72, borderRadius: 18 }}
            />
            <div style={{ flex: 1 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 25,
                  fontWeight: 700,
                }}
              >
                <span>Rodalies Radar</span>
                <span style={{ fontWeight: 400, opacity: 0.6 }}>ahora</span>
              </div>
              <div style={{ fontSize: 27, lineHeight: 1.3, marginTop: 6 }}>{WARN_PLUS12}</div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ── 2 · El problema: avisos para todos ───────────────────────────────────────────────────────
export const PAIN = 120;
export function Pain() {
  const f = useCurrentFrame();
  const shown = Math.min(ALERTS.length, Math.floor(ease(f, 4, 34, 0, ALERTS.length + 0.99)));
  const dimAt = 52;
  const v = useV();
  return (
    <Fade dur={PAIN} bg={C.paper}>
      <div style={{ position: 'absolute', left: v ? 70 : 90, top: v ? 110 : 60, right: 70 }}>
        <Title color={C.ink} size={72}>
          Renfe publica {ALERTS.length} avisos para toda la red.
        </Title>
        {f > dimAt ? (
          <Title color={C.green} size={72} style={{ marginTop: 6 }}>
            Solo 1 toca tu viaje.
          </Title>
        ) : null}
      </div>
      <div
        style={{
          position: 'absolute',
          left: v ? 50 : 90,
          right: v ? 50 : 90,
          top: v ? 520 : 290,
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: v ? 16 : 22,
        }}
      >
        {ALERTS.slice(0, shown).map((a, i) => {
          const mine = a.id === AFFECTS_ID;
          const dim = f > dimAt && !mine;
          const pop = ease(f, 4 + i * 3, 12 + i * 3);
          return (
            <div
              key={a.id}
              style={{
                background: C.white,
                borderRadius: 20,
                padding: v ? '16px 16px' : '20px 24px',
                fontSize: v ? 19 : 22,
                lineHeight: 1.35,
                color: C.ink,
                height: v ? 340 : 210,
                overflow: 'hidden',
                opacity: dim ? 0.15 : pop,
                transform: `translateY(${(1 - pop) * 30}px) scale(${mine && f > dimAt ? 1.06 : 1})`,
                boxShadow:
                  mine && f > dimAt
                    ? `0 0 0 5px ${C.green}, 0 20px 50px rgba(43,217,107,0.3)`
                    : '0 8px 30px rgba(10,16,80,0.08)',
              }}
            >
              {mine && f > dimAt ? (
                <div
                  style={{
                    display: 'inline-block',
                    marginBottom: 8,
                    background: C.green,
                    color: C.navyDeep,
                    fontWeight: 800,
                    fontSize: 20,
                    borderRadius: 10,
                    padding: '4px 12px',
                  }}
                >
                  Castelldefels · en tu viaje
                </div>
              ) : null}
              <div>{a.text}</div>
            </div>
          );
        })}
      </div>
      <div
        style={{
          position: 'absolute',
          left: v ? 70 : 90,
          right: 70,
          bottom: v ? 90 : 34,
          fontSize: v ? 26 : 22,
          color: C.inkSoft,
        }}
      >
        Avisos reales de Renfe, 11 dic 2026. Viaje: Calafell → Passeig de Gràcia.
      </div>
    </Fade>
  );
}

// ── 3 · Paso 1: dile tu viaje una vez ─────────────────────────────────────────────────────────
export const SAVE = 165;
const SAVED_LINE = SAVED.split('\n')[0]!.replace(/^✅ Guardado: /, '');
export function Save() {
  return (
    <Fade dur={SAVE} bg={C.navy}>
      <PhoneSlot>
        <Phone clock="06:50">
          <Bubble out start={6} time="06:50">
            {TRIP_MESSAGE}
          </Bubble>
          <Bubble start={36} time="06:50">
            {SAVED}
          </Bubble>
        </Phone>
      </PhoneSlot>
      <Copy step="1 · UNA VEZ" top="Dile tu viaje." bottom="Con tus palabras." />
      <Zoom start={50}>
        <div style={{ fontSize: 46, fontWeight: 800 }}>✅ Guardado</div>
        <div style={{ fontSize: 38, lineHeight: 1.3, marginTop: 8 }}>{SAVED_LINE}</div>
      </Zoom>
    </Fade>
  );
}

// ── 4 · Paso 2: vigila tu tren y avisa ────────────────────────────────────────────────────────
export const WATCH = 210;
export function Watch() {
  const f = useCurrentFrame();
  const stage = f < 70 ? 0 : f < 120 ? 1 : 2;
  const card = [CARD_ON_TIME, CARD_PLUS6, CARD_PLUS12][stage]!;
  const clock = ['07:12', '07:13', '07:14'][stage]!;
  const status = [
    { text: '✅ En hora', color: C.green },
    { text: '⏱️ +6 min', color: C.amber },
    { text: '⏱️ +12 min · sale ~07:49', color: C.red },
  ][stage]!;
  return (
    <Fade dur={WATCH} bg={C.navy}>
      <PhoneSlot>
        <Phone clock={clock} pinned="🚆 R2 25506 · Calafell 07:37 → Barcelo…">
          <Bubble start={4} time={clock} highlight={stage > 0 && f < 150}>
            <CardText text={card} />
          </Bubble>
          {f >= 150 ? (
            <Bubble start={150} time="07:14">
              {WARN_PLUS12}
            </Bubble>
          ) : null}
        </Phone>
      </PhoneSlot>
      <Copy step="2 · CADA MAÑANA" top="Vigila tu tren." bottom="Si cambia, te avisa." />
      <Zoom start={20}>
        <div style={{ fontSize: 28, color: C.inkSoft }}>Tu R2 de las 07:37 · {clock}</div>
        <div
          key={stage}
          style={{ fontSize: 60, fontWeight: 800, color: status.color, marginTop: 6 }}
        >
          {status.text}
        </div>
        <div style={{ fontSize: 26, color: C.inkSoft, marginTop: 10 }}>
          {f >= 150
            ? '🔔 Aviso con sonido, antes de que salgas'
            : 'Mira el tiempo real de Renfe cada 30 segundos'}
        </div>
      </Zoom>
    </Fade>
  );
}

// ── 5 · Paso 3: pregúntale ────────────────────────────────────────────────────────────────────
export const ASK = 150;
export function Ask() {
  const a = AGENT[0]!;
  const f = useCurrentFrame();
  const v = useV();
  return (
    <Fade dur={ASK} bg={C.navy}>
      <PhoneSlot>
        <Phone clock="06:51" pinned="🚆 R2 25506 · Calafell 07:37 → Barcelo…">
          <Bubble out start={6} time="06:51">
            {a.question}
          </Bubble>
          {f > 20 && f < 36 ? (
            <Bubble start={20} time="">
              <span style={{ letterSpacing: 6 }}>···</span>
            </Bubble>
          ) : null}
          <Bubble start={36} time="06:51">
            {a.answer}
          </Bubble>
          <ToolChip tools={a.tools} ms={a.ms} start={46} />
        </Phone>
      </PhoneSlot>
      <Copy step="3 · CUANDO QUIERAS" top="Pregúntale." bottom="Con horarios reales." />
      <Zoom start={50}>
        <div style={{ fontSize: 26, color: C.inkSoft }}>«{a.question}»</div>
        <div style={{ fontSize: 38, fontWeight: 700, lineHeight: 1.3, marginTop: 10 }}>
          {lead(a.answer)}
        </div>
      </Zoom>
      {f > 80 ? (
        <div
          style={{
            position: 'absolute',
            left: v ? 70 : 820,
            top: v ? 1690 : 850,
            fontSize: 36,
            fontWeight: 700,
            color: C.white,
            opacity: ease(f, 80, 92),
          }}
        >
          En castellano, en català o in English.
        </div>
      ) : null}
    </Fade>
  );
}

// ── 6 · La prueba: lee qué estaciones nombra el aviso ────────────────────────────────────────
export const PROOF = 210;
const R2 = ['Calafell', 'Sitges', 'Castelldefels', 'Gavà', 'Sants', 'Pg. de Gràcia'];
const R7 = ['Fabra i Puig', 'Montcada', 'Cerdanyola', 'Cerdanyola Univ.'];
export function Proof() {
  const f = useCurrentFrame();
  const r7Alert = ALERTS.find((a) => a.id === R7_WORKS_ID)!;
  const castell = ALERTS.find((a) => a.id === AFFECTS_ID)!;
  const phase = f < 100 ? 0 : 1;
  const red = ease(f, 12, 36);
  const green = ease(f, 108, 132);
  const v = useV();
  return (
    <Fade dur={PROOF} bg={C.paper}>
      <div
        style={{
          position: 'absolute',
          left: v ? 70 : 110,
          top: v ? 110 : 60,
          width: v ? 940 : 1700,
        }}
      >
        <Title key={phase} color={C.ink} size={v ? 72 : 66}>
          {phase === 0 ? (
            <>
              ¿Cómo lo sabe? <span style={{ color: C.red }}>Lee dónde es cada aviso.</span>
            </>
          ) : (
            <>
              Este sí <span style={{ color: C.green }}>pasa por tu viaje.</span>
            </>
          )}
        </Title>
      </div>
      <div
        key={`alert${phase}`}
        style={{
          position: 'absolute',
          left: v ? 70 : 110,
          top: v ? 360 : 190,
          width: v ? 940 : 1700,
          background: C.white,
          borderRadius: 20,
          padding: '22px 28px',
          fontSize: 32,
          color: C.ink,
          lineHeight: 1.35,
          boxShadow: '0 10px 30px rgba(10,16,80,0.08)',
          display: 'flex',
          flexDirection: v ? 'column' : 'row',
          gap: v ? 8 : 18,
          alignItems: v ? 'flex-start' : 'center',
        }}
      >
        <span style={{ fontSize: 22, color: C.inkSoft, whiteSpace: 'nowrap' }}>Aviso de Renfe</span>
        <span>«{lead(phase === 0 ? r7Alert.text : castell.text)}»</span>
      </div>
      <svg
        width={v ? 1080 : 1920}
        height={v ? 760 : 520}
        style={{ position: 'absolute', top: v ? 640 : 360, left: 0 }}
      >
        <LineDiagram
          v={v}
          y={v ? 170 : 110}
          stations={R2}
          label="Tu viaje · R2"
          hi={phase === 1 ? [0, 5] : null}
          hiColor={C.green}
          hiT={green}
          mark={phase === 1 ? 2 : null}
        />
        <LineDiagram
          v={v}
          y={v ? 520 : 330}
          stations={R7}
          label="R7"
          hi={[0, 3]}
          hiColor={C.red}
          hiT={phase === 0 ? red : 0.2}
          mark={null}
        />
      </svg>
      {phase === 0 ? (
        <FloatCard start={40} style={{ right: v ? 70 : 110, bottom: v ? 140 : 50 }}>
          <div style={{ fontSize: 30, color: C.inkSoft }}>Es en la R7, no en tu viaje</div>
          <div style={{ fontSize: 56, fontWeight: 800 }}>No te molesta.</div>
        </FloatCard>
      ) : (
        <FloatCard start={135} style={{ right: v ? 70 : 110, bottom: v ? 140 : 50 }}>
          <div style={{ fontSize: 30, color: C.inkSoft }}>Castelldefels está en tu viaje</div>
          <div style={{ fontSize: 56, fontWeight: 800 }}>Te avisa.</div>
        </FloatCard>
      )}
    </Fade>
  );
}

function LineDiagram({
  v,
  y,
  stations,
  label,
  hi,
  hiColor,
  hiT,
  mark,
}: {
  v: boolean;
  y: number;
  stations: string[];
  label: string;
  hi: [number, number] | null;
  hiColor: string;
  hiT: number;
  mark: number | null;
}) {
  const x0 = v ? 140 : 420;
  const x1 = v ? 900 : 1640;
  const labelY = (i: number) => (v && i % 2 === 1 ? y - 46 : y + 66);
  const x = (i: number) => x0 + ((x1 - x0) * i) / (stations.length - 1);
  return (
    <g fontFamily={FONT}>
      <text x={v ? 70 : 110} y={v ? y - 120 : y + 12} fontSize={38} fontWeight={800} fill={C.ink}>
        {label}
      </text>
      <line
        x1={x0}
        y1={y}
        x2={x1}
        y2={y}
        stroke={C.inkSoft}
        strokeOpacity={0.3}
        strokeWidth={12}
        strokeLinecap="round"
      />
      {hi ? (
        <line
          x1={x(hi[0])}
          y1={y}
          x2={x(hi[0]) + (x(hi[1]) - x(hi[0])) * hiT}
          y2={y}
          stroke={hiColor}
          strokeWidth={16}
          strokeLinecap="round"
        />
      ) : null}
      {stations.map((s, i) => (
        <g key={s}>
          <circle
            cx={x(i)}
            cy={y}
            r={mark === i ? 26 : 17}
            fill={mark === i ? C.orange : C.white}
            stroke={C.ink}
            strokeWidth={4}
          />
          <text
            x={x(i)}
            y={labelY(i)}
            fontSize={v ? 28 : 32}
            fontWeight={mark === i ? 800 : 500}
            textAnchor="middle"
            fill={C.ink}
          >
            {s}
          </text>
        </g>
      ))}
    </g>
  );
}

// ── 7 · Honestidad: si Renfe no responde, lo dice ────────────────────────────────────────────
export const HONEST = 150;
export function Honest() {
  const f = useCurrentFrame();
  const [title, status] = CARD_DOWN.split('\n');
  const v = useV();
  return (
    <Fade dur={HONEST} bg={C.navy}>
      <div
        style={{
          position: 'absolute',
          left: v ? 70 : 110,
          top: v ? 140 : 110,
          width: v ? 940 : 1700,
        }}
      >
        <Title size={v ? 72 : 76}>
          ¿Y si Renfe deja de dar datos?
          <br />
          <span style={{ color: C.turquoise }}>Te lo dice. Nunca un falso «todo en hora».</span>
        </Title>
      </div>
      <div
        style={{
          position: 'absolute',
          left: v ? 70 : 110,
          top: v ? 760 : 430,
          width: v ? 940 : 1300,
          background: C.tgBubble,
          color: C.white,
          borderRadius: 34,
          padding: '30px 38px',
          fontSize: 40,
          lineHeight: 1.35,
          opacity: ease(f, 20, 32),
          transform: `translateY(${(1 - ease(f, 20, 32)) * 30}px)`,
          boxShadow: `0 0 0 4px ${C.amber}`,
        }}
      >
        <b>{title}</b>
        <div style={{ marginTop: 10, fontSize: 46, fontWeight: 800 }}>{status}</div>
      </div>
      {f > 60 ? (
        <div
          style={{
            position: 'absolute',
            left: v ? 70 : 110,
            right: v ? 70 : 110,
            bottom: v ? 220 : 90,
            fontSize: 38,
            fontWeight: 600,
            color: 'rgba(255,255,255,0.85)',
            opacity: ease(f, 60, 72),
          }}
        >
          No es teórico: del 4 al 11 de diciembre, Renfe no respondió a {FEED.failed} de{' '}
          {String(FEED.polls).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} consultas del bot.
        </div>
      ) : null}
    </Fade>
  );
}

// ── 8 · También se integra con tu asistente de IA (MCP) ───────────────────────────────────────────────────
export const MCP_DUR = 165;
export function McpScene() {
  const f = useCurrentFrame();
  const qChars = Math.floor(ease(f, 10, 50, 0, MCP.question.length));
  const callsAt = 58;
  const v = useV();
  return (
    <Fade dur={MCP_DUR} bg={C.navy}>
      <div
        style={{
          position: 'absolute',
          left: v ? 50 : 90,
          top: v ? 520 : 300,
          width: v ? 980 : 1060,
          background: C.term,
          borderRadius: 24,
          boxShadow: '0 40px 100px rgba(0,0,0,0.5)',
          fontFamily: MONO,
          color: '#E6E8EF',
          padding: '26px 34px 34px',
        }}
      >
        <div style={{ display: 'flex', gap: 10, marginBottom: 22, alignItems: 'center' }}>
          {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
            <div key={c} style={{ width: 16, height: 16, borderRadius: 8, background: c }} />
          ))}
          <span style={{ marginLeft: 16, opacity: 0.6, fontSize: 22 }}>Claude Code</span>
        </div>
        <div
          style={{
            border: `1px solid ${C.termLine}`,
            borderRadius: 12,
            padding: '14px 18px',
            fontSize: 30,
            lineHeight: 1.4,
            fontFamily: FONT,
            minHeight: 130,
          }}
        >
          <span style={{ opacity: 0.6 }}>&gt; </span>
          {MCP.question.slice(0, qChars)}
        </div>
        {MCP.calls.map((c, i) =>
          f > callsAt + i * 12 ? (
            <div key={c.tool} style={{ marginTop: i === 0 ? 24 : 10, fontSize: 28 }}>
              <span style={{ color: C.green }}>●</span>{' '}
              <span style={{ color: C.turquoise, fontWeight: 700 }}>rodalies · {c.tool}</span>
              <span style={{ opacity: 0.6 }}>
                {' '}
                ({c.input['from']} → {c.input['to']})
              </span>
            </div>
          ) : null,
        )}
      </div>
      <div
        style={{
          position: 'absolute',
          left: v ? 70 : 90,
          top: v ? 120 : 90,
          width: v ? 940 : 1700,
        }}
      >
        <Title size={76}>
          También se integra
          <br />
          <span style={{ color: C.turquoise }}>con tu asistente de IA.</span>
        </Title>
      </div>
      <FloatCard
        start={96}
        style={{ left: v ? 160 : 1190, top: v ? 1070 : 340, width: v ? 760 : 660 }}
      >
        <div style={{ fontSize: 28, color: C.inkSoft }}>Lunes · Gavà → Sants · R2</div>
        <div style={{ fontSize: 76, fontWeight: 800, marginTop: 4, whiteSpace: 'nowrap' }}>
          07:47 → 08:04
        </div>
        <div style={{ fontSize: 26, color: C.inkSoft, marginTop: 8 }}>
          Sin incidencias en directo en ese tramo
        </div>
      </FloatCard>
      {f > 120 ? (
        <div
          style={{
            position: 'absolute',
            left: v ? 70 : 1200,
            top: v ? 1420 : 600,
            width: v ? 940 : 620,
            fontSize: 28,
            color: 'rgba(255,255,255,0.8)',
            lineHeight: 1.4,
            opacity: ease(f, 120, 132),
          }}
        >
          Claude y otros asistentes consultan Rodalies con las mismas herramientas que el bot
          (servidor MCP abierto):
          <div style={{ fontFamily: MONO, color: C.turquoise, marginTop: 8, fontSize: 26 }}>
            npx @rodalies-radar/mcp
          </div>
        </div>
      ) : null}
    </Fade>
  );
}

// ── 9 · Cierre ────────────────────────────────────────────────────────────────────────────────
export const CLOSE = 150;
export function Close() {
  const f = useCurrentFrame();
  const v = useV();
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
        <Logo size={160} />
        <div style={{ fontSize: 110, fontWeight: 800, letterSpacing: -3, marginTop: 26 }}>
          Rodalies Radar
        </div>
        <div style={{ fontSize: 44, fontWeight: 600, marginTop: 6, opacity: 0.92, maxWidth: 940 }}>
          Te avisa de tu tren antes de salir de casa.
        </div>
        <div
          style={{
            marginTop: 56,
            background: C.white,
            color: C.ink,
            borderRadius: 22,
            padding: '20px 36px',
            fontSize: v ? 38 : 44,
            fontWeight: 800,
            opacity: ease(f, 20, 32),
            transform: `scale(${0.94 + 0.06 * ease(f, 20, 32)})`,
          }}
        >
          {TELEGRAM_BOT ? (
            <>Pruébalo en Telegram: @{TELEGRAM_BOT}</>
          ) : (
            <>
              <span style={{ color: C.amber }}>★</span> github.com/schecop/rodalies-radar
            </>
          )}
        </div>
        <div
          style={{ fontSize: 30, marginTop: 20, opacity: ease(f, 30, 42) * 0.85, maxWidth: 900 }}
        >
          {TELEGRAM_BOT
            ? 'Código abierto: github.com/schecop/rodalies-radar'
            : 'Código abierto, con sus pruebas y sus fallos reales documentados.'}
        </div>
        <div
          style={{
            position: 'absolute',
            bottom: v ? 120 : 60,
            fontSize: 28,
            opacity: 0.75,
            maxWidth: 940,
          }}
        >
          Proyecto independiente, no oficial. Sin relación con Renfe ni con Rodalies de Catalunya.
        </div>
      </AbsoluteFill>
    </Fade>
  );
}
