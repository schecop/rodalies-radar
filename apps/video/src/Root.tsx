import { Composition, Series } from 'remotion';
import {
  Ask,
  ASK,
  Close,
  CLOSE,
  Honest,
  HONEST,
  Hook,
  HOOK,
  MCP_DUR,
  McpScene,
  Pain,
  PAIN,
  Proof,
  PROOF,
  Save,
  SAVE,
  Watch,
  WATCH,
} from './scenes.tsx';
import { Music } from './Music.tsx';
import { FPS, H, W } from './theme.ts';

const SCENES = [
  [Hook, HOOK],
  [Pain, PAIN],
  [Proof, PROOF],
  [Save, SAVE],
  [Watch, WATCH],
  [Ask, ASK],
  [Honest, HONEST],
  [McpScene, MCP_DUR],
  [Close, CLOSE],
] as const;

export const TOTAL = SCENES.reduce((n, [, d]) => n + d, 0);

/** Where each scene starts, to dip the music under the scenes with the most text. */
const startOf = (scene: unknown) => {
  let at = 0;
  for (const [s, d] of SCENES) {
    if (s === scene) return [at, at + d] as [number, number];
    at += d;
  }
  throw new Error('scene not in the video');
};
const READING = [startOf(Ask), startOf(McpScene)];

function Video() {
  return (
    <>
      <Music total={TOTAL} reading={READING} />
      <Series>
        {SCENES.map(([Scene, d], i) => (
          <Series.Sequence key={i} durationInFrames={d}>
            <Scene />
          </Series.Sequence>
        ))}
      </Series>
    </>
  );
}

export function Root() {
  return (
    <>
      <Composition
        id="RodaliesRadar"
        component={Video}
        durationInFrames={TOTAL}
        fps={FPS}
        width={W}
        height={H}
      />
      {/* 9:16 for Reels, Shorts and phones: same scenes and timing, stacked layout. */}
      <Composition
        id="RodaliesRadarVertical"
        component={Video}
        durationInFrames={TOTAL}
        fps={FPS}
        width={H}
        height={W}
      />
    </>
  );
}
