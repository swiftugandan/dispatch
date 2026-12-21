import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, ArrowUpRight, Check, Menu, RotateCcw, X } from 'lucide-react';
import craftDetailImage from '../assets/images/dispatch_craft_detail_1797842707777.jpg';
import { ACTOR_PORTRAITS } from '../lib/actors';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  WORKER_IDS,
  type ColumnId,
  type WorkerActorId,
} from '../shared/types';

const EASE_STUDIO: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface LandingPageProps {
  isSignedIn?: boolean;
  signingIn: boolean;
  authError: string | null;
  onSignIn: () => void;
}

interface PreviewCard {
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

interface PreviewScenario {
  id: string;
  label: string;
  summary: string;
  elenaDirective: string;
  defaultCardId: string;
  cards: PreviewCard[];
}

const PREVIEW_SCENARIOS: PreviewScenario[] = [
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
        elenaNote: 'Compare p99 tail latency, cold-start behavior, and SOC 2 posture with direct citations.',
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
        deliverableLines: [
          'Peak RSS under 128 MB on 100k rows',
          'Zero unhandled promise rejections',
        ],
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
        elenaNote: 'External write action paused by Dispatch guardrails. Inspect payload and approve or decline.',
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

const MODEL_STEPS = [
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

const LANE_OWNERSHIP: Record<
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

const WORKER_DETAILS: Record<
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
    focus: 'Concrete implementation, copy, scripts, and verified sandbox execution across four runtimes.',
    tools: 'Python · Node.js · Bun · GCC · Guarded MCP writes',
    boundary: 'Runs tests inside an isolated per-card workspace and pauses external writes for approval.',
  },
  nadia: {
    index: '04',
    focus: 'Critical review for gaps, clarity, operational risk, edge cases, and acceptance criteria.',
    tools: 'Deliverable audit · Regression checks · Sign-off notes',
    boundary: 'Challenges assumptions and ensures every requirement is demonstrably met.',
  },
};

const CAPABILITIES = [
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
    title: 'Isolated compute workspace per card',
    body: 'Every task receives its own ephemeral directory with Python, Node.js, Bun, and GCC available on demand. Generated scripts, reports, and data files stay inspectable and downloadable.',
    spec: 'Per-task sandbox · 4 native runtimes · Artifact downloads',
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
    title: 'Authentication, private persistence, and execution safeguards',
    body: 'Protected by Google Sign-In via Firebase Auth, server-verified JWTs, and private per-user Firestore rules. Connector endpoints enforce SSRF blocking, OAuth tokens are encrypted at rest, and write actions require explicit confirmation.',
    spec: 'Firebase Auth · Private Firestore rules · SSRF protection · Encrypted tokens',
  },
];

const TECH_SPECS = [
  {
    label: 'Orchestration',
    detail: 'libfx stateful actors · Parallel specialists · Automatic Chief of Staff handoffs',
  },
  {
    label: 'Auth & persistence',
    detail: 'Google Sign-In · Server-verified JWTs · Private per-user Firestore workspaces',
  },
  {
    label: 'Compute runtime',
    detail: 'Per-card sandbox · Python, Node.js, Bun, GCC · Downloadable task artifacts',
  },
  {
    label: 'MCP connectors',
    detail: 'Streamable HTTP · OAuth 2.1 PKCE · SHA-256 schema pinning · Inline write approvals',
  },
];

