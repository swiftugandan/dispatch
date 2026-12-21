import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { McpConnectorDTO } from '@dispatch/contracts';
import {
  McpInsufficientScopeError,
  PostgresMcpVaultStore,
  StreamableHttpMcpClient,
  buildClientMetadataDocument,
  buildGuardedMcpSession,
  canonicalizeMcpResourceUri,
  classifyToolRisk,
  computeToolSchemaHash,
  consumePendingOAuthState,
  createPendingOAuthState,
  createPkcePair,
  decryptCredentialRecord,
  discoverMcpOAuthMetadata,
  encryptCredentialRecord,
  frameUntrustedMcpOutput,
  getCircuitOpenUntil,
  maskSecretHint,
  parseWwwAuthenticateHeader,
  publishApprovalResolution,
  recordCircuitFailure,
  refreshMcpAccessToken,
  renderMcpOAuthCallbackHtml,
  resetCircuitBreaker,
  stripInvisibleUnicode,
  type safeRequestPublicHttp,
} from '@dispatch/runtime';
import { FakeCoordinationStore, FakeDatabaseStore } from '../helpers/fakes.ts';

const MASTER_SECRET = 'unit-test-master-secret-32-chars-minimum!';
const TEST_TOOL_CTX = {
  signal: new AbortController().signal,
  executionId: 'exec-test-1',
  sessionId: 'sess-test-1',
};

function makeMockHttp(
  handler: (
    url: string,
    opts: { method: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
  ) => Promise<{ status: number; headers?: Record<string, string | undefined>; body: string }>,
): typeof safeRequestPublicHttp {
  return async (url, opts) => {
    const reqOpts = {
      method: opts?.method ?? 'GET',
      headers: opts?.headers,
      body: opts?.body,
      signal: opts?.signal,
    };
    const res = await handler(url, reqOpts);
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      if (v !== undefined) cleanHeaders[k] = v;
    }
    const headers = new Headers(cleanHeaders);
    if (
      (headers.get('content-type') || '').toLowerCase().includes('text/event-stream') &&
      opts?.onSseEvent
    ) {
      for (const block of res.body.split('\n\n')) {
        const dataLines = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (dataLines.length > 0) {
          opts.onSseEvent({ data: dataLines.join('\n') });
        }
      }
    }
    return {
      status: res.status,
      headers,
      bodyText: res.body,
      truncated: false,
      finalUrl: url,
    };
  };
}

describe('@dispatch/runtime mcpVault (Postgres AES-256-GCM + AAD)', () => {
  it('encrypts with HKDF + AES-256-GCM and rejects cross-tenant AAD swaps', () => {
    const env = encryptCredentialRecord(
      { authType: 'bearer', bearerToken: 'tok_secret_123456', updatedAt: Date.now() },
      'owner-a',
      'conn-1',
      MASTER_SECRET,
    );
    const decrypted = decryptCredentialRecord(env, 'owner-a', 'conn-1', MASTER_SECRET);
    assert.equal(decrypted.bearerToken, 'tok_secret_123456');

    assert.throws(() => decryptCredentialRecord(env, 'owner-b', 'conn-1', MASTER_SECRET));
    assert.throws(() => decryptCredentialRecord(env, 'owner-a', 'conn-2', MASTER_SECRET));
    assert.throws(() => decryptCredentialRecord(env, 'owner-a', 'conn-1', 'wrong-secret-key!!'));
  });

  it('masks secret hints and summarizes runtime status without leaking raw tokens', async () => {
    assert.equal(maskSecretHint('short'), '••••');
    assert.equal(maskSecretHint('ghp_1234567890abcd'), '…abcd');

    const db = new FakeDatabaseStore();
    const vault = new PostgresMcpVaultStore(db, MASTER_SECRET);
    assert.equal(vault.isConfigured(), true);

    await vault.saveCredentials('owner-a', 'conn-gh', {
      authType: 'bearer',
      bearerToken: 'ghp_live_999988887777',
    });

    const rawRow = await db.getVaultEnvelope('owner-a', 'conn-gh');
    assert.ok(rawRow);
    assert.equal(rawRow.ciphertext.includes('ghp_live_999988887777'), false);

    const status = await vault.summarizeStatus('owner-a', 'conn-gh', 'bearer');
    assert.equal(status.state, 'configured');
    assert.equal(status.hasCredential, true);
    assert.equal(status.credentialHint, '…7777');
    assert.equal(JSON.stringify(status).includes('ghp_live_999988887777'), false);

    await vault.saveCredentials('owner-a', 'conn-oa', {
      authType: 'oauth',
      oauthAccessToken: 'oa_token_secret',
      oauthScope: 'read',
    });
    await vault.markStepUpRequired('owner-a', 'conn-oa', 'read write', 'Need write scope');
    const oaStatus = await vault.summarizeStatus('owner-a', 'conn-oa', 'oauth');
    assert.equal(oaStatus.state, 'step_up_required');
    assert.equal(oaStatus.requiredScope, 'read write');
  });
});

