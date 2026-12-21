import type { FxTool } from 'libfx/node';
import type { SandboxLanguage } from '@dispatch/contracts';
import type { SandboxSession } from '../sandboxExecutor.js';
import { clampString } from '../sse.js';

export function buildWorkspaceTools(
  session: SandboxSession,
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
      execute: async () => {
        try {
          return await session.listFiles();
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'read_file',
      description:
        'Read a text file from this task’s isolated compute workspace (relative path only).',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative path inside the workspace, e.g. src/app.ts or notes.md',
          },
        },
        required: ['path'],
      },
      execute: async (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        try {
          onProgress(`Reading ${relPath}`);
          return await session.readFile(relPath);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'write_file',
      description:
        'Create or overwrite a file in this task’s isolated compute workspace (max 256 KB per file, 5 MB total). Artifacts sync to object storage and appear in the card’s Files tab.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Relative path inside workspace, e.g. analysis.ts or report.json',
          },
          content: { type: 'string', description: 'UTF-8 file contents.' },
        },
        required: ['path', 'content'],
      },
      execute: async (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        const content =
          typeof input?.content === 'string' ? input.content : String(input?.content ?? '');
        try {
          onProgress(`Writing ${relPath}`);
          return await session.writeFile(relPath, content);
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
      execute: async (input: Record<string, unknown>) => {
        const relPath = clampString(input?.path, 240);
        try {
          onProgress(`Removing ${relPath}`);
          return await session.deleteFile(relPath);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    {
      name: 'run_code',
      description:
        'Write and execute JavaScript, TypeScript, or Python code inside this task’s isolated sandbox VM/runtime. Secrets are scrubbed and runs are capped at 20s.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['python', 'javascript', 'typescript'] },
          code: { type: 'string', description: 'Complete runnable source code.' },
          filename: { type: 'string', description: 'Optional relative filename, e.g. analyze.ts' },
          timeoutMs: {
            type: 'number',
            description: 'Optional timeout in milliseconds (500–20000).',
          },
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
          onProgress(`Running ${rawLang} in ${session.runtime} sandbox`);
          return await session.runCode(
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
      description: 'Execute an allowlisted command inside this task’s isolated workspace sandbox.',
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Executable name from the allowlist or ./binary.',
          },
          args: {
            type: 'array',
            items: { type: 'string' },
            description: 'Command arguments array.',
          },
          timeoutMs: {
            type: 'number',
            description: 'Optional timeout in milliseconds (500–20000).',
          },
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
          return await session.runCommand(command, args, timeoutMs, signal);
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  ];
}
