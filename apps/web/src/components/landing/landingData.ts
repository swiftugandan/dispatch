import type { ColumnId, WorkerActorId } from '@dispatch/contracts';

export const EASE_STUDIO: [number, number, number, number] = [0.22, 1, 0.36, 1];

export interface PreviewCard {
  id: string;
  code: string;
  title: string;
  column: ColumnId;
  assignee: WorkerActorId;
  priority: 'High' | 'Medium' | 'Low';
  statusLine: string;
  elenaNote: string;
  deliverableLabel: string;
  deliverableLines: string[];
  mcpApproval?: {
    connector: string;
    tool: string;
    digest: string;
    payloadPreview: string;
  };
}

export interface PreviewScenario {
  id: string;
  label: string;
  summary: string;
  elenaDirective: string;
  defaultCardId: string;
  cards: PreviewCard[];
}

export const PREVIEW_SCENARIOS: PreviewScenario[] = [
  {
    id: 'research',
    label: 'Research brief',
    summary: 'Live web synthesis · 5 lanes active',
    elenaDirective:
      'Sora is pulling primary pricing and SLA docs across four vendors; Nadia will audit citations before sign-off.',
    defaultCardId: 'dsp-104',
    cards: [
      {
        id: 'dsp-101',
        code: 'DSP-101',
        title: 'Collect customer interview notes',
        column: 'backlog',
        assignee: 'sora',
        priority: 'Low',
        statusLine: 'Queued for triage',
        elenaNote: 'Hold until the competitive matrix locks so interview questions stay targeted.',
        deliverableLabel: 'Intake brief',
        deliverableLines: [
          'Scope: 6 enterprise support leads',
          'Focus: onboarding friction & connector permissions',
        ],
      },
      {
        id: 'dsp-102',
        code: 'DSP-102',
        title: 'Outline Q3 rollout milestones',
        column: 'assigned',
        assignee: 'marcus',
        priority: 'Medium',
        statusLine: 'Scoped by Elena',
        elenaNote: 'Waiting on Sora’s benchmark numbers before sequencing Phase 2 capacity.',
        deliverableLabel: 'Acceptance criteria',
        deliverableLines: [
          'Dependencies mapped across auth, sandbox, and billing',
          'Risk register with concrete mitigations',
        ],
      },
      {
        id: 'dsp-104',
        code: 'DSP-104',
        title: 'Benchmark managed vector databases',
        column: 'in_progress',
        assignee: 'sora',
        priority: 'High',
        statusLine: 'Reading 4 primary sources',
        elenaNote:
          'Compare p99 tail latency, cold-start behavior, and SOC 2 posture with direct citations.',
        deliverableLabel: 'Live synthesis excerpt',
        deliverableLines: [
          '1. Hybrid index cold-start measured at 180 ms–420 ms across regions',
          '2. Per-tenant namespace isolation verified in vendor security whitepapers',
          '3. Cost curve modeled for 5M embeddings @ 1,536 dims',
        ],
      },
      {
        id: 'dsp-103',
        code: 'DSP-103',
        title: 'Verify citation accuracy & pricing',
        column: 'in_review',
        assignee: 'nadia',
        priority: 'High',
        statusLine: 'Handoff to Elena',
        elenaNote: 'Confirm every price tier matches current public billing pages with dates.',
        deliverableLabel: 'Audit checklist',
        deliverableLines: [
          'All 4 pricing citations checked against current docs',
          'Flagged one outdated egress assumption — revised cleanly',
        ],
      },
      {
        id: 'dsp-099',
        code: 'DSP-099',
        title: 'Define evaluation rubric',
        column: 'done',
        assignee: 'marcus',
        priority: 'Medium',
        statusLine: 'Approved by Elena',
        elenaNote: 'Weighted latency (40%), operational complexity (35%), and total cost (25%).',
        deliverableLabel: 'Approved artifact',
        deliverableLines: [
          'Scoring rubric exported as evaluation-rubric.md',
          'Referenced automatically by DSP-104 and DSP-103',
        ],
      },
    ],
  },
  {
    id: 'architecture',
    label: 'System spec',
    summary: 'Schema & RFC review · Marcus leading',
    elenaDirective:
      'Marcus drafted the event schema and failure boundaries; Nadia is checking idempotency edge cases.',
    defaultCardId: 'dsp-208',
    cards: [
      {
        id: 'dsp-205',
        code: 'DSP-205',
        title: 'Document client SDK retry headers',
        column: 'backlog',
        assignee: 'devon',
        priority: 'Low',
        statusLine: 'Queued after RFC',
        elenaNote: 'Starts immediately after DSP-208 is approved.',
        deliverableLabel: 'Planned deliverable',
        deliverableLines: [
          'TypeScript retry wrapper with jittered exponential backoff',
          'Error taxonomy aligned to HTTP 429 & 503',
        ],
      },
      {
        id: 'dsp-206',
        code: 'DSP-206',
        title: 'Review webhook signature rotation',
        column: 'assigned',
        assignee: 'nadia',
        priority: 'High',
        statusLine: 'Assigned by Elena',
        elenaNote: 'Check dual-key grace window during zero-downtime secret rotation.',
        deliverableLabel: 'Review focus',
        deliverableLines: [
          'HMAC-SHA256 verification across active and next keys',
          'Replay window bounded to 300 seconds',
        ],
      },
      {
        id: 'dsp-208',
        code: 'DSP-208',
        title: 'Design idempotent billing ledger RFC',
        column: 'in_progress',
        assignee: 'marcus',
        priority: 'High',
        statusLine: 'Drafting data model',
        elenaNote: 'Include double-entry invariants, idempotency keys, and reconciliation queries.',
        deliverableLabel: 'Architecture spec excerpt',
        deliverableLines: [
          'ledger_entries (id, account_id, delta_minor, idempotency_key UNIQUE)',
          'State transitions enforced via append-only journal + balance snapshot',
          'Failure recovery: deterministic replay from last committed checkpoint',
        ],
      },
      {
        id: 'dsp-207',
        code: 'DSP-207',
        title: 'Audit ledger failure scenarios',
        column: 'in_review',
        assignee: 'nadia',
        priority: 'High',
        statusLine: 'Awaiting sign-off',
        elenaNote: 'Verified partial-commit handling and duplicate webhook delivery.',
        deliverableLabel: 'Critique summary',
        deliverableLines: [
          'Resolved: currency rounding edge case on fractional credits',
          'Confirmed: strict uniqueness constraint prevents double settlement',
        ],
      },
      {
        id: 'dsp-201',
        code: 'DSP-201',
        title: 'Gather PCI scope constraints',
        column: 'done',
        assignee: 'sora',
        priority: 'Medium',
        statusLine: 'Approved by Elena',
        elenaNote: 'Tokenized payment references keep the ledger cleanly out of cardholder scope.',
        deliverableLabel: 'Approved summary',
        deliverableLines: [
          'Zero PAN storage verified across proposed tables',
          'Linked to RFC appendix A',
        ],
      },
    ],
  },
  {
    id: 'sandbox',
    label: 'Sandboxed build',
    summary: 'Isolated task compute · Devon executing',
    elenaDirective:
      'Devon is running benchmark scripts inside the card’s isolated workspace and packaging verified artifacts.',
    defaultCardId: 'dsp-312',
    cards: [
      {
        id: 'dsp-309',
        code: 'DSP-309',
        title: 'Publish migration release notes',
        column: 'backlog',
        assignee: 'devon',
        priority: 'Low',
        statusLine: 'Queued for release',
        elenaNote: 'Summarize CLI flags and breaking schema deltas once benchmarks pass.',
        deliverableLabel: 'Release checklist',
        deliverableLines: [
          'Before/after latency table generated from verified CSV',
          'Rollback steps verified in staging',
        ],
      },
      {
        id: 'dsp-310',
        code: 'DSP-310',
        title: 'Review memory profile & edge inputs',
        column: 'assigned',
        assignee: 'nadia',
        priority: 'Medium',
        statusLine: 'Ready on handoff',
        elenaNote: 'Test malformed UTF-8 rows and 100k-record streaming batches.',
        deliverableLabel: 'QA targets',
        deliverableLines: ['Peak RSS under 128 MB on 100k rows', 'Zero unhandled promise rejections'],
      },
      {
        id: 'dsp-312',
        code: 'DSP-312',
        title: 'Build streaming CSV normalizer',
        column: 'in_progress',
        assignee: 'devon',
        priority: 'High',
        statusLine: 'Running Node & Python tests',
        elenaNote: 'Verify throughput on 50k fixture rows and attach the passing test log.',
        deliverableLabel: 'Sandbox terminal output',
        deliverableLines: [
          '$ node --test normalize.test.mjs',
          'pass 18 / 18 · 50,000 rows normalized in 412 ms',
          'Artifact saved: dist/normalize.mjs (4.2 KB)',
        ],
      },
      {
        id: 'dsp-311',
        code: 'DSP-311',
        title: 'Validate schema parser fixtures',
        column: 'in_review',
        assignee: 'nadia',
        priority: 'High',
        statusLine: 'Handoff to Elena',
        elenaNote: 'All 14 boundary fixtures pass with deterministic error codes.',
        deliverableLabel: 'Verification report',
        deliverableLines: [
          'Quoted delimiters and CRLF line endings verified',
          'No regressions against v1 fixtures',
        ],
      },
      {
        id: 'dsp-304',
        code: 'DSP-304',
        title: 'Generate synthetic fixture dataset',
        column: 'done',
        assignee: 'devon',
        priority: 'Medium',
        statusLine: 'Approved by Elena',
        elenaNote: 'Deterministic seed dataset stored in the card workspace.',
        deliverableLabel: 'Generated files',
        deliverableLines: [
          'fixtures/orders_50k.csv · SHA-256 verified',
          'Available for download in Deliverables tab',
        ],
      },
    ],
  },
  {
    id: 'mcp',
    label: 'MCP write guard',
    summary: 'Streamable HTTP MCP · OAuth 2.1 + approval',
    elenaDirective:
      'Devon prepared an issue update via the Linear HTTP MCP connector. Dispatch paused the write for your approval.',
    defaultCardId: 'dsp-419',
    cards: [
      {
        id: 'dsp-415',
        code: 'DSP-415',
        title: 'Sync sprint digest to Notion',
        column: 'backlog',
        assignee: 'sora',
        priority: 'Low',
        statusLine: 'Scoped to Sora only',
        elenaNote: 'Uses read-only Notion connector until weekly digest is finalized.',
        deliverableLabel: 'Connector scope',
        deliverableLines: [
          'Connector: Notion Workspace (Streamable HTTP)',
          'Allowed tools: search_pages, fetch_database (read-only)',
        ],
      },
      {
        id: 'dsp-417',
        code: 'DSP-417',
        title: 'Pull open incident tickets',
        column: 'assigned',
        assignee: 'sora',
        priority: 'Medium',
        statusLine: 'OAuth 2.1 authorized',
        elenaNote: 'Read tools run automatically; any mutation triggers an inline approval card.',
        deliverableLabel: 'Tool policy',
        deliverableLines: [
          'Auth: OAuth 2.1 PKCE (encrypted token at rest)',
          'Schema pin: SHA-256 verified on connect',
        ],
      },
      {
        id: 'dsp-419',
        code: 'DSP-419',
        title: 'Create incident follow-up in Linear',
        column: 'in_progress',
        assignee: 'devon',
        priority: 'High',
        statusLine: 'Awaiting write approval',
        elenaNote:
          'External write action paused by Dispatch guardrails. Inspect payload and approve or decline.',
        deliverableLabel: 'Pending MCP write action',
        deliverableLines: [
          'Connector: Linear Cloud (Streamable HTTP)',
          'Tool: linear.create_issue · Write guardrail active',
        ],
        mcpApproval: {
          connector: 'Linear Cloud MCP',
          tool: 'create_issue',
          digest: 'sha256:9f4c…8b12',
          payloadPreview: '{"team":"Platform","title":"Rotate webhook signing key","priority":1}',
        },
      },
      {
        id: 'dsp-418',
        code: 'DSP-418',
        title: 'Verify connector schema fingerprint',
        column: 'in_review',
        assignee: 'nadia',
        priority: 'High',
        statusLine: 'Pin matched',
        elenaNote: 'Confirmed tool definitions match the pinned SHA-256 digest with zero schema drift.',
        deliverableLabel: 'Security audit',
        deliverableLines: [
          'SSRF protection passed (public HTTPS endpoint only)',
          'Per-agent allowlist restricted to Devon',
        ],
      },
      {
        id: 'dsp-412',
        code: 'DSP-412',
        title: 'Configure Linear OAuth 2.1 connector',
        column: 'done',
        assignee: 'marcus',
        priority: 'Medium',
        statusLine: 'Approved by Elena',
        elenaNote: 'Connector registered with PKCE flow and write-confirmation policy enabled.',
        deliverableLabel: 'Connector summary',
        deliverableLines: [
          'Transport: Streamable HTTP (2025-03-26 spec)',
          'Tools discovered: 14 · Enabled: 4',
        ],
      },
    ],
  },
];

