import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertSafePublicUrlSync,
  isBlockedIpAddress,
  readResponseTextCapped,
} from '../server/urlSafety.ts';
import {
  hashPassword,
  signSessionId,
  verifyPassword,
  verifySignedSessionCookie,
} from '../server/localAuth.ts';
import {
  buildPublicRuntimeConfig,
  loadServerConfig,
  renderRuntimeConfigScript,
} from '../server/infra/config.ts';
import { NodeSandboxExecutor } from '../server/infra/sandboxExecutor.ts';
import { isTransientAgentError } from '../server/temporal/activities.ts';
import { parseSseEventBlock, parseSseEventFrame } from '../src/lib/sse.ts';
import {
  countWords,
  formatBytes,
  formatTokenCount,
  generateNextTaskCode,
} from '../src/shared/format.ts';
import { FakeWorkspaceObjectStore } from './fakes.ts';

describe('server/urlSafety', () => {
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

describe('server/localAuth', () => {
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
});

describe('server/infra/config runtime config allowlist', () => {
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
    });

    const pub = buildPublicRuntimeConfig(cfg);
    const script = renderRuntimeConfigScript(pub);

    assert.ok(script.includes('window.__DISPATCH_RUNTIME_CONFIG__'));
    assert.equal(script.includes('SUPER_SECRET_DB_PASS'), false);
    assert.equal(script.includes('SUPER_SECRET_VAULT_KEY'), false);
    assert.equal(script.includes('SUPER_SECRET_SESSION_KEY'), false);
    assert.equal(script.includes('AIza-SUPER-SECRET-KEY'), false);
    assert.equal(script.includes('SUPER_SECRET_MINIO_KEY'), false);
    assert.equal(script.includes('</script>'), false);
    assert.ok(script.includes('\\u003c/script\\u003e'));
    assert.equal(cfg.trustProxy, false);
    assert.equal(loadServerConfig({ TRUST_PROXY: '1' }).trustProxy, 1);
    assert.equal(loadServerConfig({ TRUST_PROXY: 'true' }).trustProxy, true);
    assert.equal(loadServerConfig({ TRUST_PROXY: '0' }).trustProxy, false);
  });

  it('classifies transient vs permanent Temporal activity failures accurately', () => {
    assert.equal(isTransientAgentError(new Error('ECONNRESET while calling Ollama')), true);
    assert.equal(isTransientAgentError(new Error('HTTP 503 Service Unavailable')), true);
    assert.equal(isTransientAgentError(Object.assign(new Error('rate limit'), { status: 429 })), true);
    assert.equal(isTransientAgentError(new Error('Invalid API key provided')), false);
    assert.equal(isTransientAgentError(Object.assign(new Error('Unauthorized'), { status: 401 })), false);
    assert.equal(isTransientAgentError(new Error('MCP_CREDENTIAL_KEY must be configured')), false);
  });
});

describe('server/infra/sandboxExecutor (NodeSandboxExecutor + S3 hydrate/sync)', () => {
  it('hydrates from object store, executes code, enforces security guards, syncs back, and cleans up', async () => {
    const objectStore = new FakeWorkspaceObjectStore();
    await objectStore.writeFile('owner-1', 'task_sandbox_1', 'seed.txt', 'hydrated from s3');

    const executor = new NodeSandboxExecutor(objectStore);
    const session = await executor.openSession('owner-1', 'task_sandbox_1');

    try {
      const seeded = await session.readFile('seed.txt');
      assert.equal(seeded.content, 'hydrated from s3');

      await assert.rejects(() => session.writeFile('../escape.txt', 'nope'), /traversal/i);
      await assert.rejects(() => session.runCommand('sh', ['-c', 'id']), /allowlist/i);
      await assert.rejects(
        () => session.runCommand('node', ['--require', '/etc/passwd']),
        /not allowed/i,
      );
      await assert.rejects(
        () => session.runCommand('ls', ['/etc']),
        /disallowed host path/i,
      );

      const runRes = await session.runCode(
        'javascript',
        `import fs from 'fs';
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/result.json', JSON.stringify({ sum: 2 + 2, envLeak: Boolean(process.env.DATABASE_URL) }));
console.log('SANDBOX_OK');`,
        'calc.mjs',
      );
      assert.equal(runRes.exitCode, 0);
      assert.ok(runRes.stdout.includes('SANDBOX_OK'));

      const synced = await session.syncToObjectStore();
      assert.ok(synced.includes('calc.mjs'));
      assert.ok(synced.includes('out/result.json'));
    } finally {
      await session.dispose();
    }

    const persisted = await objectStore.readFilePreview('owner-1', 'task_sandbox_1', 'out/result.json');
    const parsed = JSON.parse(persisted.content) as { sum: number; envLeak: boolean };
    assert.equal(parsed.sum, 4);
    assert.equal(parsed.envLeak, false);
  });
});

describe('src/shared/format and src/lib/sse', () => {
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
