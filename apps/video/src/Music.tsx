/**
 * Background music. The track is licensed from Pixabay ("Ambient Presentation", Vivaleum) and
 * is not committed (the licence forbids redistributing it on its own): drop it at
 * public/music/ambient-presentation.mp3 to render with music; without it the video renders silent.
 *
 * The track is mastered loud (-10.5 LUFS), so it sits at ~-16 LUFS, a little lower while
 * there is dense text to read (the agent answers and the MCP terminal), and fades in and out.
 */
import { Audio, getStaticFiles, interpolate, staticFile } from 'remotion';
import { FPS } from './theme.ts';

const FILE = 'music/ambient-presentation.mp3';
const BASE = 0.62;
const READING = 0.45;

/** Frame ranges where the viewer is reading a lot: [start, end] of the scene in the Series. */
export function musicVolume(f: number, total: number, reading: [number, number][]): number {
  const fadeIn = interpolate(f, [0, FPS], [0, 1], { extrapolateRight: 'clamp' });
  const fadeOut = interpolate(f, [total - 3 * FPS, total - 1], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  let level = BASE;
  for (const [a, b] of reading) {
    const ramp = FPS / 2;
    const dip = Math.min(
      interpolate(f, [a - ramp, a], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      }),
      interpolate(f, [b - ramp, b], [1, 0], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      }),
    );
    level = Math.min(level, BASE - (BASE - READING) * dip);
  }
  return level * fadeIn * fadeOut;
}

export function Music({ total, reading }: { total: number; reading: [number, number][] }) {
  if (!getStaticFiles().some((f) => f.name === FILE)) return null;
  return <Audio src={staticFile(FILE)} volume={(f) => musicVolume(f, total, reading)} />;
}
