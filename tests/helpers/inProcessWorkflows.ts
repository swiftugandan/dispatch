import crypto from 'node:crypto';
import type {
  ApprovalSignalPayload,
  ChiefInput,
  ReviewSignalPayload,
  RunTurnSignalPayload,
  TaskWorkflowState,
} from '@dispatch/contracts';
import type { TaskSignals, TemporalOrchestrator } from '@dispatch/runtime';
import {
  executeChiefWorkflow,
  executeTaskWorkflow,
  type ChiefActivities,
  type TaskActivities,
} from '@dispatch/workflows';

/**
 * Runs the real task and chief workflow code in this process, with plain promises in place of
 * Temporal's primitives: signals buffer until a handler exists, timers are scaled down, and every
 * workflow ends when the harness closes. End-to-end tests use it to drive real activities, real
 * git and the fake code host without a Temporal server.
 */
export class InProcessOrchestrator implements TemporalOrchestrator {
  private activities: (TaskActivities & ChiefActivities) | null = null;
  private readonly tasks = new Map<string, TaskInstance>();
  private readonly chiefs = new Map<string, ChiefInstance>();
  private closed = false;
  readonly errors: unknown[] = [];

  /** `timeScale` divides every workflow timer, so a 15 s host poll takes 15 s / timeScale. */
  constructor(private readonly timeScale = 100) {}

  bind(activities: TaskActivities & ChiefActivities): void {
    this.activities = activities;
  }

  async ping(): Promise<boolean> {
    return !this.closed;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.tasks.values()].map((t) => t.done));
    await Promise.allSettled([...this.chiefs.values()].map((c) => c.done));
  }

  private wait = async (predicate: () => boolean, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs / this.timeScale;
    for (;;) {
      if (this.closed) throw new WorkflowClosed();
      if (predicate()) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  private task(ownerId: string, taskId: string): TaskInstance {
    const key = `${ownerId}:${taskId}`;
    const existing = this.tasks.get(key);
    if (existing && !existing.finished) return existing;
    const instance = new TaskInstance();
    this.tasks.set(key, instance);
    const activities = this.activities;
    if (!activities) throw new Error('InProcessOrchestrator.bind() was not called.');
    let scope: AbortController | null = null;
    instance.done = executeTaskWorkflow(
      { ownerId, taskId },
      {
        workflowId: `dispatch-task-${ownerId}-${taskId}`,
        activities,
        newRunId: () => `run_${crypto.randomBytes(10).toString('hex')}`,
        setStateHandler: (handler) => {
          instance.state = handler;
        },
        onRunTurn: (h) => instance.on('runTurnSignal', h),
        onApproval: (h) => instance.on('approvalSignal', h),
        onStop: (h) => instance.on('stopTurnSignal', h),
        onReview: (h) => instance.on('reviewSignal', h),
        onHostEvent: (h) => instance.on('hostEventSignal', h),
        onDiscard: (h) => instance.on('discardSignal', h),
        wait: this.wait,
        async runCancellable(fn) {
          scope = new AbortController();
          try {
            return { cancelled: false as const, value: await fn() };
          } finally {
            scope = null;
          }
        },
        cancelCurrent: () => scope?.abort(),
        runNonCancellable: (fn) => fn(),
        shouldContinueAsNew: () => false,
        continueAsNew: () => Promise.reject(new Error('continueAsNew is not used in process')),
      },
    )
      .catch((err) => {
        if (!(err instanceof WorkflowClosed)) this.errors.push(err);
      })
      .finally(() => {
        instance.finished = true;
      });
    return instance;
  }

  async signalTask<K extends keyof TaskSignals>(ownerId: string, taskId: string, signal: K, payload: TaskSignals[K]): Promise<void> {
    this.task(ownerId, taskId).deliver(signal, payload);
  }

  async signalRunningTask<K extends keyof TaskSignals>(
    ownerId: string,
    taskId: string,
    signal: K,
    payload: TaskSignals[K],
  ): Promise<boolean> {
    const instance = this.tasks.get(`${ownerId}:${taskId}`);
    if (!instance || instance.finished) return false;
    instance.deliver(signal, payload);
    return true;
  }

  async queryTaskState(ownerId: string, taskId: string): Promise<TaskWorkflowState | null> {
    return this.tasks.get(`${ownerId}:${taskId}`)?.state?.() ?? null;
  }

  async sendChiefInput(ownerId: string, input: ChiefInput): Promise<void> {
    let chief = this.chiefs.get(ownerId);
    if (!chief || chief.finished) {
      const instance = new ChiefInstance();
      chief = instance;
      this.chiefs.set(ownerId, instance);
      const activities = this.activities;
      if (!activities) throw new Error('InProcessOrchestrator.bind() was not called.');
      instance.done = executeChiefWorkflow(
        { ownerId },
        {
          activities,
          newTurnId: () => `run_${crypto.randomBytes(10).toString('hex')}`,
          onInput: (h) => {
            instance.onInput = h;
            for (const queued of instance.buffer.splice(0)) h(queued);
          },
          onStop: () => {},
          wait: this.wait,
          async runCancellable(fn) {
            await fn();
            return { cancelled: false };
          },
          cancelCurrent: () => {},
          shouldContinueAsNew: () => false,
          continueAsNew: () => Promise.reject(new Error('continueAsNew is not used in process')),
        },
      )
        .catch((err) => {
          if (!(err instanceof WorkflowClosed)) this.errors.push(err);
        })
        .finally(() => {
          instance.finished = true;
        });
    }
    if (chief.onInput) chief.onInput(input);
    else chief.buffer.push(input);
  }

  async stopChiefTurn(): Promise<void> {}
}

class WorkflowClosed extends Error {}

type Handler = (payload: never) => void;

class TaskInstance {
  done: Promise<void> = Promise.resolve();
  finished = false;
  state: (() => TaskWorkflowState) | null = null;
  private readonly handlers = new Map<string, Handler>();
  private readonly buffered: Array<{ signal: string; payload: unknown }> = [];

  on(signal: 'runTurnSignal', h: (p: RunTurnSignalPayload) => void): void;
  on(signal: 'approvalSignal', h: (p: ApprovalSignalPayload) => void): void;
  on(signal: 'reviewSignal', h: (p: ReviewSignalPayload) => void): void;
  on(signal: 'stopTurnSignal' | 'hostEventSignal' | 'discardSignal', h: () => void): void;
  on(signal: string, h: (p: never) => void): void {
    this.handlers.set(signal, h as Handler);
    for (const item of this.buffered.filter((b) => b.signal === signal)) {
      (h as (p: unknown) => void)(item.payload);
    }
    for (let i = this.buffered.length - 1; i >= 0; i--) {
      if (this.buffered[i]!.signal === signal) this.buffered.splice(i, 1);
    }
  }

  deliver(signal: string, payload: unknown): void {
    const h = this.handlers.get(signal) as ((p: unknown) => void) | undefined;
    if (h) h(payload);
    else this.buffered.push({ signal, payload });
  }
}

class ChiefInstance {
  done: Promise<void> = Promise.resolve();
  finished = false;
  onInput: ((input: ChiefInput) => void) | null = null;
  buffer: ChiefInput[] = [];
}
