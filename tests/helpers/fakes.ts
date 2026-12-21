import crypto from 'crypto';
import path from 'path';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  WORKSPACE_LIMITS,
  assertValidTaskId,
  type ActorId,
  type AgentOverrideDTO,
  type AgentTaskWorkflowInput,
  type AgentTaskWorkflowState,
  type ApprovalSignalPayload,
  type BoardTaskDTO,
  type LogKind,
  type McpConnectorDTO,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import type {
  BoardSnapshotRecord,
  ChiefMessageRecord,
  DatabaseStore,
  EncryptedVaultRow,
  LocalUserRecord,
  SessionRecord,
  TaskLogRecord,
} from '@dispatch/db';
import {
  isProbablyBinary,
  loadServerConfig,
  normalizeWorkspaceRelPath,
  type BoardEventPayload,
  type CoordinationStore,
  type ServerConfig,
  type StoredFileBuffer,
  type StoredFileEntry,
  type StoredFileListing,
  type StoredFilePreview,
  type StreamEventEntry,
  type WorkspaceObjectStore,
} from '@dispatch/platform';
import {
  WorkflowAlreadyRunningError,
  buildTaskWorkflowId,
  type TemporalOrchestrator,
} from '@dispatch/runtime';

export function createTestConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const base = loadServerConfig({
    PORT: '3000',
    APP_URL: 'http://localhost:3000',
    AUTH_MODE: 'local_owner',
    LLM_PROVIDER: 'local_openai',
    LOCAL_LLM_BASE_URL: 'http://127.0.0.1:11434/v1',
    LOCAL_LLM_API_KEY: 'test-local-key',
    MCP_CREDENTIAL_KEY: 'test-mcp-master-key-at-least-32-chars!!',
    SESSION_SECRET: 'test-session-secret-at-least-32-chars!!',
    SANDBOX_RUNTIME: 'node',
    OFFLINE_MODE: 'true',
    MCP_ALLOW_LOCAL_URLS: 'false',
    DATABASE_URL: 'postgres://fake/dispatch',
    REDIS_URL: 'redis://fake:6379',
    TEMPORAL_ADDRESS: 'fake:7233',
    OBJECT_STORAGE_BUCKET: 'dispatch-workspaces',
    METRICS_PORT: '0',
  });
  return { ...base, ...overrides };
}

export class FakeDatabaseStore implements DatabaseStore {
  healthy = true;
  users = new Map<string, LocalUserRecord>();
  sessions = new Map<string, SessionRecord>();
  settings = new Map<string, WorkspaceSettingsDTO>();
  agentOverrides = new Map<string, Partial<Record<ActorId, AgentOverrideDTO>>>();
  tasks = new Map<string, Map<string, BoardTaskDTO>>();
  taskLogs = new Map<string, TaskLogRecord[]>();
  messages = new Map<string, ChiefMessageRecord[]>();
  checkpoints = new Map<string, { bytes: Uint8Array; updatedAt: string }>();
  mcpConnectors = new Map<string, Map<string, McpConnectorDTO>>();
  vaultRows = new Map<string, EncryptedVaultRow>();

  async migrate(): Promise<void> {}
  async ping(): Promise<boolean> {
    return this.healthy;
  }
  async close(): Promise<void> {}

