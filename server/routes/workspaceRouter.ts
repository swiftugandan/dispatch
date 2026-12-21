import { Router, type RequestHandler, type Response } from 'express';
import {
  workspaceFileQuerySchema,
  workspaceTaskParamsSchema,
} from '../../src/shared/schemas.ts';
import type { AuthenticatedRequest } from '../firebaseAuth.ts';
import { safeWorkspaceError, sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  validateParams,
  validateQuery,
  type RateLimiter,
} from '../http/middleware.ts';
import {
  deleteTaskWorkspace,
  listWorkspaceFiles,
  readWorkspaceFile,
  readWorkspaceFileBuffer,
} from '../workspaceSandbox.ts';

export interface WorkspaceRouterDeps {
  authMiddleware: RequestHandler;
  rateLimiter: RateLimiter;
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
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        const listing = listWorkspaceFiles(ownerId, String(req.params.taskId ?? ''));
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
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        const relPath = typeof req.query.path === 'string' ? req.query.path : '';
        const file = readWorkspaceFile(ownerId, String(req.params.taskId ?? ''), relPath);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.json(file);
      } catch (err) {
        sendApiError(
          res,
          404,
          'WORKSPACE_FILE_NOT_FOUND',
          safeWorkspaceError(err, 'Workspace file could not be read.'),
        );
      }
    },
  );

  router.get(
    '/api/workspace/:taskId/download',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        const relPath = typeof req.query.path === 'string' ? req.query.path : '';
        const { filename, buffer } = readWorkspaceFileBuffer(
          ownerId,
          String(req.params.taskId ?? ''),
          relPath,
        );
        const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(buffer);
      } catch (err) {
        sendApiError(
          res,
          404,
          'WORKSPACE_FILE_NOT_FOUND',
          safeWorkspaceError(err, 'Workspace file could not be downloaded.'),
        );
      }
    },
  );

  router.delete(
    '/api/workspace/:taskId',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        deleteTaskWorkspace(ownerId, String(req.params.taskId ?? ''));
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
