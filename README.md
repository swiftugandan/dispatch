# Dispatch — Local-First Agent Operations Board

Dispatch is an open-source, 12-factor agent Kanban board led by **Elena** (Chief of Staff) and four specialized actors (**Sora**, **Marcus**, **Devon**, **Nadia**). It runs **100% locally** with zero cloud accounts using Docker Compose—and deploys unchanged via multi-target OCI images to any container or Kubernetes platform through environment variables.

## Monorepo Architecture

```text
apps/
  web/         React 19 + Vite + Tailwind SPA (@dispatch/web)
  api/         Layered Express HTTP API: routes → services → @dispatch/db (@dispatch/api)
  worker/      Standalone Temporal Worker & activity runner (@dispatch/worker)
packages/
  contracts/   Isomorphic DTOs, Zod schemas, AppError, workflow contracts (@dispatch/contracts)
  platform/    Config, Pino secret-redacted logs, OTel traces, Prometheus metrics, Redis, S3, SSRF guard (@dispatch/platform)
  db/          Drizzle ORM schema, SQL migrations, advisory-locked migrator, repositories (@dispatch/db)
  workflows/   Pure deterministic Temporal workflows + pre-bundler (@dispatch/workflows)
  runtime/     LLM provider, unkernel/Node sandboxes, MCP vault/guard/OAuth/client, Elena & agent tools (@dispatch/runtime)
tests/
  unit/        Pure unit tests (vault, guard, SSRF, auth, sandbox, Drizzle schema, services)
  integration/ Layered API & backing-store integration tests (Postgres, Redis, MinIO)
  temporal/    Workflow pause/resume approval signal, retry classification & bundle tests
  e2e/         Playwright browser end-to-end smoke tests
```

Strict module boundaries are enforced in both TypeScript composite project references (`tsconfig.build.json`) and ESLint 10 flat-config import rules (`eslint.config.js`).

## Backing Services & Cloud Portability

| Subsystem | 100% Local Default | Cloud-Portable Swap (Env Vars Only) |
|---|---|---|
| **Durable State & Encrypted Vault** | PostgreSQL 17 + Drizzle ORM (`DATABASE_URL`) | Cloud SQL / Neon / RDS |
| **Auth** | Local Owner or salted `scrypt` (`AUTH_MODE`) | Same (signed `HttpOnly` session cookies) |
| **Durable Agent Orchestration** | Local Temporal Server + `AgentTaskWorkflow` | Temporal Cloud (`TEMPORAL_API_KEY`) |
| **Live SSE, Pub/Sub & Locks** | Redis 7 (`REDIS_URL`) | Upstash Redis (`UPSTASH_REDIS_REST_URL`) |
| **Task Workspace Artifacts** | MinIO (`OBJECT_STORAGE_ENDPOINT`) | AWS S3 / Cloudflare R2 / GCS HMAC |
| **Agent Code Sandbox** | `unkernel` (Linux Wasm VM) or Node.js (`SANDBOX_RUNTIME`) | Same |
| **LLM Inference** | Local OpenAI-compatible (Ollama / vLLM / llama.cpp) | Gemini (`LLM_PROVIDER=gemini`) |
| **Observability** | Pino JSON logs + Prometheus `/metrics` + Grafana LGTM (`--profile observability`) | Any OTLP collector & Prometheus scraper |

## Quickstart (100% Local)

```bash
git clone https://github.com/swiftugandan/dispatch.git
cd dispatch
cp .env.example .env

# Boot PostgreSQL, Drizzle migrator, Redis, MinIO, Temporal, Ollama, Dispatch API & Worker
docker compose --profile ollama up --build

# Pull a local tool-calling model (in a second terminal)
docker compose exec ollama ollama pull qwen2.5-coder:14b

# Optional: add local Grafana LGTM + OpenTelemetry Collector (http://localhost:3005)
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318 docker compose --profile ollama --profile observability up --build
```

Open **http://localhost:3000** for the landing page (the board lives at **http://localhost:3000/workspace**), **http://localhost:8233** for the Temporal Workflow UI, **http://localhost:9001** for the MinIO Console, and **http://localhost:3005** for Grafana LGTM when `--profile observability` is active.

## Agent code sandbox

Agents run Python, JavaScript and TypeScript through `SANDBOX_RUNTIME`. Both modes need Node.js 24 or newer on the worker (the unkernel VM uses WebAssembly JSPI, which Node 22 lacks).

- `unkernel` (default) boots an Alpine Linux VM per task. The VM needs a prebuilt guest image that carries Python 3, Node, npm and jq. The Docker image builds it for you and sets `SANDBOX_IMAGE_DIR=/opt/sandbox-image`. Outside Docker, run `npm run build:sandbox-image` once (needs network, about 10 seconds) and set `SANDBOX_IMAGE_DIR=.sandbox-image`. Each task boots from a throwaway overlay, so tasks cannot change the image or each other. Without an image the VM has no Python or Node and the worker logs a warning.
- `node` runs programs on the worker host with a scrubbed environment and a command allowlist. It needs `python3` and `node` in `/usr/local/bin`, `/usr/bin` or `/bin`; the worker Docker image installs `python3` for this.

`tests/integration/sandbox.test.ts` runs real programs through both modes.

## Multi-Target OCI Builds & Process Roles

`Dockerfile` produces hardened non-root (`uid 10001`) images from a single build graph:
- `--target migrate` (`DISPATCH_ROLE=migrate`): One-shot advisory-locked Drizzle migration runner (`pg_advisory_lock`).
- `--target runtime-api` (`DISPATCH_ROLE=api`): Serves the React SPA, `/runtime-config.js`, `/api/health`, `/api/ready`, board REST APIs, SSE streams (`Last-Event-ID` reconnect), and MCP OAuth routes.
- `--target runtime-worker` (`DISPATCH_ROLE=worker`): Runs the Temporal worker with pre-bundled workflows (`packages/workflows/dist/temporal-workflow-bundle.js`).
- `--target runtime-all` (`DISPATCH_ROLE=all`, default): Unified local dev / single-container deployment.

## Verification & Development Commands

```bash
npm run dev               # Run unified monorepo dev server (Vite + API + Worker) on :3000
npm run lint              # TypeScript typecheck across all workspaces
npm run lint:code         # ESLint 10 + architectural module-boundary checks
npm run build             # Composite package builds + Vite SPA + Temporal workflow bundle
npm run db:generate       # Generate Drizzle SQL migrations from packages/db/src/schema.ts
npm run db:migrate        # Run advisory-locked Drizzle migrations
npm test                  # Run unit, integration, and Temporal workflow test suites
npm run test:e2e          # Run Playwright E2E smoke suite
```

## Licensing

Dispatch is licensed under the **MIT License**. See `THIRD_PARTY_NOTICES.md` for third-party license notices, including the **GPL-2.0-only** notice for the bundled `unkernel` Linux Wasm kernel binary.