  async getUserById(userId: string): Promise<LocalUserRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async getUserByEmail(email: string): Promise<LocalUserRecord | null> {
    const clean = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email.toLowerCase() === clean) return user;
    }
    return null;
  }

  async countUsers(): Promise<number> {
    return this.users.size;
  }

  async createUser(user: Omit<LocalUserRecord, 'createdAt'>): Promise<LocalUserRecord> {
    const full: LocalUserRecord = {
      ...user,
      email: user.email.toLowerCase().trim(),
      createdAt: new Date().toISOString(),
    };
    this.users.set(full.id, full);
    return full;
  }

  async createUserWithSession(
    user: Omit<LocalUserRecord, 'createdAt'>,
    session: { id: string; expiresAt: Date },
  ): Promise<{ user: LocalUserRecord; session: SessionRecord }> {
    const createdUser = await this.createUser(user);
    const createdSession = await this.createSession({
      id: session.id,
      userId: createdUser.id,
      expiresAt: session.expiresAt,
    });
    return { user: createdUser, session: createdSession };
  }

  async ensureLocalOwner(opts: {
    id: string;
    email: string;
    displayName: string;
  }): Promise<LocalUserRecord> {
    const existing = this.users.get(opts.id);
    if (existing) {
      const updated: LocalUserRecord = { ...existing, displayName: opts.displayName };
      this.users.set(opts.id, updated);
      return updated;
    }
    return this.createUser({
      id: opts.id,
      email: opts.email,
      displayName: opts.displayName,
      passwordHash: '',
      role: 'owner',
    });
  }

  async createSession(session: {
    id: string;
    userId: string;
    expiresAt: Date;
  }): Promise<SessionRecord> {
    const rec: SessionRecord = {
      id: session.id,
      userId: session.userId,
      expiresAt: session.expiresAt.toISOString(),
      createdAt: new Date().toISOString(),
    };
    this.sessions.set(rec.id, rec);
    return rec;
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    const rec = this.sessions.get(sessionId);
    if (!rec) return null;
    if (new Date(rec.expiresAt).getTime() <= Date.now()) {
      this.sessions.delete(sessionId);
      return null;
    }
    return rec;
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId);
  }

  async getBoardSnapshot(ownerId: string): Promise<BoardSnapshotRecord> {
    return {
      settings: await this.getWorkspaceSettings(ownerId),
      agentOverrides: await this.getAgentOverrides(ownerId),
      tasks: await this.listTasks(ownerId),
      messages: await this.listMessages(ownerId),
      mcpConnectors: await this.listMcpConnectors(ownerId),
    };
  }

  async getWorkspaceSettings(ownerId: string): Promise<WorkspaceSettingsDTO> {
    return this.settings.get(ownerId) ?? { ...DEFAULT_WORKSPACE_SETTINGS };
  }

  async saveWorkspaceSettings(
    ownerId: string,
    settings: WorkspaceSettingsDTO,
  ): Promise<WorkspaceSettingsDTO> {
    this.settings.set(ownerId, { ...settings });
    return { ...settings };
  }

  async getAgentOverrides(ownerId: string): Promise<Partial<Record<ActorId, AgentOverrideDTO>>> {
    return { ...(this.agentOverrides.get(ownerId) ?? {}) };
  }

  async saveAgentOverride(ownerId: string, override: AgentOverrideDTO): Promise<AgentOverrideDTO> {
    const existing = this.agentOverrides.get(ownerId) ?? {};
    existing[override.actorId] = { ...override };
    this.agentOverrides.set(ownerId, existing);
    return { ...override };
  }

  async deleteAgentOverride(ownerId: string, actorId: ActorId): Promise<void> {
    const existing = this.agentOverrides.get(ownerId);
    if (existing) delete existing[actorId];
  }

  async listTasks(ownerId: string): Promise<BoardTaskDTO[]> {
    const map = this.tasks.get(ownerId);
    if (!map) return [];
    return Array.from(map.values()).sort((a, b) => a.order - b.order);
  }

  async getTask(ownerId: string, taskId: string): Promise<BoardTaskDTO | null> {
    return this.tasks.get(ownerId)?.get(taskId) ?? null;
  }

  async createTask(
    ownerId: string,
    task: Omit<BoardTaskDTO, 'id'> & { id?: string },
  ): Promise<BoardTaskDTO> {
    let map = this.tasks.get(ownerId);
    if (!map) {
      map = new Map();
      this.tasks.set(ownerId, map);
    }
    const id = task.id?.trim() || `task_${crypto.randomBytes(6).toString('hex')}`;
    const full: BoardTaskDTO = { ...task, id };
    map.set(id, full);
    return { ...full };
  }

  async updateTask(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<BoardTaskDTO, 'id'>>,
  ): Promise<BoardTaskDTO | null> {
    const map = this.tasks.get(ownerId);
    const existing = map?.get(taskId);
    if (!map || !existing) return null;
    const merged: BoardTaskDTO = { ...existing, ...patch, id: taskId };
    map.set(taskId, merged);
    return { ...merged };
  }

  async deleteTask(ownerId: string, taskId: string): Promise<boolean> {
    return this.tasks.get(ownerId)?.delete(taskId) ?? false;
  }

  async listTaskLogs(ownerId: string, taskId: string, limit = 100): Promise<TaskLogRecord[]> {
    return (this.taskLogs.get(`${ownerId}:${taskId}`) ?? []).slice(0, limit);
  }

  async appendTaskLog(
    ownerId: string,
    taskId: string,
    entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
  ): Promise<TaskLogRecord> {
    const key = `${ownerId}:${taskId}`;
    const list = this.taskLogs.get(key) ?? [];
    const rec: TaskLogRecord = {
      id: `log_${crypto.randomBytes(6).toString('hex')}`,
      taskId,
      ownerId,
      ...entry,
      createdAt: new Date().toISOString(),
    };
    list.push(rec);
    this.taskLogs.set(key, list);
    return rec;
  }

  async listMessages(ownerId: string, limit = 120): Promise<ChiefMessageRecord[]> {
    return (this.messages.get(ownerId) ?? []).slice(0, limit);
  }

  async appendMessage(
    ownerId: string,
    msg: {
      sender: 'human' | 'elena';
      content: string;
      actions?: Array<{ label: string; kind: string; taskCode?: string }>;
    },
  ): Promise<ChiefMessageRecord> {
    const list = this.messages.get(ownerId) ?? [];
    const rec: ChiefMessageRecord = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      ownerId,
      sender: msg.sender,
      content: msg.content,
      actions: msg.actions ?? [],
      createdAt: new Date().toISOString(),
    };
    list.push(rec);
    this.messages.set(ownerId, list);
    return rec;
  }

  async clearMessages(ownerId: string): Promise<void> {
    this.messages.delete(ownerId);
  }

  async getCheckpoint(
    ownerId: string,
    scopeId: string,
  ): Promise<{ bytes: Uint8Array; updatedAt: string } | null> {
    return this.checkpoints.get(`${ownerId}:${scopeId}`) ?? null;
  }

  async saveCheckpoint(ownerId: string, scopeId: string, bytes: Uint8Array): Promise<void> {
    this.checkpoints.set(`${ownerId}:${scopeId}`, {
      bytes: new Uint8Array(bytes),
      updatedAt: new Date().toISOString(),
    });
  }

  async deleteCheckpoint(ownerId: string, scopeId: string): Promise<void> {
    this.checkpoints.delete(`${ownerId}:${scopeId}`);
  }

  async listMcpConnectors(ownerId: string): Promise<McpConnectorDTO[]> {
    return Array.from(this.mcpConnectors.get(ownerId)?.values() ?? []);
  }

  async upsertMcpConnector(ownerId: string, connector: McpConnectorDTO): Promise<McpConnectorDTO> {
    let map = this.mcpConnectors.get(ownerId);
    if (!map) {
      map = new Map();
      this.mcpConnectors.set(ownerId, map);
    }
    map.set(connector.id, { ...connector });
    return { ...connector };
  }

  async deleteMcpConnector(ownerId: string, connectorId: string): Promise<boolean> {
    return this.mcpConnectors.get(ownerId)?.delete(connectorId) ?? false;
  }

  async getVaultEnvelope(ownerId: string, connectorId: string): Promise<EncryptedVaultRow | null> {
    return this.vaultRows.get(`${ownerId}:${connectorId}`) ?? null;
  }

  async upsertVaultEnvelope(row: Omit<EncryptedVaultRow, 'updatedAt'>): Promise<void> {
    this.vaultRows.set(`${row.ownerId}:${row.connectorId}`, {
      ...row,
      updatedAt: new Date().toISOString(),
    });
  }

  async deleteVaultEnvelope(ownerId: string, connectorId: string): Promise<void> {
    this.vaultRows.delete(`${ownerId}:${connectorId}`);
  }
}

