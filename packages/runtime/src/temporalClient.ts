import { Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import type {
  AgentTaskWorkflowInput,
  AgentTaskWorkflowState,
  ApprovalSignalPayload,
} from '@dispatch/contracts';
import { injectTraceContext, type ServerConfig } from '@dispatch/platform';

export class WorkflowAlreadyRunningError extends Error {
  constructor(message = 'This task is already running live.') {
    super(message);
    this.name = 'WorkflowAlreadyRunningError';
  }
}

export interface TemporalOrchestrator {
  ping(): Promise<boolean>;
  close(): Promise<void>;
  startTaskRun(input: AgentTaskWorkflowInput): Promise<{ workflowId: string; runId: string }>;
  signalApproval(workflowId: string, payload: ApprovalSignalPayload): Promise<void>;
  signalSteer(workflowId: string, guidance: string): Promise<void>;
  queryRunState(workflowId: string): Promise<AgentTaskWorkflowState | null>;
  cancelTaskRun(workflowId: string): Promise<void>;
}

export function buildTaskWorkflowId(ownerId: string, taskId: string): string {
  const safeOwner = ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return `dispatch-task-${safeOwner}-${safeTask}`;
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
    this.client = new Client({
      connection,
      namespace: this.config.temporalNamespace,
    });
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

  async startTaskRun(
    input: AgentTaskWorkflowInput,
  ): Promise<{ workflowId: string; runId: string }> {
    const client = await this.getClient();
    const workflowId = buildTaskWorkflowId(input.ownerId, input.taskId);
    const propagatedTrace = input.traceContext ?? injectTraceContext();
    const payload: AgentTaskWorkflowInput =
      Object.keys(propagatedTrace).length > 0
        ? { ...input, traceContext: propagatedTrace }
        : input;
    try {
      await client.workflow.start('AgentTaskWorkflow', {
        taskQueue: this.config.temporalTaskQueue,
        workflowId,
        args: [payload],
        workflowIdReusePolicy: 'ALLOW_DUPLICATE',
        workflowIdConflictPolicy: 'FAIL',
      });
      return { workflowId, runId: input.runId };
    } catch (err) {
      if (err instanceof WorkflowExecutionAlreadyStartedError) {
        throw new WorkflowAlreadyRunningError();
      }
      throw err;
    }
  }

  async signalApproval(workflowId: string, payload: ApprovalSignalPayload): Promise<void> {
    const client = await this.getClient();
    const handle = client.workflow.getHandle(workflowId);
    await handle.signal('approvalSignal', payload);
  }

  async signalSteer(workflowId: string, guidance: string): Promise<void> {
    const client = await this.getClient();
    const handle = client.workflow.getHandle(workflowId);
    await handle.signal('steerSignal', { guidance });
  }

  async queryRunState(workflowId: string): Promise<AgentTaskWorkflowState | null> {
    try {
      const client = await this.getClient();
      const handle = client.workflow.getHandle(workflowId);
      return await handle.query<AgentTaskWorkflowState>('runStateQuery');
    } catch {
      return null;
    }
  }

  async cancelTaskRun(workflowId: string): Promise<void> {
    const client = await this.getClient();
    const handle = client.workflow.getHandle(workflowId);
    await handle.cancel();
  }
}
