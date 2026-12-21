import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export const WORKSPACE_LIMITS = {
  maxFileWriteBytes: 256 * 1024, // 256 KB per file write
  maxPreviewBytes: 128 * 1024, // 128 KB preview read
  maxTotalBytes: 5 * 1024 * 1024, // 5 MB total per task workspace
  maxFiles: 60,
  maxStdoutBytes: 64 * 1024,
  defaultTimeoutMs: 10_000,
  maxTimeoutMs: 20_000,
  maxArgs: 48,
} as const;

const WORKSPACE_BASE_DIR = path.resolve(os.tmpdir(), 'dispatch-workspaces');

// Strict executable allowlist; spawned with shell: false (no shell interpretation).
const ALLOWED_COMMANDS = new Set([
  'node',
  'python3',
  'bun',
  'gcc',
  'ls',
  'cat',
  'wc',
  'head',
  'tail',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'rm',
  'echo',
  'pwd',
  'date',
  'uname',
  'diff',
  'sort',
  'uniq',
  'jq',
  'touch',
  'stat',
  'test',
  'basename',
  'dirname',
]);

export const ALLOWED_COMMAND_LIST: string[] = Array.from(ALLOWED_COMMANDS).sort();

const TASK_ID_RE = /^[a-zA-Z0-9_-]{1,96}$/;

function ensureBaseDir() {
  fs.mkdirSync(WORKSPACE_BASE_DIR, { recursive: true, mode: 0o700 });
}

function getOwnerKey(ownerId: string): string {
  return crypto.createHash('sha256').update(ownerId).digest('hex').slice(0, 24);
}

export function assertValidTaskId(taskId: string): string {
  const clean = taskId.trim();
  if (!TASK_ID_RE.test(clean)) {
    throw new Error('Invalid task identifier for workspace.');
  }
  return clean;
}

export function ensureTaskWorkspaceDir(ownerId: string, taskId: string): string {
  ensureBaseDir();
  const safeTask = assertValidTaskId(taskId);
  const ownerDir = path.resolve(WORKSPACE_BASE_DIR, getOwnerKey(ownerId));
  if (!ownerDir.startsWith(WORKSPACE_BASE_DIR + path.sep)) {
    throw new Error('Invalid workspace owner directory.');
  }
  const taskDir = path.resolve(ownerDir, safeTask);
  if (!taskDir.startsWith(ownerDir + path.sep)) {
    throw new Error('Invalid workspace task directory.');
  }
  fs.mkdirSync(taskDir, { recursive: true, mode: 0o700 });
  return fs.realpathSync(taskDir);
}

function assertNoSymlinkEscape(taskDirReal: string, candidatePath: string): void {
  // Check the target itself if it exists, or walk up to the nearest existing ancestor.
  let probe = candidatePath;
  while (true) {
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (realProbe !== taskDirReal && !realProbe.startsWith(taskDirReal + path.sep)) {
        throw new Error('Access outside the task workspace is blocked.');
      }
      return;
    }
    const parent = path.dirname(probe);
    if (parent === probe) return;
    probe = parent;
  }
}

export function resolveWorkspacePath(taskDirReal: string, rawRelPath: string): string {
  const normalizedInput = String(rawRelPath ?? '').trim();
  if (!normalizedInput) {
    throw new Error('File path is required.');
  }
  if (normalizedInput.includes('\0')) {
    throw new Error('Invalid path character.');
  }
  // Reject absolute paths outright so agents always operate relative to task workspace.
  if (path.isAbsolute(normalizedInput)) {
    throw new Error('Use relative paths inside the task workspace.');
  }
  const resolved = path.resolve(taskDirReal, normalizedInput);
  if (resolved !== taskDirReal && !resolved.startsWith(taskDirReal + path.sep)) {
    throw new Error('Path traversal outside the task workspace is blocked.');
  }
  assertNoSymlinkEscape(taskDirReal, resolved);
  return resolved;
}

export interface WorkspaceFileRecord {
  path: string;
  size: number;
  updatedAt: string;
}

