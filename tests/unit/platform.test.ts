import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AuthService,
  BoardService,
  ChiefChatService,
  ProjectApiService,
  hashPassword,
  signSessionId,
  verifyPassword,
  verifySignedSessionCookie,
} from '@dispatch/api';
import {
  AppError,
  countWords,
  formatBytes,
  formatTokenCount,
  generateNextTaskCode,
} from '@dispatch/contracts';
import { getTableName } from 'drizzle-orm';
import { bytea, schema } from '@dispatch/db';
import {
  assertSafePublicUrlSync,
  buildPublicRuntimeConfig,
  extractTraceContext,
  initTelemetry,
  injectTraceContext,
  isBlockedIpAddress,
  llmLatencySeconds,
  loadServerConfig,
  readResponseTextCapped,
  renderRuntimeConfigScript,
  startHttpRequestSpan,
  startInternalMetricsServer,
  withSpan,
} from '@dispatch/platform';
import { NodeSandboxExecutor } from '@dispatch/runtime';
import { parseSseEventBlock, parseSseEventFrame } from '../../apps/web/src/lib/sse.ts';
import {
  FakeCoordinationStore,
  FakeDatabaseStore,
  FakeTemporalOrchestrator,
  createTestConfig,
} from '../helpers/fakes.ts';

describe('@dispatch/platform urlSafety', () => {
  it('detects private IPv4, IPv6, and IPv4-mapped IPv6 addresses', () => {
    assert.equal(isBlockedIpAddress('127.0.0.1'), true);
    assert.equal(isBlockedIpAddress('10.20.30.40'), true);
    assert.equal(isBlockedIpAddress('169.254.169.254'), true);
    assert.equal(isBlockedIpAddress('192.168.1.5'), true);
    assert.equal(isBlockedIpAddress('::1'), true);
    assert.equal(isBlockedIpAddress('fe80::1'), true);
    assert.equal(isBlockedIpAddress('::ffff:127.0.0.1'), true);
    assert.equal(isBlockedIpAddress('::ffff:169.254.169.254'), true);

    assert.equal(isBlockedIpAddress('8.8.8.8'), false);
    assert.equal(isBlockedIpAddress('1.1.1.1'), false);
    assert.equal(isBlockedIpAddress('2606:4700:4700::1111'), false);
  });

  it('rejects private URLs by default and allows them only with allowLocalUrls: true', () => {
    assert.throws(() => assertSafePublicUrlSync('http://localhost:8080/mcp'));
    assert.throws(() => assertSafePublicUrlSync('http://127.0.0.1:8080/mcp'));
    assert.throws(() => assertSafePublicUrlSync('http://169.254.169.254/latest/meta-data'));
    assert.throws(() => assertSafePublicUrlSync('https://mcp.internal/api'));
    assert.throws(() => assertSafePublicUrlSync('https://user:pass@example.com/mcp'));
    assert.throws(() => assertSafePublicUrlSync('ftp://example.com/file'));

    const ok = assertSafePublicUrlSync('https://example.com/mcp');
    assert.equal(ok.hostname, 'example.com');

    const localOk = assertSafePublicUrlSync('http://localhost:8787/mcp', { allowLocalUrls: true });
    assert.equal(localOk.hostname, 'localhost');
    assert.throws(() =>
      assertSafePublicUrlSync('ftp://localhost:8787/mcp', { allowLocalUrls: true }),
    );
  });

  it('caps response text reading at maxBytes', async () => {
    const big = 'A'.repeat(200);
    const res = new Response(big);
    const text = await readResponseTextCapped(res, 50);
    assert.ok(Buffer.byteLength(text, 'utf8') <= 50);
    assert.equal(text.length, 50);
  });
});

