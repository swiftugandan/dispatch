import cookieParser from 'cookie-parser';
import express, { type Express, type RequestHandler } from 'express';
import type { getBackendInfo } from 'libfx/node';
import type { DatabaseStore } from '@dispatch/db';
import {
  loadServerConfig,
  type CoordinationStore,
  type ServerConfig,
  type WorkspaceObjectStore,
} from '@dispatch/platform';
import {
  PostgresMcpVaultStore,
  type McpVaultStore,
  type TemporalOrchestrator,
} from '@dispatch/runtime';
import { createLocalAuthMiddleware } from './auth/localAuth.js';
import { apiErrorHandler } from './http/errors.js';
import {
  DistributedRateLimiter,
  RateLimiter,
  requestContextMiddleware,
  type RateLimitBackend,
} from './http/middleware.js';
import { createAdminRouter } from './routes/adminRouter.js';
import { createAgentRouter } from './routes/agentRouter.js';
import { createAuthRouter } from './routes/authRouter.js';
import { createBoardRouter } from './routes/boardRouter.js';
import { createMcpRouter } from './routes/mcpRouter.js';
import { createWorkspaceRouter } from './routes/workspaceRouter.js';
import { AdminService } from './services/adminService.js';
import { AgentRunService } from './services/agentRunService.js';
import { AuthService } from './services/authService.js';
import { BoardService } from './services/boardService.js';
import { ChiefChatService } from './services/chiefChatService.js';
import { McpService } from './services/mcpService.js';
import { WorkspaceService } from './services/workspaceService.js';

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

  const authMiddleware = options.authMiddleware ?? createLocalAuthMiddleware({ config, db });
  const rateLimiter: RateLimitBackend =
    options.rateLimiter ?? (coord ? new DistributedRateLimiter(coord) : new RateLimiter());
  const bootTimeMs = options.bootTimeMs ?? Date.now();
  let draining = false;

  // Classic layered composition: Services depend on Repositories/Infrastructure; Routers depend ONLY on Services.
  const adminService = new AdminService({
    config,
    db,
    coord,
    temporal,
    objectStore,
    isDraining: () => draining,
    bootTimeMs,
    getBackendInfoFn: options.getBackendInfoFn,
  });
  const authService = new AuthService({ config, db });
  const boardService = new BoardService({ config, db, coord, objectStore });
  const mcpService = new McpService({ config, vault, coord, temporal });
  const agentRunService = new AgentRunService({ config, db, coord, temporal });
  const chiefChatService = new ChiefChatService({ config, db, coord, vault, temporal });
  const workspaceService = new WorkspaceService(objectStore);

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

  app.use(createAdminRouter({ adminService, authMiddleware, rateLimiter }));
  app.use(createAuthRouter({ config, authService, rateLimiter }));
  app.use(createBoardRouter({ boardService, authMiddleware, rateLimiter }));
  app.use(createMcpRouter({ config, mcpService, authMiddleware, rateLimiter }));
  app.use(createAgentRouter({ agentRunService, chiefChatService, authMiddleware, rateLimiter }));
  app.use(createWorkspaceRouter({ workspaceService, authMiddleware, rateLimiter }));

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
