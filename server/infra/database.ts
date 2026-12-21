import crypto from 'crypto';
import { Pool } from 'pg';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type LogKind,
  type McpConnectorDTO,
  type WorkspaceSettingsDTO,
} from '../../src/shared/types.ts';

export interface LocalUserRecord {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: 'owner' | 'member';
  createdAt: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  expiresAt: string;
  createdAt: string;
}

export interface TaskLogRecord {
  id: string;
  taskId: string;
  ownerId: string;
  actorId: ActorId;
  kind: LogKind;
  title: string;
  detail: string;
  createdAt: string;
}

export interface ChiefMessageRecord {
  id: string;
  ownerId: string;
  sender: 'human' | 'elena';
  content: string;
  actions: Array<{ label: string; kind: string; taskCode?: string }>;
  createdAt: string;
}

export interface EncryptedVaultRow {
  ownerId: string;
  connectorId: string;
  version: number;
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: string;
}

export interface BoardSnapshotRecord {
  settings: WorkspaceSettingsDTO;
  agentOverrides: Partial<Record<ActorId, AgentOverrideDTO>>;
  tasks: BoardTaskDTO[];
  messages: ChiefMessageRecord[];
  mcpConnectors: McpConnectorDTO[];
}

export interface DatabaseStore {
  migrate(): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;

  // Auth & Users
  getUserById(userId: string): Promise<LocalUserRecord | null>;
  getUserByEmail(email: string): Promise<LocalUserRecord | null>;
  countUsers(): Promise<number>;
  createUser(user: Omit<LocalUserRecord, 'createdAt'>): Promise<LocalUserRecord>;
  ensureLocalOwner(opts: { id: string; email: string; displayName: string }): Promise<LocalUserRecord>;
  createSession(session: { id: string; userId: string; expiresAt: Date }): Promise<SessionRecord>;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  deleteSession(sessionId: string): Promise<void>;

  // Board Snapshot
  getBoardSnapshot(ownerId: string): Promise<BoardSnapshotRecord>;

  // Settings & Agent Overrides
  getWorkspaceSettings(ownerId: string): Promise<WorkspaceSettingsDTO>;
  saveWorkspaceSettings(ownerId: string, settings: WorkspaceSettingsDTO): Promise<WorkspaceSettingsDTO>;
  getAgentOverrides(ownerId: string): Promise<Partial<Record<ActorId, AgentOverrideDTO>>>;
  saveAgentOverride(ownerId: string, override: AgentOverrideDTO): Promise<AgentOverrideDTO>;
  deleteAgentOverride(ownerId: string, actorId: ActorId): Promise<void>;

  // Tasks & Logs
  listTasks(ownerId: string): Promise<BoardTaskDTO[]>;
  getTask(ownerId: string, taskId: string): Promise<BoardTaskDTO | null>;
  createTask(ownerId: string, task: Omit<BoardTaskDTO, 'id'> & { id?: string }): Promise<BoardTaskDTO>;
  updateTask(ownerId: string, taskId: string, patch: Partial<Omit<BoardTaskDTO, 'id'>>): Promise<BoardTaskDTO | null>;
  deleteTask(ownerId: string, taskId: string): Promise<boolean>;
  listTaskLogs(ownerId: string, taskId: string, limit?: number): Promise<TaskLogRecord[]>;
  appendTaskLog(
    ownerId: string,
    taskId: string,
    entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
  ): Promise<TaskLogRecord>;

  // Chief Messages
  listMessages(ownerId: string, limit?: number): Promise<ChiefMessageRecord[]>;
  appendMessage(
    ownerId: string,
    msg: {
      sender: 'human' | 'elena';
      content: string;
      actions?: Array<{ label: string; kind: string; taskCode?: string }>;
    },
  ): Promise<ChiefMessageRecord>;
  clearMessages(ownerId: string): Promise<void>;

  // Checkpoints (BYTEA)
  getCheckpoint(ownerId: string, scopeId: string): Promise<{ bytes: Uint8Array; updatedAt: string } | null>;
  saveCheckpoint(ownerId: string, scopeId: string, bytes: Uint8Array): Promise<void>;
  deleteCheckpoint(ownerId: string, scopeId: string): Promise<void>;

