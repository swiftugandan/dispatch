/**
 * Runs the real `TaskWorkflow` and `ChiefWorkflow` in Temporal's test server with scripted
 * activities. The scripted-runtime tests in workflow.test.ts cover the decisions; this suite
 * covers the Temporal wiring around them (activity proxies, signals, queries), which only the SDK
 * can exercise. The test server binary is downloaded on first use.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import type {
  ChiefInput,
  FinalizeTurnInput,
  PullRequestObservation,
  ReviewSignalPayload,
  RunTurnSignalPayload,
  TaskWorkflowInput,
  WorkerReportDTO,
} from '@dispatch/contracts';
import { buildChiefWorkflowId, buildTaskWorkflowId } from '@dispatch/runtime';
import type { ChiefActivities, TaskActivities } from '../../packages/workflows/src/workflows.ts';

const OWNER = 'owner-1';
const TASK = 'task-1';
const TASK_QUEUE = 'sdk-wiring';
const WORKFLOWS_PATH = path.resolve(import.meta.dirname, '../../packages/workflows/src/workflows.ts');

function observation(patch: Partial<PullRequestObservation> = {}): PullRequestObservation {
  return {
    state: 'open',
    mergeable: true,
    headSha: 'head',
    mergeCommitSha: null,
    failedChecks: [],
    pendingChecks: [],
    newComments: [],
    foreignCommits: [],
    dependencyProblem: null,
    ...patch,
  };
}

describe('Temporal SDK wiring', () => {
  let env: TestWorkflowEnvironment;
  const calls: string[] = [];
  let merged = false;
  const chiefTurns: string[] = [];

  const taskActivities: TaskActivities = {
    loadTaskStateActivity: async () => ({ landState: 'open', prNumber: null, assigneeId: null }),
    beginTurnActivity: async () => {},
    runSpecialistStepActivity: async () => ({ outcome: 'completed', finalText: 'done', changedPaths: ['notes.md'], model: 'm' }),
    finalizeTurnActivity: async (i: FinalizeTurnInput) => ({
      landState: 'ready',
      prNumber: 7,
      report: { taskId: i.taskId, actorId: i.actorId, summary: 'done' } as unknown as WorkerReportDTO,
    }),
    clearActiveRunActivity: async () => {},
    rejectRunActivity: async () => {},
    reportToChiefActivity: async () => {},
    recordReviewActivity: async ({ review }) => ({ landState: review.verdict === 'approve' ? 'landing' : 'open' }),
    observePullRequestActivity: async () =>
      merged ? observation({ state: 'merged', mergeCommitSha: 'm1' }) : observation({ pendingChecks: ['ci/test'] }),
    markLandedActivity: async () => {},
    prepareConflictActivity: async () => ({ paths: [], incomingCommits: [] }),
    acceptForeignCommitsActivity: async () => {},
    markNeedsPersonActivity: async () => {},
    markClosedActivity: async () => {},
    discardTaskActivity: async () => {},
  };
  const chiefActivities: ChiefActivities = {
    runChiefTurnActivity: async (input) => {
      chiefTurns.push(input.human !== null ? 'human' : `reports:${input.reports.length}`);
    },
  };
  const recorded = Object.fromEntries(
    Object.entries({ ...taskActivities, ...chiefActivities }).map(([name, fn]) => [
      name,
      async (input: unknown) => {
        calls.push(name);
        return (fn as (i: unknown) => Promise<unknown>)(input);
      },
    ]),
  );

  before(async () => {
    env = await TestWorkflowEnvironment.createLocal();
  });
  after(async () => {
    await env?.teardown();
  });

  it('runs a task from its first turn to landed through signals and queries', async () => {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUE,
      workflowsPath: WORKFLOWS_PATH,
      activities: recorded,
    });
    await worker.runUntil(async () => {
      const client = env.client;
      const runTurn: RunTurnSignalPayload = { runId: 'run_1', actorId: 'sora', reason: { kind: 'assignment' } };
      const handle = await client.workflow.signalWithStart('TaskWorkflow', {
        workflowId: buildTaskWorkflowId(OWNER, TASK),
        taskQueue: TASK_QUEUE,
        args: [{ ownerId: OWNER, taskId: TASK } satisfies TaskWorkflowInput],
        signal: 'runTurnSignal',
        signalArgs: [runTurn],
      });

      const waitFor = async (predicate: (s: { landState: string; turn: unknown }) => boolean) => {
        for (let i = 0; i < 100; i++) {
          const state = await handle.query<{ landState: string; turn: unknown }>('taskStateQuery');
          if (predicate(state)) return state;
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error('timed out waiting for the workflow state');
      };

      await waitFor((s) => s.landState === 'ready' && s.turn === null);
      const review: ReviewSignalPayload = { verdict: 'approve', by: 'person', notes: '', redispatch: false };
      await handle.signal('reviewSignal', review);
      await waitFor((s) => s.landState === 'landing');

      merged = true;
      await handle.signal('hostEventSignal');
      await waitFor((s) => s.landState === 'landed');
      await handle.signal('discardSignal');
      await handle.result();
    });

    for (const name of [
      'loadTaskStateActivity',
      'beginTurnActivity',
      'runSpecialistStepActivity',
      'finalizeTurnActivity',
      'reportToChiefActivity',
      'recordReviewActivity',
      'observePullRequestActivity',
      'markLandedActivity',
    ]) {
      assert.ok(calls.includes(name), `${name} ran`);
    }
  });

  it('runs a chief turn for a human message', async () => {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUE,
      workflowsPath: WORKFLOWS_PATH,
      activities: recorded,
    });
    await worker.runUntil(async () => {
      const input: ChiefInput = { kind: 'human', turnId: 'turn_1', message: 'Plan the week' };
      await env.client.workflow.signalWithStart('ChiefWorkflow', {
        workflowId: buildChiefWorkflowId(OWNER),
        taskQueue: TASK_QUEUE,
        args: [{ ownerId: OWNER }],
        signal: 'chiefInputSignal',
        signalArgs: [input],
      });
      for (let i = 0; i < 100 && chiefTurns.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    });
    assert.deepEqual(chiefTurns, ['human']);
  });
});
