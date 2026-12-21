import type { ActorId, AgentOverrideDTO, BoardTaskDTO, WorkerActorId } from './domain.js';
import type { McpApprovalAction, McpApprovalRequestEvent, McpConnectorDTO } from './mcp.js';

export type AgentWorkflowStatus =
  | 'RUNNING'
  | 'AWAITING_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface ApprovalSignalPayload {
  approvalId: string;
  action: McpApprovalAction;
  reason?: string;
}

export interface SteerSignalPayload {
  guidance: string;
}

export interface AgentTaskWorkflowInput {
  runId: string;
  ownerId: string;
  taskId: string;
  actorId: WorkerActorId;
  task: BoardTaskDTO;
  boardTasks: BoardTaskDTO[];
  model?: string;
  agentOverrides?: Partial<Record<ActorId, AgentOverrideDTO>>;
  mcpConnectors?: McpConnectorDTO[];
  traceContext?: Record<string, string>;
}

export interface AgentTaskWorkflowState {
  runId: string;
  ownerId: string;
  taskId: string;
  actorId: WorkerActorId;
  status: AgentWorkflowStatus;
  stepCount: number;
  pendingApproval: McpApprovalRequestEvent | null;
  lastError: string | null;
  workspaceFiles: string[];
}

export interface SpecialistStepInput extends AgentTaskWorkflowInput {
  workflowId: string;
  stepNumber: number;
  preApprovedTools: string[];
  oneShotApprovedTools?: string[];
  resumeNote?: string;
  pendingSteers: string[];
}

export interface SpecialistStepOutput {
  outcome: 'completed' | 'awaiting_approval' | 'failed';
  stopReason?: string;
  finalText?: string;
  deliverable?: string;
  workspaceFiles: string[];
  pendingApproval?: McpApprovalRequestEvent;
  errorMessage?: string;
  model: string;
}
