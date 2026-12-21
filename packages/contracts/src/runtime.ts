import type { AssigneeId, ColumnId, PriorityLevel, WorkerActorId } from './domain.js';

export interface ApiErrorDetail {
  path: string;
  message: string;
}

export interface ApiErrorEnvelope {
  ok: false;
  error: string;
  code: string;
  details?: ApiErrorDetail[];
}

export type ChiefBoardMutation =
  | {
      type: 'create_task';
      tempId: string;
      code: string;
      title: string;
      description: string;
      priority: PriorityLevel;
      assigneeId: AssigneeId;
      column: ColumnId;
      chiefNotes: string;
      dispatchImmediately: boolean;
      /** Project the task's changes go to; the owner's default project when absent. */
      projectId?: string;
      /** A task this one builds on (its id, or the tempId of a task created in the same turn). */
      dependsOn?: string;
      /** Other open tasks already changing the paths this one will likely touch. */
      overlapWarning?: string;
      /** The plan card this task is a step of (its id, or a tempId from the same turn). */
      parentTaskId?: string;
      /** What the card says while it waits, when the default would mislead. */
      liveStatus?: string;
    }
  | {
      /**
       * Changes a plan while it runs. New steps arrive as create_task mutations in the same turn;
       * this records why, edits or drops steps that have not started, and re-points what waited
       * on a dropped step.
       */
      type: 'revise_plan';
      taskId: string;
      reason: string;
      updates: Array<{
        taskId: string;
        title?: string;
        description?: string;
        assigneeId?: WorkerActorId;
        /** The step it now waits for (id or tempId); null to start without waiting. */
        dependsOn?: string | null;
        liveStatus?: string;
      }>;
      removals: Array<{ taskId: string; code: string }>;
      /** Steps that can start now, because nothing they wait for is still open. */
      startNow: string[];
      added: string[];
    }
  | {
      /** Marks a card as a plan whose steps were created in the same turn. */
      type: 'plan_task';
      /** The plan card: its id, or the tempId of a card created in the same turn. */
      taskId: string;
      summary: string;
      stepCodes: string[];
    }
  | {
      type: 'assign_task';
      taskId: string;
      assigneeId: WorkerActorId;
      column: 'assigned' | 'in_progress';
      chiefNotes: string;
      liveStatus: string;
      dispatchImmediately: boolean;
    }
  | {
      type: 'move_task';
      taskId: string;
      column: ColumnId;
      liveStatus: string;
      chiefNotes?: string;
    }
  | {
      type: 'review_task';
      taskId: string;
      verdict: 'approve' | 'revise';
      chiefNotes: string;
      assigneeId?: WorkerActorId;
      redispatch?: boolean;
    }
  | {
      type: 'steered_agent';
      taskId: string;
      actorId: WorkerActorId;
      guidance: string;
      appliedLive: boolean;
    };

export interface AdminStatusResponse {
  ok: boolean;
  isAdmin: boolean;
  email?: string;
  model: string;
  llmProvider: 'local_openai' | 'gemini';
  authMode: 'local_owner' | 'local_password';
  offlineMode: boolean;
  role: 'api' | 'worker' | 'all';
  sandboxRuntime: 'unkernel' | 'node';
  libfxBackend: string;
  uptimeSeconds: number;
  computeSandbox: {
    enabled: boolean;
    runtime: 'unkernel' | 'node';
    maxFileWriteBytes: number;
    defaultTimeoutMs: number;
    maxTimeoutMs: number;
    allowedCommands: string[];
  };
  backingServices: {
    database: boolean;
    coordination: boolean;
    temporal: boolean;
    /** null when no code host is configured. */
    codeHost: boolean | null;
  };
  codeHost: 'forgejo' | 'github' | null;
  activeWorkerCount: number;
  activeWorkerTaskIds: string[];
}

/** A file a task changed, as the Changes tab lists it. */
export interface ChangedFileDTO {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  previousPath?: string;
  /** Line counts, when the code host reports them. */
  additions: number | null;
  deletions: number | null;
}

export interface TaskCheckDTO {
  context: string;
  state: 'pending' | 'success' | 'failure' | 'error';
  description: string;
  targetUrl: string;
}

export interface TaskChangesResponse {
  ok: boolean;
  projectId: string;
  base: string | null;
  head: string | null;
  prUrl: string | null;
  files: ChangedFileDTO[];
  /** Status checks on the published change, Elena's review included. */
  checks: TaskCheckDTO[];
}

/** Both sides of a changed file, or neither when it is binary or too large to show. */
export interface FileVersionsDTO {
  path: string;
  binary: boolean;
  tooLarge: boolean;
  before: string | null;
  after: string | null;
}

export interface ProjectTreeEntryDTO {
  path: string;
  type: 'blob' | 'tree';
  size: number;
}

export interface ProjectCommitDTO {
  sha: string;
  message: string;
  author: string;
  date: string;
}

export interface WorkerReportDTO {
  taskId: string;
  code: string;
  title: string;
  actorId: WorkerActorId;
  actorName: string;
  actorRole: string;
  outcome: 'submitted' | 'failed';
  summary: string;
  deliverablePreview: string;
  filesCreated: string[];
  errorMessage?: string;
  revisionCount: number;
}
