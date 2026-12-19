FROM node:24-alpine AS build
WORKDIR /app
# Toolchain for better-sqlite3 if no musl prebuild is available.
RUN apk add --no-cache python3 make g++ \
 && corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build \
 && pnpm prune --prod

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4321 \
    ASHKEEPER_SUPERVISED=1 \
    DATABASE_PATH=/app/data/ashkeeper.sqlite
# node_modules carries the better-sqlite3 binary built above, same base image (musl, Node ABI).
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Migrations are read from here at startup (cwd-relative, see src/db/index.ts).
COPY --from=build /app/src/db/migrations ./src/db/migrations
COPY package.json ./
# SQLite data (+ -wal/-shm sidecars) lives here; mount a volume over it.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 4321
VOLUME /app/data
CMD ["node", "dist/server/entry.mjs"]
