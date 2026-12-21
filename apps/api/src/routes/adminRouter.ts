import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import { sendApiError } from '../http/errors.js';
import { createRateLimitMiddleware, type RateLimitBackend } from '../http/middleware.js';
import type { AdminService } from '../services/adminService.js';

const asyncRoute =
  (fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req as AuthenticatedRequest, res, next).catch(next);
  };

export interface AdminRouterDeps {
  adminService: AdminService;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();

  router.get('/runtime-config.js', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(deps.adminService.renderPublicConfigScript());
  });

  router.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(deps.adminService.getHealth());
  });

  router.get(
    '/api/ready',
    asyncRoute(async (_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const result = await deps.adminService.getReadiness();
      res.status(result.statusCode).json(result.body);
    }),
  );

  router.get(
    '/api/admin/status',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'admin',
      maxRequests: 30,
      windowMs: 60_000,
      message: 'Too many status requests. Please wait a moment.',
    }),
    asyncRoute(async (req, res) => {
      try {
        const status = await deps.adminService.getAdminStatus(req.user!);
        res.json(status);
      } catch {
        sendApiError(res, 500, 'ADMIN_STATUS_ERROR', 'Could not read runtime status.');
      }
    }),
  );

  return router;
}
