import { Router, type RequestHandler, type Response } from 'express';
import {
  agentOverrideSchema,
  appendChiefMessageRequestSchema,
  appendTaskLogRequestSchema,
  connectorIdSchema,
  createTaskRequestSchema,
  taskIdParamSchema,
  updateTaskRequestSchema,
  workspaceSettingsSchema,
} from '../../src/shared/schemas.ts';
import { generateNextTaskCode } from '../../src/shared/format.ts';
import type {
  ActorId,
  BoardTaskDTO,
  McpConnectorDTO,
  WorkspaceSettingsDTO,
} from '../../src/shared/types.ts';
import type { ServerConfig } from '../infra/config.ts';
import type { CoordinationStore } from '../infra/coordination.ts';
import type { DatabaseStore } from '../infra/database.ts';
import type { WorkspaceObjectStore } from '../infra/objectStorage.ts';
import type { AuthenticatedRequest } from '../localAuth.ts';
import { sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.ts';
import { normalizeMcpConnectors, sendSse, setupSse, startSseHeartbeat } from '../runtime/sse.ts';

export interface BoardRouterDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  objectStore: WorkspaceObjectStore | null;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

const STARTER_TASKS: Array<Omit<BoardTaskDTO, 'id'>> = [
  {
    code: 'D-01',
    title: 'Benchmark local LLM tool-calling accuracy for our agent roster',
    description:
      'Compare Qwen 2.5 Coder 14B and Llama 3.3 on structured task triage, JSON tool arguments, and markdown synthesis. Produce a crisp recommendation table.',
    column: 'backlog',
    priority: 'high',
    assigneeId: 'none',
    liveStatus: 'Queued in backlog',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 1,
  },
  {
    code: 'D-02',
    title: 'Design PostgreSQL + Temporal durability architecture note',
    description:
      'Document how Dispatch persists board state in PostgreSQL, coordinates live streams in Redis, and runs durable agent retries via Temporal workflows.',
    column: 'backlog',
    priority: 'medium',
    assigneeId: 'none',
    liveStatus: 'Queued in backlog',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 2,
  },
  {
    code: 'D-03',
    title: 'Build a verified CSV revenue summary script in the sandbox',
    description:
      'Write and execute a TypeScript script in the isolated sandbox that computes monthly MRR growth, churn rate, and net dollar retention from sample SaaS cohorts.',
    column: 'backlog',
    priority: 'medium',
    assigneeId: 'none',
    liveStatus: 'Queued in backlog',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 3,
  },
];

export function createBoardRouter(deps: BoardRouterDeps): Router {
  const router = Router();
  const boardLimit = createRateLimitMiddleware(deps.rateLimiter, {
    bucket: 'board',
    maxRequests: 120,
    windowMs: 60_000,
    message: 'Too many board requests. Please slow down.',
  });

  const requireDb: RequestHandler = (_req, res, next) => {
    if (!deps.db) {
      sendApiError(
        res,
        503,
        'DATABASE_NOT_CONFIGURED',
        'PostgreSQL DATABASE_URL is not configured on this Dispatch server.',
      );
      return;
    }
    next();
  };

  const notifyBoard = async (ownerId: string, type: string, taskId?: string) => {
    if (!deps.coord) return;
    await deps.coord.publishBoardEvent(ownerId, { type, taskId }).catch(() => {});
  };

  // Full board snapshot for the authenticated owner
  router.get(
    '/api/board',
    deps.authMiddleware,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const snapshot = await deps.db!.getBoardSnapshot(ownerId);
      res.json({ ok: true, ...snapshot });
    },
  );

  // Idempotent starter board seeding (when user clicks "Load starter tasks" or first-time setup)
  router.post(
    '/api/board/seed',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const existing = await deps.db!.listTasks(ownerId);
      if (existing.length === 0) {
        for (const item of STARTER_TASKS) {
          await deps.db!.createTask(ownerId, item);
        }
        const existingMsgs = await deps.db!.listMessages(ownerId, 1);
        if (existingMsgs.length === 0) {
          await deps.db!.appendMessage(ownerId, {
            sender: 'elena',
            content:
              'Good to have you here. Your local Dispatch workspace is ready with 3 starter cards in Backlog. Tell me what you want to prioritize or ask me to triage and dispatch the specialists.',
          });
        }
        await notifyBoard(ownerId, 'board_seeded');
      }
      const snapshot = await deps.db!.getBoardSnapshot(ownerId);
      res.json({ ok: true, ...snapshot });
    },
  );

  // Real-time board update SSE stream backed by Redis Pub/Sub
  router.get(
    '/api/board/events',
    deps.authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      setupSse(res);
      const heartbeat = startSseHeartbeat(res);
      sendSse(res, { type: 'connected', ownerId });

      let unsubscribe: (() => Promise<void>) | null = null;
      if (deps.coord) {
        try {
          unsubscribe = await deps.coord.subscribeBoardEvents(ownerId, (ev) => {
            sendSse(res, { type: 'board_event', event: ev });
          });
        } catch {
          // Keep SSE open gracefully even if Pub/Sub subscription temporarily fails
        }
      }

      req.on('close', () => {
        clearInterval(heartbeat);
        if (unsubscribe) void unsubscribe().catch(() => {});
        if (!res.writableEnded) res.end();
      });
    },
  );

  // --- Tasks CRUD ---

  router.post(
    '/api/tasks',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    validateBody(createTaskRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const body = req.body as Omit<BoardTaskDTO, 'id' | 'code'> & { code?: string };
      const existing = await deps.db!.listTasks(ownerId);
      const code = body.code?.trim() || generateNextTaskCode(existing);
      const order = body.order || existing.length + 1;
      const created = await deps.db!.createTask(ownerId, {
        ...body,
        code,
        order,
      });
      await notifyBoard(ownerId, 'task_created', created.id);
      res.status(201).json({ ok: true, task: created });
    },
  );

  router.patch(
    '/api/tasks/:taskId',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    validateBody(updateTaskRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const updated = await deps.db!.updateTask(
        ownerId,
        taskIdParsed.data,
        req.body as Partial<Omit<BoardTaskDTO, 'id'>>,
      );
      if (!updated) {
        sendApiError(res, 404, 'TASK_NOT_FOUND', 'Task not found.');
        return;
      }
      await notifyBoard(ownerId, 'task_updated', updated.id);
      res.json({ ok: true, task: updated });
    },
  );

  router.delete(
    '/api/tasks/:taskId',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const taskId = taskIdParsed.data;
      const deleted = await deps.db!.deleteTask(ownerId, taskId);
      if (!deleted) {
        sendApiError(res, 404, 'TASK_NOT_FOUND', 'Task not found.');
        return;
      }
      await deps.db!.deleteCheckpoint(ownerId, `task:${taskId}`).catch(() => {});
      if (deps.objectStore) {
        await deps.objectStore.deleteTaskWorkspace(ownerId, taskId).catch(() => {});
      }
      await notifyBoard(ownerId, 'task_deleted', taskId);
      res.json({ ok: true });
    },
  );

  // --- Task Logs ---

  router.get(
    '/api/tasks/:taskId/logs',
    deps.authMiddleware,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const logs = await deps.db!.listTaskLogs(ownerId, taskIdParsed.data);
      res.json({ ok: true, logs });
    },
  );

  router.post(
    '/api/tasks/:taskId/logs',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    validateBody(appendTaskLogRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const task = await deps.db!.getTask(ownerId, taskIdParsed.data);
      if (!task) {
        sendApiError(res, 404, 'TASK_NOT_FOUND', 'Task not found.');
        return;
      }
      const log = await deps.db!.appendTaskLog(
        ownerId,
        taskIdParsed.data,
        req.body as {
          actorId: ActorId;
          kind: 'assignment' | 'tool' | 'status' | 'review' | 'output' | 'error';
          title: string;
          detail: string;
        },
      );
      await notifyBoard(ownerId, 'task_log_added', taskIdParsed.data);
      res.status(201).json({ ok: true, log });
    },
  );

  // --- Chief Messages ---

  router.post(
    '/api/messages',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    validateBody(appendChiefMessageRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const msg = await deps.db!.appendMessage(
        ownerId,
        req.body as {
          sender: 'human' | 'elena';
          content: string;
          actions?: Array<{ label: string; kind: string; taskCode?: string }>;
        },
      );
      await notifyBoard(ownerId, 'message_added');
      res.status(201).json({ ok: true, message: msg });
    },
  );

  router.delete(
    '/api/messages',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      await deps.db!.clearMessages(ownerId);
      await deps.db!.deleteCheckpoint(ownerId, 'chief').catch(() => {});
      await notifyBoard(ownerId, 'messages_cleared');
      res.json({ ok: true });
    },
  );

  // --- Workspace Settings & Agent Overrides ---

  router.put(
    '/api/settings',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    validateBody(workspaceSettingsSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const saved = await deps.db!.saveWorkspaceSettings(
        ownerId,
        req.body as WorkspaceSettingsDTO,
      );
      await notifyBoard(ownerId, 'settings_updated');
      res.json({ ok: true, settings: saved });
    },
  );

  router.put(
    '/api/agents/:actorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    validateBody(agentOverrideSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const actorId = req.params.actorId as ActorId;
      if (!['elena', 'sora', 'marcus', 'devon', 'nadia'].includes(actorId)) {
        sendApiError(res, 400, 'INVALID_ACTOR_ID', 'Invalid agent actor ID.');
        return;
      }
      const body = req.body as {
        role: string;
        specialty: string;
        instructions: string;
        model: string;
      };
      const saved = await deps.db!.saveAgentOverride(ownerId, {
        actorId,
        ...body,
      });
      await notifyBoard(ownerId, 'agent_override_updated');
      res.json({ ok: true, override: saved });
    },
  );

  router.delete(
    '/api/agents/:actorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const actorId = req.params.actorId as ActorId;
      if (!['elena', 'sora', 'marcus', 'devon', 'nadia'].includes(actorId)) {
        sendApiError(res, 400, 'INVALID_ACTOR_ID', 'Invalid agent actor ID.');
        return;
      }
      await deps.db!.deleteAgentOverride(ownerId, actorId);
      await notifyBoard(ownerId, 'agent_override_deleted');
      res.json({ ok: true });
    },
  );

  // --- MCP Connector Configs (non-secret metadata stored in Postgres) ---

  router.put(
    '/api/mcp/connectors/:connectorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const idParsed = connectorIdSchema.safeParse(req.params.connectorId);
      if (!idParsed.success) {
        sendApiError(res, 400, 'INVALID_CONNECTOR_ID', 'Invalid connector ID.');
        return;
      }
      const candidate = { ...(req.body as Record<string, unknown>), id: idParsed.data };
      const normalized = normalizeMcpConnectors([candidate], {
        allowLocalUrls: deps.config.mcpAllowLocalUrls,
      })[0];
      if (!normalized) {
        sendApiError(
          res,
          400,
          'INVALID_CONNECTOR',
          deps.config.mcpAllowLocalUrls
            ? 'Valid MCP connector configuration is required.'
            : 'Valid https:// public MCP connector configuration is required.',
        );
        return;
      }
      const saved: McpConnectorDTO = {
        ...normalized,
        discoveredTools: Array.isArray((req.body as { discoveredTools?: unknown }).discoveredTools)
          ? ((req.body as { discoveredTools: McpConnectorDTO['discoveredTools'] }).discoveredTools)
          : [],
      };
      await deps.db!.upsertMcpConnector(ownerId, saved);
      await notifyBoard(ownerId, 'mcp_connector_updated');
      res.json({ ok: true, connector: saved });
    },
  );

  router.delete(
    '/api/mcp/connectors/:connectorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    requireDb,
    boardLimit,
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      const idParsed = connectorIdSchema.safeParse(req.params.connectorId);
      if (!idParsed.success) {
        sendApiError(res, 400, 'INVALID_CONNECTOR_ID', 'Invalid connector ID.');
        return;
      }
      await deps.db!.deleteMcpConnector(ownerId, idParsed.data);
      await deps.db!.deleteVaultEnvelope(ownerId, idParsed.data).catch(() => {});
      await notifyBoard(ownerId, 'mcp_connector_deleted');
      res.json({ ok: true });
    },
  );

  return router;
}
