import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { createApp, type CreateAppOptions } from '@dispatch/api';
import { createDrizzleDatabase } from '@dispatch/db';
import { createCoordinationStore, loadServerConfig } from '@dispatch/platform';
import { buildTaskWorkflowId, registerPendingApproval } from '@dispatch/runtime';
import {
  FakeCoordinationStore,
  FakeDatabaseStore,
  FakeTemporalOrchestrator,
  FakeWorkspaceObjectStore,
  createTestConfig,
} from '../helpers/fakes.ts';

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
  markDraining: () => void;
  db: FakeDatabaseStore;
  coord: FakeCoordinationStore;
  temporal: FakeTemporalOrchestrator;
  objectStore: FakeWorkspaceObjectStore;
}

const activeServers: RunningServer[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
});

async function startTestServer(
  overrides: Partial<CreateAppOptions> = {},
): Promise<RunningServer> {
  const db = new FakeDatabaseStore();
  const coord = new FakeCoordinationStore();
  const temporal = new FakeTemporalOrchestrator();
  const objectStore = new FakeWorkspaceObjectStore();
  const config = overrides.config ?? createTestConfig();

  const created = createApp({
    config,
    db,
    coord,
    temporal,
    objectStore,
    getBackendInfoFn: () => ({ backend: 'wasm', nativeAvailable: false }) as never,
    ...overrides,
  });

  const server = http.createServer(created.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const running: RunningServer = {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    markDraining: created.markDraining,
    db,
    coord,
    temporal,
    objectStore,
  };
  activeServers.push(running);
  return running;
}

describe('Layered API: Health, Readiness, and /runtime-config.js', () => {
  it('serves /runtime-config.js with no-store and public allowlist only', async () => {
    const srv = await startTestServer();
    const res = await fetch(`${srv.baseUrl}/runtime-config.js`);
    assert.equal(res.status, 200);
    assert.ok((res.headers.get('cache-control') ?? '').includes('no-store'));
    const body = await res.text();
    assert.ok(body.includes('window.__DISPATCH_RUNTIME_CONFIG__'));
    assert.ok(body.includes('"authMode":"local_owner"'));
    assert.equal(body.includes('test-mcp-master-key'), false);
    assert.equal(body.includes('test-session-secret'), false);
  });

  it('serves /api/health with security headers and /api/ready reflecting backing services and drain state', async () => {
    const srv = await startTestServer();
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    assert.ok(health.headers.get('x-request-id'));
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(health.headers.get('permissions-policy'));

    const readyOk = await fetch(`${srv.baseUrl}/api/ready`);
    assert.equal(readyOk.status, 200);
    const readyJson = (await readyOk.json()) as { ok: boolean; checks: Record<string, boolean> };
    assert.equal(readyJson.ok, true);
    assert.deepEqual(readyJson.checks, {
      database: true,
      coordination: true,
      temporal: true,
      objectStorage: true,
    });

    srv.temporal.healthy = false;
    const readyDegraded = await fetch(`${srv.baseUrl}/api/ready`);
    assert.equal(readyDegraded.status, 503);
    srv.temporal.healthy = true;

    srv.markDraining();
    const readyDraining = await fetch(`${srv.baseUrl}/api/ready`);
    assert.equal(readyDraining.status, 503);
  });
});

describe('Layered API: Local Authentication & Origin CSRF', () => {
  it('auto-authenticates local_owner mode and enforces Origin CSRF on mutations', async () => {
    const srv = await startTestServer({
      config: createTestConfig({ authMode: 'local_owner', appUrl: 'http://localhost:3000' }),
    });

    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`);
    assert.equal(meRes.status, 200);
    const me = (await meRes.json()) as { authenticated: boolean; user: { uid: string } };
    assert.equal(me.authenticated, true);
    assert.equal(me.user.uid, 'local-owner');

    const badOrigin = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ title: 'Blocked task' }),
    });
    assert.equal(badOrigin.status, 403);
    const badJson = (await badOrigin.json()) as { code: string };
    assert.equal(badJson.code, 'FORBIDDEN_ORIGIN');
  });

  it('supports register, duplicate 409, signed cookie session, logout, and login in local_password mode', async () => {
    const srv = await startTestServer({
      config: createTestConfig({ authMode: 'local_password', appUrl: 'http://localhost:3000' }),
    });

    const unauth = await fetch(`${srv.baseUrl}/api/board`);
    assert.equal(unauth.status, 401);

    const reg = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({
        email: 'alice@local.test',
        displayName: 'Alice',
        password: 'strong-password-123',
      }),
    });
    assert.equal(reg.status, 201);
    const setCookie = reg.headers.get('set-cookie') ?? '';
    assert.ok(setCookie.includes('dispatch_session='));
    assert.ok(setCookie.toLowerCase().includes('httponly'));
    const cookieHeader = setCookie.split(';')[0];

    const dup = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({
        email: 'alice@local.test',
        displayName: 'Alice',
        password: 'strong-password-123',
      }),
    });
    assert.equal(dup.status, 409);

    const board = await fetch(`${srv.baseUrl}/api/board`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(board.status, 200);

    const logout = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, Origin: 'http://localhost:3000' },
    });
    assert.equal(logout.status, 200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/board`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(afterLogout.status, 401);

    const login = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ email: 'alice@local.test', password: 'strong-password-123' }),
    });
    assert.equal(login.status, 200);
    const freshCookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const okAgain = await fetch(`${srv.baseUrl}/api/board`, {
      headers: { Cookie: freshCookie },
    });
    assert.equal(okAgain.status, 200);
  });
});

