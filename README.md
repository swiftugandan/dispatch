# Dispatch — Local-First Agent Operations Board

Dispatch is an open-source, 12-factor agent Kanban board led by **Elena** (Chief of Staff) and four specialized actors (**Sora**, **Marcus**, **Devon**, **Nadia**). It runs **100% locally** with zero cloud accounts using Docker Compose—and deploys unchanged as a single OCI container image to any serverless or Kubernetes platform via environment variables.

## Architecture

| Subsystem | 100% Local Default | Cloud-Portable Swap (Env Vars Only) |
|---|---|---|
| **Durable State & Encrypted Vault** | PostgreSQL 17 (`DATABASE_URL`) | Cloud SQL / Neon / RDS |
| **Auth** | Local Owner or salted `scrypt` (`AUTH_MODE`) | Same (signed `HttpOnly` session cookies) |
| **Durable Agent Orchestration** | Local Temporal Server + `AgentTaskWorkflow` | Temporal Cloud (`TEMPORAL_API_KEY`) |
| **Live SSE, Pub/Sub & Locks** | Redis 7 (`REDIS_URL`) | Upstash Redis (`UPSTASH_REDIS_REST_URL`) |
| **Task Workspace Artifacts** | MinIO (`OBJECT_STORAGE_ENDPOINT`) | AWS S3 / Cloudflare R2 / GCS HMAC |
| **Agent Code Sandbox** | `unkernel` (Linux Wasm VM) or Node.js (`SANDBOX_RUNTIME`) | Same |
| **LLM Inference** | Local OpenAI-compatible (Ollama / vLLM / llama.cpp) | Gemini (`LLM_PROVIDER=gemini`) |

## Quickstart (100% Local)

```bash
git clone https://github.com/swiftugandan/dispatch.git
cd dispatch
cp .env.example .env

# Boot PostgreSQL, Redis, MinIO, Temporal, Temporal UI, Ollama, Dispatch API & Worker
docker compose --profile ollama up --build

# Pull a local tool-calling model (in a second terminal)
docker compose exec ollama ollama pull qwen2.5-coder:14b
```

Open **http://localhost:3000** for Dispatch, **http://localhost:8233** for the Temporal Workflow UI, and **http://localhost:9001** for the MinIO Console.

### Using an Already-Running Host Ollama or Gemini
- **Host Ollama / LM Studio / vLLM:** Run `docker compose up --build` (without `--profile ollama`) and set `LOCAL_LLM_BASE_URL=http://host.docker.internal:11434/v1` in `.env`.
- **Gemini Cloud:** Set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY=...` in `.env`, then run `docker compose up --build`.

## Multi-Role 12-Factor Container

One OCI image (`Dockerfile`) runs both processes via `DISPATCH_ROLE`:
- `DISPATCH_ROLE=api`: Serves the React SPA, `/runtime-config.js`, `/api/health`, `/api/ready`, board REST APIs, SSE streams (`Last-Event-ID` reconnect), and MCP OAuth routes.
- `DISPATCH_ROLE=worker`: Runs the Temporal worker (`@temporalio/worker`) executing durable `AgentTaskWorkflow` activities, mid-run steering signals, and human MCP approval pauses.
- `DISPATCH_ROLE=all`: Runs both in one process for local development (`npm run dev`).

## Security Safeguards

- **Authentication:** Salted `crypto.scrypt` password hashes (`timingSafeEqual`), HMAC-SHA256 signed `HttpOnly; SameSite=Lax` session cookies, and Origin CSRF checks.
- **Credential Vault:** MCP OAuth tokens, Bearer tokens, and custom headers are encrypted at rest in PostgreSQL (`server_vault`) using HKDF-SHA256 + AES-256-GCM bound to `${ownerId}:${connectorId}` AAD.
- **SSRF & Offline Posture:** Private IPs and link-local metadata endpoints are blocked by default (`MCP_ALLOW_LOCAL_URLS=false`), and `OFFLINE_MODE=true` disables outbound web search/read tools.
- **Hardened Containers:** Non-root user (`uid 10001`), read-only root filesystem, `cap_drop: [ALL]`, `no-new-privileges`, bounded `tmpfs`, and ephemeral per-run sandboxes synced to S3/MinIO.

## Verification

```bash
npm test
npm run lint
npm run lint:code
npm run build
```

## Licensing

Dispatch is licensed under the **MIT License**. See `THIRD_PARTY_NOTICES.md` for third-party license notices, including the **GPL-2.0-only** notice for the bundled `unkernel` Linux Wasm kernel binary.
