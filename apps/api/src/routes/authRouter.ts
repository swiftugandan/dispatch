import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { authLoginRequestSchema, authRegisterRequestSchema } from '@dispatch/contracts';
import type { ServerConfig } from '@dispatch/platform';
import {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
} from '../auth/localAuth.js';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.js';
import type { AuthService } from '../services/authService.js';

const asyncRoute =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req, res, next).catch(next);
  };

export interface AuthRouterDeps {
  config: ServerConfig;
  authService: AuthService;
  rateLimiter: RateLimitBackend;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const authLimit = createRateLimitMiddleware(deps.rateLimiter, {
    bucket: 'auth',
    maxRequests: 20,
    windowMs: 60_000,
    message: 'Too many authentication attempts. Please wait a moment.',
  });

  router.get(
    '/api/auth/me',
    asyncRoute(async (req, res) => {
      const status = await deps.authService.getSessionStatus(req);
      res.status(200).json(status);
    }),
  );

  router.post(
    '/api/auth/register',
    requireAllowedOrigin,
    authLimit,
    validateBody(authRegisterRequestSchema),
    asyncRoute(async (req, res) => {
      const result = await deps.authService.register(
        req.body as { email: string; displayName: string; password: string },
      );
      res.cookie(SESSION_COOKIE_NAME, result.signedCookie, getSessionCookieOptions(deps.config));
      res.status(201).json({ ok: true, user: result.user });
    }),
  );

  router.post(
    '/api/auth/login',
    requireAllowedOrigin,
    authLimit,
    validateBody(authLoginRequestSchema),
    asyncRoute(async (req, res) => {
      const result = await deps.authService.login(req.body as { email: string; password: string });
      if (result.signedCookie) {
        res.cookie(SESSION_COOKIE_NAME, result.signedCookie, getSessionCookieOptions(deps.config));
      }
      res.json({ ok: true, user: result.user });
    }),
  );

  router.post(
    '/api/auth/logout',
    requireAllowedOrigin,
    asyncRoute(async (req, res) => {
      const rawCookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      await deps.authService.logout(rawCookie);
      res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      res.json({ ok: true });
    }),
  );

  return router;
}