describe('Layered API: Board CRUD, S3 Workspace Files, and Cleanup', () => {
  it('creates, updates, logs, seeds, and deletes tasks with Postgres + S3 cleanup', async () => {
    const srv = await startTestServer();
    const originHeaders = {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    };

    const seed1 = await fetch(`${srv.baseUrl}/api/board/seed`, {
      method: 'POST',
      headers: originHeaders,
    });
    assert.equal(seed1.status, 200);
    const snap1 = (await seed1.json()) as { tasks: Array<{ id: string }> };
    assert.equal(snap1.tasks.length, 3);

    const seed2 = await fetch(`${srv.baseUrl}/api/board/seed`, {
      method: 'POST',
      headers: originHeaders,
    });
    const snap2 = (await seed2.json()) as { tasks: Array<{ id: string }> };
    assert.equal(snap2.tasks.length, 3);

    const createdRes = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({ title: 'Write local benchmarks', priority: 'high' }),
    });
    assert.equal(createdRes.status, 201);
    const { task } = (await createdRes.json()) as { task: { id: string; code: string } };
    assert.equal(task.code, 'D-04');

    const patchRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}`, {
      method: 'PATCH',
      headers: originHeaders,
      body: JSON.stringify({ column: 'in_progress', assigneeId: 'devon' }),
    });
    assert.equal(patchRes.status, 200);

    const logRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}/logs`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({
        actorId: 'devon',
        kind: 'status',
        title: 'Started',
        detail: 'Running inside unkernel VM',
      }),
    });
    assert.equal(logRes.status, 201);

    const logsList = await fetch(`${srv.baseUrl}/api/tasks/${task.id}/logs`);
    const logsJson = (await logsList.json()) as { logs: Array<{ title: string }> };
    assert.equal(logsJson.logs[0].title, 'Started');

    await srv.objectStore.writeFile('local-owner', task.id, 'report.md', '# Local Report');
    const filesRes = await fetch(`${srv.baseUrl}/api/workspace/${task.id}/files`);
    assert.equal(filesRes.status, 200);
    const filesJson = (await filesRes.json()) as { files: Array<{ path: string }> };
    assert.deepEqual(
      filesJson.files.map((f) => f.path),
      ['report.md'],
    );

    const previewRes = await fetch(
      `${srv.baseUrl}/api/workspace/${task.id}/file?path=report.md`,
    );
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()) as { content: string };
    assert.equal(previewJson.content, '# Local Report');

    const traversalRes = await fetch(
      `${srv.baseUrl}/api/workspace/${task.id}/file?path=../../etc/passwd`,
    );
    assert.equal(traversalRes.status, 400);

    const downloadRes = await fetch(
      `${srv.baseUrl}/api/workspace/${task.id}/download?path=report.md`,
    );
    assert.equal(downloadRes.status, 200);
    assert.equal(await downloadRes.text(), '# Local Report');

    const delRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}`, {
      method: 'DELETE',
      headers: { Origin: 'http://localhost:3000' },
    });
    assert.equal(delRes.status, 200);
    const afterFiles = await srv.objectStore.listFiles('local-owner', task.id);
    assert.equal(afterFiles.fileCount, 0);
  });
});

describe('Layered API: Temporal Agent Runs, Last-Event-ID Reconnect, Steering, and Approvals', () => {
  it('starts Temporal workflow, streams SSE with X-Run-Id, replays missed events via Last-Event-ID, steers, and signals approvals', async () => {
    const srv = await startTestServer();

    srv.temporal.onStartHook = async (input) => {
      setTimeout(() => {
        void srv.coord
          .appendRunEvent(input.runId, { type: 'status', message: 'Hydrating unkernel VM' })
          .then(() =>
            srv.coord.appendRunEvent(input.runId, {
              type: 'done',
              deliverable: 'All local tests green',
            }),
          );
      }, 20);
    };

    const runRes = await fetch(`${srv.baseUrl}/api/agent/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: { id: 'task_temporal_1', code: 'D-01', title: 'Run workflow' },
        actorId: 'devon',
      }),
    });
    assert.equal(runRes.status, 200);
    const runId = runRes.headers.get('x-run-id');
    assert.ok(runId && /^run_/.test(runId));
    const sseText = await runRes.text();
    assert.ok(sseText.includes('id: 1'));
    assert.ok(sseText.includes('Hydrating unkernel VM'));
    assert.ok(sseText.includes('id: 2'));
    assert.ok(sseText.includes('All local tests green'));

    const reconnectRes = await fetch(`${srv.baseUrl}/api/agent/stream/${runId}`, {
      headers: { 'Last-Event-ID': '1' },
    });
    assert.equal(reconnectRes.status, 200);
    const replayText = await reconnectRes.text();
    assert.equal(replayText.includes('Hydrating unkernel VM'), false);
    assert.ok(replayText.includes('id: 2'));
    assert.ok(replayText.includes('All local tests green'));

    const adminStatusRes = await fetch(`${srv.baseUrl}/api/admin/status`);
    assert.equal(adminStatusRes.status, 200);
    const adminStatus = (await adminStatusRes.json()) as {
      activeWorkerCount: number;
      activeWorkerTaskIds: string[];
    };
    assert.equal(adminStatus.activeWorkerCount, 1);
    assert.deepEqual(adminStatus.activeWorkerTaskIds, ['task_temporal_1']);

    const dupRun = await fetch(`${srv.baseUrl}/api/agent/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: { id: 'task_temporal_1', code: 'D-01', title: 'Run workflow' },
        actorId: 'devon',
      }),
    });
    assert.equal(dupRun.status, 409);

    const steerRes = await fetch(`${srv.baseUrl}/api/agent/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: 'task_temporal_1', guidance: 'Focus on latency p99' }),
    });
    assert.equal(steerRes.status, 200);
    const expectedWfId = buildTaskWorkflowId('local-owner', 'task_temporal_1');
    assert.deepEqual(srv.temporal.steerSignals, [
      { workflowId: expectedWfId, guidance: 'Focus on latency p99' },
    ]);
    assert.deepEqual(await srv.coord.popSteers(runId), ['Focus on latency p99']);

    await registerPendingApproval(srv.coord, {
      approvalId: 'apr_wf_1',
      ownerId: 'local-owner',
      workflowId: expectedWfId,
      taskId: 'task_temporal_1',
      connectorId: 'conn-1',
      toolName: 'create_pr',
      riskClass: 'write',
      args: { title: 'Ship MVP' },
    });
    const aprRes = await fetch(`${srv.baseUrl}/api/mcp/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId: 'apr_wf_1', action: 'approve_once' }),
    });
    assert.equal(aprRes.status, 200);
    assert.deepEqual(srv.temporal.approvalSignals, [
      {
        workflowId: expectedWfId,
        payload: { approvalId: 'apr_wf_1', action: 'approve_once', reason: undefined },
      },
    ]);

    const missingApr = await fetch(`${srv.baseUrl}/api/mcp/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId: 'apr_missing', action: 'deny' }),
    });
    assert.equal(missingApr.status, 404);
  });
});

