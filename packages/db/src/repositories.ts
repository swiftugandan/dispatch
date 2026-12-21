import crypto from 'crypto';
import { and, asc, count, desc, eq, gt, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  DEFAULT_PROJECT_LIMITS,
  DEFAULT_WORKSPACE_SETTINGS,
  formatTaskCode,
  taskNumberOf,
  type ActorId,
  type CodeHostKind,
  type LandMode,
  type ProjectDTO,
  type ProjectKind,
  type ProjectLimitsDTO,
  type TaskCheckSummaryDTO,
  type TaskLandState,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type LogKind,
  type McpConnectorDTO,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import { withSpan } from '@dispatch/platform';
import { runAdvisoryLockedMigrations } from './migrator.js';
import {
  agentOverrides,
  chiefMessages,
  libfxCheckpoints,
  mcpConnectors,
  projects,
  schema,
  serverVault,
  sessions,
  taskCounters,
  taskLogs,
  tasks,
  users,
  workspaceSettings,
} from './schema.js';

export type DispatchDrizzleDb = NodePgDatabase<typeof schema>;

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

  getUserById(userId: string): Promise<LocalUserRecord | null>;
  getUserByEmail(email: string): Promise<LocalUserRecord | null>;
  countUsers(): Promise<number>;
  createUser(user: Omit<LocalUserRecord, 'createdAt'>): Promise<LocalUserRecord>;
  createUserWithSession(
    user: Omit<LocalUserRecord, 'createdAt'>,
    session: { id: string; expiresAt: Date },
  ): Promise<{ user: LocalUserRecord; session: SessionRecord }>;
  ensureLocalOwner(opts: { id: string; email: string; displayName: string }): Promise<LocalUserRecord>;
  createSession(session: { id: string; userId: string; expiresAt: Date }): Promise<SessionRecord>;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  deleteSession(sessionId: string): Promise<void>;

  getBoardSnapshot(ownerId: string): Promise<BoardSnapshotRecord>;

  getWorkspaceSettings(ownerId: string): Promise<WorkspaceSettingsDTO>;
  saveWorkspaceSettings(ownerId: string, settings: WorkspaceSettingsDTO): Promise<WorkspaceSettingsDTO>;
  getAgentOverrides(ownerId: string): Promise<Partial<Record<ActorId, AgentOverrideDTO>>>;
  saveAgentOverride(ownerId: string, override: AgentOverrideDTO): Promise<AgentOverrideDTO>;
  deleteAgentOverride(ownerId: string, actorId: ActorId): Promise<void>;

  listTasks(ownerId: string): Promise<BoardTaskDTO[]>;
  getTask(ownerId: string, taskId: string): Promise<BoardTaskDTO | null>;
  /** Creates a task. Its code is the one asked for when still free, else the next unused one. */
  createTask(ownerId: string, task: Omit<BoardTaskDTO, 'id'> & { id?: string }): Promise<BoardTaskDTO>;
  /** The highest task number ever issued to this owner, deleted tasks included. */
  lastIssuedTaskNumber(ownerId: string): Promise<number>;
  updateTask(ownerId: string, taskId: string, patch: Partial<Omit<BoardTaskDTO, 'id'>>): Promise<BoardTaskDTO | null>;
  deleteTask(ownerId: string, taskId: string): Promise<boolean>;
  listTaskLogs(ownerId: string, taskId: string, limit?: number): Promise<TaskLogRecord[]>;
  appendTaskLog(
    ownerId: string,
    taskId: string,
    entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
  ): Promise<TaskLogRecord>;

  listProjects(ownerId: string): Promise<ProjectRecord[]>;
  getProject(ownerId: string, projectId: string): Promise<ProjectRecord | null>;
  getDefaultProject(ownerId: string): Promise<ProjectRecord | null>;
  createProject(ownerId: string, project: NewProjectRecord): Promise<ProjectRecord>;
  updateProject(
    ownerId: string,
    projectId: string,
    patch: Partial<Pick<ProjectRecord, 'name' | 'landMode' | 'requiredChecks' | 'limits' | 'kind'>>,
  ): Promise<ProjectRecord | null>;

  getTaskGit(ownerId: string, taskId: string): Promise<TaskGitRecord | null>;
  /**
   * Updates a task's git state. With `expectAttempt`, the update applies only while that attempt
   * still owns the task (fencing); returns whether a row changed.
   */
  updateTaskGit(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<TaskGitRecord, 'taskId'>>,
    opts?: { expectAttempt?: string },
  ): Promise<boolean>;
  /** Tasks in a project with changes in flight, for overlap hints. */
  listOpenProjectTasks(ownerId: string, projectId: string): Promise<Array<BoardTaskDTO & { touchedPaths: string[] }>>;
  /** Routes a code host event: the project for a repository, then the task for a branch or PR. */
  findProjectByRepo(host: string, repo: string): Promise<ProjectRecord | null>;
  findTaskByChange(projectId: string, change: { branch?: string; prNumber?: number }): Promise<string | null>;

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

  getCheckpoint(ownerId: string, scopeId: string): Promise<{ bytes: Uint8Array; updatedAt: string } | null>;
  saveCheckpoint(ownerId: string, scopeId: string, bytes: Uint8Array, model?: string): Promise<void>;
  deleteCheckpoint(ownerId: string, scopeId: string): Promise<void>;

  listMcpConnectors(ownerId: string): Promise<McpConnectorDTO[]>;
  upsertMcpConnector(ownerId: string, connector: McpConnectorDTO): Promise<McpConnectorDTO>;
  deleteMcpConnector(ownerId: string, connectorId: string): Promise<boolean>;

  getVaultEnvelope(ownerId: string, connectorId: string): Promise<EncryptedVaultRow | null>;
  upsertVaultEnvelope(row: Omit<EncryptedVaultRow, 'updatedAt'>): Promise<void>;
  deleteVaultEnvelope(ownerId: string, connectorId: string): Promise<void>;
}

