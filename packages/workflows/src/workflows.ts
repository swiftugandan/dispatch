import {
  CancellationScope,
  condition,
  continueAsNew,
  defineQuery,
  defineSignal,
  isCancellation,
  proxyActivities,
  setHandler,
  uuid4,
  workflowInfo,
} from '@temporalio/workflow';
import type {
  ApprovalSignalPayload,
  ChiefInput,
  ChiefTurnInput,
  ChiefWorkflowInput,
  FinalizeTurnInput,
  FinalizeTurnOutput,
  LandState,
  PullRequestObservation,
  ReviewSignalPayload,
  RunTurnSignalPayload,
  SpecialistStepInput,
  SpecialistStepOutput,
  TaskWorkflowCarriedState,
  TaskWorkflowInput,
  TaskWorkflowState,
  TurnReason,
  WorkerActorId,
  WorkerReportDTO,
} from '@dispatch/contracts';

// ---------------------------------------------------------------------------------------------
// Signals and queries
// ---------------------------------------------------------------------------------------------

export const runTurnSignal = defineSignal<[RunTurnSignalPayload]>('runTurnSignal');
export const approvalSignal = defineSignal<[ApprovalSignalPayload]>('approvalSignal');
export const stopTurnSignal = defineSignal<[]>('stopTurnSignal');
export const reviewSignal = defineSignal<[ReviewSignalPayload]>('reviewSignal');
export const hostEventSignal = defineSignal<[]>('hostEventSignal');
export const discardSignal = defineSignal<[]>('discardSignal');
export const taskStateQuery = defineQuery<TaskWorkflowState>('taskStateQuery');

export const chiefInputSignal = defineSignal<[ChiefInput]>('chiefInputSignal');
export const chiefStopSignal = defineSignal<[string]>('chiefStopSignal');

// ---------------------------------------------------------------------------------------------
// Activities
// ---------------------------------------------------------------------------------------------

export interface TaskStateSnapshot {
  landState: LandState;
  prNumber: number | null;
  assigneeId: WorkerActorId | null;
}

export interface ObservationOutcome {
  observation: PullRequestObservation;
}

export interface TaskActivities {
  loadTaskStateActivity(input: { ownerId: string; taskId: string }): Promise<TaskStateSnapshot | null>;
  beginTurnActivity(input: {
    ownerId: string;
    taskId: string;
    runId: string;
    workflowId: string;
    actorId: WorkerActorId;
    reason: TurnReason;
  }): Promise<void>;
  runSpecialistStepActivity(input: SpecialistStepInput): Promise<SpecialistStepOutput>;
  finalizeTurnActivity(input: FinalizeTurnInput): Promise<FinalizeTurnOutput>;
  clearActiveRunActivity(input: { ownerId: string; taskId: string; runId: string }): Promise<void>;
  /** Ends the event stream of a turn request the workflow did not start. */
  rejectRunActivity(input: { ownerId: string; taskId: string; runId: string; message: string }): Promise<void>;
  reportToChiefActivity(input: { ownerId: string; report: WorkerReportDTO }): Promise<void>;
  recordReviewActivity(input: {
    ownerId: string;
    taskId: string;
    review: ReviewSignalPayload;
  }): Promise<{ landState: LandState }>;
  observePullRequestActivity(input: {
    ownerId: string;
    taskId: string;
  }): Promise<PullRequestObservation>;
  markLandedActivity(input: {
    ownerId: string;
    taskId: string;
    mergeCommitSha: string | null;
  }): Promise<void>;
  prepareConflictActivity(input: {
    ownerId: string;
    taskId: string;
  }): Promise<{ paths: string[]; incomingCommits: string[] }>;
  acceptForeignCommitsActivity(input: {
    ownerId: string;
    taskId: string;
    commits: string[];
  }): Promise<void>;
  markNeedsPersonActivity(input: { ownerId: string; taskId: string; reason: string }): Promise<void>;
  markClosedActivity(input: { ownerId: string; taskId: string }): Promise<void>;
  discardTaskActivity(input: { ownerId: string; taskId: string }): Promise<void>;
}

