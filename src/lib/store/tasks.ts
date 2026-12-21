import {
  collection,
  deleteDoc,
  doc,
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
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  VALIDATION_LIMITS,
  type ActorId,
  type AssigneeId,
  type ColumnId,
  type LogKind,
  type PriorityLevel,
} from '../../shared/types';
import { deleteCheckpoint } from './checkpoints';
import {
  clamp,
  clampOrder,
  clampRevisionCount,
  makeId,
  sanitizeCode,
  type StoredTaskLog,
} from './common';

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
  const safeStatus = clamp(
    (input.liveStatus ?? 'Waiting in backlog').trim(),
    VALIDATION_LIMITS.liveStatusMax,
  );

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
    if (typeof patch.revisionCount === 'number') {
      payload.revisionCount = clampRevisionCount(patch.revisionCount);
    }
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
