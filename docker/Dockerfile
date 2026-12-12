FROM node:22-bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

WORKDIR /app
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/git-engine/package.json packages/git-engine/
COPY packages/agent-sdk/package.json packages/agent-sdk/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY examples/echo-agent/package.json examples/echo-agent/

RUN pnpm install
COPY . .
RUN pnpm build

FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
ENV DIDADI_DATA_DIR=/data

COPY --from=builder /app /app
VOLUME ["/data"]
EXPOSE 4000

CMD ["node", "apps/server/dist/index.js"]
