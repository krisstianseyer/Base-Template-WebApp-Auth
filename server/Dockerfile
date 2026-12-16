# Production image for the Auth Template API.
# Built from the repo root so the pnpm workspace links @auth-template/shared:
#   docker build -f server/Dockerfile -t base-template-server .
FROM node:22-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

WORKDIR /app

# Workspace manifests first so dependency installation is cached.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY shared/package.json shared/
COPY server/package.json server/

RUN pnpm install --frozen-lockfile --filter @auth-template/server... --prod=false

COPY tsconfig.base.json ./
COPY shared shared
COPY server server

RUN pnpm --filter @auth-template/server build

# --- runtime ---------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Keep the same layout so the bundle's external imports resolve from node_modules.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/src/db/migrations ./server/dist/db/migrations
COPY --from=build /app/server/package.json ./server/package.json

USER node
EXPOSE 16010
# PORT is supplied by the platform; docker-compose/dev uses 16010.
CMD ["node", "server/dist/main.js"]
