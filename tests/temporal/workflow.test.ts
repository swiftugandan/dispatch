import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, it } from 'node:test';
import type {
  ApprovalSignalPayload,
  ChiefInput,
  ChiefTurnInput,
  FinalizeTurnInput,
  FinalizeTurnOutput,
  McpApprovalRequestEvent,
  PullRequestObservation,
  ReviewSignalPayload,
  RunTurnSignalPayload,
  SpecialistStepInput,
  SpecialistStepOutput,
  TaskWorkflowState,
  WorkerReportDTO,
} from '@dispatch/contracts';
import { buildChiefWorkflowId, buildTaskWorkflowId } from '@dispatch/runtime';
import { isTransientAgentError } from '@dispatch/worker';
import {
  executeChiefWorkflow,
  executeTaskWorkflow,
  type ChiefActivities,
  type TaskActivities,
  type TaskWorkflowRuntime,
} from '@dispatch/workflows';

const OWNER = 'owner-1';
const TASK = 'task-1';

/** Lets the workflow run until it blocks on a signal, a timer or an unresolved activity. */
const settle = () => new Promise<void>((r) => setImmediate(r)).then(() => new Promise<void>((r) => setImmediate(r)));

interface Waiter {
  predicate: () => boolean;
  resolve: (woke: boolean) => void;
}

/**
 * Drives `executeTaskWorkflow` with scripted activities and a virtual clock. Signals wake waiting
 * conditions at once; timers fire only when the test calls `elapse()`.
 */
function taskHarness(overrides: Partial<TaskActivities> = {}) {
  const calls: Array<{ name: string; input: unknown }> = [];
  const waiters: Waiter[] = [];
  const handlers: Record<string, (payload: never) => void> = {};
  let stateHandler: (() => TaskWorkflowState) | null = null;
  let cancel: (() => void) | null = null;
  let runCounter = 0;

  const record = <K extends keyof TaskActivities>(name: K, impl: TaskActivities[K]): TaskActivities[K] =>
    (async (input: unknown) => {
      calls.push({ name, input });
      return (impl as (i: unknown) => Promise<unknown>)(input);
    }) as TaskActivities[K];

  const report = (taskId: string): WorkerReportDTO =>
    ({ taskId, actorId: 'sora', summary: 'done' }) as unknown as WorkerReportDTO;

  const defaults: TaskActivities = {
    loadTaskStateActivity: async () => ({ landState: 'open', prNumber: null, assigneeId: null }),
    beginTurnActivity: async () => {},
    runSpecialistStepActivity: async () => ({ outcome: 'completed', finalText: 'done', changedPaths: [], model: 'm' }),
    finalizeTurnActivity: async (i: FinalizeTurnInput): Promise<FinalizeTurnOutput> => ({
      landState: 'ready',
      prNumber: 7,
      report: report(i.taskId),
    }),
    clearActiveRunActivity: async () => {},
    rejectRunActivity: async () => {},
    reportToChiefActivity: async () => {},
    recordReviewActivity: async ({ review }) => ({ landState: review.verdict === 'approve' ? 'landing' : 'open' }),
    observePullRequestActivity: async () => observation(),
    markLandedActivity: async () => {},
    prepareConflictActivity: async () => ({ paths: ['book/hero.md'], incomingCommits: ['abc123'] }),
    acceptForeignCommitsActivity: async () => {},
    markNeedsPersonActivity: async () => {},
    markClosedActivity: async () => {},
    discardTaskActivity: async () => {},
  };

  const activities = Object.fromEntries(
    (Object.keys(defaults) as Array<keyof TaskActivities>).map((name) => [
      name,
      record(name, (overrides[name] ?? defaults[name]) as never),
    ]),
  ) as unknown as TaskActivities;

  const recheck = () => {
    for (const w of [...waiters]) {
      if (w.predicate()) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(true);
      }
    }
  };
  const on =
    (name: string) =>
    <P,>(h: (payload: P) => void) => {
      handlers[name] = h as (payload: never) => void;
    };

  const runtime: TaskWorkflowRuntime = {
    workflowId: buildTaskWorkflowId(OWNER, TASK),
    activities,
    newRunId: () => `run_followup_${++runCounter}`,
    setStateHandler: (h) => {
      stateHandler = h;
    },
    onRunTurn: on('runTurn'),
    onApproval: on('approval'),
    onStop: on('stop'),
    onReview: on('review'),
    onHostEvent: on('hostEvent'),
    onDiscard: on('discard'),
    wait: (predicate) =>
      predicate() ? Promise.resolve(true) : new Promise((resolve) => waiters.push({ predicate, resolve })),
    async runCancellable(fn) {
      const cancelled = new Promise<{ cancelled: true }>((resolve) => {
        cancel = () => resolve({ cancelled: true });
      });
      try {
        return await Promise.race([fn().then((value) => ({ cancelled: false as const, value })), cancelled]);
      } finally {
        cancel = null;
      }
    },
    cancelCurrent: () => cancel?.(),
    runNonCancellable: (fn) => fn(),
    shouldContinueAsNew: () => false,
    continueAsNew: () => Promise.reject(new Error('not used')),
  };

  const signal = (name: string, payload?: unknown) => {
    const h = handlers[name];
    assert.ok(h, `no handler for ${name}`);
    (h as (p: unknown) => void)(payload);
    recheck();
  };

  return {
    calls,
    runtime,
    callsOf: (name: keyof TaskActivities) => calls.filter((c) => c.name === name).map((c) => c.input),
    state: () => {
      assert.ok(stateHandler);
      return stateHandler();
    },
    runTurn: (payload: Partial<RunTurnSignalPayload> = {}) =>
      signal('runTurn', { runId: 'run_1', actorId: 'sora', reason: { kind: 'assignment' }, ...payload }),
    approval: (payload: ApprovalSignalPayload) => signal('approval', payload),
    review: (payload: ReviewSignalPayload) => signal('review', payload),
    hostEvent: () => signal('hostEvent'),
    stop: () => signal('stop'),
    discard: () => signal('discard'),
    /** Fires every pending timer. */
    elapse: () => {
      for (const w of waiters.splice(0)) w.resolve(false);
    },
    start: () => executeTaskWorkflow({ ownerId: OWNER, taskId: TASK }, runtime),
  };
}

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

