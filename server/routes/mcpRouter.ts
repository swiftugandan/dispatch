import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  MCP_VALIDATION_LIMITS,
  type McpApprovalAction,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
} from '../../src/shared/types.ts';
import {
  mcpApprovalRequestSchema,
  mcpCredentialsRequestSchema,
  mcpDiscoverRequestSchema,
  mcpOAuthDisconnectRequestSchema,
  mcpOAuthStartRequestSchema,
  mcpStatusRequestSchema,
} from '../../src/shared/schemas.ts';
import type { ServerConfig } from '../infra/config.ts';
import type { CoordinationStore } from '../infra/coordination.ts';
import type { AuthenticatedRequest } from '../localAuth.ts';
import { sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimitBackend,
} from '../http/middleware.ts';
import {
  McpInsufficientScopeError,
  McpUnauthorizedError,
  StreamableHttpMcpClient,
  getCircuitOpenUntil,
  recordCircuitSuccess,
  resetCircuitBreaker,
  type RawMcpTool,
} from '../mcpClient.ts';
import {
  buildConnectorAuthProvider,
  classifyToolRisk,
  computeToolSchemaHash,
  lookupPendingApproval,
  publishApprovalResolution,
  sanitizeSchemaStrings,
  stripInvisibleUnicode,
} from '../mcpGuard.ts';
import {
  MCP_CIMD_PATH,
  MCP_OAUTH_CALLBACK_PATH,
  MCP_OAUTH_STATE_COOKIE,
  buildClientMetadataDocument,
  consumePendingOAuthState,
  createPendingOAuthState,
  createPkcePair,
  discoverMcpOAuthMetadata,
  exchangeAuthorizationCode,
  getMcpCallbackUrl,
  getMcpClientMetadataUrl,
  mergeScopes,
  renderMcpOAuthCallbackHtml,
  resolveOAuthClientIdentity,
} from '../mcpOAuth.ts';
import type { McpVaultStore } from '../mcpVault.ts';
import { clampString, normalizeMcpConnectors } from '../runtime/sse.ts';
import type { TemporalOrchestrator } from '../temporal/client.ts';
import { assertSafePublicUrlSync } from '../urlSafety.ts';

export interface McpRouterDeps {
  config: ServerConfig;
  vault: McpVaultStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
  authMiddleware: RequestHandler;
  rateLimiter: RateLimitBackend;
}