describe('Layered API: MCP Routes, Zod Validation, and Error Envelopes', () => {
  it('stores write-only credentials, blocks SSRF on discover, serves CIMD, and validates JSON', async () => {
    const srv = await startTestServer();
    const originHeaders = {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    };

    const saveRes = await fetch(`${srv.baseUrl}/api/mcp/credentials`, {
      method: 'POST',
      headers: originHeaders,
      body: JSON.stringify({
        connectorId: 'conn_lin',
        authType: 'bearer',
        bearerToken: 'lin_api_secret_token_9876',
      }),
    });
    assert.equal(saveRes.status, 200);

    const statusRes = await fetch(`${srv.baseUrl}/api/mcp/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectors: [{ id: 'conn_lin', authType: 'bearer' }] }),
    });
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.text();
    assert.ok(statusBody.includes('…9876'));
    assert.equal(statusBody.includes('lin_api_secret_token_9876'), false);

    const ssrfRes = await fetch(`${srv.baseUrl}/api/mcp/discover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connector: {
          id: 'conn_bad',
          name: 'Local',
          url: 'http://127.0.0.1:9999/mcp',
          authType: 'none',
        },
      }),
    });
    assert.equal(ssrfRes.status, 400);

    const cimdRes = await fetch(`${srv.baseUrl}/oauth/mcp-client-metadata.json`);
    assert.equal(cimdRes.status, 200);
    const cimd = (await cimdRes.json()) as { client_name: string };
    assert.equal(cimd.client_name, 'Dispatch');

    const badJson = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: originHeaders,
      body: '{not-valid-json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = (await badJson.json()) as { code: string };
    assert.equal(badJsonBody.code, 'INVALID_JSON');
  });
});

