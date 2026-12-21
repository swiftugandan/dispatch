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
  platform/    Config, Pino secret-redacted logs, OTel traces, Prometheus metrics, Redis, SSRF guard (@dispatch/platform)
  db/          Drizzle ORM schema, SQL migrations, advisory-locked migrator, repositories (@dispatch/db)
  workflows/   Pure deterministic Temporal workflows + pre-bundler (@dispatch/workflows)
  runtime/     LLM provider, sandboxes, git workspaces & code hosts (Forgejo, GitHub), MCP, Elena & agent tools (@dispatch/runtime)
tests/
  unit/        Pure unit tests (vault, guard, SSRF, auth, sandbox, Drizzle schema, services)
  integration/ API, sandbox and code host contract tests (fake host; Forgejo and GitHub when configured)
  temporal/    Task and Chief workflow tests, including the real Temporal SDK wiring
  e2e/         Playwright smoke tests and a scripted stand-in LLM for full-stack runs
docs/
  design/shared-project-workspaces.md   How agents share a project through git, and why (decision records in section 4)
  troubleshooting.md                    Fixes for the problems people meet running the stack
```

Strict module boundaries are enforced in both TypeScript composite project references (`tsconfig.build.json`) and ESLint 10 flat-config import rules (`eslint.config.js`).

## Backing Services & Cloud Portability

| Subsystem | 100% Local Default | Cloud-Portable Swap (Env Vars Only) |
|---|---|---|
| **Durable State & Encrypted Vault** | PostgreSQL 17 + Drizzle ORM (`DATABASE_URL`) | Cloud SQL / Neon / RDS |
| **Auth** | Local Owner or salted `scrypt` (`AUTH_MODE`) | Same (signed `HttpOnly` session cookies) |
| **Durable Agent Orchestration** | Local Temporal Server + `AgentTaskWorkflow` | Temporal Cloud (`TEMPORAL_API_KEY`) |
| **Live SSE, Pub/Sub & Locks** | Redis 7 (`REDIS_URL`) | Upstash Redis (`UPSTASH_REDIS_REST_URL`) |
| **Project Workspaces** | Forgejo in the stack (`CODE_HOST=forgejo`) | Hosted Forgejo, or GitHub through a GitHub App (`CODE_HOST=github`) |
| **Agent Web Search** | SearXNG in the stack (`SEARCH_URL`), plus news and Hacker News | Any SearXNG instance; `OFFLINE_MODE=true` turns web access off |
| **Agent Code Sandbox** | `unkernel` (Linux Wasm VM) or Node.js (`SANDBOX_RUNTIME`) | Same |
| **LLM Inference** | Local OpenAI-compatible (Ollama / vLLM / llama.cpp) | Gemini (`LLM_PROVIDER=gemini`) |
| **Observability** | Pino JSON logs + Prometheus `/metrics` + Grafana LGTM (`--profile observability`) | Any OTLP collector & Prometheus scraper |

## Quickstart (100% Local)

```bash
git clone https://github.com/swiftugandan/dispatch.git
cd dispatch
npm run setup      # creates .env and fills every secret with a random value

# Boot PostgreSQL, migrations, Redis, Forgejo, Temporal, SearXNG, Ollama, Dispatch API & Worker
docker compose --profile ollama up --build

# Pull a local tool-calling model (in a second terminal)
docker compose exec ollama ollama pull qwen2.5-coder:14b

# Optional: a Forgejo Actions runner, so projects can require CI checks
docker compose --profile ollama --profile ci up --build

