import crypto from 'crypto';
import { Router, type RequestHandler, type Response } from 'express';
import type { WorkerActorId } from '../../src/shared/types.ts';
import {
  agentRunRequestSchema,
  chiefChatRequestSchema,
  steerAgentRequestSchema,
} from '../../src/shared/schemas.ts';
import type { ServerConfig } from '../infra/config.ts';
import type { CoordinationStore, StreamEventEntry } from '../infra/coordination.ts';
import type { DatabaseStore } from '../infra/database.ts';
import type { AuthenticatedRequest } from '../localAuth.ts';
import { sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.ts';
import type { McpVaultStore } from '../mcpVault.ts';
import {
  WorkflowAlreadyRunningError,
  buildTaskWorkflowId,
  type TemporalOrchestrator,
} from '../temporal/client.ts';
import { runChiefSseTurn } from '../runtime/agentOrchestrator.ts';
import {
  normalizeAgentOverrides,
  normalizeBoardTasks,
  normalizeMcpConnectors,
  sendSse,
  setupSse,
  startSseHeartbeat,
} from '../runtime/sse.ts';

export interface AgentRouterDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  vault: McpVaultStore | null;
  temporal: TemporalOrchestrator | null;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

function isTerminalRunEvent(payload: Record<string, unknown>): boolean {
  const t = payload.type;
  return t === 'done' || t === 'error';
}

async function bridgeRedisRunStreamToSse(opts: {
  coord: CoordinationStore;
  runId: string;
  lastEventId?: string | null;
  req: AuthenticatedRequest;
  res: Response;
}): Promise<void> {
  const { coord, runId, lastEventId, req, res } = opts;

  res.setHeader('X-Run-Id', runId);
  setupSse(res);
  const heartbeat = startSseHeartbeat(res);

  let ended = false;
  let lastSentSeq = lastEventId && Number.isFinite(Number(lastEventId)) ? Number(lastEventId) : 0;
  let unsubscribe: (() => Promise<void>) | null = null;

  const cleanup = () => {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    if (unsubscribe) void unsubscribe().catch(() => {});
    if (!res.writableEnded) res.end();
  };

  const emitEntry = (entry: StreamEventEntry) => {
    if (ended) return;
    const seq = Number(entry.id);
    if (Number.isFinite(seq) && seq <= lastSentSeq) return;
    if (Number.isFinite(seq)) lastSentSeq = seq;
    sendSse(res, entry.payload, entry.id);
    if (isTerminalRunEvent(entry.payload)) {
      cleanup();
    }
  };

  req.on('close', cleanup);

  try {
    // Subscribe BEFORE replaying backlog so no live events are missed in the gap
    unsubscribe = await coord.subscribeRunEvents(runId, emitEntry);

    const history = await coord.readRunEventsSince(runId, lastEventId);
    for (const entry of history) {
      emitEntry(entry);
      if (ended) return;
    }
  } catch (err) {
    if (!ended) {
      sendSse(res, {
        type: 'error',
        message: err instanceof Error ? err.message : 'Could not attach to agent stream.',
      });
      cleanup();
    }
  }
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();

  // Chief of Staff (Elena) stateless SSE endpoint
  router.post(
    '/api/chief/chat',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'chief',
      maxRequests: 25,
      windowMs: 60_000,
      message: 'Too many requests. Please wait a moment and try again.',
    }),
    validateBody(chiefChatRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      await runChiefSseTurn({
        ownerId: req.user!.uid,
        body: req.body as Record<string, unknown>,
        config: deps.config,
        db: deps.db,
        coord: deps.coord,
        vault: deps.vault,
        temporal: deps.temporal,
        res,
      });
    },
  );

  // Start durable Temporal specialist workflow and stream live events via Redis
  router.post(
    '/api/agent/run',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'worker',
      maxRequests: 20,
      windowMs: 60_000,
      message: 'Too many worker runs started. Please wait a moment.',
    }),
    validateBody(agentRunRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.temporal || !deps.coord) {
        sendApiError(
          res,
          503,
          'EXECUTION_ENGINE_UNAVAILABLE',
          'Temporal and Redis must be configured to run durable specialist workflows.',
        );
        return;
      }

      const ownerId = req.user!.uid;
      const body = req.body as Record<string, unknown> & {
        task: { id: string };
        actorId: WorkerActorId;
        model?: string;
      };
      const normalizedTask = normalizeBoardTasks([body.task])[0];
      if (!normalizedTask) {
        sendApiError(res, 400, 'INVALID_TASK', 'Valid task payload is required.');
        return;
      }

      const taskId = normalizedTask.id;
      const actorId = body.actorId;
      const runId = `run_${crypto.randomBytes(10).toString('hex')}`;
      const workflowId = buildTaskWorkflowId(ownerId, taskId);

      const boardTasks =
        Array.isArray(body.boardTasks) && body.boardTasks.length > 0
          ? normalizeBoardTasks(body.boardTasks)
          : deps.db
            ? await deps.db.listTasks(ownerId)
            : [normalizedTask];

      const agentOverrides = normalizeAgentOverrides(
        body.agentOverrides ?? (deps.db ? await deps.db.getAgentOverrides(ownerId) : {}),
      );
      const mcpConnectors = normalizeMcpConnectors(
        body.mcpConnectors ?? (deps.db ? await deps.db.listMcpConnectors(ownerId) : []),
        { allowLocalUrls: deps.config.mcpAllowLocalUrls },
      );

      // Register run metadata in Redis for owner-verified stream reconnect
      const activeKey = `dispatch:active:${ownerId}:${taskId}`;
      const activePayload = JSON.stringify({ runId, workflowId, actorId, startedAt: Date.now() });
      const hadExistingActive = (await deps.coord.get(activeKey)) !== null;

      await deps.coord.setEx(
        `dispatch:run:meta:${runId}`,
        3600,
        JSON.stringify({ ownerId, taskId, actorId, workflowId }),
      );
      // Pre-register active pointer before starting Temporal when idle so fast-finishing workers never race setEx
      if (!hadExistingActive) {
        await deps.coord.setEx(activeKey, 3600, activePayload);
      }

      try {
        await deps.temporal.startTaskRun({
          runId,
          ownerId,
          taskId,
          actorId,
          task: normalizedTask,
          boardTasks,
          model: typeof body.model === 'string' ? body.model : undefined,
          agentOverrides,
          mcpConnectors,
        });
      } catch (err) {
        await deps.coord.del(`dispatch:run:meta:${runId}`).catch(() => {});
        if (!hadExistingActive) {
          const cur = await deps.coord.get(activeKey).catch(() => null);
          if (cur) {
            try {
              const parsed = JSON.parse(cur) as { runId?: string };
              if (parsed.runId === runId) {
                await deps.coord.del(activeKey).catch(() => {});
              }
            } catch {
              // ignore malformed value
            }
          }
        }
        if (err instanceof WorkflowAlreadyRunningError) {
          sendApiError(res, 409, 'TASK_ALREADY_RUNNING', 'This task is already running live.');
          return;
        }
        sendApiError(
          res,
          503,
          'TEMPORAL_START_FAILED',
          err instanceof Error ? err.message : 'Could not start Temporal workflow.',
        );
        return;
      }

      // If a stale active pointer existed before Temporal accepted the new workflow, update it now
      if (hadExistingActive) {
        await deps.coord.setEx(activeKey, 3600, activePayload);
      }

      await bridgeRedisRunStreamToSse({
        coord: deps.coord,
        runId,
        lastEventId: null,
        req,
        res,
      });
    },
  );

  // Reconnectable SSE stream for an active or recently finished Temporal run (supports Last-Event-ID)
  router.get(
    '/api/agent/stream/:runId',
    deps.authMiddleware,
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.coord) {
        sendApiError(res, 503, 'COORDINATION_UNAVAILABLE', 'Redis stream store is not configured.');
        return;
      }
      const ownerId = req.user!.uid;
      const runId = String(req.params.runId ?? '').trim();
      if (!runId || !/^run_[a-zA-Z0-9_-]{4,64}$/.test(runId)) {
        sendApiError(res, 400, 'INVALID_RUN_ID', 'Invalid run identifier.');
        return;
      }
      const metaRaw = await deps.coord.get(`dispatch:run:meta:${runId}`);
      if (!metaRaw) {
        sendApiError(res, 404, 'RUN_NOT_FOUND', 'Agent run stream not found or expired.');
        return;
      }
      let meta: { ownerId: string };
      try {
        meta = JSON.parse(metaRaw) as { ownerId: string };
      } catch {
        sendApiError(res, 404, 'RUN_NOT_FOUND', 'Agent run stream metadata invalid.');
        return;
      }
      if (meta.ownerId !== ownerId) {
        sendApiError(res, 403, 'FORBIDDEN', 'You do not have access to this agent run.');
        return;
      }

      const lastEventId =
        (req.headers['last-event-id'] as string | undefined) ??
        (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : null);

      await bridgeRedisRunStreamToSse({
        coord: deps.coord,
        runId,
        lastEventId,
        req,
        res,
      });
    },
  );

  // Tenant-scoped live steering endpoint (pushes to Redis live steer queue + Temporal steerSignal)
  router.post(
    '/api/agent/steer',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'steer',
      maxRequests: 30,
      windowMs: 60_000,
      message: 'Too many steer requests. Please wait a moment.',
    }),
    validateBody(steerAgentRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.coord || !deps.temporal) {
        sendApiError(res, 503, 'EXECUTION_ENGINE_UNAVAILABLE', 'Temporal and Redis are required to steer active runs.');
        return;
      }
      const ownerId = req.user!.uid;
      const { taskId, guidance } = req.body as { taskId: string; guidance: string };
      const activeRaw = await deps.coord.get(`dispatch:active:${ownerId}:${taskId}`);
      if (!activeRaw) {
        sendApiError(res, 404, 'ACTIVE_TURN_NOT_FOUND', 'No active turn found for this task.');
        return;
      }
      let active: { runId: string; workflowId: string; actorId: WorkerActorId };
      try {
        active = JSON.parse(activeRaw) as typeof active;
      } catch {
        sendApiError(res, 404, 'ACTIVE_TURN_NOT_FOUND', 'Active run metadata expired.');
        return;
      }

      await deps.coord.pushSteer(active.runId, guidance);
      await deps.temporal.signalSteer(active.workflowId, guidance).catch(() => {});
      res.json({ ok: true, actorId: active.actorId, taskId, runId: active.runId });
    },
  );

  return router;
}
