import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import {
  mcpApprovalRequestSchema,
  mcpCredentialsRequestSchema,
  mcpDiscoverRequestSchema,
  mcpOAuthDisconnectRequestSchema,
  mcpOAuthStartRequestSchema,
  mcpStatusRequestSchema,
  type McpApprovalAction,
  type McpConnectorDTO,
} from '@dispatch/contracts';
import type { ServerConfig } from '@dispatch/platform';
import {
  MCP_CIMD_PATH,
  MCP_OAUTH_CALLBACK_PATH,
  MCP_OAUTH_STATE_COOKIE,
} from '@dispatch/runtime';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.js';
import type { McpService } from '../services/mcpService.js';

export interface McpRouterDeps {
  config: ServerConfig;
  mcpService: McpService;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

const asyncRoute =
  (fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    void fn(req as AuthenticatedRequest, res, next).catch(next);
  };

export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();
  const isHttpsApp = deps.config.appUrl.startsWith('https://');
  const oauthStateCookieOptions = {
    httpOnly: true,
    secure: isHttpsApp,
    sameSite: (isHttpsApp ? 'none' : 'lax') as 'none' | 'lax',
    path: MCP_OAUTH_CALLBACK_PATH,
  };

  router.get(MCP_CIMD_PATH, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(deps.mcpService.getClientMetadataDocument());
  });

  router.get(
    [MCP_OAUTH_CALLBACK_PATH, `${MCP_OAUTH_CALLBACK_PATH}/`],
    asyncRoute(async (req, res) => {
      const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
      const oauthErrorDesc =
        typeof req.query['error_description'] === 'string'
          ? req.query['error_description']
          : undefined;
      const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
      const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
      const stateNonce = req.cookies?.[MCP_OAUTH_STATE_COOKIE] as string | undefined;

      res.clearCookie(MCP_OAUTH_STATE_COOKIE, oauthStateCookieOptions);

      const outcome = await deps.mcpService.handleOAuthCallback({
        oauthError,
        oauthErrorDesc,
        code,
        state,
        stateNonce,
      });
      res.status(outcome.status).type('html').send(outcome.html);
    }),
  );

  router.post(
    '/api/mcp/status',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'mcp-status',
      maxRequests: 60,
      windowMs: 60_000,
      message: 'Too many status requests.',
    }),
    validateBody(mcpStatusRequestSchema),
    asyncRoute(async (req, res) => {
      const rawList = (
        req.body as { connectors: Array<{ id: string; authType: McpConnectorDTO['authType'] }> }
      ).connectors;
      const status = await deps.mcpService.getConnectorsStatus(req.user!.uid, rawList);
      res.json(status);
    }),
  );

  router.post(
    '/api/mcp/credentials',
    deps.authMiddleware,
    requireAllowedOrigin,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'mcp-cred',
      maxRequests: 30,
      windowMs: 60_000,
      message: 'Too many credential updates. Wait a moment.',
    }),
    validateBody(mcpCredentialsRequestSchema),
    asyncRoute(async (req, res) => {
      const result = await deps.mcpService.updateCredentials(
        req.user!.uid,
        req.body as {
          connectorId: string;
          authType: 'none' | 'bearer' | 'headers' | 'oauth';
          clear: boolean;
          bearerToken?: string;
          headers?: Record<string, unknown>;
          oauthClientSecret?: string;
        },
      );
      res.json(result);
    }),
  );

  router.post(
    '/api/mcp/oauth/start',
    deps.authMiddleware,
    requireAllowedOrigin,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'mcp-oauth',
      maxRequests: 20,
      windowMs: 60_000,
      message: 'Too many OAuth requests. Wait a moment.',
    }),
    validateBody(mcpOAuthStartRequestSchema),
    asyncRoute(async (req, res) => {
      const { nonce, body } = await deps.mcpService.startOAuthFlow(
        req.user!.uid,
        req.body as {
          connectorId: string;
          url: string;
          oauthClientId: string;
          oauthClientSecret: string;
          oauthScope: string;
          extraScopes: string;
          oauthRegistrationMode?: McpConnectorDTO['oauthRegistrationMode'];
        },
      );
      res.cookie(MCP_OAUTH_STATE_COOKIE, nonce, {
        ...oauthStateCookieOptions,
        maxAge: 10 * 60 * 1000,
      });
      res.json(body);
    }),
  );

  router.post(
    '/api/mcp/oauth/disconnect',
    deps.authMiddleware,
    requireAllowedOrigin,
    validateBody(mcpOAuthDisconnectRequestSchema),
    asyncRoute(async (req, res) => {
      const { connectorId } = req.body as { connectorId: string };
      await deps.mcpService.disconnectOAuth(req.user!.uid, connectorId);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/api/mcp/discover',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'mcp-discover',
      maxRequests: 20,
      windowMs: 60_000,
      message: 'Too many discovery requests. Please wait a moment.',
    }),
    validateBody(mcpDiscoverRequestSchema),
    asyncRoute(async (req, res) => {
      const outcome = await deps.mcpService.discoverTools(
        req.user!.uid,
        (req.body as { connector?: unknown }).connector,
      );
      res.status(outcome.status).json(outcome.body);
    }),
  );

  router.post(
    '/api/mcp/approval',
    deps.authMiddleware,
    validateBody(mcpApprovalRequestSchema),
    asyncRoute(async (req, res) => {
      await deps.mcpService.resolveApproval(
        req.user!.uid,
        req.body as { approvalId: string; action: McpApprovalAction; reason?: string },
      );
      res.json({ ok: true });
    }),
  );

  return router;
}
