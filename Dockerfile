# syntax=docker/dockerfile:1.7

# Stage 1: Install full workspace dependencies, compile TypeScript packages, build Vite SPA,
# and pre-bundle deterministic Temporal workflows.
# Node 24 or newer is required at runtime: the unkernel Wasm sandbox needs WebAssembly JSPI
# (WebAssembly.Suspending / promising), which Node 22's V8 does not provide even with a flag.
FROM node:24-bookworm-slim AS builder
WORKDIR /app

RUN corepack enable

COPY package.json package-lock.json* pnpm-lock.yaml* pnpm-workspace.yaml turbo.json ./
COPY tsconfig.base.json tsconfig.json tsconfig.build.json ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/platform/package.json ./packages/platform/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/workflows/package.json ./packages/workflows/package.json
COPY packages/runtime/package.json ./packages/runtime/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN if [ -f pnpm-lock.yaml ]; then \
      pnpm install --frozen-lockfile; \
    elif [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

COPY packages ./packages
COPY apps ./apps
COPY server.ts ./

RUN npm run build

# Prebuild the sandbox guest (Alpine + Python + Node) for the unkernel runtime. Needs network at
# build time only; at run time sandboxes boot it with a throwaway overlay and no network.
RUN node packages/runtime/dist/buildSandboxImage.js /opt/sandbox-image

# Stage 2: Install production-only dependencies (glibc for @temporalio/worker Rust Core & unkernel Wasm)
FROM node:24-bookworm-slim AS prod-deps
WORKDIR /app

RUN corepack enable

COPY package.json package-lock.json* pnpm-lock.yaml* pnpm-workspace.yaml ./
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/platform/package.json ./packages/platform/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY packages/workflows/package.json ./packages/workflows/package.json
COPY packages/runtime/package.json ./packages/runtime/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN if [ -f pnpm-lock.yaml ]; then \
      pnpm install --prod --frozen-lockfile && pnpm store prune; \
    elif [ -f package-lock.json ]; then \
      npm ci --omit=dev --no-audit --no-fund && npm cache clean --force; \
    else \
      npm install --omit=dev --no-audit --no-fund && npm cache clean --force; \
    fi

# Stage 2b: Slim API-only production dependencies (prunes worker-only unkernel Wasm & Temporal Rust Core binaries)
FROM prod-deps AS prod-deps-api
RUN rm -rf /app/node_modules/unkernel \
    /app/node_modules/@temporalio/worker \
    /app/node_modules/@temporalio/core-bridge* \
    /app/node_modules/.pnpm/unkernel* \
    /app/node_modules/.pnpm/@temporalio+worker* \
    /app/node_modules/.pnpm/@temporalio+core-bridge*

# Stage 3: Shared hardened non-root runtime base (compiled dist/ artifacts only, zero TypeScript sources)
FROM node:24-bookworm-slim AS runtime-base

LABEL org.opencontainers.image.title="Dispatch" \
      org.opencontainers.image.description="100% local-first, 12-factor agent Kanban board powered by Temporal, PostgreSQL, Redis, Forgejo and unkernel" \
      org.opencontainers.image.source="https://github.com/swiftugandan/dispatch" \
      org.opencontainers.image.licenses="MIT AND GPL-2.0-only"

ENV NODE_ENV=production \
    PORT=3000 \
    METRICS_PORT=9090 \
    METRICS_HOST=127.0.0.1

WORKDIR /app

RUN groupadd --gid 10001 dispatch \
    && useradd --uid 10001 --gid 10001 --home-dir /tmp --shell /usr/sbin/nologin dispatch

COPY --chown=10001:10001 package.json THIRD_PARTY_NOTICES.md ./
COPY --chown=10001:10001 packages/contracts/package.json ./packages/contracts/package.json
COPY --chown=10001:10001 packages/platform/package.json ./packages/platform/package.json
COPY --chown=10001:10001 packages/db/package.json ./packages/db/package.json
COPY --chown=10001:10001 packages/workflows/package.json ./packages/workflows/package.json
COPY --chown=10001:10001 packages/runtime/package.json ./packages/runtime/package.json
COPY --chown=10001:10001 apps/api/package.json ./apps/api/package.json
COPY --chown=10001:10001 apps/worker/package.json ./apps/worker/package.json
COPY --chown=10001:10001 apps/web/package.json ./apps/web/package.json

COPY --from=builder --chown=10001:10001 /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=builder --chown=10001:10001 /app/packages/platform/dist ./packages/platform/dist
COPY --from=builder --chown=10001:10001 /app/packages/db/dist ./packages/db/dist
COPY --from=builder --chown=10001:10001 /app/packages/db/migrations ./packages/db/migrations
COPY --from=builder --chown=10001:10001 /app/packages/workflows/dist ./packages/workflows/dist
COPY --from=builder --chown=10001:10001 /app/packages/runtime/dist ./packages/runtime/dist

# Target A: One-shot advisory-locked Drizzle migration runner (init container / K8s Job)
FROM runtime-base AS migrate
ENV DISPATCH_ROLE=migrate
COPY --from=prod-deps-api --chown=10001:10001 /app/node_modules ./node_modules
USER 10001:10001
CMD ["node", "packages/db/dist/migrateCli.js"]

# Target B: Slim dedicated API + SPA runtime (zero unkernel Wasm or Temporal worker binaries)
FROM runtime-base AS runtime-api
ENV DISPATCH_ROLE=api
COPY --from=prod-deps-api --chown=10001:10001 /app/node_modules ./node_modules
COPY --from=builder --chown=10001:10001 /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=10001:10001 /app/apps/web/dist ./apps/web/dist
USER 10001:10001
EXPOSE 3000 9090
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const p=process.env.PORT||3000; fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/server.js"]

# Target C: Dedicated Temporal Worker runtime (with unkernel Wasm sandbox & Temporal Rust Core)
FROM runtime-base AS runtime-worker
ENV DISPATCH_ROLE=worker \
    PORT=3001 \
    SANDBOX_IMAGE_DIR=/opt/sandbox-image
# git checks out project repositories for each agent step. python3 serves the lean
# SANDBOX_RUNTIME=node mode; the unkernel guest carries its own.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder --chown=10001:10001 /opt/sandbox-image /opt/sandbox-image
COPY --from=prod-deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --from=builder --chown=10001:10001 /app/apps/worker/dist ./apps/worker/dist
USER 10001:10001
EXPOSE 3001 9090
HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "const p=process.env.PORT||3001; fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/worker/dist/server.js"]

# Target D (Default): Unified all-in-one 12-factor runtime (override role via DISPATCH_ROLE)
FROM runtime-base AS runtime-all
ENV DISPATCH_ROLE=all \
    SANDBOX_IMAGE_DIR=/opt/sandbox-image
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder --chown=10001:10001 /opt/sandbox-image /opt/sandbox-image
COPY --from=prod-deps --chown=10001:10001 /app/node_modules ./node_modules
COPY --chown=10001:10001 server.ts ./
COPY --from=builder --chown=10001:10001 /app/apps/api/dist ./apps/api/dist
COPY --from=builder --chown=10001:10001 /app/apps/worker/dist ./apps/worker/dist
COPY --from=builder --chown=10001:10001 /app/apps/web/dist ./apps/web/dist
USER 10001:10001
EXPOSE 3000 9090
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const p=process.env.PORT||3000; fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.ts"]
