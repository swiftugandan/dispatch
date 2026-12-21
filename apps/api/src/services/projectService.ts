import crypto from 'crypto';
import {
  AppError,
  DEFAULT_PROJECT_LIMITS,
  type ProjectDTO,
  type ProjectKind,
  type ProjectLimitsDTO,
  type LandMode,
} from '@dispatch/contracts';
import type { DatabaseStore, ProjectRecord } from '@dispatch/db';
import { isProbablyBinary, logger, type ServerConfig } from '@dispatch/platform';
import type {
  ChangedFile,
  CommitInfo,
  CommitStatus,
  ProjectService,
  TemporalOrchestrator,
  TreeEntry,
} from '@dispatch/runtime';

export interface ProjectApiServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  projects: ProjectService | null;
  temporal: TemporalOrchestrator | null;
}

/** Largest file the Changes and Browse views show as text. */
const MAX_PREVIEW_BYTES = 512 * 1024;

export interface FileVersions {
  path: string;
  binary: boolean;
  tooLarge: boolean;
  before: string | null;
  after: string | null;
}

export interface TaskChanges {
  projectId: string;
  base: string | null;
  head: string | null;
  prUrl: string | null;
  files: ChangedFile[];
  checks: CommitStatus[];
}

const log = logger.child({ component: 'project-api' });

/**
 * Projects as people see them: their settings, their history and files, and each task's change.
 * Everything is read from the code host; the API keeps no copy of any file.
 */
export class ProjectApiService {
  constructor(private readonly deps: ProjectApiServiceDeps) {}

  get enabled(): boolean {
    return Boolean(this.deps.db && this.deps.projects);
  }