# Optional: add local Grafana LGTM + OpenTelemetry Collector (http://localhost:3005)
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318 docker compose --profile ollama --profile observability up --build
```

To use a hosted model instead of Ollama, set `LOCAL_LLM_BASE_URL`, `LOCAL_LLM_API_KEY`, `DEFAULT_CHIEF_MODEL` and `DEFAULT_WORKER_MODEL` in `.env` (any OpenAI-compatible endpoint, Azure OpenAI included) and leave out `--profile ollama`.

| URL | What it is |
|---|---|
| http://localhost:3000 | Landing page; the board is at http://localhost:3000/workspace |
| http://localhost:3100 | Forgejo: every project's repository, pull requests and checks. Sign in as `dispatch-admin` with `FORGEJO_ADMIN_PASSWORD` from `.env` |
| http://localhost:8233 | Temporal UI: one workflow per task, with its full history |
| http://localhost:3005 | Grafana LGTM, with `--profile observability` |

When something does not start or a change does not land, see [docs/troubleshooting.md](docs/troubleshooting.md).

## Projects, changes and landing

Every task belongs to a **project**, and every project is a git repository on the code host. Each owner gets a default project called Workspace; more can be added in Settings → Projects, for code, research or writing alike.

A specialist works on a branch named after the task (`dispatch/D-07`) in a throwaway checkout. Work is saved to the code host every few seconds while the agent runs ("Saved 3 s ago" on the card), so a worker that stops loses nothing; the next one resumes from the last save. When the turn ends, those saves become a single commit carrying the turn's summary, so the project's history reads one commit per turn, and the branch has a pull request, and Elena's review is recorded on it as the `dispatch/review` status. The card's **Changes** tab shows the diff, the checks and a link to the pull request; **Browse** shows the project's files.

A change **lands** when it merges into the project's main branch. Each project chooses when:

- **As soon as it is ready** (default): the change lands once Elena approves it and every required check passes.
- **After you approve**: Elena reviews first, then the card waits for you ("Waiting for you").

Tasks that change no files (a research answer, a plan) finish without a pull request. Writing is kept one sentence per line, so changes to prose diff cleanly.

If a change conflicts with main or a check fails, the task goes back to its agent with the details. After two failed attempts the card shows **Needs you**, with Try again, Take over (open the pull request yourself) and Discard.

When Elena plans work that builds on another open task, the new task **stacks** on it: it starts from that task's branch, and its pull request shows only its own changes. It lands after the task it builds on; Dispatch then retargets its pull request to main. If the earlier task is discarded, the stacked one asks you what to do. Elena also checks which files a new task will likely touch and warns when it overlaps with open work.

Task codes (`D-14`) are never reused, even after a card is deleted, so a code always points to one branch and one pull request.

### GitHub

Set `CODE_HOST=github`, `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (or `GITHUB_APP_PRIVATE_KEY_FILE`) and `GITHUB_ORG`. The GitHub App must be installed on the organisation with these repository permissions: Administration, Contents, Pull requests, Commit statuses and Webhooks (write); Checks, Actions and Metadata (read). Dispatch creates private repositories there, protects `main` with the required checks, and lands through auto-merge. Draft pull requests and branch protection on private repositories need a paid GitHub plan; without drafts, the pending review status still keeps work in progress from merging. A Dispatch without a public URL learns about changes by polling every 15 seconds; set `CODE_HOST_WEBHOOK_BASE_URL` to a public URL for instant updates.

## Plans

