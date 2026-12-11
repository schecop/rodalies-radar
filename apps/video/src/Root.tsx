import { Composition, Series } from 'remotion';
import {
  Agent,
  AGENT_DUR,
  Close,
  CLOSE,
  Feeds,
  FEEDS,
  Hook,
  HOOK,
  Insight,
  INSIGHT,
  LINE,
  LineWatch,
  MCP_DUR,
  McpScene,
  Pain,
  PAIN,
  Switch,
  SWITCH,
  Trip,
  TRIP,
} from './scenes.tsx';
import { FPS, H, W } from './theme.ts';

const SCENES = [
  [Hook, HOOK],
  [Pain, PAIN],
  [Feeds, FEEDS],
  [Switch, SWITCH],
  [Trip, TRIP],
  [Agent, AGENT_DUR],
  [LineWatch, LINE],
  [Insight, INSIGHT],
  [McpScene, MCP_DUR],
  [Close, CLOSE],
] as const;

export const TOTAL = SCENES.reduce((n, [, d]) => n + d, 0);

function Video() {
  return (
    <Series>
      {SCENES.map(([Scene, d], i) => (
        <Series.Sequence key={i} durationInFrames={d}>
          <Scene />
        </Series.Sequence>
      ))}
    </Series>
  );
}

export function Root() {
  return (
    <Composition
      id="RodaliesRadar"
      component={Video}
      durationInFrames={TOTAL}
      fps={FPS}
      width={W}
      height={H}
    />
  );
}
