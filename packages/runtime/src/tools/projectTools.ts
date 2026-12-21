import type { FxTool } from 'libfx/node';
import { clampString } from '../sse.js';

/**
 * What a worker can learn about, and say about, the project change it is making. The worker
 * activity implements this against the task's git checkout; the tools stay free of git details.
 */
export interface ProjectToolContext {
  projectName: string;
  /** Short status of the files this task has changed so far. */
  status(): Promise<string>;
  /** Unified diff of this task's change against the project's current state. */
  diff(): Promise<string>;
  /** Recent history of the project's default branch. */
  log(): Promise<string>;
  /** Files that still hold conflict markers from merging in the project's latest state. */
  conflicts(): Promise<string[]>;
  /** Other open tasks in the project and the files they touch. */
  activity(): Promise<Array<{ code: string; title: string; assignee: string; paths: string[] }>>;
  setChangeSummary(summary: string): Promise<void>;
}

export function buildProjectTools(
  ctx: ProjectToolContext,
  onProgress: (status: string) => void,
): FxTool[] {
  const safe =
    <T,>(fn: () => Promise<T>) =>
    async () => {
      try {
        return await fn();
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    };

  return [
    {
      name: 'git_status',
      description:
        'List the files this task has added, changed or deleted so far, compared with the project.',
      idempotent: true,
      inputSchema: { type: 'object', properties: {} },
      execute: safe(async () => {
        const status = await ctx.status();
        return { status: status.trim() || '(no changes yet)' };
      }),
    },
    {
      name: 'git_diff',
      description:
        'Show the full change this task makes to the project, as a unified diff. Use it to review your own work before you submit.',
      idempotent: true,
      inputSchema: { type: 'object', properties: {} },
      execute: safe(async () => {
        onProgress('Reviewing changes');
        const diff = await ctx.diff();
        return { diff: diff.trim() || '(no changes yet)' };
      }),
    },
    {
      name: 'git_log',
      description: 'Show recent history of the project: who changed what, newest first.',
      idempotent: true,
      inputSchema: { type: 'object', properties: {} },
      execute: safe(async () => ({ log: (await ctx.log()).trim() || '(no history)' })),
    },
    {
      name: 'list_conflicts',
      description:
        'List files that still contain conflict markers (<<<<<<< ======= >>>>>>>) from merging in the project’s latest state. Edit each file to keep the right content and remove every marker.',
      idempotent: true,
      inputSchema: { type: 'object', properties: {} },
      execute: safe(async () => {
        const files = await ctx.conflicts();
        return { files, resolved: files.length === 0 };
      }),
    },
    {
      name: 'list_project_activity',
      description:
        'List other open tasks in this project and the files they are changing, so you can avoid editing the same lines at the same time.',
      idempotent: true,
      inputSchema: { type: 'object', properties: {} },
      execute: safe(async () => ({ tasks: await ctx.activity() })),
    },
    {
      name: 'set_change_summary',
      description:
        'Describe your change to the project in a few plain sentences: what changed and why. It becomes the description of the change that lands.',
      idempotent: true,
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Plain description of the change (max 2000 chars).' },
        },
        required: ['summary'],
      },
      execute: async (input: Record<string, unknown>) => {
        const summary = clampString(input?.summary, 2000).trim();
        if (!summary) return { error: 'The summary cannot be empty.' };
        try {
          await ctx.setChangeSummary(summary);
          return { saved: true };
        } catch (err) {
          return { error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  ];
}
