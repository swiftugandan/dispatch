import cookieParser from 'cookie-parser';
import express, { type Express, type RequestHandler } from 'express';
import type { getBackendInfo } from 'libfx/node';
import type { DatabaseStore } from '@dispatch/db';
import {
  loadServerConfig,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import {
  PostgresMcpVaultStore,
  type McpVaultStore,
  type ProjectService,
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
import { createProjectRouter } from './routes/projectRouter.js';
import { AdminService } from './services/adminService.js';
import { AgentRunService } from './services/agentRunService.js';
import { AuthService } from './services/authService.js';
import { BoardService } from './services/boardService.js';
import { ChiefChatService } from './services/chiefChatService.js';
import { McpService } from './services/mcpService.js';
import { ProjectApiService } from './services/projectService.js';

export interface CreateAppOptions {
  config?: ServerConfig;
  db?: DatabaseStore | null;
  coord?: CoordinationStore | null;
  vault?: McpVaultStore | null;
  temporal?: TemporalOrchestrator | null;
  /** Projects on the configured code host; null when none is configured. */
  projects?: ProjectService | null;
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
  const projects = options.projects ?? null;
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
    projects,
    isDraining: () => draining,
    bootTimeMs,
    getBackendInfoFn: options.getBackendInfoFn,
  });
  const authService = new AuthService({ config, db });
  const projectService = new ProjectApiService({ config, db, projects, temporal });
  const boardService = new BoardService({ config, db, coord, projectService, temporal });
  const mcpService = new McpService({ config, vault, coord, temporal });
  const agentRunService = new AgentRunService({ config, db, coord, temporal });
  const chiefChatService = new ChiefChatService({ db, coord, temporal });

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.locals.appUrl = config.appUrl;
  app.use(cookieParser());
  app.use(requestContextMiddleware);

  // Webhook signatures cover the exact bytes received, so that route keeps the raw body.
  const webhookParser = express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      (req as typeof req & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    },
  });
  const standardJsonParser = express.json({ limit: '256kb' });
  app.use((req, res, next) => {
    if (req.path === '/api/hooks/code-host') {
      webhookParser(req, res, next);
      return;
    }
    standardJsonParser(req, res, next);
  });

  app.use(createAdminRouter({ adminService, authMiddleware, rateLimiter }));
  app.use(createAuthRouter({ config, authService, rateLimiter }));
  app.use(createBoardRouter({ boardService, authMiddleware, rateLimiter }));
  app.use(createMcpRouter({ config, mcpService, authMiddleware, rateLimiter }));
  app.use(createAgentRouter({ agentRunService, chiefChatService, authMiddleware, rateLimiter }));
  app.use(createProjectRouter({ projectService, authMiddleware, rateLimiter }));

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
