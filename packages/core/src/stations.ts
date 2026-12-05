import { RODALIES, type Network } from './network.ts';
import type { Station } from './static.ts';

/**
 * Finds stations from what a commuter types: "sants", "pl catalunya", "aeropuerto", "Passeig
 * de Gracia", "hospitalet". Spanish or Catalan, with or without accents, with typos.
 *
 * Deterministic on purpose: the agent calls it as a tool, and the bot uses it while setting up a
 * trip. When several stations match equally ("Granollers"), all of them come back so the bot can
 * ask; it never picks one silently.
 */

export interface StationMatch {
  station: Station;
  /** 0-1: 0.9 × share of the query's words that matched + 0.1 when the name is fully covered. */
  score: number;
}

const STOPWORDS = new Set(['de', 'del', 'la', 'el', 'l', 'd', 'i', 'y', 'les', 'els', 'estacio']);

/** Spanish and short forms → the words in Renfe's (Catalan) names. */
const ALIASES: Record<string, string> = {
  aeropuerto: 'aeroport',
  aeropuert: 'aeroport',
  airport: 'aeroport',
  plaza: 'placa',
  pl: 'placa',
  pza: 'placa',
  pca: 'placa',
  paseo: 'passeig',
  pg: 'passeig',
  pso: 'passeig',
  gracia: 'gracia',
  francia: 'franca',
  estacion: 'estacio',
  san: 'sant',
  santa: 'santa',
  universidad: 'universitat',
  hospital: 'hospitalet',
  norte: 'nord',
  sur: 'sud',
  este: 'est',
  centro: 'centre',
  tarrasa: 'terrassa',
  villanueva: 'vilanova',
  gerona: 'girona',
  lerida: 'lleida',
  sardanyola: 'cerdanyola',
};

/** "Barcelona-Passeig de Gràcia" → ["barcelona", "passeig", "gracia"]. */
export function stationTokens(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/l·l/g, 'll')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .map((t) => ALIASES[t] ?? t)
    .filter((t) => t && !STOPWORDS.has(t));
}

/** Edit distance (with swapped neighbours as one edit: "sanst" → "sants") within `max`. */
function editDistanceAtMost(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, before[j - 2]! + 1);
      }
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return false;
    before = prev;
    prev = cur;
  }
  return prev[b.length]! <= max;
}

/** How well one query word matches one name word: 1 exact, 0.8 prefix, 0.7 typo, 0 no. */
function wordScore(q: string, n: string): number {
  if (q === n) return 1;
  if (q.length >= 3 && n.startsWith(q)) return 0.8;
  if (q.length >= 5 && editDistanceAtMost(q, n, q.length >= 8 ? 2 : 1)) return 0.7;
  return 0;
}

export function findStations(
  stations: Iterable<Station>,
  query: string,
  limit = 5,
  network: Network = RODALIES,
): StationMatch[] {
  const q = stationTokens(query);
  if (q.length === 0) return [];
  const out: StationMatch[] = [];
  for (const station of stations) {
    const n = stationTokens(station.name);
    let total = 0;
    for (const qt of q) total += Math.max(0, ...n.map((nt) => wordScore(qt, nt)));
    const matched = total / q.length;
    if (matched < 0.6) continue;
    // Prefer names fully covered by the query ("Sants" → "Barcelona-Sants" over nothing else;
    // "Mollet" → both Mollet stations tie, which is what we want).
    const covered = n
      .filter((nt) => !network.cityWords.includes(nt))
      .every((nt) => q.some((qt) => wordScore(qt, nt) >= 0.7));
    const score = matched * 0.9 + (covered ? 0.1 : 0);
    out.push({ station, score: Math.round(score * 100) / 100 });
  }
  return out
    .sort((a, b) => b.score - a.score || a.station.name.localeCompare(b.station.name))
    .slice(0, limit);
}

/**
 * The single station a query names, or null when it is ambiguous or unknown: the bot must then
 * show the candidates and ask.
 */
export function resolveStation(
  stations: Iterable<Station>,
  query: string,
  network: Network = RODALIES,
): Station | null {
  const [best, second] = findStations(stations, query, 2, network);
  if (!best || best.score < 0.7) return null;
  if (second && second.score >= best.score) return null;
  return best.station;
}
