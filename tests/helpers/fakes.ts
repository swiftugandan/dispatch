import crypto from 'crypto';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  formatTaskCode,
  taskNumberOf,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type ChiefInput,
  type LogKind,
  type McpConnectorDTO,
  type TaskWorkflowState,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import type {
  BoardSnapshotRecord,
  ChiefMessageRecord,
  DatabaseStore,
  EncryptedVaultRow,
  LocalUserRecord,
  NewProjectRecord,
  ProjectRecord,
  SessionRecord,
  TaskGitRecord,
  TaskLogRecord,
} from '@dispatch/db';
import {
  loadServerConfig,
  type BoardEventPayload,
  type CoordinationStore,
  type ServerConfig,
  type StreamEventEntry,
} from '@dispatch/platform';
import type { TaskSignals, TemporalOrchestrator } from '@dispatch/runtime';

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
  private readonly taskCounters = new Map<string, number>();
  taskLogs = new Map<string, TaskLogRecord[]>();
  messages = new Map<string, ChiefMessageRecord[]>();
  checkpoints = new Map<string, { bytes: Uint8Array; updatedAt: string }>();
  mcpConnectors = new Map<string, Map<string, McpConnectorDTO>>();
  vaultRows = new Map<string, EncryptedVaultRow>();
  projects = new Map<string, ProjectRecord>();
  taskGit = new Map<string, TaskGitRecord>();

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

  private gitFor(ownerId: string, taskId: string): TaskGitRecord {
    const key = `${ownerId}:${taskId}`;
    let git = this.taskGit.get(key);
    if (!git) {
      git = {
        taskId,
        projectId: null,
        dependsOnTaskId: null,
        parentTaskId: null,
        branch: null,
        prNumber: null,
        baseSha: null,
        branchSha: null,
        wipSha: null,
        savedAt: null,
        activeAttempt: null,
        landState: 'open',
        touchedPaths: [],
        changeSummary: '',
        mergeCommitSha: null,
        checkSummary: null,
        seenCommentIds: [],
        needsPersonReason: '',
      };
      this.taskGit.set(key, git);
    }
    return git;
  }

  /** The task as the Postgres store returns it: board fields plus its change's state. */
  private withGit(ownerId: string, task: BoardTaskDTO): BoardTaskDTO {
    const git = this.gitFor(ownerId, task.id);
    return {
      ...task,
      projectId: git.projectId,
      dependsOnTaskId: git.dependsOnTaskId,
      parentTaskId: git.parentTaskId,
      landState: git.landState,
      prNumber: git.prNumber,
      changeSummary: git.changeSummary,
      checks: git.checkSummary,
      needsPersonReason: git.needsPersonReason,
      touchedPaths: [...git.touchedPaths],
      savedAt: git.savedAt ? git.savedAt.toISOString() : null,
    };
  }

  async listTasks(ownerId: string): Promise<BoardTaskDTO[]> {
    const map = this.tasks.get(ownerId);
    if (!map) return [];
    return Array.from(map.values())
      .sort((a, b) => a.order - b.order)
      .map((t) => this.withGit(ownerId, t));
  }

  async getTask(ownerId: string, taskId: string): Promise<BoardTaskDTO | null> {
    const task = this.tasks.get(ownerId)?.get(taskId);
    return task ? this.withGit(ownerId, task) : null;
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
    const last = this.taskCounters.get(ownerId) ?? 0;
    const requested = task.code ? taskNumberOf(task.code) : 0;
    const issued = Math.max(last + 1, requested);
    this.taskCounters.set(ownerId, issued);
    const full: BoardTaskDTO = { ...task, id, code: formatTaskCode(issued) };
    map.set(id, full);
    if (task.projectId !== undefined) this.gitFor(ownerId, id).projectId = task.projectId;
    if (task.dependsOnTaskId) this.gitFor(ownerId, id).dependsOnTaskId = task.dependsOnTaskId;
    if (task.parentTaskId) this.gitFor(ownerId, id).parentTaskId = task.parentTaskId;
    return this.withGit(ownerId, full);
  }

  async lastIssuedTaskNumber(ownerId: string): Promise<number> {
    return this.taskCounters.get(ownerId) ?? 0;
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
    if (patch.projectId !== undefined) this.gitFor(ownerId, taskId).projectId = patch.projectId;
    return this.withGit(ownerId, merged);
  }

  async deleteTask(ownerId: string, taskId: string): Promise<boolean> {
    this.taskGit.delete(`${ownerId}:${taskId}`);
    return this.tasks.get(ownerId)?.delete(taskId) ?? false;
  }

  async listProjects(ownerId: string): Promise<ProjectRecord[]> {
    return Array.from(this.projects.values())
      .filter((p) => p.ownerId === ownerId)
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }

  async getProject(ownerId: string, projectId: string): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    return project && project.ownerId === ownerId ? { ...project } : null;
  }

  async getDefaultProject(ownerId: string): Promise<ProjectRecord | null> {
    return (await this.listProjects(ownerId)).find((p) => p.isDefault) ?? null;
  }

  async createProject(ownerId: string, project: NewProjectRecord): Promise<ProjectRecord> {
    if (project.isDefault && (await this.getDefaultProject(ownerId))) {
      throw new Error('duplicate key value violates unique constraint "uq_projects_owner_default"');
    }
    const full: ProjectRecord = { ...project, id: project.id ?? `proj_${crypto.randomBytes(6).toString('hex')}`, ownerId };
    this.projects.set(full.id, full);
    return { ...full };
  }

  async updateProject(
    ownerId: string,
    projectId: string,
    patch: Partial<Pick<ProjectRecord, 'name' | 'landMode' | 'requiredChecks' | 'limits' | 'kind'>>,
  ): Promise<ProjectRecord | null> {
    const existing = await this.getProject(ownerId, projectId);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.projects.set(projectId, updated);
    return { ...updated };
  }

  async getTaskGit(ownerId: string, taskId: string): Promise<TaskGitRecord | null> {
    if (!this.tasks.get(ownerId)?.has(taskId)) return null;
    const git = this.gitFor(ownerId, taskId);
    return { ...git, touchedPaths: [...git.touchedPaths], seenCommentIds: [...git.seenCommentIds] };
  }

  async updateTaskGit(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<TaskGitRecord, 'taskId'>>,
    opts: { expectAttempt?: string } = {},
  ): Promise<boolean> {
    if (!this.tasks.get(ownerId)?.has(taskId)) return false;
    const git = this.gitFor(ownerId, taskId);
    if (opts.expectAttempt !== undefined && git.activeAttempt !== opts.expectAttempt) return false;
    const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    Object.assign(git, defined);
    return true;
  }

  async listOpenProjectTasks(ownerId: string, projectId: string): Promise<Array<BoardTaskDTO & { touchedPaths: string[] }>> {
    return (await this.listTasks(ownerId))
      .filter((t) => t.projectId === projectId)
      .filter((t) => !['landed', 'no_changes', 'discarded'].includes(t.landState ?? 'open'))
      .filter((t) => (t.touchedPaths ?? []).length > 0 || t.column === 'in_progress')
      .map((t) => ({ ...t, touchedPaths: t.touchedPaths ?? [] }));
  }

  async findProjectByRepo(host: string, repo: string): Promise<ProjectRecord | null> {
    return Array.from(this.projects.values()).find((p) => p.host === host && p.repo === repo) ?? null;
  }

  async findTaskByChange(projectId: string, change: { branch?: string; prNumber?: number }): Promise<string | null> {
    for (const [key, git] of this.taskGit) {
      if (git.projectId !== projectId) continue;
      if (change.branch ? git.branch === change.branch : git.prNumber === change.prNumber) return key.split(':')[1] ?? null;
    }
    return null;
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

export interface RecordedSignal {
  ownerId: string;
  taskId: string;
  signal: keyof TaskSignals;
  payload: unknown;
  started: boolean;
}

/** Records what the API asks of the workflows; a hook can play the workflow's part. */
export class FakeTemporalOrchestrator implements TemporalOrchestrator {
  healthy = true;
  /** Task workflows that count as running, by `ownerId:taskId`. */
  running = new Set<string>();
  signals: RecordedSignal[] = [];
  chiefInputs: Array<{ ownerId: string; input: ChiefInput }> = [];
  chiefStops: Array<{ ownerId: string; turnId: string }> = [];
  onSignal?: (signal: RecordedSignal) => Promise<void> | void;
  onChiefInput?: (ownerId: string, input: ChiefInput) => Promise<void> | void;

  async ping(): Promise<boolean> {
    return this.healthy;
  }
  async close(): Promise<void> {}

  async signalTask<K extends keyof TaskSignals>(ownerId: string, taskId: string, signal: K, payload: TaskSignals[K]): Promise<void> {
    this.running.add(`${ownerId}:${taskId}`);
    const recorded = { ownerId, taskId, signal, payload, started: true };
    this.signals.push(recorded);
    await this.onSignal?.(recorded);
  }

  async signalRunningTask<K extends keyof TaskSignals>(
    ownerId: string,
    taskId: string,
    signal: K,
    payload: TaskSignals[K],
  ): Promise<boolean> {
    if (!this.running.has(`${ownerId}:${taskId}`)) return false;
    const recorded = { ownerId, taskId, signal, payload, started: false };
    this.signals.push(recorded);
    await this.onSignal?.(recorded);
    return true;
  }

  async queryTaskState(): Promise<TaskWorkflowState | null> {
    return null;
  }

  async sendChiefInput(ownerId: string, input: ChiefInput): Promise<void> {
    this.chiefInputs.push({ ownerId, input });
    await this.onChiefInput?.(ownerId, input);
  }

  async stopChiefTurn(ownerId: string, turnId: string): Promise<void> {
    this.chiefStops.push({ ownerId, turnId });
  }
}
