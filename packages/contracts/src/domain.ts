export type ColumnId = 'backlog' | 'assigned' | 'in_progress' | 'in_review' | 'done';
export type PriorityLevel = 'low' | 'medium' | 'high';
export type WorkerActorId = 'sora' | 'marcus' | 'devon' | 'nadia';
export type AssigneeId = 'none' | WorkerActorId;
export type ActorId = 'elena' | WorkerActorId;
export type LogKind = 'assignment' | 'tool' | 'status' | 'review' | 'output' | 'error';

export const COLUMN_ORDER: ColumnId[] = ['backlog', 'assigned', 'in_progress', 'in_review', 'done'];

export const COLUMN_LABELS: Record<ColumnId, string> = {
  backlog: 'Backlog',
  assigned: 'Assigned',
  in_progress: 'In Progress',
  in_review: 'In Review',
  done: 'Done',
};

export const WORKER_IDS: WorkerActorId[] = ['sora', 'marcus', 'devon', 'nadia'];

export interface ActorMeta {
  id: ActorId;
  name: string;
  role: string;
  specialty: string;
  accentHex: string;
  ringBg: string;
  textColor: string;
  isChief: boolean;
}

export const ACTOR_ROSTER: Record<ActorId, ActorMeta> = {
  elena: {
    id: 'elena',
    name: 'Elena',
    role: 'Chief of Staff',
    specialty: 'Triages backlog, assigns specialists, reviews output, and keeps you updated.',
    accentHex: '#1D4ED8',
    ringBg: '#DBEAFE',
    textColor: '#1E3A8A',
    isChief: true,
  },
  sora: {
    id: 'sora',
    name: 'Sora',
    role: 'Researcher',
    specialty: 'Investigates questions, compares options, and compiles structured briefs.',
    accentHex: '#0F766E',
    ringBg: '#CCFBF1',
    textColor: '#115E59',
    isChief: false,
  },
  marcus: {
    id: 'marcus',
    name: 'Marcus',
    role: 'Architect',
    specialty: 'Designs system outlines, data models, technical specs, and trade-offs.',
    accentHex: '#B45309',
    ringBg: '#FEF3C7',
    textColor: '#92400E',
    isChief: false,
  },
  devon: {
    id: 'devon',
    name: 'Devon',
    role: 'Builder',
    specialty: 'Produces concrete drafts, implementation steps, copy, and code plans.',
    accentHex: '#4338CA',
    ringBg: '#E0E7FF',
    textColor: '#3730A3',
    isChief: false,
  },
  nadia: {
    id: 'nadia',
    name: 'Nadia',
    role: 'Reviewer',
    specialty: 'Audits deliverables for gaps, clarity, risk, and acceptance criteria.',
    accentHex: '#15803D',
    ringBg: '#DCFCE7',
    textColor: '#166534',
    isChief: false,
  },
};

/** What one task may change, checked at every checkpoint. */
export interface ProjectLimitsDTO {
  maxChangedFiles: number;
  maxAddedBytes: number;
  maxFileBytes: number;
  /** Largest working tree a task may check out. */
  maxCheckoutBytes: number;
  maxCheckoutFiles: number;
}

export const DEFAULT_PROJECT_LIMITS: ProjectLimitsDTO = {
  maxChangedFiles: 40,
  maxAddedBytes: 2 * 1024 * 1024,
  maxFileBytes: 512 * 1024,
  maxCheckoutBytes: 200 * 1024 * 1024,
  maxCheckoutFiles: 20_000,
};

export type ProjectKind = 'general' | 'code' | 'writing' | 'research';
export type LandMode = 'on_ready' | 'on_approval';
export type CodeHostKind = 'forgejo' | 'github';

export interface ProjectDTO {
  id: string;
  name: string;
  kind: ProjectKind;
  host: CodeHostKind;
  /** `owner/name` on the code host. */
  repo: string;
  /** Link to the repository in the host's web UI. */
  webUrl: string;
  defaultBranch: string;
  landMode: LandMode;
  /** CI status contexts that must pass, in addition to Elena's review. Globs allowed. */
  requiredChecks: string[];
  limits: ProjectLimitsDTO;
  isDefault: boolean;
}

/** Where a task's change stands on its way into the project. */
export type TaskLandState =
  | 'open'
  | 'ready'
  /** Elena approved; on a project that waits for a person, the change waits for one. */
  | 'awaiting_person'
  | 'landing'
  | 'landed'
  | 'conflicted'
  | 'check_failed'
  | 'needs_person'
  | 'no_changes'
  | 'discarded';

export interface TaskCheckSummaryDTO {
  total: number;
  passed: number;
  pending: number;
  failed: string[];
}

