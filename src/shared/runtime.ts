import type { AssigneeId, ColumnId, PriorityLevel, WorkerActorId } from './domain.ts';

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
    maxTotalBytes: number;
    maxFiles: number;
    defaultTimeoutMs: number;
    maxTimeoutMs: number;
    allowedCommands: string[];
  };
  backingServices: {
    database: boolean;
    coordination: boolean;
    temporal: boolean;
    objectStorage: boolean;
  };
  activeWorkerCount: number;
  activeWorkerTaskIds: string[];
}

export interface WorkspaceFileEntry {
  path: string;
  size: number;
  updatedAt: string;
}

export interface WorkspaceListResponse {
  files: WorkspaceFileEntry[];
  totalBytes: number;
  maxBytes: number;
  fileCount: number;
  maxFiles: number;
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