export const MODEL_STEPS = [
  {
    index: '01',
    title: 'Brief Elena, never the queue',
    body: 'Drop cards into Backlog or speak directly with Elena. She clarifies intent, sets priority, writes acceptance criteria, and picks the specialist best suited to own the work.',
  },
  {
    index: '02',
    title: 'Specialists execute in parallel',
    body: 'Sora researches live sources, Marcus maps system architecture, Devon writes and runs verified code in an isolated workspace, and Nadia audits deliverables for risk and gaps.',
  },
  {
    index: '03',
    title: 'Automatic handoffs back to command',
    body: 'When a specialist finishes or hits a blocker, they report straight back to Elena. She reviews the output, dispatches targeted revisions if needed, and keeps every thread coherent.',
  },
];

export const LANE_OWNERSHIP: Record<
  ColumnId,
  {
    owner: string;
    note: string;
    trigger: string;
    handoff: string;
    widthClass: string;
  }
> = {
  backlog: {
    owner: 'You & Elena',
    note: 'Incoming ideas, rough briefs, and unscheduled tasks awaiting triage.',
    trigger: 'Created from chat or Quick Add',
    handoff: 'Elena scopes priority and assigns an owner',
    widthClass: 'w-1/5',
  },
  assigned: {
    owner: 'Elena',
    note: 'Scoped with priorities, clear acceptance notes, and a named specialist.',
    trigger: 'Specialist matched to task domain',
    handoff: 'Dispatched into active execution queue',
    widthClass: 'w-2/5',
  },
  in_progress: {
    owner: 'Specialists',
    note: 'Active research, drafting, sandboxed code runs, and guarded MCP tool calls.',
    trigger: 'Worker actor starts stateful libfx run',
    handoff: 'Deliverable submitted or paused on approval',
    widthClass: 'w-3/5',
  },
  in_review: {
    owner: 'Elena & Nadia',
    note: 'Completed drafts and artifacts audited against acceptance criteria.',
    trigger: 'Worker reports back to Chief of Staff',
    handoff: 'Approved to Done or returned with feedback',
    widthClass: 'w-4/5',
  },
  done: {
    owner: 'Approved',
    note: 'Closed work with full activity logs, checkpoints, and downloadable files.',
    trigger: 'Elena confirms acceptance criteria met',
    handoff: 'Archived on board with exportable artifacts',
    widthClass: 'w-full',
  },
};

