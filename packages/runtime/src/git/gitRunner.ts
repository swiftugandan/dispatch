import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';

/** Credentials for one repository, kept out of URLs and command lines. */
export interface GitAuth {
  username: string;
  password: string;
}

export class GitCommandError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'GitCommandError';
  }
}

/** Paths Dispatch never commits, whatever the repository's own ignore rules say. */
export const DISPATCH_EXCLUDES = [
  'node_modules/',
  '__pycache__/',
  '*.pyc',
  '.venv/',
  'venv/',
  '.pytest_cache/',
  '.mypy_cache/',
  '.DS_Store',
  'dist/',
  'build/',
  '.cache/',
  // npm's cache and debug logs, which land in the project when HOME is the working directory.
  '.npm/',
  'npm-debug.log*',
  'script.py',
  'script.mjs',
  'script.ts',
];

/**
 * Runs git for Dispatch on the host, never inside a sandbox.
 *
 * Every call is isolated from the machine it runs on and from repository content:
 * - no system or global config, and a private HOME, so the host's git setup cannot leak in;
 * - hooks point at an empty directory, so a repository cannot run code on the worker;
 * - symlinks are checked out as plain files, and only the host's scheme is allowed;
 * - credentials travel as an HTTP header in the environment, never in a URL or argv.
 */
export class GitRunner {
  readonly gitDir: string;
  readonly workTree: string | null;
  private readonly env: NodeJS.ProcessEnv;
  /**
   * Commands on one repository run one at a time. A progress save and an agent's git_diff can
   * overlap in time, and two git processes that both take index.lock fail.
   */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: {
    gitDir: string;
    workTree?: string | null;
    homeDir: string;
    auth?: GitAuth | null;
    allowedScheme: 'http' | 'https' | 'file';
    author?: { name: string; email: string };
  }) {
    this.gitDir = opts.gitDir;
    this.workTree = opts.workTree ?? null;
    const hooksDir = path.join(opts.homeDir, 'no-hooks');
    const excludesFile = path.join(opts.homeDir, 'dispatch-excludes');
    fs.mkdirSync(hooksDir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(excludesFile)) {
      fs.writeFileSync(excludesFile, `${DISPATCH_EXCLUDES.join('\n')}\n`, { mode: 0o600 });
    }

    const config: Array<[string, string]> = [
      ['core.hooksPath', hooksDir],
      ['core.symlinks', 'false'],
      ['core.excludesFile', excludesFile],
      ['core.autocrlf', 'false'],
      ['core.fsmonitor', 'false'],
      ['commit.gpgsign', 'false'],
      ['init.defaultBranch', 'main'],
      ['protocol.allow', 'never'],
      [`protocol.${opts.allowedScheme}.allow`, 'always'],
      ['advice.detachedHead', 'false'],
      ['fetch.recurseSubmodules', 'false'],
      ['submodule.recurse', 'false'],
      ['gc.auto', '0'],
      ['merge.conflictStyle', 'merge'],
      ['user.name', opts.author?.name ?? 'Dispatch'],
      ['user.email', opts.author?.email ?? 'dispatch@dispatch.local'],
    ];
    if (opts.auth) {
      const basic = Buffer.from(`${opts.auth.username}:${opts.auth.password}`).toString('base64');
      config.push(['http.extraHeader', `Authorization: Basic ${basic}`]);
    }

    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: opts.homeDir,
      XDG_CONFIG_HOME: opts.homeDir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '/bin/false',
      GIT_DIR: opts.gitDir,
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      GIT_CONFIG_COUNT: String(config.length),
    };
    if (this.workTree) env.GIT_WORK_TREE = this.workTree;
    config.forEach(([key, value], i) => {
      env[`GIT_CONFIG_KEY_${i}`] = key;
      env[`GIT_CONFIG_VALUE_${i}`] = value;
    });
    this.env = env;
  }

  /** Runs git and returns stdout. Throws `GitCommandError` on a non-zero exit. */
  run(
    args: string[],
    opts: { input?: string; allowExitCodes?: number[]; timeoutMs?: number; env?: Record<string, string> } = {},
  ): Promise<string> {
    const result = this.queue.then(() => this.exec(args, opts));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private exec(
    args: string[],
    opts: { input?: string; allowExitCodes?: number[]; timeoutMs?: number; env?: Record<string, string> },
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        'git',
        args,
        {
          env: opts.env ? { ...this.env, ...opts.env } : this.env,
          cwd: this.workTree ?? this.gitDir,
          maxBuffer: 64 * 1024 * 1024,
          timeout: opts.timeoutMs ?? 120_000,
          encoding: 'utf8',
        },
        (err, stdout, stderr) => {
          if (err) {
            const code = typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : null;
            if (code !== null && opts.allowExitCodes?.includes(code)) {
              resolve(stdout);
              return;
            }
            reject(
              new GitCommandError(
                `git ${args[0]} failed: ${(stderr || err.message).trim().slice(0, 600)}`,
                args,
                code,
                stderr,
              ),
            );
            return;
          }
          resolve(stdout);
        },
      );
      if (opts.input !== undefined) {
        child.stdin?.end(opts.input);
      }
    });
  }
}

export function schemeOf(url: string): 'http' | 'https' | 'file' {
  if (url.startsWith('https://')) return 'https';
  if (url.startsWith('http://')) return 'http';
  if (url.startsWith('file://') || url.startsWith('/')) return 'file';
  throw new Error(`Unsupported git remote scheme: ${url.split(':')[0]}`);
}