function walkWorkspace(
  taskDirReal: string,
  currentDir: string,
  acc: WorkspaceFileRecord[],
): number {
  let totalBytes = 0;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isSymbolicLink()) continue; // skip symlinks safely
    if (entry.isDirectory()) {
      totalBytes += walkWorkspace(taskDirReal, full, acc);
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      totalBytes += stat.size;
      const rel = path.relative(taskDirReal, full).split(path.sep).join('/');
      acc.push({
        path: rel,
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
  }
  return totalBytes;
}

export function listWorkspaceFiles(ownerId: string, taskId: string): {
  files: WorkspaceFileRecord[];
  totalBytes: number;
  maxBytes: number;
  fileCount: number;
  maxFiles: number;
} {
  const taskDirReal = resolveExistingTaskDir(ownerId, taskId);
  if (!taskDirReal) {
    return {
      files: [],
      totalBytes: 0,
      maxBytes: WORKSPACE_LIMITS.maxTotalBytes,
      fileCount: 0,
      maxFiles: WORKSPACE_LIMITS.maxFiles,
    };
  }
  const files: WorkspaceFileRecord[] = [];
  const totalBytes = walkWorkspace(taskDirReal, taskDirReal, files);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    files,
    totalBytes,
    maxBytes: WORKSPACE_LIMITS.maxTotalBytes,
    fileCount: files.length,
    maxFiles: WORKSPACE_LIMITS.maxFiles,
  };
}

function isProbablyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function resolveExistingTaskDir(ownerId: string, taskId: string): string | null {
  const safeTask = assertValidTaskId(taskId);
  const ownerDir = path.resolve(WORKSPACE_BASE_DIR, getOwnerKey(ownerId));
  if (!ownerDir.startsWith(WORKSPACE_BASE_DIR + path.sep)) return null;
  const taskDir = path.resolve(ownerDir, safeTask);
  if (!taskDir.startsWith(ownerDir + path.sep)) return null;
  if (!fs.existsSync(taskDir)) return null;
  const real = fs.realpathSync(taskDir);
  if (!real.startsWith(fs.realpathSync(WORKSPACE_BASE_DIR) + path.sep)) {
    throw new Error('Access outside the workspace root is blocked.');
  }
  return real;
}

export function readWorkspaceFile(ownerId: string, taskId: string, relPath: string): {
  path: string;
  size: number;
  content: string;
  truncated: boolean;
  isBinary: boolean;
} {
  const taskDirReal = resolveExistingTaskDir(ownerId, taskId);
  if (!taskDirReal) {
    throw new Error(`File not found: ${relPath}`);
  }
  const target = resolveWorkspacePath(taskDirReal, relPath);
  if (target === taskDirReal || !fs.existsSync(target)) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(target);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${relPath}`);
  }
  const readBytes = Math.min(stat.size, WORKSPACE_LIMITS.maxPreviewBytes);
  const fd = fs.openSync(target, 'r');
  let buf: Buffer;
  try {
    buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, 0);
  } finally {
    fs.closeSync(fd);
  }
  const binary = isProbablyBinary(buf);
  const rel = path.relative(taskDirReal, target).split(path.sep).join('/');
  return {
    path: rel,
    size: stat.size,
    content: binary ? '' : buf.toString('utf8'),
    truncated: stat.size > WORKSPACE_LIMITS.maxPreviewBytes,
    isBinary: binary,
  };
}

export function readWorkspaceFileBuffer(ownerId: string, taskId: string, relPath: string): {
  filename: string;
  buffer: Buffer;
} {
  const taskDirReal = resolveExistingTaskDir(ownerId, taskId);
  if (!taskDirReal) {
    throw new Error(`File not found: ${relPath}`);
  }
  const target = resolveWorkspacePath(taskDirReal, relPath);
  if (target === taskDirReal || !fs.existsSync(target)) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(target);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${relPath}`);
  }
  if (stat.size > WORKSPACE_LIMITS.maxTotalBytes) {
    throw new Error('File exceeds download size limit.');
  }
  return {
    filename: path.basename(target),
    buffer: fs.readFileSync(target),
  };
}

