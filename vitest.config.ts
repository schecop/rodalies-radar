import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Server tests run Postgres in-process (PGlite) and migrate it per test: ~1 s alone, up to
    // ~6 s when every file runs in parallel. Timeouts are for hangs, not for that.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    projects: [
      { extends: true, test: { name: 'core', root: 'packages/core' } },
      { extends: true, test: { name: 'server', root: 'apps/server' } },
      { extends: true, test: { name: 'mcp', root: 'packages/mcp' } },
    ],
  },
});