export interface ProjectRecord {
  id: string;
  ownerId: string;
  name: string;
  kind: ProjectKind;
  host: CodeHostKind;
  repo: string;
  defaultBranch: string;
  landMode: LandMode;
  requiredChecks: string[];
  limits: ProjectLimitsDTO;
  isDefault: boolean;
}

export type NewProjectRecord = Omit<ProjectRecord, 'id' | 'ownerId'> & { id?: string };

export interface TaskGitRecord {
  taskId: string;
  projectId: string | null;
  dependsOnTaskId: string | null;
  parentTaskId: string | null;
  branch: string | null;
  prNumber: number | null;
  baseSha: string | null;
  branchSha: string | null;
  wipSha: string | null;
  savedAt: Date | null;
  activeAttempt: string | null;
  landState: TaskLandState;
  touchedPaths: string[];
  changeSummary: string;
  mergeCommitSha: string | null;
  checkSummary: TaskCheckSummaryDTO | null;
  seenCommentIds: number[];
  needsPersonReason: string;
}

function mapProjectRow(row: typeof projects.$inferSelect): ProjectRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    name: row.name,
    kind: row.kind as ProjectKind,
    host: row.host as CodeHostKind,
    repo: row.repo,
    defaultBranch: row.defaultBranch,
    landMode: row.landMode as LandMode,
    requiredChecks: row.requiredChecks ?? [],
    limits: { ...DEFAULT_PROJECT_LIMITS, ...(row.limitsJson ?? {}) },
    isDefault: row.isDefault,
  };
}

function mapTaskGitRow(row: typeof tasks.$inferSelect): TaskGitRecord {
  return {
    taskId: row.id,
    projectId: row.projectId,
    dependsOnTaskId: row.dependsOnTaskId,
    parentTaskId: row.parentTaskId,
    branch: row.branch,
    prNumber: row.prNumber,
    baseSha: row.baseSha,
    branchSha: row.branchSha,
    wipSha: row.wipSha,
    savedAt: row.savedAt,
    activeAttempt: row.activeAttempt,
    landState: row.landState as TaskLandState,
    touchedPaths: row.touchedPaths ?? [],
    changeSummary: row.changeSummary,
    mergeCommitSha: row.mergeCommitSha,
    checkSummary: row.checkSummary ?? null,
    seenCommentIds: row.seenCommentIds ?? [],
    needsPersonReason: row.needsPersonReason,
  };
}

/** The project as the browser sees it; `webUrl` is filled in by the API, which knows the host. */
export function toProjectDTO(record: ProjectRecord, webUrl: string): ProjectDTO {
  const { ownerId: _ownerId, ...rest } = record;
  return { ...rest, webUrl };
}

function mapUserRow(row: typeof users.$inferSelect): LocalUserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    role: row.role === 'owner' ? 'owner' : 'member',
    createdAt: row.createdAt.toISOString(),
  };
}

function mapTaskRow(row: typeof tasks.$inferSelect): BoardTaskDTO {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description,
    column: row.columnId as BoardTaskDTO['column'],
    priority: row.priority as BoardTaskDTO['priority'],
    assigneeId: row.assigneeId as BoardTaskDTO['assigneeId'],
    liveStatus: row.liveStatus,
    deliverable: row.deliverable,
    chiefNotes: row.chiefNotes,
    revisionCount: row.revisionCount,
    order: row.sortOrder,
    projectId: row.projectId,
    dependsOnTaskId: row.dependsOnTaskId,
    parentTaskId: row.parentTaskId,
    landState: row.landState as TaskLandState,
    prNumber: row.prNumber,
    changeSummary: row.changeSummary,
    checks: row.checkSummary ?? null,
    needsPersonReason: row.needsPersonReason,
    touchedPaths: row.touchedPaths ?? [],
    savedAt: row.savedAt ? row.savedAt.toISOString() : null,
  };
}

