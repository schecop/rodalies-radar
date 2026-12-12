/* global process, console */
// Renders chosen frames to out/frames/ with one bundle: `pnpm frames 100 385 875`.
// For reviewing a cut frame by frame without the full render.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';

const frames = process.argv.slice(2).map(Number);
const serveUrl = await bundle({ entryPoint: path.resolve('src/index.ts') });
const id = process.env.COMP ?? 'RodaliesRadar';
const composition = await selectComposition({ serveUrl, id });
mkdirSync('out/frames', { recursive: true });
for (const frame of frames) {
  const output = `out/frames/f${String(frame).padStart(4, '0')}.png`;
  await renderStill({ composition, serveUrl, frame, output, scale: 0.5 });
  console.log(output);
}