export interface ChiefActivities {
  runChiefTurnActivity(input: ChiefTurnInput): Promise<void>;
}

const stepActivities = proxyActivities<Pick<TaskActivities, 'runSpecialistStepActivity'>>({
  startToCloseTimeout: '10 minutes',
  heartbeatTimeout: '45 seconds',
  cancellationType: 'WAIT_CANCELLATION_COMPLETED',
  retry: {
    initialInterval: '2 seconds',
    backoffCoefficient: 2,
    maximumInterval: '30 seconds',
    maximumAttempts: 3,
    nonRetryableErrorTypes: ['NonRetryableAgentError'],
  },
});

const taskActivities = proxyActivities<Omit<TaskActivities, 'runSpecialistStepActivity'>>({
  startToCloseTimeout: '2 minutes',
  retry: {
    initialInterval: '1 second',
    backoffCoefficient: 2,
    maximumInterval: '30 seconds',
    maximumAttempts: 8,
  },
});

// `proxyActivities` returns a Proxy with no own keys, so the two sets cannot be spread together:
// delegate by name instead, giving the specialist step its own timeouts and retries.
const allTaskActivities = new Proxy({} as TaskActivities, {
  get: (_target, name) =>
    name === 'runSpecialistStepActivity'
      ? stepActivities.runSpecialistStepActivity
      : (taskActivities as Record<string | symbol, unknown>)[name],
});

// Elena's turn applies board changes as it goes, so a retry could apply them twice: one attempt.
const chiefActivities = proxyActivities<ChiefActivities>({
  startToCloseTimeout: '6 minutes',
  heartbeatTimeout: '30 seconds',
  cancellationType: 'WAIT_CANCELLATION_COMPLETED',
  retry: { maximumAttempts: 1 },
});

// ---------------------------------------------------------------------------------------------
// Task workflow
// ---------------------------------------------------------------------------------------------

/** How often an open pull request is re-read when no webhook arrives. */
export const HOST_POLL_MS = 15_000;
/** How long an idle task workflow stays alive before it completes. */
export const TASK_IDLE_MS = 60 * 60 * 1000;
const APPROVAL_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const MAX_APPROVAL_LOOPS = 12;
/** Failed fix attempts of one kind before a person is asked to step in. */
export const MAX_FAILURE_STREAK = 2;
const TERMINAL_STATES: LandState[] = ['landed', 'no_changes', 'discarded'];
const AWAITING_HOST_STATES: LandState[] = ['ready', 'awaiting_person', 'landing'];

export interface TaskWorkflowRuntime {
  workflowId: string;
  activities: TaskActivities;
  newRunId(): string;
  setStateHandler(handler: () => TaskWorkflowState): void;
  onRunTurn(handler: (payload: RunTurnSignalPayload) => void): void;
  onApproval(handler: (payload: ApprovalSignalPayload) => void): void;
  onStop(handler: () => void): void;
  onReview(handler: (payload: ReviewSignalPayload) => void): void;
  onHostEvent(handler: () => void): void;
  onDiscard(handler: () => void): void;
  wait(predicate: () => boolean, timeoutMs: number): Promise<boolean>;
  /** Runs `fn` in a scope that `cancelCurrent` cancels; resolves `cancelled: true` if it was. */
  runCancellable<T>(fn: () => Promise<T>): Promise<{ cancelled: true } | { cancelled: false; value: T }>;
  cancelCurrent(): void;
  runNonCancellable<T>(fn: () => Promise<T>): Promise<T>;
  shouldContinueAsNew(): boolean;
  continueAsNew(input: TaskWorkflowInput): Promise<never>;
}

type TurnRunState = NonNullable<TaskWorkflowState['turn']>;

