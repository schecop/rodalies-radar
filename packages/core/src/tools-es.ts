/**
 * The MCP tools with their descriptions and parameter help in Spanish, for Spanish-language MCP
 * clients (reforma-digital). Names, parameters, enum values and results stay as they are: only the
 * texts the model reads change. The bot keeps the English ones (MCP_TOOLS / AGENT_TOOLS), so its
 * evals do not move.
 */
import { MCP_TOOLS, type ToolDef } from './tools.ts';

interface Texts {
  description: string;
  params: Record<string, string>;
}

export const ES_TEXTS: Record<string, Texts> = {
  find_station: {
    description:
      'Busca estaciones de Rodalies por nombre (en castellano, en catalán o parcial). Devuelve las mejores coincidencias con las líneas que paran en cada una. Úsala cuando no esté claro el nombre de una estación.',
    params: { query: 'Nombre de la estación, p. ej. «Sants», «Pl. Catalunya»' },
  },
  departures: {
    description:
      'Salidas de una estación en un día de servicio, según el horario, con los retrasos, cancelaciones y avisos en directo de hoy. Si se pide un destino, cada fila para allí: to nombra esa parada y arrives es su llegada programada; towards es el destino final del tren, que puede ir más allá. Una sola llamada responde a próximos trenes, primer o último tren, el último de cualquier línea, trenes entre dos horas, cuántos hay y cada cuánto pasan. El resultado dice qué cubre (día, horas, líneas) y si hay más trenes antes o después de las filas mostradas. every_min solo aparece con intervalos iguales; si varían, gap_range_min da el mínimo y el máximo en minutos. Horas de Madrid.',
    params: {
      from: 'Estación de origen, por nombre o id, tal como la escribió el usuario',
      to: 'Solo trenes que paran después aquí (opcional). Una ciudad («Barcelona») vale por cualquiera de sus estaciones',
      line: 'Solo esta línea, p. ej. «R2S»; «R2» incluye R2, R2N y R2S (opcional)',
      date: 'Día de servicio AAAA-MM-DD tal como se pidió (opcional; sin él, el servicio en curso, también pasada la medianoche)',
      after:
        'HH:MM, inicio del intervalo (opcional; por defecto ahora si es hoy y el inicio del servicio otros días). Pasada la medianoche: «00:30»',
      before: 'HH:MM, fin del intervalo (opcional; por defecto el fin del servicio)',
      pick: 'Qué trenes del intervalo listar. next (por defecto): los más próximos. first / last: el primero / el último; sin after ni before cubren todo el día de servicio (primer tren, último tren, el último de cualquier línea). all: todos los del intervalo, del más temprano al más tardío (p. ej. «entre las 22 y las 23»)',
    },
  },
  plan_journey: {
    description:
      'Formas de ir de una estación a otra, directas o con un transbordo como máximo, por hora de llegada, con los retrasos y avisos en directo del tramo. Úsala para «cómo llego a X» o cuando el tren de siempre está cancelado o va con mucho retraso.',
    params: {
      from: 'Estación de origen, por nombre o id',
      to: 'Estación de destino, por nombre o id',
      date: 'AAAA-MM-DD (opcional)',
      time: 'HH:MM, salir a partir de esta hora (opcional)',
    },
  },
  line_status: {
    description:
      'Estado actual de una línea (o de todas): incidencias en directo y obras programadas que publica Renfe, y cuántos trenes van ahora con retraso o están cancelados.',
    params: { line: 'Línea, p. ej. «R2S», «R4». Sin ella, todas las líneas.' },
  },
  line_alerts: {
    description:
      'Incidencias en directo y obras programadas que publica Renfe, en dos listas. Se filtra por línea («R2S»; «R2» incluye R2, R2N y R2S), por tramo (from + to, en los dos sentidos: solo los avisos que tocan las líneas y estaciones entre ambas, como los avisos del bot) o por las dos cosas; sin filtro, toda la red. Los textos son los de Renfe, en castellano o en catalán. Si el tiempo real no está disponible, el resultado lo dice y no trae listas: nunca lo leas como «sin incidencias».',
    params: {
      line: 'Línea, p. ej. «R2S», «R4» (opcional)',
      from: 'Un extremo del tramo, estación por nombre o id (opcional; requiere to)',
      to: 'El otro extremo del tramo, estación por nombre o id (opcional; requiere from)',
    },
  },
};

type Schema = { properties?: Record<string, Record<string, unknown>> };

/** A tool with the Spanish texts. Throws if a tool or parameter has none, so a new one cannot ship in English by accident. */
function inSpanish(tool: ToolDef): ToolDef {
  const texts = ES_TEXTS[tool.name];
  if (!texts) throw new Error(`no Spanish texts for tool ${tool.name}`);
  const schema = tool.inputSchema as Schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties ?? {}).map(([key, prop]) => {
      const text = texts.params[key];
      if (!text) throw new Error(`no Spanish text for ${tool.name}.${key}`);
      return [key, { ...prop, description: text }];
    }),
  );
  return {
    ...tool,
    description: texts.description,
    inputSchema: { ...tool.inputSchema, properties },
  };
}

/** MCP_TOOLS with descriptions and parameter help in Spanish; same names, schemas and behaviour. */
export const MCP_TOOLS_ES: ToolDef[] = MCP_TOOLS.map(inSpanish);