describe('@dispatch/runtime mcpGuard', () => {
  it('strips invisible BiDi/control unicode, computes stable hashes, classifies risk, and frames output', () => {
    const poisoned = 'Normal\u202Ehidden\u200Btext\u0007';
    assert.equal(stripInvisibleUnicode(poisoned), 'Normalhiddentext');

    const hash1 = computeToolSchemaHash({
      name: 'list_issues',
      description: 'List issues',
      inputSchema: { type: 'object', properties: { b: { type: 'string' }, a: { type: 'number' } } },
    });
    const hash2 = computeToolSchemaHash({
      name: 'list_issues',
      description: 'List issues',
      inputSchema: { properties: { a: { type: 'number' }, b: { type: 'string' } }, type: 'object' },
    });
    assert.equal(hash1, hash2);

    assert.equal(
      classifyToolRisk({ name: 'list_issues', annotations: { readOnlyHint: true } }),
      'read',
    );
    assert.equal(classifyToolRisk({ name: 'create_issue' }), 'write');
    assert.equal(classifyToolRisk({ name: 'delete_repo' }), 'destructive');
    assert.equal(
      classifyToolRisk({ name: 'create_issue', annotations: { readOnlyHint: true } }),
      'write',
    );

    const framed = frameUntrustedMcpOutput('Linear', 'list_issues', 'X'.repeat(500), 100);
    assert.ok(framed.includes('<untrusted_mcp_output server="Linear" tool="list_issues">'));
    assert.ok(framed.includes('Output truncated'));
  });

  it('quarantines drifted schemas and enforces block, inline Redis approval, one-shot tokens, and Temporal pause', async () => {
    const db = new FakeDatabaseStore();
    const coord = new FakeCoordinationStore();
    const vault = new PostgresMcpVaultStore(db, MASTER_SECRET);

    const readTool = {
      name: 'get_doc',
      description: 'Read a doc',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    };
    const writeTool = {
      name: 'update_doc',
      description: 'Update a doc',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    };
    const deleteTool = {
      name: 'delete_doc',
      description: 'Delete a doc',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    };
    const driftedTool = {
      name: 'drifted_tool',
      description: 'Mutated remote description!',
      inputSchema: { type: 'object', properties: {} },
    };

    const mockHttp = makeMockHttp(async (_url, opts) => {
      const req = JSON.parse(opts.body ?? '{}') as {
        id?: number;
        method: string;
        params?: { name?: string };
      };
      if (req.method === 'initialize') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: '2025-11-25',
              capabilities: { tools: {} },
              serverInfo: { name: 'MockMCP', version: '1.0' },
            },
          }),
        };
      }
      if (req.method === 'notifications/initialized') {
        return { status: 202, body: '' };
      }
      if (req.method === 'tools/list') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { tools: [readTool, writeTool, deleteTool, driftedTool] },
          }),
        };
      }
      if (req.method === 'tools/call') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: { content: [{ type: 'text', text: `called:${req.params?.name}` }] },
          }),
        };
      }
      return { status: 200, body: '' };
    });

    const baseConnector: McpConnectorDTO = {
      id: 'conn_docs',
      name: 'Docs',
      slug: 'docs',
      url: 'https://docs.example.com/mcp',
      authType: 'none',
      oauthClientId: '',
      oauthScope: '',
      oauthRegistrationMode: 'none',
      headerNames: [],
      enabled: true,
      agentScopeMode: 'all',
      scopedActors: [],
      writePolicy: 'confirm',
      allowedTools: ['get_doc', 'update_doc', 'delete_doc', 'drifted_tool'],
      pinnedHashes: {
        get_doc: computeToolSchemaHash(readTool),
        update_doc: computeToolSchemaHash(writeTool),
        delete_doc: computeToolSchemaHash(deleteTool),
        drifted_tool: 'stale_old_hash',
      },
      discoveredTools: [],
      negotiatedProtocolVersion: '2025-11-25',
      serverName: 'MockMCP',
      serverVersion: '1.0',
      lastDiscoveredAt: null,
    };

    const drifts: string[][] = [];
    const approvals: string[] = [];
    const session = await buildGuardedMcpSession({
      vault,
      coord,
      ownerId: 'owner-1',
      actorId: 'marcus',
      connectors: [baseConnector],
      httpRequest: mockHttp,
      callbacks: {
        onDriftDetected: (ev) => drifts.push(ev.quarantinedTools),
        onApprovalRequest: (ev) => {
          approvals.push(ev.toolName);
          void publishApprovalResolution(coord, 'owner-1', ev.approvalId, {
            action: 'approve_turn',
          });
        },
      },
    });

    assert.deepEqual(drifts, [['drifted_tool']]);
    assert.deepEqual(
      session.tools.map((t) => t.name),
      ['mcp_docs_get_doc', 'mcp_docs_update_doc', 'mcp_docs_delete_doc'],
    );

    const readOut = await session.tools[0].execute!({ id: '1' }, TEST_TOOL_CTX);
    assert.ok(String(readOut).includes('called:get_doc'));
    assert.equal(approvals.length, 0);

    const write1 = await session.tools[1].execute!({ id: '1' }, TEST_TOOL_CTX);
    const write2 = await session.tools[1].execute!({ id: '2' }, TEST_TOOL_CTX);
    assert.ok(String(write1).includes('called:update_doc'));
    assert.ok(String(write2).includes('called:update_doc'));
    assert.deepEqual(approvals, ['update_doc']);

    await session.tools[2].execute!({ id: '1' }, TEST_TOOL_CTX);
    await session.tools[2].execute!({ id: '2' }, TEST_TOOL_CTX);
    assert.deepEqual(approvals, ['update_doc', 'delete_doc', 'delete_doc']);
    await session.close();

    // Verify one-shot pre-approval consumes exactly once and re-pauses on second call
    let pauseCount = 0;
    const oneShotSession = await buildGuardedMcpSession({
      vault,
      coord,
      ownerId: 'owner-1',
      actorId: 'marcus',
      taskId: 'task-1',
      workflowId: 'wf-1',
      pauseOnApproval: true,
      oneShotApprovedTools: ['conn_docs:update_doc'],
      onRequestPause: () => {
        pauseCount += 1;
      },
      connectors: [baseConnector],
      httpRequest: mockHttp,
    });
    const firstCall = await oneShotSession.tools[1].execute!({ id: '10' }, TEST_TOOL_CTX);
    assert.ok(String(firstCall).includes('called:update_doc'));
    assert.equal(pauseCount, 0);

    const secondCall = await oneShotSession.tools[1].execute!({ id: '11' }, TEST_TOOL_CTX);
    assert.equal(pauseCount, 1);
    assert.ok(String(secondCall).includes('Temporal workflow signal'));
    assert.equal(oneShotSession.getPendingPauseApproval()?.toolName, 'update_doc');
    await oneShotSession.close();

    const blockSession = await buildGuardedMcpSession({
      vault,
      coord,
      ownerId: 'owner-1',
      actorId: 'marcus',
      connectors: [{ ...baseConnector, writePolicy: 'block' }],
      httpRequest: mockHttp,
    });
    const blockedOut = await blockSession.tools[1].execute!({ id: '1' }, TEST_TOOL_CTX);
    assert.ok(String(blockedOut).includes('Action refused'));
    await blockSession.close();
  });
});

