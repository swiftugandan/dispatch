import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import type {
  AgentTaskWorkflowInput,
  AgentTaskWorkflowState,
  ApprovalSignalPayload,
  SpecialistStepInput,
  SpecialistStepOutput,
  SteerSignalPayload,
} from '@dispatch/contracts';
import { buildTaskWorkflowId } from '@dispatch/runtime';
import { isTransientAgentError } from '@dispatch/worker';
import {
  AgentTaskWorkflow,
  approvalSignal,
  executeAgentTaskWorkflow,
  runStateQuery,
  steerSignal,
  type AgentTaskWorkflowRuntime,
} from '@dispatch/workflows';

interface WorkflowTestHarness {
  runtime: AgentTaskWorkflowRuntime;
  stepInputs: SpecialistStepInput[];
  cleanupCalls: Array<{ ownerId: string; taskId: string; runId: string }>;
  nonCancellableCalls: number;
  getState(): AgentTaskWorkflowState;
  sendSteer(payload: SteerSignalPayload): void;
  sendApproval(payload: ApprovalSignalPayload): void;
  waitUntilPaused(): Promise<void>;
  triggerApprovalTimeout(): void;
}

function createWorkflowHarness(
  stepHandler: (input: SpecialistStepInput) => Promise<SpecialistStepOutput>,
): WorkflowTestHarness {
  const stepInputs: SpecialistStepInput[] = [];
  const cleanupCalls: Array<{ ownerId: string; taskId: string; runId: string }> = [];
  let nonCancellableCalls = 0;

  let queryHandler: (() => AgentTaskWorkflowState) | null = null;
  let steerHandler: ((payload: SteerSignalPayload) => void) | null = null;
  let approvalHandler: ((payload: ApprovalSignalPayload) => void) | null = null;

  let waitingPredicate: (() => boolean) | null = null;
  let waitingResolve: ((ok: boolean) => void) | null = null;
  let pausedNotify: (() => void) | null = null;

  const checkWaiting = () => {
    if (waitingPredicate && waitingResolve && waitingPredicate()) {
      const resolve = waitingResolve;
      waitingPredicate = null;
      waitingResolve = null;
      resolve(true);
    }
  };

  const runtime: AgentTaskWorkflowRuntime = {
    workflowId: 'task-run-test-wf-1',
    async runSpecialistStep(input) {
      stepInputs.push(input);
      return stepHandler(input);
    },
    async clearActiveRun(input) {
      cleanupCalls.push(input);
    },
    setRunStateHandler(handler) {
      queryHandler = handler;
    },
    setSteerHandler(handler) {
      steerHandler = handler;
    },
    setApprovalHandler(handler) {
      approvalHandler = handler;
    },
    waitForApproval(predicate) {
      if (predicate()) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        waitingPredicate = predicate;
        waitingResolve = resolve;
        if (pausedNotify) {
          const notify = pausedNotify;
          pausedNotify = null;
          notify();
        }
      });
    },
    async runNonCancellable(fn) {
      nonCancellableCalls += 1;
      return fn();
    },
  };

  return {
    runtime,
    stepInputs,
    cleanupCalls,
    get nonCancellableCalls() {
      return nonCancellableCalls;
    },
    getState() {
      assert.ok(queryHandler, 'runStateQuery handler must be registered');
      return queryHandler();
    },
    sendSteer(payload) {
      assert.ok(steerHandler, 'steerSignal handler must be registered');
      steerHandler(payload);
    },
    sendApproval(payload) {
      assert.ok(approvalHandler, 'approvalSignal handler must be registered');
      approvalHandler(payload);
      checkWaiting();
    },
    waitUntilPaused() {
      if (waitingResolve) return Promise.resolve();
      return new Promise<void>((resolve) => {
        pausedNotify = resolve;
      });
    },
    triggerApprovalTimeout() {
      assert.ok(waitingResolve, 'workflow must be paused awaiting approval');
      const resolve = waitingResolve;
      waitingPredicate = null;
      waitingResolve = null;
      resolve(false);
    },
  };
}

function makeApproval(
  overrides: Pick<
    NonNullable<SpecialistStepOutput['pendingApproval']>,
    'approvalId' | 'connectorId' | 'connectorName' | 'toolName' | 'riskClass'
  >,
): NonNullable<SpecialistStepOutput['pendingApproval']> {
  return {
    ...overrides,
    namespacedTool: `${overrides.connectorId}__${overrides.toolName}`,
    args: { preview: true },
    toolDescription: `Invoke ${overrides.toolName}`,
    schemaHash: 'sha256:test',
    actorId: 'devon',
    taskId: 'task_101',
    expiresAt: Date.now() + 120_000,
  };
}

function baseWorkflowInput(): AgentTaskWorkflowInput {
  const task: AgentTaskWorkflowInput['task'] = {
    id: 'task_101',
    code: 'D-01',
    title: 'Implement audit checklist',
    description: 'Verify observability, security boundaries, and approval workflows',
    column: 'in_progress',
    priority: 'high',
    assigneeId: 'devon',
    liveStatus: 'Running',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 1,
  };
  return {
    runId: 'run_wf_1',
    ownerId: 'owner-alpha',
    taskId: 'task_101',
    actorId: 'devon',
    task,
    boardTasks: [task],
    model: 'qwen2.5-coder:7b',
    traceContext: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
  };
}

