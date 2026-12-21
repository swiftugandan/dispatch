import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, googleProvider, testConnection } from '../lib/firebase';
import {
  appendTaskLog,
  createTaskDoc,
  deleteAgentOverride,
  deleteMcpConnector,
  deleteTaskDoc,
  ensureUserProfile,
  moveTaskColumn,
  saveAgentOverride,
  saveMcpConnector,
  saveWorkspaceSettings,
  seedSampleBoard,
  toggleMcpConnectorEnabled,
  updateMcpConnectorScope,
  updateProfileDisplayName,
  updateTaskDetails,
  type StoredAgentOverride,
  type StoredMcpConnector,
  type StoredMessage,
  type StoredProfile,
  type StoredSettings,
  type StoredTask,
} from '../lib/store';
import { toBoardTaskDTO, toMcpConnectorDTO } from '../lib/workspaceHelpers';
import { generateNextTaskCode } from '../shared/format';
import {
  ACTOR_ROSTER,
  ALLOWED_MODELS,
  COLUMN_LABELS,
  DEFAULT_WORKSPACE_SETTINGS,
  MCP_VALIDATION_LIMITS,
  type ActorId,
  type AgentModelOverride,
  type AgentOverrideDTO,
  type ColumnId,
  type McpAgentScopeMode,
  type McpConnectorDTO,
  type ModelId,
  type PriorityLevel,
  type WorkspaceSettingsDTO,
} from '../shared/types';
import { useToast } from './ToastContext';

interface WorkspaceDataContextValue {
  authReady: boolean;
  user: User | null;
  uid: string | null;
  profile: StoredProfile | null;
  authError: string | null;
  signingIn: boolean;
  tasks: StoredTask[];
  messages: StoredMessage[];
  workspaceSettings: WorkspaceSettingsDTO;
  agentOverrides: Partial<Record<ActorId, AgentOverrideDTO>>;
  mcpConnectors: StoredMcpConnector[];
  mcpConnectorDTOs: McpConnectorDTO[];
  loadingBoard: boolean;
  seeding: boolean;
  taskLogRefreshMap: Record<string, number>;
  tasksRef: MutableRefObject<StoredTask[]>;
  settingsRef: MutableRefObject<WorkspaceSettingsDTO>;
  agentOverridesRef: MutableRefObject<Partial<Record<ActorId, AgentOverrideDTO>>>;
  mcpConnectorsRef: MutableRefObject<McpConnectorDTO[]>;
  bumpTaskLogRefresh: (taskId: string) => void;
  signInWithGoogle: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  getIdToken: () => Promise<string>;
  addBacklogTask: (data: {
    title: string;
    description: string;
    priority: PriorityLevel;
  }) => Promise<void>;
  loadSampleBoard: () => Promise<void>;
  moveTask: (taskId: string, targetColumn: ColumnId) => Promise<void>;
  updateTask: (
    taskId: string,
    updates: { title: string; description: string; priority: PriorityLevel },
  ) => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  clearDoneTasks: () => Promise<void>;
  saveSettings: (nextDisplayName: string, nextSettings: WorkspaceSettingsDTO) => Promise<void>;
  saveOverride: (override: AgentOverrideDTO) => Promise<void>;
  resetOverride: (actorId: ActorId) => Promise<void>;
  saveConnector: (connector: McpConnectorDTO) => Promise<void>;
  toggleConnectorEnabled: (connectorId: string, enabled: boolean) => Promise<void>;
  updateConnectorScope: (
    connectorId: string,
    agentScopeMode: McpAgentScopeMode,
    scopedActors: ActorId[],
  ) => Promise<void>;
  removeConnector: (connectorId: string) => Promise<void>;
  seedBoard: () => Promise<void>;
  exportWorkspace: () => void;
}

const WorkspaceDataContext = createContext<WorkspaceDataContextValue | null>(null);

