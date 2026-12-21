import { ACTOR_ROSTER, type ActorId, type BoardTaskDTO, type LogKind } from '@dispatch/contracts';
import type { DatabaseStore, ProjectRecord, TaskGitRecord } from '@dispatch/db';
import type { CoordinationStore, ServerConfig } from '@dispatch/platform';
import {
  TaskWorkspace,
  taskBranchName,
  type CodeHost,
  type McpVaultStore,
  type ProjectService,
  type SandboxExecutor,
  type TemporalOrchestrator,
} from '@dispatch/runtime';

export interface AgentActivityDeps {
  config: ServerConfig;
  db: DatabaseStore;
  coord: CoordinationStore;
  vault: McpVaultStore;
  sandbox: SandboxExecutor;
  /** Null when no code host is configured: agents then work in a throwaway folder. */
  projects: ProjectService | null;
  temporal: TemporalOrchestrator;
}

/** Redis keys shared with the API: which run a task is executing, and who may read a run stream. */
export const activeRunKey = (ownerId: string, taskId: string) => `dispatch:active:${ownerId}:${taskId}`;
export const runMetaKey = (runId: string) => `dispatch:run:meta:${runId}`;
export const RUN_KEY_TTL_SECONDS = 3600;

/**
 * The task a task builds on. `open` while it has not landed: the task branches from its branch and
 * its pull request targets that branch. `gone` when it was discarded or deleted, which leaves the
 * dependent task's change resting on work that will not land.
 */
export interface TaskDependency {
  taskId: string;
  code: string;
  state: 'open' | 'landed' | 'gone';
  /** Its published branch, while it has one. */
  branch: string | null;
  prNumber: number | null;
}

export interface TaskContext {
  task: BoardTaskDTO;
  project: ProjectRecord;
  git: TaskGitRecord;
  host: CodeHost;
  dependency: TaskDependency | null;
}

export async function loadTaskContext(
  deps: AgentActivityDeps,
  ownerId: string,
  taskId: string,
): Promise<TaskContext | null> {
  if (!deps.projects) return null;
  const task = await deps.db.getTask(ownerId, taskId);
  if (!task) return null;
  const project = await deps.projects.projectForTask(ownerId, task);
  const git = await deps.db.getTaskGit(ownerId, taskId);
  if (!git) return null;
  return { task, project, git, host: deps.projects.codeHost, dependency: await loadDependency(deps, ownerId, git) };
}

async function loadDependency(
  deps: AgentActivityDeps,
  ownerId: string,
  git: TaskGitRecord,
): Promise<TaskDependency | null> {
  if (!git.dependsOnTaskId) return null;
  const [task, depGit] = await Promise.all([
    deps.db.getTask(ownerId, git.dependsOnTaskId),
    deps.db.getTaskGit(ownerId, git.dependsOnTaskId),
  ]);
  if (!task || !depGit) return { taskId: git.dependsOnTaskId, code: '', state: 'gone', branch: null, prNumber: null };
  const state = depGit.landState === 'landed' ? 'landed' : depGit.landState === 'discarded' ? 'gone' : 'open';
  return {
    taskId: task.id,
    code: task.code,
    state,
    branch: depGit.branchSha ? depGit.branch : null,
    prNumber: depGit.prNumber,
  };
}

/**
 * The branch a task's pull request should target: the branch of an open task it builds on, else
 * the project's default branch.
 */
export function targetBranch(ctx: TaskContext): string {
  return ctx.dependency?.state === 'open' && ctx.dependency.branch ? ctx.dependency.branch : ctx.project.defaultBranch;
}

export function agentAuthor(actorId: ActorId): { name: string; email: string } {
  const actor = ACTOR_ROSTER[actorId];
  return { name: `${actor.name} (Dispatch)`, email: `${actorId}@agents.dispatch.invalid` };
}

/** Opens a fresh checkout of the task's project in scratch space. The caller disposes it. */
export async function openTaskWorkspace(
  deps: AgentActivityDeps,
  ctx: TaskContext,
  actorId: ActorId,
): Promise<TaskWorkspace> {
  const remote = await ctx.host.gitRemote(ctx.project.repo);
  return TaskWorkspace.open({
    scratchDir: deps.config.scratchDir,
    remoteUrl: remote.url,
    auth: remote.auth,
    defaultBranch: ctx.project.defaultBranch,
    branch: ctx.git.branch ?? taskBranchName(ctx.task.code),
    extraBranches: ctx.dependency?.branch ? [ctx.dependency.branch] : [],
    taskId: ctx.task.id,
    author: agentAuthor(actorId),
  });
}

export async function publishTask(deps: AgentActivityDeps, ownerId: string, taskId: string): Promise<void> {
  await deps.coord.publishBoardEvent(ownerId, { type: 'task_updated', taskId }).catch(() => {});
}

export async function logTask(
  deps: AgentActivityDeps,
  ownerId: string,
  taskId: string,
  entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
): Promise<void> {
  await deps.db.appendTaskLog(ownerId, taskId, entry).catch(() => undefined);
  await deps.coord.publishBoardEvent(ownerId, { type: 'task_log_added', taskId }).catch(() => {});
}

export async function clearActiveRunIfOwned(
  coord: CoordinationStore,
  ownerId: string,
  taskId: string,
  runId: string,
): Promise<void> {
  const key = activeRunKey(ownerId, taskId);
  const raw = await coord.get(key).catch(() => null);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as { runId?: string };
    if (parsed.runId && parsed.runId !== runId) return;
  } catch {
    // Malformed entry: remove it.
  }
  await coord.del(key).catch(() => {});
}
