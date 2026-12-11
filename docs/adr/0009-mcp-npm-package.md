# ADR-0009: MCP server through a published npm package of `packages/core`

- **Date:** 2026-12-09
- **Status:** accepted

## Context
reforma-digital (open source) hosts MCP servers for Spanish public and civic data, each a thin package
in its monorepo, deployed on Vercel. A Rodalies server there would give any MCP client the same
timetable and incident tools the bot uses. The tools already live in `packages/core`, pure and tested
against recorded fixtures; the question is how reforma-digital gets that code without it forking.

## Decision
Publish `packages/core` to npm as `@rodalies-radar/core` (built JS plus `.d.ts`, version 0.1.0).
reforma-digital gets a thin `packages/rodalies` that depends on it, loads the static GTFS lazily in
memory, fetches the real-time feeds on demand, and registers `MCP_TOOLS` (`find_station`,
`departures`, `plan_journey`, `line_status` and the new `line_alerts`) with core's own JSON Schemas.

What changed in this repo to make that possible:
- The zip-streaming loader moved from `apps/server/src/gtfs.ts` into core
  (`loadTimetableFromZip`, `fetchStaticGtfs`); the server keeps its file rotation, worker and nightly
  diff and calls the core function, so the bot behaves as before.
- `line_alerts` is new in core, with the same relevance rule as the warnings. `AGENT_TOOLS` is
  unchanged, so bot evals do not move; `MCP_TOOLS` is the MCP list and `runTool` takes an optional
  tool list.
- `tsconfig.build.json` and `publishConfig`: workspace consumers still import `src/`; the tarball
  exports `dist/`.
- (11 Dec, 0.1.1) GTFS-RT is decoded with `protobufjs` from the official `.proto` instead of
  `gtfs-realtime-bindings`, which ships `protobufjs-cli` (jsdoc, lodash, two deprecated packages) as a
  runtime dependency. Same output on the recorded and the live feeds; the consumer's lockfile grows by
  53 lines instead of about 480.
- (11 Dec, 0.1.4) `MCP_TOOLS_ES`: the same tools with descriptions and parameter help in Spanish, as
  reforma-digital's other servers have. The bot keeps the English texts.

## Alternatives considered
- **Copy or port the tools into reforma-digital:** two copies of the relevance rules and timetable
  logic that keep needing fixes (FAILURES.md); they would drift, and every fix
  would be made twice. Also unreviewable for the maintainers as a one-off dump.
- **A package that proxies to our server (HTTP):** reforma-digital would depend on our uptime, our
  Postgres-backed bot process and our Renfe polling, and would route every call through a host we pay
  for. It also couples a public catalogue to a personal project's availability.
- **Vendor the built `dist/` in their repo:** same drift problem, plus generated code in review.

## Consequences
- One source of truth: the bot and the MCP run the same tested code; a fix in core reaches both.
- reforma-digital applies a 7-day `minimumReleaseAge` and does not grant exceptions (their #111): a
  new core version is installable there 7 days after publishing, so the MCP lags the bot by at least a
  week, and the PR is opened only once the version is old enough. Core's public API (the tool list,
  `ToolContext`, the loaders) is now a contract: change it with a version bump.
- Published under MIT by Pablo (npm org `rodalies-radar`): 0.1.0 to 0.1.3 on 11 Dec 2026, fixing what
  two reviews of the reforma-digital contribution found (dates outside the timetable or impossible,
  cancelled trains counted as running, the R2S/R2 relabel of F38).
- Revisit if a second consumer appears (then a separate repo for the package) or if the memory of the
  in-process timetable (466–480 MB peak while loading, ~340 MB after, measured locally) is a problem
  for their hosting.
