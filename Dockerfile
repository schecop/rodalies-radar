# The server (poller + watcher + bot + agent + API) as one always-on process. Host-neutral:
# Fly.io, Railway, Render or a VPS. Postgres comes from DATABASE_URL.
FROM node:24-slim
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter @rodalies-radar/server... 
COPY packages/core packages/core
COPY apps/server apps/server
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
# The timetable zip is downloaded on first start into /app/data (mount a volume to keep it).
WORKDIR /app/apps/server
CMD ["node", "--import", "tsx", "src/main.ts"]
