import { buildApiClientError, parseJsonSafe } from './apiError';
import {
  DEFAULT_WORKSPACE_SETTINGS,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type ColumnId,
  type LogKind,
  type McpAgentScopeMode,
  type McpConnectorDTO,
  type PriorityLevel,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import {
  clamp,
  clampOrder,
  clampRevisionCount,
  sanitizeCode,
  sanitizeMcpSlug,
  toStoredTimestamp,
  type AuthMeResponse,
  type LocalUser,
  type StoredMcpConnector,
  type StoredMessage,
  type StoredTask,
  type StoredTaskLog,
} from './store/common';

export * from './store/common';

export interface BoardSnapshotResponse {
  tasks: StoredTask[];
  messages: StoredMessage[];
  settings: WorkspaceSettingsDTO;
  agentOverrides: Partial<Record<ActorId, AgentOverrideDTO>>;
  mcpConnectors: StoredMcpConnector[];
}

interface RawServerTask extends BoardTaskDTO {
  ownerId?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface RawServerMessage {
  id: string;
  sender: 'human' | 'elena';
  content: string;
  actions?: Array<{ label?: string } | string>;
  createdAt?: string;
}

interface RawServerTaskLog {
  id: string;
  taskId: string;
  actorId: ActorId;
  kind: LogKind;
  title: string;
  detail: string;
  createdAt?: string;
}

interface RawServerSnapshot {
  ok?: boolean;
  tasks?: RawServerTask[];
  messages?: RawServerMessage[];
  settings?: WorkspaceSettingsDTO;
  agentOverrides?: Partial<Record<ActorId, AgentOverrideDTO>>;
  mcpConnectors?: McpConnectorDTO[];
  error?: string;
  code?: string;
  details?: unknown;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = await parseJsonSafe<T & { error?: unknown; code?: unknown; details?: unknown }>(res);
  if (!res.ok) {
    throw buildApiClientError(res.status, data, `Request failed (${res.status})`);
  }
  return (data ?? {}) as T;
}

function hydrateTask(ownerId: string, raw: RawServerTask): StoredTask {
  return {
    id: raw.id,
    code: raw.code,
    title: raw.title,
    description: raw.description,
    column: raw.column,
    priority: raw.priority,
    assigneeId: raw.assigneeId,
    liveStatus: raw.liveStatus,
    deliverable: raw.deliverable,
    chiefNotes: raw.chiefNotes,
    revisionCount: raw.revisionCount ?? 0,
    order: raw.order ?? 0,
    ownerId: raw.ownerId || ownerId,
    createdAt: toStoredTimestamp(raw.createdAt),
    updatedAt: toStoredTimestamp(raw.updatedAt),
  };
}

function hydrateMessage(ownerId: string, raw: RawServerMessage): StoredMessage {
  const actions = Array.isArray(raw.actions)
    ? raw.actions
        .map((a) => (typeof a === 'string' ? a : typeof a?.label === 'string' ? a.label : ''))
        .filter(Boolean)
    : [];
  return {
    id: raw.id,
    ownerId,
    role: raw.sender === 'human' ? 'human' : 'chief',
    content: raw.content,
    actions,
    createdAt: toStoredTimestamp(raw.createdAt),
  };
}

function hydrateConnector(ownerId: string, raw: McpConnectorDTO): StoredMcpConnector {
  return {
    ...raw,
    ownerId,
    createdAt: null,
    updatedAt: null,
  };
}

function hydrateSnapshot(ownerId: string, raw: RawServerSnapshot): BoardSnapshotResponse {
  return {
    tasks: (raw.tasks ?? []).map((t) => hydrateTask(ownerId, t)),
    messages: (raw.messages ?? []).map((m) => hydrateMessage(ownerId, m)),
    settings: raw.settings ?? DEFAULT_WORKSPACE_SETTINGS,
    agentOverrides: raw.agentOverrides ?? {},
    mcpConnectors: (raw.mcpConnectors ?? [])
      .map((c) => hydrateConnector(ownerId, c))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// --- Local Auth API ---

export async function fetchAuthMe(): Promise<AuthMeResponse> {
  return apiJson<AuthMeResponse>('/api/auth/me', { method: 'GET' });
}

export async function registerLocalAccount(input: {
  email: string;
  displayName: string;
  password: string;
}): Promise<LocalUser> {
  const res = await apiJson<{ ok: boolean; user: LocalUser }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.user;
}

export async function loginLocalAccount(input: {
  email: string;
  password: string;
}): Promise<LocalUser> {
  const res = await apiJson<{ ok: boolean; user: LocalUser }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return res.user;
}

export async function logoutLocalAccount(): Promise<void> {
  await apiJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

// --- Board Snapshot & Seeding ---

export async function fetchBoardSnapshot(ownerId: string): Promise<BoardSnapshotResponse> {
  const raw = await apiJson<RawServerSnapshot>('/api/board', { method: 'GET' });
  return hydrateSnapshot(ownerId, raw);
}

export async function seedSampleBoard(ownerId: string): Promise<BoardSnapshotResponse> {
  const raw = await apiJson<RawServerSnapshot>('/api/board/seed', { method: 'POST' });
  return hydrateSnapshot(ownerId, raw);
}

// --- Tasks CRUD ---

export async function createTaskDoc(
  _ownerId: string,
  input: {
    code: string;
    title: string;
    description: string;
    priority: PriorityLevel;
    column: ColumnId;
    assigneeId: 'none' | 'sora' | 'marcus' | 'devon' | 'nadia';
    chiefNotes?: string;
    liveStatus?: string;
    order: number;
  },
): Promise<string> {
  const res = await apiJson<{ ok: boolean; task: RawServerTask }>('/api/tasks', {
    method: 'POST',
    body: JSON.stringify({
      code: sanitizeCode(input.code),
      title: clamp(input.title.trim(), 160),
      description: clamp(input.description.trim(), 4000),
      priority: input.priority,
      column: input.column,
      assigneeId: input.assigneeId,
      chiefNotes: clamp(input.chiefNotes ?? '', 2000),
      liveStatus: clamp(input.liveStatus ?? 'Queued in backlog', 240),
      deliverable: '',
      revisionCount: 0,
      order: clampOrder(input.order),
    }),
  });
  return res.task.id;
}

export async function moveTaskColumn(
  _ownerId: string,
  taskId: string,
  column: ColumnId,
  liveStatus: string,
  order: number,
): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      column,
      liveStatus: clamp(liveStatus, 240),
      order: clampOrder(order),
    }),
  });
}