// Live backing-store integration tests (executed in CI against Postgres + Redis containers)
describe('Live Backing-Store Integration (RUN_INTEGRATION_TESTS=1)', () => {
  it(
    'runs Drizzle advisory-locked migrations, CRUD, bytea checkpoints, and Redis coordination',
    { skip: process.env.RUN_INTEGRATION_TESTS !== '1' },
    async () => {
      const config = loadServerConfig(process.env);
      assert.ok(config.databaseUrl, 'DATABASE_URL must be set for live integration tests');

      const db = createDrizzleDatabase(config.databaseUrl);
      const coord = createCoordinationStore(config);
      assert.ok(coord, 'REDIS_URL must be set for live integration tests');

      try {
        await db.migrate();
        assert.equal(await db.ping(), true);
        assert.equal(await coord.ping(), true);

        const owner = await db.ensureLocalOwner({
          id: 'ci-integration-owner',
          email: 'ci-integration@dispatch.local',
          displayName: 'CI Owner',
        });

        const task = await db.createTask(owner.id, {
          code: 'D-99',
          title: 'CI Live Postgres Task',
          description: 'Round-trip verification',
          column: 'backlog',
          priority: 'high',
          assigneeId: 'devon',
          liveStatus: '',
          deliverable: '',
          chiefNotes: '',
          revisionCount: 0,
          order: 1,
        });
        assert.equal((await db.getTask(owner.id, task.id))?.title, 'CI Live Postgres Task');

        const checkpointPayload = new Uint8Array([1, 2, 3, 255, 0, 42]);
        await db.saveCheckpoint(owner.id, `task:${task.id}`, checkpointPayload);
        const loaded = await db.getCheckpoint(owner.id, `task:${task.id}`);
        assert.ok(loaded);
        assert.deepEqual(Array.from(loaded.bytes), Array.from(checkpointPayload));

        await coord.setEx('ci:integration:getdel', 30, 'once');
        assert.equal(await coord.getDel('ci:integration:getdel'), 'once');
        assert.equal(await coord.getDel('ci:integration:getdel'), null);

        await db.deleteCheckpoint(owner.id, `task:${task.id}`);
        await db.deleteTask(owner.id, task.id);
      } finally {
        await coord.close();
        await db.close();
      }
    },
  );
});