export class UserRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async findById(userId: string): Promise<LocalUserRecord | null> {
    const [row] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    return row ? mapUserRow(row) : null;
  }

  async findByEmail(email: string): Promise<LocalUserRecord | null> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, email.trim().toLowerCase()))
      .limit(1);
    return row ? mapUserRow(row) : null;
  }

  async countAll(): Promise<number> {
    const [row] = await this.db.select({ value: count() }).from(users);
    return Number(row?.value ?? 0);
  }

  async create(user: Omit<LocalUserRecord, 'createdAt'>): Promise<LocalUserRecord> {
    const [row] = await this.db
      .insert(users)
      .values({
        id: user.id,
        email: user.email.trim().toLowerCase(),
        displayName: user.displayName,
        passwordHash: user.passwordHash,
        role: user.role,
      })
      .returning();
    return mapUserRow(row);
  }

  async ensureLocalOwner(opts: {
    id: string;
    email: string;
    displayName: string;
  }): Promise<LocalUserRecord> {
    const [row] = await this.db
      .insert(users)
      .values({
        id: opts.id,
        email: opts.email.trim().toLowerCase(),
        displayName: opts.displayName,
        passwordHash: 'local_owner_disabled_password',
        role: 'owner',
      })
      .onConflictDoUpdate({
        target: users.id,
        set: {
          displayName: opts.displayName,
          role: 'owner',
        },
      })
      .returning();
    return mapUserRow(row);
  }
}

export class SessionRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async create(session: { id: string; userId: string; expiresAt: Date }): Promise<SessionRecord> {
    const [row] = await this.db
      .insert(sessions)
      .values({
        id: session.id,
        userId: session.userId,
        expiresAt: session.expiresAt,
      })
      .returning();
    return {
      id: row.id,
      userId: row.userId,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async findValid(sessionId: string): Promise<SessionRecord | null> {
    const [row] = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, new Date())))
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    };
  }

  async delete(sessionId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.id, sessionId));
  }
}

export class SettingsRepository {
  constructor(
    private readonly db: DispatchDrizzleDb,
    private readonly defaults: { chiefModel: string; workerModel: string },
  ) {}

  async getWorkspaceSettings(ownerId: string): Promise<WorkspaceSettingsDTO> {
    const [row] = await this.db
      .select()
      .from(workspaceSettings)
      .where(eq(workspaceSettings.ownerId, ownerId))
      .limit(1);
    const base: WorkspaceSettingsDTO = {
      ...DEFAULT_WORKSPACE_SETTINGS,
      chiefModel: this.defaults.chiefModel,
      workerModel: this.defaults.workerModel,
    };
    if (!row) return base;
    return { ...base, ...row.settingsJson };
  }

  async saveWorkspaceSettings(
    ownerId: string,
    settings: WorkspaceSettingsDTO,
  ): Promise<WorkspaceSettingsDTO> {
    const now = new Date();
    await this.db
      .insert(workspaceSettings)
      .values({ ownerId, settingsJson: settings, updatedAt: now })
      .onConflictDoUpdate({
        target: workspaceSettings.ownerId,
        set: { settingsJson: settings, updatedAt: now },
      });
    return settings;
  }

  async getAgentOverrides(ownerId: string): Promise<Partial<Record<ActorId, AgentOverrideDTO>>> {
    const rows = await this.db
      .select()
      .from(agentOverrides)
      .where(eq(agentOverrides.ownerId, ownerId));
    const out: Partial<Record<ActorId, AgentOverrideDTO>> = {};
    for (const row of rows) {
      out[row.actorId as ActorId] = row.overrideJson;
    }
    return out;
  }

  async saveAgentOverride(ownerId: string, override: AgentOverrideDTO): Promise<AgentOverrideDTO> {
    const now = new Date();
    await this.db
      .insert(agentOverrides)
      .values({
        ownerId,
        actorId: override.actorId,
        overrideJson: override,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [agentOverrides.ownerId, agentOverrides.actorId],
        set: { overrideJson: override, updatedAt: now },
      });
    return override;
  }

  async deleteAgentOverride(ownerId: string, actorId: ActorId): Promise<void> {
    await this.db
      .delete(agentOverrides)
      .where(and(eq(agentOverrides.ownerId, ownerId), eq(agentOverrides.actorId, actorId)));
  }
}