export class FakeCoordinationStore implements CoordinationStore {
  healthy = true;
  kv = new Map<string, { value: string; expiresAt: number }>();
  locks = new Map<string, { token: string; expiresAt: number }>();
  rateCounts = new Map<string, number>();
  runSeq = new Map<string, number>();
  runEvents = new Map<string, StreamEventEntry[]>();
  runSubs = new Map<string, Set<(entry: StreamEventEntry) => void>>();
  steers = new Map<string, string[]>();
  boardSubs = new Map<string, Set<(event: BoardEventPayload) => void>>();
  publishedBoardEvents: BoardEventPayload[] = [];

  async ping(): Promise<boolean> {
    return this.healthy;
  }
  async close(): Promise<void> {}

  private purgeIfExpired(key: string): void {
    const entry = this.kv.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.kv.delete(key);
    }
  }

  async get(key: string): Promise<string | null> {
    this.purgeIfExpired(key);
    return this.kv.get(key)?.value ?? null;
  }

  async setEx(key: string, ttlSeconds: number, value: string): Promise<void> {
    this.kv.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async getDel(key: string): Promise<string | null> {
    this.purgeIfExpired(key);
    const val = this.kv.get(key)?.value ?? null;
    this.kv.delete(key);
    return val;
  }

  async del(key: string): Promise<void> {
    this.kv.delete(key);
  }

  async listKeys(prefix: string): Promise<string[]> {
    const out: string[] = [];
    for (const key of Array.from(this.kv.keys())) {
      this.purgeIfExpired(key);
      if (this.kv.has(key) && key.startsWith(prefix)) {
        out.push(key);
      }
    }
    return out;
  }

  async acquireLock(key: string, ttlMs: number): Promise<string | null> {
    const existing = this.locks.get(key);
    if (existing && existing.expiresAt > Date.now()) return null;
    const token = crypto.randomBytes(12).toString('hex');
    this.locks.set(key, { token, expiresAt: Date.now() + ttlMs });
    return token;
  }

  async releaseLock(key: string, token: string): Promise<void> {
    const existing = this.locks.get(key);
    if (existing && existing.token === token) {
      this.locks.delete(key);
    }
  }

  async checkRateLimit(key: string, maxRequests: number, windowMs: number): Promise<boolean> {
    const bucket = `${key}:${Math.floor(Date.now() / windowMs)}`;
    const next = (this.rateCounts.get(bucket) ?? 0) + 1;
    this.rateCounts.set(bucket, next);
    return next <= maxRequests;
  }

  async appendRunEvent(runId: string, payload: Record<string, unknown>): Promise<string> {
    const nextSeq = (this.runSeq.get(runId) ?? 0) + 1;
    this.runSeq.set(runId, nextSeq);
    const entry: StreamEventEntry = { id: String(nextSeq), payload };
    const list = this.runEvents.get(runId) ?? [];
    list.push(entry);
    this.runEvents.set(runId, list);
    for (const fn of this.runSubs.get(runId) ?? []) {
      fn(entry);
    }
    return entry.id;
  }

  async readRunEventsSince(runId: string, lastEventId?: string | null): Promise<StreamEventEntry[]> {
    const list = this.runEvents.get(runId) ?? [];
    const lastSeq = lastEventId ? Number(lastEventId) : 0;
    return list.filter((e) => !Number.isFinite(lastSeq) || Number(e.id) > lastSeq);
  }

  async subscribeRunEvents(
    runId: string,
    onEvent: (entry: StreamEventEntry) => void,
  ): Promise<() => Promise<void>> {
    let set = this.runSubs.get(runId);
    if (!set) {
      set = new Set();
      this.runSubs.set(runId, set);
    }
    set.add(onEvent);
    return async () => {
      this.runSubs.get(runId)?.delete(onEvent);
    };
  }

  async pushSteer(runId: string, guidance: string): Promise<void> {
    const list = this.steers.get(runId) ?? [];
    list.push(guidance);
    this.steers.set(runId, list);
  }

  async popSteers(runId: string): Promise<string[]> {
    const list = this.steers.get(runId) ?? [];
    this.steers.delete(runId);
    return list;
  }

  async publishBoardEvent(
    ownerId: string,
    event: Omit<BoardEventPayload, 'ownerId' | 'timestamp'>,
  ): Promise<void> {
    const full: BoardEventPayload = {
      ...event,
      ownerId,
      timestamp: new Date().toISOString(),
    };
    this.publishedBoardEvents.push(full);
    for (const fn of this.boardSubs.get(ownerId) ?? []) {
      fn(full);
    }
  }

  async subscribeBoardEvents(
    ownerId: string,
    onEvent: (event: BoardEventPayload) => void,
  ): Promise<() => Promise<void>> {
    let set = this.boardSubs.get(ownerId);
    if (!set) {
      set = new Set();
      this.boardSubs.set(ownerId, set);
    }
    set.add(onEvent);
    return async () => {
      this.boardSubs.get(ownerId)?.delete(onEvent);
    };
  }
}

