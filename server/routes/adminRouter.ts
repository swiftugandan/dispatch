import { Router, type Request, type RequestHandler, type Response } from 'express';
import { getBackendInfo } from 'libfx/node';
import {
  buildPublicRuntimeConfig,
  renderRuntimeConfigScript,
  type ServerConfig,
} from '../infra/config.ts';
import type { CoordinationStore } from '../infra/coordination.ts';
import type { DatabaseStore } from '../infra/database.ts';
import type { WorkspaceObjectStore } from '../infra/objectStorage.ts';
import type { AuthenticatedRequest } from '../localAuth.ts';
import { sendApiError } from '../http/errors.ts';
import { createRateLimitMiddleware, type RateLimitBackend } from '../http/middleware.ts';
import type { TemporalOrchestrator } from '../temporal/client.ts';
import { ALLOWED_COMMAND_LIST, WORKSPACE_LIMITS } from '../workspaceSandbox.ts';

export interface AdminRouterDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
  objectStore: WorkspaceObjectStore | null;
  isDraining: () => boolean;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
  bootTimeMs: number;
  getBackendInfoFn?: typeof getBackendInfo;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();
  const readBackendInfo = deps.getBackendInfoFn ?? getBackendInfo;

  // 12-Factor dynamic runtime public config (never cached, strict allowlist, XSS-safe)
  router.get('/runtime-config.js', (_req: Request, res: Response) => {
    const pub = buildPublicRuntimeConfig(deps.config);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(renderRuntimeConfigScript(pub));
  });

  // Lightweight liveness probe (zero external dependency calls, fast 200 OK while process is alive)
  router.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      role: deps.config.role,
      sandboxRuntime: deps.config.sandboxRuntime,
      uptimeSeconds: Math.floor((Date.now() - deps.bootTimeMs) / 1000),
    });
  });

  // Fail-closed readiness probe checking PostgreSQL, Redis, Temporal, and S3 object storage
  router.get('/api/ready', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (deps.isDraining()) {
      res.status(503).json({
        ok: false,
        status: 'draining',
        checks: {
          database: false,
          coordination: false,
          temporal: false,
          objectStorage: false,
        },
      });
      return;
    }

    const [database, coordination, temporal, objectStorage] = await Promise.all([
      deps.db ? deps.db.ping().catch(() => false) : Promise.resolve(false),
      deps.coord ? deps.coord.ping().catch(() => false) : Promise.resolve(false),
      deps.temporal ? deps.temporal.ping().catch(() => false) : Promise.resolve(false),
      deps.objectStore ? deps.objectStore.ping().catch(() => false) : Promise.resolve(false),
    ]);

    const ready = database && coordination && temporal && objectStorage;
    res.status(ready ? 200 : 503).json({
      ok: ready,
      status: ready ? 'ready' : 'not_ready',
      role: deps.config.role,
      checks: {
        database,
        coordination,
        temporal,
        objectStorage,
      },
    });
  });

  // Authenticated runtime & local stack status endpoint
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
      const user = req.user!;
      try {
        const activePrefix = `dispatch:active:${user.uid}:`;
        const [backend, database, coordination, temporal, objectStorage, activeKeys] =
          await Promise.all([
            readBackendInfo(),
            deps.db ? deps.db.ping().catch(() => false) : Promise.resolve(false),
            deps.coord ? deps.coord.ping().catch(() => false) : Promise.resolve(false),
            deps.temporal ? deps.temporal.ping().catch(() => false) : Promise.resolve(false),
            deps.objectStore ? deps.objectStore.ping().catch(() => false) : Promise.resolve(false),
            deps.coord ? deps.coord.listKeys(activePrefix).catch(() => []) : Promise.resolve([]),
          ]);
        const activeWorkerTaskIds = activeKeys
          .map((k) => k.slice(activePrefix.length))
          .filter(Boolean);

        res.json({
          ok: true,
          isAdmin: user.role === 'owner',
          email: user.email,
          model: deps.config.defaultChiefModel,
          llmProvider: deps.config.llmProvider,
          authMode: deps.config.authMode,
          offlineMode: deps.config.offlineMode,
          role: deps.config.role,
          sandboxRuntime: deps.config.sandboxRuntime,
          libfxBackend: backend.backend,
          uptimeSeconds: Math.floor((Date.now() - deps.bootTimeMs) / 1000),
          computeSandbox: {
            enabled: true,
            runtime: deps.config.sandboxRuntime,
            maxFileWriteBytes: WORKSPACE_LIMITS.maxFileWriteBytes,
            maxTotalBytes: WORKSPACE_LIMITS.maxTotalBytes,
            maxFiles: WORKSPACE_LIMITS.maxFiles,
            defaultTimeoutMs: WORKSPACE_LIMITS.defaultTimeoutMs,
            maxTimeoutMs: WORKSPACE_LIMITS.maxTimeoutMs,
            allowedCommands: ALLOWED_COMMAND_LIST,
          },
          backingServices: {
            database,
            coordination,
            temporal,
            objectStorage,
          },
          activeWorkerCount: activeWorkerTaskIds.length,
          activeWorkerTaskIds,
        });
      } catch {
        sendApiError(res, 500, 'ADMIN_STATUS_ERROR', 'Could not read runtime status.');
      }
    },
  );

  return router;
}
