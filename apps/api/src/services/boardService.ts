import {
  AppError,
  generateNextTaskCode,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type McpConnectorDTO,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import type { BoardSnapshot, ChiefMessageRow, DatabaseStore, TaskLogRow } from '@dispatch/db';
import {
  withSpan,
  type BoardEventPayload,
  type CoordinationStore,
  type ServerConfig,
  type WorkspaceObjectStore,
} from '@dispatch/platform';
import { normalizeMcpConnectors } from '@dispatch/runtime';

export interface BoardServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  objectStore: WorkspaceObjectStore | null;
}

const STARTER_TASKS: Array<Omit<BoardTaskDTO, 'id'>> = [
  {
    code: 'D-01',
    title: 'Benchmark local LLM tool-calling accuracy for our agent roster',
    description:
      'Compare Qwen 2.5 Coder 14B and Llama 3.3 on structured task triage, JSON tool arguments, and markdown synthesis. Produce a crisp recommendation table.',
    column: 'backlog',
    priority: 'high',
    assigneeId: 'none',
    liveStatus: 'Queued in backlog',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 1,
  },
  {
    code: 'D-02',
    title: 'Design PostgreSQL + Temporal durability architecture note',
    description:
      'Document how Dispatch persists board state in PostgreSQL, coordinates live streams in Redis, and runs durable agent retries via Temporal workflows.',
    column: 'backlog',
    priority: 'medium',
    assigneeId: 'none',
    liveStatus: 'Queued in backlog',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 2,
  },
  {
    code: 'D-03',
    title: 'Build a verified CSV revenue summary script in the sandbox',
    description:
      'Write and execute a TypeScript script in the isolated sandbox that computes monthly MRR growth, churn rate, and net dollar retention from sample SaaS cohorts.',
    column: 'backlog',
    priority: 'medium',
    assigneeId: 'none',
    liveStatus: 'Queued in backlog',
    deliverable: '',
    chiefNotes: '',
    revisionCount: 0,
    order: 3,
  },
];

export class BoardService {
  private readonly config: ServerConfig;
  private readonly db: DatabaseStore | null;
  private readonly coord: CoordinationStore | null;
  private readonly objectStore: WorkspaceObjectStore | null;

  constructor(deps: BoardServiceDeps) {
    this.config = deps.config;
    this.db = deps.db;
    this.coord = deps.coord;
    this.objectStore = deps.objectStore;
  }

  private assertDb(): DatabaseStore {
    if (!this.db) {
      throw new AppError(
        503,
        'DATABASE_NOT_CONFIGURED',
        'PostgreSQL DATABASE_URL is not configured on this Dispatch server.',
      );
    }
    return this.db;
  }

  private async notifyBoard(ownerId: string, type: string, taskId?: string): Promise<void> {
    if (!this.coord) return;
    await this.coord.publishBoardEvent(ownerId, { type, taskId }).catch(() => {});
  }

  async subscribeBoardEvents(
    ownerId: string,
    onEvent: (event: BoardEventPayload) => void,
  ): Promise<(() => Promise<void>) | null> {
    if (!this.coord) return null;
    try {
      return await this.coord.subscribeBoardEvents(ownerId, onEvent);
    } catch {
      return null;
    }
  }

  async getBoardSnapshot(ownerId: string): Promise<BoardSnapshot> {
    const db = this.assertDb();
    return withSpan('board.get_snapshot', { 'dispatch.owner_id': ownerId }, () =>
      db.getBoardSnapshot(ownerId),
    );
  }

  async seedStarterBoard(ownerId: string): Promise<BoardSnapshot> {
    const db = this.assertDb();
    return withSpan('board.seed', { 'dispatch.owner_id': ownerId }, async () => {
      const existing = await db.listTasks(ownerId);
      if (existing.length === 0) {
        for (const item of STARTER_TASKS) {
          await db.createTask(ownerId, item);
        }
        const existingMsgs = await db.listMessages(ownerId, 1);
        if (existingMsgs.length === 0) {
          await db.appendMessage(ownerId, {
            sender: 'elena',
            content:
              'Good to have you here. Your local Dispatch workspace is ready with 3 starter cards in Backlog. Tell me what you want to prioritize or ask me to triage and dispatch the specialists.',
          });
        }
        await this.notifyBoard(ownerId, 'board_seeded');
      }
      return db.getBoardSnapshot(ownerId);
    });
  }

  async createTask(
    ownerId: string,
    body: Omit<BoardTaskDTO, 'id' | 'code'> & { code?: string },
  ): Promise<BoardTaskDTO> {
    const db = this.assertDb();
    const existing = await db.listTasks(ownerId);
    const code = body.code?.trim() || generateNextTaskCode(existing);
    const order = body.order || existing.length + 1;
    const created = await db.createTask(ownerId, {
      ...body,
      code,
      order,
    });
    await this.notifyBoard(ownerId, 'task_created', created.id);
    return created;
  }

