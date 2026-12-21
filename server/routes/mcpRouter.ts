import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  MCP_VALIDATION_LIMITS,
  type McpApprovalAction,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
} from '../../src/shared/types.ts';
import {
  VALID_MCP_REG_MODES,
  mcpApprovalRequestSchema,
  mcpCredentialsRequestSchema,
  mcpDiscoverRequestSchema,
  mcpOAuthDisconnectRequestSchema,
  mcpOAuthStartRequestSchema,
  mcpStatusRequestSchema,
} from '../../src/shared/schemas.ts';
import type { AuthenticatedRequest } from '../firebaseAuth.ts';
import { sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  requireAllowedOrigin,
  validateBody,
  type RateLimiter,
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
  resolveMcpToolApproval,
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
import {
  clearMcpLastError,
  deleteMcpCredentials,
  getMcpCredentials,
  getVaultPersistenceMode,
  saveMcpCredentials,
  summarizeMcpCredentialStatus,
} from '../mcpVault.ts';
import { clampString, isValidMcpAuthType, normalizeMcpConnectors } from '../runtime/sse.ts';
import { assertSafePublicUrlSync } from '../urlSafety.ts';

export interface McpRouterDeps {
  authMiddleware: RequestHandler;
  rateLimiter: RateLimiter;
}

const MCP_STATE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: MCP_OAUTH_CALLBACK_PATH,
};

