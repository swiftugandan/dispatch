import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { createApp, type CreateAppOptions } from '@dispatch/api';
import { createDrizzleDatabase } from '@dispatch/db';
import { createCoordinationStore, loadServerConfig } from '@dispatch/platform';
import { FakeCodeHost, ProjectService, buildTaskWorkflowId, registerPendingApproval } from '@dispatch/runtime';
import {
  FakeCoordinationStore,
  FakeDatabaseStore,
  FakeTemporalOrchestrator,
  createTestConfig,
} from '../helpers/fakes.ts';

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
  markDraining: () => void;
  db: FakeDatabaseStore;
  coord: FakeCoordinationStore;
  temporal: FakeTemporalOrchestrator;
  host: FakeCodeHost;
}

const activeServers: RunningServer[] = [];
const WEBHOOK_SECRET = 'test-webhook-secret';
const json = { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' };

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
  const host = new FakeCodeHost();
  const config = overrides.config ?? createTestConfig({ webhookSecret: WEBHOOK_SECRET });

  const created = createApp({
    config,
    db,
    coord,
    temporal,
    projects: new ProjectService(db, host, config),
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
    host,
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
      codeHost: true,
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

describe('Layered API: board CRUD', () => {
  it('creates, updates, logs, seeds, and deletes tasks', async () => {
    const srv = await startTestServer();

    const seed1 = await fetch(`${srv.baseUrl}/api/board/seed`, { method: 'POST', headers: json });
    assert.equal(seed1.status, 200);
    assert.equal(((await seed1.json()) as { tasks: unknown[] }).tasks.length, 3);
    const seed2 = await fetch(`${srv.baseUrl}/api/board/seed`, { method: 'POST', headers: json });
    assert.equal(((await seed2.json()) as { tasks: unknown[] }).tasks.length, 3, 'seeding twice adds nothing');

    const createdRes = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ title: 'Write local benchmarks', priority: 'high' }),
    });
    assert.equal(createdRes.status, 201);
    const { task } = (await createdRes.json()) as { task: { id: string; code: string } };
    assert.equal(task.code, 'D-04');

    const patchRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}`, {
      method: 'PATCH',
      headers: json,
      body: JSON.stringify({ column: 'in_progress', assigneeId: 'devon' }),
    });
    assert.equal(patchRes.status, 200);

    const logRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}/logs`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ actorId: 'devon', kind: 'status', title: 'Started', detail: 'Running' }),
    });
    assert.equal(logRes.status, 201);
    const logsJson = (await (await fetch(`${srv.baseUrl}/api/tasks/${task.id}/logs`)).json()) as {
      logs: Array<{ title: string }>;
    };
    assert.equal(logsJson.logs[0]!.title, 'Started');

    // A task with no work on the code host is deleted at once.
    const delRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}`, { method: 'DELETE', headers: json });
    assert.equal(delRes.status, 200);
    assert.equal(await srv.db.getTask('local-owner', task.id), null);
    assert.equal(srv.temporal.signals.length, 0);
  });

  it('hands deletion of a task with a pull request to its workflow', async () => {
    const srv = await startTestServer();
    const created = await fetch(`${srv.baseUrl}/api/tasks`, { method: 'POST', headers: json, body: JSON.stringify({ title: 'Chapter one' }) });
    const { task } = (await created.json()) as { task: { id: string } };
    await srv.db.updateTaskGit('local-owner', task.id, { branch: 'dispatch/d-01', prNumber: 3, landState: 'ready' });

    const delRes = await fetch(`${srv.baseUrl}/api/tasks/${task.id}`, { method: 'DELETE', headers: json });
    assert.equal(delRes.status, 202);
    assert.deepEqual(
      srv.temporal.signals.map((s) => [s.taskId, s.signal]),
      [[task.id, 'discardSignal']],
    );
    assert.ok(await srv.db.getTask('local-owner', task.id), 'the workflow removes the row once the branch is gone');
  });

  it('asks a person about a task whose unfinished dependency was deleted', async () => {
    const srv = await startTestServer();
    const base = await srv.db.createTask('local-owner', {
      code: '', title: 'Spec', description: '', column: 'assigned', priority: 'medium', assigneeId: 'marcus',
      liveStatus: '', deliverable: '', chiefNotes: '', revisionCount: 0, order: 1,
    });
    const waiting = await srv.db.createTask('local-owner', {
      code: '', title: 'Build', description: '', column: 'assigned', priority: 'medium', assigneeId: 'devon',
      liveStatus: `Starts when ${base.code} is done`, deliverable: '', chiefNotes: '', revisionCount: 0, order: 2,
      dependsOnTaskId: base.id,
    });

    const delRes = await fetch(`${srv.baseUrl}/api/tasks/${base.id}`, { method: 'DELETE', headers: json });
    assert.equal(delRes.status, 200);
    const after = await srv.db.getTask('local-owner', waiting.id);
    assert.equal(after?.landState, 'needs_person', 'it would otherwise wait for a task that no longer exists');
    assert.match(after?.needsPersonReason ?? '', new RegExp(`${base.code} was deleted`));
  });
});

describe('Layered API: projects, reviews and code host webhooks', () => {
  it('creates the default project on the code host and lets the owner add and configure projects', async () => {
    const srv = await startTestServer();

    const listed = (await (await fetch(`${srv.baseUrl}/api/projects`)).json()) as {
      projects: Array<{ id: string; name: string; isDefault: boolean; landMode: string; repoUrl: string }>;
    };
    assert.equal(listed.projects.length, 1);
    const [defaultProject] = listed.projects;
    assert.equal(defaultProject!.isDefault, true);
    assert.equal(defaultProject!.landMode, 'on_ready');

    const createRes = await fetch(`${srv.baseUrl}/api/projects`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ name: 'Field notes', kind: 'research' }),
    });
    assert.equal(createRes.status, 201);
    const { project } = (await createRes.json()) as { project: { id: string; kind: string; requiredChecks: string[] } };
    assert.equal(project.kind, 'research');
    assert.deepEqual(project.requiredChecks, []);

    const patchRes = await fetch(`${srv.baseUrl}/api/projects/${project.id}`, {
      method: 'PATCH',
      headers: json,
      body: JSON.stringify({ landMode: 'on_approval', requiredChecks: ['ci/test'] }),
    });
    assert.equal(patchRes.status, 200);
    const patched = ((await patchRes.json()) as { project: { landMode: string; requiredChecks: string[] } }).project;
    assert.equal(patched.landMode, 'on_approval');
    assert.deepEqual(patched.requiredChecks, ['ci/test']);
    const repo = (await srv.db.getProject('local-owner', project.id))!.repo;
    assert.deepEqual(
      (await srv.host.getProtection(repo))?.contexts,
      ['dispatch/review', 'ci/test'],
      'Elena\'s review stays required alongside the project checks',
    );

    const tree = (await (await fetch(`${srv.baseUrl}/api/projects/${project.id}/tree`)).json()) as {
      entries: Array<{ path: string }>;
    };
    assert.ok(tree.entries.some((e) => e.path === 'README.md'), 'a new project starts with a README');

    const traversal = await fetch(`${srv.baseUrl}/api/projects/${project.id}/file?path=../../etc/passwd`);
    assert.equal(traversal.status, 400);

    const board = (await (await fetch(`${srv.baseUrl}/api/board`)).json()) as { projects: unknown[] };
    assert.equal(board.projects.length, 2);
  });

  it('sends a person review to the task workflow, with a revision going back to the assignee', async () => {
    const srv = await startTestServer();
    const created = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ title: 'Chapter two', assigneeId: 'sora' }),
    });
    const { task } = (await created.json()) as { task: { id: string } };

    const res = await fetch(`${srv.baseUrl}/api/tasks/${task.id}/review`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ verdict: 'revise', notes: 'Shorter opening' }),
    });
    assert.equal(res.status, 202);
    assert.deepEqual(srv.temporal.signals.at(-1)?.payload, {
      verdict: 'revise',
      by: 'person',
      notes: 'Shorter opening',
      redispatch: true,
      assigneeId: 'sora',
    });
  });

  it('accepts only signed webhooks and routes each event to the task it concerns', async () => {
    const srv = await startTestServer();
    const listed = (await (await fetch(`${srv.baseUrl}/api/projects`)).json()) as { projects: Array<{ id: string }> };
    const project = await srv.db.getProject('local-owner', listed.projects[0]!.id);
    assert.ok(project);
    const created = await fetch(`${srv.baseUrl}/api/tasks`, { method: 'POST', headers: json, body: JSON.stringify({ title: 'Index' }) });
    const { task } = (await created.json()) as { task: { id: string } };
    await srv.db.updateTaskGit('local-owner', task.id, {
      projectId: project.id,
      branch: 'dispatch/d-01',
      prNumber: 4,
      landState: 'ready',
      touchedPaths: ['index.md'],
    });
    srv.temporal.running.add(`local-owner:${task.id}`);

    const send = (body: unknown, secret = WEBHOOK_SECRET) => {
      const raw = JSON.stringify(body);
      return fetch(`${srv.baseUrl}/api/hooks/code-host`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forgejo-Signature': crypto.createHmac('sha256', secret).update(raw).digest('hex'),
        },
        body: raw,
      });
    };
    const hostEvents = () => srv.temporal.signals.filter((s) => s.signal === 'hostEventSignal').map((s) => s.taskId);

    const forged = await send({ repository: { full_name: project.repo }, ref: 'refs/heads/dispatch/d-01' }, 'wrong');
    assert.equal(forged.status, 401);
    assert.deepEqual(hostEvents(), []);

    assert.equal((await send({ repository: { full_name: project.repo }, pull_request: { number: 4, head: { ref: 'dispatch/d-01' } } })).status, 204);
    assert.deepEqual(hostEvents(), [task.id]);

    // A push to the default branch can affect every open change in the project.
    assert.equal((await send({ repository: { full_name: project.repo }, ref: `refs/heads/${project.defaultBranch}` })).status, 204);
    assert.deepEqual(hostEvents(), [task.id, task.id]);

    // Events for repositories Dispatch does not manage are acknowledged and ignored.
    assert.equal((await send({ repository: { full_name: 'someone/else' }, ref: 'refs/heads/main' })).status, 204);
    assert.equal(hostEvents().length, 2);
  });
});

describe('Layered API: specialist runs, reconnects, steering, and approvals', () => {
  it('signals the task workflow, streams the turn, replays missed events, steers, and relays approvals', async () => {
    const srv = await startTestServer();
    const created = await fetch(`${srv.baseUrl}/api/tasks`, { method: 'POST', headers: json, body: JSON.stringify({ title: 'Run workflow' }) });
    const { task } = (await created.json()) as { task: { id: string } };

    // Play the worker's part: mark the turn active and write its events.
    srv.temporal.onSignal = ({ signal, payload }) => {
      if (signal !== 'runTurnSignal') return;
      const { runId, actorId } = payload as { runId: string; actorId: string };
      void srv.coord.setEx(`dispatch:active:local-owner:${task.id}`, 60, JSON.stringify({ runId, actorId }));
      setTimeout(() => {
        void srv.coord
          .appendRunEvent(runId, { type: 'status', message: 'Opening the project checkout' })
          .then(() => srv.coord.appendRunEvent(runId, { type: 'done', deliverable: 'All local tests green' }))
          .then(() => srv.coord.appendRunEvent(runId, { type: 'run_finished' }));
      }, 20);
    };

    const runRes = await fetch(`${srv.baseUrl}/api/agent/run`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ taskId: task.id, actorId: 'devon' }),
    });
    assert.equal(runRes.status, 200);
    const runId = runRes.headers.get('x-run-id');
    assert.ok(runId && /^run_/.test(runId));
    const sseText = await runRes.text();
    assert.ok(sseText.includes('id: 1'));
    assert.ok(sseText.includes('Opening the project checkout'));
    assert.ok(sseText.includes('All local tests green'));
    assert.deepEqual(srv.temporal.signals[0]!.payload, { runId, actorId: 'devon', reason: { kind: 'assignment' } });

    const replay = await (await fetch(`${srv.baseUrl}/api/agent/stream/${runId}`, { headers: { 'Last-Event-ID': '1' } })).text();
    assert.equal(replay.includes('Opening the project checkout'), false);
    assert.ok(replay.includes('All local tests green'));

    const adminStatus = (await (await fetch(`${srv.baseUrl}/api/admin/status`)).json()) as {
      activeWorkerTaskIds: string[];
      codeHost: string | null;
    };
    assert.deepEqual(adminStatus.activeWorkerTaskIds, [task.id]);
    assert.equal(adminStatus.codeHost, 'forgejo');

    const dupRun = await fetch(`${srv.baseUrl}/api/agent/run`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ taskId: task.id, actorId: 'devon' }),
    });
    assert.equal(dupRun.status, 409);

    const steerRes = await fetch(`${srv.baseUrl}/api/agent/steer`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ taskId: task.id, guidance: 'Focus on latency p99' }),
    });
    assert.equal(steerRes.status, 200);
    assert.deepEqual(await srv.coord.popSteers(runId), ['Focus on latency p99']);

    await registerPendingApproval(srv.coord, {
      approvalId: 'apr_wf_1',
      ownerId: 'local-owner',
      workflowId: buildTaskWorkflowId('local-owner', task.id),
      taskId: task.id,
      connectorId: 'conn-1',
      toolName: 'create_pr',
      riskClass: 'write',
      args: { title: 'Ship MVP' },
    });
    const aprRes = await fetch(`${srv.baseUrl}/api/mcp/approval`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ approvalId: 'apr_wf_1', action: 'approve_once' }),
    });
    assert.equal(aprRes.status, 200);
    const approval = srv.temporal.signals.find((s) => s.signal === 'approvalSignal');
    assert.deepEqual(approval?.payload, { approvalId: 'apr_wf_1', action: 'approve_once', reason: undefined });

    const missingApr = await fetch(`${srv.baseUrl}/api/mcp/approval`, {
      method: 'POST',
      headers: json,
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
