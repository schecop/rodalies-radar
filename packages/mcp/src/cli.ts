#!/usr/bin/env node
/**
 * `npx -y @rodalies-radar/mcp`: the MCP server over stdio, for Claude Code, Claude Desktop or
 * any MCP client. Logs go to stderr (stdout is the protocol).
 *
 * Env (all optional):
 *   RODALIES_MCP_CACHE_DIR   where the daily timetable zip is kept (default: OS temp dir)
 *   RODALIES_MCP_GTFS_FILE   a local GTFS zip instead of downloading Renfe's
 *   RODALIES_MCP_DEMO_URL    the demo's scripted feed (`pnpm demo`), instead of Renfe's live feeds
 */
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createRodaliesServer } from './server.ts';
import {
  cachedRenfeTimetable,
  DEFAULT_CACHE_DIR,
  demoLoaders,
  fileTimetable,
  renfeLive,
  type Loaders,
} from './sources.ts';

const env = process.env;
const timetable: Loaders['timetable'] = env.RODALIES_MCP_GTFS_FILE
  ? fileTimetable(env.RODALIES_MCP_GTFS_FILE)
  : cachedRenfeTimetable(env.RODALIES_MCP_CACHE_DIR ?? DEFAULT_CACHE_DIR);
const loaders: Loaders = env.RODALIES_MCP_DEMO_URL
  ? await demoLoaders(env.RODALIES_MCP_DEMO_URL, timetable)
  : { timetable, live: renfeLive, now: () => new Date() };

await createRodaliesServer(loaders).connect(new StdioServerTransport());
console.error(
  `rodalies-mcp ready${env.RODALIES_MCP_DEMO_URL ? ` (demo feed ${env.RODALIES_MCP_DEMO_URL})` : ''}`,
);