describe('@dispatch/workflows & @dispatch/worker Temporal contract & runtime tests', () => {
  it('classifies transient vs permanent Temporal activity errors accurately', () => {
    assert.equal(isTransientAgentError(new Error('ECONNRESET while calling Ollama')), true);
    assert.equal(isTransientAgentError(new Error('HTTP 503 Service Unavailable')), true);
    assert.equal(
      isTransientAgentError(Object.assign(new Error('rate limit'), { status: 429 })),
      true,
    );
    assert.equal(isTransientAgentError(new Error('Invalid API key provided')), false);
    assert.equal(
      isTransientAgentError(Object.assign(new Error('Unauthorized'), { status: 401 })),
      false,
    );
    assert.equal(isTransientAgentError(new Error('MCP_CREDENTIAL_KEY must be configured')), false);
  });

  it('builds deterministic tenant-scoped Temporal workflow IDs and exports pure workflow symbols', () => {
    const wfA = buildTaskWorkflowId('owner-alpha', 'task_123');
    const wfB = buildTaskWorkflowId('owner-alpha', 'task_123');
    const wfOtherTenant = buildTaskWorkflowId('owner-beta', 'task_123');

    assert.equal(wfA, wfB);
    assert.notEqual(wfA, wfOtherTenant);
    assert.equal(typeof AgentTaskWorkflow, 'function');
    assert.equal(approvalSignal.name, 'approvalSignal');
    assert.equal(steerSignal.name, 'steerSignal');
    assert.equal(runStateQuery.name, 'runStateQuery');
  });

  it('keeps packages/workflows/src/workflows.ts deterministic with zero Node I/O imports', () => {
    const wfSourcePath = path.resolve(process.cwd(), 'packages/workflows/src/workflows.ts');
    const src = fs.readFileSync(wfSourcePath, 'utf8');

    const forbiddenModules = [
      'node:fs',
      "'fs'",
      '"fs"',
      'node:crypto',
      "'crypto'",
      '"crypto"',
      'node:http',
      "'http'",
      '@dispatch/db',
      '@dispatch/platform',
      '@dispatch/runtime',
    ];
    for (const mod of forbiddenModules) {
      assert.equal(
        src.includes(mod),
        false,
        `Deterministic workflow file must never import ${mod}`,
      );
    }

    assert.ok(src.includes("decision.action === 'approve_turn' && pending.riskClass !== 'destructive'"));
    assert.ok(src.includes('CancellationScope.nonCancellable'));
  });

  it('executes happy-path completion and always invokes clearActiveRunActivity inside nonCancellable finally', async () => {
    const harness = createWorkflowHarness(async (step) => {
      assert.equal(step.stepNumber, 1);
      assert.equal(step.traceContext?.traceparent?.startsWith('00-'), true);
      return {
        outcome: 'completed',
        model: 'qwen2.5-coder:7b',
        deliverable: 'Checklist complete',
        workspaceFiles: ['report.md'],
      };
    });

    const finalState = await executeAgentTaskWorkflow(baseWorkflowInput(), harness.runtime);
    assert.equal(finalState.status, 'COMPLETED');
    assert.equal(finalState.stepCount, 1);
    assert.deepEqual(finalState.workspaceFiles, ['report.md']);
    assert.equal(harness.cleanupCalls.length, 1);
    assert.deepEqual(harness.cleanupCalls[0], {
      ownerId: 'owner-alpha',
      taskId: 'task_101',
      runId: 'run_wf_1',
    });
    assert.equal(harness.nonCancellableCalls, 1);
  });

  it('pauses for approval, enforces approve_once consumption, caches write approve_turn, and forces destructive tools to one-shot', async () => {
    const harness = createWorkflowHarness(async (step) => {
      if (step.stepNumber === 1) {
        return {
          outcome: 'awaiting_approval',
          model: 'qwen2.5-coder:7b',
          workspaceFiles: [],
          pendingApproval: makeApproval({
            approvalId: 'apr_write_once',
            connectorId: 'conn_gh',
            connectorName: 'GitHub',
            toolName: 'create_issue',
            riskClass: 'write',
          }),
        };
      }
      if (step.stepNumber === 2) {
        return {
          outcome: 'awaiting_approval',
          model: 'qwen2.5-coder:7b',
          workspaceFiles: ['issue.json'],
          pendingApproval: makeApproval({
            approvalId: 'apr_write_turn',
            connectorId: 'conn_slack',
            connectorName: 'Slack',
            toolName: 'post_message',
            riskClass: 'write',
          }),
        };
      }
      if (step.stepNumber === 3) {
        return {
          outcome: 'awaiting_approval',
          model: 'qwen2.5-coder:7b',
          workspaceFiles: ['issue.json'],
          pendingApproval: makeApproval({
            approvalId: 'apr_destructive',
            connectorId: 'conn_gh',
            connectorName: 'GitHub',
            toolName: 'delete_repo',
            riskClass: 'destructive',
          }),
        };
      }
      return {
        outcome: 'completed',
        model: 'qwen2.5-coder:7b',
        deliverable: 'All steps verified',
        workspaceFiles: ['issue.json', 'final.md'],
      };
    });

    const wfPromise = executeAgentTaskWorkflow(baseWorkflowInput(), harness.runtime);

    // Step 1 paused: verify AWAITING_APPROVAL via runStateQuery, ignore wrong approvalId, then send approve_once
    await harness.waitUntilPaused();
    assert.equal(harness.getState().status, 'AWAITING_APPROVAL');
    assert.equal(harness.getState().pendingApproval?.approvalId, 'apr_write_once');
    harness.sendApproval({ approvalId: 'wrong_id', action: 'approve_once' });
    assert.equal(harness.getState().status, 'AWAITING_APPROVAL');
    harness.sendApproval({ approvalId: 'apr_write_once', action: 'approve_once' });

    // Step 2 paused: send steer mid-run + approve_turn for non-destructive write tool
    await harness.waitUntilPaused();
    assert.deepEqual(harness.stepInputs[1].oneShotApprovedTools, ['conn_gh:create_issue']);
    assert.deepEqual(harness.stepInputs[1].preApprovedTools, []);
    harness.sendSteer({ guidance: 'Prioritize latency metrics' });
    harness.sendApproval({ approvalId: 'apr_write_turn', action: 'approve_turn' });

    // Step 3 paused: approve_once from step 1 must be consumed; Slack write tool is in preApprovedTools;
    // operator attempts approve_turn on destructive tool -> MUST be downgraded to one-shot!
    await harness.waitUntilPaused();
    assert.deepEqual(harness.stepInputs[2].oneShotApprovedTools, []);
    assert.deepEqual(harness.stepInputs[2].preApprovedTools, ['conn_slack:post_message']);
    assert.deepEqual(harness.stepInputs[2].pendingSteers, ['Prioritize latency metrics']);
    harness.sendApproval({ approvalId: 'apr_destructive', action: 'approve_turn' });

    const finalState = await wfPromise;
    assert.equal(finalState.status, 'COMPLETED');
    assert.equal(finalState.stepCount, 4);
    assert.deepEqual(harness.stepInputs[3].oneShotApprovedTools, ['conn_gh:delete_repo']);
    assert.deepEqual(harness.stepInputs[3].preApprovedTools, ['conn_slack:post_message']);
    assert.equal(harness.cleanupCalls.length, 1);
  });

  it('handles operator deny guidance, approval timeout, and activity exception cleanup cleanly', async () => {
    const harness = createWorkflowHarness(async (step) => {
      if (step.stepNumber === 1) {
        return {
          outcome: 'awaiting_approval',
          model: 'qwen2.5-coder:7b',
          workspaceFiles: [],
          pendingApproval: makeApproval({
            approvalId: 'apr_deny_1',
            connectorId: 'conn_gh',
            connectorName: 'GitHub',
            toolName: 'merge_pr',
            riskClass: 'write',
          }),
        };
      }
      if (step.stepNumber === 2) {
        return {
          outcome: 'awaiting_approval',
          model: 'qwen2.5-coder:7b',
          workspaceFiles: [],
          pendingApproval: makeApproval({
            approvalId: 'apr_timeout_2',
            connectorId: 'conn_gh',
            connectorName: 'GitHub',
            toolName: 'deploy_prod',
            riskClass: 'destructive',
          }),
        };
      }
      throw new Error('Upstream LLM unreachable');
    });

    const wfPromise = executeAgentTaskWorkflow(baseWorkflowInput(), harness.runtime);

    await harness.waitUntilPaused();
    harness.sendApproval({
      approvalId: 'apr_deny_1',
      action: 'deny',
      reason: 'Wait for QA signoff first',
    });

    await harness.waitUntilPaused();
    assert.ok(harness.stepInputs[1].resumeNote?.includes('Wait for QA signoff first'));
    assert.deepEqual(harness.stepInputs[1].oneShotApprovedTools, []);
    assert.deepEqual(harness.stepInputs[1].preApprovedTools, []);
    harness.triggerApprovalTimeout();

    const finalState = await wfPromise;
    assert.ok(harness.stepInputs[2].resumeNote?.includes('timed out'));
    assert.equal(finalState.status, 'FAILED');
    assert.equal(finalState.lastError, 'Upstream LLM unreachable');
    assert.equal(harness.cleanupCalls.length, 1);
    assert.equal(harness.nonCancellableCalls, 1);
  });

  it('verifies pre-bundled Temporal workflow artifact parses cleanly when present', () => {
    const bundlePath = path.resolve(
      process.cwd(),
      'packages/workflows/dist/temporal-workflow-bundle.js',
    );
    if (!fs.existsSync(bundlePath)) return;

    const code = fs.readFileSync(bundlePath, 'utf8');
    assert.ok(code.length > 500, 'Workflow bundle should be non-trivial compiled JS');
    assert.doesNotThrow(() => new vm.Script(code, { filename: 'temporal-workflow-bundle.js' }));
  });
});