export const WORKER_DETAILS: Record<
  WorkerActorId,
  {
    index: string;
    focus: string;
    tools: string;
    boundary: string;
  }
> = {
  sora: {
    index: '01',
    focus: 'Web search, primary-source reading, competitive synthesis, and structured research briefs.',
    tools: 'Web search · Article reader · Scoped MCP reads',
    boundary: 'Synthesizes sourced evidence and flags unverified claims before handoff.',
  },
  marcus: {
    index: '02',
    focus: 'System outlines, data models, architectural trade-offs, and technical specifications.',
    tools: 'RFC drafting · Schema design · Scoped MCP reads',
    boundary: 'Defines interfaces, constraints, and failure modes before implementation begins.',
  },
  devon: {
    index: '03',
    focus:
      'Concrete implementation, copy, scripts, and verified sandbox execution across four runtimes.',
    tools: 'Python · Node.js · Bun · GCC · Guarded MCP writes',
    boundary:
      'Runs tests inside an isolated per-card workspace and pauses external writes for approval.',
  },
  nadia: {
    index: '04',
    focus: 'Critical review for gaps, clarity, operational risk, edge cases, and acceptance criteria.',
    tools: 'Deliverable audit · Regression checks · Sign-off notes',
    boundary: 'Challenges assumptions and ensures every requirement is demonstrably met.',
  },
};