describe('@dispatch/api localAuth & layered BoardService', () => {
  it('hashes and verifies passwords with unique random salts', () => {
    const hashA = hashPassword('correct-horse-battery-staple');
    const hashB = hashPassword('correct-horse-battery-staple');
    assert.notEqual(hashA, hashB);
    assert.equal(hashA.startsWith('scrypt$'), true);

    assert.equal(verifyPassword('correct-horse-battery-staple', hashA), true);
    assert.equal(verifyPassword('wrong-password', hashA), false);
    assert.equal(verifyPassword('correct-horse-battery-staple', 'invalid-hash'), false);
  });

  it('signs and verifies session cookies while rejecting tampered values', () => {
    const secret = 'super-secret-hmac-key-for-sessions-32-chars';
    const signed = signSessionId('sess_abc123', secret);
    assert.equal(verifySignedSessionCookie(signed, secret), 'sess_abc123');
    assert.equal(verifySignedSessionCookie(`${signed}x`, secret), null);
    assert.equal(verifySignedSessionCookie('sess_other.' + signed.split('.')[1], secret), null);
    assert.equal(verifySignedSessionCookie(signed, 'different-secret-key'), null);
    assert.equal(verifySignedSessionCookie(undefined, secret), null);
  });

  it('orchestrates task creation, board events, and typed NOT_FOUND errors via BoardService', async () => {
    const db = new FakeDatabaseStore();
    const coord = new FakeCoordinationStore();
    const config = createTestConfig();
    const projectService = new ProjectApiService({ config, db, projects: null, temporal: null });
    const svc = new BoardService({ config, db, coord, projectService, temporal: null });

    const created = await svc.createTask('owner-1', {
      title: 'Audit telemetry',
      description: 'Verify OTel spans and Prometheus metrics',
      column: 'backlog',
      priority: 'high',
      assigneeId: 'none',
      liveStatus: '',
      deliverable: '',
      chiefNotes: '',
      revisionCount: 0,
      order: 1,
    });
    assert.equal(created.code, 'D-01');
    assert.equal(coord.publishedBoardEvents.length, 1);
    assert.equal(coord.publishedBoardEvents[0].type, 'task_created');

    await assert.rejects(
      () => svc.updateTask('owner-1', 'task_missing', { title: 'Nope' }),
      (err: unknown) => err instanceof AppError && err.status === 404,
    );
  });

  it('registers users atomically via AuthService.register', async () => {
    const db = new FakeDatabaseStore();
    const cfg = createTestConfig({ authMode: 'local_password' });
    const authSvc = new AuthService({ config: cfg, db });

    const reg = await authSvc.register({
      email: 'operator@local.test',
      password: 'strong-passphrase-123',
      displayName: 'Operator',
    });
    assert.equal(reg.user.email, 'operator@local.test');
    assert.ok(reg.signedCookie.includes('.'));

    const sessionId = verifySignedSessionCookie(reg.signedCookie, cfg.sessionSecret);
    assert.ok(sessionId);
    const storedSession = await db.getSession(sessionId);
    assert.equal(storedSession?.userId, reg.user.uid);
  });

  it('records the owner message and hands Elena the turn through her workflow', async () => {
    const db = new FakeDatabaseStore();
    const coord = new FakeCoordinationStore();
    const temporal = new FakeTemporalOrchestrator();
    const chief = new ChiefChatService({ db, coord, temporal });

    const { turnId } = await chief.sendMessage('owner-1', 'Draft chapter one');
    assert.equal(temporal.chiefInputs.length, 1);
    assert.deepEqual(temporal.chiefInputs[0]!.input, { kind: 'human', turnId, message: 'Draft chapter one' });
    const messages = await db.listMessages('owner-1');
    assert.equal(messages.at(-1)?.content, 'Draft chapter one');

    await assert.rejects(
      () => new ChiefChatService({ db, coord, temporal: null }).sendMessage('owner-1', 'x'),
      (err: unknown) => err instanceof AppError && err.status === 503,
    );
  });
});

