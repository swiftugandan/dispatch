import crypto from 'crypto';
import { Router, type Request, type Response } from 'express';
import {
  authLoginRequestSchema,
  authRegisterRequestSchema,
} from '../../src/shared/schemas.ts';
import type { ServerConfig } from '../infra/config.ts';
import type { DatabaseStore } from '../infra/database.ts';
import { sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.ts';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  getSessionCookieOptions,
  hashPassword,
  resolveAuthenticatedUser,
  resolveSessionSecret,
  signSessionId,
  verifyPassword,
  verifySignedSessionCookie,
} from '../localAuth.ts';

export interface AuthRouterDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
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

  router.get('/api/auth/me', async (req: Request, res: Response) => {
    if (!deps.db) {
      res.status(200).json({
        authenticated: false,
        authMode: deps.config.authMode,
        databaseReady: false,
        hasUsers: false,
        user: null,
      });
      return;
    }

    try {
      const user = await resolveAuthenticatedUser(req, { config: deps.config, db: deps.db });
      const userCount = deps.config.authMode === 'local_password' ? await deps.db.countUsers() : 1;
      res.json({
        authenticated: Boolean(user),
        authMode: deps.config.authMode,
        databaseReady: true,
        hasUsers: userCount > 0,
        user,
      });
    } catch {
      sendApiError(res, 503, 'DATABASE_UNAVAILABLE', 'Database is temporarily unavailable.');
    }
  });

  router.post(
    '/api/auth/register',
    requireAllowedOrigin,
    authLimit,
    validateBody(authRegisterRequestSchema),
    async (req: Request, res: Response) => {
      if (!deps.db) {
        sendApiError(res, 503, 'DATABASE_NOT_CONFIGURED', 'Database is not configured.');
        return;
      }
      if (deps.config.authMode !== 'local_password') {
        sendApiError(
          res,
          400,
          'AUTH_MODE_MISMATCH',
          'Account registration is only enabled when AUTH_MODE=local_password.',
        );
        return;
      }

      const { email, displayName, password } = req.body as {
        email: string;
        displayName: string;
        password: string;
      };
      const normalizedEmail = email.toLowerCase().trim();
      const existing = await deps.db.getUserByEmail(normalizedEmail);
      if (existing) {
        sendApiError(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists.');
        return;
      }

      const existingCount = await deps.db.countUsers();
      const userId = `usr_${crypto.randomBytes(10).toString('hex')}`;
      const created = await deps.db.createUser({
        id: userId,
        email: normalizedEmail,
        displayName: displayName.trim(),
        passwordHash: hashPassword(password),
        role: existingCount === 0 ? 'owner' : 'member',
      });

      const sessionId = crypto.randomBytes(24).toString('hex');
      await deps.db.createSession({
        id: sessionId,
        userId: created.id,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      });

      const signed = signSessionId(sessionId, resolveSessionSecret(deps.config));
      res.cookie(SESSION_COOKIE_NAME, signed, getSessionCookieOptions(deps.config));
      res.status(201).json({
        ok: true,
        user: {
          uid: created.id,
          email: created.email,
          displayName: created.displayName,
          role: created.role,
          authMode: 'local_password',
        },
      });
    },
  );

  router.post(
    '/api/auth/login',
    requireAllowedOrigin,
    authLimit,
    validateBody(authLoginRequestSchema),
    async (req: Request, res: Response) => {
      if (!deps.db) {
        sendApiError(res, 503, 'DATABASE_NOT_CONFIGURED', 'Database is not configured.');
        return;
      }
      if (deps.config.authMode !== 'local_password') {
        const owner = await deps.db.ensureLocalOwner({
          id: deps.config.localOwnerId,
          email: deps.config.localOwnerEmail,
          displayName: deps.config.localOwnerName,
        });
        res.json({
          ok: true,
          user: {
            uid: owner.id,
            email: owner.email,
            displayName: owner.displayName,
            role: owner.role,
            authMode: 'local_owner',
          },
        });
        return;
      }

      const { email, password } = req.body as { email: string; password: string };
      const user = await deps.db.getUserByEmail(email.toLowerCase().trim());
      if (!user || !verifyPassword(password, user.passwordHash)) {
        sendApiError(res, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
        return;
      }

      const sessionId = crypto.randomBytes(24).toString('hex');
      await deps.db.createSession({
        id: sessionId,
        userId: user.id,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      });

      const signed = signSessionId(sessionId, resolveSessionSecret(deps.config));
      res.cookie(SESSION_COOKIE_NAME, signed, getSessionCookieOptions(deps.config));
      res.json({
        ok: true,
        user: {
          uid: user.id,
          email: user.email,
          displayName: user.displayName,
          role: user.role,
          authMode: 'local_password',
        },
      });
    },
  );

  router.post('/api/auth/logout', requireAllowedOrigin, async (req: Request, res: Response) => {
    const rawCookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const sessionId = verifySignedSessionCookie(rawCookie, resolveSessionSecret(deps.config));
    if (sessionId && deps.db) {
      await deps.db.deleteSession(sessionId).catch(() => {});
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  return router;
}
