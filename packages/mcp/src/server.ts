/**
 * The MCP server: @rodalies-radar/core's five read-only tools (the bot's, minus `my_trips`,
 * which needs a user), with the data sources of `sources.ts`.
 */
import { fromJsonSchema, McpServer, type JsonSchemaType } from '@modelcontextprotocol/server';
import { MCP_TOOLS, runTool } from '@rodalies-radar/core';
import { createSources, TimetableUnavailable, type Loaders } from './sources.ts';

export const VERSION = '0.1.0';

const INSTRUCTIONS = `Rodalies de Catalunya (Barcelona commuter rail): find stations, list departures and plan journeys on Renfe's timetable, and check a line or a section with its live incidents and planned works.
Unofficial, not affiliated with Renfe or Rodalies de Catalunya: it uses Renfe's open data (GTFS timetable and GTFS-RT feeds).

- Stations take a Spanish or Catalan name ("Sants", "Pl. Catalunya") or a Renfe id. A city ("Barcelona") as destination means any of its stations. Use find_station when in doubt.
- Times are Madrid time; dates YYYY-MM-DD. The timetable covers the weeks Renfe publishes: outside them the tool says so instead of guessing.
- Live data can be unavailable. The result then says so ("live_data: unavailable", since when): never read that as "no incidents" or assume trains run on time.
- Replacement buses are not in the timetable: a works notice may say another service is used.
- Alerts are Renfe's text, in Spanish or Catalan. Live incidents are told apart from planned works by heuristics: the source does not label them.
- Answer in the user's language.`;

const SOURCE =
  'Source: Renfe open data (data.renfe.com): Cercanías timetable (GTFS) and real-time alerts and trip updates (GTFS-RT), licence CC BY 4.0 (creativecommons.org/licenses/by/4.0). Credit it when using the data. Processed with @rodalies-radar/core; unofficial server, not affiliated with Renfe or Rodalies de Catalunya.';

const TITLES: Record<string, string> = {
  find_station: 'Find stations',
  departures: 'Departures from a station',
  plan_journey: 'Plan a journey',
  line_status: 'Line status',
  line_alerts: 'Alerts on a line or section',
};

/** Only `find_station` does not use live data: no need to ask Renfe for it. */
const NO_LIVE = new Set(['find_station']);

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

export function createRodaliesServer(loaders: Loaders): McpServer {
  const sources = createSources(loaders);

  /** Core's result as JSON. A data error says what it is; anything else only its name. */
  async function call(name: string, args: Record<string, unknown>) {
    try {
      const ctx = await sources.context(!NO_LIVE.has(name));
      const { result, isError } = runTool(name, args, ctx, MCP_TOOLS);
      const warning = sources.timetableWarning();
      const body = warning ? { ...(result as object), timetable_warning: warning } : result;
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(body, null, 2) },
          { type: 'text' as const, text: SOURCE },
        ],
        isError,
      };
    } catch (error) {
      const body =
        error instanceof TimetableUnavailable
          ? { type: 'timetable_unavailable', message: error.message }
          : {
              type: 'internal',
              message: `unexpected internal error: ${error instanceof Error ? error.name : 'Error'}`,
            };
      return { content: [{ type: 'text' as const, text: JSON.stringify(body) }], isError: true };
    }
  }

  const server = new McpServer(
    { name: 'rodalies', title: 'Rodalies de Catalunya', version: VERSION },
    { instructions: INSTRUCTIONS },
  );
  for (const tool of MCP_TOOLS) {
    const title = TITLES[tool.name];
    if (!title) throw new Error(`missing title for tool ${tool.name}`);
    server.registerTool(
      tool.name,
      {
        title,
        description: tool.description,
        inputSchema: fromJsonSchema<Record<string, unknown>>(tool.inputSchema as JsonSchemaType),
        annotations: READ_ONLY,
      },
      (args) => call(tool.name, args),
    );
  }
  return server;
}
