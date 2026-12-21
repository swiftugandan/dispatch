import {
  collection,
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
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { VALIDATION_LIMITS } from '../../shared/types';
import { clamp, makeId } from './common';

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