export const CAPABILITIES = [
  {
    index: '01',
    id: undefined,
    title: 'Live web research and article reading',
    body: 'Specialists search the open web and parse primary documentation directly from the board—attaching verifiable citations and structured briefs straight to the task card.',
    spec: 'Direct search · Full-page reader · Sourced deliverables',
  },
  {
    index: '02',
    id: undefined,
    title: 'Shared projects, safe parallel work',
    body: 'Every card works on its own branch of a git project in a throwaway sandbox with Python and Node.js. Changes land through pull requests once reviewed, so specialists can work on the same book, study or codebase at once.',
    spec: 'Git projects on Forgejo · Branch per card · Review before landing',
  },
  {
    index: '03',
    id: undefined,
    title: 'Online Streamable HTTP MCP connectors',
    body: 'Connect remote MCP tools with Bearer auth, custom headers, or OAuth 2.1 PKCE popup authorization. Scope connectors workspace-wide or per specialist, pin discovered schemas with SHA-256 digests, and gate write calls behind an inline approval step.',
    spec: 'Streamable HTTP · OAuth 2.1 PKCE · SHA-256 schema pinning · Write guardrails',
  },
  {
    index: '04',
    id: undefined,
    title: 'Stateful checkpoints, live steering, and prefix caching',
    body: 'Powered by libfx, every actor maintains resumable execution checkpoints and clean context boundaries. Redirect a running specialist mid-flight without resetting prior reasoning or breaking prompt prefix caches.',
    spec: 'libfx actor runtime · Mid-run steering · Prefix-cache preservation',
  },
  {
    index: '05',
    id: 'safeguards',
    title: 'Local authentication, PostgreSQL persistence, and execution safeguards',
    body: 'Runs 100% locally with zero cloud lock-in—PostgreSQL stores every board record and AES-256-GCM encrypted MCP credential, Temporal guarantees durable retries and approvals, and SSRF guards protect outbound requests.',
    spec: 'Local scrypt Auth · PostgreSQL · Temporal · SSRF protection · AES-256-GCM vault',
  },
];

