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

export type ChiefBoardMutation =
  | {
      type: 'create_task';
      tempId: string;
      code: string;
      title: string;
      description: string;
      priority: PriorityLevel;
      assigneeId: AssigneeId;
      column: ColumnId;
      chiefNotes: string;
      dispatchImmediately: boolean;
    }
  | {
      type: 'assign_task';
      taskId: string;
      assigneeId: WorkerActorId;
      column: 'assigned' | 'in_progress';
      chiefNotes: string;
      liveStatus: string;
      dispatchImmediately: boolean;
    }
  | {
      type: 'move_task';
      taskId: string;
      column: ColumnId;
      liveStatus: string;
      chiefNotes?: string;
    }
  | {
      type: 'review_task';
      taskId: string;
      verdict: 'approve' | 'revise';
      chiefNotes: string;
      assigneeId?: WorkerActorId;
      redispatch?: boolean;
    }
  | {
      type: 'steered_agent';
      taskId: string;
      actorId: WorkerActorId;
      guidance: string;
      appliedLive: boolean;
    };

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

export type ModelId = 'gemini-helium' | 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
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

export const ALLOWED_MODELS: ModelId[] = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
];

export const MODEL_CATALOG: Array<{
  id: ModelId;
  label: string;
  description: string;
}> = [
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    description: 'Balanced speed and reasoning for coordination and general work',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Stronger reasoning depth for complex planning and analysis',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    description: 'Fastest and lightest option for quick triage and routine drafts',
  },
];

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
  chiefModel: 'gemini-helium',
  workerModel: 'gemini-helium',
};

export interface AdminStatusResponse {
  ok: boolean;
  isAdmin: boolean;
  email?: string;
  model: string;
  libfxBackend: string;
  uptimeSeconds: number;
  computeSandbox: {
    enabled: boolean;
    maxFileWriteBytes: number;
    maxTotalBytes: number;
    maxFiles: number;
    defaultTimeoutMs: number;
    maxTimeoutMs: number;
    allowedCommands: string[];
  };
  activeWorkerCount: number;
  activeWorkerTaskIds: string[];
}

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  updatedAt: string;
}

export interface WorkspaceListResponse {
  files: WorkspaceFileEntry[];
  totalBytes: number;
  maxBytes: number;
  fileCount: number;
  maxFiles: number;
}

export interface WorkerReportDTO {
  taskId: string;
  code: string;
  title: string;
  actorId: WorkerActorId;
  actorName: string;
  actorRole: string;
  outcome: 'submitted' | 'failed';
  summary: string;
  deliverablePreview: string;
  filesCreated: string[];
  errorMessage?: string;
  revisionCount: number;
}

// --- Online Streamable HTTP MCP Connectors ---

export type McpAuthType = 'none' | 'bearer' | 'headers' | 'oauth';
export type McpWritePolicy = 'confirm' | 'block' | 'allow';
export type McpToolRiskClass = 'read' | 'write' | 'destructive';
export type McpAgentScopeMode = 'all' | 'selected';
export type McpOAuthRegistrationMode = 'none' | 'cimd' | 'dcr' | 'manual';

export const MCP_VALIDATION_LIMITS = {
  maxConnectorsPerUser: 24,
  nameMax: 60,
  slugMax: 24,
  urlMax: 500,
  scopeMax: 400,
  clientIdMax: 256,
  maxHeaderNames: 12,
  headerNameMax: 64,
  maxAllowedTools: 100,
  maxDiscoveredTools: 100,
  toolNameMax: 128,
  toolDescriptionMax: 600,
  softActiveToolBudgetPerAgent: 25,
  hardActiveToolBudgetPerAgent: 60,
  approvalTimeoutMs: 120_000,
} as const;

