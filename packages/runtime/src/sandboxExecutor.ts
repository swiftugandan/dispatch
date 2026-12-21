import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  ALLOWED_COMMAND_LIST,
  WORKSPACE_LIMITS,
  type CommandRunResult,
  type SandboxLanguage,
} from '@dispatch/contracts';
import {
  normalizeWorkspaceRelPath,
  sandboxExecDurationSeconds,
  withSpan,
  type SandboxRuntimeMode,
  type WorkspaceFileListing,
  type WorkspaceFilePreview,
} from '@dispatch/platform';
import { prepareUnkernelImage } from './unkernelImage.js';

/**
 * Runs an agent's file operations and programs against a working directory that the caller
 * prepared (a checked-out git tree). The session never copies files anywhere else: saving the
 * work is the caller's job, which keeps the sandbox free of storage credentials.
 */
export interface SandboxSession {
  readonly runtime: SandboxRuntimeMode;
  readonly workDir: string;
  listFiles(): Promise<WorkspaceFileListing>;
  readFile(relPath: string): Promise<WorkspaceFilePreview>;
  writeFile(
    relPath: string,
    content: string,
  ): Promise<{ path: string; bytesWritten: number; created: boolean }>;
  deleteFile(relPath: string): Promise<{ deleted: boolean; path: string }>;
  runCode(
    language: SandboxLanguage,
    code: string,
    filename?: string,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<CommandRunResult & { file: string }>;
  runCommand(
    command: string,
    args: string[],
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<CommandRunResult>;
  /** Stops the sandbox's compute. The working directory stays; its owner removes it. */
  dispose(): Promise<void>;
}

export interface SandboxExecutor {
  readonly runtime: SandboxRuntimeMode;
  openSession(workDir: string): Promise<SandboxSession>;
}

/** Most entries `listFiles` returns; larger trees report `truncated`. */
export const MAX_LISTED_FILES = 2000;

const ALLOWED_COMMANDS = new Set(ALLOWED_COMMAND_LIST);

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

function walkEphemeralDir(
  rootDir: string,
  currentDir: string,
  acc: Map<string, { full: string; size: number; mtimeIso: string }>,
  limit = Number.POSITIVE_INFINITY,
): void {
  if (!fs.existsSync(currentDir)) return;
  const entries = fs
    .readdirSync(currentDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (acc.size >= limit) return;
    if (entry.name === '.git') continue;
    if (entry.isSymbolicLink()) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkEphemeralDir(rootDir, full, acc, limit);
    } else if (entry.isFile()) {
      const st = fs.statSync(full);
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      acc.set(rel, { full, size: st.size, mtimeIso: st.mtime.toISOString() });
    }
  }
}

function resolveInsideEphemeral(rootReal: string, relPath: string): string {
  const cleanRel = normalizeWorkspaceRelPath(relPath);
  const full = path.resolve(rootReal, cleanRel);
  if (full !== rootReal && !full.startsWith(rootReal + path.sep)) {
    throw new Error('Path traversal outside the task workspace is blocked.');
  }
  return full;
}

function buildScrubbedEnv(workDir: string): NodeJS.ProcessEnv {
  return {
    // The directory of the running Node binary keeps `node` resolvable on hosts that install it
    // outside the standard prefixes (Homebrew, nvm).
    PATH: [...new Set([path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'])].join(':'),
    HOME: workDir,
    TMPDIR: workDir,
    TMP: workDir,
    TEMP: workDir,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NO_COLOR: '1',
  };
}

function validateArgsForNodeSandbox(workDirReal: string, cmd: string, args: string[]): void {
  const isRuntimeCmd = cmd === 'node' || cmd === 'bun' || cmd === 'python3';
  for (const arg of args) {
    if (arg.includes('\0')) throw new Error('Invalid null byte in command argument.');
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
    if (arg.startsWith('~')) {
      throw new Error(`Tilde path expansion is not allowed: ${arg}`);
    }
    if (arg.startsWith('/') && arg !== '/dev/null') {
      const resolved = path.resolve(arg);
      if (resolved !== workDirReal && !resolved.startsWith(workDirReal + path.sep)) {
        throw new Error(`Argument references disallowed host path: ${arg}`);
      }
    }
    if (arg.includes('..')) {
      const resolved = path.resolve(workDirReal, arg);
      if (resolved !== workDirReal && !resolved.startsWith(workDirReal + path.sep)) {
        throw new Error(`Argument traverses outside workspace: ${arg}`);
      }
    }
  }
}

function createEphemeralBaseSession(opts: {
  runtime: SandboxRuntimeMode;
  workDirReal: string;
  execInSandbox: (
    command: string,
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<CommandRunResult>;
  onDisposeExtra?: () => Promise<void>;
}): SandboxSession {
  const { runtime, workDirReal, execInSandbox } = opts;
  let disposed = false;

  const listFiles = async (): Promise<WorkspaceFileListing> => {
    const current = new Map<string, { full: string; size: number; mtimeIso: string }>();
    walkEphemeralDir(workDirReal, workDirReal, current, MAX_LISTED_FILES + 1);
    const truncated = current.size > MAX_LISTED_FILES;
    if (truncated) current.delete(Array.from(current.keys()).pop() as string);
    let totalBytes = 0;
    const files = Array.from(current.entries())
      .map(([rel, meta]) => {
        totalBytes += meta.size;
        return { path: rel, size: meta.size, updatedAt: meta.mtimeIso };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
    return { files, totalBytes, fileCount: files.length, truncated };
  };

  const readFile = async (relPath: string): Promise<WorkspaceFilePreview> => {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const full = resolveInsideEphemeral(workDirReal, cleanRel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`File not found: ${cleanRel}`);
    }
    const buf = fs.readFileSync(full);
    const truncated = buf.byteLength > WORKSPACE_LIMITS.maxPreviewBytes;
    const slice = truncated ? buf.subarray(0, WORKSPACE_LIMITS.maxPreviewBytes) : buf;
    const isBinary = slice.subarray(0, 4096).includes(0);
    return {
      path: cleanRel,
      size: buf.byteLength,
      content: isBinary ? '' : slice.toString('utf8'),
      truncated,
      isBinary,
    };
  };

  const writeFile = async (
    relPath: string,
    content: string,
  ): Promise<{ path: string; bytesWritten: number; created: boolean }> => {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const full = resolveInsideEphemeral(workDirReal, cleanRel);
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.byteLength > WORKSPACE_LIMITS.maxFileWriteBytes) {
      throw new Error(`File exceeds ${WORKSPACE_LIMITS.maxFileWriteBytes} byte limit.`);
    }
    // How much a task may change overall is checked when the work is saved (project limits).
    const existed = fs.existsSync(full);
    if (existed && fs.lstatSync(full).isSymbolicLink()) {
      throw new Error(`Refusing to write through a symbolic link: ${cleanRel}`);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
    fs.writeFileSync(full, bytes, { mode: 0o600 });
    return { path: cleanRel, bytesWritten: bytes.byteLength, created: !existed };
  };

  const deleteFile = async (relPath: string): Promise<{ deleted: boolean; path: string }> => {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const full = resolveInsideEphemeral(workDirReal, cleanRel);
    if (!fs.existsSync(full)) return { deleted: false, path: cleanRel };
    fs.rmSync(full, { recursive: true, force: true });
    return { deleted: true, path: cleanRel };
  };

  const runCommand = async (
    rawCommand: string,
    rawArgs: string[],
    timeoutMsInput?: number,
    signal?: AbortSignal,
  ): Promise<CommandRunResult> => {
    const cmd = rawCommand.trim();
    if (!cmd) throw new Error('Command name is required.');
    if (rawArgs.length > WORKSPACE_LIMITS.maxArgs) {
      throw new Error(`Too many arguments (max ${WORKSPACE_LIMITS.maxArgs}).`);
    }
    const args = rawArgs.map(String);
    const timeoutMs = Math.min(
      Math.max(Number(timeoutMsInput) || WORKSPACE_LIMITS.defaultTimeoutMs, 500),
      WORKSPACE_LIMITS.maxTimeoutMs,
    );
    return withSpan(
      'sandbox.run_command',
      { 'sandbox.runtime': runtime, 'sandbox.command': cmd },
      async () => {
        const startedAt = Date.now();
        try {
          const result = await execInSandbox(cmd, args, timeoutMs, signal);
          sandboxExecDurationSeconds.observe(
            {
              runtime,
              outcome: result.timedOut ? 'timeout' : result.exitCode === 0 ? 'ok' : 'nonzero',
            },
            (Date.now() - startedAt) / 1000,
          );
          return result;
        } catch (err) {
          sandboxExecDurationSeconds.observe(
            { runtime, outcome: 'error' },
            (Date.now() - startedAt) / 1000,
          );
          throw err;
        }
      },
    );
  };

  const runCode = async (
    language: SandboxLanguage,
    code: string,
    filename?: string,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<CommandRunResult & { file: string }> => {
    const defaultName: Record<SandboxLanguage, string> = {
      python: 'script.py',
      javascript: 'script.mjs',
      typescript: 'script.ts',
    };
    const targetRel = (filename?.trim() || defaultName[language]).replace(/^\/+/, '');
    // The script runs from the project folder so it can import project code, but it is scratch:
    // a file it created is removed afterwards, so it never becomes part of the project's change.
    const saved = await writeFile(targetRel, code);
    let result: CommandRunResult;
    try {
      if (language === 'javascript') {
        result = await runCommand('node', [saved.path], timeoutMs, signal);
      } else if (language === 'typescript') {
        result = await runCommand('node', ['--experimental-strip-types', saved.path], timeoutMs, signal);
      } else {
        result = await runCommand('python3', [saved.path], timeoutMs, signal);
      }
    } finally {
      if (saved.created) await deleteFile(saved.path).catch(() => undefined);
    }
    return { ...result, file: saved.path };
  };

  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    await opts.onDisposeExtra?.().catch(() => {});
  };

  return {
    runtime,
    workDir: workDirReal,
    listFiles,
    readFile,
    writeFile,
    deleteFile,
    runCode,
    runCommand,
    dispose,
  };
}

function resolveWorkDir(workDir: string): string {
  if (!fs.existsSync(workDir) || !fs.statSync(workDir).isDirectory()) {
    throw new Error(`Sandbox working directory does not exist: ${workDir}`);
  }
  return fs.realpathSync(workDir);
}

export class NodeSandboxExecutor implements SandboxExecutor {
  readonly runtime: SandboxRuntimeMode = 'node';

  async openSession(workDir: string): Promise<SandboxSession> {
    const workDirReal = resolveWorkDir(workDir);

    const execInSandbox = (
      cmd: string,
      args: string[],
      timeoutMs: number,
      signal?: AbortSignal,
    ): Promise<CommandRunResult> => {
      if (!cmd.startsWith('./') && !ALLOWED_COMMANDS.has(cmd)) {
        return Promise.reject(new Error(`Command "${cmd}" is not in the sandbox allowlist.`));
      }
      let executable = cmd;
      if (cmd.startsWith('./')) {
        executable = resolveInsideEphemeral(workDirReal, cmd);
        if (!fs.existsSync(executable) || !fs.statSync(executable).isFile()) {
          return Promise.reject(new Error(`Local executable not found: ${cmd}`));
        }
      }
      validateArgsForNodeSandbox(workDirReal, cmd, args);
      if (signal?.aborted) {
        return Promise.reject(new Error('Command aborted before start.'));
      }

      const finalArgs = cmd === 'python3' && !args.includes('-I') ? ['-I', ...args] : args;
      const startedAt = Date.now();

      return new Promise<CommandRunResult>((resolve, reject) => {
        const child = spawn(executable, finalArgs, {
          cwd: workDirReal,
          env: buildScrubbedEnv(workDirReal),
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        });

        let stdoutBuf = Buffer.alloc(0);
        let stderrBuf = Buffer.alloc(0);
        let truncated = false;
        let timedOut = false;

        const killGroup = () => {
          try {
            if (child.pid) process.kill(-child.pid, 'SIGKILL');
          } catch {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        };

        const onAbort = () => {
          timedOut = true;
          killGroup();
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const timer = setTimeout(() => {
          timedOut = true;
          killGroup();
        }, timeoutMs);

        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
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
          resolve({
            command: cmd,
            args,
            exitCode: code,
            timedOut,
            durationMs: Date.now() - startedAt,
            stdout: stdoutBuf.toString('utf8'),
            stderr: stderrBuf.toString('utf8'),
            truncated,
          });
        });
      });
    };

    return createEphemeralBaseSession({ runtime: 'node', workDirReal, execInSandbox });
  }
}

export class UnkernelSandboxExecutor implements SandboxExecutor {
  readonly runtime: SandboxRuntimeMode = 'unkernel';
  private readonly imageDir: string | undefined;
  private warnedNoImage = false;

  constructor(opts: { imageDir?: string } = {}) {
    this.imageDir = opts.imageDir;
  }

  async openSession(workDir: string): Promise<SandboxSession> {
    const workDirReal = resolveWorkDir(workDir);

    let vmPromise: Promise<{
      exec: (
        file: string,
        args?: string[],
        opts?: { cwd?: string; user?: string; env?: Record<string, string>; signal?: AbortSignal },
      ) => Promise<{
        stdout: string;
        stderr: string;
        exitCode: number;
      }>;
      stop(): void;
    }> | null = null;

    const getVm = async () => {
      if (!vmPromise) {
        vmPromise = (async () => {
          const uk = await import('unkernel/node');
          const support = await uk.checkSupport();
          if (!support.ok) {
            throw new Error(
              `unkernel Wasm Linux VM requires WebAssembly JSPI (${JSON.stringify(support)}). Run the worker on Node 24 or newer, or set SANDBOX_RUNTIME=node.`,
            );
          }
          // Boot the prebuilt image (Python and Node installed) with a throwaway overlay, so a
          // session cannot change the image or affect another session. Without a built image
          // the guest is a bare Alpine with no language runtimes.
          const image = await prepareUnkernelImage(this.imageDir);
          if (!image && !this.warnedNoImage) {
            this.warnedNoImage = true;
            console.warn(
              'unkernel sandbox image not found (SANDBOX_IMAGE_DIR): the guest has no Python or Node. ' +
                'Build it with `npm run build:sandbox-image`.',
            );
          }
          const kernel = await uk.createKernel({
            distro: image?.distro ?? (await uk.fetchDistro('alpine')),
            ...(image ? { disks: [await uk.openDisk(image.dataDisk, { snapshot: true })] } : {}),
            memoryMiB: 512,
            mounts: {
              '/workspace': uk.nodeFs(workDirReal),
            },
          });
          return kernel as unknown as {
            exec: (
              file: string,
              args?: string[],
              opts?: { cwd?: string; user?: string; env?: Record<string, string>; signal?: AbortSignal },
            ) => Promise<{
              stdout: string;
              stderr: string;
              exitCode: number;
            }>;
            stop(): void;
          };
        })();
      }
      return vmPromise;
    };

    const shellEscape = (token: string): string => `'${token.replace(/'/g, `'\\''`)}'`;

    const execInSandbox = async (
      cmd: string,
      args: string[],
      timeoutMs: number,
      signal?: AbortSignal,
    ): Promise<CommandRunResult> => {
      const startedAt = Date.now();
      const vm = await getVm();
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onExternalAbort = () => {
        timedOut = true;
        controller.abort();
      };
      signal?.addEventListener('abort', onExternalAbort, { once: true });

      try {
        const commandLine = [cmd, ...args].map(shellEscape).join(' ');
        // unkernel's exec(file, args, options) runs a program directly, so go through a shell.
        const res = await vm.exec('/bin/sh', ['-c', `cd /workspace && ${commandLine}`], {
          cwd: '/workspace',
          // The Alpine guest has no unprivileged account; the VM is the isolation boundary.
          user: 'root',
          env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/workspace', TMPDIR: '/tmp' },
          signal: controller.signal,
        });
        const stdoutFull = String(res.stdout ?? '');
        const stderrFull = String(res.stderr ?? '');
        const truncated =
          Buffer.byteLength(stdoutFull, 'utf8') > WORKSPACE_LIMITS.maxStdoutBytes ||
          Buffer.byteLength(stderrFull, 'utf8') > WORKSPACE_LIMITS.maxStdoutBytes;
        return {
          command: cmd,
          args,
          exitCode: typeof res.exitCode === 'number' ? res.exitCode : 0,
          timedOut,
          durationMs: Date.now() - startedAt,
          stdout: stdoutFull.slice(0, WORKSPACE_LIMITS.maxStdoutBytes),
          stderr: stderrFull.slice(0, WORKSPACE_LIMITS.maxStdoutBytes),
          truncated,
        };
      } catch (err) {
        if (timedOut) {
          return {
            command: cmd,
            args,
            exitCode: null,
            timedOut: true,
            durationMs: Date.now() - startedAt,
            stdout: '',
            stderr: `Command timed out after ${timeoutMs}ms inside unkernel VM.`,
            truncated: false,
          };
        }
        throw err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    };

    return createEphemeralBaseSession({
      runtime: 'unkernel',
      workDirReal,
      execInSandbox,
      onDisposeExtra: async () => {
        if (!vmPromise) return;
        const vm = await vmPromise.catch(() => null);
        if (!vm) return;
        vm.stop();
      },
    });
  }
}

export function createSandboxExecutor(
  runtime: SandboxRuntimeMode,
  opts: { imageDir?: string } = {},
): SandboxExecutor {
  if (runtime === 'node') {
    return new NodeSandboxExecutor();
  }
  return new UnkernelSandboxExecutor(opts);
}