export function writeWorkspaceFile(
  ownerId: string,
  taskId: string,
  relPath: string,
  content: string,
): { path: string; bytesWritten: number; created: boolean } {
  const taskDirReal = ensureTaskWorkspaceDir(ownerId, taskId);
  const target = resolveWorkspacePath(taskDirReal, relPath);
  if (target === taskDirReal) {
    throw new Error('Specify a file path, not the workspace root.');
  }
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.byteLength > WORKSPACE_LIMITS.maxFileWriteBytes) {
    throw new Error(`File exceeds ${WORKSPACE_LIMITS.maxFileWriteBytes} byte limit.`);
  }

  const existed = fs.existsSync(target);
  if (existed && fs.statSync(target).isDirectory()) {
    throw new Error('Target path is already a directory.');
  }

  const existing = listWorkspaceFiles(ownerId, taskId);
  const prevSize = existed ? fs.statSync(target).size : 0;
  if (!existed && existing.fileCount >= WORKSPACE_LIMITS.maxFiles) {
    throw new Error(`Workspace file limit (${WORKSPACE_LIMITS.maxFiles}) reached.`);
  }
  if (existing.totalBytes - prevSize + bytes.byteLength > WORKSPACE_LIMITS.maxTotalBytes) {
    throw new Error('Workspace total storage quota (5 MB) exceeded.');
  }

  const parentDir = path.dirname(target);
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  // Re-verify realpath after creating parent directories.
  assertNoSymlinkEscape(taskDirReal, target);
  fs.writeFileSync(target, bytes, { mode: 0o600 });

  return {
    path: path.relative(taskDirReal, target).split(path.sep).join('/'),
    bytesWritten: bytes.byteLength,
    created: !existed,
  };
}

export function deleteWorkspaceFile(ownerId: string, taskId: string, relPath: string): {
  deleted: boolean;
  path: string;
} {
  const taskDirReal = ensureTaskWorkspaceDir(ownerId, taskId);
  const target = resolveWorkspacePath(taskDirReal, relPath);
  if (target === taskDirReal) {
    throw new Error('Refusing to delete the workspace root.');
  }
  if (!fs.existsSync(target)) {
    return { deleted: false, path: relPath };
  }
  const rel = path.relative(taskDirReal, target).split(path.sep).join('/');
  fs.rmSync(target, { recursive: true, force: false });
  return { deleted: true, path: rel };
}

export function deleteTaskWorkspace(ownerId: string, taskId: string): void {
  const safeTask = assertValidTaskId(taskId);
  const ownerDir = path.resolve(WORKSPACE_BASE_DIR, getOwnerKey(ownerId));
  const taskDir = path.resolve(ownerDir, safeTask);
  if (!taskDir.startsWith(ownerDir + path.sep)) return;
  if (fs.existsSync(taskDir)) {
    const stat = fs.lstatSync(taskDir);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(taskDir);
      return;
    }
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
}

const DISALLOWED_FIND_FLAGS = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls',
]);

const DISALLOWED_RUNTIME_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--preload',
  '--env-file',
  '--env-file-if-exists',
  '--cwd',
  '--config',
]);

function checkPathTokenInsideWorkspace(taskDirReal: string, token: string): void {
  if (!token || token === '/dev/null') return;
  if (token.startsWith('~')) {
    throw new Error(`Tilde path expansion is not allowed: ${token}`);
  }
  // Reject any absolute host path (including POSIX double-slash //etc/passwd) unless inside task workspace.
  if (token.startsWith('/')) {
    const resolved = path.resolve(token);
    if (resolved !== taskDirReal && !resolved.startsWith(taskDirReal + path.sep)) {
      throw new Error(`Argument references disallowed host path: ${token}`);
    }
  }
  if (token.includes('..')) {
    const candidate = path.resolve(taskDirReal, token);
    if (candidate !== taskDirReal && !candidate.startsWith(taskDirReal + path.sep)) {
      throw new Error(`Argument traverses outside workspace: ${token}`);
    }
  }
}