export async function executeTaskWorkflow(
  input: TaskWorkflowInput,
  rt: TaskWorkflowRuntime,
): Promise<void> {
  const { ownerId, taskId } = input;
  const act = rt.activities;

  // Handlers are registered before the first await: Temporal buffers early signals, but a query
  // that arrives before its handler exists fails.
  const carried: TaskWorkflowCarriedState = input.carried ?? {
    landState: 'open',
    prNumber: null,
    failureStreak: null,
    lastActorId: null,
    pendingTurns: [],
  };
  let landState: LandState = carried.landState;
  let prNumber = carried.prNumber;
  let failureStreak = carried.failureStreak;
  let lastActorId = carried.lastActorId;
  const pendingTurns: RunTurnSignalPayload[] = [...carried.pendingTurns];
  let turn: TurnRunState | null = null;
  let pendingReview: ReviewSignalPayload | null = null;
  let hostNudged = false;
  let discardRequested = false;

  // Per-turn signal state. Steering guidance does not pass through the workflow: it goes to the
  // run's Redis list, which the running step drains.
  let approvalDecision: ApprovalSignalPayload | null = null;

  rt.setStateHandler(() => ({
    ownerId,
    taskId,
    landState,
    prNumber,
    turn: turn ? { ...turn } : null,
  }));

  rt.onRunTurn((payload) => {
    if (turn?.runId === payload.runId) return;
    if (pendingTurns.some((t) => t.runId === payload.runId)) return;
    // One turn at a time. A second request while one is queued or running is redundant; its
    // caller may already follow its stream, so that stream is ended with an explanation.
    if (turn || pendingTurns.length > 0) {
      void act.rejectRunActivity({
        ownerId,
        taskId,
        runId: payload.runId,
        message: 'This task is already running; the new request was not started.',
      });
      return;
    }
    pendingTurns.push(payload);
  });
  rt.onApproval((payload) => {
    if (turn?.pendingApproval && payload?.approvalId === turn.pendingApproval.approvalId) {
      approvalDecision = payload;
    }
  });
  rt.onStop(() => {
    if (turn) rt.cancelCurrent();
  });
  rt.onReview((payload) => {
    pendingReview = payload;
  });
  rt.onHostEvent(() => {
    hostNudged = true;
  });
  rt.onDiscard(() => {
    discardRequested = true;
    if (turn) rt.cancelCurrent();
  });

  if (!input.carried) {
    const snapshot = await act.loadTaskStateActivity({ ownerId, taskId });
    landState = snapshot?.landState ?? 'open';
    prNumber = snapshot?.prNumber ?? null;
    lastActorId = snapshot?.assigneeId ?? null;
  }

  const queueFollowUp = (reason: TurnReason) => {
    if (!lastActorId) return;
    pendingTurns.push({ runId: rt.newRunId(), actorId: lastActorId, reason });
  };

  const bumpStreak = (kind: string): boolean => {
    failureStreak =
      failureStreak && failureStreak.kind === kind
        ? { kind, count: failureStreak.count + 1 }
        : { kind, count: 1 };
    return failureStreak.count > MAX_FAILURE_STREAK;
  };

  const runTurn = async (request: RunTurnSignalPayload): Promise<void> => {
    lastActorId = request.actorId;
    turn = {
      runId: request.runId,
      actorId: request.actorId,
      status: 'RUNNING',
      stepCount: 0,
      pendingApproval: null,
      lastError: null,
    };
    approvalDecision = null;
    const current = turn;

    await act.beginTurnActivity({
      ownerId,
      taskId,
      runId: request.runId,
      workflowId: rt.workflowId,
      actorId: request.actorId,
      reason: request.reason,
    });

    const turnApprovedTools = new Set<string>();
    let nextOneShotTools: string[] = [];
    let resumeNote: string | undefined;
    let summary = '';

    const steps = async (): Promise<'completed' | 'failed'> => {
      for (let loop = 0; loop < MAX_APPROVAL_LOOPS; loop++) {
        current.status = 'RUNNING';
        current.stepCount += 1;
        const oneShotForStep = nextOneShotTools.splice(0, nextOneShotTools.length);
        const result = await act.runSpecialistStepActivity({
          ownerId,
          taskId,
          runId: request.runId,
          actorId: request.actorId,
          workflowId: rt.workflowId,
          stepNumber: current.stepCount,
          reason: request.reason,
          model: request.model,
          preApprovedTools: Array.from(turnApprovedTools),
          oneShotApprovedTools: oneShotForStep,
          resumeNote,
          traceContext: input.traceContext,
        });

        if (result.outcome === 'completed') {
          summary = result.finalText ?? '';
          return 'completed';
        }
        if (result.outcome === 'failed') {
          current.lastError = result.errorMessage ?? 'The agent run failed.';
          return 'failed';
        }

        // Awaiting an operator decision on an MCP write action.
        const pending = result.pendingApproval;
        if (!pending) {
          current.lastError = 'The agent paused without an approval request.';
          return 'failed';
        }
        current.status = 'AWAITING_APPROVAL';
        current.pendingApproval = pending;
        approvalDecision = null;
        const decided = await rt.wait(() => approvalDecision !== null, APPROVAL_WAIT_TIMEOUT_MS);
        current.pendingApproval = null;
        const decision = approvalDecision as ApprovalSignalPayload | null;
        if (!decided || !decision) {
          resumeNote = `Operator approval for MCP tool "${pending.toolName}" on "${pending.connectorName}" timed out. Proceed without executing this write action.`;
          continue;
        }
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
      }
      current.lastError = 'Maximum approval pause/resume cycles reached.';
      return 'failed';
    };

    let outcome: 'completed' | 'failed' | 'cancelled';
    try {
      const ran = await rt.runCancellable(steps);
      outcome = ran.cancelled ? 'cancelled' : ran.value;
    } catch (err) {
      outcome = 'failed';
      current.lastError = err instanceof Error ? err.message : String(err);
    }
    current.status = outcome === 'completed' ? 'COMPLETED' : outcome === 'cancelled' ? 'CANCELLED' : 'FAILED';

    await rt.runNonCancellable(async () => {
      let report: WorkerReportDTO | null = null;
      try {
        const finalized = await act.finalizeTurnActivity({
          ownerId,
          taskId,
          runId: request.runId,
          actorId: request.actorId,
          outcome,
          reasonKind: request.reason.kind,
          summary,
          errorMessage: current.lastError ?? undefined,
          model: request.model,
        });
        landState = finalized.landState;
        prNumber = finalized.prNumber;
        report = finalized.report;
      } catch (err) {
        // The work is saved but could not be published. A person decides what happens next;
        // the workflow itself keeps serving the task.
        const message = err instanceof Error ? err.message : String(err);
        await act.markNeedsPersonActivity({
          ownerId,
          taskId,
          reason: `The finished work could not be published to the project: ${message}`,
        });
        landState = 'needs_person';
      }
      await act.clearActiveRunActivity({ ownerId, taskId, runId: request.runId });
      if (report && !discardRequested) {
        await act.reportToChiefActivity({ ownerId, report });
      }
    });
    turn = null;
  };

  const handleReview = async (review: ReviewSignalPayload): Promise<void> => {
    const result = await act.recordReviewActivity({ ownerId, taskId, review });
    landState = result.landState;
    if (review.verdict === 'revise') {
      failureStreak = null;
      if (review.redispatch) {
        const actorId = review.assigneeId ?? lastActorId;
        if (actorId) {
          lastActorId = actorId;
          pendingTurns.push({
            runId: rt.newRunId(),
            actorId,
            reason: { kind: 'revision', notes: review.notes },
          });
        }
      }
    }
  };

  const observeHost = async (): Promise<void> => {
    const obs = await act.observePullRequestActivity({ ownerId, taskId });
    if (obs.state === 'merged') {
      await act.markLandedActivity({ ownerId, taskId, mergeCommitSha: obs.mergeCommitSha });
      landState = 'landed';
      failureStreak = null;
      return;
    }
    if (obs.state === 'closed' || obs.state === 'missing') {
      await act.markClosedActivity({ ownerId, taskId });
      landState = 'discarded';
      return;
    }
    if (obs.dependencyProblem) {
      await act.markNeedsPersonActivity({ ownerId, taskId, reason: obs.dependencyProblem });
      landState = 'needs_person';
      return;
    }
    if (obs.foreignCommits.length > 0) {
      await act.acceptForeignCommitsActivity({ ownerId, taskId, commits: obs.foreignCommits });
      landState = 'ready';
      return;
    }
    if (obs.mergeable === false) {
      const streakBefore = failureStreak;
      if (bumpStreak('conflict')) {
        await act.markNeedsPersonActivity({
          ownerId,
          taskId,
          reason: 'The change still conflicts with the project after two attempts to resolve it.',
        });
        landState = 'needs_person';
        return;
      }
      const conflict = await act.prepareConflictActivity({ ownerId, taskId });
      if (conflict.paths.length === 0) {
        // The host was rechecking the pull request; git merges it cleanly. Nothing to fix.
        failureStreak = streakBefore;
        return;
      }
      landState = 'conflicted';
      queueFollowUp({ kind: 'conflict', ...conflict });
      return;
    }
    if (obs.failedChecks.length > 0) {
      if (bumpStreak('check_failed')) {
        await act.markNeedsPersonActivity({
          ownerId,
          taskId,
          reason: `Checks still fail after two attempts to fix them: ${obs.failedChecks.map((c) => c.context).join(', ')}.`,
        });
        landState = 'needs_person';
        return;
      }
      landState = 'check_failed';
      queueFollowUp({ kind: 'check_failed', checks: obs.failedChecks });
      return;
    }
    if (obs.newComments.length > 0) {
      queueFollowUp({
        kind: 'review_comments',
        comments: obs.newComments.map(({ author, body, path, line }) => ({ author, body, path, line })),
      });
    }
  };

  for (;;) {
    const awaitingHost = AWAITING_HOST_STATES.includes(landState) && prNumber !== null;
    const woke = await rt.wait(
      () => discardRequested || pendingTurns.length > 0 || pendingReview !== null || hostNudged,
      awaitingHost ? HOST_POLL_MS : TASK_IDLE_MS,
    );

    if (discardRequested) {
      await act.discardTaskActivity({ ownerId, taskId });
      return;
    }

    const next = pendingTurns.shift();
    if (next) {
      await runTurn(next);
    } else if (pendingReview) {
      const review: ReviewSignalPayload = pendingReview;
      pendingReview = null;
      await handleReview(review);
    } else if (awaitingHost) {
      hostNudged = false;
      await observeHost();
    } else if (!woke) {
      hostNudged = false;
      // Idle with nothing in flight: complete. A later signal starts a fresh run that reloads
      // its state from the database.
      if (TERMINAL_STATES.includes(landState) || landState === 'open' || landState === 'needs_person') {
        return;
      }
    } else {
      hostNudged = false;
    }

    if (!turn && rt.shouldContinueAsNew()) {
      await rt.continueAsNew({
        ownerId,
        taskId,
        traceContext: input.traceContext,
        carried: { landState, prNumber, failureStreak, lastActorId, pendingTurns },
      });
    }
  }
}

