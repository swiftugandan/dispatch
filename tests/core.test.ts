import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractVerifiedUser, verifyFirebaseIdToken } from '../server/firebaseAuth.ts';
import {
  assertSafePublicUrlSync,
  isBlockedHostname,
  isBlockedIpAddress,
  readResponseTextCapped,
} from '../server/urlSafety.ts';
import {
  deleteTaskWorkspace,
  deleteWorkspaceFile,
  listWorkspaceFiles,
  readWorkspaceFile,
  runSandboxCommand,
  writeWorkspaceFile,
} from '../server/workspaceSandbox.ts';
import { parseSseEventBlock } from '../src/lib/sse.ts';
import {
  countWords,
  formatBytes,
  formatTokenCount,
  generateNextTaskCode,
  getEffectiveActorRole,
  getEffectiveActorSpecialty,
} from '../src/shared/format.ts';

describe('server/urlSafety', () => {
  it('blocks private, loopback, CGNAT, link-local, and reserved IPv4 addresses', () => {
    const blocked = [
      '0.0.0.0',
      '10.0.0.1',
      '127.0.0.1',
      '100.64.0.1',
      '100.127.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
    ];
    for (const ip of blocked) {
      assert.equal(isBlockedIpAddress(ip), true, `Expected ${ip} to be blocked`);
    }
  });

  it('allows public IPv4 addresses', () => {
    const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '100.63.255.255', '172.32.0.1'];
    for (const ip of allowed) {
      assert.equal(isBlockedIpAddress(ip), false, `Expected ${ip} to be allowed`);
    }
  });

  it('blocks loopback, ULA, link-local, multicast, NAT64, and IPv4-mapped IPv6 addresses', () => {
    const blocked = [
      '::',
      '::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'ff02::1',
      '64:ff9b::127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:7f00:1',
      '0:0:0:0:0:ffff:7f00:0001',
      '100::1',
      '2001:db8::1',
    ];
    for (const ip of blocked) {
      assert.equal(isBlockedIpAddress(ip), true, `Expected ${ip} to be blocked`);
    }
  });

  it('blocks localhost, internal suffixes, and non-canonical IPv4 hostnames', () => {
    const blocked = [
      'localhost',
      'localhost.',
      'service.local',
      'metadata.google.internal',
      'api.localhost',
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '127.1',
    ];
    for (const host of blocked) {
      assert.equal(isBlockedHostname(host), true, `Expected ${host} to be blocked`);
    }
    assert.equal(isBlockedHostname('example.com'), false);
    assert.equal(isBlockedHostname('news.ycombinator.com'), false);
  });

  it('validates public URLs and rejects invalid schemes or embedded credentials', () => {
    const parsed = assertSafePublicUrlSync('https://example.com/docs?page=1');
    assert.equal(parsed.hostname, 'example.com');

    assert.throws(() => assertSafePublicUrlSync('file:///etc/passwd'));
    assert.throws(() => assertSafePublicUrlSync('ftp://example.com/file'));
    assert.throws(() => assertSafePublicUrlSync('https://user:pass@example.com/'));
    assert.throws(() => assertSafePublicUrlSync('http://127.0.0.1:3000/api/health'));
    assert.throws(() => assertSafePublicUrlSync('http://[::ffff:7f00:1]/'));
  });

  it('truncates oversized response bodies in readResponseTextCapped', async () => {
    const bigText = 'abcdefghij'.repeat(20); // 200 bytes
    const resp = new Response(bigText, { status: 200 });
    const capped = await readResponseTextCapped(resp, 50);
    assert.equal(Buffer.byteLength(capped, 'utf8') <= 50, true);
    assert.equal(capped, bigText.slice(0, 50));
  });
});

describe('server/firebaseAuth', () => {
  it('rejects malformed JWT segments and bad JSON headers', async () => {
    await assert.rejects(() => verifyFirebaseIdToken(''), /Malformed|Invalid/);
    await assert.rejects(() => verifyFirebaseIdToken('only.two'), /Malformed|Invalid/);
    await assert.rejects(() => verifyFirebaseIdToken('a..c'), /Malformed|Invalid/);

    const badHeader = Buffer.from('{not-json').toString('base64url');
    const dummyPayload = Buffer.from('{}').toString('base64url');
    await assert.rejects(
      () => verifyFirebaseIdToken(`${badHeader}.${dummyPayload}.sig`),
      /Malformed|Invalid/,
    );
  });

  it('rejects unsupported JWT signing algorithms', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', kid: 'k1' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64url');
    await assert.rejects(
      () => verifyFirebaseIdToken(`${header}.${payload}.sig`),
      /Unsupported|Invalid/,
    );
  });

  it('returns null from extractVerifiedUser when Bearer header is absent', async () => {
    const fakeReq = { headers: {} } as Parameters<typeof extractVerifiedUser>[0];
    const user = await extractVerifiedUser(fakeReq);
    assert.equal(user, null);
  });
});