export const TECH_SPECS = [
  {
    label: 'Orchestration',
    detail: 'Temporal durable workflows · libfx stateful actors · Parallel specialists',
  },
  {
    label: 'Auth & persistence',
    detail: 'Local owner or scrypt sessions · PostgreSQL 17 · Redis Pub/Sub & Streams',
  },
  {
    label: 'Compute runtime',
    detail: 'Throwaway unkernel Linux Wasm or Node.js sandbox · Work saved to git on Forgejo',
  },
  {
    label: 'MCP connectors',
    detail: 'Streamable HTTP · OAuth 2.1 PKCE · SHA-256 schema pinning · Durable approvals',
  },
];

export const DEFAULT_REPO_URL = 'https://github.com/swiftugandan/dispatch';
export const REPO_SLUG = 'swiftugandan/dispatch';

export type RepoLayerId = 'server' | 'frontend' | 'security';

export interface RepoFileEntry {
  path: string;
  repoPath: string;
  isDir?: boolean;
  role: string;
}

export const REPO_LAYERS: Record<
  RepoLayerId,
  {
    label: string;
    summary: string;
    entries: RepoFileEntry[];
  }
> = {
  server: {
    label: 'Server & runtime',
    summary:
      'Express API, Temporal workflows and worker, git landing on a code host, and per-turn compute sandboxes.',
    entries: [
      {
        path: 'apps/api/src/',
        repoPath: 'apps/api/src',
        isDir: true,
        role: 'Express app factory, security headers, rate limits, routers for the board, runs, projects and code host webhooks.',
      },
      {
        path: 'packages/workflows/src/workflows.ts',
        repoPath: 'packages/workflows/src/workflows.ts',
        role: 'One durable workflow per task (turns, review, landing) and one per owner for Elena.',
      },
      {
        path: 'apps/worker/src/landing.ts',
        repoPath: 'apps/worker/src/landing.ts',
        role: 'Publishes each turn as a pull request, reads checks and conflicts, and records what landed.',
      },
      {
        path: 'packages/runtime/src/git/',
        repoPath: 'packages/runtime/src/git',
        isDir: true,
        role: 'Task workspaces with hidden checkpoint refs, and the code host interface with its Forgejo adapter.',
      },
      {
        path: 'packages/runtime/src/sandboxExecutor.ts',
        repoPath: 'packages/runtime/src/sandboxExecutor.ts',
        role: 'Throwaway unkernel or Node.js sandboxes running Python, Node.js and TypeScript with a scrubbed env.',
      },
    ],
  },
  frontend: {
    label: 'Frontend workspace',
    summary:
      'React 19 SPA with live run streams, a drag-and-drop Kanban board, and a card inspector with readable diffs.',
    entries: [
      {
        path: 'apps/web/src/App.tsx',
        repoPath: 'apps/web/src/App.tsx',
        role: 'Local auth gate, workspace provider composition, and keyboard-driven board shell.',
      },
      {
        path: 'apps/web/src/contexts/ExecutionContext.tsx',
        repoPath: 'apps/web/src/contexts/ExecutionContext.tsx',
        role: 'Follows server-side runs over SSE, resuming with Last-Event-ID after a reconnect.',
      },
      {
        path: 'apps/web/src/components/tasks/',
        repoPath: 'apps/web/src/components/tasks',
        isDir: true,
        role: 'Card inspector: change status, Changes and Browse tabs, checks, and the Needs you actions.',
      },
      {
        path: 'apps/web/src/lib/diff.ts',
        repoPath: 'apps/web/src/lib/diff.ts',
        role: 'Line and word diff that keeps prose readable, for books and research as well as code.',
      },
      {
        path: 'packages/contracts/src/',
        repoPath: 'packages/contracts/src',
        isDir: true,
        role: 'Shared domain types, runtime DTOs, and Zod v4 validation schemas used by client and server.',
      },
    ],
  },
  security: {
    label: 'Security & tests',
    summary:
      'Owner-scoped PostgreSQL queries, SSRF guards, SHA-256 MCP schema pinning, signed webhooks, and automated test suites.',
    entries: [
      {
        path: 'apps/api/src/auth/localAuth.ts',
        repoPath: 'apps/api/src/auth/localAuth.ts',
        role: 'Salted scrypt hashing, HMAC-signed HttpOnly session cookies, and Origin CSRF checks.',
      },
      {
        path: 'packages/runtime/src/mcp/mcpGuard.ts',
        repoPath: 'packages/runtime/src/mcp/mcpGuard.ts',
        role: 'SHA-256 tool schema pinning, durable Temporal approvals, and untrusted output framing.',
      },
      {
        path: 'packages/platform/src/urlSafety.ts',
        repoPath: 'packages/platform/src/urlSafety.ts',
        role: 'DNS/IP SSRF blocking and safe manual redirect validation for web and MCP fetches.',
      },
      {
        path: 'tests/integration/',
        repoPath: 'tests/integration',
        isDir: true,
        role: 'API, sandbox and code host contract tests, run against a fake host and a real Forgejo.',
      },
      {
        path: 'tests/temporal/',
        repoPath: 'tests/temporal',
        isDir: true,
        role: 'Workflow decisions with a virtual clock, plus the real workflows in the Temporal test server.',
      },
    ],
  },
};

