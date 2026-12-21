import type { TaskLandState, WorkerActorId } from './domain.js';
import type { McpApprovalAction, McpApprovalRequestEvent } from './mcp.js';
import type { WorkerReportDTO } from './runtime.js';

/**
 * Durable orchestration contracts.
 *
 * Each task has one long-running `TaskWorkflow` that owns its lifecycle: it runs agent turns,
 * finalizes them, publishes work to the project's code host, follows the pull request until it
 * lands, and sends the agent back to work on conflicts, failed checks and review feedback.
 * Each owner has one `ChiefWorkflow` that runs Elena's turns one at a time. Neither depends on
 * a browser being connected.
 */

export type TurnStatus = 'RUNNING' | 'AWAITING_APPROVAL' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export type LandState = TaskLandState;

export interface ApprovalSignalPayload {
  approvalId: string;
  action: McpApprovalAction;
  reason?: string;
}

/** Why an agent turn runs. Follow-up turns carry the details the agent needs. */
export type TurnReason =
  | { kind: 'assignment' }
  | { kind: 'revision'; notes: string }
  | {
      kind: 'conflict';
      paths: string[];
      incomingCommits: string[];
    }
  | {
      kind: 'check_failed';
      checks: Array<{ context: string; description: string; targetUrl: string; logTail: string }>;
    }
  | {
      kind: 'review_comments';
      comments: Array<{ author: string; body: string; path?: string; line?: number }>;
    }
  | { kind: 'person_pushed'; commits: string[] };

export interface RunTurnSignalPayload {
  runId: string;
  actorId: WorkerActorId;
  reason: TurnReason;
  model?: string;
}

export interface ReviewSignalPayload {
  verdict: 'approve' | 'revise';
  /** Who decided: Elena's automatic review, or a person on the board. */
  by: 'elena' | 'person';
  notes: string;
  /** For a revision: start the follow-up turn right away. */
  redispatch: boolean;
  assigneeId?: WorkerActorId;
}

export interface TaskWorkflowInput {
  ownerId: string;
  taskId: string;
  /** Carried across continue-as-new so a long-lived task keeps its place. */
  carried?: TaskWorkflowCarriedState;
  traceContext?: Record<string, string>;
}

export interface TaskWorkflowCarriedState {
  landState: LandState;
  prNumber: number | null;
  failureStreak: { kind: string; count: number } | null;
  lastActorId: WorkerActorId | null;
  pendingTurns: RunTurnSignalPayload[];
}

export interface TaskWorkflowState {
  ownerId: string;
  taskId: string;
  landState: LandState;
  prNumber: number | null;
  turn: {
    runId: string;
    actorId: WorkerActorId;
    status: TurnStatus;
    stepCount: number;
    pendingApproval: McpApprovalRequestEvent | null;
    lastError: string | null;
  } | null;
}

export interface SpecialistStepInput {
  ownerId: string;
  taskId: string;
  runId: string;
  actorId: WorkerActorId;
  workflowId: string;
  stepNumber: number;
  reason: TurnReason;
  model?: string;
  preApprovedTools: string[];
  oneShotApprovedTools?: string[];
  resumeNote?: string;
  traceContext?: Record<string, string>;
}

export interface SpecialistStepOutput {
  outcome: 'completed' | 'awaiting_approval' | 'failed';
  stopReason?: string;
  finalText?: string;
  deliverable?: string;
  changedPaths: string[];
  pendingApproval?: McpApprovalRequestEvent;
  errorMessage?: string;
  model: string;
}

export interface FinalizeTurnInput {
  ownerId: string;
  taskId: string;
  runId: string;
  actorId: WorkerActorId;
  outcome: 'completed' | 'failed' | 'cancelled';
  /** Why the turn ran: fixes for conflicts and failed checks keep an earlier approval. */
  reasonKind: TurnReason['kind'];
  summary: string;
  errorMessage?: string;
  model?: string;
}

export interface FinalizeTurnOutput {
  landState: LandState;
  prNumber: number | null;
  /** Report for Elena, or null when she should not review (stopped by the owner). */
  report: WorkerReportDTO | null;
}

/** The pull request as the task workflow needs to see it. */
export interface PullRequestObservation {
  state: 'open' | 'merged' | 'closed' | 'missing';
  mergeable: boolean | null;
  headSha: string | null;
  mergeCommitSha: string | null;
  failedChecks: Array<{ context: string; description: string; targetUrl: string; logTail: string }>;
  pendingChecks: string[];
  newComments: Array<{ id: number; author: string; body: string; path?: string; line?: number }>;
  /** Commits a person pushed to the task branch that Dispatch did not write. */
  foreignCommits: string[];
  /** Set when the task this one builds on was discarded, so this change cannot land as it is. */
  dependencyProblem: string | null;
}

export type ChiefInput =
  | { kind: 'human'; turnId: string; message: string }
  | { kind: 'worker_report'; report: WorkerReportDTO };

export interface ChiefWorkflowInput {
  ownerId: string;
  pending?: ChiefInput[];
}

export interface ChiefTurnInput {
  ownerId: string;
  turnId: string;
  human: string | null;
  reports: WorkerReportDTO[];
}