export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();

  // Public MCP 2025-11-25 Client ID Metadata Document (CIMD)
  router.get(MCP_CIMD_PATH, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(buildClientMetadataDocument());
  });

  // OAuth 2.1 Popup Callback (register both with and without trailing slash; never return 502/503/504)
  router.get([MCP_OAUTH_CALLBACK_PATH, `${MCP_OAUTH_CALLBACK_PATH}/`], async (req: Request, res: Response) => {
    const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const oauthErrorDesc =
      typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[MCP_OAUTH_STATE_COOKIE] as string | undefined;

    res.clearCookie(MCP_OAUTH_STATE_COOKIE, MCP_STATE_COOKIE_OPTIONS);

    const pending = consumePendingOAuthState(state, stateNonce);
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
      const exchanged = await exchangeAuthorizationCode({ pending, code });
      saveMcpCredentials(pending.ownerId, pending.connectorId, {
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
      console.error('MCP OAuth callback token exchange error:', err);
      const msg = err instanceof Error ? err.message : 'Token exchange failed.';
      res
        .status(500)
        .type('html')
        .send(renderMcpOAuthCallbackHtml(false, pending.connectorId, msg.slice(0, 200)));
    }
  });

  // Authenticated MCP runtime status (returns strictly non-secret vault state + callback/CIMD URLs)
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
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const rawList = Array.isArray(req.body?.connectors) ? req.body.connectors.slice(0, 40) : [];
      const connectors: Record<string, McpConnectorRuntimeStatus> = {};
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const id = clampString((item as Record<string, unknown>).id, 128).trim();
        const authTypeRaw = (item as Record<string, unknown>).authType;
        if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || !isValidMcpAuthType(authTypeRaw)) continue;
        const circuitUntil = getCircuitOpenUntil(ownerId, id);
        connectors[id] = summarizeMcpCredentialStatus(ownerId, id, authTypeRaw, circuitUntil);
      }
      res.json({
        ok: true,
        vaultPersistence: getVaultPersistenceMode(),
        callbackUrl: getMcpCallbackUrl(),
        clientMetadataUrl: getMcpClientMetadataUrl(),
        connectors,
      });
    },
  );

  // Save or clear write-only MCP credentials (Bearer / Custom Headers / Pre-registered OAuth client secret)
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
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const { connectorId, authType, clear, bearerToken, headers, oauthClientSecret } = req.body as {
        connectorId: string;
        authType: 'none' | 'bearer' | 'headers' | 'oauth';
        clear: boolean;
        bearerToken?: string;
        headers?: Record<string, unknown>;
        oauthClientSecret?: string;
      };

      if (clear) {
        deleteMcpCredentials(ownerId, connectorId);
        resetCircuitBreaker(ownerId, connectorId);
        res.json({
          ok: true,
          status: summarizeMcpCredentialStatus(ownerId, connectorId, authType, null),
        });
        return;
      }

      if (authType === 'bearer') {
        saveMcpCredentials(ownerId, connectorId, {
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
        saveMcpCredentials(ownerId, connectorId, {
          authType: 'headers',
          headers: cleanHeaders,
          lastError: null,
        });
      } else if (authType === 'oauth') {
        const clientSecret = clampString(oauthClientSecret, 2048).trim();
        saveMcpCredentials(ownerId, connectorId, {
          authType: 'oauth',
          oauthClientSecret: clientSecret || undefined,
        });
      }
      resetCircuitBreaker(ownerId, connectorId);
      res.json({
        ok: true,
        status: summarizeMcpCredentialStatus(ownerId, connectorId, authType, null),
      });
    },
  );

  // Start MCP OAuth 2.1 popup authorization (RFC 9728 + RFC 8414 + CIMD/DCR + PKCE S256 + RFC 8707)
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
      const ownerId = req.firebaseUser!.uid;
      const {
        connectorId,
        url,
        oauthClientId,
        oauthClientSecret,
        oauthScope,
        extraScopes,
        oauthRegistrationMode: rawRegMode,
      } = req.body as {
        connectorId: string;
        url: string;
        oauthClientId: string;
        oauthClientSecret: string;
        oauthScope: string;
        extraScopes: string;
        oauthRegistrationMode?: unknown;
      };

      const existingRegistrationMode =
        typeof rawRegMode === 'string' &&
        (VALID_MCP_REG_MODES as readonly string[]).includes(rawRegMode)
          ? (rawRegMode as McpConnectorDTO['oauthRegistrationMode'])
          : undefined;

      try {
        assertSafePublicUrlSync(url);
        const meta = await discoverMcpOAuthMetadata(url);
        const storedCred = getMcpCredentials(ownerId, connectorId);
        const resolved = await resolveOAuthClientIdentity({
          meta,
          manualClientId: oauthClientId.trim() || undefined,
          manualClientSecret: oauthClientSecret.trim() || storedCred?.oauthClientSecret,
          existingRegistrationMode,
        });

        const baseScope =
          oauthScope.trim() || storedCred?.oauthScope || meta.scopesSupported.join(' ');
        const finalScope = mergeScopes(baseScope, extraScopes.trim());
        const { codeVerifier, codeChallenge } = createPkcePair();
        const { state, nonce } = createPendingOAuthState({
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
          ...MCP_STATE_COOKIE_OPTIONS,
          maxAge: 10 * 60 * 1000,
        });

        const authParams = new URLSearchParams({
          response_type: 'code',
          client_id: resolved.clientId,
          redirect_uri: getMcpCallbackUrl(),
          code_challenge: codeChallenge,
          code_challenge_method: 'S256',
          state,
          resource: meta.resource,
        });
        if (finalScope) {
          authParams.set('scope', finalScope);
        }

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

  // Disconnect OAuth 2.1 tokens for a connector
  router.post(
    '/api/mcp/oauth/disconnect',
    deps.authMiddleware,
    requireAllowedOrigin,
    validateBody(mcpOAuthDisconnectRequestSchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const { connectorId } = req.body as { connectorId: string };
      deleteMcpCredentials(ownerId, connectorId);
      resetCircuitBreaker(ownerId, connectorId);
      res.json({ ok: true });
    },
  );

  // Test & discover Streamable HTTP MCP tools with SHA-256 schema hashing and drift detection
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
      const ownerId = req.firebaseUser!.uid;
      const normalized = normalizeMcpConnectors([req.body?.connector])[0];
      if (!normalized) {
        sendApiError(
          res,
          400,
          'INVALID_CONNECTOR',
          'Valid https:// MCP connector payload is required.',
        );
        return;
      }
      resetCircuitBreaker(ownerId, normalized.id);
      const startedAt = Date.now();
      const { getAuthHeaders, onUnauthorizedRefresh } = buildConnectorAuthProvider(
        ownerId,
        normalized,
      );
      const client = new StreamableHttpMcpClient({
        url: normalized.url,
        getAuthHeaders,
        onUnauthorizedRefresh,
        connectTimeoutMs: 10_000,
        callTimeoutMs: 15_000,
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
        clearMcpLastError(ownerId, normalized.id);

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

  // Resolve a pending write-action approval prompt (Once / Current Turn / Deny + Guidance)
  router.post(
    '/api/mcp/approval',
    deps.authMiddleware,
    validateBody(mcpApprovalRequestSchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const { approvalId, action, reason } = req.body as {
        approvalId: string;
        action: McpApprovalAction;
        reason?: string;
      };
      const resolved = resolveMcpToolApproval(ownerId, approvalId, action, reason);
      if (!resolved) {
        sendApiError(
          res,
          404,
          'APPROVAL_NOT_FOUND',
          'Approval request expired or already resolved.',
        );
        return;
      }
      res.json({ ok: true });
    },
  );

  return router;
}