export class TaskRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async list(ownerId: string): Promise<BoardTaskDTO[]> {
    const rows = await this.db
      .select()
      .from(tasks)
      .where(eq(tasks.ownerId, ownerId))
      .orderBy(asc(tasks.sortOrder), asc(tasks.createdAt));
    return rows.map(mapTaskRow);
  }

  async lastIssuedNumber(ownerId: string): Promise<number> {
    const [row] = await this.db.select().from(taskCounters).where(eq(taskCounters.ownerId, ownerId)).limit(1);
    return row?.lastNumber ?? 0;
  }

  async findById(ownerId: string, taskId: string): Promise<BoardTaskDTO | null> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, taskId)))
      .limit(1);
    return row ? mapTaskRow(row) : null;
  }

  async create(
    ownerId: string,
    task: Omit<BoardTaskDTO, 'id'> & { id?: string },
  ): Promise<BoardTaskDTO> {
    const id = task.id?.trim() || `task_${crypto.randomBytes(8).toString('hex')}`;
    // The requested code is kept when it is above every code issued so far; otherwise the task
    // gets the next free number. Codes name branches, so none is ever issued twice.
    const requested = task.code ? taskNumberOf(task.code) : 0;
    const [counter] = await this.db
      .insert(taskCounters)
      .values({ ownerId, lastNumber: Math.max(requested, 1) })
      .onConflictDoUpdate({
        target: taskCounters.ownerId,
        set: { lastNumber: sql`GREATEST(${taskCounters.lastNumber} + 1, ${requested})` },
      })
      .returning();
    const [row] = await this.db
      .insert(tasks)
      .values({
        id,
        ownerId,
        code: formatTaskCode(counter!.lastNumber),
        title: task.title,
        description: task.description ?? '',
        columnId: task.column,
        priority: task.priority,
        assigneeId: task.assigneeId,
        liveStatus: task.liveStatus ?? '',
        deliverable: task.deliverable ?? '',
        chiefNotes: task.chiefNotes ?? '',
        revisionCount: task.revisionCount ?? 0,
        sortOrder: task.order ?? 0,
        projectId: task.projectId ?? null,
        dependsOnTaskId: task.dependsOnTaskId ?? null,
        parentTaskId: task.parentTaskId ?? null,
      })
      .returning();
    return mapTaskRow(row);
  }

  async update(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<BoardTaskDTO, 'id'>>,
  ): Promise<BoardTaskDTO | null> {
    const setValues: Partial<typeof tasks.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (patch.code !== undefined) setValues.code = patch.code;
    if (patch.title !== undefined) setValues.title = patch.title;
    if (patch.description !== undefined) setValues.description = patch.description;
    if (patch.column !== undefined) setValues.columnId = patch.column;
    if (patch.priority !== undefined) setValues.priority = patch.priority;
    if (patch.assigneeId !== undefined) setValues.assigneeId = patch.assigneeId;
    if (patch.liveStatus !== undefined) setValues.liveStatus = patch.liveStatus;
    if (patch.deliverable !== undefined) setValues.deliverable = patch.deliverable;
    if (patch.chiefNotes !== undefined) setValues.chiefNotes = patch.chiefNotes;
    if (patch.revisionCount !== undefined) setValues.revisionCount = patch.revisionCount;
    if (patch.order !== undefined) setValues.sortOrder = patch.order;
    if (patch.projectId !== undefined) setValues.projectId = patch.projectId;

    const [row] = await this.db
      .update(tasks)
      .set(setValues)
      .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, taskId)))
      .returning();
    return row ? mapTaskRow(row) : null;
  }

  async delete(ownerId: string, taskId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(tasks)
      .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, taskId)))
      .returning({ id: tasks.id });
    return deleted.length > 0;
  }

  async listLogs(ownerId: string, taskId: string, limit = 120): Promise<TaskLogRecord[]> {
    const rows = await this.db
      .select()
      .from(taskLogs)
      .where(and(eq(taskLogs.ownerId, ownerId), eq(taskLogs.taskId, taskId)))
      .orderBy(asc(taskLogs.createdAt))
      .limit(Math.min(200, Math.max(1, limit)));
    return rows.map((row) => ({
      id: row.id,
      taskId: row.taskId,
      ownerId: row.ownerId,
      actorId: row.actorId as ActorId,
      kind: row.kind as LogKind,
      title: row.title,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async appendLog(
    ownerId: string,
    taskId: string,
    entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
  ): Promise<TaskLogRecord> {
    const id = `log_${crypto.randomBytes(8).toString('hex')}`;
    const [row] = await this.db
      .insert(taskLogs)
      .values({
        id,
        taskId,
        ownerId,
        actorId: entry.actorId,
        kind: entry.kind,
        title: entry.title,
        detail: entry.detail,
      })
      .returning();
    return {
      id: row.id,
      taskId: row.taskId,
      ownerId: row.ownerId,
      actorId: row.actorId as ActorId,
      kind: row.kind as LogKind,
      title: row.title,
      detail: row.detail,
      createdAt: row.createdAt.toISOString(),
    };
  }
}

export class ProjectRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async list(ownerId: string): Promise<ProjectRecord[]> {
    const rows = await this.db
      .select()
      .from(projects)
      .where(eq(projects.ownerId, ownerId))
      .orderBy(desc(projects.isDefault), asc(projects.createdAt));
    return rows.map(mapProjectRow);
  }

  async findById(ownerId: string, projectId: string): Promise<ProjectRecord | null> {
    const [row] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.ownerId, ownerId), eq(projects.id, projectId)))
      .limit(1);
    return row ? mapProjectRow(row) : null;
  }

  /** The project for a repository on the code host, across owners (webhook routing). */
  async findByRepo(host: string, repo: string): Promise<ProjectRecord | null> {
    const [row] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.host, host), eq(projects.repo, repo)))
      .limit(1);
    return row ? mapProjectRow(row) : null;
  }

  async findDefault(ownerId: string): Promise<ProjectRecord | null> {
    const [row] = await this.db
      .select()
      .from(projects)
      .where(and(eq(projects.ownerId, ownerId), eq(projects.isDefault, true)))
      .limit(1);
    return row ? mapProjectRow(row) : null;
  }

  async create(ownerId: string, project: NewProjectRecord): Promise<ProjectRecord> {
    const id = project.id?.trim() || `proj_${crypto.randomBytes(8).toString('hex')}`;
    const [row] = await this.db
      .insert(projects)
      .values({
        id,
        ownerId,
        name: project.name,
        kind: project.kind,
        host: project.host,
        repo: project.repo,
        defaultBranch: project.defaultBranch,
        landMode: project.landMode,
        requiredChecks: project.requiredChecks,
        limitsJson: project.limits,
        isDefault: project.isDefault,
      })
      .returning();
    return mapProjectRow(row);
  }

  async update(
    ownerId: string,
    projectId: string,
    patch: Partial<Pick<ProjectRecord, 'name' | 'landMode' | 'requiredChecks' | 'limits' | 'kind'>>,
  ): Promise<ProjectRecord | null> {
    const setValues: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
    if (patch.name !== undefined) setValues.name = patch.name;
    if (patch.kind !== undefined) setValues.kind = patch.kind;
    if (patch.landMode !== undefined) setValues.landMode = patch.landMode;
    if (patch.requiredChecks !== undefined) setValues.requiredChecks = patch.requiredChecks;
    if (patch.limits !== undefined) setValues.limitsJson = patch.limits;
    const [row] = await this.db
      .update(projects)
      .set(setValues)
      .where(and(eq(projects.ownerId, ownerId), eq(projects.id, projectId)))
      .returning();
    return row ? mapProjectRow(row) : null;
  }
}

