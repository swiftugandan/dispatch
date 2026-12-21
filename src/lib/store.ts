import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  VALIDATION_LIMITS,
  type ActorId,
  type AssigneeId,
  type BoardTaskDTO,
  type ColumnId,
  type LogKind,
  type PriorityLevel,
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

export async function ensureUserProfile(
  userId: string,
  displayName: string,
): Promise<StoredProfile> {
  const profilePath = `users/${userId}/profile/info`;
  const ref = doc(db, 'users', userId, 'profile', 'info');
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as StoredProfile;
    }
    const safeName = clamp(displayName.trim() || 'Workspace Owner', VALIDATION_LIMITS.displayNameMax);
    await setDoc(ref, {
      ownerId: userId,
      displayName: safeName,
      seeded: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const created = await getDoc(ref);
    return created.data() as StoredProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, profilePath);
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
      order: typeof input.order === 'number' ? input.order : Date.now() / 1000000,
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
    if (typeof patch.revisionCount === 'number') payload.revisionCount = patch.revisionCount;
    if (typeof patch.order === 'number') payload.order = patch.order;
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
      order,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteTaskDoc(userId: string, taskId: string): Promise<void> {
  const path = `users/${userId}/tasks/${taskId}`;
  try {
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
    const q = query(
      collection(db, 'users', userId, 'tasks', taskId, 'logs'),
      where('ownerId', '==', userId),
      orderBy('createdAt', 'asc'),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<StoredTaskLog, 'id'>),
    }));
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
    const q = query(
      collection(db, 'users', userId, 'messages'),
      where('ownerId', '==', userId),
      limit(100),
    );
    const snap = await getDocs(q);
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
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
  const chunkSize = VALIDATION_LIMITS.checkpointChunkMaxChars;
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += chunkSize) {
    chunks.push(base64.slice(i, i + chunkSize));
  }
  if (chunks.length > 20) {
    console.warn(`Checkpoint ${safeKey} exceeds max chunk count (${chunks.length}); skipping save.`);
    return;
  }

  try {
    // Write parent metadata first so security rules exists() check passes for child chunks
    await setDoc(doc(db, 'users', userId, 'checkpoints', safeKey), {
      ownerId: userId,
      sessionKey: safeKey,
      totalChunks: chunks.length,
      byteLength,
      model: clamp(model, 100),
      updatedAt: serverTimestamp(),
    });

    const batch = writeBatch(db);
    chunks.forEach((data, index) => {
      const chunkRef = doc(db, 'users', userId, 'checkpoints', safeKey, 'chunks', `chunk_${index}`);
      batch.set(chunkRef, {
        ownerId: userId,
        sessionKey: safeKey,
        index,
        data,
      });
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, metaPath);
  }
}

export async function loadChunkedCheckpoint(
  userId: string,
  sessionKey: string,
): Promise<string | null> {
  const safeKey = sessionKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const metaPath = `users/${userId}/checkpoints/${safeKey}`;
  try {
    const metaSnap = await getDoc(doc(db, 'users', userId, 'checkpoints', safeKey));
    if (!metaSnap.exists()) return null;
    const totalChunks = Number(metaSnap.data()?.totalChunks ?? 0);
    if (totalChunks <= 0) return null;

    const q = query(
      collection(db, 'users', userId, 'checkpoints', safeKey, 'chunks'),
      where('ownerId', '==', userId),
      orderBy('index', 'asc'),
      limit(20),
    );
    const snap = await getDocs(q);
    if (snap.empty) return null;
    return snap.docs.map((d) => String(d.data()?.data ?? '')).join('');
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
      limit(20),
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
    const profileSnap = await getDoc(profileRef);
    if (profileSnap.exists() && profileSnap.data()?.seeded === true) {
      return;
    }
    const batch = writeBatch(db);
    starterTasks.forEach((task, idx) => {
      const id = makeId('task');
      const taskRef = doc(db, 'users', userId, 'tasks', id);
      batch.set(taskRef, {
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
    batch.set(msgRef, {
      ownerId: userId,
      role: 'chief',
      content:
        'Four starter items are staged in Backlog. Tell me to triage the board and I will assign each card to Sora, Marcus, Devon, or Nadia — then watch them work live across the lanes.',
      actions: [],
      createdAt: serverTimestamp(),
    });

    batch.update(profileRef, {
      seeded: true,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/tasks`);
  }
}
