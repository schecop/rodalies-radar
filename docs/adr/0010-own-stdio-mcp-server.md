# ADR-0010: Our own stdio MCP server, next to the one reforma-digital hosts

- **Date:** 2026-12-11
- **Status:** accepted

## Context
ADR-0009 publishes `packages/core` so reforma-digital can host a Rodalies MCP server. That server is
theirs: it goes live when their maintainer accepts the PR (not before 18 Dec, because of their 7-day
rule for new npm versions), on their deployment. Meanwhile, anyone who finds this repository (the demo
video ends on it) has no way to use the tools from their own agent. renfe-cli sets the precedent:
its author ships the tool from his own repository, and reforma-digital hosts an MCP port of it; both
coexist.

## Decision
`packages/mcp`, published as `@rodalies-radar/mcp`: a local MCP server over stdio
(`npx -y @rodalies-radar/mcp`), with core's `MCP_TOOLS` (English descriptions; reforma uses the
Spanish ones). Its data layer follows reforma's package (same author): the timetable loaded lazily
and refreshed at 05:15 Madrid, live feeds on demand with a 30 s cache and one request in flight, a
10 min pause after a 403/429, and a feed older than 3 min reported as unavailable. One addition: the
day's timetable zip is cached on disk, so restarting the client does not download its ~16 MB again.

For the demo video, `RODALIES_MCP_DEMO_URL` reads `pnpm demo`'s scripted feed and follows its clock,
and `RODALIES_MCP_GTFS_FILE` reads a local zip.

## Alternatives considered
- **Wait for reforma-digital:** the tools would only be usable through a third party's deployment,
  on their schedule; the repository would advertise something it does not contain.
- **Our own hosted HTTP server:** a process and a host to pay for, and Renfe polled from one IP for
  every user. Stdio runs on each user's machine, with each user's own gentle request rate.
- **A CLI, like renfe-cli:** agents can call it through a shell, but MCP gives them typed tools with
  schemas and read-only annotations, with no shell access needed. A CLI can come later on the same core.

## Consequences
- Two servers on the same core: a fix in core reaches both with a version bump. The data layers are
  near copies; if they drift, move the shared part into core.
- Cold start ~3 s with the zip on disk (measured 11 Dec against Renfe's live feeds); the first run
  downloads the zip.
- Publishing `@rodalies-radar/mcp` needs Pablo's npm account, like core.
