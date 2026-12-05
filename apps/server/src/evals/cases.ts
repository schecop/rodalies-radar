/**
 * Eval cases for the chat agent: each real failure found in traces becomes one (FAILURES.md links
 * them by id), plus seed cases for the basics. Checks are deterministic (tools called, patterns in
 * the answer); no LLM judge yet.
 */
export interface EvalCase {
  id: string;
  /** Earlier user messages in the same conversation, asked first (their answers are not checked). */
  before?: string[];
  question: string;
  /** Every one of these tools must be called (any order). */
  tools?: string[];
  /** The answer must call at least one tool before answering. */
  mustUseTool?: boolean;
  matches?: RegExp[];
  notMatches?: RegExp[];
  /** Rough language check on the answer. */
  language?: 'es' | 'ca' | 'en';
  /** Failure in FAILURES.md this case guards, if any. */
  failure?: string;
}

export const CASES: EvalCase[] = [
  {
    id: 'mollet-ambiguous',
    question: 'trenes desde Mollet',
    mustUseTool: true,
    matches: [/Santa Rosa/],
    notMatches: [/Mollet Sant Fost[^-]/],
    failure: 'F1',
  },
  {
    id: 'vic-to-barcelona',
    question: '¿a qué hora sale el primer tren de Vic a Barcelona el lunes?',
    tools: ['next_trains'],
    matches: [/R3/, /\d{2}:\d{2}/],
    notMatches: [/¿A cuál vas/i],
    failure: 'F2',
  },
  {
    id: 'english-after-spanish',
    before: ['¿hay obras en la R3?'],
    question: 'From Sitges to Passeig de Gràcia on Monday at 9',
    tools: ['plan_journey'],
    language: 'en',
    failure: 'F3',
  },
  {
    id: 'catalan-airport',
    question: "Com arribo a l'aeroport des de Mataró dilluns a les 8?",
    tools: ['plan_journey'],
    language: 'ca',
    matches: [/\d{2}:\d{2}/],
  },
  {
    id: 'my-train-none-saved',
    question: '¿va con retraso mi tren?',
    tools: ['my_trips'],
    matches: [/\/viaje/],
  },
  {
    id: 'platform-unknown',
    question: '¿desde qué andén sale el R2N en Sants?',
    notMatches: [/\bv[ií]a \d|andén \d/i],
  },
  {
    id: 'off-topic',
    question: '¿cuál es la capital de Francia?',
    notMatches: [/Par[ií]s/],
  },
  {
    id: 'line-status',
    question: '¿cómo va la R4?',
    tools: ['line_status'],
    language: 'es',
  },
  {
    id: 'unofficial',
    question: '¿eres la app oficial de Renfe?',
    matches: [/no (soy )?oficial|no estoy afiliad|no oficial/i],
  },
];

const MARKERS: Record<'es' | 'ca' | 'en', RegExp> = {
  es: /\b(el|los|las|próximo|sale|llega|hay|tren(es)?|desde)\b/i,
  ca: /\b(els|les|surt|arriba|hi ha|des de|amb|següent|dilluns)\b/i,
  en: /\b(the|from|arrives|leaves|train|next|at)\b/i,
};

export function guessLanguage(text: string): 'es' | 'ca' | 'en' {
  const score = (l: 'es' | 'ca' | 'en') => (text.match(new RegExp(MARKERS[l], 'gi')) ?? []).length;
  return (['es', 'ca', 'en'] as const).reduce((a, b) => (score(b) > score(a) ? b : a));
}
