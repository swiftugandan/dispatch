import { z } from 'zod';
import {
  COLUMN_ORDER,
  VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type ColumnId,
  type PriorityLevel,
  type WorkerActorId,
} from './domain.js';
import {
  MCP_VALIDATION_LIMITS,
  type McpApprovalAction,
  type McpAuthType,
  type McpOAuthRegistrationMode,
} from './mcp.js';

export const ALL_ACTOR_IDS = ['elena', ...WORKER_IDS] as const satisfies readonly ActorId[];
export const VALID_MCP_AUTH_TYPES = [
  'none',
  'bearer',
  'headers',
  'oauth',
] as const satisfies readonly McpAuthType[];
export const VALID_MCP_WRITE_POLICIES = ['confirm', 'block', 'allow'] as const;
export const VALID_MCP_REG_MODES = [
  'none',
  'cimd',
  'dcr',
  'manual',
] as const satisfies readonly McpOAuthRegistrationMode[];
export const VALID_MCP_APPROVAL_ACTIONS = [
  'approve_once',
  'approve_turn',
  'deny',
] as const satisfies readonly McpApprovalAction[];

export const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'cookie',
  'mcp-session-id',
  'mcp-protocol-version',
]);

export const actorIdSchema = z.enum(ALL_ACTOR_IDS);
export const workerActorIdSchema = z.enum(WORKER_IDS as [WorkerActorId, ...WorkerActorId[]]);
export const columnIdSchema = z.enum(COLUMN_ORDER as [ColumnId, ...ColumnId[]]);
export const priorityLevelSchema = z.enum([
  'low',
  'medium',
  'high',
] as [PriorityLevel, ...PriorityLevel[]]);
export const modelIdSchema = z
  .string()
  .trim()
  .min(1, 'Model ID is required.')
  .max(96, 'Model ID is too long.')
  .regex(/^[a-zA-Z0-9._:/-]+$/, 'Invalid model identifier.');
export const mcpAuthTypeSchema = z.enum(VALID_MCP_AUTH_TYPES);
export const mcpWritePolicySchema = z.enum(VALID_MCP_WRITE_POLICIES);
export const mcpRegistrationModeSchema = z.enum(VALID_MCP_REG_MODES);
export const mcpApprovalActionSchema = z.enum(VALID_MCP_APPROVAL_ACTIONS);

export const connectorIdSchema = z
  .string()
  .trim()
  .min(1, 'Valid connectorId is required.')
  .max(128, 'connectorId is too long.')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Valid connectorId is required.');

export const taskIdParamSchema = z
  .string()
  .trim()
  .min(1, 'Invalid task identifier.')
  .max(128, 'Invalid task identifier.');

// --- Local Auth Schemas ---

export const authRegisterRequestSchema = z.object({
  email: z.string().trim().email('Valid email address is required.').max(160),
  displayName: z
    .string()
    .trim()
    .min(1, 'Display name is required.')
    .max(VALIDATION_LIMITS.displayNameMax),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters.')
    .max(128, 'Password is too long.'),
});

export const authLoginRequestSchema = z.object({
  email: z.string().trim().email('Valid email address is required.').max(160),
  password: z.string().min(1, 'Password is required.').max(128),
});

// --- Board REST API Schemas ---

const taskFieldShape = {
  code: z.string().trim().min(1).max(16),
  title: z.string().trim().min(1, 'Title is required.').max(VALIDATION_LIMITS.titleMax),
  description: z.string().max(VALIDATION_LIMITS.descriptionMax),
  column: columnIdSchema,
  priority: priorityLevelSchema,
  assigneeId: z.union([z.literal('none'), workerActorIdSchema]),
  liveStatus: z.string().max(VALIDATION_LIMITS.liveStatusMax),
  deliverable: z.string().max(VALIDATION_LIMITS.deliverableMax),
  chiefNotes: z.string().max(VALIDATION_LIMITS.chiefNotesMax),
  revisionCount: z.number().int().min(0).max(100),
  order: z.number().min(-1_000_000).max(1_000_000),
};

export const createTaskRequestSchema = z.object({
  code: taskFieldShape.code.optional(),
  title: taskFieldShape.title,
  description: taskFieldShape.description.optional().default(''),
  column: taskFieldShape.column.optional().default('backlog'),
  priority: taskFieldShape.priority.optional().default('medium'),
  assigneeId: taskFieldShape.assigneeId.optional().default('none'),
  liveStatus: taskFieldShape.liveStatus.optional().default('Queued in backlog'),
  deliverable: taskFieldShape.deliverable.optional().default(''),
  chiefNotes: taskFieldShape.chiefNotes.optional().default(''),
  revisionCount: taskFieldShape.revisionCount.optional().default(0),
  order: taskFieldShape.order.optional().default(0),
  /** The project the work lands in; the owner's default project when omitted. */
  projectId: z.string().trim().min(1).max(64).optional(),
});

