import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { workspaceFileQuerySchema, workspaceTaskParamsSchema } from '@dispatch/contracts';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import {
  createRateLimitMiddleware,
  validateParams,
  validateQuery,
  type RateLimitBackend,
} from '../http/middleware.js';
import type { WorkspaceService } from '../services/workspaceService.js';

export interface WorkspaceRouterDeps {
  workspaceService: WorkspaceService;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

type ValidatedWorkspaceReq = AuthenticatedRequest & {
  validatedParams?: { taskId: string };
  validatedQuery?: { path: string };
};

const asyncRoute =
  (fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req as AuthenticatedRequest, res, next).catch(next);
  };

function getValidatedTaskId(req: Request): string {
  const vReq = req as ValidatedWorkspaceReq;
  return vReq.validatedParams?.taskId ?? String(req.params.taskId ?? '');
}

function getValidatedPath(req: Request): string {
  const vReq = req as ValidatedWorkspaceReq;
  return vReq.validatedQuery?.path ?? (typeof req.query.path === 'string' ? req.query.path : '');
}

export function createWorkspaceRouter(deps: WorkspaceRouterDeps): Router {
  const router = Router();
  const workspaceLimit = createRateLimitMiddleware(deps.rateLimiter, {
    bucket: 'workspace',
    maxRequests: 60,
    windowMs: 60_000,
    message: 'Too many workspace requests. Please wait a moment.',
  });

  router.get(
    '/api/workspace/:taskId/files',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    asyncRoute(async (req, res) => {
      const listing = await deps.workspaceService.listFiles(req.user!.uid, getValidatedTaskId(req));
      res.json(listing);
    }),
  );

  router.get(
    '/api/workspace/:taskId/file',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    asyncRoute(async (req, res) => {
      const file = await deps.workspaceService.readFilePreview(
        req.user!.uid,
        getValidatedTaskId(req),
        getValidatedPath(req),
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.json(file);
    }),
  );

  router.get(
    '/api/workspace/:taskId/download',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    asyncRoute(async (req, res) => {
      const { filename, buffer } = await deps.workspaceService.readFileBuffer(
        req.user!.uid,
        getValidatedTaskId(req),
        getValidatedPath(req),
      );
      const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    }),
  );

  router.delete(
    '/api/workspace/:taskId',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    asyncRoute(async (req, res) => {
      await deps.workspaceService.deleteTaskWorkspace(req.user!.uid, getValidatedTaskId(req));
      res.json({ ok: true });
    }),
  );

  return router;
}
