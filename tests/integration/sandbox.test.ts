import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createSandboxExecutor, type SandboxSession } from '@dispatch/runtime';
import type { WorkspaceObjectStore } from '@dispatch/platform';

// Agents rely on real Python and Node in whichever sandbox is configured. These tests run real
// programs through the executor, so a sandbox that boots but cannot run code fails here.

const imageDir = path.resolve(process.env['SANDBOX_IMAGE_DIR'] || '.sandbox-image');
const hasUnkernelImage =
  fs.existsSync(path.join(imageDir, 'alpine.erofs')) &&
  fs.existsSync(path.join(imageDir, 'data.kwsparse.gz'));
// The node sandbox runs programs with a fixed PATH, so it needs python3 there.
const hasNodeSandboxRuntimes =
  spawnSync('/bin/sh', ['-c', 'PATH=/usr/local/bin:/usr/bin:/bin command -v python3']).status === 0;

function emptyStore(): WorkspaceObjectStore {
  const files = new Map<string, Buffer>();
  return {
    ping: async () => true,
    listFiles: async () => ({ files: [], totalBytes: 0, maxBytes: 0, fileCount: 0, maxFiles: 0 }),
    readFileBuffer: async () => {
      throw new Error('not found');
    },
    readFilePreview: async () => {
      throw new Error('not found');
    },
    writeFile: async (_o: string, _t: string, rel: string, buf: Buffer) => {
      files.set(rel, buf);
      return { path: rel, bytesWritten: buf.length, created: true };
    },
    deleteFile: async () => ({ deleted: true, path: '' }),
    deleteTaskWorkspace: async () => {},
  } as unknown as WorkspaceObjectStore;
}

async function exerciseRuntimes(session: SandboxSession) {
  const python = await session.runCode('python', 'print(sum(range(10)))');
  assert.equal(python.exitCode, 0, python.stderr);
  assert.equal(python.stdout.trim(), '45');

  const javascript = await session.runCode('javascript', 'console.log(2 + 3)');
  assert.equal(javascript.exitCode, 0, javascript.stderr);
  assert.equal(javascript.stdout.trim(), '5');

  const typescript = await session.runCode('typescript', 'const n: number = 7;\nconsole.log(n * 6);');
  assert.equal(typescript.exitCode, 0, typescript.stderr);
  assert.equal(typescript.stdout.trim(), '42');

  // Files an agent writes are visible to the host and published by the sync.
  const writer = await session.runCode(
    'python',
    "open('result.txt', 'w').write('ok')\nprint('written')",
    'writer.py',
  );
  assert.equal(writer.exitCode, 0, writer.stderr);
  const synced = await session.syncToObjectStore();
  assert.ok(synced.includes('result.txt'), `expected result.txt in ${JSON.stringify(synced)}`);
}

describe('agent sandboxes run real programs', () => {
  it(
    'unkernel VM has Python, Node and TypeScript from the prebuilt image',
    { skip: !hasUnkernelImage && 'run `npm run build:sandbox-image` first', timeout: 180_000 },
    async () => {
      const sandbox = createSandboxExecutor('unkernel', emptyStore(), { imageDir });
      const session = await sandbox.openSession('owner', 'task');
      try {
        await exerciseRuntimes(session);
      } finally {
        await session.dispose();
      }
    },
  );

  it(
    'unkernel sessions cannot change the shared image or each other',
    { skip: !hasUnkernelImage && 'run `npm run build:sandbox-image` first', timeout: 180_000 },
    async () => {
      const sandbox = createSandboxExecutor('unkernel', emptyStore(), { imageDir });
      const first = await sandbox.openSession('owner', 'one');
      const second = await sandbox.openSession('owner', 'two');
      try {
        const write = await first.runCommand('sh', ['-c', 'echo leaked > /usr/local/leak.txt && ls /usr/local']);
        assert.equal(write.exitCode, 0, write.stderr);
        assert.ok(write.stdout.includes('leak.txt'), 'the write is visible inside its own session');
        const seen = await second.runCommand('ls', ['/usr/local']);
        assert.equal(seen.exitCode, 0, seen.stderr);
        assert.ok(!seen.stdout.includes('leak.txt'), 'the other session must not see it');
      } finally {
        await first.dispose();
        await second.dispose();
      }
    },
  );

  it(
    'node sandbox runs Python, JavaScript and TypeScript on the host runtimes',
    { skip: !hasNodeSandboxRuntimes && 'python3 is not on /usr/local/bin:/usr/bin:/bin', timeout: 60_000 },
    async () => {
      const sandbox = createSandboxExecutor('node', emptyStore());
      const session = await sandbox.openSession('owner', 'task');
      try {
        await exerciseRuntimes(session);
      } finally {
        await session.dispose();
      }
    },
  );
});
