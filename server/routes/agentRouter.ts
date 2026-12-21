import { Router, type RequestHandler, type Response } from 'express';
import type { WorkerActorId } from '../../src/shared/types.ts';
import {
  agentRunRequestSchema,
  chiefChatRequestSchema,
  steerAgentRequestSchema,
} from '../../src/shared/schemas.ts';
import type { AuthenticatedRequest } from '../firebaseAuth.ts';
import { sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  validateBody,
  type RateLimiter,
} from '../http/middleware.ts';
import type { ActiveWorkerRegistry } from '../runtime/activeTurns.ts';
import { runChiefSseTurn, runWorkerSseTurn } from '../runtime/agentOrchestrator.ts';
import { MAX_CONCURRENT_WORKERS_PER_USER } from '../runtime/sse.ts';

export interface AgentRouterDeps {
  authMiddleware: RequestHandler;
  rateLimiter: RateLimiter;
  activeTurns: ActiveWorkerRegistry;
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();

  // Chief of Staff (Elena) SSE endpoint powered by libfx + Gemini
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
        ownerId: req.firebaseUser!.uid,
        body: req.body as Record<string, unknown>,
        activeTurns: deps.activeTurns,
        res,
      });
    },
  );

  // Agent Actor Execution SSE endpoint powered by libfx + Gemini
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
      const ownerId = req.firebaseUser!.uid;
      const body = req.body as Record<string, unknown> & {
        task: { id: string };
        actorId: WorkerActorId;
      };
      const taskId = body.task.id;
      const actorId = body.actorId;

      if (deps.activeTurns.has(ownerId, taskId)) {
        sendApiError(res, 409, 'TASK_ALREADY_RUNNING', 'This task is already running live.');
        return;
      }
      if (
        deps.activeTurns.getActiveTaskIdsForOwner(ownerId).length >= MAX_CONCURRENT_WORKERS_PER_USER
      ) {
        sendApiError(
          res,
          429,
          'CONCURRENCY_LIMIT_REACHED',
          `Maximum of ${MAX_CONCURRENT_WORKERS_PER_USER} concurrent agent runs reached.`,
        );
        return;
      }

      await runWorkerSseTurn({
        ownerId,
        taskId,
        actorId,
        body,
        activeTurns: deps.activeTurns,
        res,
      });
    },
  );

  // Direct tenant-scoped steering endpoint (invoked when Chief of Staff or user steers an active task)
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
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const { taskId, guidance } = req.body as { taskId: string; guidance: string };
      const active = deps.activeTurns.get(ownerId, taskId);
      if (!active) {
        sendApiError(res, 404, 'ACTIVE_TURN_NOT_FOUND', 'No active turn found for this task.');
        return;
      }
      try {
        active.turn.steer(guidance);
        res.json({ ok: true, actorId: active.actorId, taskId });
      } catch (err) {
        console.error('Steer error:', err);
        sendApiError(res, 500, 'STEER_FAILED', 'Could not apply steering guidance.');
      }
    },
  );

  return router;
}
