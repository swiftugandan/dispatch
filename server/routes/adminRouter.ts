import { Router, type Request, type RequestHandler, type Response } from 'express';
import { getBackendInfo } from 'libfx/node';
import type { AuthenticatedRequest } from '../firebaseAuth.ts';
import { sendApiError } from '../http/errors.ts';
import { createRateLimitMiddleware, type RateLimiter } from '../http/middleware.ts';
import type { ActiveWorkerRegistry } from '../runtime/activeTurns.ts';
import { DEFAULT_MODEL_ID } from '../runtime/sse.ts';
import { ALLOWED_COMMAND_LIST, WORKSPACE_LIMITS } from '../workspaceSandbox.ts';

export interface AdminRouterDeps {
  authMiddleware: RequestHandler;
  rateLimiter: RateLimiter;
  activeTurns: ActiveWorkerRegistry;
  bootTimeMs: number;
  adminEmail: string;
  getBackendInfoFn?: typeof getBackendInfo;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();
  const readBackendInfo = deps.getBackendInfoFn ?? getBackendInfo;

  // Lightweight public backend health endpoint (no tenant/worker IDs leaked)
  router.get('/api/health', async (_req: Request, res: Response) => {
    try {
      await readBackendInfo();
      res.json({
        ok: true,
        computeSandbox: true,
      });
    } catch (err) {
      console.error('Health check failed:', err);
      sendApiError(res, 500, 'HEALTH_CHECK_FAILED', 'Backend health check failed.');
    }
  });

  // Authenticated runtime & admin status endpoint
  router.get(
    '/api/admin/status',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'admin',
      maxRequests: 30,
      windowMs: 60_000,
      message: 'Too many status requests. Please wait a moment.',
    }),
    async (req: AuthenticatedRequest, res: Response) => {
      const user = req.firebaseUser!;
      try {
        const backend = await readBackendInfo();
        const isAdmin = Boolean(
          deps.adminEmail &&
            user.emailVerified &&
            user.email &&
            user.email.toLowerCase() === deps.adminEmail,
        );
        const ownerActiveIds = deps.activeTurns.getActiveTaskIdsForOwner(user.uid);
        res.json({
          ok: true,
          isAdmin,
          email: user.email,
          model: DEFAULT_MODEL_ID,
          libfxBackend: backend.backend,
          uptimeSeconds: Math.floor((Date.now() - deps.bootTimeMs) / 1000),
          computeSandbox: {
            enabled: true,
            maxFileWriteBytes: WORKSPACE_LIMITS.maxFileWriteBytes,
            maxTotalBytes: WORKSPACE_LIMITS.maxTotalBytes,
            maxFiles: WORKSPACE_LIMITS.maxFiles,
            defaultTimeoutMs: WORKSPACE_LIMITS.defaultTimeoutMs,
            maxTimeoutMs: WORKSPACE_LIMITS.maxTimeoutMs,
            allowedCommands: ALLOWED_COMMAND_LIST,
          },
          activeWorkerCount: isAdmin ? deps.activeTurns.size : ownerActiveIds.length,
          activeWorkerTaskIds: isAdmin ? deps.activeTurns.getAllTaskIds() : ownerActiveIds,
        });
      } catch (err) {
        console.error('Admin status error:', err);
        sendApiError(res, 500, 'ADMIN_STATUS_ERROR', 'Could not read runtime status.');
      }
    },
  );

  return router;
}
