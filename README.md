# Dispatch

A visual Kanban workspace for orchestrating specialized AI agents through a single Chief of Staff. Place work in **Backlog** and brief **Elena** (Chief of Staff) — she triages tasks, assigns specialists, steers live runs, reviews deliverables, coordinates external HTTP MCP tools under explicit guardrails, and summarizes updates in one channel.

Powered by [`libfx`](https://fx.sh/docs/lib) (`libfx/node`), Gemini (`gemini-helium`), React 19, Vite, Express, and Firebase (Google Auth + Cloud Firestore).

## How It Works

1. **Human → Chief of Staff (`Elena`)**: Add cards to **Backlog** or brief Elena directly in the right-hand command dock.
2. **Delegation across 5 stages**: Elena assigns work across `Backlog → Assigned → In Progress → In Review → Done`:
   - **Sora** — Researcher (live web search, source verification, structured briefs)
   - **Marcus** — Architect (system outlines, data models, technical specs)
   - **Devon** — Builder (scripts, prototypes, sandboxed code execution, drafts)
   - **Nadia** — Reviewer (QA audits, fact-checking, risk & acceptance-criteria checks)
3. **Automatic team handoffs**: When a specialist finishes or hits a blocker, they log the outcome on the card and report back to Elena. Elena reviews the deliverable, approves it to **Done**, triggers a bounded automatic revision when needed, or holds it in **In Review** for your decision.
4. **Live mid-run steering & approvals**: Redirect a running specialist through Elena without resetting context, and approve or decline external MCP write actions inline before they execute.

## Key Features

- **Editorial Landing Page**: Interactive five-lane Dispatch workspace preview (Research brief, System spec, Sandboxed build, and MCP write guard), interactive five-stage board lifecycle, team roster, and Google Sign-In entry.
- **Workspace Views**: Drag-and-drop 5-column Kanban board and sortable List view with live search, priority filters, and a live studio roster showing active execution tickers.
- **Tabbed Card Inspector**:
  - **Overview** — inline editing for title, description, priority, and stage, Elena’s notes, live streaming output, inline MCP write-approval cards, and Elena-routed quick actions.
  - **Deliverable** — rendered Markdown with safe clickable links, word/character counts, Copy Markdown, and Download `.md`.
  - **Files** — per-task isolated compute sandbox artifact browser with refresh, safe monospace preview, copy, and download.
  - **Activity** — chronological timeline of assignments, tool calls, MCP invocations, handoffs, and reviews with expandable details.
- **Online Streamable HTTP MCP Connectors**:
  - Connects remote MCP servers over Streamable HTTP (JSON and SSE responses, protocol negotiation, `MCP-Session-Id` tracking, and cursor pagination).
  - Supports **None**, **Bearer token**, **Custom headers**, and **OAuth 2.1 with PKCE (`S256`)** via popup authorization, RFC 9728 Protected Resource Metadata + RFC 8414/OIDC discovery, Client ID Metadata Document (CIMD), and Dynamic Client Registration (RFC 7591).
  - **Workspace-wide toggle with per-agent scoping**: Enable connectors globally and grant access selectively to Elena or individual specialists.
  - **Per-connector tool allowlists & write guardrails**: Discover tools on demand, pin tool schemas with SHA-256 digests to block silent schema drift, classify read vs. write/destructive tools, and pause write calls for inline human approval (`Approve once`, `Approve for this task`, or `Decline`).
- **Live Research Tools**: Built-in server-side web search (Google News RSS + Hacker News Algolia) and public URL fetching (`read_url`).
- **Isolated Compute Sandbox**: Each task card gets its own per-user, per-task workspace directory outside the app repository supporting **Python (`python3`)**, **JavaScript (`node`)**, **TypeScript (`bun`)**, **C (`gcc`)**, and allowlisted file utilities with strict path/symlink confinement, scrubbed environment variables (no secrets exposed), 20-second timeouts, 256 KB per-file limits, and 5 MB per-task quotas.
- **Admin Settings & Agent Customization**: Configure default priority, automatic reporting/dispatch, max auto-revisions (`0–3`), per-role AI model selection (`gemini-helium`, `gemini-4-hydrogen`, `gemini-3.5-flash-lite`), custom Chief guidance, paused specialists, per-agent role/specialty/instructions/model overrides, and **MCP Connectors** management with unsaved-changes protection.
- **Persistence & Checkpoints**: Tasks, logs, messages, settings, agent overrides, non-secret MCP connector metadata, and chunked `libfx` session checkpoints are persisted in Cloud Firestore under strict owner-scoped security rules (`firestore.rules`) with transactional writes and cascading deletes.
- **Prompt Caching & Observability**: Static system instructions, content-hashed board snapshots, unchanged-snapshot deduplication across checkpointed turns, and per-run model/token/cache-hit metrics logged to the card Activity timeline.
- **Keyboard Shortcuts**:
  - `Cmd/Ctrl + K` — focus search
  - `Cmd/Ctrl + /` — collapse/expand Elena’s dock
  - `ArrowLeft` / `ArrowRight` — step between cards in the inspector
  - `N` — create a new Backlog card
  - `Esc` — close modal, sheet, or inspector drawer

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Framer Motion, Lucide Icons, Vite 8
- **Backend**: Express 4 (`server.ts`), `cookie-parser`, `libfx/node` (native backend), Node.js `crypto` (RS256 Firebase ID token verification & AES-256-GCM MCP credential vault)
- **Database & Auth**: Firebase Auth (Google Sign-In) & Cloud Firestore

## Project Structure

```text
├── server.ts                  # Thin HTTP bootstrap (createApp, Vite/dist serving, shutdown)
├── server/
│   ├── app.ts                 # Injectable createApp() Express factory
│   ├── http/                  # Zod validation middleware, rate limiter, structured errors
│   ├── routes/                # Domain routers (admin, agent/chief SSE, MCP, workspace)
│   ├── runtime/               # Active worker registry, SSE helpers, checkpoint/prompt utils
│   ├── tools/                 # Chief, worker, live web research, and sandbox tool builders
│   ├── firebaseAuth.ts        # RS256 Firebase ID token verification middleware
│   ├── mcpClient.ts           # Streamable HTTP MCP client (JSON/SSE, sessions, pagination)
│   ├── mcpGuard.ts            # SHA-256 schema pinning, write classification, approval broker
│   ├── mcpOAuth.ts            # OAuth 2.1 PKCE, RFC 9728/8414 discovery, CIMD, DCR, refresh
│   ├── mcpVault.ts            # Server-only AES-256-GCM / memory-only MCP credential store
│   ├── urlSafety.ts           # SSRF guard: IPv4/IPv6/DNS checks & safe manual redirects
│   └── workspaceSandbox.ts    # Per-task isolated filesystem & allowlisted command runner
├── src/
│   ├── App.tsx                # Auth gate, context composition, and workspace shell
│   ├── shared/                # Shared DTOs, Zod schemas, actor roster, MCP types, formatting
│   ├── contexts/              # Domain providers (WorkspaceData, Execution, McpGovernance, Toast)
│   ├── hooks/                 # Workspace UI shortcuts/filters & focus trap hooks
│   ├── lib/                   # Firebase client, modular Firestore store/*, SSE & MCP APIs
│   └── components/            # Modular UI panels (landing/, tasks/, admin/, mcp/, board, dock)
├── tests/
│   ├── core.test.ts           # Unit tests for URL safety and shared formatting utilities
│   ├── mcp.test.ts            # Unit tests for MCP vault, schema pinning, OAuth & guardrails
│   └── routes.test.ts         # Express route integration tests (auth, Zod, sandbox, MCP, limits)
├── firestore.rules            # Strict owner-scoped Firestore security rules
├── firebase-blueprint.json    # Firestore data schema blueprint
└── .env.example               # Environment variable template
```

## Getting Started

### Prerequisites

- Node.js `22.18+`
- A Gemini API key (`GEMINI_API_KEY`)
- A Firebase project with Google Sign-In and Cloud Firestore configured (`firebase-applet-config.json` + deployed `firestore.rules`)

### Installation

```bash
git clone https://github.com/swiftugandan/dispatch.git
cd dispatch
npm install
```

Copy `.env.example` to `.env` and configure your environment variables:

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"

# Optional: 32+ char key for persistent AES-256-GCM MCP credential encryption.
# When omitted, MCP tokens remain strictly in volatile server memory (session-only).
MCP_CREDENTIAL_KEY=""

# Optional: Admin account email for elevated runtime diagnostics
ADMIN_EMAIL=""
```

Optional Firebase overrides (`FIREBASE_PROJECT_ID` and `VITE_FIREBASE_*`) are also documented in `.env.example` if you prefer environment variables over `firebase-applet-config.json`.

### Development

```bash
npm run dev
```

The server listens on `http://localhost:3000` with Vite middleware enabled.

### Typecheck, Lint, Test & Build

```bash
npm run lint
npm run lint:code
npm run lint:rules
npm test
npm run build
npm start
```

## API Endpoints

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/api/health` | `GET` | Public | Minimal server health (`ok`, `computeSandbox`) |
| `/oauth/mcp-client-metadata.json` | `GET` | Public | OAuth 2.1 Client ID Metadata Document (CIMD) |
| `/auth/mcp/callback` | `GET` | State Cookie | OAuth 2.1 popup callback (CSRF state + PKCE exchange) |
| `/api/admin/status` | `GET` | Bearer | Runtime status, sandbox limits, and tenant-scoped active workers |
| `/api/chief/chat` | `POST` (SSE) | Bearer | Chief of Staff (`Elena`) turn & automatic `worker_report` handoffs |
| `/api/agent/run` | `POST` (SSE) | Bearer | Run specialist worker turn with sandbox and scoped MCP tools |
| `/api/agent/steer` | `POST` | Bearer | Inject mid-run steering guidance into an active worker turn |
| `/api/mcp/status` | `POST` | Bearer | Query per-connector server-side credential/OAuth status |
| `/api/mcp/credentials` | `POST` | Bearer | Store or clear Bearer / custom-header credentials in server vault |
| `/api/mcp/oauth/start` | `POST` | Bearer | Initiate OAuth 2.1 PKCE discovery & return popup authorization URL |
| `/api/mcp/oauth/disconnect` | `POST` | Bearer | Revoke local OAuth tokens and disconnect a connector |
| `/api/mcp/discover` | `POST` | Bearer | Connect to a remote Streamable HTTP MCP server & list pinned tools |
| `/api/mcp/approval` | `POST` | Bearer | Resolve a pending MCP write-action approval (`approve`/`decline`) |
| `/api/workspace/:taskId/files` | `GET` | Bearer | List files and quota usage in the task’s sandbox workspace |
| `/api/workspace/:taskId/file` | `GET` | Bearer | Preview a text file safely (`?path=...`) |
| `/api/workspace/:taskId/download` | `GET` | Bearer | Download an artifact as an attachment (`?path=...`) |
| `/api/workspace/:taskId` | `DELETE` | Bearer | Delete the task’s isolated workspace directory |

## Security Notes

- **Secrets & Credential Isolation**: `GEMINI_API_KEY` stays strictly server-side and is scrubbed from every sandboxed subprocess environment. MCP Bearer tokens, custom headers, and OAuth tokens are stored exclusively in the server-side vault (`server/mcpVault.ts`, encrypted with AES-256-GCM when `MCP_CREDENTIAL_KEY` is set or held in volatile memory otherwise) and are never written to Firestore or returned to the browser.
- **Tenant Isolation**: Every agent, chief, steering, MCP, workspace, and status endpoint requires a verified Firebase Bearer ID token and scopes active runs, MCP credentials, approvals, and workspace directories strictly by `ownerId`.
- **MCP Guardrails**: Remote MCP endpoints and OAuth metadata/token URLs enforce HTTPS and SSRF blocking; OAuth 2.1 callbacks verify a browser-bound `HttpOnly; SameSite=None; Secure` CSRF state cookie and PKCE `S256` verifier; tool schemas are SHA-256 pinned against drift; write/destructive calls require explicit human approval; and external tool responses are wrapped as untrusted data to mitigate indirect prompt injection.
- **Sandbox Isolation**: Commands run with `shell: false` against an explicit allowlist, process groups are terminated on abort or shutdown, relative paths are resolved and checked against symlink escapes, and downloaded files include `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment`.
- **Network Safety**: `web_search`, `read_url`, and remote MCP fetches reject embedded credentials and non-canonical IPs, resolve DNS to block loopback/private/CGNAT/link-local/IPv4-mapped IPv6 addresses, and validate every redirect hop manually.
- **Database Rules**: `firestore.rules` enforces verified ownership (`request.auth.uid == userId`), strict field whitelists, owner-only profile/settings/connector metadata access, and size bounds on every document.

## License

Licensed under the [MIT License](LICENSE).
