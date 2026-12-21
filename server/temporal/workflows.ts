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
} from './types.ts';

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

const APPROVAL_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24 hours max approval hold
const MAX_APPROVAL_LOOPS = 12;

export async function AgentTaskWorkflow(
  input: AgentTaskWorkflowInput,
): Promise<AgentTaskWorkflowState> {
  const wfId = workflowInfo().workflowId;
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

  // Turn-scoped approvals ONLY for non-destructive write tools with action === 'approve_turn'
  const turnApprovedTools = new Set<string>();
  // Single-use approvals for approve_once or ANY destructive tool (never persists across calls/steps)
  let nextOneShotTools: string[] = [];
  const queuedSteers: string[] = [];
  let approvalDecision: ApprovalSignalPayload | null = null;

  setHandler(runStateQuery, () => ({ ...state }));

  setHandler(steerSignal, (payload: SteerSignalPayload) => {
    if (payload?.guidance?.trim()) {
      queuedSteers.push(payload.guidance.trim());
    }
  });

  setHandler(approvalSignal, (payload: ApprovalSignalPayload) => {
    if (
      state.pendingApproval &&
      payload?.approvalId === state.pendingApproval.approvalId
    ) {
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
        stepResult = await activities.runSpecialistStepActivity({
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

        const resolvedInTime = await condition(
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
          // approve_once OR destructive tool: strictly single-use for the resumed invocation only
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
    await CancellationScope.nonCancellable(() =>
      cleanupActivities
        .clearActiveRunActivity({
          ownerId: input.ownerId,
          taskId: input.taskId,
          runId: input.runId,
        })
        .catch(() => {}),
    );
  }
}