// Built from the default-free shape: a partial update must only touch the fields that were sent.
export const updateTaskRequestSchema = z.object(taskFieldShape).partial();

export const appendTaskLogRequestSchema = z.object({
  actorId: actorIdSchema,
  kind: z.enum(['assignment', 'tool', 'status', 'review', 'output', 'error']),
  title: z.string().trim().min(1).max(VALIDATION_LIMITS.logTitleMax),
  detail: z.string().max(VALIDATION_LIMITS.logDetailMax).optional().default(''),
});

export const appendChiefMessageRequestSchema = z.object({
  sender: z.enum(['human', 'elena']),
  content: z.string().min(1).max(VALIDATION_LIMITS.messageContentMax),
  actions: z
    .array(
      z.object({
        label: z.string().max(120),
        kind: z.string().max(40),
        taskCode: z.string().max(24).optional(),
      }),
    )
    .max(VALIDATION_LIMITS.messageActionsMax)
    .optional()
    .default([]),
});

export const workspaceSettingsSchema = z.object({
  autoReportEnabled: z.boolean(),
  autoDispatchEnabled: z.boolean(),
  maxAutoRevisions: z.number().int().min(0).max(3),
  defaultPriority: priorityLevelSchema,
  disabledActors: z.array(workerActorIdSchema).max(4),
  chiefCustomGuidance: z.string().max(VALIDATION_LIMITS.chiefCustomGuidanceMax),
  chiefModel: modelIdSchema,
  workerModel: modelIdSchema,
});

export const agentOverrideSchema = z.object({
  role: z.string().trim().min(1).max(VALIDATION_LIMITS.agentRoleMax),
  specialty: z.string().max(VALIDATION_LIMITS.agentSpecialtyMax),
  instructions: z.string().max(VALIDATION_LIMITS.agentInstructionsMax),
  model: z.union([z.literal('default'), modelIdSchema]),
});

// --- MCP API Request Schemas ---

export const mcpStatusConnectorItemSchema = z.object({
  id: connectorIdSchema,
  authType: mcpAuthTypeSchema,
});

export const mcpStatusRequestSchema = z.object({
  connectors: z.array(mcpStatusConnectorItemSchema).max(40).optional().default([]),
});

export const mcpCredentialsRequestSchema = z
  .object({
    connectorId: connectorIdSchema,
    authType: mcpAuthTypeSchema,
    clear: z.boolean().optional().default(false),
    bearerToken: z.string().max(4096).optional(),
    headers: z.record(z.string(), z.unknown()).optional(),
    oauthClientSecret: z.string().max(2048).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.clear) return;
    if (data.authType === 'bearer') {
      if (!data.bearerToken?.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['bearerToken'],
          message: 'Bearer token cannot be empty.',
        });
      }
    } else if (data.authType === 'headers') {
      if (!data.headers || typeof data.headers !== 'object' || Array.isArray(data.headers)) {
        ctx.addIssue({
          code: 'custom',
          path: ['headers'],
          message: 'Headers map is required.',
        });
        return;
      }
      const entries = Object.entries(data.headers).slice(0, MCP_VALIDATION_LIMITS.maxHeaderNames);
      let validCount = 0;
      for (const [rawKey, rawVal] of entries) {
        const name = rawKey.trim();
        const val = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (!name || !val) continue;
        if (!/^[a-zA-Z0-9-]+$/.test(name) || name.length > MCP_VALIDATION_LIMITS.headerNameMax) {
          ctx.addIssue({
            code: 'custom',
            path: ['headers', rawKey],
            message: `Invalid header name "${name}".`,
          });
          return;
        }
        if (FORBIDDEN_CUSTOM_HEADERS.has(name.toLowerCase())) {
          ctx.addIssue({
            code: 'custom',
            path: ['headers', rawKey],
            message: `Header "${name}" is reserved and cannot be overridden.`,
          });
          return;
        }
        if (/[\r\n]/.test(val) || val.length > 4096) {
          ctx.addIssue({
            code: 'custom',
            path: ['headers', rawKey],
            message: `Invalid value for header "${name}".`,
          });
          return;
        }
        validCount++;
      }
      if (validCount === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['headers'],
          message: 'Provide at least one non-empty custom header.',
        });
      }
    }
  });

