import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { VALIDATION_LIMITS, type ActorId, type LogKind } from '../../shared/types';
import { deleteCheckpoint } from './checkpoints';
import { clamp, makeId, type StoredTaskLog } from './common';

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
