import cookieParser from 'cookie-parser';
import express, { type Express, type RequestHandler } from 'express';
import type { getBackendInfo } from 'libfx/node';
import { loadServerConfig, type ServerConfig } from './infra/config.ts';
import type { CoordinationStore } from './infra/coordination.ts';
import type { DatabaseStore } from './infra/database.ts';
import type { WorkspaceObjectStore } from './infra/objectStorage.ts';
import { createLocalAuthMiddleware } from './localAuth.ts';
import { apiErrorHandler } from './http/errors.ts';
import {
  DistributedRateLimiter,
  RateLimiter,
  requestContextMiddleware,
  type RateLimitBackend,
} from './http/middleware.ts';
import { PostgresMcpVaultStore, type McpVaultStore } from './mcpVault.ts';
import { createAdminRouter } from './routes/adminRouter.ts';
import { createAgentRouter } from './routes/agentRouter.ts';
import { createAuthRouter } from './routes/authRouter.ts';
import { createBoardRouter } from './routes/boardRouter.ts';
import { createMcpRouter } from './routes/mcpRouter.ts';
import { createWorkspaceRouter } from './routes/workspaceRouter.ts';
import type { TemporalOrchestrator } from './temporal/client.ts';

export interface CreateAppOptions {
  config?: ServerConfig;
  db?: DatabaseStore | null;
  coord?: CoordinationStore | null;
  vault?: McpVaultStore | null;
  temporal?: TemporalOrchestrator | null;
  objectStore?: WorkspaceObjectStore | null;
  authMiddleware?: RequestHandler;
  rateLimiter?: RateLimitBackend;
  bootTimeMs?: number;
  getBackendInfoFn?: typeof getBackendInfo;
}

export interface CreatedApp {
  app: Express;
  config: ServerConfig;
  rateLimiter: RateLimitBackend;
  markDraining: () => void;
}

export function createApp(options: CreateAppOptions = {}): CreatedApp {
  const app = express();
  const config = options.config ?? loadServerConfig();
  const db = options.db ?? null;
  const coord = options.coord ?? null;
  const temporal = options.temporal ?? null;
  const objectStore = options.objectStore ?? null;
  const vault =
    options.vault !== undefined
      ? options.vault
      : db
        ? new PostgresMcpVaultStore(db, config.mcpCredentialKey)
        : null;

  const authMiddleware =
    options.authMiddleware ?? createLocalAuthMiddleware({ config, db });
  const rateLimiter: RateLimitBackend =
    options.rateLimiter ?? (coord ? new DistributedRateLimiter(coord) : new RateLimiter());
  const bootTimeMs = options.bootTimeMs ?? Date.now();
  let draining = false;

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.locals.appUrl = config.appUrl;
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

  app.use(
    createAdminRouter({
      config,
      db,
      coord,
      temporal,
      objectStore,
      isDraining: () => draining,
      authMiddleware,
      rateLimiter,
      bootTimeMs,
      getBackendInfoFn: options.getBackendInfoFn,
    }),
  );
  app.use(createAuthRouter({ config, db, rateLimiter }));
  app.use(
    createBoardRouter({
      config,
      db,
      coord,
      objectStore,
      authMiddleware,
      rateLimiter,
    }),
  );
  app.use(
    createMcpRouter({
      config,
      vault,
      coord,
      temporal,
      authMiddleware,
      rateLimiter,
    }),
  );
  app.use(
    createAgentRouter({
      config,
      db,
      coord,
      vault,
      temporal,
      authMiddleware,
      rateLimiter,
    }),
  );
  app.use(
    createWorkspaceRouter({
      objectStore,
      authMiddleware,
      rateLimiter,
    }),
  );

  app.use(apiErrorHandler);

  return {
    app,
    config,
    rateLimiter,
    markDraining: () => {
      draining = true;
    },
  };
}