export const mcpOAuthStartRequestSchema = z.object({
  connectorId: connectorIdSchema,
  url: z
    .string()
    .trim()
    .min(1, 'Valid MCP endpoint URL is required.')
    .max(MCP_VALIDATION_LIMITS.urlMax)
    .refine((val) => val.startsWith('https://') || val.startsWith('http://'), {
      message: 'Valid connectorId and https:// MCP endpoint URL are required.',
    }),
  oauthClientId: z.string().max(MCP_VALIDATION_LIMITS.clientIdMax).optional().default(''),
  oauthClientSecret: z.string().max(2048).optional().default(''),
  oauthScope: z.string().max(MCP_VALIDATION_LIMITS.scopeMax).optional().default(''),
  extraScopes: z.string().max(MCP_VALIDATION_LIMITS.scopeMax).optional().default(''),
  oauthRegistrationMode: mcpRegistrationModeSchema.optional(),
});

export const mcpOAuthDisconnectRequestSchema = z.object({
  connectorId: connectorIdSchema,
});

export const mcpDiscoverConnectorInputSchema = z
  .object({
    id: connectorIdSchema,
    url: z
      .string()
      .trim()
      .min(1, 'Valid MCP connector payload is required.')
      .max(MCP_VALIDATION_LIMITS.urlMax)
      .refine((val) => val.startsWith('https://') || val.startsWith('http://'), {
        message: 'Valid https:// MCP connector payload is required.',
      }),
    authType: mcpAuthTypeSchema.optional().default('none'),
  })
  .passthrough();

export const mcpDiscoverRequestSchema = z.object({
  connector: mcpDiscoverConnectorInputSchema,
});

export const mcpApprovalRequestSchema = z.object({
  approvalId: z.string().trim().min(1, 'Valid approvalId and action are required.').max(128),
  action: mcpApprovalActionSchema,
  reason: z.string().max(1000).optional(),
});

// --- Agent & Chief API Request Schemas ---

export const steerAgentRequestSchema = z.object({
  taskId: z.string().trim().min(1, 'taskId and guidance are required.').max(128),
  guidance: z.string().trim().min(1, 'taskId and guidance are required.').max(1200),
});

export const chiefChatRequestSchema = z.object({
  message: z.string().trim().min(1, 'Message cannot be empty.').max(8000),
});

export const chiefStopRequestSchema = z.object({
  turnId: z.string().trim().regex(/^run_[a-zA-Z0-9_-]{4,64}$/, 'Invalid turn identifier.'),
});

export const agentRunRequestSchema = z.object({
  taskId: z.string().trim().min(1, 'Valid taskId and actorId are required.').max(128),
  actorId: workerActorIdSchema,
  model: z.union([modelIdSchema, z.literal('default'), z.string().max(96)]).optional(),
});

export const personReviewRequestSchema = z.object({
  verdict: z.enum(['approve', 'revise']),
  notes: z.string().max(4000).optional().default(''),
});

// --- Projects ---

export const projectCreateRequestSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required.').max(80),
  kind: z.enum(['general', 'code', 'writing', 'research']).default('general'),
});

export const projectUpdateRequestSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.enum(['general', 'code', 'writing', 'research']).optional(),
  landMode: z.enum(['on_ready', 'on_approval']).optional(),
  requiredChecks: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
  limits: z
    .object({
      maxChangedFiles: z.number().int().min(1).max(2000),
      maxAddedBytes: z.number().int().min(1024).max(200 * 1024 * 1024),
      maxFileBytes: z.number().int().min(1024).max(50 * 1024 * 1024),
      maxCheckoutBytes: z.number().int().min(1024 * 1024).max(10 * 1024 * 1024 * 1024),
      maxCheckoutFiles: z.number().int().min(100).max(1_000_000),
    })
    .partial()
    .optional(),
});

/** A commit to read a project at, such as a task's latest checkpoint. */
const commitRefSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{7,64}$/, 'Use a commit id.');

export const repoRefQuerySchema = z.object({ ref: commitRefSchema.optional() });

/** A path inside a repository: relative, with no `.` or `..` segments. */
export const repoPathQuerySchema = z.object({
  ref: commitRefSchema.optional(),
  path: z
    .string()
    .trim()
    .min(1, 'File path is required.')
    .max(400)
    .refine(
      (p) => !p.startsWith('/') && !/[\\\0]/.test(p) && p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'),
      'Use a path relative to the project root, without "." or ".." segments.',
    ),
});

export { VALIDATION_LIMITS, MCP_VALIDATION_LIMITS };