  private require(): { db: DatabaseStore; projects: ProjectService } {
    const { db, projects } = this.deps;
    if (!db) throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'PostgreSQL is not configured.');
    if (!projects) {
      throw new AppError(503, 'CODE_HOST_NOT_CONFIGURED', 'No code host is configured for projects.');
    }
    return { db, projects };
  }

  private requireTemporal(): TemporalOrchestrator {
    if (!this.deps.temporal) {
      throw new AppError(503, 'EXECUTION_ENGINE_UNAVAILABLE', 'Temporal is not configured.');
    }
    return this.deps.temporal;
  }

  private async project(ownerId: string, projectId: string): Promise<ProjectRecord> {
    const { db } = this.require();
    const project = await db.getProject(ownerId, projectId);
    if (!project) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    return project;
  }

  async list(ownerId: string): Promise<ProjectDTO[]> {
    return (await this.listRecords(ownerId)).map((p) => this.toDTO(p));
  }

  toDTO(project: ProjectRecord): ProjectDTO {
    return this.require().projects.toDTO(project);
  }

  pullRequestUrl(project: ProjectRecord | undefined, prNumber: number | null | undefined): string | null {
    if (!project || !this.deps.projects) return null;
    return this.deps.projects.pullRequestUrl(project, prNumber);
  }

  /** The owner's projects. An unreachable code host yields none rather than failing the board. */
  async listRecords(ownerId: string): Promise<ProjectRecord[]> {
    if (!this.enabled) return [];
    try {
      return await this.require().projects.list(ownerId);
    } catch (err) {
      log.warn('project_list_failed', { error: err, ownerId });
      return [];
    }
  }

  async create(ownerId: string, input: { name: string; kind: ProjectKind }): Promise<ProjectDTO> {
    const { projects } = this.require();
    await projects.ensureDefault(ownerId);
    const created = await projects.create(ownerId, { name: input.name, kind: input.kind });
    return projects.toDTO(created);
  }

  async update(
    ownerId: string,
    projectId: string,
    patch: {
      name?: string;
      kind?: ProjectKind;
      landMode?: LandMode;
      requiredChecks?: string[];
      limits?: Partial<ProjectLimitsDTO>;
    },
  ): Promise<ProjectDTO> {
    const { db, projects } = this.require();
    const current = await this.project(ownerId, projectId);
    const updated = await db.updateProject(ownerId, projectId, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.landMode !== undefined ? { landMode: patch.landMode } : {}),
      ...(patch.requiredChecks !== undefined
        ? { requiredChecks: Array.from(new Set(patch.requiredChecks.map((c) => c.trim()).filter(Boolean))) }
        : {}),
      ...(patch.limits !== undefined
        ? { limits: { ...DEFAULT_PROJECT_LIMITS, ...current.limits, ...patch.limits } }
        : {}),
    });
    if (!updated) throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    if (patch.requiredChecks !== undefined) await projects.applyHostSettings(updated);
    return projects.toDTO(updated);
  }

  async history(ownerId: string, projectId: string): Promise<CommitInfo[]> {
    const { projects } = this.require();
    const project = await this.project(ownerId, projectId);
    return projects.codeHost.listCommits(project.repo, project.defaultBranch, 40);
  }

  /** The project's files on its default branch, or at `ref`, such as a task's latest checkpoint. */
  async tree(ownerId: string, projectId: string, ref?: string): Promise<TreeEntry[]> {
    const { projects } = this.require();
    const project = await this.project(ownerId, projectId);
    return projects.codeHost.readTree(project.repo, ref ?? project.defaultBranch);
  }

  async file(ownerId: string, projectId: string, filePath: string, ref?: string): Promise<FileVersions> {
    const { projects } = this.require();
    const project = await this.project(ownerId, projectId);
    const bytes = await projects.codeHost.readFile(project.repo, ref ?? project.defaultBranch, filePath);
    if (!bytes) throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
    return toVersions(filePath, null, bytes);
  }

  async taskChanges(ownerId: string, taskId: string): Promise<TaskChanges> {
    const { db, projects } = this.require();
    const task = await db.getTask(ownerId, taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    const project = await projects.projectForTask(ownerId, task);
    const git = await db.getTaskGit(ownerId, taskId);
    const head = git?.wipSha ?? git?.branchSha ?? (git?.landState === 'landed' ? git.mergeCommitSha : null) ?? null;
    const base = git?.baseSha ?? null;
    const published = git?.branchSha ?? null;
    const [files, checks] = await Promise.all([
      head && base ? projects.codeHost.compare(project.repo, base, head) : Promise.resolve([]),
      published && git?.prNumber ? projects.codeHost.listStatuses(project.repo, published) : Promise.resolve([]),
    ]);
    return {
      projectId: project.id,
      base,
      head,
      prUrl: projects.pullRequestUrl(project, git?.prNumber),
      files,
      checks,
    };
  }

  async taskFile(ownerId: string, taskId: string, filePath: string): Promise<FileVersions> {
    const { projects } = this.require();
    const changes = await this.taskChanges(ownerId, taskId);
    if (!changes.head || !changes.base) throw new AppError(404, 'NO_CHANGES', 'This task has no changes yet.');
    const project = await this.project(ownerId, changes.projectId);
    const entry = changes.files.find((f) => f.path === filePath);
    if (!entry) throw new AppError(404, 'FILE_NOT_FOUND', 'This task did not change that file.');
    const [before, after] = await Promise.all([
      entry.status === 'added'
        ? Promise.resolve(null)
        : projects.codeHost.readFile(project.repo, changes.base, entry.previousPath ?? filePath),
      entry.status === 'deleted' ? Promise.resolve(null) : projects.codeHost.readFile(project.repo, changes.head, filePath),
    ]);
    return toVersions(filePath, before, after);
  }

  async review(ownerId: string, taskId: string, verdict: 'approve' | 'revise', notes: string): Promise<void> {
    const { db } = this.require();
    const task = await db.getTask(ownerId, taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    await this.requireTemporal().signalTask(ownerId, taskId, 'reviewSignal', {
      verdict,
      by: 'person',
      notes,
      redispatch: verdict === 'revise' && task.assigneeId !== 'none',
      ...(task.assigneeId !== 'none' ? { assigneeId: task.assigneeId } : {}),
    });
  }

  async retry(ownerId: string, taskId: string): Promise<{ runId: string }> {
    const { db } = this.require();
    const task = await db.getTask(ownerId, taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    if (task.assigneeId === 'none') {
      throw new AppError(400, 'TASK_UNASSIGNED', 'Assign a specialist before retrying.');
    }
    const git = await db.getTaskGit(ownerId, taskId);
    const runId = `run_${crypto.randomBytes(10).toString('hex')}`;
    await this.requireTemporal().signalTask(ownerId, taskId, 'runTurnSignal', {
      runId,
      actorId: task.assigneeId,
      reason: {
        kind: 'revision',
        notes: git?.needsPersonReason
          ? `A person asked you to try again. What stopped the last attempts: ${git.needsPersonReason}`
          : 'A person asked you to try again.',
      },
    });
    return { runId };
  }

  async discard(ownerId: string, taskId: string): Promise<void> {
    const { db } = this.require();
    const task = await db.getTask(ownerId, taskId);
    if (!task) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    await this.requireTemporal().signalTask(ownerId, taskId, 'discardSignal', undefined);
  }

  /**
   * Handles a code host webhook. The signature is checked against the raw body; the event is
   * routed to the task it concerns, whose workflow then reads the pull request itself. Payload
   * content is never trusted beyond finding the task.
   */
  async handleWebhook(headers: Record<string, string | string[] | undefined>, rawBody: Buffer): Promise<void> {
    const { config, db, projects, temporal } = this.deps;
    if (!db || !projects || !temporal || !config.webhookSecret) {
      throw new AppError(404, 'NOT_FOUND', 'Webhooks are not configured.');
    }
    const header = (name: string) => {
      const value = headers[name];
      return Array.isArray(value) ? value[0] : value;
    };
    const provided =
      header('x-forgejo-signature') ??
      header('x-gitea-signature') ??
      header('x-hub-signature-256')?.replace(/^sha256=/, '');
    const expected = crypto.createHmac('sha256', config.webhookSecret).update(rawBody).digest('hex');
    if (
      !provided ||
      provided.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'))
    ) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook signature does not match.');
    }

    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as Record<string, any>;
    } catch {
      throw new AppError(400, 'INVALID_PAYLOAD', 'Webhook body is not JSON.');
    }
    const repo = typeof payload.repository?.full_name === 'string' ? payload.repository.full_name : '';
    if (!repo) return;
    const project = await db.findProjectByRepo(projects.codeHost.kind, repo);
    if (!project) return;

    const pushedRef = typeof payload.ref === 'string' ? payload.ref : '';
    if (pushedRef === `refs/heads/${project.defaultBranch}`) {
      // The project moved: every open change in it may now conflict or need its checks re-read.
      const open = await db.listOpenProjectTasks(project.ownerId, project.id);
      await Promise.all(
        open.map((t) => temporal.signalRunningTask(project.ownerId, t.id, 'hostEventSignal', undefined).catch(() => false)),
      );
      return;
    }

    const branch =
      payload.pull_request?.head?.ref ??
      // GitHub check runs name the pull requests they belong to.
      payload.check_run?.pull_requests?.[0]?.head?.ref ??
      (pushedRef.startsWith('refs/heads/') ? pushedRef.slice('refs/heads/'.length) : undefined) ??
      payload.branches?.[0]?.name;
    const prNumber = payload.pull_request?.number ?? (payload.issue?.pull_request ? payload.issue.number : undefined);
    const taskId = await db.findTaskByChange(project.id, {
      ...(typeof branch === 'string' ? { branch } : {}),
      ...(typeof prNumber === 'number' && typeof branch !== 'string' ? { prNumber } : {}),
    });
    if (!taskId) return;
    const delivered = await temporal.signalRunningTask(project.ownerId, taskId, 'hostEventSignal', undefined);
    log.debug('webhook_routed', { repo, taskId, delivered });
  }
}

function toVersions(filePath: string, before: Buffer | null, after: Buffer | null): FileVersions {
  const sample = after ?? before;
  const binary = sample ? isProbablyBinary(sample) : false;
  const tooLarge = (before?.length ?? 0) > MAX_PREVIEW_BYTES || (after?.length ?? 0) > MAX_PREVIEW_BYTES;
  if (binary || tooLarge) return { path: filePath, binary, tooLarge, before: null, after: null };
  return {
    path: filePath,
    binary: false,
    tooLarge: false,
    before: before ? before.toString('utf8') : null,
    after: after ? after.toString('utf8') : null,
  };
}