export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();
  const isHttpsApp = deps.config.appUrl.startsWith('https://');
  const oauthStateCookieOptions = {
    httpOnly: true,
    secure: isHttpsApp,
    sameSite: (isHttpsApp ? 'none' : 'lax') as 'none' | 'lax',
    path: MCP_OAUTH_CALLBACK_PATH,
  };

  // Public MCP 2025-11-25 Client ID Metadata Document (CIMD)
  router.get(MCP_CIMD_PATH, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(buildClientMetadataDocument(deps.config.appUrl));
  });

  // OAuth 2.1 Popup Callback backed by Redis single-use GETDEL + Postgres AES-256-GCM vault
  router.get(
    [MCP_OAUTH_CALLBACK_PATH, `${MCP_OAUTH_CALLBACK_PATH}/`],
    async (req: Request, res: Response) => {
      const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
      const oauthErrorDesc =
        typeof req.query['error_description'] === 'string'
          ? req.query['error_description']
          : undefined;
      const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
      const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
      const stateNonce = req.cookies?.[MCP_OAUTH_STATE_COOKIE] as string | undefined;

      res.clearCookie(MCP_OAUTH_STATE_COOKIE, oauthStateCookieOptions);

      if (!deps.coord || !deps.vault) {
        res
          .status(503)
          .type('html')
          .send(
            renderMcpOAuthCallbackHtml(
              false,
              '',
              'Redis and PostgreSQL must be configured for MCP OAuth callbacks.',
            ),
          );
        return;
      }

      const pending = await consumePendingOAuthState(deps.coord, state, stateNonce);
      if (!pending) {
        res
          .status(400)
          .type('html')
          .send(
            renderMcpOAuthCallbackHtml(
              false,
              '',
              oauthErrorDesc || oauthError || 'Invalid or expired OAuth state. Please retry connecting.',
            ),
          );
        return;
      }

      if (oauthError || !code) {
        res
          .status(400)
          .type('html')
          .send(
            renderMcpOAuthCallbackHtml(
              false,
              pending.connectorId,
              oauthErrorDesc || oauthError || 'Authorization was declined.',
            ),
          );
        return;
      }

      try {
        const exchanged = await exchangeAuthorizationCode({
          pending,
          code,
          appUrl: deps.config.appUrl,
          allowLocalUrls: deps.config.mcpAllowLocalUrls,
        });
        await deps.vault.saveCredentials(pending.ownerId, pending.connectorId, {
          authType: 'oauth',
          oauthAccessToken: exchanged.accessToken,
          oauthRefreshToken: exchanged.refreshToken,
          oauthExpiresAt: exchanged.expiresAt,
          oauthTokenEndpoint: pending.tokenEndpoint,
          oauthClientId: pending.clientId,
          oauthClientSecret: pending.clientSecret,
          oauthTokenAuthMethod: pending.tokenAuthMethod,
          oauthResource: pending.resource,
          oauthScope: exchanged.scope || pending.requestedScope,
          requiredScope: undefined,
          lastError: null,
        });
        resetCircuitBreaker(pending.ownerId, pending.connectorId);
        res.status(200).type('html').send(renderMcpOAuthCallbackHtml(true, pending.connectorId));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Token exchange failed.';
        res
          .status(500)
          .type('html')
          .send(renderMcpOAuthCallbackHtml(false, pending.connectorId, msg.slice(0, 200)));
      }
    },
  );

  // Authenticated MCP runtime status (returns strictly non-secret vault metadata)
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
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.vault) {
        sendApiError(res, 503, 'VAULT_UNAVAILABLE', 'PostgreSQL credential vault is not configured.');
        return;
      }
      const ownerId = req.user!.uid;
      const rawList = (
        req.body as { connectors: Array<{ id: string; authType: McpConnectorDTO['authType'] }> }
      ).connectors;
      const connectors: Record<string, McpConnectorRuntimeStatus> = {};
      for (const item of rawList) {
        const circuitUntil = getCircuitOpenUntil(ownerId, item.id);
        connectors[item.id] = await deps.vault.summarizeStatus(
          ownerId,
          item.id,
          item.authType,
          circuitUntil,
        );
      }
      res.json({
        ok: true,
        vaultPersistence: deps.vault.isConfigured() ? 'encrypted_vault' : 'session_memory',
        callbackUrl: getMcpCallbackUrl(deps.config.appUrl),
        clientMetadataUrl: getMcpClientMetadataUrl(deps.config.appUrl),
        connectors,
      });
    },
  );

  // Save or clear write-only MCP credentials in PostgreSQL AES-256-GCM vault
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
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.vault) {
        sendApiError(res, 503, 'VAULT_UNAVAILABLE', 'PostgreSQL credential vault is not configured.');
        return;
      }
      const ownerId = req.user!.uid;
      const { connectorId, authType, clear, bearerToken, headers, oauthClientSecret } = req.body as {
        connectorId: string;
        authType: 'none' | 'bearer' | 'headers' | 'oauth';
        clear: boolean;
        bearerToken?: string;
        headers?: Record<string, unknown>;
        oauthClientSecret?: string;
      };

      try {
        if (clear) {
          await deps.vault.deleteCredentials(ownerId, connectorId);
          resetCircuitBreaker(ownerId, connectorId);
          res.json({
            ok: true,
            status: await deps.vault.summarizeStatus(ownerId, connectorId, authType, null),
          });
          return;
        }

        if (authType === 'bearer') {
          await deps.vault.saveCredentials(ownerId, connectorId, {
            authType: 'bearer',
            bearerToken: bearerToken!.trim(),
            lastError: null,
          });
        } else if (authType === 'headers') {
          const cleanHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(headers ?? {}).slice(
            0,
            MCP_VALIDATION_LIMITS.maxHeaderNames,
          )) {
            const name = k.trim();
            const val = typeof v === 'string' ? v.trim() : '';
            if (name && val) cleanHeaders[name] = val;
          }
          await deps.vault.saveCredentials(ownerId, connectorId, {
            authType: 'headers',
            headers: cleanHeaders,
            lastError: null,
          });
        } else if (authType === 'oauth') {
          const clientSecret = clampString(oauthClientSecret, 2048).trim();
          await deps.vault.saveCredentials(ownerId, connectorId, {
            authType: 'oauth',
            oauthClientSecret: clientSecret || undefined,
          });
        }
        resetCircuitBreaker(ownerId, connectorId);
        res.json({
          ok: true,
          status: await deps.vault.summarizeStatus(ownerId, connectorId, authType, null),
        });
      } catch (err) {
        sendApiError(
          res,
          400,
          'VAULT_WRITE_ERROR',
          err instanceof Error ? err.message : 'Could not store MCP credentials.',
        );
      }
    },
  );

  // Start MCP OAuth 2.1 popup authorization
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
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.coord || !deps.vault) {
        sendApiError(res, 503, 'OAUTH_SERVICES_UNAVAILABLE', 'Redis and PostgreSQL are required for MCP OAuth.');
        return;
      }
      const ownerId = req.user!.uid;
      const {
        connectorId,
        url,
        oauthClientId,
        oauthClientSecret,
        oauthScope,
        extraScopes,
        oauthRegistrationMode: existingRegistrationMode,
      } = req.body as {
        connectorId: string;
        url: string;
        oauthClientId: string;
        oauthClientSecret: string;
        oauthScope: string;
        extraScopes: string;
        oauthRegistrationMode?: McpConnectorDTO['oauthRegistrationMode'];
      };

      try {
        assertSafePublicUrlSync(url, { allowLocalUrls: deps.config.mcpAllowLocalUrls });
        const meta = await discoverMcpOAuthMetadata(url, undefined, deps.config.mcpAllowLocalUrls);
        const storedCred = await deps.vault.getCredentials(ownerId, connectorId);
        const resolved = await resolveOAuthClientIdentity({
          meta,
          manualClientId: oauthClientId.trim() || undefined,
          manualClientSecret: oauthClientSecret.trim() || storedCred?.oauthClientSecret,
          existingRegistrationMode,
          appUrl: deps.config.appUrl,
          allowLocalUrls: deps.config.mcpAllowLocalUrls,
        });

        const baseScope =
          oauthScope.trim() || storedCred?.oauthScope || meta.scopesSupported.join(' ');
        const finalScope = mergeScopes(baseScope, extraScopes.trim());
        const { codeVerifier, codeChallenge } = createPkcePair();
        const { state, nonce } = await createPendingOAuthState(deps.coord, {
          ownerId,
          connectorId,
          codeVerifier,
          tokenEndpoint: meta.tokenEndpoint,
          clientId: resolved.clientId,
          clientSecret: resolved.clientSecret,
          tokenAuthMethod: resolved.tokenAuthMethod,
          resource: meta.resource,
          requestedScope: finalScope,
          registrationMode: resolved.registrationMode,
        });

        res.cookie(MCP_OAUTH_STATE_COOKIE, nonce, {
          ...oauthStateCookieOptions,
          maxAge: 10 * 60 * 1000,
        });

        const authParams = new URLSearchParams({
          response_type: 'code',
          client_id: resolved.clientId,
          redirect_uri: getMcpCallbackUrl(deps.config.appUrl),
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          state,
          resource: meta.resource,
        });
        if (finalScope) authParams.set('scope', finalScope);

        const authorizeUrl = `${meta.authorizationEndpoint}${meta.authorizationEndpoint.includes('?') ? '&' : '?'}${authParams.toString()}`;
        res.json({
          ok: true,
          authorizeUrl,
          clientId: resolved.clientId,
          registrationMode: resolved.registrationMode,
          scope: finalScope,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to start OAuth 2.1 authorization.';
        sendApiError(res, 400, 'MCP_OAUTH_START_ERROR', msg);
      }
    },
  );

  // Disconnect OAuth 2.1 tokens
  router.post(
    '/api/mcp/oauth/disconnect',
    deps.authMiddleware,
    requireAllowedOrigin,
    validateBody(mcpOAuthDisconnectRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.vault) {
        sendApiError(res, 503, 'VAULT_UNAVAILABLE', 'PostgreSQL credential vault is not configured.');
        return;
      }
      const ownerId = req.user!.uid;
      const { connectorId } = req.body as { connectorId: string };
      await deps.vault.deleteCredentials(ownerId, connectorId);
      resetCircuitBreaker(ownerId, connectorId);
      res.json({ ok: true });
    },
  );

  // Test & discover Streamable HTTP MCP tools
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
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.vault || !deps.coord) {
        sendApiError(res, 503, 'MCP_SERVICES_UNAVAILABLE', 'PostgreSQL and Redis are required for MCP discovery.');
        return;
      }
      const ownerId = req.user!.uid;
      const normalized = normalizeMcpConnectors([req.body?.connector], {
        allowLocalUrls: deps.config.mcpAllowLocalUrls,
      })[0];
      if (!normalized) {
        sendApiError(
          res,
          400,
          'INVALID_CONNECTOR',
          deps.config.mcpAllowLocalUrls
            ? 'Valid MCP connector payload is required.'
            : 'Valid https:// MCP connector payload is required.',
        );
        return;
      }
      resetCircuitBreaker(ownerId, normalized.id);
      const startedAt = Date.now();
      const { getAuthHeaders, onUnauthorizedRefresh } = buildConnectorAuthProvider({
        vault: deps.vault,
        coord: deps.coord,
        ownerId,
        connector: normalized,
        allowLocalUrls: deps.config.mcpAllowLocalUrls,
      });
      const client = new StreamableHttpMcpClient({
        url: normalized.url,
        getAuthHeaders,
        onUnauthorizedRefresh,
        connectTimeoutMs: 10_000,
        callTimeoutMs: 15_000,
        allowLocalUrls: deps.config.mcpAllowLocalUrls,
      });
      try {
        const initInfo = await client.initialize();
        const rawTools: RawMcpTool[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 16; page++) {
          const listed = await client.listTools(cursor ? { cursor } : undefined);
          rawTools.push(...listed.tools);
          if (!listed.nextCursor || rawTools.length >= MCP_VALIDATION_LIMITS.maxDiscoveredTools) {
            break;
          }
          cursor = listed.nextCursor;
        }
        recordCircuitSuccess(ownerId, normalized.id);
        await deps.vault.clearLastError(ownerId, normalized.id).catch(() => {});

        const tools = rawTools.slice(0, MCP_VALIDATION_LIMITS.maxDiscoveredTools).map((tool) => {
          const schemaHash = computeToolSchemaHash(tool);
          const previousHash = normalized.pinnedHashes[tool.name];
          const driftedFromPin = Boolean(previousHash && previousHash !== schemaHash);
          const rawDescription = stripInvisibleUnicode(tool.description ?? '');
          const cleanInputSchema = sanitizeSchemaStrings(
            tool.inputSchema ?? { type: 'object', properties: {} },
          );
          return {
            name: tool.name.slice(0, MCP_VALIDATION_LIMITS.toolNameMax),
            description: rawDescription.slice(0, MCP_VALIDATION_LIMITS.toolDescriptionMax),
            rawDescription: rawDescription.slice(0, 2400),
            inputSchema: cleanInputSchema,
            riskClass: classifyToolRisk(tool),
            schemaHash,
            readOnlyHint: tool.annotations?.readOnlyHint === true,
            destructiveHint: tool.annotations?.destructiveHint === true,
            driftedFromPin,
            previousHash,
          };
        });

        res.json({
          ok: true,
          connectorId: normalized.id,
          negotiatedProtocolVersion: initInfo.protocolVersion,
          serverName: initInfo.serverInfo.name || '',
          serverVersion: initInfo.serverInfo.version || '',
          latencyMs: Date.now() - startedAt,
          tools,
        });
      } catch (err) {
        if (err instanceof McpUnauthorizedError) {
          res.status(401).json({
            ok: false,
            code: 'MCP_UNAUTHORIZED',
            error: err.message,
            needsAuth: true,
          });
          return;
        }
        if (err instanceof McpInsufficientScopeError) {
          res.status(403).json({
            ok: false,
            code: 'MCP_STEP_UP_REQUIRED',
            error: err.message,
            stepUpRequired: true,
            requiredScope: err.requiredScope,
          });
          return;
        }
        const msg = err instanceof Error ? err.message : 'Could not connect to MCP server.';
        sendApiError(res, 400, 'MCP_DISCOVERY_ERROR', stripInvisibleUnicode(msg).slice(0, 300));
      } finally {
        await client.close().catch(() => {});
      }
    },
  );

  // Resolve a pending write-action approval prompt (routes to Temporal approvalSignal or inline Chief chat)
  router.post(
    '/api/mcp/approval',
    deps.authMiddleware,
    validateBody(mcpApprovalRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      if (!deps.coord) {
        sendApiError(res, 503, 'COORDINATION_UNAVAILABLE', 'Redis is required to resolve MCP approvals.');
        return;
      }
      const ownerId = req.user!.uid;
      const { approvalId, action, reason } = req.body as {
        approvalId: string;
        action: McpApprovalAction;
        reason?: string;
      };
      const pending = await lookupPendingApproval(deps.coord, ownerId, approvalId);
      if (!pending || pending.ownerId !== ownerId) {
        sendApiError(
          res,
          404,
          'APPROVAL_NOT_FOUND',
          'Approval request expired or already resolved.',
        );
        return;
      }

      if (pending.workflowId && deps.temporal) {
        await deps.temporal.signalApproval(pending.workflowId, {
          approvalId,
          action,
          reason,
        });
      } else {
        await publishApprovalResolution(deps.coord, ownerId, approvalId, { action, reason });
      }
      res.json({ ok: true });
    },
  );

  return router;
}
