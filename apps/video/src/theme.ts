/**
 * The video's identity, taken from the bot's avatar (apps/server/assets/telegram-avatar.png):
 * navy background, turquoise signal waves, orange only as a touch (it is the train's colour and
 * Rodalies' own: used sparingly so the video never reads as their branding).
 */
import { loadFont as loadInter } from '@remotion/google-fonts/Inter';
import { loadFont as loadMono } from '@remotion/google-fonts/JetBrainsMono';

const inter = loadInter('normal', {
  weights: ['400', '500', '600', '700', '800'],
  subsets: ['latin', 'latin-ext'],
});
const mono = loadMono('normal', {
  weights: ['400', '500', '700'],
  subsets: ['latin', 'latin-ext'],
});

export const FONT = inter.fontFamily;
export const MONO = mono.fontFamily;

export const C = {
  navy: '#0A1050',
  navyDeep: '#060B36',
  navySoft: '#141B66',
  turquoise: '#00F0D8',
  turquoiseDim: '#0FB5A6',
  orange: '#FF7A1A',
  paper: '#F3F1EC',
  ink: '#0B0F2E',
  inkSoft: '#4A4F6E',
  red: '#FF4D5E',
  green: '#2BD96B',
  amber: '#FFB020',
  white: '#FFFFFF',
  // Telegram iOS, dark (from the iPhone captures of 12 Dec 2026)
  tgBg: '#0E0E12',
  tgBubble: '#2A2A30',
  tgOut: '#7B5CF0',
  tgHeader: 'rgba(40,40,46,0.92)',
  tgButton: '#3A3A42',
  tgBlue: '#3A8DF5',
  tgMeta: 'rgba(255,255,255,0.55)',
  // Terminal
  term: '#0F1117',
  termLine: '#2A2E3A',
} as const;

export const FPS = 30;
export const W = 1920;
export const H = 1080;