export async function updateTaskAssignment(
  _ownerId: string,
  taskId: string,
  updates: {
    column: ColumnId;
    assigneeId: 'none' | 'sora' | 'marcus' | 'devon' | 'nadia';
    chiefNotes: string;
    liveStatus: string;
    revisionCount?: number;
  },
): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      column: updates.column,
      assigneeId: updates.assigneeId,
      chiefNotes: clamp(updates.chiefNotes, 2000),
      liveStatus: clamp(updates.liveStatus, 240),
      ...(typeof updates.revisionCount === 'number'
        ? { revisionCount: clampRevisionCount(updates.revisionCount) }
        : {}),
    }),
  });
}

export async function updateTaskProgress(
  _ownerId: string,
  taskId: string,
  updates: {
    column?: ColumnId;
    liveStatus?: string;
    deliverable?: string;
  },
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (updates.column) payload.column = updates.column;
  if (typeof updates.liveStatus === 'string') payload.liveStatus = clamp(updates.liveStatus, 240);
  if (typeof updates.deliverable === 'string') {
    payload.deliverable = clamp(updates.deliverable, 60000);
  }
  await apiJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function updateTaskDetails(
  _ownerId: string,
  taskId: string,
  updates: { title: string; description: string; priority: PriorityLevel },
): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      title: clamp(updates.title.trim(), 160),
      description: clamp(updates.description.trim(), 4000),
      priority: updates.priority,
    }),
  });
}