Put work in Backlog and choose **Ask Elena to triage**. Elena sizes each card. Work that one specialist can finish in one go goes straight to them. Anything larger, such as a feature with a spec, code, tests and docs, or a report with research, drafting and editing, becomes a **plan**: Elena splits it into two to eight steps and gives each to the right specialist. A plan starts with Sora, who researches what the brief takes for granted (how others solve it, the domain's rules and standards, known pitfalls, what the environment allows) on the web and writes her findings into the project; Elena may leave her out only by stating why the work needs no research. Marcus then writes the spec or design from the brief and her findings, Devon builds, and Nadia reviews and tests last. Once the spec exists, Elena splits a large build into focused steps, one per part of the spec, each with its own acceptance tests. Every specialist checks their work against the step's acceptance criteria before reporting. Work stays with the specialist it belongs to: a review reports what it finds, and when a finding needs a fix, Elena adds a step for the specialist who does that kind of work (Devon for code and tests), followed by a check by Nadia. Sending work back is only for more of the owner's own kind of work. After two rounds of fixes and checks, Elena finishes the plan and tells you what remains, so you decide whether another round is worth it.

The planned card stays in In Progress with no work of its own; its chip counts the finished steps ("1 of 3 steps done") and its Overview lists every step with its owner and status. A step that needs another step's work waits in Assigned ("After D-21") and starts by itself once that work has landed, from the project as it now is. Steps that need nothing start at once and run side by side. When every step is done, the plan moves to Done and Elena posts a summary in chat.

A plan is a working hypothesis. Each specialist sees the whole plan and can report what it learned in a "Plan notes" section; after each report Elena can revise the steps that have not started (add, change, reorder or drop them) and says why in the plan's activity. If a step is discarded, the steps waiting for it ask you what to do. Each step can depend on one earlier step, so a plan is a chain or a tree.

Finished cards pile up in Done; **Clear** in the Done column header removes them all at once (their work stays in the project).

## Agent web access

Agents research with two tools. `web_search` returns general web results from SearXNG, a private metasearch service in the stack that queries public search engines for Dispatch, together with current news and Hacker News discussions. `read_url` reads a public page. Sora uses them most; every agent and Elena have them. Set `OFFLINE_MODE=true` to turn both off. Agents cannot reach private or local addresses with them.

On a network that inspects TLS (a corporate proxy that re-signs HTTPS), pages fail with certificate errors until the containers trust the proxy's certificates. Put the proxy's CA chain, root included, in one PEM file and set `EXTRA_CA_CERTS_FILE` to its path; the API, the worker and SearXNG then trust it. `.certs/` is ignored by git for this. On macOS, `security find-certificate -a -c "<CA name>" -p /Library/Keychains/System.keychain` exports a certificate from the system keychain.

## Agent code sandbox

Agents run Python, JavaScript and TypeScript through `SANDBOX_RUNTIME`. Both modes need Node.js 24 or newer on the worker (the unkernel VM uses WebAssembly JSPI, which Node 22 lacks).

- `unkernel` (default) boots an Alpine Linux VM per task. The VM needs a prebuilt guest image that carries Python 3, Node, npm, jq, and TypeScript (`tsc`, with Node's types visible to every project). The Docker image builds it for you and sets `SANDBOX_IMAGE_DIR=/opt/sandbox-image`. Outside Docker, run `npm run build:sandbox-image` once (needs network, about 10 seconds) and set `SANDBOX_IMAGE_DIR=.sandbox-image`. Each task boots from a throwaway overlay, so tasks cannot change the image or each other. Without an image the VM has no Python or Node and the worker logs a warning.
- `node` runs programs on the worker host with a scrubbed environment and a command allowlist. It needs `python3` and `node` in `/usr/local/bin`, `/usr/bin` or `/bin`; the worker Docker image installs `python3` for this.

A command may run for up to two minutes (ten seconds unless the agent asks for longer), which leaves room for a project's own test suite.

`tests/integration/sandbox.test.ts` runs real programs through both modes.

## Multi-Target OCI Builds & Process Roles

`Dockerfile` produces hardened non-root (`uid 10001`) images from a single build graph:
- `--target migrate` (`DISPATCH_ROLE=migrate`): One-shot advisory-locked Drizzle migration runner (`pg_advisory_lock`).
- `--target runtime-api` (`DISPATCH_ROLE=api`): Serves the React SPA, `/runtime-config.js`, `/api/health`, `/api/ready`, board REST APIs, SSE streams (`Last-Event-ID` reconnect), and MCP OAuth routes.
- `--target runtime-worker` (`DISPATCH_ROLE=worker`): Runs the Temporal worker with pre-bundled workflows (`packages/workflows/dist/temporal-workflow-bundle.js`).
- `--target runtime-all` (`DISPATCH_ROLE=all`, default): Unified local dev / single-container deployment.

## Verification & Development Commands

```bash
npm run setup             # Create .env with random secrets (safe to run again)
npm run dev               # Run unified monorepo dev server (Vite + API + Worker) on :3000
npm run lint              # TypeScript typecheck across all workspaces
npm run lint:code         # ESLint 10 + architectural module-boundary checks
npm run build             # Composite package builds + Vite SPA + Temporal workflow bundle
npm run db:generate       # Generate Drizzle SQL migrations from packages/db/src/schema.ts
npm run db:migrate        # Run advisory-locked Drizzle migrations
npm test                  # Run unit, integration, and Temporal workflow test suites
# Run the code host contract against the stack's Forgejo too:
FORGEJO_TEST_URL=http://localhost:3100 \
  FORGEJO_TEST_TOKEN="$(docker run --rm -v dispatch-local_forgejo_secrets:/s alpine cat /s/forgejo-token)" \
  node --import tsx --test tests/integration/codeHost.test.ts
npm run test:e2e          # Run Playwright E2E smoke suite
```

## Licensing

Dispatch is licensed under the **MIT License**. See `THIRD_PARTY_NOTICES.md` for third-party license notices, including the **GPL-2.0-only** notice for the bundled `unkernel` Linux Wasm kernel binary.
