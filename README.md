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
- **Persistence & Checkpoints**: Tasks, logs, messages, and chunked `libfx` session checkpoints are persisted in Firestore under strict owner-scoped security rules (`firestore.rules`).
- **Prompt Caching Optimizations**: Static system instructions (daily date anchor moved to per-turn input), compact board snapshots, unchanged-snapshot deduplication across checkpointed turns, and server-side cache token usage logging.
- **Keyboard Shortcuts**:
  - `Cmd/Ctrl + K` — focus search
  - `Cmd/Ctrl + /` — collapse/expand Elena’s dock
  - `N` — create a new Backlog card
  - `Esc` — close modal or inspector drawer

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Framer Motion, Lucide Icons, Vite 8
- **Backend**: Express 4 (`server.ts`), `libfx/node` (native backend), Node.js `crypto` Firebase ID token verification
- **Database & Auth**: Firebase Auth (Google Sign-In) & Cloud Firestore

## Project Structure

```text
├── server.ts                  # Express server, libfx SSE endpoints, research & chief tools
├── server/
│   ├── firebaseAuth.ts        # RS256 Firebase ID token verification middleware
│   └── workspaceSandbox.ts    # Per-task isolated filesystem & allowlisted command runner
├── src/
│   ├── App.tsx                # Auth gate, Firestore listeners, auto-report queue, layout
│   ├── shared/types.ts        # Shared DTOs, actor roster, validation limits
│   ├── lib/                   # Firebase client, Firestore store, SSE stream helper
│   └── components/            # ActorStage, WorkspaceToolbar, KanbanBoard, TaskListView,
│                              # ChiefDock, TaskModals (New Task & Inspector), MarkdownView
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

### Typecheck & Build

```bash
npm run lint
npm run build
npm start
```

## API Endpoints

| Route | Method | Auth | Purpose |
| --- | --- | --- | --- |
| `/api/health` | `GET` | Public | Server health, `libfx` backend info, active worker list |
| `/api/chief/chat` | `POST` (SSE) | Server key | Chief of Staff (`Elena`) turn & automatic `worker_report` handoffs |
| `/api/agent/run` | `POST` (SSE) | Optional Bearer* | Run specialist worker turn (*Firebase token unlocks compute sandbox tools) |
| `/api/agent/steer` | `POST` | — | Inject mid-run steering guidance into an active worker turn |
| `/api/workspace/:taskId/files` | `GET` | Bearer | List files and quota usage in the task’s sandbox workspace |
| `/api/workspace/:taskId/file` | `GET` | Bearer | Preview a text file safely (`?path=...`) |
| `/api/workspace/:taskId/download` | `GET` | Bearer | Download an artifact as an attachment (`?path=...`) |
| `/api/workspace/:taskId` | `DELETE` | Bearer | Delete the task’s isolated workspace directory |

## Security Notes

- **Secrets**: `GEMINI_API_KEY` stays strictly server-side and is scrubbed from every sandboxed subprocess environment.
- **Sandbox Isolation**: Commands run with `shell: false` against an explicit allowlist, relative paths are resolved and checked against symlink escapes, and downloaded files include `X-Content-Type-Options: nosniff` and `Content-Disposition: attachment`.
- **Network Safety**: `read_url` restricts schemes to `http`/`https` and blocks loopback, private, and link-local metadata hosts.
- **Database Rules**: `firestore.rules` enforces verified ownership (`request.auth.uid == userId`), strict field whitelists, and size bounds on every document.

## License

Licensed under the [MIT License](LICENSE).
