import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import type { RequestHandler } from 'express';
import { createApp } from '../server/app.ts';
import type { AuthenticatedRequest } from '../server/firebaseAuth.ts';
import { RateLimiter } from '../server/http/middleware.ts';
import { ActiveWorkerRegistry } from '../server/runtime/activeTurns.ts';
import { writeWorkspaceFile } from '../server/workspaceSandbox.ts';

interface RunningTestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startTestServer(app: http.RequestListener): Promise<RunningTestServer> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const mockAuthMiddleware: RequestHandler = (req, res, next) => {
  const header = req.header('authorization') || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ ok: false, error: 'Missing Authorization header.', code: 'UNAUTHORIZED' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (token === 'admin-token') {
    (req as AuthenticatedRequest).firebaseUser = {
      uid: 'user-admin',
      email: 'admin@dispatch.local',
      emailVerified: true,
    };
    next();
    return;
  }
  if (token === 'member-token') {
    (req as AuthenticatedRequest).firebaseUser = {
      uid: 'user-member',
      email: 'member@dispatch.local',
      emailVerified: true,
    };
    next();
    return;
  }
  res.status(401).json({ ok: false, error: 'Invalid test token.', code: 'UNAUTHORIZED' });
};

describe('Express API route integration', () => {
  let server: RunningTestServer;
  let unauthServer: RunningTestServer;
  let activeTurns: ActiveWorkerRegistry;
  let rateLimiter: RateLimiter;

  before(async () => {
    activeTurns = new ActiveWorkerRegistry();
    rateLimiter = new RateLimiter();
    const { app } = createApp({
      authMiddleware: mockAuthMiddleware,
      rateLimiter,
      activeTurns,
      bootTimeMs: Date.now() - 5_000,
      adminEmail: 'admin@dispatch.local',
      getBackendInfoFn: () =>
        ({
          backend: 'native',
          version: 'test',
        }) as unknown as ReturnType<typeof import('libfx/node').getBackendInfo>,
    });
    server = await startTestServer(app);

    // Second instance with default requireFirebaseAuth to verify unauthenticated 401 behavior
    const defaultApp = createApp({
      getBackendInfoFn: () =>
        ({
          backend: 'native',
          version: 'test',
        }) as unknown as ReturnType<typeof import('libfx/node').getBackendInfo>,
    }).app;
    unauthServer = await startTestServer(defaultApp);
  });

  after(async () => {
    await server.close();
    await unauthServer.close();
  });

  it('serves GET /api/health with security headers and X-Request-Id', async () => {
    const resp = await fetch(`${server.baseUrl}/api/health`);
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(resp.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(resp.headers.get('x-request-id'));
    const body = (await resp.json()) as { ok: boolean; computeSandbox: boolean };
    assert.equal(body.ok, true);
    assert.equal(body.computeSandbox, true);
  });

  it('serves GET /oauth/mcp-client-metadata.json with valid CIMD payload', async () => {
    const resp = await fetch(`${server.baseUrl}/oauth/mcp-client-metadata.json`);
    assert.equal(resp.status, 200);
    const body = (await resp.json()) as {
      client_name: string;
      grant_types: string[];
      redirect_uris: string[];
    };
    assert.equal(body.client_name, 'Dispatch');
    assert.ok(body.grant_types.includes('authorization_code'));
    assert.ok(body.redirect_uris[0].endsWith('/auth/mcp/callback'));
  });

  it('returns safe HTML on GET /auth/mcp/callback without state', async () => {
    const resp = await fetch(`${server.baseUrl}/auth/mcp/callback`);
    assert.equal(resp.status, 400);
    const text = await resp.text();
    assert.match(text, /Invalid or expired OAuth state/);
  });

  it('blocks unauthenticated requests on default requireFirebaseAuth', async () => {
    const resp = await fetch(`${unauthServer.baseUrl}/api/admin/status`);
    assert.equal(resp.status, 401);
  });

  it('returns tenant-isolated admin status for member vs admin', async () => {
    const fakeTurn = { steer: () => {} } as unknown as import('libfx/node').FxEngineTurn;
    activeTurns.set({
      ownerId: 'user-admin',
      taskId: 'task-admin-1',
      actorId: 'devon',
      turn: fakeTurn,
      startedAt: Date.now(),
    });
    activeTurns.set({
      ownerId: 'user-member',
      taskId: 'task-member-1',
      actorId: 'sora',
      turn: fakeTurn,
      startedAt: Date.now(),
    });

    const memberResp = await fetch(`${server.baseUrl}/api/admin/status`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    assert.equal(memberResp.status, 200);
    const memberBody = (await memberResp.json()) as {
      ok: boolean;
      isAdmin: boolean;
      activeWorkerCount: number;
      activeWorkerTaskIds: string[];
    };
    assert.equal(memberBody.ok, true);
    assert.equal(memberBody.isAdmin, false);
    assert.equal(memberBody.activeWorkerCount, 1);
    assert.deepEqual(memberBody.activeWorkerTaskIds, ['task-member-1']);

    const adminResp = await fetch(`${server.baseUrl}/api/admin/status`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(adminResp.status, 200);
    const adminBody = (await adminResp.json()) as {
      ok: boolean;
      isAdmin: boolean;
      activeWorkerCount: number;
      activeWorkerTaskIds: string[];
    };
    assert.equal(adminBody.ok, true);
    assert.equal(adminBody.isAdmin, true);
    assert.equal(adminBody.activeWorkerCount, 2);
    assert.ok(adminBody.activeWorkerTaskIds.includes('task-admin-1'));
    assert.ok(adminBody.activeWorkerTaskIds.includes('task-member-1'));

    activeTurns.deleteIfSame('user-admin', 'task-admin-1', fakeTurn);
    activeTurns.deleteIfSame('user-member', 'task-member-1', fakeTurn);
  });

  it('rejects malformed JSON with uniform 400 INVALID_JSON envelope', async () => {
    const resp = await fetch(`${server.baseUrl}/api/agent/steer`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: '{"broken": ',
    });
    assert.equal(resp.status, 400);
    const body = (await resp.json()) as { ok: boolean; code: string; error: string };
    assert.equal(body.ok, false);
    assert.equal(body.code, 'INVALID_JSON');
  });

  it('validates payloads via Zod and returns 400 VALIDATION_ERROR envelope', async () => {
    // Missing guidance on steer
    const steerResp = await fetch(`${server.baseUrl}/api/agent/steer`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ taskId: 'task-1', guidance: '   ' }),
    });
    assert.equal(steerResp.status, 400);
    const steerBody = (await steerResp.json()) as {
      ok: boolean;
      code: string;
      details?: unknown;
    };
    assert.equal(steerBody.ok, false);
    assert.equal(steerBody.code, 'VALIDATION_ERROR');
    assert.ok(steerBody.details);

    // Forbidden custom header "Host" on MCP credentials
    const credResp = await fetch(`${server.baseUrl}/api/mcp/credentials`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: 'conn_1',
        authType: 'headers',
        headers: { Host: 'evil.example.com' },
      }),
    });
    assert.equal(credResp.status, 400);
    const credBody = (await credResp.json()) as { ok: boolean; code: string; error: string };
    assert.equal(credBody.ok, false);
    assert.equal(credBody.code, 'VALIDATION_ERROR');
    assert.match(credBody.error, /Header "Host" is reserved/i);

    // Non-HTTPS URL on MCP OAuth start
    const oauthResp = await fetch(`${server.baseUrl}/api/mcp/oauth/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: 'conn_1',
        url: 'http://insecure.example.com/mcp',
      }),
    });
    assert.equal(oauthResp.status, 400);
    const oauthBody = (await oauthResp.json()) as { ok: boolean; code: string };
    assert.equal(oauthBody.ok, false);
    assert.equal(oauthBody.code, 'VALIDATION_ERROR');
  });

  it('rejects disallowed Origin headers on sensitive MCP mutation routes', async () => {
    const resp = await fetch(`${server.baseUrl}/api/mcp/credentials`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example.com',
      },
      body: JSON.stringify({
        connectorId: 'conn_origin_test',
        authType: 'bearer',
        bearerToken: 'secret-token-value',
      }),
    });
    assert.equal(resp.status, 403);
    const body = (await resp.json()) as { ok: boolean; code: string };
    assert.equal(body.ok, false);
    assert.equal(body.code, 'FORBIDDEN_ORIGIN');
  });

  it('stores, checks, and clears MCP credentials without ever returning raw tokens', async () => {
    const rawToken = 'sk-super-secret-token-987654321';
    const saveResp = await fetch(`${server.baseUrl}/api/mcp/credentials`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: 'conn_vault_test',
        authType: 'bearer',
        bearerToken: rawToken,
      }),
    });
    assert.equal(saveResp.status, 200);

    const statusResp = await fetch(`${server.baseUrl}/api/mcp/status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectors: [{ id: 'conn_vault_test', authType: 'bearer' }],
      }),
    });
    assert.equal(statusResp.status, 200);
    const statusText = await statusResp.text();
    assert.equal(statusText.includes(rawToken), false, 'raw token must never leak in status');
    const statusJson = JSON.parse(statusText) as {
      connectors: Record<string, { state: string; hasCredential: boolean; credentialHint?: string }>;
    };
    assert.equal(statusJson.connectors.conn_vault_test.state, 'configured');
    assert.equal(statusJson.connectors.conn_vault_test.hasCredential, true);
    assert.equal(statusJson.connectors.conn_vault_test.credentialHint, '…4321');

    // Verify cross-tenant isolation: admin cannot see member's credential
    const otherResp = await fetch(`${server.baseUrl}/api/mcp/status`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectors: [{ id: 'conn_vault_test', authType: 'bearer' }],
      }),
    });
    const otherJson = (await otherResp.json()) as {
      connectors: Record<string, { state: string; hasCredential: boolean }>;
    };
    assert.equal(otherJson.connectors.conn_vault_test.hasCredential, false);

    // Clear credential
    const clearResp = await fetch(`${server.baseUrl}/api/mcp/credentials`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        connectorId: 'conn_vault_test',
        authType: 'bearer',
        clear: true,
      }),
    });
    assert.equal(clearResp.status, 200);
  });

  it('returns 404 APPROVAL_NOT_FOUND for unknown MCP approval IDs', async () => {
    const resp = await fetch(`${server.baseUrl}/api/mcp/approval`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        approvalId: 'nonexistent-approval-id',
        action: 'deny',
      }),
    });
    assert.equal(resp.status, 404);
    const body = (await resp.json()) as { ok: boolean; code: string };
    assert.equal(body.ok, false);
    assert.equal(body.code, 'APPROVAL_NOT_FOUND');
  });

  it('lists, reads, downloads, blocks traversal, and deletes task workspace files', async () => {
    const taskId = `route-test-${Date.now()}`;
    await writeWorkspaceFile('user-member', taskId, 'hello.txt', 'hello dispatch sandbox');

    // List files
    const listResp = await fetch(`${server.baseUrl}/api/workspace/${taskId}/files`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    assert.equal(listResp.status, 200);
    const listBody = (await listResp.json()) as {
      files: Array<{ path: string; size: number }>;
      totalBytes: number;
      maxBytes: number;
    };
    assert.equal(listBody.files.length, 1);
    assert.equal(listBody.files[0].path, 'hello.txt');
    assert.ok(listBody.maxBytes > 0);

    // Read file
    const readResp = await fetch(`${server.baseUrl}/api/workspace/${taskId}/file?path=hello.txt`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    assert.equal(readResp.status, 200);
    const readBody = (await readResp.json()) as { path: string; content: string; isBinary: boolean };
    assert.equal(readBody.path, 'hello.txt');
    assert.equal(readBody.isBinary, false);
    assert.equal(readBody.content, 'hello dispatch sandbox');

    // Download file
    const dlResp = await fetch(
      `${server.baseUrl}/api/workspace/${taskId}/download?path=hello.txt`,
      { headers: { Authorization: 'Bearer member-token' } },
    );
    assert.equal(dlResp.status, 200);
    assert.match(dlResp.headers.get('content-disposition') || '', /attachment/);
    assert.equal(await dlResp.text(), 'hello dispatch sandbox');

    // Missing query path rejected by Zod
    const missingPathResp = await fetch(`${server.baseUrl}/api/workspace/${taskId}/file`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    assert.equal(missingPathResp.status, 400);

    // Path traversal blocked
    const traversalResp = await fetch(
      `${server.baseUrl}/api/workspace/${taskId}/file?path=../../etc/passwd`,
      { headers: { Authorization: 'Bearer member-token' } },
    );
    assert.equal(traversalResp.status, 404);

    // Delete workspace
    const delResp = await fetch(`${server.baseUrl}/api/workspace/${taskId}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer member-token' },
    });
    assert.equal(delResp.status, 200);

    // Confirm empty after deletion
    const afterResp = await fetch(`${server.baseUrl}/api/workspace/${taskId}/files`, {
      headers: { Authorization: 'Bearer member-token' },
    });
    const afterBody = (await afterResp.json()) as { files: unknown[] };
    assert.equal(afterBody.files.length, 0);
  });

  it('enforces per-route rate limiting with 429 RATE_LIMITED', async () => {
    const strictLimiter = new RateLimiter();
    // Exhaust steer bucket (30/min) for user-member directly
    for (let i = 0; i < 30; i += 1) {
      strictLimiter.check('steer:user-member', 30, 60_000);
    }
    const { app } = createApp({
      authMiddleware: mockAuthMiddleware,
      rateLimiter: strictLimiter,
    });
    const rlServer = await startTestServer(app);
    try {
      const resp = await fetch(`${rlServer.baseUrl}/api/agent/steer`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer member-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ taskId: 't1', guidance: 'Focus on section 2' }),
      });
      assert.equal(resp.status, 429);
      const body = (await resp.json()) as { ok: boolean; code: string };
      assert.equal(body.ok, false);
      assert.equal(body.code, 'RATE_LIMITED');
    } finally {
      await rlServer.close();
    }
  });
});