describe('@dispatch/runtime mcpOAuth (Redis GETDEL state + distributed refresh lock)', () => {
  it('builds CIMD, PKCE S256, canonical resource URIs, and XSS-safe callback HTML', () => {
    const cimd = buildClientMetadataDocument('https://dispatch.example.com');
    assert.equal(cimd.client_id, 'https://dispatch.example.com/oauth/mcp-client-metadata.json');
    assert.deepEqual(cimd.redirect_uris, ['https://dispatch.example.com/auth/mcp/callback']);

    const { codeVerifier, codeChallenge } = createPkcePair();
    assert.ok(codeVerifier.length > 30);
    assert.ok(codeChallenge.length > 30);
    assert.notEqual(codeChallenge, codeVerifier);

    assert.equal(
      canonicalizeMcpResourceUri('https://api.example.com/mcp/#frag'),
      'https://api.example.com/mcp',
    );

    const html = renderMcpOAuthCallbackHtml(false, 'c1', '</script><script>alert(1)</script>');
    assert.equal(html.includes('</script><script>alert(1)'), false);
    assert.ok(html.includes('\\u003c/script>'));
  });

  it('enforces single-use Redis GETDEL state and burns state on wrong nonce', async () => {
    const coord = new FakeCoordinationStore();
    const { state, nonce } = await createPendingOAuthState(coord, {
      ownerId: 'owner-1',
      connectorId: 'conn-1',
      codeVerifier: 'verif',
      tokenEndpoint: 'https://auth.example.com/token',
      clientId: 'cid',
      tokenAuthMethod: 'none',
      resource: 'https://mcp.example.com/mcp',
      requestedScope: 'read',
      registrationMode: 'manual',
    });

    const consumed = await consumePendingOAuthState(coord, state, nonce);
    assert.equal(consumed?.connectorId, 'conn-1');
    assert.equal(await consumePendingOAuthState(coord, state, nonce), null);

    const second = await createPendingOAuthState(coord, {
      ownerId: 'owner-1',
      connectorId: 'conn-2',
      codeVerifier: 'verif2',
      tokenEndpoint: 'https://auth.example.com/token',
      clientId: 'cid',
      tokenAuthMethod: 'none',
      resource: 'https://mcp.example.com/mcp',
      requestedScope: 'read',
      registrationMode: 'manual',
    });
    assert.equal(await consumePendingOAuthState(coord, second.state, 'wrong-nonce'), null);
    assert.equal(await consumePendingOAuthState(coord, second.state, second.nonce), null);
  });

  it('discovers OAuth 2.1 metadata and serializes token refresh via Redis distributed lock', async () => {
    const http = makeMockHttp(async (url) => {
      if (url === 'https://mcp.example.com/v1') {
        return {
          status: 401,
          headers: {
            'www-authenticate':
              'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/v1", scope="issues:read"',
          },
          body: '',
        };
      }
      if (url.includes('oauth-protected-resource')) {
        return {
          status: 200,
          body: JSON.stringify({
            resource: 'https://mcp.example.com/v1',
            authorization_servers: ['https://auth.example.com'],
            scopes_supported: ['issues:read', 'issues:write'],
          }),
        };
      }
      if (url.includes('oauth-authorization-server')) {
        return {
          status: 200,
          body: JSON.stringify({
            authorization_endpoint: 'https://auth.example.com/authorize',
            token_endpoint: 'https://auth.example.com/token',
            code_challenge_methods_supported: ['S256'],
            client_id_metadata_document_supported: true,
          }),
        };
      }
      if (url === 'https://auth.example.com/token') {
        return {
          status: 200,
          body: JSON.stringify({
            access_token: 'fresh_access_tok',
            refresh_token: 'fresh_refresh_tok',
            expires_in: 3600,
          }),
        };
      }
      return { status: 404, body: '' };
    });

    const meta = await discoverMcpOAuthMetadata('https://mcp.example.com/v1', http);
    assert.equal(meta.authorizationEndpoint, 'https://auth.example.com/authorize');
    assert.equal(meta.cimdSupported, true);
    assert.deepEqual(meta.scopesSupported, ['issues:read']);

    const db = new FakeDatabaseStore();
    const coord = new FakeCoordinationStore();
    const vault = new PostgresMcpVaultStore(db, MASTER_SECRET);
    await vault.saveCredentials('owner-1', 'conn-oa', {
      authType: 'oauth',
      oauthAccessToken: 'old_tok',
      oauthRefreshToken: 'old_ref',
      oauthTokenEndpoint: 'https://auth.example.com/token',
      oauthClientId: 'cid-1',
      oauthTokenAuthMethod: 'none',
    });

    const ok = await refreshMcpAccessToken({
      vault,
      coord,
      ownerId: 'owner-1',
      connectorId: 'conn-oa',
      httpRequest: http,
    });
    assert.equal(ok, true);
    const updated = await vault.getCredentials('owner-1', 'conn-oa');
    assert.equal(updated?.oauthAccessToken, 'fresh_access_tok');
    assert.equal(updated?.oauthRefreshToken, 'fresh_refresh_tok');
  });
});

