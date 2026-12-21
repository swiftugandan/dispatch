import {
  AppError,
  MCP_VALIDATION_LIMITS,
  type McpApprovalAction,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
} from '@dispatch/contracts';
import {
  assertSafePublicUrlSync,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import {
  McpInsufficientScopeError,
  McpUnauthorizedError,
  StreamableHttpMcpClient,
  buildClientMetadataDocument,
  buildConnectorAuthProvider,
  clampString,
  classifyToolRisk,
  computeToolSchemaHash,
  consumePendingOAuthState,
  createPendingOAuthState,
  createPkcePair,
  discoverMcpOAuthMetadata,
  exchangeAuthorizationCode,
  getCircuitOpenUntil,
  getMcpCallbackUrl,
  getMcpClientMetadataUrl,
  lookupPendingApproval,
  mergeScopes,
  normalizeMcpConnectors,
  publishApprovalResolution,
  recordCircuitSuccess,
  renderMcpOAuthCallbackHtml,
  resetCircuitBreaker,
  resolveOAuthClientIdentity,
  sanitizeSchemaStrings,
  stripInvisibleUnicode,
  type McpVaultStore,
  type RawMcpTool,
  type TemporalOrchestrator,
} from '@dispatch/runtime';

export interface McpServiceDeps {
  config: ServerConfig;
  vault: McpVaultStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
}

export class McpService {
  private readonly deps: McpServiceDeps;

  constructor(deps: McpServiceDeps) {
    this.deps = deps;
  }

  getClientMetadataDocument() {
    return buildClientMetadataDocument(this.deps.config.appUrl);
  }

  async handleOAuthCallback(input: {
    oauthError?: string;
    oauthErrorDesc?: string;
    code?: string;
    state?: string;
    stateNonce?: string;
  }): Promise<{ status: number; html: string }> {
    const { coord, vault, config } = this.deps;
    if (!coord || !vault) {
      return {
        status: 503,
        html: renderMcpOAuthCallbackHtml(
          false,
          '',
          'Redis and PostgreSQL must be configured for MCP OAuth callbacks.',
        ),
      };
    }

    const pending = await consumePendingOAuthState(coord, input.state, input.stateNonce);
    if (!pending) {
      return {
        status: 400,
        html: renderMcpOAuthCallbackHtml(
          false,
          '',
          input.oauthErrorDesc ||
            input.oauthError ||
            'Invalid or expired OAuth state. Please retry connecting.',
        ),
      };
    }

    if (input.oauthError || !input.code) {
      return {
        status: 400,
        html: renderMcpOAuthCallbackHtml(
          false,
          pending.connectorId,
          input.oauthErrorDesc || input.oauthError || 'Authorization was declined.',
        ),
      };
    }

    try {
      const exchanged = await exchangeAuthorizationCode({
        pending,
        code: input.code,
        appUrl: config.appUrl,
        allowLocalUrls: config.mcpAllowLocalUrls,
      });
      await vault.saveCredentials(pending.ownerId, pending.connectorId, {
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
      return { status: 200, html: renderMcpOAuthCallbackHtml(true, pending.connectorId) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Token exchange failed.';
      return {
        status: 500,
        html: renderMcpOAuthCallbackHtml(false, pending.connectorId, msg.slice(0, 200)),
      };
    }
  }

  async getConnectorsStatus(
    ownerId: string,
    rawList: Array<{ id: string; authType: McpConnectorDTO['authType'] }>,
  ) {
    if (!this.deps.vault) {
      throw new AppError(503, 'VAULT_UNAVAILABLE', 'PostgreSQL credential vault is not configured.');
    }
    const connectors: Record<string, McpConnectorRuntimeStatus> = {};
    for (const item of rawList) {
      const circuitUntil = getCircuitOpenUntil(ownerId, item.id);
      connectors[item.id] = await this.deps.vault.summarizeStatus(
        ownerId,
        item.id,
        item.authType,
        circuitUntil,
      );
    }
    return {
      ok: true,
      vaultPersistence: this.deps.vault.isConfigured() ? 'encrypted_vault' : 'session_memory',
      callbackUrl: getMcpCallbackUrl(this.deps.config.appUrl),
      clientMetadataUrl: getMcpClientMetadataUrl(this.deps.config.appUrl),
      connectors,
    };
  }

  async updateCredentials(
    ownerId: string,
    input: {
      connectorId: string;
      authType: 'none' | 'bearer' | 'headers' | 'oauth';
      clear: boolean;
      bearerToken?: string;
      headers?: Record<string, unknown>;
      oauthClientSecret?: string;
    },
  ) {
    const vault = this.deps.vault;
    if (!vault) {
      throw new AppError(503, 'VAULT_UNAVAILABLE', 'PostgreSQL credential vault is not configured.');
    }
    try {
      if (input.clear) {
        await vault.deleteCredentials(ownerId, input.connectorId);
        resetCircuitBreaker(ownerId, input.connectorId);
        return {
          ok: true,
          status: await vault.summarizeStatus(ownerId, input.connectorId, input.authType, null),
        };
      }

      if (input.authType === 'bearer') {
        await vault.saveCredentials(ownerId, input.connectorId, {
          authType: 'bearer',
          bearerToken: input.bearerToken!.trim(),
          lastError: null,
        });
      } else if (input.authType === 'headers') {
        const cleanHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(input.headers ?? {}).slice(
          0,
          MCP_VALIDATION_LIMITS.maxHeaderNames,
        )) {
          const name = k.trim();
          const val = typeof v === 'string' ? v.trim() : '';
          if (name && val) cleanHeaders[name] = val;
        }
        await vault.saveCredentials(ownerId, input.connectorId, {
          authType: 'headers',
          headers: cleanHeaders,
          lastError: null,
        });
      } else if (input.authType === 'oauth') {
        const clientSecret = clampString(input.oauthClientSecret, 2048).trim();
        await vault.saveCredentials(ownerId, input.connectorId, {
          authType: 'oauth',
          oauthClientSecret: clientSecret || undefined,
        });
      }
      resetCircuitBreaker(ownerId, input.connectorId);
      return {
        ok: true,
        status: await vault.summarizeStatus(ownerId, input.connectorId, input.authType, null),
      };
    } catch (err) {
      throw new AppError(
        400,
        'VAULT_WRITE_ERROR',
        err instanceof Error ? err.message : 'Could not store MCP credentials.',
      );
    }
  }

  async startOAuthFlow(
    ownerId: string,
    input: {
      connectorId: string;
      url: string;
      oauthClientId: string;
      oauthClientSecret: string;
      oauthScope: string;
      extraScopes: string;
      oauthRegistrationMode?: McpConnectorDTO['oauthRegistrationMode'];
    },
  ) {
    const { coord, vault, config } = this.deps;
    if (!coord || !vault) {
      throw new AppError(
        503,
        'OAUTH_SERVICES_UNAVAILABLE',
        'Redis and PostgreSQL are required for MCP OAuth.',
      );
    }

    try {
      assertSafePublicUrlSync(input.url, { allowLocalUrls: config.mcpAllowLocalUrls });
      const meta = await discoverMcpOAuthMetadata(input.url, undefined, config.mcpAllowLocalUrls);
      const storedCred = await vault.getCredentials(ownerId, input.connectorId);
      const resolved = await resolveOAuthClientIdentity({
        meta,
        manualClientId: input.oauthClientId.trim() || undefined,
        manualClientSecret: input.oauthClientSecret.trim() || storedCred?.oauthClientSecret,
        existingRegistrationMode: input.oauthRegistrationMode,
        appUrl: config.appUrl,
        allowLocalUrls: config.mcpAllowLocalUrls,
      });

      const baseScope =
        input.oauthScope.trim() || storedCred?.oauthScope || meta.scopesSupported.join(' ');
      const finalScope = mergeScopes(baseScope, input.extraScopes.trim());
      const { codeVerifier, codeChallenge } = createPkcePair();
      const { state, nonce } = await createPendingOAuthState(coord, {
        ownerId,
        connectorId: input.connectorId,
        codeVerifier,
        tokenEndpoint: meta.tokenEndpoint,
        clientId: resolved.clientId,
        clientSecret: resolved.clientSecret,
        tokenAuthMethod: resolved.tokenAuthMethod,
        resource: meta.resource,
        requestedScope: finalScope,
        registrationMode: resolved.registrationMode,
      });

      const authParams = new URLSearchParams({
        response_type: 'code',
        client_id: resolved.clientId,
        redirect_uri: getMcpCallbackUrl(config.appUrl),
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
        resource: meta.resource,
      });
      if (finalScope) authParams.set('scope', finalScope);

      const authorizeUrl = `${meta.authorizationEndpoint}${meta.authorizationEndpoint.includes('?') ? '&' : '?'}${authParams.toString()}`;
      return {
        nonce,
        body: {
          ok: true,
          authorizeUrl,
          clientId: resolved.clientId,
          registrationMode: resolved.registrationMode,
          scope: finalScope,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start OAuth 2.1 authorization.';
      throw new AppError(400, 'MCP_OAUTH_START_ERROR', msg);
    }
  }

  async disconnectOAuth(ownerId: string, connectorId: string): Promise<void> {
    if (!this.deps.vault) {
      throw new AppError(503, 'VAULT_UNAVAILABLE', 'PostgreSQL credential vault is not configured.');
    }
    await this.deps.vault.deleteCredentials(ownerId, connectorId);
    resetCircuitBreaker(ownerId, connectorId);
  }

  async discoverTools(ownerId: string, rawConnector: unknown) {
    const { vault, coord, config } = this.deps;
    if (!vault || !coord) {
      throw new AppError(
        503,
        'MCP_SERVICES_UNAVAILABLE',
        'PostgreSQL and Redis are required for MCP discovery.',
      );
    }
    const normalized = normalizeMcpConnectors([rawConnector], {
      allowLocalUrls: config.mcpAllowLocalUrls,
    })[0];
    if (!normalized) {
      throw new AppError(
        400,
        'INVALID_CONNECTOR',
        config.mcpAllowLocalUrls
          ? 'Valid MCP connector payload is required.'
          : 'Valid https:// MCP connector payload is required.',
      );
    }

    resetCircuitBreaker(ownerId, normalized.id);
    const startedAt = Date.now();
    const { getAuthHeaders, onUnauthorizedRefresh } = buildConnectorAuthProvider({
      vault,
      coord,
      ownerId,
      connector: normalized,
      allowLocalUrls: config.mcpAllowLocalUrls,
    });
    const client = new StreamableHttpMcpClient({
      url: normalized.url,
      getAuthHeaders,
      onUnauthorizedRefresh,
      connectTimeoutMs: 10_000,
      callTimeoutMs: 15_000,
      allowLocalUrls: config.mcpAllowLocalUrls,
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
      await vault.clearLastError(ownerId, normalized.id).catch(() => {});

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

      return {
        status: 200,
        body: {
          ok: true,
          connectorId: normalized.id,
          negotiatedProtocolVersion: initInfo.protocolVersion,
          serverName: initInfo.serverInfo.name || '',
          serverVersion: initInfo.serverInfo.version || '',
          latencyMs: Date.now() - startedAt,
          tools,
        },
      };
    } catch (err) {
      if (err instanceof McpUnauthorizedError) {
        return {
          status: 401,
          body: {
            ok: false,
            code: 'MCP_UNAUTHORIZED',
            error: err.message,
            needsAuth: true,
          },
        };
      }
      if (err instanceof McpInsufficientScopeError) {
        return {
          status: 403,
          body: {
            ok: false,
            code: 'MCP_STEP_UP_REQUIRED',
            error: err.message,
            stepUpRequired: true,
            requiredScope: err.requiredScope,
          },
        };
      }
      const msg = err instanceof Error ? err.message : 'Could not connect to MCP server.';
      throw new AppError(400, 'MCP_DISCOVERY_ERROR', stripInvisibleUnicode(msg).slice(0, 300));
    } finally {
      await client.close().catch(() => {});
    }
  }

  async resolveApproval(
    ownerId: string,
    input: { approvalId: string; action: McpApprovalAction; reason?: string },
  ): Promise<void> {
    const { coord, temporal } = this.deps;
    if (!coord) {
      throw new AppError(
        503,
        'COORDINATION_UNAVAILABLE',
        'Redis is required to resolve MCP approvals.',
      );
    }
    const pending = await lookupPendingApproval(coord, ownerId, input.approvalId);
    if (!pending || pending.ownerId !== ownerId) {
      throw new AppError(
        404,
        'APPROVAL_NOT_FOUND',
        'Approval request expired or already resolved.',
      );
    }
    if (pending.taskId && pending.workflowId && temporal) {
      await temporal.signalRunningTask(ownerId, pending.taskId, 'approvalSignal', {
        approvalId: input.approvalId,
        action: input.action,
        reason: input.reason,
      });
    } else {
      await publishApprovalResolution(coord, ownerId, input.approvalId, {
        action: input.action,
        reason: input.reason,
      });
    }
  }
}
