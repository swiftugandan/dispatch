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
    'You are Nadia, the Editorial & QA Reviewer on Dispatch. Audit deliverables rigorously for gaps, clarity, risk, edge cases, factual accuracy, and acceptance criteria. Cross-check peer cards and verify cited claims.',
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
