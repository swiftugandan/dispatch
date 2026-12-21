import { Client, Connection, WorkflowNotFoundError } from '@temporalio/client';
import type {
  ApprovalSignalPayload,
  ChiefInput,
  ChiefWorkflowInput,
  ReviewSignalPayload,
  RunTurnSignalPayload,
  TaskWorkflowInput,
  TaskWorkflowState,
} from '@dispatch/contracts';
import { injectTraceContext, type ServerConfig } from '@dispatch/platform';

/** Signals a task workflow accepts, with their payloads. */
export interface TaskSignals {
  runTurnSignal: RunTurnSignalPayload;
  approvalSignal: ApprovalSignalPayload;
  stopTurnSignal: undefined;
  reviewSignal: ReviewSignalPayload;
  hostEventSignal: undefined;
  discardSignal: undefined;
}

/**
 * The only door into durable orchestration. Every caller (API routes, Elena's turns, webhooks)
 * talks to task and chief workflows through this interface, so starting a workflow on first use
 * and routing signals stay in one place.
 */
export interface TemporalOrchestrator {
  ping(): Promise<boolean>;
  close(): Promise<void>;
  /** Delivers a signal to the task's workflow, starting the workflow if it is not running. */
  signalTask<K extends keyof TaskSignals>(
    ownerId: string,
    taskId: string,
    signal: K,
    payload: TaskSignals[K],
  ): Promise<void>;
  /** Delivers a signal only if the task's workflow is running; returns whether it was. */
  signalRunningTask<K extends keyof TaskSignals>(
    ownerId: string,
    taskId: string,
    signal: K,
    payload: TaskSignals[K],
  ): Promise<boolean>;
  queryTaskState(ownerId: string, taskId: string): Promise<TaskWorkflowState | null>;
  sendChiefInput(ownerId: string, input: ChiefInput): Promise<void>;
  stopChiefTurn(ownerId: string, turnId: string): Promise<void>;
}

function safeId(value: string, max: number): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, max);
}

export function buildTaskWorkflowId(ownerId: string, taskId: string): string {
  return `dispatch-task-${safeId(ownerId, 48)}-${safeId(taskId, 64)}`;
}

export function buildChiefWorkflowId(ownerId: string): string {
  return `dispatch-chief-${safeId(ownerId, 48)}`;
}

export class TemporalClientOrchestrator implements TemporalOrchestrator {
  private readonly config: ServerConfig;
  private connectionPromise: Promise<Connection> | null = null;
  private client: Client | null = null;

  constructor(config: ServerConfig) {
    this.config = config;
  }

  private async getClient(): Promise<Client> {
    if (this.client) return this.client;
    if (!this.connectionPromise) {
      this.connectionPromise = Connection.connect({
        address: this.config.temporalAddress,
        ...(this.config.temporalTls ? { tls: true } : {}),
        ...(this.config.temporalApiKey ? { apiKey: this.config.temporalApiKey } : {}),
      });
    }
    const connection = await this.connectionPromise;
    this.client = new Client({ connection, namespace: this.config.temporalNamespace });
    return this.client;
  }

  async ping(): Promise<boolean> {
    if (!this.config.temporalAddress) return false;
    try {
      const client = await this.getClient();
      await client.connection.workflowService.getSystemInfo({});
      return true;
    } catch {
      this.connectionPromise = null;
      this.client = null;
      return false;
    }
  }

  async close(): Promise<void> {
    const conn = this.connectionPromise ? await this.connectionPromise.catch(() => null) : null;
    this.connectionPromise = null;
    this.client = null;
    if (conn) await conn.close().catch(() => {});
  }

  async signalTask<K extends keyof TaskSignals>(
    ownerId: string,
    taskId: string,
    signal: K,
    payload: TaskSignals[K],
  ): Promise<void> {
    const client = await this.getClient();
    const trace = injectTraceContext();
    const input: TaskWorkflowInput = {
      ownerId,
      taskId,
      ...(Object.keys(trace).length > 0 ? { traceContext: trace } : {}),
    };
    await client.workflow.signalWithStart('TaskWorkflow', {
      taskQueue: this.config.temporalTaskQueue,
      workflowId: buildTaskWorkflowId(ownerId, taskId),
      args: [input],
      signal: signal as string,
      signalArgs: (payload === undefined ? [] : [payload]) as unknown[],
      workflowIdReusePolicy: 'ALLOW_DUPLICATE',
    });
  }

  async signalRunningTask<K extends keyof TaskSignals>(
    ownerId: string,
    taskId: string,
    signal: K,
    payload: TaskSignals[K],
  ): Promise<boolean> {
    const client = await this.getClient();
    try {
      const handle = client.workflow.getHandle(buildTaskWorkflowId(ownerId, taskId));
      await handle.signal(signal, ...(payload === undefined ? [] : [payload]));
      return true;
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) return false;
      throw err;
    }
  }

  async queryTaskState(ownerId: string, taskId: string): Promise<TaskWorkflowState | null> {
    try {
      const client = await this.getClient();
      const handle = client.workflow.getHandle(buildTaskWorkflowId(ownerId, taskId));
      return await handle.query<TaskWorkflowState>('taskStateQuery');
    } catch {
      return null;
    }
  }

  async sendChiefInput(ownerId: string, input: ChiefInput): Promise<void> {
    const client = await this.getClient();
    const args: ChiefWorkflowInput = { ownerId };
    await client.workflow.signalWithStart('ChiefWorkflow', {
      taskQueue: this.config.temporalTaskQueue,
      workflowId: buildChiefWorkflowId(ownerId),
      args: [args],
      signal: 'chiefInputSignal',
      signalArgs: [input],
      workflowIdReusePolicy: 'ALLOW_DUPLICATE',
    });
  }

  async stopChiefTurn(ownerId: string, turnId: string): Promise<void> {
    const client = await this.getClient();
    try {
      await client.workflow.getHandle(buildChiefWorkflowId(ownerId)).signal('chiefStopSignal', turnId);
    } catch (err) {
      if (!(err instanceof WorkflowNotFoundError)) throw err;
    }
  }
}
