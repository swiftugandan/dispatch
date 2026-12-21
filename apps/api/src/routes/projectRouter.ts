import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import {
  personReviewRequestSchema,
  projectCreateRequestSchema,
  projectUpdateRequestSchema,
  repoPathQuerySchema,
  repoRefQuerySchema,
  taskIdParamSchema,
} from '@dispatch/contracts';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import {
  createRateLimitMiddleware,
  validateBody,
  validateParams,
  validateQuery,
  type RateLimitBackend,
} from '../http/middleware.js';
import type { ProjectApiService } from '../services/projectService.js';

export interface ProjectRouterDeps {
  projectService: ProjectApiService;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

const taskParams = z.object({ taskId: taskIdParamSchema });
const projectParams = z.object({ projectId: taskIdParamSchema });

type ValidatedReq = AuthenticatedRequest & {
  validatedParams?: { taskId?: string; projectId?: string };
  validatedQuery?: { path?: string; ref?: string };
  rawBody?: Buffer;
};

const asyncRoute =
  (fn: (req: ValidatedReq, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req as ValidatedReq, res, next).catch(next);
  };

const taskIdOf = (req: Request) => (req as ValidatedReq).validatedParams?.taskId ?? '';
const projectIdOf = (req: Request) => (req as ValidatedReq).validatedParams?.projectId ?? '';
const pathOf = (req: Request) => (req as ValidatedReq).validatedQuery?.path ?? '';
const refOf = (req: Request) => (req as ValidatedReq).validatedQuery?.ref;

export function createProjectRouter(deps: ProjectRouterDeps): Router {
  const router = Router();
  const { projectService: svc, authMiddleware } = deps;
  const limit = createRateLimitMiddleware(deps.rateLimiter, {
    bucket: 'projects',
    maxRequests: 120,
    windowMs: 60_000,
    message: 'Too many project requests. Please wait a moment.',
  });
  const authed = [authMiddleware, limit];

  router.get('/api/projects', ...authed, asyncRoute(async (req, res) => {
    res.json({ ok: true, projects: await svc.list(req.user!.uid) });
  }));

  router.post('/api/projects', ...authed, validateBody(projectCreateRequestSchema), asyncRoute(async (req, res) => {
    const project = await svc.create(req.user!.uid, req.body as z.infer<typeof projectCreateRequestSchema>);
    res.status(201).json({ ok: true, project });
  }));

  router.patch(
    '/api/projects/:projectId',
    ...authed,
    validateParams(projectParams),
    validateBody(projectUpdateRequestSchema),
    asyncRoute(async (req, res) => {
      const project = await svc.update(
        req.user!.uid,
        projectIdOf(req),
        req.body as z.infer<typeof projectUpdateRequestSchema>,
      );
      res.json({ ok: true, project });
    }),
  );

  router.get('/api/projects/:projectId/history', ...authed, validateParams(projectParams), asyncRoute(async (req, res) => {
    res.json({ ok: true, commits: await svc.history(req.user!.uid, projectIdOf(req)) });
  }));

  router.get(
    '/api/projects/:projectId/tree',
    ...authed,
    validateParams(projectParams),
    validateQuery(repoRefQuerySchema),
    asyncRoute(async (req, res) => {
      res.json({ ok: true, entries: await svc.tree(req.user!.uid, projectIdOf(req), refOf(req)) });
    }),
  );

  router.get(
    '/api/projects/:projectId/file',
    ...authed,
    validateParams(projectParams),
    validateQuery(repoPathQuerySchema),
    asyncRoute(async (req, res) => {
      res.json({ ok: true, file: await svc.file(req.user!.uid, projectIdOf(req), pathOf(req), refOf(req)) });
    }),
  );

  router.get('/api/tasks/:taskId/changes', ...authed, validateParams(taskParams), asyncRoute(async (req, res) => {
    res.json({ ok: true, ...(await svc.taskChanges(req.user!.uid, taskIdOf(req))) });
  }));

  router.get(
    '/api/tasks/:taskId/changes/file',
    ...authed,
    validateParams(taskParams),
    validateQuery(repoPathQuerySchema),
    asyncRoute(async (req, res) => {
      res.json({ ok: true, file: await svc.taskFile(req.user!.uid, taskIdOf(req), pathOf(req)) });
    }),
  );

  router.post(
    '/api/tasks/:taskId/review',
    ...authed,
    validateParams(taskParams),
    validateBody(personReviewRequestSchema),
    asyncRoute(async (req, res) => {
      const body = req.body as z.infer<typeof personReviewRequestSchema>;
      await svc.review(req.user!.uid, taskIdOf(req), body.verdict, body.notes);
      res.status(202).json({ ok: true });
    }),
  );

  router.post('/api/tasks/:taskId/retry', ...authed, validateParams(taskParams), asyncRoute(async (req, res) => {
    res.status(202).json({ ok: true, ...(await svc.retry(req.user!.uid, taskIdOf(req))) });
  }));

  router.post('/api/tasks/:taskId/discard', ...authed, validateParams(taskParams), asyncRoute(async (req, res) => {
    await svc.discard(req.user!.uid, taskIdOf(req));
    res.status(202).json({ ok: true });
  }));

  // Code host webhooks authenticate with an HMAC signature over the raw body, not a session.
  router.post('/api/hooks/code-host', asyncRoute(async (req, res) => {
    await svc.handleWebhook(req.headers, req.rawBody ?? Buffer.alloc(0));
    res.status(204).end();
  }));

  return router;
}
