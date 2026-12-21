import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  ACTOR_ROSTER,
  ALLOWED_MODELS,
  MCP_VALIDATION_LIMITS,
  VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type AgentModelOverride,
  type AgentOverrideDTO,
  type AssigneeId,
  type BoardTaskDTO,
  type ColumnId,
  type LogKind,
  type McpConnectorDTO,
  type McpDiscoveredToolDTO,
  type ModelId,
  type PriorityLevel,
  type WorkerActorId,
  type WorkspaceSettingsDTO,
} from '../shared/types';

export interface StoredTask extends BoardTaskDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredTaskLog {
  id: string;
  ownerId: string;
  taskId: string;
  actorId: ActorId;
  kind: LogKind;
  title: string;
  detail: string;
  createdAt: Timestamp | null;
}

export interface StoredMessage {
  id: string;
  ownerId: string;
  role: 'human' | 'chief';
  content: string;
  actions: string[];
  createdAt: Timestamp | null;
}

export interface StoredProfile {
  ownerId: string;
  displayName: string;
  seeded: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredSettings extends WorkspaceSettingsDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredAgentOverride extends AgentOverrideDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredMcpConnector extends McpConnectorDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${rand}_${Date.now().toString(36)}`;
}

function clamp(text: string, max: number): string {
  return text.slice(0, max);
}

export function sanitizeCode(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  return cleaned || 'D-01';
}

function clampOrder(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1_000_000, Math.max(-1_000_000, val));
}

function clampRevisionCount(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(100, Math.max(0, Math.round(val)));
}

export async function ensureUserProfile(
  userId: string,
  displayName: string,
): Promise<StoredProfile> {
  const profilePath = `users/${userId}/profile/info`;
  const ref = doc(db, 'users', userId, 'profile', 'info');
  const safeName = clamp(displayName.trim() || 'Workspace Owner', VALIDATION_LIMITS.displayNameMax);
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        return snap.data() as StoredProfile;
      }
      tx.set(ref, {
        ownerId: userId,
        displayName: safeName,
        seeded: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return {
        ownerId: userId,
        displayName: safeName,
        seeded: false,
        createdAt: null,
        updatedAt: null,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
  }
}

export async function updateProfileDisplayName(
  userId: string,
  displayName: string,
): Promise<void> {
  const profilePath = `users/${userId}/profile/info`;
  const safeName = clamp(displayName.trim() || 'Workspace Owner', VALIDATION_LIMITS.displayNameMax);
  try {
    await updateDoc(doc(db, 'users', userId, 'profile', 'info'), {
      displayName: safeName,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, profilePath);
  }
}

export async function saveWorkspaceSettings(
  userId: string,
  settings: WorkspaceSettingsDTO,
): Promise<void> {
  const settingsPath = `users/${userId}/settings/config`;
  const ref = doc(db, 'users', userId, 'settings', 'config');
  const clampedRevisions = Math.min(3, Math.max(0, Math.round(settings.maxAutoRevisions)));
  const validPriority: PriorityLevel =
    settings.defaultPriority === 'low' ||
    settings.defaultPriority === 'medium' ||
    settings.defaultPriority === 'high'
      ? settings.defaultPriority
      : 'medium';
  const validDisabled = Array.from(
    new Set(settings.disabledActors.filter((id): id is WorkerActorId => WORKER_IDS.includes(id))),
  ).slice(0, 4);
  const safeGuidance = clamp(settings.chiefCustomGuidance.trim(), VALIDATION_LIMITS.chiefCustomGuidanceMax);
  const validChiefModel: ModelId = ALLOWED_MODELS.includes(settings.chiefModel)
    ? settings.chiefModel
    : 'gemini-helium';
  const validWorkerModel: ModelId = ALLOWED_MODELS.includes(settings.workerModel)
    ? settings.workerModel
    : 'gemini-helium';

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        tx.update(ref, {
          autoReportEnabled: Boolean(settings.autoReportEnabled),
          autoDispatchEnabled: Boolean(settings.autoDispatchEnabled),
          maxAutoRevisions: clampedRevisions,
          defaultPriority: validPriority,
          disabledActors: validDisabled,
          chiefCustomGuidance: safeGuidance,
          chiefModel: validChiefModel,
          workerModel: validWorkerModel,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ref, {
          ownerId: userId,
          autoReportEnabled: Boolean(settings.autoReportEnabled),
          autoDispatchEnabled: Boolean(settings.autoDispatchEnabled),
          maxAutoRevisions: clampedRevisions,
          defaultPriority: validPriority,
          disabledActors: validDisabled,
          chiefCustomGuidance: safeGuidance,
          chiefModel: validChiefModel,
          workerModel: validWorkerModel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, settingsPath);
  }
}

export async function saveAgentOverride(
  userId: string,
  override: AgentOverrideDTO,
): Promise<void> {
  const actorId = override.actorId;
  const path = `users/${userId}/agents/${actorId}`;
  const ref = doc(db, 'users', userId, 'agents', actorId);
  const safeRole = clamp(
    override.role.trim() || ACTOR_ROSTER[actorId].role,
    VALIDATION_LIMITS.agentRoleMax,
  );
  const safeSpecialty = clamp(override.specialty.trim(), VALIDATION_LIMITS.agentSpecialtyMax);
  const safeInstructions = clamp(
    override.instructions.trim(),
    VALIDATION_LIMITS.agentInstructionsMax,
  );
  const safeModel: AgentModelOverride =
    override.model === 'default' || ALLOWED_MODELS.includes(override.model)
      ? override.model
      : 'default';

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        tx.update(ref, {
          role: safeRole,
          specialty: safeSpecialty,
          instructions: safeInstructions,
          model: safeModel,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ref, {
          ownerId: userId,
          actorId,
          role: safeRole,
          specialty: safeSpecialty,
          instructions: safeInstructions,
          model: safeModel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteAgentOverride(
  userId: string,
  actorId: ActorId,
): Promise<void> {
  const path = `users/${userId}/agents/${actorId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'agents', actorId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

const ALL_ACTOR_ID_LIST: ActorId[] = ['elena', ...WORKER_IDS];

export function makeMcpConnectorId(): string {
  return makeId('mcp');
}

export function sanitizeMcpSlug(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MCP_VALIDATION_LIMITS.slugMax);
  return clean || 'connector';
}

function sanitizeMcpConnectorPayload(connector: McpConnectorDTO) {
  const safeName = clamp(connector.name.trim() || 'MCP Connector', MCP_VALIDATION_LIMITS.nameMax);
  const safeSlug = sanitizeMcpSlug(connector.slug || connector.name);
  const rawUrl = clamp(connector.url.trim(), MCP_VALIDATION_LIMITS.urlMax);
  const safeUrl = rawUrl.startsWith('https://') ? rawUrl : `https://${rawUrl.replace(/^https?:\/\//i, '')}`;
  const safeAuthType =
    connector.authType === 'bearer' ||
    connector.authType === 'headers' ||
    connector.authType === 'oauth'
      ? connector.authType
      : 'none';
  const safeScopeMode = connector.agentScopeMode === 'selected' ? 'selected' : 'all';
  const safeActors = Array.from(
    new Set(connector.scopedActors.filter((id): id is ActorId => ALL_ACTOR_ID_LIST.includes(id))),
  ).slice(0, 5);
  const safeWritePolicy =
    connector.writePolicy === 'block' || connector.writePolicy === 'allow'
      ? connector.writePolicy
      : 'confirm';
  const safeAllowedTools = Array.from(
    new Set(
      connector.allowedTools
        .map((t) => clamp(t.trim(), MCP_VALIDATION_LIMITS.toolNameMax))
        .filter(Boolean),
    ),
  ).slice(0, MCP_VALIDATION_LIMITS.maxAllowedTools);

  const safePinnedHashes: Record<string, string> = {};
  for (const [k, v] of Object.entries(connector.pinnedHashes ?? {}).slice(
    0,
    MCP_VALIDATION_LIMITS.maxAllowedTools,
  )) {
    const cleanKey = clamp(k.trim(), MCP_VALIDATION_LIMITS.toolNameMax);
    if (cleanKey && typeof v === 'string' && v.length <= 64) {
      safePinnedHashes[cleanKey] = v.toLowerCase();
    }
  }

  const safeDiscovered: McpDiscoveredToolDTO[] = (connector.discoveredTools ?? [])
    .slice(0, MCP_VALIDATION_LIMITS.maxDiscoveredTools)
    .map((t) => ({
      name: clamp(t.name.trim() || 'tool', MCP_VALIDATION_LIMITS.toolNameMax),
      description: clamp(t.description ?? '', MCP_VALIDATION_LIMITS.toolDescriptionMax),
      riskClass:
        t.riskClass === 'read' || t.riskClass === 'destructive' ? t.riskClass : 'write',
      schemaHash: clamp(t.schemaHash ?? '', 64),
      readOnlyHint: Boolean(t.readOnlyHint),
      destructiveHint: Boolean(t.destructiveHint),
    }));

  const safeRegMode =
    connector.oauthRegistrationMode === 'cimd' ||
    connector.oauthRegistrationMode === 'dcr' ||
    connector.oauthRegistrationMode === 'manual'
      ? connector.oauthRegistrationMode
      : 'none';

  const safeHeaderNames = Array.from(
    new Set(
      (connector.headerNames ?? [])
        .map((h) => clamp(h.trim(), MCP_VALIDATION_LIMITS.headerNameMax))
        .filter(Boolean),
    ),
  ).slice(0, MCP_VALIDATION_LIMITS.maxHeaderNames);

  return {
    name: safeName,
    slug: safeSlug,
    url: safeUrl,
    authType: safeAuthType,
    enabled: Boolean(connector.enabled),
    agentScopeMode: safeScopeMode,
    scopedActors: safeActors,
    writePolicy: safeWritePolicy,
    allowedTools: safeAllowedTools,
    pinnedHashes: safePinnedHashes,
    discoveredTools: safeDiscovered,
    oauthClientId: clamp((connector.oauthClientId ?? '').trim(), MCP_VALIDATION_LIMITS.clientIdMax),
    oauthScope: clamp((connector.oauthScope ?? '').trim(), MCP_VALIDATION_LIMITS.scopeMax),
    oauthRegistrationMode: safeRegMode,
    headerNames: safeHeaderNames,
    negotiatedProtocolVersion: clamp((connector.negotiatedProtocolVersion ?? '').trim(), 32),
    serverName: clamp((connector.serverName ?? '').trim(), 120),
    serverVersion: clamp((connector.serverVersion ?? '').trim(), 64),
    lastDiscoveredAt: clamp((connector.lastDiscoveredAt ?? '').trim(), 64),
  };
}

export async function saveMcpConnector(
  userId: string,
  connector: McpConnectorDTO,
): Promise<void> {
  const safeId = connector.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128) || makeMcpConnectorId();
  const docPath = `users/${userId}/mcpConnectors/${safeId}`;
  const ref = doc(db, 'users', userId, 'mcpConnectors', safeId);
  const payload = sanitizeMcpConnectorPayload(connector);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        tx.update(ref, {
          ...payload,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ref, {
          ownerId: userId,
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function toggleMcpConnectorEnabled(
  userId: string,
  connectorId: string,
  enabled: boolean,
): Promise<void> {
  const docPath = `users/${userId}/mcpConnectors/${connectorId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'mcpConnectors', connectorId), {
      enabled: Boolean(enabled),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function updateMcpConnectorScope(
  userId: string,
  connectorId: string,
  agentScopeMode: 'all' | 'selected',
  scopedActors: ActorId[],
): Promise<void> {
  const docPath = `users/${userId}/mcpConnectors/${connectorId}`;
  const safeActors = Array.from(
    new Set(scopedActors.filter((id): id is ActorId => ALL_ACTOR_ID_LIST.includes(id))),
  ).slice(0, 5);
  try {
    await updateDoc(doc(db, 'users', userId, 'mcpConnectors', connectorId), {
      agentScopeMode: agentScopeMode === 'selected' ? 'selected' : 'all',
      scopedActors: safeActors,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteMcpConnector(
  userId: string,
  connectorId: string,
): Promise<void> {
  const docPath = `users/${userId}/mcpConnectors/${connectorId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'mcpConnectors', connectorId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export async function createTaskDoc(
  userId: string,
  input: {
    code: string;
    title: string;
    description: string;
    priority: PriorityLevel;
    column?: ColumnId;
    assigneeId?: AssigneeId;
    chiefNotes?: string;
    liveStatus?: string;
    order?: number;
  },
): Promise<string> {
  const id = makeId('task');
  const path = `users/${userId}/tasks/${id}`;
  const safeTitle = clamp(input.title.trim() || 'Untitled task', VALIDATION_LIMITS.titleMax);
  const safeDesc = clamp(input.description.trim(), VALIDATION_LIMITS.descriptionMax);
  const safeNotes = clamp((input.chiefNotes ?? '').trim(), VALIDATION_LIMITS.chiefNotesMax);
  const safeStatus = clamp((input.liveStatus ?? 'Waiting in backlog').trim(), VALIDATION_LIMITS.liveStatusMax);

  try {
    await setDoc(doc(db, 'users', userId, 'tasks', id), {
      ownerId: userId,
      code: sanitizeCode(input.code),
      title: safeTitle,
      description: safeDesc,
      column: input.column ?? 'backlog',
      priority: input.priority,
      assigneeId: input.assigneeId ?? 'none',
      liveStatus: safeStatus,
      deliverable: '',
      chiefNotes: safeNotes,
      revisionCount: 0,
      order: clampOrder(typeof input.order === 'number' ? input.order : Date.now() / 1000000),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateTaskAssignment(
  userId: string,
  taskId: string,
  patch: {
    column: ColumnId;
    assigneeId: AssigneeId;
    chiefNotes: string;
    liveStatus: string;
    revisionCount?: number;
    order?: number;
  },
): Promise<void> {
  const path = `users/${userId}/tasks/${taskId}`;
  try {
    const payload: Record<string, unknown> = {
      column: patch.column,
      assigneeId: patch.assigneeId,
      chiefNotes: clamp(patch.chiefNotes, VALIDATION_LIMITS.chiefNotesMax),
      liveStatus: clamp(patch.liveStatus, VALIDATION_LIMITS.liveStatusMax),
      updatedAt: serverTimestamp(),
    };
    if (typeof patch.revisionCount === 'number') payload.revisionCount = clampRevisionCount(patch.revisionCount);
    if (typeof patch.order === 'number') payload.order = clampOrder(patch.order);
    await updateDoc(doc(db, 'users', userId, 'tasks', taskId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateTaskDetails(
  userId: string,
  taskId: string,
  patch: {
    title: string;
    description: string;
    priority: PriorityLevel;
  },
): Promise<void> {
  const path = `users/${userId}/tasks/${taskId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'tasks', taskId), {
      title: clamp(patch.title.trim() || 'Untitled task', VALIDATION_LIMITS.titleMax),
      description: clamp(patch.description.trim(), VALIDATION_LIMITS.descriptionMax),
      priority: patch.priority,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateTaskProgress(
  userId: string,
  taskId: string,
  patch: {
    column?: ColumnId;
    liveStatus?: string;
    deliverable?: string;
  },
): Promise<void> {
  const path = `users/${userId}/tasks/${taskId}`;
  try {
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (patch.column !== undefined) payload.column = patch.column;
    if (patch.liveStatus !== undefined) {
      payload.liveStatus = clamp(patch.liveStatus, VALIDATION_LIMITS.liveStatusMax);
    }
    if (patch.deliverable !== undefined) {
      payload.deliverable = clamp(patch.deliverable, VALIDATION_LIMITS.deliverableMax);
    }
    await updateDoc(doc(db, 'users', userId, 'tasks', taskId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function moveTaskColumn(
  userId: string,
  taskId: string,
  column: ColumnId,
  liveStatus: string,
  order: number,
): Promise<void> {
  const path = `users/${userId}/tasks/${taskId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'tasks', taskId), {
      column,
      liveStatus: clamp(liveStatus, VALIDATION_LIMITS.liveStatusMax),
      order: clampOrder(order),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteTaskDoc(userId: string, taskId: string): Promise<void> {
  const path = `users/${userId}/tasks/${taskId}`;
  try {
    // Cascade-delete task logs in bounded batches before deleting the task doc.
    while (true) {
      const logsQ = query(
        collection(db, 'users', userId, 'tasks', taskId, 'logs'),
        where('ownerId', '==', userId),
        limit(100),
      );
      const logsSnap = await getDocs(logsQ);
      if (logsSnap.empty) break;
      const batch = writeBatch(db);
      logsSnap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (logsSnap.size < 100) break;
    }
    await deleteCheckpoint(userId, `worker_${taskId}`).catch((cpErr) => {
      console.warn(`Could not delete checkpoint for task ${taskId}:`, cpErr);
    });
    await deleteDoc(doc(db, 'users', userId, 'tasks', taskId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function appendTaskLog(
  userId: string,
  taskId: string,
  entry: {
    actorId: ActorId;
    kind: LogKind;
    title: string;
    detail: string;
  },
): Promise<void> {
  const logId = makeId('log');
  const path = `users/${userId}/tasks/${taskId}/logs/${logId}`;
  try {
    await setDoc(doc(db, 'users', userId, 'tasks', taskId, 'logs', logId), {
      ownerId: userId,
      taskId,
      actorId: entry.actorId,
      kind: entry.kind,
      title: clamp(entry.title.trim() || 'Activity', VALIDATION_LIMITS.logTitleMax),
      detail: clamp(entry.detail, VALIDATION_LIMITS.logDetailMax),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadTaskLogs(userId: string, taskId: string): Promise<StoredTaskLog[]> {
  const path = `users/${userId}/tasks/${taskId}/logs`;
  try {
    // Query newest-first so recent activity is never hidden by the limit, then reverse chronologically.
    const q = query(
      collection(db, 'users', userId, 'tasks', taskId, 'logs'),
      where('ownerId', '==', userId),
      orderBy('createdAt', 'desc'),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({
        id: d.id,
        ...(d.data() as Omit<StoredTaskLog, 'id'>),
      }))
      .reverse();
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveChiefMessage(
  userId: string,
  msg: {
    role: 'human' | 'chief';
    content: string;
    actions?: string[];
  },
): Promise<string> {
  const id = makeId('msg');
  const path = `users/${userId}/messages/${id}`;
  const safeContent = clamp(msg.content.trim() || ' ', VALIDATION_LIMITS.messageContentMax);
  const safeActions = (msg.actions ?? [])
    .slice(0, VALIDATION_LIMITS.messageActionsMax)
    .map((a) => clamp(String(a), 200));

  try {
    await setDoc(doc(db, 'users', userId, 'messages', id), {
      ownerId: userId,
      role: msg.role,
      content: safeContent,
      actions: safeActions,
      createdAt: serverTimestamp(),
    });
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function clearChiefConversation(userId: string): Promise<void> {
  const path = `users/${userId}/messages`;
  try {
    while (true) {
      const q = query(
        collection(db, 'users', userId, 'messages'),
        where('ownerId', '==', userId),
        limit(100),
      );
      const snap = await getDocs(q);
      if (snap.empty) break;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (snap.size < 100) break;
    }
    await deleteCheckpoint(userId, 'chief');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveChunkedCheckpoint(
  userId: string,
  sessionKey: string,
  base64: string,
  byteLength: number,
  model: string,
): Promise<void> {
  const safeKey = sessionKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const metaPath = `users/${userId}/checkpoints/${safeKey}`;
  const metaRef = doc(db, 'users', userId, 'checkpoints', safeKey);
  const chunkSize = VALIDATION_LIMITS.checkpointChunkMaxChars;
  const maxChunks = VALIDATION_LIMITS.checkpointMaxChunks;
  if (byteLength <= 0 || byteLength > VALIDATION_LIMITS.checkpointMaxBytes) {
    console.warn(`Checkpoint ${safeKey} exceeds max byte limit (${byteLength}); skipping save.`);
    return;
  }
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += chunkSize) {
    chunks.push(base64.slice(i, i + chunkSize));
  }
  if (chunks.length > maxChunks) {
    console.warn(`Checkpoint ${safeKey} exceeds max chunk count (${chunks.length}); skipping save.`);
    return;
  }

  const version = makeId('cp');
  try {
    const existingMeta = await getDoc(metaRef);
    const existingChunksSnap = await getDocs(
      query(
        collection(db, 'users', userId, 'checkpoints', safeKey, 'chunks'),
        where('ownerId', '==', userId),
        limit(maxChunks + 6),
      ),
    ).catch(() => null);

    // Ensure parent meta doc exists so security rules exists() check passes when creating child chunks.
    // Keep prior totalChunks/version intact until child chunks commit cleanly.
    if (!existingMeta.exists()) {
      await setDoc(metaRef, {
        ownerId: userId,
        sessionKey: safeKey,
        totalChunks: 0,
        byteLength: 0,
        model: clamp(model, 100),
        version,
        updatedAt: serverTimestamp(),
      });
    }

    const batch = writeBatch(db);
    chunks.forEach((data, index) => {
      const chunkRef = doc(db, 'users', userId, 'checkpoints', safeKey, 'chunks', `chunk_${index}`);
      batch.set(chunkRef, {
        ownerId: userId,
        sessionKey: safeKey,
        index,
        version,
        data,
      });
    });
    if (existingChunksSnap) {
      existingChunksSnap.docs.forEach((d) => {
        const idx = Number(d.data()?.index ?? -1);
        if (idx >= chunks.length) {
          batch.delete(d.ref);
        }
      });
    }
    await batch.commit();

    // Publish the committed generation atomically in metadata.
    await updateDoc(metaRef, {
      totalChunks: chunks.length,
      byteLength,
      model: clamp(model, 100),
      version,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, metaPath);
  }
}

export async function loadChunkedCheckpoint(
  userId: string,
  sessionKey: string,
  expectedModel?: string,
): Promise<string | null> {
  const safeKey = sessionKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const metaPath = `users/${userId}/checkpoints/${safeKey}`;
  const maxChunks = VALIDATION_LIMITS.checkpointMaxChunks;
  try {
    const metaSnap = await getDoc(doc(db, 'users', userId, 'checkpoints', safeKey));
    if (!metaSnap.exists()) return null;
    const metaData = metaSnap.data();
    const totalChunks = Number(metaData?.totalChunks ?? 0);
    if (totalChunks <= 0 || totalChunks > maxChunks) return null;
    if (expectedModel && typeof metaData?.model === 'string' && metaData.model !== expectedModel) {
      return null;
    }
    const metaVersion = typeof metaData?.version === 'string' ? metaData.version : null;

    const q = query(
      collection(db, 'users', userId, 'checkpoints', safeKey, 'chunks'),
      where('ownerId', '==', userId),
      orderBy('index', 'asc'),
      limit(maxChunks),
    );
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const validChunks = snap.docs
      .map((d) => {
        const raw = d.data();
        return {
          index: Number(raw?.index ?? -1),
          version: typeof raw?.version === 'string' ? raw.version : null,
          data: String(raw?.data ?? ''),
        };
      })
      .filter((c) => c.index >= 0 && c.index < totalChunks && (!metaVersion || c.version === metaVersion))
      .sort((a, b) => a.index - b.index);
    if (validChunks.length !== totalChunks) {
      console.warn(
        `Checkpoint ${safeKey} incomplete or mismatched version (expected ${totalChunks}, got ${validChunks.length}); ignoring.`,
      );
      return null;
    }
    return validChunks.map((c) => c.data).join('');
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, metaPath);
  }
}

export async function deleteCheckpoint(userId: string, sessionKey: string): Promise<void> {
  const safeKey = sessionKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const metaRef = doc(db, 'users', userId, 'checkpoints', safeKey);
  try {
    const metaSnap = await getDoc(metaRef);
    if (!metaSnap.exists()) return;
    const q = query(
      collection(db, 'users', userId, 'checkpoints', safeKey, 'chunks'),
      where('ownerId', '==', userId),
      limit(VALIDATION_LIMITS.checkpointMaxChunks + 6),
    );
    const snap = await getDocs(q);
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(metaRef);
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${userId}/checkpoints/${safeKey}`);
  }
}

export async function seedSampleBoard(userId: string): Promise<void> {
  const profileRef = doc(db, 'users', userId, 'profile', 'info');
  const starterTasks: Array<{
    code: string;
    title: string;
    description: string;
    priority: PriorityLevel;
  }> = [
    {
      code: 'D-01',
      title: 'Research onboarding friction in B2B workspaces',
      description:
        'Identify the top 4 reasons new teams drop off during their first 10 minutes inside a collaborative SaaS workspace and propose quick wins.',
      priority: 'high',
    },
    {
      code: 'D-02',
      title: 'Architect notification digest preferences',
      description:
        'Outline a clean data schema and delivery flow supporting instant alerts, hourly digests, and quiet hours without overloading users.',
      priority: 'medium',
    },
    {
      code: 'D-03',
      title: 'Draft launch announcement for mobile web',
      description:
        'Write a crisp, jargon-free product update email (under 180 words) highlighting faster load times and offline draft recovery.',
      priority: 'medium',
    },
    {
      code: 'D-04',
      title: 'Audit checkout error recovery copy',
      description:
        'Review common card-decline and network-timeout states and recommend reassuring, action-oriented microcopy.',
      priority: 'low',
    },
  ];

  try {
    await runTransaction(db, async (tx) => {
      const profileSnap = await tx.get(profileRef);
      if (profileSnap.exists() && profileSnap.data()?.seeded === true) {
        return;
      }
      starterTasks.forEach((task, idx) => {
        const id = makeId('task');
        const taskRef = doc(db, 'users', userId, 'tasks', id);
        tx.set(taskRef, {
          ownerId: userId,
          code: task.code,
          title: task.title,
          description: task.description,
          column: 'backlog',
          priority: task.priority,
          assigneeId: 'none',
          liveStatus: 'Waiting for Chief of Staff triage',
          deliverable: '',
          chiefNotes: '',
          revisionCount: 0,
          order: idx + 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      const msgRef = doc(db, 'users', userId, 'messages', makeId('msg'));
      tx.set(msgRef, {
        ownerId: userId,
        role: 'chief',
        content:
          'Four starter items are staged in Backlog. Tell me to triage the board and I will assign each card to Sora, Marcus, Devon, or Nadia — then watch them work live across the lanes.',
        actions: [],
        createdAt: serverTimestamp(),
      });

      if (profileSnap.exists()) {
        tx.update(profileRef, {
          seeded: true,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(profileRef, {
          ownerId: userId,
          displayName: 'Workspace Owner',
          seeded: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/tasks`);
  }
}
