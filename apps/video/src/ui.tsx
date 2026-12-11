/**
 * Building blocks. The Telegram chrome copies the iPhone captures of 12 Dec 2026 (dark mode):
 * header pill, round avatar, "Pinned Message" bar, grey bot bubbles, purple user bubbles.
 */
import type { CSSProperties, ReactNode } from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { C, FONT, MONO } from './theme.ts';

export const ease = (f: number, from: number, to: number, a = 0, b = 1) =>
  interpolate(f, [from, to], [a, b], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

export function useSpring(delay = 0, damping = 18) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return spring({ frame: frame - delay, fps, config: { damping, mass: 0.7 } });
}

/** Text typed character by character from `start`, at `cps` characters per second. */
export function Typed({
  text,
  start = 0,
  cps = 32,
  caret = true,
}: {
  text: string;
  start?: number;
  cps?: number;
  caret?: boolean;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const n = Math.max(0, Math.floor(((frame - start) / fps) * cps));
  const done = n >= text.length;
  return (
    <span>
      {text.slice(0, n)}
      {caret && (!done || Math.floor(frame / 15) % 2 === 0) ? (
        <span style={{ opacity: 0.9, marginLeft: 2, borderLeft: '3px solid currentColor' }}>
          &nbsp;
        </span>
      ) : null}
    </span>
  );
}
export const typedFrames = (text: string, cps = 32, fps = 30) =>
  Math.ceil((text.length / cps) * fps);

/** One line of on-screen copy, in the style of the reference: big, heavy, few words. */
export function Title({
  children,
  color = C.white,
  size = 64,
  style,
}: {
  children: ReactNode;
  color?: string;
  size?: number;
  style?: CSSProperties;
}) {
  const s = useSpring(0, 20);
  return (
    <div
      style={{
        fontFamily: FONT,
        fontWeight: 800,
        fontSize: size,
        letterSpacing: -1.5,
        lineHeight: 1.08,
        color,
        opacity: s,
        transform: `translateY(${(1 - s) * 24}px)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

// ── Telegram (iOS, dark) ──────────────────────────────────────────────────────────────────────

export const PHONE_W = 600;
export const PHONE_H = 1250;

export function Phone({
  children,
  pinned,
  clock = '07:14',
  style,
}: {
  children: ReactNode;
  pinned?: string | undefined;
  clock?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      style={{
        width: PHONE_W,
        height: PHONE_H,
        borderRadius: 86,
        background: '#000',
        padding: 16,
        boxShadow: '0 40px 120px rgba(0,0,0,0.55), 0 0 0 3px #2b2b33',
        ...style,
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: 72,
          overflow: 'hidden',
          background: C.tgBg,
          fontFamily: FONT,
        }}
      >
        <ChatWallpaper />
        <div
          style={{
            position: 'absolute',
            top: 18,
            left: 54,
            color: C.white,
            fontWeight: 600,
            fontSize: 26,
          }}
        >
          {clock}
        </div>
        <div
          style={{
            position: 'absolute',
            top: 14,
            left: '50%',
            width: 150,
            height: 42,
            marginLeft: -75,
            borderRadius: 30,
            background: '#000',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 70,
            left: 18,
            right: 18,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div
            style={{
              width: 74,
              height: 62,
              borderRadius: 31,
              background: C.tgHeader,
              color: C.white,
              fontSize: 34,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            ‹
          </div>
          <div
            style={{
              flex: 1,
              height: 62,
              borderRadius: 31,
              background: C.tgHeader,
              color: C.white,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 24 }}>Rodalies Radar</div>
            <div style={{ fontSize: 17, color: C.tgMeta }}>bot</div>
          </div>
          <Img src={staticFile('avatar.png')} style={{ width: 62, height: 62, borderRadius: 31 }} />
        </div>
        {pinned ? (
          <div
            style={{
              position: 'absolute',
              top: 146,
              left: 18,
              right: 18,
              height: 64,
              borderRadius: 32,
              background: C.tgHeader,
              color: C.white,
              display: 'flex',
              alignItems: 'center',
              padding: '0 26px',
              gap: 14,
            }}
          >
            <div style={{ width: 3, height: 40, background: C.white, borderRadius: 2 }} />
            <div style={{ overflow: 'hidden' }}>
              <div style={{ fontSize: 17, fontWeight: 600 }}>Pinned Message</div>
              <div
                style={{
                  fontSize: 17,
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                  overflow: 'hidden',
                }}
              >
                {pinned}
              </div>
            </div>
          </div>
        ) : null}
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 108,
            top: pinned ? 224 : 150,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-end',
            gap: 12,
            padding: '0 16px',
            overflow: 'hidden',
          }}
        >
          {children}
        </div>
        <div
          style={{
            position: 'absolute',
            bottom: 28,
            left: 18,
            right: 18,
            display: 'flex',
            gap: 12,
            alignItems: 'center',
          }}
        >
          <div
            style={{
              height: 58,
              padding: '0 22px',
              borderRadius: 29,
              background: C.tgBlue,
              color: C.white,
              fontWeight: 600,
              fontSize: 21,
              display: 'flex',
              alignItems: 'center',
            }}
          >
            ☰ Menu
          </div>
          <div
            style={{
              flex: 1,
              height: 58,
              borderRadius: 29,
              background: C.tgHeader,
              color: C.tgMeta,
              fontSize: 21,
              display: 'flex',
              alignItems: 'center',
              padding: '0 22px',
            }}
          >
            Message
          </div>
        </div>
      </div>
    </div>
  );
}

function ChatWallpaper() {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        opacity: 0.18,
        backgroundImage:
          'radial-gradient(circle at 20% 30%, #5b3fd0 0 2px, transparent 3px), radial-gradient(circle at 70% 60%, #3a2a90 0 2px, transparent 3px)',
        backgroundSize: '46px 46px, 64px 64px',
      }}
    />
  );
}

/** A Telegram bubble that pops in at `start` (frames, relative to the parent Sequence). */
export function Bubble({
  out = false,
  children,
  start = 0,
  time = '07:14',
  buttons,
  highlight,
}: {
  out?: boolean;
  children: ReactNode;
  start?: number;
  time?: string;
  buttons?: string[];
  highlight?: boolean;
}) {
  const frame = useCurrentFrame();
  const s = useSpring(start, 16);
  if (frame < start) return null;
  return (
    <div
      style={{
        alignSelf: out ? 'flex-end' : 'flex-start',
        maxWidth: '86%',
        transform: `translateY(${(1 - s) * 30}px) scale(${0.96 + 0.04 * s})`,
        opacity: s,
        transformOrigin: out ? 'bottom right' : 'bottom left',
      }}
    >
      <div
        style={{
          background: out ? C.tgOut : C.tgBubble,
          color: C.white,
          borderRadius: 26,
          padding: '14px 20px 10px',
          fontSize: 25,
          lineHeight: 1.3,
          whiteSpace: 'pre-wrap',
          boxShadow: highlight ? `0 0 0 3px ${C.turquoise}, 0 0 40px rgba(0,240,216,0.35)` : 'none',
        }}
      >
        {children}
        <div style={{ textAlign: 'right', fontSize: 15, color: C.tgMeta, marginTop: 4 }}>
          {time}
          {out ? ' ✓✓' : ''}
        </div>
      </div>
      {buttons ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
          {buttons.map((b) => (
            <div
              key={b}
              style={{
                flex: 1,
                background: C.tgButton,
                color: C.white,
                borderRadius: 18,
                padding: '12px 10px',
                textAlign: 'center',
                fontSize: 19,
                fontWeight: 600,
              }}
            >
              {b}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Bold the first line of a card like Telegram's <b>. */
export function CardText({ text }: { text: string }) {
  const [first, ...rest] = text.split('\n');
  return (
    <>
      <b>{first}</b>
      {'\n' + rest.join('\n')}
    </>
  );
}

/** "→ plan_journey · 2,8 s": the tool the agent called, under the answer. */
export function ToolChip({
  tools,
  ms,
  start = 0,
}: {
  tools: string[];
  ms?: number;
  start?: number;
}) {
  const s = useSpring(start, 20);
  const frame = useCurrentFrame();
  if (frame < start) return null;
  return (
    <div
      style={{
        alignSelf: 'flex-start',
        display: 'flex',
        gap: 8,
        opacity: s,
        transform: `translateX(${(1 - s) * -20}px)`,
      }}
    >
      {tools.map((t) => (
        <div
          key={t}
          style={{
            fontFamily: MONO,
            fontSize: 17,
            color: C.navyDeep,
            background: C.turquoise,
            borderRadius: 10,
            padding: '5px 12px',
            fontWeight: 700,
          }}
        >
          → {t}
        </div>
      ))}
      {ms ? (
        <div style={{ fontFamily: MONO, fontSize: 17, color: C.turquoise, padding: '5px 4px' }}>
          {(ms / 1000).toFixed(1).replace('.', ',')} s
        </div>
      ) : null}
    </div>
  );
}

/** A card that floats over a scene and sums up what the text says (reference: the ticket card). */
export function FloatCard({
  children,
  start = 0,
  style,
}: {
  children: ReactNode;
  start?: number;
  style?: CSSProperties;
}) {
  const s = useSpring(start, 14);
  const frame = useCurrentFrame();
  if (frame < start) return null;
  return (
    <div
      style={{
        position: 'absolute',
        background: C.white,
        color: C.ink,
        borderRadius: 26,
        padding: '22px 28px',
        fontFamily: FONT,
        boxShadow: '0 30px 80px rgba(0,0,0,0.35)',
        transform: `translateY(${(1 - s) * 40}px) rotate(${(1 - s) * -4 - 1.5}deg) scale(${0.9 + 0.1 * s})`,
        opacity: s,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** Two-state pill switch, "Web │ CLI" in the reference. Flips at `flipAt`. */
export function Toggle({ left, right, flipAt }: { left: string; right: string; flipAt: number }) {
  const frame = useCurrentFrame();
  const t = ease(frame, flipAt, flipAt + 10);
  return (
    <div
      style={{
        position: 'relative',
        display: 'flex',
        background: C.white,
        borderRadius: 60,
        padding: 8,
        fontFamily: FONT,
        fontWeight: 700,
        fontSize: 40,
        boxShadow: '0 20px 60px rgba(0,0,0,0.35)',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 8,
          bottom: 8,
          left: 8,
          width: 'calc(50% - 8px)',
          borderRadius: 52,
          background: C.navy,
          transform: `translateX(${t * 100}%)`,
        }}
      />
      {[left, right].map((label, i) => (
        <div
          key={label}
          style={{
            position: 'relative',
            width: 420,
            textAlign: 'center',
            padding: '22px 0',
            color: (i === 0 ? 1 - t : t) > 0.5 ? C.white : C.ink,
          }}
        >
          {label}
        </div>
      ))}
    </div>
  );
}

/** The live counter in the corner, as in the reference ("11 clics · 13 teclas"). */
export function Counter({
  parts,
}: {
  parts: { n: number | string; label: string; color?: string }[];
}) {
  return (
    <div
      style={{
        display: 'flex',
        gap: 22,
        background: C.navyDeep,
        color: C.white,
        borderRadius: 22,
        padding: '16px 26px',
        fontFamily: FONT,
        boxShadow: '0 16px 50px rgba(0,0,0,0.35)',
      }}
    >
      {parts.map((p) => (
        <div key={p.label} style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span style={{ fontSize: 44, fontWeight: 800, color: p.color ?? C.white }}>{p.n}</span>
          <span style={{ fontSize: 24, opacity: 0.8 }}>{p.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Logo({ size = 120 }: { size?: number }) {
  return (
    <Img
      src={staticFile('avatar.png')}
      style={{ width: size, height: size, borderRadius: size * 0.24 }}
    />
  );
}