export class TaskGitRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async get(ownerId: string, taskId: string): Promise<TaskGitRecord | null> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, taskId)))
      .limit(1);
    return row ? mapTaskGitRow(row) : null;
  }

  async update(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<TaskGitRecord, 'taskId'>>,
    opts: { expectAttempt?: string } = {},
  ): Promise<boolean> {
    const setValues: Partial<typeof tasks.$inferInsert> = { updatedAt: new Date() };
    if (patch.projectId !== undefined) setValues.projectId = patch.projectId;
    if (patch.dependsOnTaskId !== undefined) setValues.dependsOnTaskId = patch.dependsOnTaskId;
    if (patch.parentTaskId !== undefined) setValues.parentTaskId = patch.parentTaskId;
    if (patch.branch !== undefined) setValues.branch = patch.branch;
    if (patch.prNumber !== undefined) setValues.prNumber = patch.prNumber;
    if (patch.baseSha !== undefined) setValues.baseSha = patch.baseSha;
    if (patch.branchSha !== undefined) setValues.branchSha = patch.branchSha;
    if (patch.wipSha !== undefined) setValues.wipSha = patch.wipSha;
    if (patch.savedAt !== undefined) setValues.savedAt = patch.savedAt;
    if (patch.activeAttempt !== undefined) setValues.activeAttempt = patch.activeAttempt;
    if (patch.landState !== undefined) setValues.landState = patch.landState;
    if (patch.touchedPaths !== undefined) setValues.touchedPaths = patch.touchedPaths;
    if (patch.changeSummary !== undefined) setValues.changeSummary = patch.changeSummary;
    if (patch.mergeCommitSha !== undefined) setValues.mergeCommitSha = patch.mergeCommitSha;
    if (patch.checkSummary !== undefined) setValues.checkSummary = patch.checkSummary;
    if (patch.seenCommentIds !== undefined) setValues.seenCommentIds = patch.seenCommentIds;
    if (patch.needsPersonReason !== undefined) setValues.needsPersonReason = patch.needsPersonReason;
    const conditions = [eq(tasks.ownerId, ownerId), eq(tasks.id, taskId)];
    if (opts.expectAttempt !== undefined) conditions.push(eq(tasks.activeAttempt, opts.expectAttempt));
    const updated = await this.db
      .update(tasks)
      .set(setValues)
      .where(and(...conditions))
      .returning({ id: tasks.id });
    return updated.length > 0;
  }

  /** The task whose change is on `branch` or in pull request `prNumber` of a project. */
  async findByChange(
    projectId: string,
    change: { branch?: string; prNumber?: number },
  ): Promise<string | null> {
    const match = change.branch
      ? eq(tasks.branch, change.branch)
      : change.prNumber !== undefined
        ? eq(tasks.prNumber, change.prNumber)
        : null;
    if (!match) return null;
    const [row] = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.projectId, projectId), match))
      .limit(1);
    return row?.id ?? null;
  }

  async listOpenInProject(
    ownerId: string,
    projectId: string,
  ): Promise<Array<BoardTaskDTO & { touchedPaths: string[] }>> {
    const rows = await this.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.ownerId, ownerId), eq(tasks.projectId, projectId)))
      .orderBy(asc(tasks.sortOrder));
    return rows
      .filter((row) => !['landed', 'no_changes', 'discarded'].includes(row.landState))
      .filter((row) => (row.touchedPaths ?? []).length > 0 || row.columnId === 'in_progress')
      .map((row) => ({ ...mapTaskRow(row), touchedPaths: row.touchedPaths ?? [] }));
  }
}