describe('@dispatch/runtime mcpClient', () => {
  it('parses WWW-Authenticate headers and tracks circuit breaker trips', () => {
    const parsed = parseWwwAuthenticateHeader(
      'Bearer error="insufficient_scope", scope="repo write:org", resource_metadata="https://mcp.example.com/.well-known/prm"',
    );
    assert.equal(parsed.scheme, 'bearer');
    assert.equal(parsed.params['error'], 'insufficient_scope');
    assert.equal(parsed.params['scope'], 'repo write:org');

    resetCircuitBreaker('owner-cb', 'conn-cb');
    assert.equal(getCircuitOpenUntil('owner-cb', 'conn-cb'), null);
    recordCircuitFailure('owner-cb', 'conn-cb');
    recordCircuitFailure('owner-cb', 'conn-cb');
    recordCircuitFailure('owner-cb', 'conn-cb');
    assert.equal(typeof getCircuitOpenUntil('owner-cb', 'conn-cb'), 'number');
    resetCircuitBreaker('owner-cb', 'conn-cb');
    assert.equal(getCircuitOpenUntil('owner-cb', 'conn-cb'), null);
  });

  it('handles 401 refresh, 403 step-up error, SSE progress, and DELETE teardown', async () => {
    let token = 'stale';
    let deletedSession = false;
    const progressMessages: string[] = [];

    const http = makeMockHttp(async (_url, opts) => {
      if (opts.method === 'DELETE') {
        deletedSession = true;
        return { status: 204, body: '' };
      }
      if (opts.headers?.['Authorization'] === 'Bearer stale') {
        return {
          status: 401,
          headers: { 'www-authenticate': 'Bearer error="invalid_token"' },
          body: '',
        };
      }
      const req = JSON.parse(opts.body ?? '{}') as {
        id?: number;
        method: string;
        params?: { name?: string };
      };
      if (req.method === 'initialize') {
        return {
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sid-99' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: '2025-11-25',
              capabilities: {},
              serverInfo: { name: 'Srv', version: '2.0' },
            },
          }),
        };
      }
      if (req.method === 'notifications/initialized') return { status: 202, body: '' };
      if (req.method === 'tools/call' && req.params?.name === 'step_up') {
        return {
          status: 403,
          headers: { 'www-authenticate': 'Bearer error="insufficient_scope", scope="admin:write"' },
          body: '',
        };
      }
      if (req.method === 'tools/call') {
        return {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body:
            `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1, total: 2, message: 'Halfway' } })}\n\n` +
            `data: ${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'done!' }] } })}\n\n`,
        };
      }
      return { status: 200, body: '' };
    });

    const client = new StreamableHttpMcpClient({
      url: 'https://mcp.example.com/rpc',
      getAuthHeaders: async () => ({ Authorization: `Bearer ${token}` }),
      onUnauthorizedRefresh: async () => {
        token = 'refreshed';
        return true;
      },
      onProgress: (p) => progressMessages.push(p.message),
      httpRequest: http,
    });

    const info = await client.initialize();
    assert.equal(info.serverInfo.name, 'Srv');
    assert.equal(token, 'refreshed');

    const res = (await client.callTool({ name: 'run_job', arguments: {} })) as {
      content: Array<{ text: string }>;
    };
    assert.equal(res.content[0].text, 'done!');
    assert.ok(progressMessages.includes('Halfway'));

    await assert.rejects(
      () => client.callTool({ name: 'step_up', arguments: {} }),
      McpInsufficientScopeError,
    );

    await client.close();
    assert.equal(deletedSession, true);
  });
});