export class FakeWorkspaceObjectStore implements WorkspaceObjectStore {
  healthy = true;
  private buckets = new Map<string, Map<string, { buffer: Buffer; updatedAt: string }>>();

  private bucketKey(ownerId: string, taskId: string): string {
    return `${ownerId}::${assertValidTaskId(taskId)}`;
  }

  async ping(): Promise<boolean> {
    return this.healthy;
  }

  async listFiles(ownerId: string, taskId: string): Promise<StoredFileListing> {
    const map = this.buckets.get(this.bucketKey(ownerId, taskId));
    const files: StoredFileEntry[] = [];
    let totalBytes = 0;
    for (const [rel, meta] of map?.entries() ?? []) {
      totalBytes += meta.buffer.byteLength;
      files.push({ path: rel, size: meta.buffer.byteLength, updatedAt: meta.updatedAt });
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    return {
      files,
      totalBytes,
      maxBytes: WORKSPACE_LIMITS.maxTotalBytes,
      fileCount: files.length,
      maxFiles: WORKSPACE_LIMITS.maxFiles,
    };
  }

  async readFileBuffer(ownerId: string, taskId: string, relPath: string): Promise<StoredFileBuffer> {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const map = this.buckets.get(this.bucketKey(ownerId, taskId));
    const entry = map?.get(cleanRel);
    if (!entry) throw new Error(`File not found: ${cleanRel}`);
    return {
      path: cleanRel,
      filename: path.posix.basename(cleanRel),
      buffer: Buffer.from(entry.buffer),
    };
  }

  async readFilePreview(ownerId: string, taskId: string, relPath: string): Promise<StoredFilePreview> {
    const { path: cleanRel, buffer } = await this.readFileBuffer(ownerId, taskId, relPath);
    const truncated = buffer.byteLength > WORKSPACE_LIMITS.maxPreviewBytes;
    const slice = truncated ? buffer.subarray(0, WORKSPACE_LIMITS.maxPreviewBytes) : buffer;
    const binary = isProbablyBinary(slice);
    return {
      path: cleanRel,
      size: buffer.byteLength,
      content: binary ? '' : slice.toString('utf8'),
      truncated,
      isBinary: binary,
    };
  }

  async writeFile(
    ownerId: string,
    taskId: string,
    relPath: string,
    content: Buffer | string,
  ): Promise<{ path: string; bytesWritten: number; created: boolean }> {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    if (bytes.byteLength > WORKSPACE_LIMITS.maxFileWriteBytes) {
      throw new Error(`File exceeds ${WORKSPACE_LIMITS.maxFileWriteBytes} byte limit.`);
    }
    const key = this.bucketKey(ownerId, taskId);
    let map = this.buckets.get(key);
    if (!map) {
      map = new Map();
      this.buckets.set(key, map);
    }
    const existed = map.has(cleanRel);
    map.set(cleanRel, { buffer: bytes, updatedAt: new Date().toISOString() });
    return { path: cleanRel, bytesWritten: bytes.byteLength, created: !existed };
  }

  async deleteFile(
    ownerId: string,
    taskId: string,
    relPath: string,
  ): Promise<{ deleted: boolean; path: string }> {
    const cleanRel = normalizeWorkspaceRelPath(relPath);
    const map = this.buckets.get(this.bucketKey(ownerId, taskId));
    const deleted = map?.delete(cleanRel) ?? false;
    return { deleted, path: cleanRel };
  }

  async deleteTaskWorkspace(ownerId: string, taskId: string): Promise<void> {
    this.buckets.delete(this.bucketKey(ownerId, taskId));
  }
}

export class FakeTemporalOrchestrator implements TemporalOrchestrator {
  healthy = true;
  runningWorkflows = new Set<string>();
  startedInputs: AgentTaskWorkflowInput[] = [];
  approvalSignals: Array<{ workflowId: string; payload: ApprovalSignalPayload }> = [];
  steerSignals: Array<{ workflowId: string; guidance: string }> = [];
  cancelledWorkflows: string[] = [];
  onStartHook?: (input: AgentTaskWorkflowInput) => Promise<void> | void;

