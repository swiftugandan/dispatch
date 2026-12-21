import type { FxTool } from 'libfx/node';
import { WORKSPACE_LIMITS, type SandboxLanguage } from '@dispatch/contracts';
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
        'List the files in the project checkout you are working in, with byte sizes.',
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
        'Read a text file from the project checkout (relative path only).',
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
        'Create or overwrite a file in the project checkout. Your changes are saved to the task branch automatically and appear in the card’s Changes tab. The project limits how many files and bytes one task may change.',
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
      description: 'Delete a file or folder in the project checkout. The deletion becomes part of this task’s change.',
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
        `Run a scratch JavaScript, TypeScript, or Python script inside this task’s isolated sandbox, from the project folder so it can import project code. The script file is removed afterwards and never becomes part of the project; use write_file for files that belong to it. Secrets are scrubbed and runs are capped at ${WORKSPACE_LIMITS.maxTimeoutMs / 1000}s.`,
      idempotent: false,
      inputSchema: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['python', 'javascript', 'typescript'] },
          code: { type: 'string', description: 'Complete runnable source code.' },
          filename: { type: 'string', description: 'Optional relative filename, e.g. analyze.ts' },
          timeoutMs: {
            type: 'number',
            description: `Optional timeout in milliseconds (500–${WORKSPACE_LIMITS.maxTimeoutMs}); default ${WORKSPACE_LIMITS.defaultTimeoutMs}. Give a test suite a longer one.`,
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
      description:
        session.runtime === 'unkernel'
          ? 'Run a command in the sandbox VM (Alpine Linux, no network), with the project checkout as its working directory. Installed: node 24 (runs .ts files directly), npm, tsc (TypeScript 5, with Node types for every project), python3, jq and the usual shell tools. npm cannot download packages, so use what is installed.'
          : 'Run an allowlisted command in the sandbox, with the project checkout as its working directory.',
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
            description: `Optional timeout in milliseconds (500–${WORKSPACE_LIMITS.maxTimeoutMs}); default ${WORKSPACE_LIMITS.defaultTimeoutMs}. Give a test suite a longer one.`,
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