export class ChiefMessageRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async list(ownerId: string, limit = 100): Promise<ChiefMessageRecord[]> {
    const rows = await this.db
      .select()
      .from(chiefMessages)
      .where(eq(chiefMessages.ownerId, ownerId))
      .orderBy(desc(chiefMessages.createdAt))
      .limit(Math.min(200, Math.max(1, limit)));
    return rows.reverse().map((row) => ({
      id: row.id,
      ownerId: row.ownerId,
      sender: row.sender === 'human' ? 'human' : 'elena',
      content: row.content,
      actions: Array.isArray(row.actionsJson) ? row.actionsJson : [],
      createdAt: row.createdAt.toISOString(),
    }));
  }

  async append(
    ownerId: string,
    msg: {
      sender: 'human' | 'elena';
      content: string;
      actions?: Array<{ label: string; kind: string; taskCode?: string }>;
    },
  ): Promise<ChiefMessageRecord> {
    const id = `msg_${crypto.randomBytes(8).toString('hex')}`;
    const [row] = await this.db
      .insert(chiefMessages)
      .values({
        id,
        ownerId,
        sender: msg.sender,
        content: msg.content,
        actionsJson: msg.actions ?? [],
      })
      .returning();
    return {
      id: row.id,
      ownerId: row.ownerId,
      sender: row.sender === 'human' ? 'human' : 'elena',
      content: row.content,
      actions: Array.isArray(row.actionsJson) ? row.actionsJson : [],
      createdAt: row.createdAt.toISOString(),
    };
  }

  async clear(ownerId: string): Promise<void> {
    await this.db.delete(chiefMessages).where(eq(chiefMessages.ownerId, ownerId));
  }
}

export class CheckpointRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async get(ownerId: string, scopeId: string): Promise<{ bytes: Uint8Array; updatedAt: string } | null> {
    const [row] = await this.db
      .select()
      .from(libfxCheckpoints)
      .where(and(eq(libfxCheckpoints.ownerId, ownerId), eq(libfxCheckpoints.scopeId, scopeId)))
      .limit(1);
    if (!row) return null;
    const buf = row.payload;
    return {
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async save(ownerId: string, scopeId: string, bytes: Uint8Array, model = ''): Promise<void> {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const now = new Date();
    await this.db
      .insert(libfxCheckpoints)
      .values({
        ownerId,
        scopeId,
        payload: buf,
        version: 1,
        model,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [libfxCheckpoints.ownerId, libfxCheckpoints.scopeId],
        set: {
          payload: buf,
          model,
          updatedAt: now,
        },
      });
  }

  async delete(ownerId: string, scopeId: string): Promise<void> {
    await this.db
      .delete(libfxCheckpoints)
      .where(and(eq(libfxCheckpoints.ownerId, ownerId), eq(libfxCheckpoints.scopeId, scopeId)));
  }
}

export class McpRepository {
  constructor(private readonly db: DispatchDrizzleDb) {}

  async listConnectors(ownerId: string): Promise<McpConnectorDTO[]> {
    const rows = await this.db
      .select()
      .from(mcpConnectors)
      .where(eq(mcpConnectors.ownerId, ownerId))
      .orderBy(asc(mcpConnectors.connectorId));
    return rows.map((row) => row.configJson);
  }

  async upsertConnector(ownerId: string, connector: McpConnectorDTO): Promise<McpConnectorDTO> {
    const now = new Date();
    await this.db
      .insert(mcpConnectors)
      .values({
        ownerId,
        connectorId: connector.id,
        configJson: connector,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [mcpConnectors.ownerId, mcpConnectors.connectorId],
        set: {
          configJson: connector,
          updatedAt: now,
        },
      });
    return connector;
  }

  async deleteConnector(ownerId: string, connectorId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(mcpConnectors)
      .where(and(eq(mcpConnectors.ownerId, ownerId), eq(mcpConnectors.connectorId, connectorId)))
      .returning({ connectorId: mcpConnectors.connectorId });
    return deleted.length > 0;
  }