  async ping(): Promise<boolean> {
    return this.healthy;
  }
  async close(): Promise<void> {}

  async startTaskRun(
    input: AgentTaskWorkflowInput,
  ): Promise<{ workflowId: string; runId: string }> {
    const workflowId = buildTaskWorkflowId(input.ownerId, input.taskId);
    if (this.runningWorkflows.has(workflowId)) {
      throw new WorkflowAlreadyRunningError();
    }
    this.runningWorkflows.add(workflowId);
    this.startedInputs.push(input);
    if (this.onStartHook) {
      await this.onStartHook(input);
    }
    return { workflowId, runId: input.runId };
  }

  async signalApproval(workflowId: string, payload: ApprovalSignalPayload): Promise<void> {
    this.approvalSignals.push({ workflowId, payload });
  }

  async signalSteer(workflowId: string, guidance: string): Promise<void> {
    this.steerSignals.push({ workflowId, guidance });
  }

  async queryRunState(workflowId: string): Promise<AgentTaskWorkflowState | null> {
    if (!this.runningWorkflows.has(workflowId)) return null;
    const match = this.startedInputs.find(
      (i) => buildTaskWorkflowId(i.ownerId, i.taskId) === workflowId,
    );
    return {
      runId: match?.runId ?? 'run_fake',
      ownerId: match?.ownerId ?? 'local-owner',
      taskId: match?.taskId ?? 'task_fake',
      actorId: match?.actorId ?? 'devon',
      status: 'RUNNING',
      stepCount: 1,
      pendingApproval: null,
      lastError: null,
      workspaceFiles: [],
    };
  }

  async cancelTaskRun(workflowId: string): Promise<void> {
    this.runningWorkflows.delete(workflowId);
    this.cancelledWorkflows.push(workflowId);
  }
}