export async function TaskWorkflow(input: TaskWorkflowInput): Promise<void> {
  let currentScope: CancellationScope | null = null;
  return executeTaskWorkflow(input, {
    workflowId: workflowInfo().workflowId,
    activities: allTaskActivities,
    newRunId: () => `run_${uuid4().replace(/-/g, '').slice(0, 20)}`,
    setStateHandler: (handler) => setHandler(taskStateQuery, handler),
    onRunTurn: (handler) => setHandler(runTurnSignal, handler),
    onApproval: (handler) => setHandler(approvalSignal, handler),
    onStop: (handler) => setHandler(stopTurnSignal, handler),
    onReview: (handler) => setHandler(reviewSignal, handler),
    onHostEvent: (handler) => setHandler(hostEventSignal, handler),
    onDiscard: (handler) => setHandler(discardSignal, handler),
    wait: (predicate, timeoutMs) => condition(predicate, timeoutMs),
    async runCancellable(fn) {
      const scope = new CancellationScope();
      currentScope = scope;
      try {
        const value = await scope.run(fn);
        return { cancelled: false as const, value };
      } catch (err) {
        if (isCancellation(err)) return { cancelled: true as const };
        throw err;
      } finally {
        currentScope = null;
      }
    },
    cancelCurrent: () => currentScope?.cancel(),
    runNonCancellable: (fn) => CancellationScope.nonCancellable(fn),
    shouldContinueAsNew: () => workflowInfo().continueAsNewSuggested,
    continueAsNew: (next) => continueAsNew<typeof TaskWorkflow>(next),
  });
}

