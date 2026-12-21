import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  AgentOverrideDTO,
  ProjectLimitsDTO,
  TaskCheckSummaryDTO,
  McpConnectorDTO,
  WorkspaceSettingsDTO,
} from '@dispatch/contracts';

/**
 * Custom PostgreSQL BYTEA column type for binary libfx checkpoints.
 */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
  toDriver(value: Buffer): Buffer {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
  fromDriver(value: Buffer): Buffer {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
});

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('member'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sessions_user').on(table.userId),
    index('idx_sessions_expires').on(table.expiresAt),
  ],
);

export const workspaceSettings = pgTable('workspace_settings', {
  ownerId: text('owner_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  settingsJson: jsonb('settings_json').$type<WorkspaceSettingsDTO>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const agentOverrides = pgTable(
  'agent_overrides',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').notNull(),
    overrideJson: jsonb('override_json').$type<AgentOverrideDTO>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.actorId] })],
);

/**
 * A project is a git repository on a code host. Tasks work on branches of it and land through
 * pull requests. Every owner has one default project.
 */
export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('general'),
    host: text('host').notNull(),
    repo: text('repo').notNull(),
    defaultBranch: text('default_branch').notNull().default('main'),
    landMode: text('land_mode').notNull().default('on_ready'),
    requiredChecks: jsonb('required_checks').$type<string[]>().notNull().default([]),
    limitsJson: jsonb('limits_json').$type<ProjectLimitsDTO>().notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_projects_owner').on(table.ownerId),
    // At most one default project per owner, so concurrent first page loads cannot create two.
    uniqueIndex('uq_projects_owner_default').on(table.ownerId).where(sql`${table.isDefault}`),
  ],
);

/**
 * The highest task number ever issued per owner. Codes name branches and pull requests, so a
 * deleted task's code is never issued again.
 */
export const taskCounters = pgTable('task_counters', {
  ownerId: text('owner_id').primaryKey(),
  lastNumber: integer('last_number').notNull().default(0),
});

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    columnId: text('column_id').notNull().default('backlog'),
    priority: text('priority').notNull().default('medium'),
    assigneeId: text('assignee_id').notNull().default('none'),
    liveStatus: text('live_status').notNull().default(''),
    deliverable: text('deliverable').notNull().default(''),
    chiefNotes: text('chief_notes').notNull().default(''),
    revisionCount: integer('revision_count').notNull().default(0),
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    // Git workspace and landing state. See docs/design/shared-project-workspaces.md.
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    /** A task this one builds on: it branches from that task's branch until that task lands. */
    dependsOnTaskId: text('depends_on_task_id'),
    /** The plan card this task is a step of. */
    parentTaskId: text('parent_task_id'),
    branch: text('branch'),
    prNumber: integer('pr_number'),
    baseSha: text('base_sha'),
    branchSha: text('branch_sha'),
    wipSha: text('wip_sha'),
    /** When the running attempt last saved its work to its checkpoint ref. */
    savedAt: timestamp('saved_at', { withTimezone: true }),
    activeAttempt: text('active_attempt'),
    landState: text('land_state').notNull().default('open'),
    touchedPaths: jsonb('touched_paths').$type<string[]>().notNull().default([]),
    changeSummary: text('change_summary').notNull().default(''),
    mergeCommitSha: text('merge_commit_sha'),
    checkSummary: jsonb('check_summary').$type<TaskCheckSummaryDTO | null>(),
    seenCommentIds: jsonb('seen_comment_ids').$type<number[]>().notNull().default([]),
    needsPersonReason: text('needs_person_reason').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_tasks_project').on(table.projectId),
    index('idx_tasks_owner_order').on(table.ownerId, table.sortOrder),
    index('idx_tasks_owner_updated').on(table.ownerId, table.updatedAt),
  ],
);

export const taskLogs = pgTable(
  'task_logs',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').notNull(),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_task_logs_owner_task').on(table.ownerId, table.taskId, table.createdAt)],
);

export const chiefMessages = pgTable(
  'chief_messages',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sender: text('sender').notNull(),
    content: text('content').notNull(),
    actionsJson: jsonb('actions_json')
      .$type<Array<{ label: string; kind: string; taskCode?: string }>>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_chief_messages_owner').on(table.ownerId, table.createdAt)],
);

export const libfxCheckpoints = pgTable(
  'libfx_checkpoints',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scopeId: text('scope_id').notNull(),
    payload: bytea('payload').notNull(),
    version: integer('version').notNull().default(1),
    model: text('model').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.scopeId] })],
);

export const mcpConnectors = pgTable(
  'mcp_connectors',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connectorId: text('connector_id').notNull(),
    configJson: jsonb('config_json').$type<McpConnectorDTO>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.connectorId] })],
);

export const serverVault = pgTable(
  'server_vault',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connectorId: text('connector_id').notNull(),
    version: integer('version').notNull().default(1),
    iv: text('iv').notNull(),
    tag: text('tag').notNull(),
    ciphertext: text('ciphertext').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.connectorId] })],
);

export const schema = {
  users,
  sessions,
  workspaceSettings,
  agentOverrides,
  projects,
  tasks,
  taskLogs,
  chiefMessages,
  libfxCheckpoints,
  mcpConnectors,
  serverVault,
};