function approvalRequest(patch: Partial<McpApprovalRequestEvent>): McpApprovalRequestEvent {
  return {
    approvalId: 'apr',
    connectorId: 'conn',
    connectorName: 'Connector',
    toolName: 'tool',
    namespacedTool: 'conn__tool',
    riskClass: 'write',
    args: {},
    toolDescription: '',
    schemaHash: 'h',
    actorId: 'sora',
    taskId: TASK,
    expiresAt: Date.now() + 60_000,
    ...patch,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('task workflow', () => {
  it('lands an approved change once the host reports the merge, then completes when idle', async () => {
    const merged = { value: false };
    const h = taskHarness({
      observePullRequestActivity: async () =>
        merged.value ? observation({ state: 'merged', mergeCommitSha: 'm1' }) : observation({ pendingChecks: ['ci'] }),
    });
    const done = h.start();
    await settle();

    h.runTurn();
    await settle();
    assert.equal(h.state().landState, 'ready');
    assert.equal(h.state().prNumber, 7);
    assert.equal(h.callsOf('reportToChiefActivity').length, 1, 'Elena receives the report');
    assert.deepEqual(h.callsOf('clearActiveRunActivity'), [{ ownerId: OWNER, taskId: TASK, runId: 'run_1' }]);

    h.review({ verdict: 'approve', by: 'elena', notes: 'Looks right', redispatch: false });
    await settle();
    assert.equal(h.state().landState, 'landing');

    // Checks still running: nothing changes.
    h.hostEvent();
    await settle();
    assert.equal(h.state().landState, 'landing');

    merged.value = true;
    h.hostEvent();
    await settle();
    assert.equal(h.state().landState, 'landed');
    assert.deepEqual(h.callsOf('markLandedActivity'), [{ ownerId: OWNER, taskId: TASK, mergeCommitSha: 'm1' }]);

    h.elapse();
    await done;
  });

  it('sends the agent back to resolve conflicts and asks a person after two failed attempts', async () => {
    const h = taskHarness({ observePullRequestActivity: async () => observation({ mergeable: false }) });
    void h.start();
    await settle();

    h.runTurn();
    await settle();
    for (let attempt = 1; attempt <= 2; attempt++) {
      h.hostEvent();
      await settle();
    }
    h.hostEvent();
    await settle();

    const turns = h.callsOf('beginTurnActivity') as Array<{ reason: { kind: string; paths?: string[] } }>;
    assert.deepEqual(
      turns.map((t) => t.reason.kind),
      ['assignment', 'conflict', 'conflict'],
    );
    assert.deepEqual(turns[1]!.reason.paths, ['book/hero.md']);
    assert.equal(h.callsOf('prepareConflictActivity').length, 2);
    assert.equal(h.callsOf('markNeedsPersonActivity').length, 1);
    assert.equal(h.state().landState, 'needs_person');
    const fixes = h.callsOf('finalizeTurnActivity') as FinalizeTurnInput[];
    assert.deepEqual(
      fixes.map((f) => f.reasonKind),
      ['assignment', 'conflict', 'conflict'],
      'finalize learns why the turn ran, so a fix keeps an earlier approval',
    );
  });

  it('keeps waiting when the host reports a conflict that git merges cleanly', async () => {
    // Forgejo reports a pull request as unmergeable for a moment while it rechecks it.
    const h = taskHarness({
      observePullRequestActivity: async () => observation({ mergeable: false }),
      prepareConflictActivity: async () => ({ paths: [], incomingCommits: [] }),
    });
    void h.start();
    await settle();

    h.runTurn();
    await settle();
    for (let poll = 1; poll <= 4; poll++) {
      h.hostEvent();
      await settle();
    }

    assert.equal(h.callsOf('prepareConflictActivity').length, 4);
    assert.equal(h.callsOf('beginTurnActivity').length, 1, 'no fix turn');
    assert.equal(h.callsOf('markNeedsPersonActivity').length, 0);
    assert.equal(h.state().landState, 'ready');
  });

  it('turns failed checks into a fix turn that carries the check output', async () => {
    const failing = { context: 'ci/test', description: 'failed', targetUrl: 'http://ci', logTail: 'AssertionError' };
    let observed = 0;
    const h = taskHarness({
      observePullRequestActivity: async () =>
        ++observed === 1 ? observation({ failedChecks: [failing] }) : observation({ state: 'merged', mergeCommitSha: 'm2' }),
    });
    void h.start();
    await settle();
    h.runTurn();
    await settle();
    h.hostEvent();
    await settle();

    const turns = h.callsOf('beginTurnActivity') as Array<{ reason: { kind: string; checks?: unknown[] } }>;
    assert.equal(turns[1]!.reason.kind, 'check_failed');
    assert.deepEqual(turns[1]!.reason.checks, [failing]);

    h.hostEvent();
    await settle();
    assert.equal(h.state().landState, 'landed');
  });

  it('queues a revision turn for the chosen assignee when a review asks for changes', async () => {
    const h = taskHarness();
    void h.start();
    await settle();
    h.runTurn();
    await settle();

    h.review({ verdict: 'revise', by: 'person', notes: 'Cite the second source', redispatch: true, assigneeId: 'marcus' });
    await settle();

    const turns = h.callsOf('beginTurnActivity') as Array<{ actorId: string; reason: { kind: string; notes?: string } }>;
    assert.equal(turns.length, 2);
    assert.equal(turns[1]!.actorId, 'marcus');
    assert.deepEqual(turns[1]!.reason, { kind: 'revision', notes: 'Cite the second source' });
  });

  it('ends the stream of a second turn request while one is running', async () => {
    const step = deferred<SpecialistStepOutput>();
    const h = taskHarness({ runSpecialistStepActivity: () => step.promise });
    void h.start();
    await settle();
    h.runTurn();
    await settle();

    h.runTurn({ runId: 'run_2' });
    await settle();
    assert.deepEqual(h.callsOf('rejectRunActivity'), [
      {
        ownerId: OWNER,
        taskId: TASK,
        runId: 'run_2',
        message: 'This task is already running; the new request was not started.',
      },
    ]);

    // A repeat of the running request is ignored quietly.
    h.runTurn();
    await settle();
    assert.equal(h.callsOf('rejectRunActivity').length, 1);

    step.resolve({ outcome: 'completed', finalText: 'ok', changedPaths: [], model: 'm' });
    await settle();
    assert.equal(h.callsOf('beginTurnActivity').length, 1);
  });

  it('asks a person when finished work cannot be published, and still releases the run', async () => {
    const h = taskHarness({
      finalizeTurnActivity: async () => {
        throw new Error('push rejected');
      },
    });
    void h.start();
    await settle();
    h.runTurn();
    await settle();

    assert.equal(h.state().landState, 'needs_person');
    const [needsPerson] = h.callsOf('markNeedsPersonActivity') as Array<{ reason: string }>;
    assert.match(needsPerson!.reason, /push rejected/);
    assert.equal(h.callsOf('clearActiveRunActivity').length, 1);
    assert.equal(h.callsOf('reportToChiefActivity').length, 0);
    assert.equal(h.state().turn, null);
  });

  it('discards the task mid-turn without reporting to Elena', async () => {
    const step = deferred<SpecialistStepOutput>();
    const h = taskHarness({
      runSpecialistStepActivity: () => step.promise,
      finalizeTurnActivity: async () => ({ landState: 'open', prNumber: null, report: { taskId: TASK } as unknown as WorkerReportDTO }),
    });
    const done = h.start();
    await settle();
    h.runTurn();
    await settle();
    assert.equal(h.state().turn?.status, 'RUNNING');

    h.discard();
    await done;

    const [finalized] = h.callsOf('finalizeTurnActivity') as FinalizeTurnInput[];
    assert.equal(finalized!.outcome, 'cancelled');
    assert.equal(h.callsOf('reportToChiefActivity').length, 0);
    assert.equal(h.callsOf('discardTaskActivity').length, 1);
  });

  it('pauses for MCP approvals and scopes each decision correctly', async () => {
    const steps: SpecialistStepInput[] = [];
    const script: SpecialistStepOutput[] = [
      { outcome: 'awaiting_approval', changedPaths: [], model: 'm', pendingApproval: approvalRequest({ approvalId: 'a1', connectorId: 'gh', toolName: 'create_issue' }) },
      { outcome: 'awaiting_approval', changedPaths: [], model: 'm', pendingApproval: approvalRequest({ approvalId: 'a2', connectorId: 'slack', toolName: 'post' }) },
      { outcome: 'awaiting_approval', changedPaths: [], model: 'm', pendingApproval: approvalRequest({ approvalId: 'a3', connectorId: 'gh', toolName: 'delete_repo', riskClass: 'destructive' }) },
      { outcome: 'awaiting_approval', changedPaths: [], model: 'm', pendingApproval: approvalRequest({ approvalId: 'a4', connectorId: 'gh', toolName: 'close_issue' }) },
      { outcome: 'awaiting_approval', changedPaths: [], model: 'm', pendingApproval: approvalRequest({ approvalId: 'a5', connectorId: 'gh', toolName: 'merge' }) },
      { outcome: 'completed', finalText: 'done', changedPaths: [], model: 'm' },
    ];
    const h = taskHarness({
      runSpecialistStepActivity: async (input) => {
        steps.push(input);
        return script[steps.length - 1]!;
      },
    });
    void h.start();
    await settle();
    h.runTurn();
    await settle();

    assert.equal(h.state().turn?.status, 'AWAITING_APPROVAL');
    h.approval({ approvalId: 'stale', action: 'approve_once' });
    await settle();
    assert.equal(steps.length, 1, 'a decision for another request is ignored');
    h.approval({ approvalId: 'a1', action: 'approve_once' });
    await settle();
    h.approval({ approvalId: 'a2', action: 'approve_turn' });
    await settle();
    h.approval({ approvalId: 'a3', action: 'approve_turn' });
    await settle();
    h.approval({ approvalId: 'a4', action: 'deny', reason: 'Leave issues open' });
    await settle();
    h.elapse(); // a5 times out
    await settle();

    assert.equal(steps.length, 6);
    assert.deepEqual(steps[1]!.oneShotApprovedTools, ['gh:create_issue']);
    assert.deepEqual(steps[2]!.oneShotApprovedTools, [], 'a one-shot approval is used once');
    assert.deepEqual(steps[2]!.preApprovedTools, ['slack:post']);
    assert.deepEqual(steps[3]!.oneShotApprovedTools, ['gh:delete_repo'], 'destructive tools are approved one call at a time');
    assert.deepEqual(steps[3]!.preApprovedTools, ['slack:post']);
    assert.match(steps[4]!.resumeNote ?? '', /denied.*Leave issues open/);
    assert.match(steps[5]!.resumeNote ?? '', /timed out/);
    assert.equal(h.state().turn, null);
    assert.equal(h.callsOf('finalizeTurnActivity').length, 1);
  });
});

describe('chief workflow', () => {
  function chiefHarness() {
    const turns: ChiefTurnInput[] = [];
    const gate = { current: deferred<void>() };
    let onInput: ((input: ChiefInput) => void) | null = null;
    let onStop: ((turnId: string) => void) | null = null;
    const waiters: Waiter[] = [];
    let n = 0;
    const activities: ChiefActivities = {
      runChiefTurnActivity: async (input) => {
        turns.push(input);
        await gate.current.promise;
      },
    };
    const recheck = () => {
      for (const w of [...waiters]) {
        if (w.predicate()) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(true);
        }
      }
    };
    const done = executeChiefWorkflow(
      { ownerId: OWNER },
      {
        activities,
        newTurnId: () => `turn_${++n}`,
        onInput: (h) => {
          onInput = h;
        },
        onStop: (h) => {
          onStop = h;
        },
        wait: (predicate) =>
          predicate() ? Promise.resolve(true) : new Promise((resolve) => waiters.push({ predicate, resolve })),
        async runCancellable(fn) {
          await fn();
          return { cancelled: false };
        },
        cancelCurrent: () => {},
        shouldContinueAsNew: () => false,
        continueAsNew: () => Promise.reject(new Error('not used')),
      },
    );
    return {
      turns,
      done,
      send: (input: ChiefInput) => {
        onInput?.(input);
        recheck();
      },
      stop: (turnId: string) => onStop?.(turnId),
      finishTurn: () => {
        const finished = gate.current;
        gate.current = deferred<void>();
        finished.resolve();
      },
      elapse: () => {
        for (const w of waiters.splice(0)) w.resolve(false);
      },
    };
  }

  const reportFor = (i: number): ChiefInput => ({
    kind: 'worker_report',
    report: { taskId: `task-${i}` } as unknown as WorkerReportDTO,
  });

  it('gives each human message its own turn and batches worker reports eight at a time', async () => {
    const c = chiefHarness();
    await settle();
    c.send({ kind: 'human', turnId: 'h1', message: 'Plan the book' });
    await settle();
    for (let i = 1; i <= 10; i++) c.send(reportFor(i));
    c.send({ kind: 'human', turnId: 'h2', message: 'Status?' });
    c.send({ kind: 'human', turnId: 'h3', message: 'Never mind' });
    c.stop('h3');

    for (let i = 0; i < 4; i++) {
      c.finishTurn();
      await settle();
    }
    c.elapse();
    await c.done;

    assert.deepEqual(
      c.turns.map((t) => (t.human ? `human:${t.turnId}` : `reports:${t.reports.length}`)),
      ['human:h1', 'reports:8', 'reports:2', 'human:h2'],
    );
  });
});

describe('workflow contracts', () => {
  it('classifies transient and permanent agent errors', () => {
    assert.equal(isTransientAgentError(new Error('ECONNRESET while calling the model')), true);
    assert.equal(isTransientAgentError(new Error('HTTP 503 Service Unavailable')), true);
    assert.equal(isTransientAgentError(Object.assign(new Error('rate limit'), { status: 429 })), true);
    assert.equal(isTransientAgentError(new Error('Invalid API key provided')), false);
    assert.equal(isTransientAgentError(Object.assign(new Error('Unauthorized'), { status: 401 })), false);
    assert.equal(isTransientAgentError(new Error('MCP_CREDENTIAL_KEY must be configured')), false);
  });

  it('builds tenant-scoped workflow ids', () => {
    assert.equal(buildTaskWorkflowId('a', 't1'), buildTaskWorkflowId('a', 't1'));
    assert.notEqual(buildTaskWorkflowId('a', 't1'), buildTaskWorkflowId('b', 't1'));
    assert.notEqual(buildChiefWorkflowId('a'), buildChiefWorkflowId('b'));
  });

  it('keeps the workflow module free of Node I/O and service imports', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'packages/workflows/src/workflows.ts'), 'utf8');
    for (const mod of ['node:', "'fs'", "'crypto'", "'http'", '@dispatch/db', '@dispatch/platform', '@dispatch/runtime']) {
      assert.equal(src.includes(mod), false, `workflows.ts must not import ${mod}`);
    }
  });

  it('parses the pre-bundled workflow artifact when present', () => {
    const bundlePath = path.resolve(process.cwd(), 'packages/workflows/dist/temporal-workflow-bundle.js');
    if (!fs.existsSync(bundlePath)) return;
    const code = fs.readFileSync(bundlePath, 'utf8');
    assert.ok(code.length > 500);
    assert.doesNotThrow(() => new vm.Script(code, { filename: 'temporal-workflow-bundle.js' }));
  });
});
