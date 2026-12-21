# Dispatch

A visual Kanban workspace for orchestrating specialized AI agents through a single Chief of Staff. Place work in **Backlog** and communicate directly with **Elena** (Chief of Staff) — she triages tasks, assigns specialists, steers live runs, reviews completed deliverables, and summarizes updates in one channel.

Powered by [`libfx`](https://fx.sh/docs/lib) (`libfx/node`), Gemini (`gemini-helium`), React 19, Vite, Express, and Firebase (Google Auth + Firestore).

## How It Works

1. **Human → Chief of Staff (`Elena`)**: Add cards to **Backlog** and brief Elena in the right-hand command dock.
2. **Delegation across 5 stages**: Elena assigns work to specialists across `Backlog → Assigned → In Progress → In Review → Done`:
   - **Sora** — Researcher (live web search, source verification, structured briefs)
   - **Marcus** — Architect (system outlines, data models, technical specs)
   - **Devon** — Builder (scripts, prototypes, implementation plans, drafts)
   - **Nadia** — Reviewer (QA audits, fact-checking, risk & gap checks)
3. **Automatic team handoffs**: When a specialist finishes or hits a blocker, they automatically log the outcome on the card and report back to Elena. Elena reviews the submission, approves it to **Done**, requests at most one targeted automatic revision (preventing endless loops), or holds it in **In Review** for your decision.
4. **Live mid-run steering**: Ask Elena to redirect a running task and she injects guidance directly into the active `libfx` turn.

## Key Features

- **Workspace Views**: Drag-and-drop 5-column Kanban board and sortable List view with live search, priority filters, and a live studio roster showing active execution tickers.
- **Tabbed Card Inspector**:
  - **Overview** — inline editing for title, description, and priority, Elena’s notes, live streaming output, and Elena-routed quick actions.
  - **Deliverable** — rendered Markdown with safe clickable links, word/character counts, Copy Markdown, and Download `.md`.
  - **Files** — per-task isolated compute sandbox artifact browser with refresh, safe monospace preview, copy, and download.
  - **Activity** — chronological timeline of assignments, tool calls, handoffs, and reviews with expandable details.
- **Live Research Tools**: Built-in server-side web search (Google News RSS + Hacker News Algolia) and public URL fetching (`read_url`).
- **Isolated Compute Sandbox**: Each task card gets its own per-user, per-task workspace directory outside the app repository supporting **Python (`python3`)**, **JavaScript (`node`)**, **TypeScript (`bun`)**, **C (`gcc`)**, and allowlisted file utilities with strict path/symlink confinement, scrubbed environment variables (no API keys exposed), 20-second timeouts, 256 KB per-file limits, and 5 MB per-task quotas.
- **Admin Settings & Agent Customization**: Configure default priority, automatic reporting/dispatch, max auto-revisions (`0–3`), per-role AI model selection (`gemini-helium`, `gemini-4-hydrogen`, `gemini-3.5-flash-lite`), custom Chief guidance, paused specialists, and per-agent role, specialty, instructions, and model overrides with unsaved-changes protection.
- **Persistence & Checkpoints**: Tasks, logs, messages, settings, agent overrides, and chunked `libfx` session checkpoints are persisted in Firestore under strict owner-scoped security rules (`firestore.rules`) with transactional writes and cascading deletes.
- **Prompt Caching & Observability**: Static system instructions, content-hashed board snapshots, unchanged-snapshot deduplication across checkpointed turns, and per-run model/token/cache-hit metrics logged to the card Activity timeline.
- **Keyboard Shortcuts**:
  - `Cmd/Ctrl + K` — focus search
  - `Cmd/Ctrl + /` — collapse/expand Elena’s dock
  - `ArrowLeft` / `ArrowRight` — step between cards in the inspector
  - `N` — create a new Backlog card
  - `Esc` — close modal, sheet, or inspector drawer

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Framer Motion, Lucide Icons, Vite 8
- **Backend**: Express 4 (`server.ts`), `libfx/node` (native backend), Node.js `crypto` Firebase ID token verification
- **Database & Auth**: Firebase Auth (Google Sign-In) & Cloud Firestore

## Project Structure

```text
├── server.ts                  # Express server, libfx SSE endpoints, research & chief tools
├── server/
│   ├── firebaseAuth.ts        # RS256 Firebase ID token verification middleware
│   ├── urlSafety.ts           # SSRF guard: IPv4/IPv6/DNS checks & safe manual redirects
│   └── workspaceSandbox.ts    # Per-task isolated filesystem & allowlisted command runner
├── src/
│   ├── App.tsx                # Auth gate, Firestore listeners, auto-report queue, layout
│   ├── shared/                # Shared DTOs, actor roster, limits, formatting helpers
│   ├── hooks/                 # Shared UI hooks (focus trap)
│   ├── lib/                   # Firebase client, transactional Firestore store, SSE helper
│   └── components/            # ActorStage, WorkspaceToolbar, KanbanBoard, TaskListView,
│                              # ChiefDock, TaskModals, AdminSettingsModal, ToastHost, MarkdownView
├── tests/
│   └── core.test.ts           # Unit tests for URL safety and shared formatting utilities
├── firestore.rules            # Strict owner-scoped Firestore security rules
├── firebase-blueprint.json    # Firestore data schema blueprint
└── .env.example               # Required environment variable template
```

## Getting Started

### Prerequisites

- Node.js 22+
- A Gemini API key (`GEMINI_API_KEY`)
- A Firebase project with Google Sign-In and Cloud Firestore configured (`firebase-applet-config.json` + deployed `firestore.rules`)

### Installation

```bash
npm install
```

Copy `.env.example` to `.env` and configure your environment variables:

```env
GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
APP_URL="http://localhost:3000"
```

### Development

```bash
npm run dev
```

The server listens on `http://localhost:3000` with Vite middleware enabled.

### Typecheck, Test & Build

```bash
npm run lint
npm run lint:rules
npm test
npm run build
npm start
```

## API Endpoints

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/api/health` | `GET` | Public | Minimal server health (`ok`, `computeSandbox`) |
| `/api/admin/status` | `GET` | Bearer | Runtime status, sandbox limits, and tenant-scoped active workers |
| `/api/chief/chat` | `POST` (SSE) | Bearer | Chief of Staff (`Elena`) turn & automatic `worker_report` handoffs |
| `/api/agent/run` | `POST` (SSE) | Bearer | Run specialist worker turn with isolated compute sandbox tools |
| `/api/agent/steer` | `POST` | Bearer | Inject mid-run steering guidance into an active worker turn |
| `/api/workspace/:taskId/files` | `GET` | Bearer | List files and quota usage in the task’s sandbox workspace |
| `/api/workspace/:taskId/file` | `GET` | Bearer | Preview a text file safely (`?path=...`) |
| `/api/workspace/:taskId/download` | `GET` | Bearer | Download an artifact as an attachment (`?path=...`) |
| `/api/workspace/:taskId` | `DELETE` | Bearer | Delete the task’s isolated workspace directory |

## Security Notes

- **Secrets**: `GEMINI_API_KEY` stays strictly server-side and is scrubbed from every sandboxed subprocess environment.
- **Tenant Isolation**: Every agent, chief, steering, workspace, and status endpoint requires a verified Firebase Bearer ID token and scopes active runs and workspace directories by `ownerId`.
- **Sandbox Isolation**: Commands run with `shell: false` against an explicit allowlist, process groups are terminated on abort or shutdown, relative paths are resolved and checked against symlink escapes, and downloaded files include `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment`.
- **Network Safety**: `web_search` and `read_url` enforce `http`/`https`, reject embedded credentials and non-canonical IPs, resolve DNS to block loopback/private/CGNAT/link-local/IPv4-mapped IPv6 addresses, and validate every redirect hop manually.
- **Database Rules**: `firestore.rules` enforces verified ownership (`request.auth.uid == userId`), strict field whitelists, owner-only profile/settings access, and size bounds on every document.

## License

Licensed under the [MIT License](LICENSE).