export function WorkspaceDataProvider({ children }: { children: ReactNode }) {
  const { pushToast } = useToast();

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<StoredProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettingsDTO>(
    DEFAULT_WORKSPACE_SETTINGS,
  );
  const [agentOverrides, setAgentOverrides] = useState<Partial<Record<ActorId, AgentOverrideDTO>>>({});
  const [mcpConnectors, setMcpConnectors] = useState<StoredMcpConnector[]>([]);
  const [tasks, setTasks] = useState<StoredTask[]>([]);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [loadingBoard, setLoadingBoard] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [taskLogRefreshMap, setTaskLogRefreshMap] = useState<Record<string, number>>({});

  const tasksRef = useRef<StoredTask[]>([]);
  const settingsRef = useRef<WorkspaceSettingsDTO>(DEFAULT_WORKSPACE_SETTINGS);
  const agentOverridesRef = useRef<Partial<Record<ActorId, AgentOverrideDTO>>>({});
  const mcpConnectorsRef = useRef<McpConnectorDTO[]>([]);

  const mcpConnectorDTOs = useMemo(
    () => mcpConnectors.map(toMcpConnectorDTO),
    [mcpConnectors],
  );

  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  useEffect(() => {
    settingsRef.current = workspaceSettings;
  }, [workspaceSettings]);

  useEffect(() => {
    agentOverridesRef.current = agentOverrides;
  }, [agentOverrides]);

  useEffect(() => {
    mcpConnectorsRef.current = mcpConnectorDTOs;
  }, [mcpConnectorDTOs]);

  const bumpTaskLogRefresh = useCallback((taskId: string) => {
    setTaskLogRefreshMap((prev) => ({
      ...prev,
      [taskId]: (prev[taskId] ?? 0) + 1,
    }));
  }, []);

  // Boot connection check + Firebase Auth listener
  useEffect(() => {
    void testConnection();
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setProfile(null);
        setWorkspaceSettings(DEFAULT_WORKSPACE_SETTINGS);
        setAgentOverrides({});
        setMcpConnectors([]);
        setTasks([]);
        setMessages([]);
        setLoadingBoard(false);
      }
    });
    return unsub;
  }, []);

  const uid = user?.uid ?? null;

  // Attach live owner-scoped Firestore subscriptions when authenticated
  useEffect(() => {
    if (!authReady || !uid || !user) return;
    let active = true;
    setLoadingBoard(true);

    ensureUserProfile(uid, user.displayName || 'Workspace Owner')
      .then((prof) => {
        if (active) setProfile(prof);
      })
      .catch((err) => console.error(err));

    const tasksPath = `users/${uid}/tasks`;
    const unsubTasks = onSnapshot(
      query(
        collection(db, 'users', uid, 'tasks'),
        where('ownerId', '==', uid),
        orderBy('order', 'asc'),
        limit(200),
      ),
      (snap) => {
        const rows: StoredTask[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<StoredTask, 'id'>),
        }));
        setTasks(rows);
        setLoadingBoard(false);
      },
      (error) => {
        console.error(`Firestore listener error (${tasksPath}):`, error);
        setLoadingBoard(false);
        pushToast('error', 'Could not sync board tasks. Check your connection.');
      },
    );

    const msgsPath = `users/${uid}/messages`;
    const unsubMsgs = onSnapshot(
      query(
        collection(db, 'users', uid, 'messages'),
        where('ownerId', '==', uid),
        orderBy('createdAt', 'desc'),
        limit(120),
      ),
      (snap) => {
        const rows: StoredMessage[] = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<StoredMessage, 'id'>),
          }))
          .reverse();
        setMessages(rows);
      },
      (error) => {
        console.error(`Firestore listener error (${msgsPath}):`, error);
        pushToast('error', 'Could not sync Chief of Staff messages.');
      },
    );

    const settingsPath = `users/${uid}/settings/config`;
    const unsubSettings = onSnapshot(
      doc(db, 'users', uid, 'settings', 'config'),
      (snap) => {
        if (!snap.exists()) {
          setWorkspaceSettings(DEFAULT_WORKSPACE_SETTINGS);
          return;
        }
        const raw = snap.data() as Partial<StoredSettings>;
        setWorkspaceSettings({
          autoReportEnabled: raw.autoReportEnabled !== false,
          autoDispatchEnabled: raw.autoDispatchEnabled !== false,
          maxAutoRevisions:
            typeof raw.maxAutoRevisions === 'number'
              ? Math.min(3, Math.max(0, Math.round(raw.maxAutoRevisions)))
              : 1,
          defaultPriority:
            raw.defaultPriority === 'low' ||
            raw.defaultPriority === 'medium' ||
            raw.defaultPriority === 'high'
              ? raw.defaultPriority
              : 'medium',
          disabledActors: Array.isArray(raw.disabledActors) ? raw.disabledActors : [],
          chiefCustomGuidance: typeof raw.chiefCustomGuidance === 'string' ? raw.chiefCustomGuidance : '',
          chiefModel:
            typeof raw.chiefModel === 'string' && ALLOWED_MODELS.includes(raw.chiefModel as ModelId)
              ? (raw.chiefModel as ModelId)
              : 'gemini-helium',
          workerModel:
            typeof raw.workerModel === 'string' && ALLOWED_MODELS.includes(raw.workerModel as ModelId)
              ? (raw.workerModel as ModelId)
              : 'gemini-helium',
        });
      },
      (error) => {
        console.error(`Firestore listener error (${settingsPath}):`, error);
        pushToast('error', 'Could not sync workspace settings.');
      },
    );

    const agentsPath = `users/${uid}/agents`;
    const unsubAgents = onSnapshot(
      query(collection(db, 'users', uid, 'agents'), where('ownerId', '==', uid), limit(10)),
      (snap) => {
        const next: Partial<Record<ActorId, AgentOverrideDTO>> = {};
        for (const d of snap.docs) {
          const raw = d.data() as Partial<StoredAgentOverride>;
          const actorId = raw.actorId;
          if (
            actorId !== 'elena' &&
            actorId !== 'sora' &&
            actorId !== 'marcus' &&
            actorId !== 'devon' &&
            actorId !== 'nadia'
          ) {
            continue;
          }
          const rawModel = raw.model;
          const safeModel: AgentModelOverride =
            rawModel === 'default' ||
            (typeof rawModel === 'string' && ALLOWED_MODELS.includes(rawModel as ModelId))
              ? (rawModel as AgentModelOverride)
              : 'default';
          next[actorId] = {
            actorId,
            role: typeof raw.role === 'string' && raw.role.trim() ? raw.role : ACTOR_ROSTER[actorId].role,
            specialty: typeof raw.specialty === 'string' ? raw.specialty : ACTOR_ROSTER[actorId].specialty,
            instructions: typeof raw.instructions === 'string' ? raw.instructions : '',
            model: safeModel,
          };
        }
        setAgentOverrides(next);
      },
      (error) => {
        console.error(`Firestore listener error (${agentsPath}):`, error);
        pushToast('error', 'Could not sync agent overrides.');
      },
    );

    const connectorsPath = `users/${uid}/mcpConnectors`;
    const unsubConnectors = onSnapshot(
      query(
        collection(db, 'users', uid, 'mcpConnectors'),
        where('ownerId', '==', uid),
        limit(MCP_VALIDATION_LIMITS.maxConnectorsPerUser),
      ),
      (snap) => {
        const rows: StoredMcpConnector[] = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<StoredMcpConnector, 'id'>),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        setMcpConnectors(rows);
      },
      (error) => {
        console.error(`Firestore listener error (${connectorsPath}):`, error);
        pushToast('error', 'Could not sync MCP connectors.');
      },
    );

    return () => {
      active = false;
      unsubTasks();
      unsubMsgs();
      unsubSettings();
      unsubAgents();
      unsubConnectors();
    };
  }, [authReady, uid, user, pushToast]);

  const signInWithGoogle = useCallback(async () => {
    if (user) return true;
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      return true;
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
      return false;
    } finally {
      setSigningIn(false);
    }
  }, [user]);

  const signOutUser = useCallback(async () => {
    await signOut(auth);
  }, []);

  const getIdToken = useCallback(async () => {
    if (!user) throw new Error('Not signed in.');
    return user.getIdToken();
  }, [user]);

  const addBacklogTask = useCallback(
    async (data: { title: string; description: string; priority: PriorityLevel }) => {
      if (!uid) return;
      await createTaskDoc(uid, {
        code: generateNextTaskCode(tasksRef.current),
        title: data.title,
        description: data.description,
        priority: data.priority,
        column: 'backlog',
        assigneeId: 'none',
        liveStatus: 'Waiting for Chief of Staff triage',
        order: tasksRef.current.length + 1,
      });
    },
    [uid],
  );

  const loadSampleBoard = useCallback(async () => {
    if (!uid || seeding) return;
    setSeeding(true);
    try {
      await seedSampleBoard(uid);
      setProfile((prev) => (prev ? { ...prev, seeded: true } : prev));
      pushToast('success', 'Loaded sample board.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not load sample board.');
    } finally {
      setSeeding(false);
    }
  }, [uid, seeding, pushToast]);

  const moveTask = useCallback(
    async (taskId: string, targetColumn: ColumnId) => {
      if (!uid) return;
      const existing = tasksRef.current.find((t) => t.id === taskId);
      if (!existing || existing.column === targetColumn) return;
      const targetOrder = tasksRef.current.filter((t) => t.column === targetColumn).length + 1;
      const nextStatus = `Moved to ${COLUMN_LABELS[targetColumn]}`;
      const prevTasks = tasksRef.current;

      setTasks((prev) =>
        prev.map((t) =>
          t.id === taskId
            ? { ...t, column: targetColumn, order: targetOrder, liveStatus: nextStatus }
            : t,
        ),
      );
      try {
        await moveTaskColumn(uid, taskId, targetColumn, nextStatus, targetOrder);
        await appendTaskLog(uid, taskId, {
          actorId: 'elena',
          kind: 'status',
          title: nextStatus,
          detail: `Card moved manually from ${COLUMN_LABELS[existing.column]}.`,
        }).catch(() => {});
        bumpTaskLogRefresh(taskId);
      } catch (err) {
        setTasks(prevTasks);
        pushToast('error', err instanceof Error ? err.message : 'Could not move card.');
      }
    },
    [uid, bumpTaskLogRefresh, pushToast],
  );

  const updateTask = useCallback(
    async (
      taskId: string,
      updates: { title: string; description: string; priority: PriorityLevel },
    ) => {
      if (!uid) return;
      try {
        await updateTaskDetails(uid, taskId, updates);
        bumpTaskLogRefresh(taskId);
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : 'Could not save card changes.');
        throw err;
      }
    },
    [uid, bumpTaskLogRefresh, pushToast],
  );

  const deleteTask = useCallback(
    async (taskId: string) => {
      if (!uid || !user) return;
      try {
        await deleteTaskDoc(uid, taskId);
        try {
          const token = await user.getIdToken();
          await fetch(`/api/workspace/${encodeURIComponent(taskId)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
        } catch {
          // best-effort sandbox cleanup
        }
        pushToast('success', 'Card deleted.');
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : 'Could not delete card.');
        throw err;
      }
    },
    [uid, user, pushToast],
  );

  const clearDoneTasks = useCallback(async () => {
    if (!uid || !user) return;
    const doneTasks = tasksRef.current.filter((t) => t.column === 'done');
    const token = await user.getIdToken();
    for (const doneTask of doneTasks) {
      await deleteTaskDoc(uid, doneTask.id);
      try {
        await fetch(`/api/workspace/${encodeURIComponent(doneTask.id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        // best-effort sandbox cleanup
      }
    }
  }, [uid, user]);

  const saveSettings = useCallback(
    async (nextDisplayName: string, nextSettings: WorkspaceSettingsDTO) => {
      if (!uid) return;
      await saveWorkspaceSettings(uid, nextSettings);
      if (nextDisplayName !== (profile?.displayName || '')) {
        await updateProfileDisplayName(uid, nextDisplayName);
        setProfile((prev) => (prev ? { ...prev, displayName: nextDisplayName } : prev));
      }
      setWorkspaceSettings(nextSettings);
    },
    [uid, profile?.displayName],
  );

  const saveOverride = useCallback(
    async (override: AgentOverrideDTO) => {
      if (!uid) return;
      await saveAgentOverride(uid, override);
      setAgentOverrides((prev) => ({ ...prev, [override.actorId]: override }));
    },
    [uid],
  );

  const resetOverride = useCallback(
    async (actorId: ActorId) => {
      if (!uid) return;
      await deleteAgentOverride(uid, actorId);
      setAgentOverrides((prev) => {
        const next = { ...prev };
        delete next[actorId];
        return next;
      });
    },
    [uid],
  );

  const saveConnector = useCallback(
    async (connector: McpConnectorDTO) => {
      if (!uid) return;
      await saveMcpConnector(uid, connector);
    },
    [uid],
  );

  const toggleConnectorEnabled = useCallback(
    async (connectorId: string, enabled: boolean) => {
      if (!uid) return;
      await toggleMcpConnectorEnabled(uid, connectorId, enabled);
    },
    [uid],
  );

  const updateConnectorScope = useCallback(
    async (connectorId: string, agentScopeMode: McpAgentScopeMode, scopedActors: ActorId[]) => {
      if (!uid) return;
      await updateMcpConnectorScope(uid, connectorId, agentScopeMode, scopedActors);
    },
    [uid],
  );

  const removeConnector = useCallback(
    async (connectorId: string) => {
      if (!uid) return;
      await deleteMcpConnector(uid, connectorId);
    },
    [uid],
  );

  const seedBoard = useCallback(async () => {
    if (!uid) return;
    await seedSampleBoard(uid);
  }, [uid]);

  const exportWorkspace = useCallback(() => {
    const payload = {
      exportedAt: new Date().toISOString(),
      workspace: profile?.displayName || user?.displayName || 'Dispatch',
      settings: settingsRef.current,
      agentOverrides: agentOverridesRef.current,
      mcpConnectors: mcpConnectorsRef.current,
      tasks: tasksRef.current.map(toBoardTaskDTO),
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        actions: m.actions,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dispatch-workspace-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    pushToast('success', 'Workspace exported.');
  }, [profile?.displayName, user?.displayName, messages, pushToast]);

  const value = useMemo<WorkspaceDataContextValue>(
    () => ({
      authReady,
      user,
      uid,
      profile,
      authError,
      signingIn,
      tasks,
      messages,
      workspaceSettings,
      agentOverrides,
      mcpConnectors,
      mcpConnectorDTOs,
      loadingBoard,
      seeding,
      taskLogRefreshMap,
      tasksRef,
      settingsRef,
      agentOverridesRef,
      mcpConnectorsRef,
      bumpTaskLogRefresh,
      signInWithGoogle,
      signOutUser,
      getIdToken,
      addBacklogTask,
      loadSampleBoard,
      moveTask,
      updateTask,
      deleteTask,
      clearDoneTasks,
      saveSettings,
      saveOverride,
      resetOverride,
      saveConnector,
      toggleConnectorEnabled,
      updateConnectorScope,
      removeConnector,
      seedBoard,
      exportWorkspace,
    }),
    [
      authReady,
      user,
      uid,
      profile,
      authError,
      signingIn,
      tasks,
      messages,
      workspaceSettings,
      agentOverrides,
      mcpConnectors,
      mcpConnectorDTOs,
      loadingBoard,
      seeding,
      taskLogRefreshMap,
      bumpTaskLogRefresh,
      signInWithGoogle,
      signOutUser,
      getIdToken,
      addBacklogTask,
      loadSampleBoard,
      moveTask,
      updateTask,
      deleteTask,
      clearDoneTasks,
      saveSettings,
      saveOverride,
      resetOverride,
      saveConnector,
      toggleConnectorEnabled,
      updateConnectorScope,
      removeConnector,
      seedBoard,
      exportWorkspace,
    ],
  );

  return <WorkspaceDataContext.Provider value={value}>{children}</WorkspaceDataContext.Provider>;
}

export function useWorkspaceData(): WorkspaceDataContextValue {
  const ctx = useContext(WorkspaceDataContext);
  if (!ctx) throw new Error('useWorkspaceData must be used within WorkspaceDataProvider');
  return ctx;
}