function EditorialImage({
  src,
  alt,
  className = '',
  imgClassName = '',
  fallbackLabel,
  priority = false,
}: {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  fallbackLabel: string;
  priority?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <div className={`relative overflow-hidden bg-[#EAECEF] ${className}`}>
      {!failed ? (
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          onError={() => setFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover ${imgClassName}`}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-[#E5E7EB] text-[#4B5563] text-sm font-medium tracking-tight p-6 text-center">
          {fallbackLabel}
        </div>
      )}
    </div>
  );
}

export function LandingPage({ isSignedIn = false, signingIn, authError, onSignIn }: LandingPageProps) {
  const prefersReducedMotion = useReducedMotion();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeScenarioId, setActiveScenarioId] = useState<string>(PREVIEW_SCENARIOS[0].id);
  const [selectedCardId, setSelectedCardId] = useState<string>(PREVIEW_SCENARIOS[0].defaultCardId);
  const [mcpDecision, setMcpDecision] = useState<'pending' | 'approved' | 'declined'>('pending');
  const [activeStage, setActiveStage] = useState<ColumnId>('in_progress');
  const [selectedWorker, setSelectedWorker] = useState<WorkerActorId | null>(null);

  const elena = ACTOR_ROSTER.elena;
  const activeScenario =
    PREVIEW_SCENARIOS.find((scenario) => scenario.id === activeScenarioId) ?? PREVIEW_SCENARIOS[0];
  const selectedCard =
    activeScenario.cards.find((card) => card.id === selectedCardId) ?? activeScenario.cards[0];
  const selectedOwner = ACTOR_ROSTER[selectedCard.assignee];

  const primaryActionLabel = isSignedIn
    ? 'Open your workspace'
    : signingIn
    ? 'Opening Google Sign-In…'
    : 'Open your workspace';

  const navActionLabel = isSignedIn ? 'Workspace' : signingIn ? 'Signing in…' : 'Sign in';

  const handleSelectScenario = (scenario: PreviewScenario) => {
    setActiveScenarioId(scenario.id);
    setSelectedCardId(scenario.defaultCardId);
    setMcpDecision('pending');
  };

  const revealInitial = prefersReducedMotion ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 };
  const revealAnimate = { opacity: 1, y: 0 };
  const revealTransition = (delay = 0) =>
    prefersReducedMotion ? { duration: 0 } : { duration: 0.45, delay, ease: EASE_STUDIO };

  return (
    <div id="top" className="min-h-screen w-full overflow-x-clip bg-[#F6F7F8] text-[#111318] flex flex-col">
      {/* Top Bar: strictly 3 balanced zones, single line, WCAG focus-visible rings */}
      <header className="sticky top-0 z-40 h-14 sm:h-16 bg-white/94 backdrop-blur-md border-b border-[#E2E5E9]">
        <div className="max-w-[1380px] mx-auto h-full px-4 sm:px-6 md:px-10 lg:px-12 flex items-center justify-between gap-4 md:gap-8">
          <a
            href="#top"
            className="font-display text-[17px] sm:text-[18px] font-bold tracking-[-0.035em] text-[#111318] whitespace-nowrap shrink-0 rounded-xs focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
          >
            Dispatch
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-8 text-[13.5px] font-medium text-[#4B5563]"
          >
            {[
              { href: '#model', label: 'Model' },
              { href: '#team', label: 'Team' },
              { href: '#capabilities', label: 'Capabilities' },
              { href: '#safeguards', label: 'Safeguards' },
            ].map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="hover:text-[#111318] transition-colors duration-150 whitespace-nowrap shrink-0 py-1 border-b border-transparent hover:border-[#111318] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!isSignedIn && signingIn}
              onClick={onSignIn}
              className="min-h-[40px] sm:min-h-0 px-3.5 sm:px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-[0.99] rounded-sm transition-[background-color,transform] duration-150 whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {navActionLabel}
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="md:hidden w-10 h-10 -mr-1.5 flex items-center justify-center text-[#111318] hover:bg-[#F3F4F6] rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        <AnimatePresence>
          {mobileMenuOpen && (
            <motion.nav
              aria-label="Mobile navigation"
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.16, ease: EASE_STUDIO }}
              className="md:hidden bg-white border-b border-[#E2E5E9] shadow-lg px-4 py-2"
            >
              {[
                { href: '#model', label: 'Model' },
                { href: '#team', label: 'Team' },
                { href: '#capabilities', label: 'Capabilities' },
                { href: '#safeguards', label: 'Safeguards' },
              ].map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex items-center min-h-[44px] text-[15px] font-medium text-[#111318] border-b border-[#F1F5F9] last:border-b-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                >
                  {item.label}
                </a>
              ))}
            </motion.nav>
          )}
        </AnimatePresence>
      </header>

      <main className="flex-1">
        {/* SECTION 1 — ARCHITECTURAL HERO + INTERACTIVE BOARD SHOWCASE */}
        <section className="bg-white border-b border-[#E2E5E9]">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 pt-10 sm:pt-14 md:pt-20 pb-14 sm:pb-20 md:pb-24">
            <motion.div
              initial={revealInitial}
              animate={revealAnimate}
              transition={revealTransition(0)}
              className="grid grid-cols-1 lg:grid-cols-12 gap-y-6 lg:gap-x-12 items-end"
            >
              <div className="lg:col-span-7">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3.5 sm:mb-4">
                  Agent operations board
                </p>
                <h1 className="font-display font-semibold tracking-[-0.04em] text-[#111318] text-[clamp(2.35rem,4.7vw,4.4rem)] leading-[1.03] text-balance">
                  Give one brief.
                  <br />
                  Watch the board deliver.
                </h1>
              </div>

              <div className="lg:col-span-5 lg:pb-1.5">
                <p className="text-[15.5px] sm:text-[16.5px] leading-[1.6] text-[#4B5563] max-w-[44ch]">
                  Speak to Elena, your Chief of Staff. She breaks goals into scoped cards, dispatches
                  four specialists across five lanes, runs sandboxed code and guarded HTTP MCP tools,
                  and signs off on every deliverable.
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                  <button
                    type="button"
                    disabled={!isSignedIn && signingIn}
                    onClick={onSignIn}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 text-[14px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-[0.99] rounded-sm transition-[background-color,transform] duration-150 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                  >
                    <span>{primaryActionLabel}</span>
                    <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </button>

                  <a
                    href="#model"
                    className="inline-flex items-center min-h-[44px] text-[14px] font-medium text-[#111318] border-b border-[#D1D5DB] hover:border-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
                  >
                    See how it works
                  </a>
                </div>

                {authError && (
                  <p
                    role="alert"
                    className="mt-4 text-[13px] text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 rounded-sm"
                  >
                    {authError}
                  </p>
                )}
              </div>
            </motion.div>

            {/* Interactive Dispatch Workspace Preview */}
            <motion.div
              initial={revealInitial}
              animate={revealAnimate}
              transition={revealTransition(0.1)}
              className="mt-10 sm:mt-14"
            >
              <div className="border border-[#D5D9E0] bg-[#F6F7F8] rounded-sm overflow-hidden shadow-[0_12px_36px_-18px_rgba(17,19,24,0.14)]">
                {/* Preview Command Strip */}
                <div className="bg-white border-b border-[#E2E5E9] px-4 sm:px-5 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div
                    role="tablist"
                    aria-label="Dispatch workflow scenarios"
                    className="flex flex-wrap items-center gap-1"
                  >
                    {PREVIEW_SCENARIOS.map((scenario) => {
                      const isActive = scenario.id === activeScenario.id;
                      return (
                        <button
                          key={scenario.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => handleSelectScenario(scenario)}
                          className={`px-3 py-1.5 text-[13px] font-medium rounded-sm transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                            isActive
                              ? 'bg-[#111318] text-white'
                              : 'text-[#4B5563] hover:text-[#111318] hover:bg-[#F3F4F6]'
                          }`}
                        >
                          {scenario.label}
                        </button>
                      );
                    })}
                  </div>

                  <p className="text-[12.5px] text-[#4B5563] tabular-nums whitespace-nowrap">
                    {activeScenario.summary}
                  </p>
                </div>

                {/* Main Split: 5-Lane Mini Board + Live Card & Chief Inspector */}
                <div className="grid grid-cols-1 lg:grid-cols-12">
                  {/* 5-Lane Kanban Board */}
                  <div className="lg:col-span-8 p-3 sm:p-4 overflow-x-auto kanban-scroll">
                    <div className="grid grid-cols-5 gap-2.5 min-w-[660px]">
                      {COLUMN_ORDER.map((columnId) => {
                        const laneCards = activeScenario.cards.filter((c) => c.column === columnId);
                        return (
                          <div key={columnId} className="flex flex-col min-w-0">
                            <div className="flex items-baseline justify-between px-1 pb-2 mb-2 border-b border-[#E2E5E9]">
                              <span className="text-[12px] font-semibold text-[#111318] truncate">
                                {COLUMN_LABELS[columnId]}
                              </span>
                              <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                                {laneCards.length}
                              </span>
                            </div>

                            <div className="flex flex-col gap-2">
                              {laneCards.map((card) => {
                                const isSelected = card.id === selectedCard.id;
                                const owner = ACTOR_ROSTER[card.assignee];
                                const isMcpCard = Boolean(card.mcpApproval);
                                const resolvedLabel =
                                  isMcpCard && mcpDecision === 'approved'
                                    ? 'Approved & executed'
                                    : isMcpCard && mcpDecision === 'declined'
                                    ? 'Write declined'
                                    : card.statusLine;

                                return (
                                  <button
                                    key={card.id}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() => setSelectedCardId(card.id)}
                                    className={`w-full text-left p-2.5 rounded-sm border transition-[border-color,background-color,box-shadow] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                                      isSelected
                                        ? 'bg-white border-[#1D4ED8] shadow-[0_2px_8px_rgba(29,78,216,0.10)]'
                                        : 'bg-white/95 border-[#E2E5E9] hover:border-[#BFC6D1]'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-1.5">
                                      <span className="font-mono text-[10.5px] font-medium text-[#6B7280] tabular-nums">
                                        {card.code}
                                      </span>
                                      <span
                                        className={`text-[10.5px] font-medium ${
                                          card.priority === 'High'
                                            ? 'text-[#1D4ED8]'
                                            : 'text-[#6B7280]'
                                        }`}
                                      >
                                        {card.priority}
                                      </span>
                                    </div>

                                    <p className="mt-1.5 text-[12.5px] font-medium leading-[1.35] text-[#111318] line-clamp-2">
                                      {card.title}
                                    </p>

                                    <div className="mt-2.5 pt-2 border-t border-[#F1F5F9] flex items-center gap-1.5 min-w-0">
                                      <img
                                        src={ACTOR_PORTRAITS[card.assignee]}
                                        alt=""
                                        referrerPolicy="no-referrer"
                                        className="w-4 h-4 rounded-xs object-cover object-top shrink-0"
                                      />
                                      <span className="text-[11px] font-medium text-[#374151] shrink-0">
                                        {owner.name}
                                      </span>
                                    </div>

                                    <p className="mt-1 text-[11px] text-[#6B7280] truncate">
                                      {resolvedLabel}
                                    </p>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right Rail: Elena Command Brief + Selected Card Detail */}
                  <aside className="lg:col-span-4 bg-white border-t lg:border-t-0 lg:border-l border-[#E2E5E9] p-4 sm:p-5 flex flex-col justify-between gap-5">
                    <div>
                      {/* Chief of Staff directive */}
                      <div className="pb-4 border-b border-[#E2E5E9]">
                        <div className="flex items-center gap-2.5">
                          <img
                            src={ACTOR_PORTRAITS.elena}
                            alt={elena.name}
                            referrerPolicy="no-referrer"
                            className="w-7 h-7 rounded-xs object-cover object-top shrink-0 border border-[#E2E5E9]"
                          />
                          <div className="min-w-0">
                            <p className="text-[13px] font-semibold text-[#111318] leading-tight">
                              {elena.name} · {elena.role}
                            </p>
                            <p className="text-[11.5px] text-[#6B7280] leading-tight mt-0.5">
                              Active board brief
                            </p>
                          </div>
                        </div>
                        <p className="mt-2.5 text-[13px] leading-[1.55] text-[#374151]">
                          {activeScenario.elenaDirective}
                        </p>
                      </div>

                      {/* Selected Card Inspection */}
                      <div className="pt-4">
                        <div className="flex items-center justify-between gap-2 text-[12px] text-[#4B5563]">
                          <span className="font-mono font-medium text-[#1D4ED8] tabular-nums">
                            {selectedCard.code}
                          </span>
                          <span>
                            {COLUMN_LABELS[selectedCard.column]} · {selectedOwner.name}
                          </span>
                        </div>

                        <h2 className="mt-1.5 font-display text-[16px] font-semibold tracking-[-0.02em] text-[#111318] leading-snug">
                          {selectedCard.title}
                        </h2>

                        <p className="mt-2 text-[13px] leading-[1.55] text-[#4B5563]">
                          {selectedCard.elenaNote}
                        </p>

                        {/* Artifact / Execution Output Block */}
                        <div className="mt-4 bg-[#F6F7F8] border border-[#E2E5E9] rounded-sm p-3">
                          <p className="text-[11.5px] font-medium text-[#4B5563] mb-2">
                            {selectedCard.deliverableLabel}
                          </p>
                          <div className="space-y-1.5 font-mono text-[11.5px] leading-[1.5] text-[#1F2937]">
                            {selectedCard.deliverableLines.map((line) => (
                              <p key={line} className="break-words">
                                {line}
                              </p>
                            ))}
                          </div>

                          {/* Interactive MCP Write Guardrail Demo */}
                          {selectedCard.mcpApproval && (
                            <div className="mt-3 pt-3 border-t border-[#DDE1E6]">
                              <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#4B5563]">
                                <span>{selectedCard.mcpApproval.tool}</span>
                                <span className="tabular-nums">{selectedCard.mcpApproval.digest}</span>
                              </div>
                              <p className="mt-1.5 font-mono text-[11px] text-[#111318] bg-white border border-[#E2E5E9] px-2.5 py-1.5 rounded-xs break-all">
                                {selectedCard.mcpApproval.payloadPreview}
                              </p>

                              {mcpDecision === 'pending' ? (
                                <div className="mt-2.5 flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setMcpDecision('approved')}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-xs transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                                  >
                                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                    Approve write
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setMcpDecision('declined')}
                                    className="px-3 py-1.5 text-[12px] font-medium text-[#374151] bg-white border border-[#D1D5DB] hover:bg-[#F3F4F6] rounded-xs transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                                  >
                                    Decline
                                  </button>
                                </div>
                              ) : (
                                <div className="mt-2.5 flex items-center justify-between gap-2">
                                  <span className="text-[12px] font-medium text-[#111318]">
                                    {mcpDecision === 'approved'
                                      ? 'Approved — Linear issue PLAT-419 created.'
                                      : 'Declined — Devon halted without writing.'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setMcpDecision('pending')}
                                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
                                  >
                                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                    Reset
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-[#E2E5E9] flex items-center justify-between text-[12px] text-[#6B7280]">
                      <span>Select any card on the board to inspect</span>
                      <span className="font-mono tabular-nums text-[#111318]">
                        {activeScenario.cards.length} tasks
                      </span>
                    </div>
                  </aside>
                </div>
              </div>
            </motion.div>
          </div>
        </section>

        {/* SECTION 2 — OPERATING MODEL & INTERACTIVE FIVE-STAGE LIFECYCLE */}
        <section id="model" className="scroll-mt-20 py-16 sm:py-24 md:py-28">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-10 lg:gap-x-12">
              <div className="lg:col-span-4">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">
                  Operating model
                </p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3vw,2.65rem)] leading-[1.1] text-balance">
                  One commander.
                  <br />
                  Four specialists.
                  <br />
                  Zero busywork.
                </h2>
                <p className="mt-4 text-[15px] leading-[1.6] text-[#4B5563] max-w-[36ch]">
                  Instead of juggling disconnected chat threads, every objective lives on a structured
                  board with clear ownership, observable state, and deterministic handoffs.
                </p>
              </div>

              <div className="lg:col-span-8">
                <div className="border-t border-[#DDE1E6] divide-y divide-[#DDE1E6]">
                  {MODEL_STEPS.map((step, idx) => (
                    <motion.div
                      key={step.index}
                      initial={revealInitial}
                      whileInView={revealAnimate}
                      viewport={{ once: true, amount: 0.25 }}
                      transition={revealTransition(idx * 0.05)}
                      className="py-7 sm:py-8 grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-6 items-baseline"
                    >
                      <span className="sm:col-span-2 font-mono text-[13px] font-medium text-[#1D4ED8] tabular-nums">
                        {step.index}.
                      </span>
                      <div className="sm:col-span-10">
                        <h3 className="font-display text-[19px] sm:text-[21px] font-semibold tracking-[-0.02em] text-[#111318]">
                          {step.title}
                        </h3>
                        <p className="mt-2 text-[15px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                          {step.body}
                        </p>
                      </div>
                    </motion.div>
                  ))}
                </div>
              </div>
            </div>

            {/* Interactive Five-Stage Lifecycle Strip */}
            <div className="mt-14 sm:mt-20 border border-[#E2E5E9] bg-white rounded-sm overflow-hidden">
              <div className="px-5 sm:px-6 py-4 border-b border-[#E2E5E9] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <h3 className="font-display text-[15px] font-semibold tracking-[-0.015em] text-[#111318]">
                  Five-stage board lifecycle
                </h3>
                <p className="text-[13px] text-[#4B5563]">
                  Select a lane to inspect its entry trigger and handoff rule
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 bg-[#E2E5E9] gap-px">
                {COLUMN_ORDER.map((columnId, index) => {
                  const stage = LANE_OWNERSHIP[columnId];
                  const isActive = activeStage === columnId;

                  return (
                    <button
                      key={columnId}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setActiveStage(columnId)}
                      className={`text-left p-5 transition-colors duration-150 flex flex-col justify-between cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1D4ED8] ${
                        isActive ? 'bg-[#F8FAFF]' : 'bg-white hover:bg-[#FAFBFC]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-[12px] tabular-nums ${
                              isActive ? 'text-[#1D4ED8] font-medium' : 'text-[#6B7280]'
                            }`}
                          >
                            0{index + 1}
                          </span>
                          <span className="text-[12px] font-medium text-[#4B5563]">
                            {stage.owner}
                          </span>
                        </div>

                        <p className="mt-3 font-display text-[16px] font-semibold tracking-[-0.02em] text-[#111318]">
                          {COLUMN_LABELS[columnId]}
                        </p>
                        <p className="mt-2 text-[13.5px] leading-[1.55] text-[#4B5563]">
                          {stage.note}
                        </p>
                      </div>

                      <div className="mt-5 h-[2px] w-full bg-[#E5E7EB]">
                        <div
                          className={`h-full transition-colors duration-150 ${stage.widthClass} ${
                            isActive ? 'bg-[#1D4ED8]' : 'bg-[#111318]'
                          }`}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Selected Stage Detail Strip */}
              <div className="px-5 sm:px-6 py-4 bg-[#F8F9FA] border-t border-[#E2E5E9] grid grid-cols-1 md:grid-cols-3 gap-4 text-[13px]">
                <div>
                  <span className="text-[#6B7280]">Selected stage</span>
                  <p className="mt-0.5 font-medium text-[#111318]">
                    {COLUMN_LABELS[activeStage]} · {LANE_OWNERSHIP[activeStage].owner}
                  </p>
                </div>
                <div>
                  <span className="text-[#6B7280]">Entry trigger</span>
                  <p className="mt-0.5 font-medium text-[#111318]">
                    {LANE_OWNERSHIP[activeStage].trigger}
                  </p>
                </div>
                <div>
                  <span className="text-[#6B7280]">Handoff rule</span>
                  <p className="mt-0.5 font-medium text-[#111318]">
                    {LANE_OWNERSHIP[activeStage].handoff}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 3 — THE TEAM ROSTER */}
        <section id="team" className="scroll-mt-20 bg-white border-y border-[#E2E5E9] py-16 sm:py-24 md:py-28">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-5 lg:gap-x-12 items-end">
              <div className="lg:col-span-7">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">
                  The team
                </p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3.2vw,2.85rem)] leading-[1.08] text-balance">
                  Five distinct minds.
                  <br />
                  One shared board.
                </h2>
              </div>
              <div className="lg:col-span-5">
                <p className="text-[15px] leading-[1.6] text-[#4B5563] max-w-[42ch]">
                  Every actor has a bounded specialty, dedicated memory thread, and explicit tool
                  permissions—coordinated under Elena so work stays sharp from intake to approval.
                </p>
              </div>
            </div>

            {/* Lead Spotlight: Elena */}
            <motion.article
              initial={revealInitial}
              whileInView={revealAnimate}
              viewport={{ once: true, amount: 0.2 }}
              transition={revealTransition(0)}
              className="mt-10 sm:mt-14 border border-[#E2E5E9] bg-[#F8F9FA] rounded-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch"
            >
              <div className="lg:col-span-5">
                <EditorialImage
                  src={ACTOR_PORTRAITS.elena}
                  alt="Elena — Chief of Staff"
                  fallbackLabel="Elena — Chief of Staff"
                  className="aspect-[4/3] lg:aspect-auto lg:h-full w-full min-h-[260px]"
                  imgClassName="object-top"
                />
              </div>

              <div className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-between">
                <div>
                  <p className="text-[13px] font-medium text-[#1D4ED8]">
                    00 · {elena.role}
                  </p>
                  <h3 className="mt-2 font-display text-[28px] sm:text-[34px] font-semibold tracking-[-0.03em] text-[#111318] leading-[1.08]">
                    {elena.name}
                  </h3>
                  <p className="mt-4 text-[15.5px] leading-[1.65] text-[#374151] max-w-[54ch]">
                    {elena.specialty} She reads the entire board before replying, converts open-ended
                    requests into structured cards, steers specialists mid-run when requirements shift,
                    and audits deliverables before closing them out.
                  </p>
                </div>

                <div className="mt-8 pt-6 border-t border-[#E2E5E9] grid grid-cols-2 sm:grid-cols-4 gap-5">
                  {[
                    { label: 'Triage', detail: 'Scopes backlog & priority' },
                    { label: 'Delegation', detail: 'Matches work to owners' },
                    { label: 'Steering', detail: 'Redirects runs live' },
                    { label: 'Sign-off', detail: 'Reviews final handoffs' },
                  ].map((item) => (
                    <div key={item.label}>
                      <p className="text-[13px] font-semibold text-[#111318]">{item.label}</p>
                      <p className="mt-1 text-[12.5px] leading-[1.45] text-[#4B5563]">
                        {item.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </motion.article>

            {/* Four Specialists Hairline Grid (gap-px prevents broken double borders at every breakpoint) */}
            <div className="mt-6 border border-[#E2E5E9] rounded-sm overflow-hidden bg-[#E2E5E9] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px">
              {WORKER_IDS.map((workerId) => {
                const actor = ACTOR_ROSTER[workerId];
                const details = WORKER_DETAILS[workerId];
                const isExpanded = selectedWorker === workerId;

                return (
                  <article
                    key={workerId}
                    className="bg-white flex flex-col justify-between transition-colors duration-150 hover:bg-[#FAFBFD]"
                  >
                    <div>
                      <EditorialImage
                        src={ACTOR_PORTRAITS[workerId]}
                        alt={`${actor.name} — ${actor.role}`}
                        fallbackLabel={`${actor.name} — ${actor.role}`}
                        className="aspect-[4/3] w-full border-b border-[#E2E5E9]"
                        imgClassName="object-top"
                      />

                      <div className="p-5 sm:p-6">
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-[#111318]">
                            {actor.name}
                          </h3>
                          <span className="font-mono text-[12px] text-[#6B7280] tabular-nums">
                            {details.index}
                          </span>
                        </div>

                        <p className="mt-0.5 text-[13px] font-medium text-[#1D4ED8]">
                          {actor.role}
                        </p>

                        <p className="mt-3 text-[14px] leading-[1.6] text-[#4B5563]">
                          {details.focus}
                        </p>
                      </div>
                    </div>

                    <div className="px-5 sm:px-6 pb-5 sm:pb-6 pt-3 border-t border-[#F1F5F9]">
                      <p className="font-mono text-[11.5px] leading-[1.5] text-[#4B5563]">
                        {details.tools}
                      </p>

                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setSelectedWorker((prev) => (prev === workerId ? null : workerId))
                        }
                        className="mt-3 text-[12.5px] font-medium text-[#111318] border-b border-[#D1D5DB] hover:border-[#111318] transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8]"
                      >
                        {isExpanded ? 'Hide working boundary' : 'Working boundary'}
                      </button>

                      <AnimatePresence initial={false}>
                        {isExpanded && (
                          <motion.p
                            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, height: 0 }}
                            transition={{ duration: prefersReducedMotion ? 0 : 0.18, ease: EASE_STUDIO }}
                            className="mt-2.5 text-[13px] leading-[1.55] text-[#374151] overflow-hidden"
                          >
                            {details.boundary}
                          </motion.p>
                        )}
                      </AnimatePresence>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION 4 — CAPABILITIES, MCP CONNECTORS & SAFEGUARDS */}
        <section id="capabilities" className="scroll-mt-20 py-16 sm:py-24 md:py-28">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-12 lg:gap-x-12 items-start">
              {/* Left Sticky Architectural Summary & Material Photograph */}
              <div className="lg:col-span-5 lg:sticky lg:top-24">
                <p className="text-[13px] font-medium text-[#1D4ED8] mb-3">
                  Capabilities & infrastructure
                </p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-[#111318] text-[clamp(1.85rem,3vw,2.65rem)] leading-[1.1] text-balance">
                  Built for real execution, not chat transcripts.
                </h2>
                <p className="mt-4 text-[15px] leading-[1.6] text-[#4B5563] max-w-[42ch]">
                  Dispatch pairs stateful actor orchestration with real compute, live web sources,
                  and governed external MCP integrations—without leaking secrets or losing track of
                  changes.
                </p>

                <figure className="mt-8 border border-[#E2E5E9] bg-white p-2 rounded-sm">
                  <EditorialImage
                    src={craftDetailImage}
                    alt="Architectural detail representing structured workspace precision"
                    fallbackLabel="Dispatch infrastructure craft"
                    className="aspect-[4/3] w-full rounded-xs"
                  />
                  <figcaption className="px-2 pt-2.5 pb-1 text-[12px] text-[#6B7280] flex items-center justify-between gap-2">
                    <span>Deterministic workspaces & explicit guardrails</span>
                    <span className="font-mono tabular-nums text-[#4B5563]">01—05</span>
                  </figcaption>
                </figure>
              </div>

              {/* Right Numbered Capability Ledger (zero decorative row icons) */}
              <div className="lg:col-span-7 border-t border-[#DDE1E6] divide-y divide-[#DDE1E6]">
                {CAPABILITIES.map((cap) => (
                  <div
                    key={cap.index}
                    id={cap.id}
                    className="scroll-mt-24 py-7 sm:py-8 grid grid-cols-1 sm:grid-cols-12 gap-3 sm:gap-6 items-baseline"
                  >
                    <span className="sm:col-span-2 font-mono text-[13px] font-medium text-[#1D4ED8] tabular-nums">
                      {cap.index}.
                    </span>

                    <div className="sm:col-span-10">
                      <h3 className="font-display text-[19px] sm:text-[21px] font-semibold tracking-[-0.02em] text-[#111318]">
                        {cap.title}
                      </h3>
                      <p className="mt-2.5 text-[15px] leading-[1.65] text-[#4B5563] max-w-[58ch]">
                        {cap.body}
                      </p>
                      <p className="mt-3.5 font-mono text-[12px] leading-[1.55] text-[#374151]">
                        {cap.spec}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Balanced 4-Column Specification Strip */}
            <div className="mt-14 sm:mt-20 border border-[#E2E5E9] rounded-sm overflow-hidden bg-[#E2E5E9] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px">
              {TECH_SPECS.map((item) => (
                <div key={item.label} className="bg-white p-5 sm:p-6">
                  <p className="text-[13px] font-semibold text-[#111318]">{item.label}</p>
                  <p className="mt-2 text-[13.5px] leading-[1.55] text-[#4B5563]">{item.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 5 — DARK ARCHITECTURAL CLOSING BAND */}
        <section className="bg-[#111318] text-white">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 py-16 sm:py-22 md:py-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-y-8 lg:gap-x-12 items-end">
              <div className="lg:col-span-7">
                <p className="text-[13px] font-medium text-[#93C5FD] mb-3.5">
                  Ready when you are
                </p>
                <h2 className="font-display font-semibold tracking-[-0.03em] text-white text-[clamp(2rem,3.8vw,3.3rem)] leading-[1.06] text-balance">
                  Move from one-off prompts to a managed board.
                </h2>
                <p className="mt-4 text-[15.5px] leading-[1.65] tracking-[0.01em] text-[#D1D5DB] max-w-[48ch]">
                  Sign in with Google to open your private Dispatch workspace. Elena and her four
                  specialists are ready for your first brief.
                </p>
              </div>

              <div className="lg:col-span-5 lg:flex lg:flex-col lg:items-end">
                <button
                  type="button"
                  disabled={!isSignedIn && signingIn}
                  onClick={onSignIn}
                  className="inline-flex items-center justify-center gap-2 min-h-[46px] px-6 py-3 text-[14.5px] font-medium text-[#111318] bg-white hover:bg-[#F3F4F6] active:scale-[0.99] rounded-sm transition-[background-color,transform] duration-150 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <span>{primaryActionLabel}</span>
                  <ArrowUpRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>
                <p className="mt-3 text-[12.5px] tracking-[0.01em] text-[#9CA3AF]">
                  Google Sign-In · Private per-user Firestore workspace
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* QUIET EDITORIAL FOOTER */}
      <footer className="bg-white border-t border-[#E2E5E9]">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 md:px-10 lg:px-12 py-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[#4B5563]">
            <a
              href="#top"
              className="font-display text-[15px] font-bold tracking-[-0.03em] text-[#111318] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Dispatch
            </a>
            <span aria-hidden="true" className="text-[#D1D5DB]">
              ·
            </span>
            <span>Agent Operations Board</span>
            <span aria-hidden="true" className="text-[#D1D5DB]">
              ·
            </span>
            <span>© 2026 Dispatch</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] font-medium text-[#4B5563]">
            <a
              href="#model"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Model
            </a>
            <a
              href="#team"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Team
            </a>
            <a
              href="#capabilities"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Capabilities
            </a>
            <a
              href="#safeguards"
              className="hover:text-[#111318] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              Safeguards
            </a>
            <button
              type="button"
              disabled={!isSignedIn && signingIn}
              onClick={onSignIn}
              className="text-[#1D4ED8] hover:text-[#1E40AF] transition-colors duration-150 disabled:opacity-50 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1D4ED8] rounded-xs"
            >
              {navActionLabel}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
