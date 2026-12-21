import cookieParser from 'cookie-parser';
import express, { type Express, type RequestHandler } from 'express';
import type { getBackendInfo } from 'libfx/node';
import { requireFirebaseAuth } from './firebaseAuth.ts';
import { apiErrorHandler } from './http/errors.ts';
import { RateLimiter, requestContextMiddleware } from './http/middleware.ts';
import { createAdminRouter } from './routes/adminRouter.ts';
import { createAgentRouter } from './routes/agentRouter.ts';
import { createMcpRouter } from './routes/mcpRouter.ts';
import { createWorkspaceRouter } from './routes/workspaceRouter.ts';
import { ActiveWorkerRegistry } from './runtime/activeTurns.ts';

export interface CreateAppOptions {
  authMiddleware?: RequestHandler;
  rateLimiter?: RateLimiter;
  activeTurns?: ActiveWorkerRegistry;
  bootTimeMs?: number;
  adminEmail?: string;
  getBackendInfoFn?: typeof getBackendInfo;
}

export interface CreatedApp {
  app: Express;
  rateLimiter: RateLimiter;
  activeTurns: ActiveWorkerRegistry;
}

export function createApp(options: CreateAppOptions = {}): CreatedApp {
  const app = express();
  const authMiddleware = options.authMiddleware ?? requireFirebaseAuth;
  const rateLimiter = options.rateLimiter ?? new RateLimiter();
  const activeTurns = options.activeTurns ?? new ActiveWorkerRegistry();
  const bootTimeMs = options.bootTimeMs ?? Date.now();
  const adminEmail =
    options.adminEmail ?? (process.env.ADMIN_EMAIL?.trim() || '').toLowerCase();

  // AI Studio's Nginx proxy terminates TLS and forwards X-Forwarded-Proto: https.
  // Without trust proxy, Secure cookies for OAuth 2.1 state binding are silently dropped.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(cookieParser());
  app.use(requestContextMiddleware);

  const standardJsonParser = express.json({ limit: '256kb' });
  const largeJsonParser = express.json({ limit: '8mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/chief/chat' || req.path === '/api/agent/run') {
      largeJsonParser(req, res, next);
      return;
    }
    standardJsonParser(req, res, next);
  });

  app.use(createMcpRouter({ authMiddleware, rateLimiter }));
  app.use(
    createAdminRouter({
      authMiddleware,
      rateLimiter,
      activeTurns,
      bootTimeMs,
      adminEmail,
      getBackendInfoFn: options.getBackendInfoFn,
    }),
  );
  app.use(createAgentRouter({ authMiddleware, rateLimiter, activeTurns }));
  app.use(createWorkspaceRouter({ authMiddleware, rateLimiter }));

  app.use(apiErrorHandler);

  return { app, rateLimiter, activeTurns };
}