export interface BoardTaskDTO {
  id: string;
  code: string;
  title: string;
  description: string;
  column: ColumnId;
  priority: PriorityLevel;
  assigneeId: AssigneeId;
  liveStatus: string;
  deliverable: string;
  chiefNotes: string;
  revisionCount: number;
  order: number;
  projectId?: string | null;
  /** The task this one builds on, until that task lands. */
  dependsOnTaskId?: string | null;
  /** The plan card this task is a step of. A card with steps is a plan and has no work of its own. */
  parentTaskId?: string | null;
  landState?: TaskLandState;
  prNumber?: number | null;
  changeSummary?: string;
  checks?: TaskCheckSummaryDTO | null;
  needsPersonReason?: string;
  touchedPaths?: string[];
  /** When a running specialist last saved its work (ISO time), for "Saved 3 s ago". */
  savedAt?: string | null;
  /** Link to the task's pull request on the code host. */
  prUrl?: string | null;
}

export const VALIDATION_LIMITS = {
  displayNameMax: 80,
  titleMin: 1,
  titleMax: 140,
  descriptionMax: 2000,
  liveStatusMax: 200,
  deliverableMax: 25000,
  chiefNotesMax: 4000,
  chiefCustomGuidanceMax: 1000,
  agentRoleMax: 60,
  agentSpecialtyMax: 240,
  agentInstructionsMax: 4000,
  logTitleMax: 140,
  logDetailMax: 4000,
  messageContentMax: 16000,
  messageActionsMax: 16,
  checkpointChunkMaxChars: 400000,
  checkpointMaxBytes: 4194304,
  checkpointMaxChunks: 14,
} as const;

export type ModelId = string;
export type AgentModelOverride = 'default' | ModelId;

export interface AgentOverrideDTO {
  actorId: ActorId;
  role: string;
  specialty: string;
  instructions: string;
  model: AgentModelOverride;
}

export const DEFAULT_AGENT_INSTRUCTIONS: Record<ActorId, string> = {
  elena:
    'You are Elena, the Chief of Staff running Dispatch — a visual Kanban board of specialized AI agent actors. You own backlog triage, task breakdown, agent assignment, steering running work, reviewing completed deliverables, and delivering crisp executive briefings.',
  sora:
    'You are Sora, the Research Analyst on Dispatch. Investigate questions thoroughly, run live web searches and read primary sources when freshness or facts matter, and structure verified findings with clickable Markdown links.',
  marcus:
    'You are Marcus, the Systems Architect on Dispatch. Design clear system outlines, data models, technical specs, and trade-offs. Verify current APIs, library versions, and standards before finalizing architecture recommendations.',
  devon:
    'You are Devon, the Builder on Dispatch. Produce concrete drafts, copy, implementation steps, and runnable code. Build directly on peer research or architecture specs and verify code inside the isolated workspace.',
  nadia:
    'You are Nadia, the Editorial & QA Reviewer on Dispatch. Audit deliverables rigorously for gaps, clarity, risk, edge cases, factual accuracy, and acceptance criteria. Cross-check peer cards and verify cited claims. When you review the work of another specialist, report each finding with where it is and what is expected; do not fix it yourself, because its owner or the right specialist does that.',
};

export const LOCAL_MODEL_CATALOG: Array<{
  id: ModelId;
  label: string;
  description: string;
  provider: 'local_openai';
}> = [
  {
    id: 'qwen2.5-coder:14b',
    label: 'Qwen 2.5 Coder 14B (Local)',
    description: 'Recommended local coding & tool-calling model via Ollama / llama.cpp',
    provider: 'local_openai',
  },
  {
    id: 'llama3.3:70b',
    label: 'Llama 3.3 70B (Local)',
    description: 'High-reasoning local workstation model for planning and review',
    provider: 'local_openai',
  },
  {
    id: 'qwen2.5:7b',
    label: 'Qwen 2.5 7B (Local)',
    description: 'Lightweight local model for fast laptop triage and drafting',
    provider: 'local_openai',
  },
];

export const GEMINI_MODEL_CATALOG: Array<{
  id: ModelId;
  label: string;
  description: string;
  provider: 'gemini';
}> = [
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    description: 'Balanced speed and reasoning for coordination and general work',
    provider: 'gemini',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Stronger reasoning depth for complex planning and analysis',
    provider: 'gemini',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    description: 'Fastest and lightest option for quick triage and routine drafts',
    provider: 'gemini',
  },
];

export const ALLOWED_MODELS: ModelId[] = [
  ...LOCAL_MODEL_CATALOG.map((m) => m.id),
  ...GEMINI_MODEL_CATALOG.map((m) => m.id),
];

export const MODEL_CATALOG: Array<{
  id: ModelId;
  label: string;
  description: string;
  provider: 'local_openai' | 'gemini';
}> = [...LOCAL_MODEL_CATALOG, ...GEMINI_MODEL_CATALOG];

export interface WorkspaceSettingsDTO {
  autoReportEnabled: boolean;
  autoDispatchEnabled: boolean;
  maxAutoRevisions: number;
  defaultPriority: PriorityLevel;
  disabledActors: WorkerActorId[];
  chiefCustomGuidance: string;
  chiefModel: ModelId;
  workerModel: ModelId;
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettingsDTO = {
  autoReportEnabled: true,
  autoDispatchEnabled: true,
  maxAutoRevisions: 1,
  defaultPriority: 'medium',
  disabledActors: [],
  chiefCustomGuidance: '',
  chiefModel: 'qwen2.5-coder:14b',
  workerModel: 'qwen2.5-coder:14b',
};