describe('@dispatch/platform config, telemetry & isolated Prometheus /metrics server', () => {
  it('exports only safe public keys and escapes XSS script breakouts', () => {
    const cfg = loadServerConfig({
      AUTH_MODE: 'local_password',
      LLM_PROVIDER: 'local_openai',
      OFFLINE_MODE: 'true',
      SANDBOX_RUNTIME: 'unkernel',
      DEFAULT_CHIEF_MODEL: 'qwen2.5</script><script>alert(1)</script>',
      DATABASE_URL: 'postgres://dispatch:SUPER_SECRET_DB_PASS@postgres:5432/dispatch',
      MCP_CREDENTIAL_KEY: 'SUPER_SECRET_VAULT_KEY_1234567890',
      SESSION_SECRET: 'SUPER_SECRET_SESSION_KEY_1234567890',
      GEMINI_API_KEY: 'AIza-SUPER-SECRET-KEY',
      OBJECT_STORAGE_SECRET_ACCESS_KEY: 'SUPER_SECRET_MINIO_KEY',
      METRICS_TOKEN: 'SUPER_SECRET_METRICS_TOKEN',
    });

    const pub = buildPublicRuntimeConfig(cfg);
    const script = renderRuntimeConfigScript(pub);

    assert.ok(script.includes('window.__DISPATCH_RUNTIME_CONFIG__'));
    assert.equal(script.includes('SUPER_SECRET_DB_PASS'), false);
    assert.equal(script.includes('SUPER_SECRET_VAULT_KEY'), false);
    assert.equal(script.includes('SUPER_SECRET_SESSION_KEY'), false);
    assert.equal(script.includes('AIza-SUPER-SECRET-KEY'), false);
    assert.equal(script.includes('SUPER_SECRET_MINIO_KEY'), false);
    assert.equal(script.includes('SUPER_SECRET_METRICS_TOKEN'), false);
    assert.equal(script.includes('</script>'), false);
    assert.ok(script.includes('\\u003c/script\\u003e'));
    assert.equal(cfg.trustProxy, false);
    assert.equal(loadServerConfig({ TRUST_PROXY: '1' }).trustProxy, 1);
    assert.equal(loadServerConfig({ TRUST_PROXY: 'true' }).trustProxy, true);
    assert.equal(loadServerConfig({ TRUST_PROXY: '0' }).trustProxy, false);
  });

  it('initializes no-op OTel telemetry when endpoint is unset, executes withSpan, and secures /metrics', async () => {
    const handle = initTelemetry({ otelServiceName: 'dispatch-test', otelExporterEndpoint: '' });
    assert.equal(handle.enabled, false);
    await handle.shutdown();

    const spanResult = await withSpan('test.span', { unit: true }, async () => 42);
    assert.equal(spanResult, 42);

    const extracted = extractTraceContext({
      traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    });
    assert.ok(extracted);
    let injectedCarrier: Record<string, string> | null = null;
    startHttpRequestSpan(
      'HTTP GET /api/board',
      { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
      { 'http.method': 'GET', 'http.target': '/api/board' },
      (finishSpan) => {
        injectedCarrier = injectTraceContext();
        finishSpan(200);
      },
    );
    assert.equal(typeof injectedCarrier, 'object');
    assert.ok(injectedCarrier !== null);

    llmLatencySeconds.observe(
      { provider: 'local_openai', model: 'qwen2.5-coder:7b', role: 'specialist', outcome: 'ok' },
      0.42,
    );

    const disabledMetrics = await startInternalMetricsServer({
      metricsPort: 0,
      metricsHost: '127.0.0.1',
      metricsToken: '',
    });
    assert.equal(disabledMetrics, null);

    // Pick a high ephemeral test port for isolated Prometheus scrape verification
    const testPort = 19090 + Math.floor(Math.random() * 500);
    const metricsSrv = await startInternalMetricsServer({
      metricsPort: testPort,
      metricsHost: '127.0.0.1',
      metricsToken: 'scrape-secret-123',
    });
    assert.ok(metricsSrv);
    try {
      const unauth = await fetch(`http://127.0.0.1:${testPort}/metrics`);
      assert.equal(unauth.status, 401);

      const notFound = await fetch(`http://127.0.0.1:${testPort}/other`, {
        headers: { Authorization: 'Bearer scrape-secret-123' },
      });
      assert.equal(notFound.status, 404);

      const ok = await fetch(`http://127.0.0.1:${testPort}/metrics`, {
        headers: { Authorization: 'Bearer scrape-secret-123' },
      });
      assert.equal(ok.status, 200);
      const body = await ok.text();
      assert.ok(body.includes('dispatch_http_request_duration_seconds'));
      assert.ok(body.includes('dispatch_llm_latency_seconds'));
    } finally {
      await metricsSrv.close();
    }
  });
});

describe('@dispatch/db Drizzle ORM schema & migrations', () => {
  it('defines every PostgreSQL table and creates each one in a journaled migration', () => {
    const tableNames = Object.values(schema).map((t) => getTableName(t)).sort();
    assert.deepEqual(tableNames, [
      'agent_overrides',
      'chief_messages',
      'libfx_checkpoints',
      'mcp_connectors',
      'projects',
      'server_vault',
      'sessions',
      'task_logs',
      'tasks',
      'users',
      'workspace_settings',
    ]);

    assert.equal(typeof bytea, 'function');

    const migrationsDir = path.resolve(process.cwd(), 'packages/db/migrations');
    const journal = JSON.parse(fs.readFileSync(path.join(migrationsDir, 'meta/_journal.json'), 'utf8')) as {
      entries: Array<{ tag: string }>;
    };
    const sqlText = journal.entries
      .map((e) => fs.readFileSync(path.join(migrationsDir, `${e.tag}.sql`), 'utf8'))
      .join('\n');
    for (const table of tableNames) {
      assert.ok(new RegExp(`CREATE TABLE (IF NOT EXISTS )?"${table}"`).test(sqlText), `no migration creates ${table}`);
    }
  });
});

describe('@dispatch/runtime NodeSandboxExecutor', () => {
  it('runs code in the checkout, keeps host secrets out, and refuses escapes', async (t) => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-node-sandbox-'));
    t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(workDir, 'seed.txt'), 'from the project');

    const session = await new NodeSandboxExecutor().openSession(workDir);
    try {
      assert.equal((await session.readFile('seed.txt')).content, 'from the project');

      await assert.rejects(() => session.writeFile('../escape.txt', 'nope'), /traversal/i);
      await assert.rejects(() => session.runCommand('sh', ['-c', 'id']), /allowlist/i);
      await assert.rejects(() => session.runCommand('node', ['--require', '/etc/passwd']), /not allowed/i);
      await assert.rejects(() => session.runCommand('ls', ['/etc']), /disallowed host path/i);

      const runRes = await session.runCode(
        'javascript',
        `import fs from 'fs';
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/result.json', JSON.stringify({ sum: 2 + 2, envLeak: Boolean(process.env.DATABASE_URL) }));
console.log('SANDBOX_OK');`,
        'calc.mjs',
      );
      assert.equal(runRes.exitCode, 0, runRes.stderr);
      assert.ok(runRes.stdout.includes('SANDBOX_OK'));
    } finally {
      await session.dispose();
    }

    const parsed = JSON.parse(fs.readFileSync(path.join(workDir, 'out/result.json'), 'utf8')) as {
      sum: number;
      envLeak: boolean;
    };
    assert.equal(parsed.sum, 4);
    assert.equal(parsed.envLeak, false);
    assert.equal(fs.existsSync(path.join(path.dirname(workDir), 'escape.txt')), false);
  });
});

describe('@dispatch/contracts format & web SSE parser', () => {
  it('generates next sequential task codes cleanly', () => {
    assert.equal(generateNextTaskCode([]), 'D-01');
    assert.equal(
      generateNextTaskCode([{ code: 'D-01' }, { code: 'D-09' }, { code: 'D-04' }]),
      'D-10',
    );
  });

  it('formats byte sizes, word counts, and token counts', () => {
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
    assert.equal(countWords('one two   three'), 3);
    assert.equal(formatTokenCount(1500), '1.5k');
  });

  it('parses SSE event blocks and frame IDs for Last-Event-ID reconnects', () => {
    assert.equal(
      parseSseEventBlock('data: {"type":"status","message":"hi"}'),
      '{"type":"status","message":"hi"}',
    );
    assert.equal(parseSseEventBlock(': keepalive'), null);
    assert.deepEqual(parseSseEventFrame('id: 42\ndata: {"type":"done","deliverable":"ready"}'), {
      id: '42',
      data: '{"type":"done","deliverable":"ready"}',
    });
  });
});