function validateArgsInsideWorkspace(taskDirReal: string, cmd: string, args: string[]): void {
  const isRuntimeCmd = cmd === 'node' || cmd === 'bun' || cmd === 'python3';
  for (const arg of args) {
    if (arg.includes('\0')) {
      throw new Error('Invalid null byte in command argument.');
    }
    if (cmd === 'find' && DISALLOWED_FIND_FLAGS.has(arg)) {
      throw new Error(`Flag "${arg}" is not allowed with find in the sandbox.`);
    }
    if (isRuntimeCmd) {
      const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
      if (DISALLOWED_RUNTIME_FLAGS.has(flagName)) {
        throw new Error(`Flag "${flagName}" is not allowed with ${cmd} in the sandbox.`);
      }
    }
    if (cmd === 'echo') continue;

    // Inspect bare args, --flag=value segments, and attached short-flag paths (e.g. -f/etc/passwd, -I/etc).
    checkPathTokenInsideWorkspace(taskDirReal, arg);
    const eqIdx = arg.indexOf('=');
    if (arg.startsWith('-') && eqIdx > 0) {
      checkPathTokenInsideWorkspace(taskDirReal, arg.slice(eqIdx + 1));
    } else if (/^-[a-zA-Z]+/.test(arg) && !arg.startsWith('--')) {
      const attached = arg.replace(/^-[a-zA-Z]+/, '');
      if (attached.startsWith('/') || attached.startsWith('~') || attached.includes('..')) {
        checkPathTokenInsideWorkspace(taskDirReal, attached);
      }
    }

    // If a non-flag argument resolves to an existing path inside the workspace, ensure it isn't a symlink escaping it.
    if (!arg.startsWith('-') && !arg.includes('://') && arg.length < 300) {
      const candidate = path.resolve(taskDirReal, arg);
      if (candidate === taskDirReal || candidate.startsWith(taskDirReal + path.sep)) {
        if (fs.existsSync(candidate)) {
          assertNoSymlinkEscape(taskDirReal, candidate);
        }
      }
    }
  }
}

function buildScrubbedEnv(taskDirReal: string): NodeJS.ProcessEnv {
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: taskDirReal,
    TMPDIR: taskDirReal,
    TMP: taskDirReal,
    TEMP: taskDirReal,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    NO_COLOR: '1',
  };
}

const activeChildProcesses = new Set<ReturnType<typeof spawn>>();

function killProcessGroup(child: ReturnType<typeof spawn>): void {
  try {
    if (child.pid) {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already exited
    }
  }
}

export function cleanupAllSandboxProcesses(): void {
  for (const child of activeChildProcesses) {
    killProcessGroup(child);
  }
  activeChildProcesses.clear();
}

export interface CommandRunResult {
  command: string;
  args: string[];
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  quotaExceeded?: boolean;
}