  async getVaultEnvelope(ownerId: string, connectorId: string): Promise<EncryptedVaultRow | null> {
    const [row] = await this.db
      .select()
      .from(serverVault)
      .where(and(eq(serverVault.ownerId, ownerId), eq(serverVault.connectorId, connectorId)))
      .limit(1);
    if (!row) return null;
    return {
      ownerId: row.ownerId,
      connectorId: row.connectorId,
      version: row.version,
      iv: row.iv,
      tag: row.tag,
      ciphertext: row.ciphertext,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async upsertVaultEnvelope(row: Omit<EncryptedVaultRow, 'updatedAt'>): Promise<void> {
    const now = new Date();
    await this.db
      .insert(serverVault)
      .values({
        ownerId: row.ownerId,
        connectorId: row.connectorId,
        version: row.version,
        iv: row.iv,
        tag: row.tag,
        ciphertext: row.ciphertext,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [serverVault.ownerId, serverVault.connectorId],
        set: {
          version: row.version,
          iv: row.iv,
          tag: row.tag,
          ciphertext: row.ciphertext,
          updatedAt: now,
        },
      });
  }

  async deleteVaultEnvelope(ownerId: string, connectorId: string): Promise<void> {
    await this.db
      .delete(serverVault)
      .where(and(eq(serverVault.ownerId, ownerId), eq(serverVault.connectorId, connectorId)));
  }
}

/**
 * Composed Drizzle ORM DatabaseStore backed by PostgreSQL 17 with typed repositories
 * and advisory-locked SQL migrations.
 */
export class DrizzleDatabaseStore implements DatabaseStore {
  readonly pool: Pool;
  readonly db: DispatchDrizzleDb;
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly settings: SettingsRepository;
  readonly tasks: TaskRepository;
  readonly messages: ChiefMessageRepository;
  readonly projects: ProjectRepository;
  readonly taskGit: TaskGitRepository;
  readonly checkpoints: CheckpointRepository;
  readonly mcp: McpRepository;

  constructor(
    databaseUrl: string,
    defaults?: { chiefModel?: string; workerModel?: string },
  ) {
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    this.db = drizzle(this.pool, { schema });
    const modelDefaults = {
      chiefModel: defaults?.chiefModel ?? DEFAULT_WORKSPACE_SETTINGS.chiefModel,
      workerModel: defaults?.workerModel ?? DEFAULT_WORKSPACE_SETTINGS.workerModel,
    };
    this.users = new UserRepository(this.db);
    this.sessions = new SessionRepository(this.db);
    this.settings = new SettingsRepository(this.db, modelDefaults);
    this.tasks = new TaskRepository(this.db);
    this.messages = new ChiefMessageRepository(this.db);
    this.projects = new ProjectRepository(this.db);
    this.taskGit = new TaskGitRepository(this.db);
    this.checkpoints = new CheckpointRepository(this.db);
    this.mcp = new McpRepository(this.db);
  }

  async migrate(): Promise<void> {
    await runAdvisoryLockedMigrations(this.pool);
  }

  async ping(): Promise<boolean> {
    try {
      await this.db.execute(sql`SELECT 1`);
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  getUserById(userId: string) {
    return this.users.findById(userId);
  }
  getUserByEmail(email: string) {
    return this.users.findByEmail(email);
  }
  countUsers() {
    return this.users.countAll();
  }
  createUser(user: Omit<LocalUserRecord, 'createdAt'>) {
    return this.users.create(user);
  }
  async createUserWithSession(
    user: Omit<LocalUserRecord, 'createdAt'>,
    session: { id: string; expiresAt: Date },
  ): Promise<{ user: LocalUserRecord; session: SessionRecord }> {
    return withSpan(
      'db.postgres.create_user_with_session',
      { 'db.system': 'postgresql', 'db.operation': 'TRANSACTION' },
      async () =>
        this.db.transaction(async (tx) => {
          const [userRow] = await tx
            .insert(users)
            .values({
              id: user.id,
              email: user.email.trim().toLowerCase(),
              displayName: user.displayName,
              passwordHash: user.passwordHash,
              role: user.role,
            })
            .returning();
          const [sessionRow] = await tx
            .insert(sessions)
            .values({
              id: session.id,
              userId: userRow.id,
              expiresAt: session.expiresAt,
            })
            .returning();
          return {
            user: mapUserRow(userRow),
            session: {
              id: sessionRow.id,
              userId: sessionRow.userId,
              expiresAt: sessionRow.expiresAt.toISOString(),
              createdAt: sessionRow.createdAt.toISOString(),
            },
          };
        }),
      'dispatch.db',
    );
  }
  ensureLocalOwner(opts: { id: string; email: string; displayName: string }) {
    return this.users.ensureLocalOwner(opts);
  }
  createSession(session: { id: string; userId: string; expiresAt: Date }) {
    return this.sessions.create(session);
  }
  getSession(sessionId: string) {
    return this.sessions.findValid(sessionId);
  }
  deleteSession(sessionId: string) {
    return this.sessions.delete(sessionId);
  }

  async getBoardSnapshot(ownerId: string): Promise<BoardSnapshotRecord> {
    return withSpan(
      'db.postgres.get_board_snapshot',
      { 'db.system': 'postgresql', 'db.operation': 'SELECT' },
      async () => {
        const [settings, agentOverridesMap, taskList, msgList, connectors] = await Promise.all([
          this.settings.getWorkspaceSettings(ownerId),
          this.settings.getAgentOverrides(ownerId),
          this.tasks.list(ownerId),
          this.messages.list(ownerId, 100),
          this.mcp.listConnectors(ownerId),
        ]);
        return {
          settings,
          agentOverrides: agentOverridesMap,
          tasks: taskList,
          messages: msgList,
          mcpConnectors: connectors,
        };
      },
      'dispatch.db',
    );
  }

  getWorkspaceSettings(ownerId: string) {
    return this.settings.getWorkspaceSettings(ownerId);
  }
  saveWorkspaceSettings(ownerId: string, settings: WorkspaceSettingsDTO) {
    return this.settings.saveWorkspaceSettings(ownerId, settings);
  }
  getAgentOverrides(ownerId: string) {
    return this.settings.getAgentOverrides(ownerId);
  }
  saveAgentOverride(ownerId: string, override: AgentOverrideDTO) {
    return this.settings.saveAgentOverride(ownerId, override);
  }
  deleteAgentOverride(ownerId: string, actorId: ActorId) {
    return this.settings.deleteAgentOverride(ownerId, actorId);
  }

  listTasks(ownerId: string) {
    return this.tasks.list(ownerId);
  }
  getTask(ownerId: string, taskId: string) {
    return this.tasks.findById(ownerId, taskId);
  }
  createTask(ownerId: string, task: Omit<BoardTaskDTO, 'id'> & { id?: string }) {
    return this.tasks.create(ownerId, task);
  }
  lastIssuedTaskNumber(ownerId: string) {
    return this.tasks.lastIssuedNumber(ownerId);
  }
  updateTask(ownerId: string, taskId: string, patch: Partial<Omit<BoardTaskDTO, 'id'>>) {
    return this.tasks.update(ownerId, taskId, patch);
  }
  async deleteTask(ownerId: string, taskId: string): Promise<boolean> {
    return withSpan(
      'db.postgres.delete_task',
      { 'db.system': 'postgresql', 'db.operation': 'TRANSACTION' },
      async () =>
        this.db.transaction(async (tx) => {
          await tx
            .delete(libfxCheckpoints)
            .where(
              and(
                eq(libfxCheckpoints.ownerId, ownerId),
                eq(libfxCheckpoints.scopeId, `task:${taskId}`),
              ),
            );
          const deleted = await tx
            .delete(tasks)
            .where(and(eq(tasks.id, taskId), eq(tasks.ownerId, ownerId)))
            .returning({ id: tasks.id });
          return deleted.length > 0;
        }),
      'dispatch.db',
    );
  }
  listTaskLogs(ownerId: string, taskId: string, limit?: number) {
    return this.tasks.listLogs(ownerId, taskId, limit);
  }
  appendTaskLog(
    ownerId: string,
    taskId: string,
    entry: { actorId: ActorId; kind: LogKind; title: string; detail: string },
  ) {
    return this.tasks.appendLog(ownerId, taskId, entry);
  }

  listProjects(ownerId: string) {
    return this.projects.list(ownerId);
  }
  getProject(ownerId: string, projectId: string) {
    return this.projects.findById(ownerId, projectId);
  }
  getDefaultProject(ownerId: string) {
    return this.projects.findDefault(ownerId);
  }
  createProject(ownerId: string, project: NewProjectRecord) {
    return this.projects.create(ownerId, project);
  }
  updateProject(
    ownerId: string,
    projectId: string,
    patch: Partial<Pick<ProjectRecord, 'name' | 'landMode' | 'requiredChecks' | 'limits' | 'kind'>>,
  ) {
    return this.projects.update(ownerId, projectId, patch);
  }
  getTaskGit(ownerId: string, taskId: string) {
    return this.taskGit.get(ownerId, taskId);
  }
  updateTaskGit(
    ownerId: string,
    taskId: string,
    patch: Partial<Omit<TaskGitRecord, 'taskId'>>,
    opts?: { expectAttempt?: string },
  ) {
    return this.taskGit.update(ownerId, taskId, patch, opts);
  }
  listOpenProjectTasks(ownerId: string, projectId: string) {
    return this.taskGit.listOpenInProject(ownerId, projectId);
  }
  findProjectByRepo(host: string, repo: string) {
    return this.projects.findByRepo(host, repo);
  }
  findTaskByChange(projectId: string, change: { branch?: string; prNumber?: number }) {
    return this.taskGit.findByChange(projectId, change);
  }

  listMessages(ownerId: string, limit?: number) {
    return this.messages.list(ownerId, limit);
  }
  appendMessage(
    ownerId: string,
    msg: {
      sender: 'human' | 'elena';
      content: string;
      actions?: Array<{ label: string; kind: string; taskCode?: string }>;
    },
  ) {
    return this.messages.append(ownerId, msg);
  }
  clearMessages(ownerId: string) {
    return this.messages.clear(ownerId);
  }

  getCheckpoint(ownerId: string, scopeId: string) {
    return this.checkpoints.get(ownerId, scopeId);
  }
  saveCheckpoint(ownerId: string, scopeId: string, bytes: Uint8Array, model?: string) {
    return this.checkpoints.save(ownerId, scopeId, bytes, model);
  }
  deleteCheckpoint(ownerId: string, scopeId: string) {
    return this.checkpoints.delete(ownerId, scopeId);
  }

  listMcpConnectors(ownerId: string) {
    return this.mcp.listConnectors(ownerId);
  }
  upsertMcpConnector(ownerId: string, connector: McpConnectorDTO) {
    return this.mcp.upsertConnector(ownerId, connector);
  }
  deleteMcpConnector(ownerId: string, connectorId: string) {
    return this.mcp.deleteConnector(ownerId, connectorId);
  }

  getVaultEnvelope(ownerId: string, connectorId: string) {
    return this.mcp.getVaultEnvelope(ownerId, connectorId);
  }
  upsertVaultEnvelope(row: Omit<EncryptedVaultRow, 'updatedAt'>) {
    return this.mcp.upsertVaultEnvelope(row);
  }
  deleteVaultEnvelope(ownerId: string, connectorId: string) {
    return this.mcp.deleteVaultEnvelope(ownerId, connectorId);
  }
}

export { DrizzleDatabaseStore as PostgresDatabaseStore };

export type BoardSnapshot = BoardSnapshotRecord;
export type ChiefMessageRow = ChiefMessageRecord;
export type TaskLogRow = TaskLogRecord;

export function createDrizzleDatabase(
  databaseUrl: string,
  defaultModels?: { chiefModel?: string; workerModel?: string },
): DrizzleDatabaseStore {
  return new DrizzleDatabaseStore(databaseUrl, defaultModels);
}

