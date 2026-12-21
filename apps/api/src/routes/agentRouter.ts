import { Router, type NextFunction, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import {
  agentRunRequestSchema,
  chiefChatRequestSchema,
  chiefStopRequestSchema,
  steerAgentRequestSchema,
  taskIdParamSchema,
} from '@dispatch/contracts';
import {
  sseActiveConnections,
  type CoordinationStore,
  type StreamEventEntry,
} from '@dispatch/platform';
import { sendSse, setupSse, startSseHeartbeat } from '@dispatch/runtime';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import {
  createRateLimitMiddleware,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.js';
import type { AgentRunService } from '../services/agentRunService.js';
import type { ChiefChatService } from '../services/chiefChatService.js';

export interface AgentRouterDeps {
  agentRunService: AgentRunService;
  chiefChatService: ChiefChatService;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

const asyncRoute =
  (fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req as AuthenticatedRequest, res, next).catch(next);
  };

/** The worker closes every turn's stream with `run_finished`, however the turn ended. */
function isTerminalRunEvent(payload: Record<string, unknown>): boolean {
  return payload.type === 'run_finished';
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
  sseActiveConnections.inc({ stream_type: 'agent' });
  const heartbeat = startSseHeartbeat(res);

  let ended = false;
  let lastSentSeq = lastEventId && Number.isFinite(Number(lastEventId)) ? Number(lastEventId) : 0;
  let unsubscribe: (() => Promise<void>) | null = null;

  const cleanup = () => {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    sseActiveConnections.dec({ stream_type: 'agent' });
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
    asyncRoute(async (req, res) => {
      const { message } = req.body as z.infer<typeof chiefChatRequestSchema>;
      const { turnId } = await deps.chiefChatService.sendMessage(req.user!.uid, message);
      await bridgeRedisRunStreamToSse({
        coord: deps.agentRunService.getCoordinationStore()!,
        runId: turnId,
        lastEventId: null,
        req,
        res,
      });
    }),
  );

  router.post(
    '/api/chief/stop',
    deps.authMiddleware,
    validateBody(chiefStopRequestSchema),
    asyncRoute(async (req, res) => {
      const { turnId } = req.body as z.infer<typeof chiefStopRequestSchema>;
      await deps.chiefChatService.stopTurn(req.user!.uid, turnId);
      res.status(202).json({ ok: true });
    }),
  );

  router.get(
    '/api/chief/active',
    deps.authMiddleware,
    asyncRoute(async (req, res) => {
      res.json({ ok: true, turn: await deps.chiefChatService.activeTurn(req.user!.uid) });
    }),
  );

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
    asyncRoute(async (req, res) => {
      const { runId } = await deps.agentRunService.startSpecialistRun(
        req.user!.uid,
        req.body as z.infer<typeof agentRunRequestSchema>,
      );
      const coord = deps.agentRunService.getCoordinationStore()!;
      await bridgeRedisRunStreamToSse({
        coord,
        runId,
        lastEventId: null,
        req,
        res,
      });
    }),
  );

  router.post(
    '/api/agent/stop',
    deps.authMiddleware,
    validateBody(z.object({ taskId: taskIdParamSchema })),
    asyncRoute(async (req, res) => {
      const { taskId } = req.body as { taskId: string };
      const stopped = await deps.agentRunService.stopRun(req.user!.uid, taskId);
      res.status(202).json({ ok: true, stopped });
    }),
  );

  router.get(
    '/api/agent/active',
    deps.authMiddleware,
    asyncRoute(async (req, res) => {
      const runs = await deps.agentRunService.listActiveRuns(req.user!.uid);
      res.json({ ok: true, runs });
    }),
  );

  router.get(
    '/api/agent/stream/:runId',
    deps.authMiddleware,
    asyncRoute(async (req, res) => {
      const runId = String(req.params.runId ?? '').trim();
      const coord = await deps.agentRunService.verifyStreamAccess(req.user!.uid, runId);
      const lastEventId =
        (req.headers['last-event-id'] as string | undefined) ??
        (typeof req.query.lastEventId === 'string' ? req.query.lastEventId : null);

      await bridgeRedisRunStreamToSse({
        coord,
        runId,
        lastEventId,
        req,
        res,
      });
    }),
  );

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
    asyncRoute(async (req, res) => {
      const { taskId, guidance } = req.body as { taskId: string; guidance: string };
      const outcome = await deps.agentRunService.steerActiveRun(req.user!.uid, taskId, guidance);
      res.json({ ok: true, ...outcome });
    }),
  );

  return router;
}