export async function runSandboxCommand(
  ownerId: string,
  taskId: string,
  rawCommand: string,
  rawArgs: string[],
  timeoutMsInput?: number,
  signal?: AbortSignal,
): Promise<CommandRunResult> {
  const taskDirReal = ensureTaskWorkspaceDir(ownerId, taskId);
  const cmd = rawCommand.trim();
  if (!cmd) throw new Error('Command name is required.');
  if (rawArgs.length > WORKSPACE_LIMITS.maxArgs) {
    throw new Error(`Too many arguments (max ${WORKSPACE_LIMITS.maxArgs}).`);
  }
  const args = rawArgs.map((a) => String(a));

  let executable = cmd;
  if (cmd.startsWith('./')) {
    const resolvedBin = resolveWorkspacePath(taskDirReal, cmd);
    if (!fs.existsSync(resolvedBin) || !fs.statSync(resolvedBin).isFile()) {
      throw new Error(`Local executable not found: ${cmd}`);
    }
    executable = resolvedBin;
  } else if (!ALLOWED_COMMANDS.has(cmd)) {
    throw new Error(
      `Command "${cmd}" is not in the sandbox allowlist. Allowed: ${Array.from(ALLOWED_COMMANDS).sort().join(', ')}, or ./<file>.`,
    );
  }

  validateArgsInsideWorkspace(taskDirReal, cmd, args);

  // Isolate python3 from host site/env imports.
  const finalArgs = cmd === 'python3' && !args.includes('-I') ? ['-I', ...args] : args;

  const timeoutMs = Math.min(
    Math.max(Number(timeoutMsInput) || WORKSPACE_LIMITS.defaultTimeoutMs, 500),
    WORKSPACE_LIMITS.maxTimeoutMs,
  );

  if (signal?.aborted) {
    throw new Error('Command aborted before start.');
  }

  const startedAt = Date.now();
  return new Promise<CommandRunResult>((resolve, reject) => {
    const child = spawn(executable, finalArgs, {
      cwd: taskDirReal,
      env: buildScrubbedEnv(taskDirReal),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    activeChildProcesses.add(child);

    let stdoutBuf = Buffer.alloc(0);
    let stderrBuf = Buffer.alloc(0);
    let truncated = false;
    let timedOut = false;

    const onAbort = () => {
      timedOut = true;
      killProcessGroup(child);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      activeChildProcesses.delete(child);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBuf.byteLength < WORKSPACE_LIMITS.maxStdoutBytes) {
        const remaining = WORKSPACE_LIMITS.maxStdoutBytes - stdoutBuf.byteLength;
        stdoutBuf = Buffer.concat([stdoutBuf, chunk.subarray(0, remaining)]);
        if (chunk.byteLength > remaining) truncated = true;
      } else {
        truncated = true;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.byteLength < WORKSPACE_LIMITS.maxStdoutBytes) {
        const remaining = WORKSPACE_LIMITS.maxStdoutBytes - stderrBuf.byteLength;
        stderrBuf = Buffer.concat([stderrBuf, chunk.subarray(0, remaining)]);
        if (chunk.byteLength > remaining) truncated = true;
      } else {
        truncated = true;
      }
    });

    child.on('error', (err) => {
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      cleanup();
      let quotaExceeded = false;
      try {
        const listing = listWorkspaceFiles(ownerId, taskId);
        if (listing.totalBytes > WORKSPACE_LIMITS.maxTotalBytes) {
          quotaExceeded = true;
        }
      } catch {
        // ignore quota inspection errors
      }
      resolve({
        command: cmd,
        args,
        exitCode: code,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout: stdoutBuf.toString('utf8'),
        stderr: stderrBuf.toString('utf8'),
        truncated,
        ...(quotaExceeded ? { quotaExceeded: true } : {}),
      });
    });
  });
}

export type SandboxLanguage = 'python' | 'javascript' | 'typescript';

export async function runSandboxCode(
  ownerId: string,
  taskId: string,
  language: SandboxLanguage,
  code: string,
  filename?: string,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<CommandRunResult & { file: string }> {
  const defaultName: Record<SandboxLanguage, string> = {
    python: 'script.py',
    javascript: 'script.mjs',
    typescript: 'script.ts',
  };
  const targetRel = (filename?.trim() || defaultName[language]).replace(/^\/+/, '');
  const saved = writeWorkspaceFile(ownerId, taskId, targetRel, code);

  let runResult: CommandRunResult;
  if (language === 'python') {
    runResult = await runSandboxCommand(ownerId, taskId, 'python3', [saved.path], timeoutMs, signal);
  } else if (language === 'javascript') {
    runResult = await runSandboxCommand(ownerId, taskId, 'node', [saved.path], timeoutMs, signal);
  } else {
    runResult = await runSandboxCommand(ownerId, taskId, 'bun', ['run', saved.path], timeoutMs, signal);
  }
  return { ...runResult, file: saved.path };
}