// ---------------------------------------------------------------------------------------------
// Chief workflow: Elena's turns for one owner, strictly one at a time
// ---------------------------------------------------------------------------------------------

/** How long Elena's workflow stays alive with nothing to do. */
export const CHIEF_IDLE_MS = 30 * 60 * 1000;
const MAX_REPORTS_PER_TURN = 8;

export interface ChiefWorkflowRuntime {
  activities: ChiefActivities;
  newTurnId(): string;
  onInput(handler: (input: ChiefInput) => void): void;
  onStop(handler: (turnId: string) => void): void;
  wait(predicate: () => boolean, timeoutMs: number): Promise<boolean>;
  runCancellable<T>(fn: () => Promise<T>): Promise<{ cancelled: boolean }>;
  cancelCurrent(): void;
  shouldContinueAsNew(): boolean;
  continueAsNew(input: ChiefWorkflowInput): Promise<never>;
}

export async function executeChiefWorkflow(
  input: ChiefWorkflowInput,
  rt: ChiefWorkflowRuntime,
): Promise<void> {
  const pending: ChiefInput[] = [...(input.pending ?? [])];
  let currentTurnId: string | null = null;

  rt.onInput((next) => {
    pending.push(next);
  });
  rt.onStop((turnId) => {
    if (turnId === currentTurnId) {
      rt.cancelCurrent();
      return;
    }
    const idx = pending.findIndex((p) => p.kind === 'human' && p.turnId === turnId);
    if (idx >= 0) pending.splice(idx, 1);
  });

  for (;;) {
    const woke = await rt.wait(() => pending.length > 0, CHIEF_IDLE_MS);
    if (!woke) return;

    // A human message is its own turn, in arrival order. Consecutive worker reports are
    // reviewed together so a burst of finished tasks costs one turn.
    const first = pending[0];
    let turnInput: ChiefTurnInput;
    if (first.kind === 'human') {
      pending.shift();
      turnInput = { ownerId: input.ownerId, turnId: first.turnId, human: first.message, reports: [] };
    } else {
      const reports: WorkerReportDTO[] = [];
      while (pending.length > 0 && pending[0].kind === 'worker_report' && reports.length < MAX_REPORTS_PER_TURN) {
        const item = pending.shift() as Extract<ChiefInput, { kind: 'worker_report' }>;
        reports.push(item.report);
      }
      turnInput = { ownerId: input.ownerId, turnId: rt.newTurnId(), human: null, reports };
    }

    currentTurnId = turnInput.turnId;
    try {
      await rt.runCancellable(() => rt.activities.runChiefTurnActivity(turnInput));
    } catch {
      // The activity records its own failure for the owner; keep serving later input.
    } finally {
      currentTurnId = null;
    }

    if (rt.shouldContinueAsNew()) {
      await rt.continueAsNew({ ownerId: input.ownerId, pending });
    }
  }
}

export async function ChiefWorkflow(input: ChiefWorkflowInput): Promise<void> {
  let currentScope: CancellationScope | null = null;
  return executeChiefWorkflow(input, {
    activities: chiefActivities,
    newTurnId: () => `run_${uuid4().replace(/-/g, '').slice(0, 20)}`,
    onInput: (handler) => setHandler(chiefInputSignal, handler),
    onStop: (handler) => setHandler(chiefStopSignal, handler),
    wait: (predicate, timeoutMs) => condition(predicate, timeoutMs),
    async runCancellable(fn) {
      const scope = new CancellationScope();
      currentScope = scope;
      try {
        await scope.run(fn);
        return { cancelled: false };
      } catch (err) {
        if (isCancellation(err)) return { cancelled: true };
        throw err;
      } finally {
        currentScope = null;
      }
    },
    cancelCurrent: () => currentScope?.cancel(),
    shouldContinueAsNew: () => workflowInfo().continueAsNewSuggested,
    continueAsNew: (next) => continueAsNew<typeof ChiefWorkflow>(next),
  });
}
