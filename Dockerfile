# syntax=docker/dockerfile:1.7

# Stage 1: Install full dependencies, build static Vite SPA, and pre-bundle Temporal workflows
FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY server ./server
COPY server.ts ./

RUN npm run build && npm run build:workflows

# Stage 2: Install production-only dependencies (glibc for @temporalio/worker Rust Core & unkernel Wasm)
FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi \
    && npm cache clean --force

# Stage 3: Hardened non-root runtime image (single OCI artifact for DISPATCH_ROLE=api|worker|all)
FROM node:22-bookworm-slim AS runtime

LABEL org.opencontainers.image.title="Dispatch" \
      org.opencontainers.image.description="100% local-first, 12-factor agent Kanban board powered by Temporal, PostgreSQL, Redis, MinIO/S3, and unkernel" \
      org.opencontainers.image.source="https://github.com/swiftugandan/dispatch" \
      org.opencontainers.image.licenses="MIT AND GPL-2.0-only"

ENV NODE_ENV=production \
    PORT=3000 \
    DISPATCH_ROLE=all \
    NODE_OPTIONS="--experimental-wasm-jspi"

WORKDIR /app

RUN groupadd --gid 10001 dispatch \
    && useradd --uid 10001 --gid 10001 --home-dir /tmp --shell /usr/sbin/nologin dispatch

COPY --from=prod-deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --from=builder --chown=10001:10001 /app/dist ./dist
COPY --chown=10001:10001 package.json tsconfig.json server.ts THIRD_PARTY_NOTICES.md ./
COPY --chown=10001:10001 server ./server
COPY --chown=10001:10001 src/shared ./src/shared

USER 10001:10001
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const p=process.env.PORT||3000; fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.ts"]
