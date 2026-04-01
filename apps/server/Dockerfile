FROM node:20-alpine AS base
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN pnpm install --frozen-lockfile

COPY packages/shared ./packages/shared
COPY apps/server ./apps/server

RUN pnpm --filter @copilot-remote/shared build && pnpm --filter @copilot-remote/server build

EXPOSE 8787
CMD ["pnpm", "--filter", "@copilot-remote/server", "start"]