export const REPO_METADATA = [
  { label: 'License', value: 'MIT (Dispatch) · GPL-2.0 notice (unkernel)' },
  { label: 'Runtime', value: 'Node.js 24+ · 12-Factor OCI' },
  { label: 'Frontend', value: 'React 19 · Vite 8 · Tailwind CSS v4' },
  { label: 'Backend', value: 'Express 4 · Temporal · libfx · Zod v4' },
  { label: 'Persistence', value: 'PostgreSQL 17 · Redis 7 · Forgejo (git)' },
  { label: 'Sandbox', value: 'unkernel Linux Wasm VM / Node.js' },
] as const;

export type QuickstartMode = 'dev' | 'verify';

export const QUICKSTART_SNIPPETS: Record<
  QuickstartMode,
  {
    label: string;
    note: string;
    commands: string[];
  }
> = {
  dev: {
    label: '100% Local Stack',
    note: 'Boots PostgreSQL, Redis, Forgejo, Temporal, Ollama, Dispatch API, and Worker with zero cloud accounts.',
    commands: [
      'git clone https://github.com/swiftugandan/dispatch.git',
      'cd dispatch && cp .env.example .env',
      'docker compose --profile ollama up --build',
    ],
  },
  verify: {
    label: 'Verify & build',
    note: 'Runs TypeScript checks, ESLint, automated unit & route tests, and production bundle build.',
    commands: [
      'npm test',
      'npm run lint && npm run lint:code',
      'npm run build && npm start',
    ],
  },
};

export const MIT_LICENSE_TEXT = `MIT License

Copyright (c) 2026 Dispatch Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.`;

export function getConfiguredRepoUrl(): string {
  const raw =
    typeof window !== 'undefined' ? window.__DISPATCH_RUNTIME_CONFIG__?.repoUrl : undefined;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'https:') {
        return parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      // Fall back to default public repository URL
    }
  }
  return DEFAULT_REPO_URL;
}

export function getRepoPathUrl(repoUrl: string, repoPath: string, isDir = false): string {
  const cleanBase = repoUrl.replace(/\/+$/, '');
  const cleanPath = repoPath.replace(/^\/+/, '');
  return `${cleanBase}/${isDir ? 'tree' : 'blob'}/main/${cleanPath}`;
}

