# Demo video

Made as code with [Remotion](https://www.remotion.dev). The captions are editorial, and the product screens, numbers and tool outputs in it come from the real system: two takes of the script on real Telegram (`pnpm demo`: the unmodified bot, watcher and agent on a scripted feed built from the real timetable and Renfe's real alerts), a real Claude Code session with the MCP server on Renfe's live feeds, and the numbers from `pnpm demo:stats`. The takes are in `data/`.

The takes found three real failures (F39–F41), fixed and retaken before the final cut. The cut was then reworked from two rounds of cold-viewer reviews (six simulated first-time viewers, from a commuter to an engineering manager): it opens on the warning, follows one traveller, and enlarges every message that matters.

```bash
pnpm --filter @rodalies-radar/video render            # 16:9 MP4 → out/
pnpm --filter @rodalies-radar/video render:vertical   # 9:16 MP4 → out/
```

The music is licensed separately and is not in the repo: without it the video renders silent. `out/` is gitignored.
