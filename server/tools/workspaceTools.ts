import type { FxTool } from 'libfx/node';
import {
  deleteWorkspaceFile,
  listWorkspaceFiles,
  readWorkspaceFile,
  runSandboxCode,
  runSandboxCommand,
  writeWorkspaceFile,
  type SandboxLanguage,
} from '../workspaceSandbox.ts';
import { clampString } from '../runtime/sse.ts';

export function buildWorkspaceTools(
  ownerId: string,
  taskId: string,
  onProgress: (status: string) => void,
  signal?: AbortSignal,
): FxTool[] {
  return [
    {
      name: 'list_files',
      description:
        'List all files inside this task’s isolated compute workspace (with byte sizes and quota usage).',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {},
      },
      execute: () => {
        try {
          return listWorkspaceFiles(ownerId, taskId);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'read_file',
      description: 'Read a text file from this task’s isolated compute workspace (relative path only).',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside the workspace, e.g. src/app.py or notes.md' },
        },
        required: ['path'],
      },
      execute: (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        try {
          onProgress(`Reading ${relPath}`);
          return readWorkspaceFile(ownerId, taskId, relPath);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'write_file',
      description:
        'Create or overwrite a file in this task’s isolated compute workspace (max 256 KB per file, 5 MB total). Artifacts appear automatically in the card’s Files tab for the user to inspect and download.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside workspace, e.g. analysis.py or report.json' },
          content: { type: 'string', description: 'UTF-8 file contents.' },
        },
        required: ['path', 'content'],
      },
      execute: (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        const content = typeof input?.content === 'string' ? input.content : String(input?.content ?? '');
        try {
          onProgress(`Writing ${relPath}`);
          return writeWorkspaceFile(ownerId, taskId, relPath, content);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'delete_file',
      description: 'Delete a file or subdirectory inside this task’s isolated compute workspace.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path inside workspace.' },
        },
        required: ['path'],
      },
      execute: (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        try {
          onProgress(`Removing ${relPath}`);
          return deleteWorkspaceFile(ownerId, taskId, relPath);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'run_code',
      description:
        'Write and execute Python, JavaScript (Node), or TypeScript (Bun) code inside this task’s isolated compute sandbox. Environment secrets are scrubbed and runs are capped at 20s.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['python', 'javascript', 'typescript'] },
          code: { type: 'string', description: 'Complete runnable source code.' },
          filename: { type: 'string', description: 'Optional relative filename, e.g. analyze.py' },
          timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (500–20000).' },
        },
        required: ['language', 'code'],
      },
      execute: async (input: Record<string, unknown>) => {
        const rawLang = String(input?.language ?? '');
        if (rawLang !== 'python' && rawLang !== 'javascript' && rawLang !== 'typescript') {
          return { error: 'language must be python, javascript, or typescript.' };
        }
        const code = typeof input?.code === 'string' ? input.code : String(input?.code ?? '');
        const filename = typeof input?.filename === 'string' ? input.filename : undefined;
        const timeoutMs = typeof input?.timeoutMs === 'number' ? input.timeoutMs : undefined;
        try {
          onProgress(`Running ${rawLang} in sandbox`);
          return await runSandboxCode(
            ownerId,
            taskId,
            rawLang as SandboxLanguage,
            code,
            filename,
            timeoutMs,
            signal,
          );
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'run_command',
      description:
        'Execute an allowlisted command directly (no shell) inside this task’s isolated workspace. Available: node, python3, bun, gcc, ls, cat, wc, head, tail, grep, find (without -exec), mkdir, cp, mv, rm, echo, pwd, date, uname, diff, sort, uniq, sed, awk, jq, touch, stat, test, basename, dirname, or ./<local_binary>.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Executable name from the allowlist or ./binary.' },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Command arguments array (no shell pipes or redirects).',
          },
          timeoutMs: { type: 'number', description: 'Optional timeout in milliseconds (500–20000).' },
        },
        required: ['command'],
      },
      execute: async (input: Record<string, unknown>) => {
        const command = clampString(input?.command, 120);
        const args = Array.isArray(input?.args)
          ? input.args.map((a) => clampString(a, 1000))
          : [];
        const timeoutMs = typeof input?.timeoutMs === 'number' ? input.timeoutMs : undefined;
        try {
          onProgress(`Running ${command} ${args.slice(0, 2).join(' ')}`.trim());
          return await runSandboxCommand(ownerId, taskId, command, args, timeoutMs, signal);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  ];
}