export interface McpDiscoveredToolDTO {
  name: string;
  description: string;
  riskClass: McpToolRiskClass;
  schemaHash: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface McpConnectorDTO {
  id: string;
  name: string;
  slug: string;
  url: string;
  authType: McpAuthType;
  enabled: boolean;
  agentScopeMode: McpAgentScopeMode;
  scopedActors: ActorId[];
  writePolicy: McpWritePolicy;
  allowedTools: string[];
  pinnedHashes: Record<string, string>;
  discoveredTools: McpDiscoveredToolDTO[];
  oauthClientId: string;
  oauthScope: string;
  oauthRegistrationMode: McpOAuthRegistrationMode;
  headerNames: string[];
  negotiatedProtocolVersion: string;
  serverName: string;
  serverVersion: string;
  lastDiscoveredAt: string | null;
}

export type McpVaultHealthState =
  | 'public'
  | 'connected'
  | 'configured'
  | 'needs_auth'
  | 'expired'
  | 'step_up_required'
  | 'circuit_open';

export interface McpConnectorRuntimeStatus {
  connectorId: string;
  state: McpVaultHealthState;
  hasCredential: boolean;
  credentialHint?: string;
  headerNames?: string[];
  expiresAt?: number | null;
  hasRefreshToken?: boolean;
  grantedScope?: string;
  requiredScope?: string;
  circuitOpenUntil?: number | null;
  lastError?: string | null;
}

export interface McpStatusResponse {
  ok: boolean;
  vaultPersistence: 'encrypted_vault' | 'session_memory';
  callbackUrl: string;
  clientMetadataUrl: string;
  connectors: Record<string, McpConnectorRuntimeStatus>;
}

export interface McpDiscoverResponse {
  ok: boolean;
  connectorId: string;
  negotiatedProtocolVersion: string;
  serverName: string;
  serverVersion: string;
  latencyMs: number;
  tools: Array<
    McpDiscoveredToolDTO & {
      rawDescription: string;
      inputSchema: Record<string, unknown>;
      driftedFromPin: boolean;
      previousHash?: string;
    }
  >;
}

export interface McpApprovalRequestEvent {
  approvalId: string;
  connectorId: string;
  connectorName: string;
  toolName: string;
  namespacedTool: string;
  riskClass: McpToolRiskClass;
  args: Record<string, unknown>;
  toolDescription: string;
  schemaHash: string;
  actorId: ActorId;
  taskId?: string;
  expiresAt: number;
}

export type McpApprovalAction = 'approve_once' | 'approve_turn' | 'deny';

export interface McpStepUpEvent {
  connectorId: string;
  connectorName: string;
  requiredScope: string;
  message: string;
  actorId: ActorId;
  taskId?: string;
}

export interface McpDriftEvent {
  connectorId: string;
  connectorName: string;
  quarantinedTools: string[];
}

export interface McpPresetDefinition {
  id: string;
  label: string;
  name: string;
  slug: string;
  url: string;
  authType: McpAuthType;
  description: string;
}

export const MCP_PRESETS: McpPresetDefinition[] = [
  {
    id: 'linear',
    label: 'Linear',
    name: 'Linear Workspace',
    slug: 'linear',
    url: 'https://mcp.linear.app/mcp',
    authType: 'oauth',
    description: 'Issues, cycles, projects, and team roadmaps over Streamable HTTP.',
  },
  {
    id: 'notion',
    label: 'Notion',
    name: 'Notion Workspace',
    slug: 'notion',
    url: 'https://mcp.notion.com/mcp',
    authType: 'oauth',
    description: 'Search pages, databases, and structured knowledge bases.',
  },
  {
    id: 'sentry',
    label: 'Sentry',
    name: 'Sentry Monitoring',
    slug: 'sentry',
    url: 'https://mcp.sentry.dev/mcp',
    authType: 'oauth',
    description: 'Inspect production errors, stack traces, and release health.',
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    name: 'Cloudflare Docs',
    slug: 'cloudflare',
    url: 'https://docs.mcp.cloudflare.com/mcp',
    authType: 'none',
    description: 'Public Streamable HTTP MCP server for Cloudflare platform documentation.',
  },
];

