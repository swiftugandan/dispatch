import {
  CancellationScope,
  condition,
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
  workflowInfo,
} from '@temporalio/workflow';
import type {
  AgentTaskWorkflowInput,
  AgentTaskWorkflowState,
  ApprovalSignalPayload,
  SpecialistStepInput,
  SpecialistStepOutput,
  SteerSignalPayload,
} from '@dispatch/contracts';

export const approvalSignal = defineSignal<[ApprovalSignalPayload]>('approvalSignal');
export const steerSignal = defineSignal<[SteerSignalPayload]>('steerSignal');
export const runStateQuery = defineQuery<AgentTaskWorkflowState>('runStateQuery');

interface AgentActivities {
  runSpecialistStepActivity(input: SpecialistStepInput): Promise<SpecialistStepOutput>;
  clearActiveRunActivity(input: { ownerId: string; taskId: string; runId: string }): Promise<void>;
}

const activities = proxyActivities<Pick<AgentActivities, 'runSpecialistStepActivity'>>({
  startToCloseTimeout: '6 minutes',
  heartbeatTimeout: '45 seconds',
  retry: {
    initialInterval: '2 seconds',
    backoffCoefficient: 2,
    maximumInterval: '30 seconds',
    maximumAttempts: 3,
    nonRetryableErrorTypes: ['NonRetryableAgentError'],
  },
});

const cleanupActivities = proxyActivities<Pick<AgentActivities, 'clearActiveRunActivity'>>({
  startToCloseTimeout: '15 seconds',
  retry: {
    initialInterval: '1 second',
    maximumAttempts: 2,
  },
});

const APPROVAL_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const MAX_APPROVAL_LOOPS = 12;

export interface AgentTaskWorkflowRuntime {
  workflowId: string;
  runSpecialistStep(input: SpecialistStepInput): Promise<SpecialistStepOutput>;
  clearActiveRun(input: { ownerId: string; taskId: string; runId: string }): Promise<void>;
  setRunStateHandler(handler: () => AgentTaskWorkflowState): void;
  setSteerHandler(handler: (payload: SteerSignalPayload) => void): void;
  setApprovalHandler(handler: (payload: ApprovalSignalPayload) => void): void;
  waitForApproval(predicate: () => boolean, timeoutMs: number): Promise<boolean>;
  runNonCancellable<T>(fn: () => Promise<T>): Promise<T>;
}

export async function executeAgentTaskWorkflow(
  input: AgentTaskWorkflowInput,
  runtime: AgentTaskWorkflowRuntime,
): Promise<AgentTaskWorkflowState> {
  const wfId = runtime.workflowId;
  const state: AgentTaskWorkflowState = {
    runId: input.runId,
    ownerId: input.ownerId,
    taskId: input.taskId,
    actorId: input.actorId,
    status: 'RUNNING',
    stepCount: 0,
    pendingApproval: null,
    lastError: null,
    workspaceFiles: [],
  };

  const turnApprovedTools = new Set<string>();
  let nextOneShotTools: string[] = [];
  const queuedSteers: string[] = [];
  let approvalDecision: ApprovalSignalPayload | null = null;

  runtime.setRunStateHandler(() => ({ ...state }));

  runtime.setSteerHandler((payload: SteerSignalPayload) => {
    if (payload?.guidance?.trim()) {
      queuedSteers.push(payload.guidance.trim());
    }
  });

  runtime.setApprovalHandler((payload: ApprovalSignalPayload) => {
    if (state.pendingApproval && payload?.approvalId === state.pendingApproval.approvalId) {
      approvalDecision = payload;
    }
  });

  let resumeNote: string | undefined;

  try {
    for (let loop = 0; loop < MAX_APPROVAL_LOOPS; loop++) {
      state.status = 'RUNNING';
      state.stepCount += 1;
      const steersForStep = queuedSteers.splice(0, queuedSteers.length);
      const oneShotForStep = nextOneShotTools.splice(0, nextOneShotTools.length);

      let stepResult: SpecialistStepOutput;
      try {
        stepResult = await runtime.runSpecialistStep({
          ...input,
          workflowId: wfId,
          stepNumber: state.stepCount,
          preApprovedTools: Array.from(turnApprovedTools),
          oneShotApprovedTools: oneShotForStep,
          resumeNote,
          pendingSteers: steersForStep,
        });
      } catch (err) {
        state.status = 'FAILED';
        state.lastError = err instanceof Error ? err.message : String(err);
        return state;
      }

      state.workspaceFiles = stepResult.workspaceFiles;

      if (stepResult.outcome === 'completed') {
        state.status = 'COMPLETED';
        state.pendingApproval = null;
        return state;
      }

      if (stepResult.outcome === 'failed') {
        state.status = 'FAILED';
        state.pendingApproval = null;
        state.lastError = stepResult.errorMessage ?? 'Specialist activity failed.';
        return state;
      }

      if (stepResult.outcome === 'awaiting_approval' && stepResult.pendingApproval) {
        state.status = 'AWAITING_APPROVAL';
        state.pendingApproval = stepResult.pendingApproval;
        approvalDecision = null;

        const resolvedInTime = await runtime.waitForApproval(
          () => approvalDecision !== null,
          APPROVAL_WAIT_TIMEOUT_MS,
        );

        const pending = state.pendingApproval;
        state.pendingApproval = null;

        if (!resolvedInTime || !approvalDecision) {
          resumeNote = `Operator approval for MCP tool "${pending.toolName}" on "${pending.connectorName}" timed out. Proceed without executing this write action.`;
          continue;
        }

        const decision: ApprovalSignalPayload = approvalDecision;
        if (decision.action === 'deny') {
          resumeNote = decision.reason
            ? `Operator denied MCP tool "${pending.toolName}" on "${pending.connectorName}" with guidance: "${decision.reason}". Respect this guidance and do not retry unchanged.`
            : `Operator denied MCP tool "${pending.toolName}" on "${pending.connectorName}". Do not retry this write action.`;
          continue;
        }

        const toolKey = `${pending.connectorId}:${pending.toolName}`;
        if (decision.action === 'approve_turn' && pending.riskClass !== 'destructive') {
          turnApprovedTools.add(toolKey);
        } else {
          nextOneShotTools.push(toolKey);
        }

        resumeNote = `Operator approved executing "${pending.toolName}" on "${pending.connectorName}" (${decision.action}). Continue executing your task now.`;
        continue;
      }
    }

    state.status = 'FAILED';
    state.lastError = 'Maximum approval pause/resume cycles reached.';
    return state;
  } finally {
    await runtime.runNonCancellable(() =>
      runtime
        .clearActiveRun({
          ownerId: input.ownerId,
          taskId: input.taskId,
          runId: input.runId,
        })
        .catch(() => {}),
    );
  }
}

export async function AgentTaskWorkflow(
  input: AgentTaskWorkflowInput,
): Promise<AgentTaskWorkflowState> {
  return executeAgentTaskWorkflow(input, {
    workflowId: workflowInfo().workflowId,
    runSpecialistStep: (stepInput) => activities.runSpecialistStepActivity(stepInput),
    clearActiveRun: (cleanupInput) => cleanupActivities.clearActiveRunActivity(cleanupInput),
    setRunStateHandler: (handler) => setHandler(runStateQuery, handler),
    setSteerHandler: (handler) => setHandler(steerSignal, handler),
    setApprovalHandler: (handler) => setHandler(approvalSignal, handler),
    waitForApproval: (predicate, timeoutMs) => condition(predicate, timeoutMs),
    runNonCancellable: (fn) => CancellationScope.nonCancellable(fn),
  });
}
