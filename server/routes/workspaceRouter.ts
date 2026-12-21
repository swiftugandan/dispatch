import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  workspaceFileQuerySchema,
  workspaceTaskParamsSchema,
} from '../../src/shared/schemas.ts';
import type { WorkspaceObjectStore } from '../infra/objectStorage.ts';
import type { AuthenticatedRequest } from '../localAuth.ts';
import { safeWorkspaceError, sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  validateParams,
  validateQuery,
  type RateLimitBackend,
} from '../http/middleware.ts';

export interface WorkspaceRouterDeps {
  objectStore: WorkspaceObjectStore | null;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

type ValidatedWorkspaceReq = AuthenticatedRequest & {
  validatedParams?: { taskId: string };
  validatedQuery?: { path: string };
};

const INVALID_PATH_PREFIXES = [
  'Invalid task identifier',
  'File path is required',
  'Invalid path character',
  'Use relative paths',
  'Path traversal outside',
  'Access outside the',
  'File path is too long',
];

function workspaceReadErrorStatus(err: unknown): { status: number; code: string } {
  const msg = err instanceof Error ? err.message : '';
  if (INVALID_PATH_PREFIXES.some((prefix) => msg.startsWith(prefix))) {
    return { status: 400, code: 'INVALID_WORKSPACE_PATH' };
  }
  return { status: 404, code: 'WORKSPACE_FILE_NOT_FOUND' };
}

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

  const requireObjectStore: RequestHandler = (_req, res, next) => {
    if (!deps.objectStore) {
      sendApiError(
        res,
        503,
        'OBJECT_STORAGE_NOT_CONFIGURED',
        'S3-compatible object storage (MinIO/S3) is not configured on this Dispatch server.',
      );
      return;
    }
    next();
  };

  router.get(
    '/api/workspace/:taskId/files',
    deps.authMiddleware,
    requireObjectStore,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      try {
        const listing = await deps.objectStore!.listFiles(ownerId, getValidatedTaskId(req));
        res.json(listing);
      } catch (err) {
        sendApiError(
          res,
          400,
          'WORKSPACE_LIST_ERROR',
          safeWorkspaceError(err, 'Could not list workspace files.'),
        );
      }
    },
  );

  router.get(
    '/api/workspace/:taskId/file',
    deps.authMiddleware,
    requireObjectStore,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      try {
        const file = await deps.objectStore!.readFilePreview(
          ownerId,
          getValidatedTaskId(req),
          getValidatedPath(req),
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.json(file);
      } catch (err) {
        const { status, code } = workspaceReadErrorStatus(err);
        sendApiError(res, status, code, safeWorkspaceError(err, 'Workspace file could not be read.'));
      }
    },
  );

  router.get(
    '/api/workspace/:taskId/download',
    deps.authMiddleware,
    requireObjectStore,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      try {
        const { filename, buffer } = await deps.objectStore!.readFileBuffer(
          ownerId,
          getValidatedTaskId(req),
          getValidatedPath(req),
        );
        const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(buffer);
      } catch (err) {
        const { status, code } = workspaceReadErrorStatus(err);
        sendApiError(
          res,
          status,
          code,
          safeWorkspaceError(err, 'Workspace file could not be downloaded.'),
        );
      }
    },
  );

  router.delete(
    '/api/workspace/:taskId',
    deps.authMiddleware,
    requireObjectStore,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.user!.uid;
      try {
        await deps.objectStore!.deleteTaskWorkspace(ownerId, getValidatedTaskId(req));
        res.json({ ok: true });
      } catch (err) {
        sendApiError(
          res,
          400,
          'WORKSPACE_DELETE_ERROR',
          safeWorkspaceError(err, 'Could not delete workspace.'),
        );
      }
    },
  );

  return router;
}
