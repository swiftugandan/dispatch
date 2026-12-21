import { deleteDoc, doc, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  ACTOR_ROSTER,
  ALLOWED_MODELS,
  VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type AgentModelOverride,
  type AgentOverrideDTO,
  type ModelId,
  type PriorityLevel,
  type WorkerActorId,
  type WorkspaceSettingsDTO,
} from '../../shared/types';
import { clamp, type StoredProfile } from './common';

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
  const safeGuidance = clamp(
    settings.chiefCustomGuidance.trim(),
    VALIDATION_LIMITS.chiefCustomGuidanceMax,
  );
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

export async function deleteAgentOverride(userId: string, actorId: ActorId): Promise<void> {
  const path = `users/${userId}/agents/${actorId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'agents', actorId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