export async function deleteTaskDoc(_ownerId: string, taskId: string): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
  });
}

// --- Task Logs ---

export async function loadTaskLogs(ownerId: string, taskId: string): Promise<StoredTaskLog[]> {
  const res = await apiJson<{ ok: boolean; logs: RawServerTaskLog[] }>(
    `/api/tasks/${encodeURIComponent(taskId)}/logs`,
    { method: 'GET' },
  );
  return (res.logs ?? []).map((row) => ({
    id: row.id,
    ownerId,
    taskId: row.taskId,
    actorId: row.actorId,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    createdAt: toStoredTimestamp(row.createdAt),
  }));
}

export async function appendTaskLog(
  _ownerId: string,
  taskId: string,
  log: { actorId: ActorId; kind: LogKind; title: string; detail: string },
): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/tasks/${encodeURIComponent(taskId)}/logs`, {
    method: 'POST',
    body: JSON.stringify({
      actorId: log.actorId,
      kind: log.kind,
      title: clamp(log.title, 120),
      detail: clamp(log.detail, 2000),
    }),
  });
}

// --- Chief Chat ---

export async function saveChiefMessage(
  _ownerId: string,
  msg: { role: 'human' | 'chief'; content: string; actions?: string[] },
): Promise<void> {
  await apiJson<{ ok: boolean }>('/api/messages', {
    method: 'POST',
    body: JSON.stringify({
      sender: msg.role === 'human' ? 'human' : 'elena',
      content: clamp(msg.content, 16000),
      actions: (msg.actions ?? []).slice(0, 16).map((label) => ({
        label: clamp(label, 120),
        kind: 'action',
      })),
    }),
  });
}

export async function clearChiefConversation(_ownerId: string): Promise<void> {
  await apiJson<{ ok: boolean }>('/api/messages', { method: 'DELETE' });
}

// --- Workspace Settings & Agent Overrides ---

export async function saveWorkspaceSettings(
  _ownerId: string,
  settings: WorkspaceSettingsDTO,
): Promise<void> {
  await apiJson<{ ok: boolean }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  });
}

export async function saveAgentOverride(
  _ownerId: string,
  override: AgentOverrideDTO,
): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/agents/${encodeURIComponent(override.actorId)}`, {
    method: 'PUT',
    body: JSON.stringify({
      role: override.role,
      specialty: override.specialty,
      instructions: override.instructions,
      model: override.model,
    }),
  });
}

export async function deleteAgentOverride(_ownerId: string, actorId: ActorId): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/agents/${encodeURIComponent(actorId)}`, {
    method: 'DELETE',
  });
}

// --- MCP Connectors ---

export function makeMcpConnectorId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `mcp_${rand}`;
}

export async function saveMcpConnector(
  _ownerId: string,
  connector: McpConnectorDTO,
): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/mcp/connectors/${encodeURIComponent(connector.id)}`, {
    method: 'PUT',
    body: JSON.stringify({
      ...connector,
      slug: sanitizeMcpSlug(connector.slug || connector.name),
    }),
  });
}

export async function toggleMcpConnectorEnabled(
  ownerId: string,
  connector: McpConnectorDTO,
  enabled: boolean,
): Promise<void> {
  await saveMcpConnector(ownerId, { ...connector, enabled });
}

export async function updateMcpConnectorScope(
  ownerId: string,
  connector: McpConnectorDTO,
  agentScopeMode: McpAgentScopeMode,
  scopedActors: ActorId[],
): Promise<void> {
  await saveMcpConnector(ownerId, { ...connector, agentScopeMode, scopedActors });
}

export async function deleteMcpConnector(_ownerId: string, connectorId: string): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/mcp/connectors/${encodeURIComponent(connectorId)}`, {
    method: 'DELETE',
  });
}
