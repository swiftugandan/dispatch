export const WORKSPACE_LIMITS = {
  maxFileWriteBytes: 256 * 1024, // 256 KB per file write
  maxPreviewBytes: 128 * 1024, // 128 KB preview read
  maxStdoutBytes: 64 * 1024,
  defaultTimeoutMs: 10_000,
  // Long enough for a project's own test suite, which often starts a process per test.
  maxTimeoutMs: 120_000,
  maxArgs: 48,
} as const;

export const ALLOWED_COMMAND_LIST: string[] = [
  'basename',
  'bun',
  'cat',
  'cp',
  'date',
  'diff',
  'dirname',
  'echo',
  'find',
  'gcc',
  'grep',
  'head',
  'jq',
  'ls',
  'mkdir',
  'mv',
  'node',
  'pwd',
  'python3',
  'rm',
  'sort',
  'stat',
  'tail',
  'test',
  'touch',
  'uname',
  'uniq',
  'wc',
];

const TASK_ID_RE = /^[a-zA-Z0-9_-]{1,96}$/;

export function assertValidTaskId(taskId: string): string {
  const clean = taskId.trim();
  if (!TASK_ID_RE.test(clean)) {
    throw new Error('Invalid task identifier for workspace.');
  }
  return clean;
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

export type SandboxLanguage = 'python' | 'javascript' | 'typescript';
