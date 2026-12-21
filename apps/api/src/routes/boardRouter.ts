import { Router, type NextFunction, type RequestHandler, type Response } from 'express';
import {
  ALL_ACTOR_IDS,
  agentOverrideSchema,
  appendChiefMessageRequestSchema,
  appendTaskLogRequestSchema,
  connectorIdSchema,
  createTaskRequestSchema,
  taskIdParamSchema,
  updateTaskRequestSchema,
  workspaceSettingsSchema,
  type ActorId,
  type BoardTaskDTO,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import { sseActiveConnections } from '@dispatch/platform';
import { sendSse, setupSse, startSseHeartbeat } from '@dispatch/runtime';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import { sendApiError } from '../http/errors.js';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.js';
import type { BoardService } from '../services/boardService.js';

export interface BoardRouterDeps {
  boardService: BoardService;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

const asyncRoute =
  (fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req as AuthenticatedRequest, res, next).catch(next);
  };

export function createBoardRouter(deps: BoardRouterDeps): Router {
  const router = Router();
  const boardLimit = createRateLimitMiddleware(deps.rateLimiter, {
    bucket: 'board',
    maxRequests: 120,
    windowMs: 60_000,
    message: 'Too many board requests. Please slow down.',
  });

  router.get(
    '/api/board',
    deps.authMiddleware,
    boardLimit,
    asyncRoute(async (req, res) => {
      const snapshot = await deps.boardService.getBoardSnapshot(req.user!.uid);
      res.json({ ok: true, ...snapshot });
    }),
  );

  router.post(
    '/api/board/seed',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      const snapshot = await deps.boardService.seedStarterBoard(req.user!.uid);
      res.json({ ok: true, ...snapshot });
    }),
  );

  router.get(
    '/api/board/events',
    deps.authMiddleware,
    asyncRoute(async (req, res) => {
      const ownerId = req.user!.uid;
      setupSse(res);
      sseActiveConnections.inc({ stream_type: 'board' });
      const heartbeat = startSseHeartbeat(res);
      sendSse(res, { type: 'connected', ownerId });

      const unsubscribe = await deps.boardService.subscribeBoardEvents(ownerId, (ev) => {
        sendSse(res, { type: 'board_event', event: ev });
      });

      req.on('close', () => {
        clearInterval(heartbeat);
        sseActiveConnections.dec({ stream_type: 'board' });
        if (unsubscribe) void unsubscribe().catch(() => {});
        if (!res.writableEnded) res.end();
      });
    }),
  );

  router.post(
    '/api/tasks',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    validateBody(createTaskRequestSchema),
    asyncRoute(async (req, res) => {
      const task = await deps.boardService.createTask(
        req.user!.uid,
        req.body as Omit<BoardTaskDTO, 'id' | 'code'> & { code?: string },
      );
      res.status(201).json({ ok: true, task });
    }),
  );

  router.patch(
    '/api/tasks/:taskId',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    validateBody(updateTaskRequestSchema),
    asyncRoute(async (req, res) => {
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const task = await deps.boardService.updateTask(
        req.user!.uid,
        taskIdParsed.data,
        req.body as Partial<Omit<BoardTaskDTO, 'id'>>,
      );
      res.json({ ok: true, task });
    }),
  );

  router.delete(
    '/api/tasks',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      if (req.query.column !== 'done') {
        sendApiError(res, 400, 'INVALID_COLUMN', 'Only the Done column can be cleared.');
        return;
      }
      const result = await deps.boardService.clearDone(req.user!.uid);
      res.json({ ok: true, ...result });
    }),
  );

  router.delete(
    '/api/tasks/:taskId',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const { pending } = await deps.boardService.deleteTask(req.user!.uid, taskIdParsed.data);
      res.status(pending ? 202 : 200).json({ ok: true, pending });
    }),
  );

  router.get(
    '/api/tasks/:taskId/logs',
    deps.authMiddleware,
    boardLimit,
    asyncRoute(async (req, res) => {
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const logs = await deps.boardService.listTaskLogs(req.user!.uid, taskIdParsed.data);
      res.json({ ok: true, logs });
    }),
  );

  router.post(
    '/api/tasks/:taskId/logs',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    validateBody(appendTaskLogRequestSchema),
    asyncRoute(async (req, res) => {
      const taskIdParsed = taskIdParamSchema.safeParse(req.params.taskId);
      if (!taskIdParsed.success) {
        sendApiError(res, 400, 'INVALID_TASK_ID', 'Invalid task identifier.');
        return;
      }
      const log = await deps.boardService.appendTaskLog(
        req.user!.uid,
        taskIdParsed.data,
        req.body as {
          actorId: ActorId;
          kind: 'assignment' | 'tool' | 'status' | 'review' | 'output' | 'error';
          title: string;
          detail: string;
        },
      );
      res.status(201).json({ ok: true, log });
    }),
  );

  router.post(
    '/api/messages',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    validateBody(appendChiefMessageRequestSchema),
    asyncRoute(async (req, res) => {
      const message = await deps.boardService.appendChiefMessage(
        req.user!.uid,
        req.body as {
          sender: 'human' | 'elena';
          content: string;
          actions?: Array<{ label: string; kind: string; taskCode?: string }>;
        },
      );
      res.status(201).json({ ok: true, message });
    }),
  );

  router.delete(
    '/api/messages',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      await deps.boardService.clearChiefMessages(req.user!.uid);
      res.json({ ok: true });
    }),
  );

  router.put(
    '/api/settings',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    validateBody(workspaceSettingsSchema),
    asyncRoute(async (req, res) => {
      const settings = await deps.boardService.saveSettings(
        req.user!.uid,
        req.body as WorkspaceSettingsDTO,
      );
      res.json({ ok: true, settings });
    }),
  );

  router.put(
    '/api/agents/:actorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    validateBody(agentOverrideSchema),
    asyncRoute(async (req, res) => {
      const actorId = req.params.actorId as ActorId;
      if (!(ALL_ACTOR_IDS as readonly string[]).includes(actorId)) {
        sendApiError(res, 400, 'INVALID_ACTOR_ID', 'Invalid agent actor ID.');
        return;
      }
      const override = await deps.boardService.saveAgentOverride(
        req.user!.uid,
        actorId,
        req.body as { role: string; specialty: string; instructions: string; model: string },
      );
      res.json({ ok: true, override });
    }),
  );

  router.delete(
    '/api/agents/:actorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      const actorId = req.params.actorId as ActorId;
      if (!(ALL_ACTOR_IDS as readonly string[]).includes(actorId)) {
        sendApiError(res, 400, 'INVALID_ACTOR_ID', 'Invalid agent actor ID.');
        return;
      }
      await deps.boardService.deleteAgentOverride(req.user!.uid, actorId);
      res.json({ ok: true });
    }),
  );

  router.put(
    '/api/mcp/connectors/:connectorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      const idParsed = connectorIdSchema.safeParse(req.params.connectorId);
      if (!idParsed.success) {
        sendApiError(res, 400, 'INVALID_CONNECTOR_ID', 'Invalid connector ID.');
        return;
      }
      const connector = await deps.boardService.upsertMcpConnector(
        req.user!.uid,
        idParsed.data,
        (req.body ?? {}) as Record<string, unknown>,
      );
      res.json({ ok: true, connector });
    }),
  );

  router.delete(
    '/api/mcp/connectors/:connectorId',
    deps.authMiddleware,
    requireAllowedOrigin,
    boardLimit,
    asyncRoute(async (req, res) => {
      const idParsed = connectorIdSchema.safeParse(req.params.connectorId);
      if (!idParsed.success) {
        sendApiError(res, 400, 'INVALID_CONNECTOR_ID', 'Invalid connector ID.');
        return;
      }
      await deps.boardService.deleteMcpConnector(req.user!.uid, idParsed.data);
      res.json({ ok: true });
    }),
  );

  return router;
}