describe('server/workspaceSandbox', () => {
  const ownerId = 'unit-test-owner';
  const taskId = `unit-test-task-${Date.now()}`;

  it('writes, lists, reads, and deletes relative workspace files', () => {
    try {
      writeWorkspaceFile(ownerId, taskId, 'notes/hello.txt', 'hello dispatch');
      const listed = listWorkspaceFiles(ownerId, taskId);
      assert.equal(listed.files.some((f) => f.path === 'notes/hello.txt'), true);

      const read = readWorkspaceFile(ownerId, taskId, 'notes/hello.txt');
      assert.equal(read.content, 'hello dispatch');

      deleteWorkspaceFile(ownerId, taskId, 'notes/hello.txt');
      const afterDelete = listWorkspaceFiles(ownerId, taskId);
      assert.equal(afterDelete.files.some((f) => f.path === 'notes/hello.txt'), false);
    } finally {
      deleteTaskWorkspace(ownerId, taskId);
    }
  });

  it('rejects path traversal attempts in file helpers', () => {
    try {
      assert.throws(() => writeWorkspaceFile(ownerId, taskId, '../escape.txt', 'nope'));
      assert.throws(() => readWorkspaceFile(ownerId, taskId, '../../etc/passwd'));
    } finally {
      deleteTaskWorkspace(ownerId, taskId);
    }
  });

  it('blocks disallowed commands, shell gadgets, double-slash/attached host paths, and runtime preload flags', async () => {
    try {
      await assert.rejects(() => runSandboxCommand(ownerId, taskId, 'tar', ['-cf', 'a.tar', '.']));
      await assert.rejects(() => runSandboxCommand(ownerId, taskId, 'awk', ['BEGIN{system("id")}']));
      await assert.rejects(() => runSandboxCommand(ownerId, taskId, 'sed', ['-n', '1p', 'a.txt']));
      await assert.rejects(() =>
        runSandboxCommand(ownerId, taskId, 'find', ['.', '-exec', 'echo', '{}', ';']),
      );
      await assert.rejects(() => runSandboxCommand(ownerId, taskId, 'cat', ['/etc/passwd']));
      await assert.rejects(() => runSandboxCommand(ownerId, taskId, 'cat', ['//etc/passwd']));
      await assert.rejects(() =>
        runSandboxCommand(ownerId, taskId, 'grep', ['--file=/etc/passwd', 'root']),
      );
      await assert.rejects(() =>
        runSandboxCommand(ownerId, taskId, 'grep', ['-f/etc/passwd', 'root']),
      );
      await assert.rejects(() =>
        runSandboxCommand(ownerId, taskId, 'node', ['--env-file=.env', 'script.mjs']),
      );
      await assert.rejects(() =>
        runSandboxCommand(ownerId, taskId, 'node', ['-r', './evil.js', 'script.mjs']),
      );
    } finally {
      deleteTaskWorkspace(ownerId, taskId);
    }
  });
});

describe('src/shared/format', () => {
  it('counts words accurately', () => {
    assert.equal(countWords(''), 0);
    assert.equal(countWords('   \n\t  '), 0);
    assert.equal(countWords('one two\nthree'), 3);
  });

  it('formats byte sizes cleanly', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(-5), '0 B');
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(5 * 1024 * 1024), '5.00 MB');
  });

  it('generates the next sequential task code', () => {
    assert.equal(generateNextTaskCode([]), 'D-01');
    assert.equal(generateNextTaskCode([{ code: 'D-01' }, { code: 'D-09' }]), 'D-10');
    assert.equal(generateNextTaskCode([{ code: 'D-03' }, { code: 'CUSTOM-14' }]), 'D-15');
  });

  it('resolves effective actor role and specialty with overrides', () => {
    assert.equal(getEffectiveActorRole('elena'), 'Chief of Staff');
    assert.equal(
      getEffectiveActorRole('elena', {
        elena: {
          actorId: 'elena',
          role: 'VP Operations',
          specialty: 'Runs execution cadence.',
          instructions: '',
          model: 'default',
        },
      }),
      'VP Operations',
    );
    assert.equal(
      getEffectiveActorSpecialty('sora', {
        sora: {
          actorId: 'sora',
          role: 'Researcher',
          specialty: '   ',
          instructions: '',
          model: 'default',
        },
      }),
      'Investigates questions, compares options, and compiles structured briefs.',
    );
  });

  it('formats token counts compactly', () => {
    assert.equal(formatTokenCount(0), '0');
    assert.equal(formatTokenCount(420), '420');
    assert.equal(formatTokenCount(1520), '1.5k');
    assert.equal(formatTokenCount(1_250_000), '1.25M');
  });
});

describe('src/lib/sse', () => {
  it('parses single-line, multi-line, CRLF, and comment SSE frames per spec', () => {
    assert.equal(parseSseEventBlock(': keepalive'), null);
    assert.equal(parseSseEventBlock('   '), null);
    assert.equal(
      parseSseEventBlock('event: message\ndata: {"type":"text_delta","delta":"hi"}'),
      '{"type":"text_delta","delta":"hi"}',
    );
    assert.equal(
      parseSseEventBlock('data: {"type":"done",\r\ndata: "ok":true}'),
      '{"type":"done",\n"ok":true}',
    );
    const parsed = JSON.parse(
      parseSseEventBlock(': comment\ndata: {"a":1,\ndata: "b":2}') ?? '{}',
    );
    assert.deepEqual(parsed, { a: 1, b: 2 });
  });
});