  async updateTask(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<BoardTaskDTO, 'id'>>,
  ): Promise<BoardTaskDTO> {
    const db = this.assertDb();
    const updated = await db.updateTask(ownerId, taskId, patch);
    if (!updated) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    await this.notifyBoard(ownerId, 'task_updated', updated.id);
    return updated;
  }

  async deleteTask(ownerId: string, taskId: string): Promise<void> {
    const db = this.assertDb();
    const deleted = await db.deleteTask(ownerId, taskId);
    if (!deleted) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    // Post-commit cleanup side effects run strictly after PostgreSQL deletion succeeds
    await db.deleteCheckpoint(ownerId, `task:${taskId}`).catch(() => {});
    if (this.objectStore) {
      await this.objectStore.deleteTaskWorkspace(ownerId, taskId).catch(() => {});
    }
    await this.notifyBoard(ownerId, 'task_deleted', taskId);
  }

  async listTaskLogs(ownerId: string, taskId: string): Promise<TaskLogRow[]> {
    const db = this.assertDb();
    return db.listTaskLogs(ownerId, taskId);
  }

  async appendTaskLog(
    ownerId: string,
    taskId: string,
    input: {
      actorId: ActorId;
      kind: 'assignment' | 'tool' | 'status' | 'review' | 'output' | 'error';
      title: string;
      detail: string;
    },
  ): Promise<TaskLogRow> {
    const db = this.assertDb();
    const task = await db.getTask(ownerId, taskId);
    if (!task) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    const log = await db.appendTaskLog(ownerId, taskId, input);
    await this.notifyBoard(ownerId, 'task_log_added', taskId);
    return log;
  }

  async appendChiefMessage(
    ownerId: string,
    input: {
      sender: 'human' | 'elena';
      content: string;
      actions?: Array<{ label: string; kind: string; taskCode?: string }>;
    },
  ): Promise<ChiefMessageRow> {
    const db = this.assertDb();
    const msg = await db.appendMessage(ownerId, input);
    await this.notifyBoard(ownerId, 'message_added');
    return msg;
  }

  async clearChiefMessages(ownerId: string): Promise<void> {
    const db = this.assertDb();
    await db.clearMessages(ownerId);
    await db.deleteCheckpoint(ownerId, 'chief').catch(() => {});
    await this.notifyBoard(ownerId, 'messages_cleared');
  }

  async saveSettings(
    ownerId: string,
    settings: WorkspaceSettingsDTO,
  ): Promise<WorkspaceSettingsDTO> {
    const db = this.assertDb();
    const saved = await db.saveWorkspaceSettings(ownerId, settings);
    await this.notifyBoard(ownerId, 'settings_updated');
    return saved;
  }

  async saveAgentOverride(
    ownerId: string,
    actorId: ActorId,
    input: { role: string; specialty: string; instructions: string; model: string },
  ): Promise<AgentOverrideDTO> {
    const db = this.assertDb();
    const saved = await db.saveAgentOverride(ownerId, {
      actorId,
      ...input,
    });
    await this.notifyBoard(ownerId, 'agent_override_updated');
    return saved;
  }

  async deleteAgentOverride(ownerId: string, actorId: ActorId): Promise<void> {
    const db = this.assertDb();
    await db.deleteAgentOverride(ownerId, actorId);
    await this.notifyBoard(ownerId, 'agent_override_deleted');
  }

  async upsertMcpConnector(
    ownerId: string,
    connectorId: string,
    rawBody: Record<string, unknown>,
  ): Promise<McpConnectorDTO> {
    const db = this.assertDb();
    const candidate = { ...rawBody, id: connectorId };
    const normalized = normalizeMcpConnectors([candidate], {
      allowLocalUrls: this.config.mcpAllowLocalUrls,
    })[0];
    if (!normalized) {
      throw new AppError(
        400,
        'INVALID_CONNECTOR',
        this.config.mcpAllowLocalUrls
          ? 'Valid MCP connector configuration is required.'
          : 'Valid https:// public MCP connector configuration is required.',
      );
    }
    const saved: McpConnectorDTO = {
      ...normalized,
      discoveredTools: Array.isArray(rawBody.discoveredTools)
        ? (rawBody.discoveredTools as McpConnectorDTO['discoveredTools'])
        : [],
    };
    await db.upsertMcpConnector(ownerId, saved);
    await this.notifyBoard(ownerId, 'mcp_connector_updated');
    return saved;
  }

  async deleteMcpConnector(ownerId: string, connectorId: string): Promise<void> {
    const db = this.assertDb();
    await db.deleteMcpConnector(ownerId, connectorId);
    await db.deleteVaultEnvelope(ownerId, connectorId).catch(() => {});
    await this.notifyBoard(ownerId, 'mcp_connector_deleted');
  }
}