  // MCP Connectors & Encrypted Vault
  listMcpConnectors(ownerId: string): Promise<McpConnectorDTO[]>;
  upsertMcpConnector(ownerId: string, connector: McpConnectorDTO): Promise<McpConnectorDTO>;
  deleteMcpConnector(ownerId: string, connectorId: string): Promise<boolean>;

  getVaultEnvelope(ownerId: string, connectorId: string): Promise<EncryptedVaultRow | null>;
  upsertVaultEnvelope(row: Omit<EncryptedVaultRow, 'updatedAt'>): Promise<void>;
  deleteVaultEnvelope(ownerId: string, connectorId: string): Promise<void>;
}

const MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS workspace_settings (
  owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_overrides (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  override_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_id, actor_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  column_id TEXT NOT NULL DEFAULT 'backlog',
  priority TEXT NOT NULL DEFAULT 'medium',
  assignee_id TEXT NOT NULL DEFAULT 'none',
  live_status TEXT NOT NULL DEFAULT '',
  deliverable TEXT NOT NULL DEFAULT '',
  chief_notes TEXT NOT NULL DEFAULT '',
  revision_count INTEGER NOT NULL DEFAULT 0,
  sort_order DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tasks_owner_order ON tasks(owner_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS task_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_task_logs_owner_task ON task_logs(owner_id, task_id, created_at ASC);

CREATE TABLE IF NOT EXISTS chief_messages (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,
  content TEXT NOT NULL,
  actions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chief_messages_owner ON chief_messages(owner_id, created_at ASC);

CREATE TABLE IF NOT EXISTS libfx_checkpoints (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_id TEXT NOT NULL,
  payload BYTEA NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_id, scope_id)
);

CREATE TABLE IF NOT EXISTS mcp_connectors (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL,
  config_json JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_id, connector_id)
);

CREATE TABLE IF NOT EXISTS server_vault (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connector_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_id, connector_id)
);
`;

function mapTaskRow(row: Record<string, unknown>): BoardTaskDTO {
  return {
    id: String(row.id),
    code: String(row.code),
    title: String(row.title),
    description: String(row.description ?? ''),
    column: String(row.column_id) as BoardTaskDTO['column'],
    priority: String(row.priority) as BoardTaskDTO['priority'],
    assigneeId: String(row.assignee_id) as BoardTaskDTO['assigneeId'],
    liveStatus: String(row.live_status ?? ''),
    deliverable: String(row.deliverable ?? ''),
    chiefNotes: String(row.chief_notes ?? ''),
    revisionCount: Number(row.revision_count ?? 0),
    order: Number(row.sort_order ?? 0),
  };
}

export class PostgresDatabaseStore implements DatabaseStore {
  private readonly pool: Pool;
  private readonly defaultChiefModel: string;
  private readonly defaultWorkerModel: string;

  constructor(
    databaseUrl: string,
    defaults?: { chiefModel?: string; workerModel?: string },
  ) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 16,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    this.defaultChiefModel = defaults?.chiefModel || DEFAULT_WORKSPACE_SETTINGS.chiefModel;
    this.defaultWorkerModel = defaults?.workerModel || DEFAULT_WORKSPACE_SETTINGS.workerModel;
  }

  private getDefaultSettings(): WorkspaceSettingsDTO {
    return {
      ...DEFAULT_WORKSPACE_SETTINGS,
      chiefModel: this.defaultChiefModel,
      workerModel: this.defaultWorkerModel,
    };
  }

  async migrate(): Promise<void> {
    await this.pool.query(MIGRATION_SQL);
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async getUserById(userId: string): Promise<LocalUserRecord | null> {
    const res = await this.pool.query(
      'SELECT id, email, display_name, password_hash, role, created_at FROM users WHERE id = $1',
      [userId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      role: row.role === 'owner' ? 'owner' : 'member',
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async getUserByEmail(email: string): Promise<LocalUserRecord | null> {
    const res = await this.pool.query(
      'SELECT id, email, display_name, password_hash, role, created_at FROM users WHERE LOWER(email) = LOWER($1)',
      [email.trim()],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      role: row.role === 'owner' ? 'owner' : 'member',
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async countUsers(): Promise<number> {
    const res = await this.pool.query('SELECT COUNT(*)::int AS total FROM users');
    return Number(res.rows[0]?.total ?? 0);
  }

  async createUser(user: Omit<LocalUserRecord, 'createdAt'>): Promise<LocalUserRecord> {
    const res = await this.pool.query(
      `INSERT INTO users (id, email, display_name, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, email, display_name, password_hash, role, created_at`,
      [user.id, user.email.toLowerCase().trim(), user.displayName, user.passwordHash, user.role],
    );
    const row = res.rows[0];
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      role: row.role === 'owner' ? 'owner' : 'member',
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async ensureLocalOwner(opts: {
    id: string;
    email: string;
    displayName: string;
  }): Promise<LocalUserRecord> {
    const res = await this.pool.query(
      `INSERT INTO users (id, email, display_name, password_hash, role)
       VALUES ($1, $2, $3, '', 'owner')
       ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id, email, display_name, password_hash, role, created_at`,
      [opts.id, opts.email.toLowerCase().trim(), opts.displayName],
    );
    const row = res.rows[0];
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      passwordHash: row.password_hash,
      role: 'owner',
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async createSession(session: {
    id: string;
    userId: string;
    expiresAt: Date;
  }): Promise<SessionRecord> {
    const res = await this.pool.query(
      `INSERT INTO sessions (id, user_id, expires_at)
       VALUES ($1, $2, $3)
       RETURNING id, user_id, expires_at, created_at`,
      [session.id, session.userId, session.expiresAt.toISOString()],
    );
    const row = res.rows[0];
    return {
      id: row.id,
      userId: row.user_id,
      expiresAt: new Date(row.expires_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    const res = await this.pool.query(
      `SELECT id, user_id, expires_at, created_at
       FROM sessions
       WHERE id = $1 AND expires_at > NOW()`,
      [sessionId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      expiresAt: new Date(row.expires_at).toISOString(),
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
  }

  async getBoardSnapshot(ownerId: string): Promise<BoardSnapshotRecord> {
    const [settings, agentOverrides, tasks, messages, mcpConnectors] = await Promise.all([
      this.getWorkspaceSettings(ownerId),
      this.getAgentOverrides(ownerId),
      this.listTasks(ownerId),
      this.listMessages(ownerId),
      this.listMcpConnectors(ownerId),
    ]);
    return { settings, agentOverrides, tasks, messages, mcpConnectors };
  }

  async getWorkspaceSettings(ownerId: string): Promise<WorkspaceSettingsDTO> {
    const res = await this.pool.query(
      'SELECT settings_json FROM workspace_settings WHERE owner_id = $1',
      [ownerId],
    );
    const row = res.rows[0];
    if (!row?.settings_json) return this.getDefaultSettings();
    return {
      ...this.getDefaultSettings(),
      ...(row.settings_json as Partial<WorkspaceSettingsDTO>),
    };
  }

  async saveWorkspaceSettings(
    ownerId: string,
    settings: WorkspaceSettingsDTO,
  ): Promise<WorkspaceSettingsDTO> {
    await this.pool.query(
      `INSERT INTO workspace_settings (owner_id, settings_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (owner_id) DO UPDATE SET settings_json = EXCLUDED.settings_json, updated_at = NOW()`,
      [ownerId, JSON.stringify(settings)],
    );
    return settings;
  }

  async getAgentOverrides(ownerId: string): Promise<Partial<Record<ActorId, AgentOverrideDTO>>> {
    const res = await this.pool.query(
      'SELECT actor_id, override_json FROM agent_overrides WHERE owner_id = $1',
      [ownerId],
    );
    const out: Partial<Record<ActorId, AgentOverrideDTO>> = {};
    for (const row of res.rows) {
      out[row.actor_id as ActorId] = row.override_json as AgentOverrideDTO;
    }
    return out;
  }

  async saveAgentOverride(ownerId: string, override: AgentOverrideDTO): Promise<AgentOverrideDTO> {
    await this.pool.query(
      `INSERT INTO agent_overrides (owner_id, actor_id, override_json, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (owner_id, actor_id)
       DO UPDATE SET override_json = EXCLUDED.override_json, updated_at = NOW()`,
      [ownerId, override.actorId, JSON.stringify(override)],
    );
    return override;
  }

  async deleteAgentOverride(ownerId: string, actorId: ActorId): Promise<void> {
    await this.pool.query(
      'DELETE FROM agent_overrides WHERE owner_id = $1 AND actor_id = $2',
      [ownerId, actorId],
    );
  }

  async listTasks(ownerId: string): Promise<BoardTaskDTO[]> {
    const res = await this.pool.query(
      'SELECT * FROM tasks WHERE owner_id = $1 ORDER BY sort_order ASC, created_at ASC',
      [ownerId],
    );
    return res.rows.map(mapTaskRow);
  }

  async getTask(ownerId: string, taskId: string): Promise<BoardTaskDTO | null> {
    const res = await this.pool.query(
      'SELECT * FROM tasks WHERE owner_id = $1 AND id = $2',
      [ownerId, taskId],
    );
    return res.rows[0] ? mapTaskRow(res.rows[0]) : null;
  }

  async createTask(
    ownerId: string,
    task: Omit<BoardTaskDTO, 'id'> & { id?: string },
  ): Promise<BoardTaskDTO> {
    const id = task.id?.trim() || `task_${crypto.randomBytes(8).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO tasks (
         id, owner_id, code, title, description, column_id, priority,
         assignee_id, live_status, deliverable, chief_notes, revision_count, sort_order
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        id,
        ownerId,
        task.code,
        task.title,
        task.description,
        task.column,
        task.priority,
        task.assigneeId,
        task.liveStatus,
        task.deliverable,
        task.chiefNotes,
        task.revisionCount,
        task.order,
      ],
    );
    return mapTaskRow(res.rows[0]);
  }

  async updateTask(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<BoardTaskDTO, 'id'>>,
  ): Promise<BoardTaskDTO | null> {
    const existing = await this.getTask(ownerId, taskId);
    if (!existing) return null;
    const merged: BoardTaskDTO = { ...existing, ...patch, id: existing.id };
    const res = await this.pool.query(
      `UPDATE tasks SET
         code = $3, title = $4, description = $5, column_id = $6, priority = $7,
         assignee_id = $8, live_status = $9, deliverable = $10, chief_notes = $11,
         revision_count = $12, sort_order = $13, updated_at = NOW()
       WHERE owner_id = $1 AND id = $2
       RETURNING *`,
      [
        ownerId,
        taskId,
        merged.code,
        merged.title,
        merged.description,
        merged.column,
        merged.priority,
        merged.assigneeId,
        merged.liveStatus,
        merged.deliverable,
        merged.chiefNotes,
        merged.revisionCount,
        merged.order,
      ],
    );
    return res.rows[0] ? mapTaskRow(res.rows[0]) : null;
  }

  async deleteTask(ownerId: string, taskId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM tasks WHERE owner_id = $1 AND id = $2',
      [ownerId, taskId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async listTaskLogs(ownerId: string, taskId: string, limit = 100): Promise<TaskLogRecord[]> {
    const res = await this.pool.query(
      `SELECT id, task_id, owner_id, actor_id, kind, title, detail, created_at
       FROM task_logs
       WHERE owner_id = $1 AND task_id = $2
       ORDER BY created_at ASC
       LIMIT $3`,
      [ownerId, taskId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      taskId: r.task_id,
      ownerId: r.owner_id,
      actorId: r.actor_id as ActorId,
      kind: r.kind as LogKind,
      title: r.title,
      detail: r.detail,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async appendTaskLog(
    ownerId: string,
    taskId: string,
    entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
  ): Promise<TaskLogRecord> {
    const id = `log_${crypto.randomBytes(8).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO task_logs (id, task_id, owner_id, actor_id, kind, title, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, task_id, owner_id, actor_id, kind, title, detail, created_at`,
      [id, taskId, ownerId, entry.actorId, entry.kind, entry.title, entry.detail],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      taskId: r.task_id,
      ownerId: r.owner_id,
      actorId: r.actor_id as ActorId,
      kind: r.kind as LogKind,
      title: r.title,
      detail: r.detail,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async listMessages(ownerId: string, limit = 120): Promise<ChiefMessageRecord[]> {
    const res = await this.pool.query(
      `SELECT id, owner_id, sender, content, actions_json, created_at
       FROM chief_messages
       WHERE owner_id = $1
       ORDER BY created_at ASC
       LIMIT $2`,
      [ownerId, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      ownerId: r.owner_id,
      sender: r.sender === 'human' ? 'human' : 'elena',
      content: r.content,
      actions: Array.isArray(r.actions_json) ? r.actions_json : [],
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async appendMessage(
    ownerId: string,
    msg: {
      sender: 'human' | 'elena';
      content: string;
      actions?: Array<{ label: string; kind: string; taskCode?: string }>;
    },
  ): Promise<ChiefMessageRecord> {
    const id = `msg_${crypto.randomBytes(8).toString('hex')}`;
    const res = await this.pool.query(
      `INSERT INTO chief_messages (id, owner_id, sender, content, actions_json)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING id, owner_id, sender, content, actions_json, created_at`,
      [id, ownerId, msg.sender, msg.content, JSON.stringify(msg.actions ?? [])],
    );
    const r = res.rows[0];
    return {
      id: r.id,
      ownerId: r.owner_id,
      sender: r.sender === 'human' ? 'human' : 'elena',
      content: r.content,
      actions: Array.isArray(r.actions_json) ? r.actions_json : [],
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async clearMessages(ownerId: string): Promise<void> {
    await this.pool.query('DELETE FROM chief_messages WHERE owner_id = $1', [ownerId]);
  }

  async getCheckpoint(
    ownerId: string,
    scopeId: string,
  ): Promise<{ bytes: Uint8Array; updatedAt: string } | null> {
    const res = await this.pool.query(
      'SELECT payload, updated_at FROM libfx_checkpoints WHERE owner_id = $1 AND scope_id = $2',
      [ownerId, scopeId],
    );
    const row = res.rows[0];
    if (!row?.payload) return null;
    const buf = row.payload as Buffer;
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async saveCheckpoint(ownerId: string, scopeId: string, bytes: Uint8Array): Promise<void> {
    await this.pool.query(
      `INSERT INTO libfx_checkpoints (owner_id, scope_id, payload, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (owner_id, scope_id)
       DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [ownerId, scopeId, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)],
    );
  }

  async deleteCheckpoint(ownerId: string, scopeId: string): Promise<void> {
    await this.pool.query(
      'DELETE FROM libfx_checkpoints WHERE owner_id = $1 AND scope_id = $2',
      [ownerId, scopeId],
    );
  }

  async listMcpConnectors(ownerId: string): Promise<McpConnectorDTO[]> {
    const res = await this.pool.query(
      'SELECT config_json FROM mcp_connectors WHERE owner_id = $1 ORDER BY updated_at ASC',
      [ownerId],
    );
    return res.rows.map((r) => r.config_json as McpConnectorDTO);
  }

  async upsertMcpConnector(ownerId: string, connector: McpConnectorDTO): Promise<McpConnectorDTO> {
    await this.pool.query(
      `INSERT INTO mcp_connectors (owner_id, connector_id, config_json, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (owner_id, connector_id)
       DO UPDATE SET config_json = EXCLUDED.config_json, updated_at = NOW()`,
      [ownerId, connector.id, JSON.stringify(connector)],
    );
    return connector;
  }

  async deleteMcpConnector(ownerId: string, connectorId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM mcp_connectors WHERE owner_id = $1 AND connector_id = $2',
      [ownerId, connectorId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getVaultEnvelope(ownerId: string, connectorId: string): Promise<EncryptedVaultRow | null> {
    const res = await this.pool.query(
      `SELECT owner_id, connector_id, version, iv, tag, ciphertext, updated_at
       FROM server_vault
       WHERE owner_id = $1 AND connector_id = $2`,
      [ownerId, connectorId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      ownerId: row.owner_id,
      connectorId: row.connector_id,
      version: Number(row.version),
      iv: row.iv,
      tag: row.tag,
      ciphertext: row.ciphertext,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async upsertVaultEnvelope(row: Omit<EncryptedVaultRow, 'updatedAt'>): Promise<void> {
    await this.pool.query(
      `INSERT INTO server_vault (owner_id, connector_id, version, iv, tag, ciphertext, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (owner_id, connector_id)
       DO UPDATE SET version = EXCLUDED.version, iv = EXCLUDED.iv, tag = EXCLUDED.tag,
                     ciphertext = EXCLUDED.ciphertext, updated_at = NOW()`,
      [row.ownerId, row.connectorId, row.version, row.iv, row.tag, row.ciphertext],
    );
  }

  async deleteVaultEnvelope(ownerId: string, connectorId: string): Promise<void> {
    await this.pool.query(
      'DELETE FROM server_vault WHERE owner_id = $1 AND connector_id = $2',
      [ownerId, connectorId],
    );
  }
}
