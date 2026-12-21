import { Router, type Request, type RequestHandler, type Response } from 'express';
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

  router.get(
    '/api/workspace/:taskId/files',
    deps.authMiddleware,
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        const listing = listWorkspaceFiles(ownerId, getValidatedTaskId(req));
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
        const file = readWorkspaceFile(ownerId, getValidatedTaskId(req), getValidatedPath(req));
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
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    validateQuery(workspaceFileQuerySchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        const { filename, buffer } = readWorkspaceFileBuffer(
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
    workspaceLimit,
    validateParams(workspaceTaskParamsSchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      try {
        deleteTaskWorkspace(ownerId, getValidatedTaskId(req));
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
