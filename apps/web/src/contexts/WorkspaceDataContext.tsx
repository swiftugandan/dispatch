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
import {
  appendTaskLog,
  createTask,
  deleteAgentOverride,
  deleteMcpConnector,
  deleteTask as deleteTaskApi,
  clearDoneTasks as clearDoneTasksApi,
  fetchAuthMe,
  fetchBoardSnapshot,
  loginLocalAccount,
  logoutLocalAccount,
  moveTaskColumn,
  registerLocalAccount,
  saveAgentOverride,
  saveMcpConnector,
  saveWorkspaceSettings,
  seedSampleBoard,
  toggleMcpConnectorEnabled,
  updateMcpConnectorScope,
  updateTaskDetails,
  type LocalUser,
  type StoredMcpConnector,
  type StoredMessage,
  type StoredProfile,
  type StoredTask,
} from '../lib/store';
import { getRuntimeConfig } from '../lib/runtimeConfig';
import { toBoardTaskDTO, toMcpConnectorDTO } from '../lib/workspaceHelpers';
import { generateNextTaskCode } from '@dispatch/contracts';
import {
  COLUMN_LABELS,
  DEFAULT_WORKSPACE_SETTINGS,
  type ActorId,
  type AgentOverrideDTO,
  type ColumnId,
  type McpAgentScopeMode,
  type McpConnectorDTO,
  type PriorityLevel,
  type ProjectDTO,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';
import { useToast } from './ToastContext';

/** A change on the board, as the server announces it to every open tab. */
export interface BoardEvent {
  type: string;
  taskId?: string;
  actorId?: string;
  runId?: string;
}

export type BoardEventListener = (event: BoardEvent) => void;

interface WorkspaceDataContextValue {
  authReady: boolean;
  authMode: 'local_owner' | 'local_password';
  databaseReady: boolean;
  hasUsers: boolean;
  user: LocalUser | null;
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
  projects: ProjectDTO[];
  loadingBoard: boolean;
  seeding: boolean;
  taskLogRefreshMap: Record<string, number>;
  tasksRef: MutableRefObject<StoredTask[]>;
  settingsRef: MutableRefObject<WorkspaceSettingsDTO>;
  agentOverridesRef: MutableRefObject<Partial<Record<ActorId, AgentOverrideDTO>>>;
  mcpConnectorsRef: MutableRefObject<McpConnectorDTO[]>;
  bumpTaskLogRefresh: (taskId: string) => void;
  refreshBoard: () => Promise<void>;
  /** Board events as they arrive; `stream_open` follows each (re)connection. */
  subscribeBoardEvents: (listener: BoardEventListener) => () => void;
  refreshAuth: () => Promise<boolean>;
  loginLocal: (email: string, password: string) => Promise<boolean>;
  registerLocal: (email: string, displayName: string, password: string) => Promise<boolean>;
  signOutUser: () => Promise<void>;
  addBacklogTask: (data: {
    title: string;
    description: string;
    priority: PriorityLevel;
    projectId?: string;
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
  const runtimeCfg = getRuntimeConfig();

  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState<'local_owner' | 'local_password'>(runtimeCfg.authMode);
  const [databaseReady, setDatabaseReady] = useState(true);
  const [hasUsers, setHasUsers] = useState(true);
  const [user, setUser] = useState<LocalUser | null>(null);
  const [profile, setProfile] = useState<StoredProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettingsDTO>({
    ...DEFAULT_WORKSPACE_SETTINGS,
    chiefModel: runtimeCfg.defaultModel,
    workerModel: runtimeCfg.defaultModel,
  });
  const [agentOverrides, setAgentOverrides] = useState<Partial<Record<ActorId, AgentOverrideDTO>>>({});
  const [mcpConnectors, setMcpConnectors] = useState<StoredMcpConnector[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const boardListenersRef = useRef<Set<BoardEventListener>>(new Set());
  const subscribeBoardEvents = useCallback((listener: BoardEventListener) => {
    boardListenersRef.current.add(listener);
    return () => {
      boardListenersRef.current.delete(listener);
    };
  }, []);
  const emitBoardEvent = useCallback((event: BoardEvent) => {
    for (const listener of boardListenersRef.current) {
      try {
        listener(event);
      } catch (err) {
        console.error('Board event listener failed:', err);
      }
    }
  }, []);
  const [tasks, setTasks] = useState<StoredTask[]>([]);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [loadingBoard, setLoadingBoard] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [taskLogRefreshMap, setTaskLogRefreshMap] = useState<Record<string, number>>({});

  const tasksRef = useRef<StoredTask[]>([]);
  const settingsRef = useRef<WorkspaceSettingsDTO>(workspaceSettings);
  const agentOverridesRef = useRef<Partial<Record<ActorId, AgentOverrideDTO>>>({});
  const mcpConnectorsRef = useRef<McpConnectorDTO[]>([]);
  const refreshTimerRef = useRef<number | null>(null);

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

  const clearWorkspaceState = useCallback(() => {
    setProfile(null);
    setWorkspaceSettings({
      ...DEFAULT_WORKSPACE_SETTINGS,
      chiefModel: runtimeCfg.defaultModel,
      workerModel: runtimeCfg.defaultModel,
    });
    setAgentOverrides({});
    setMcpConnectors([]);
    setProjects([]);
    setTasks([]);
    setMessages([]);
    setLoadingBoard(false);
  }, [runtimeCfg.defaultModel]);

  const refreshAuth = useCallback(async (): Promise<boolean> => {
    try {
      const me = await fetchAuthMe();
      setAuthMode(me.authMode);
      setDatabaseReady(me.databaseReady);
      setHasUsers(me.hasUsers);
      setUser(me.user);
      if (me.user) {
        setProfile({
          ownerId: me.user.uid,
          displayName: me.user.displayName,
          seeded: false,
          createdAt: null,
          updatedAt: null,
        });
      } else {
        clearWorkspaceState();
      }
      setAuthReady(true);
      return Boolean(me.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not verify session.');
      setDatabaseReady(false);
      setUser(null);
      clearWorkspaceState();
      setAuthReady(true);
      return false;
    }
  }, [clearWorkspaceState]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const uid = user?.uid ?? null;

  const refreshBoard = useCallback(async () => {
    if (!uid) return;
    try {
      const snap = await fetchBoardSnapshot(uid);
      setTasks(snap.tasks);
      setMessages(snap.messages);
      setWorkspaceSettings(snap.settings);
      setAgentOverrides(snap.agentOverrides);
      setMcpConnectors(snap.mcpConnectors);
      setProjects(snap.projects);
      setProfile((prev) => ({
        ownerId: uid,
        displayName: prev?.displayName || user?.displayName || 'Workspace Owner',
        seeded: snap.tasks.length > 0 || Boolean(prev?.seeded),
        createdAt: prev?.createdAt ?? null,
        updatedAt: prev?.updatedAt ?? null,
      }));
      setLoadingBoard(false);
    } catch (err) {
      setLoadingBoard(false);
      console.error('Board snapshot fetch error:', err);
    }
  }, [uid, user?.displayName]);

  // Initial board load + real-time SSE subscription via Redis Pub/Sub
  useEffect(() => {
    if (!authReady || !uid) return;
    setLoadingBoard(true);
    void refreshBoard();

    let source: EventSource | null = null;
    try {
      source = new EventSource('/api/board/events', { withCredentials: true });
      source.onopen = () => emitBoardEvent({ type: 'stream_open' });
      source.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(ev.data) as {
            type?: string;
            event?: BoardEvent;
          };
          if (parsed.type === 'board_event') {
            if (parsed.event?.type) emitBoardEvent(parsed.event);
            const taskId = parsed.event?.taskId;
            if (parsed.event?.type === 'task_log_added' && taskId) {
              bumpTaskLogRefresh(taskId);
            }
            if (refreshTimerRef.current !== null) {
              window.clearTimeout(refreshTimerRef.current);
            }
            refreshTimerRef.current = window.setTimeout(() => {
              refreshTimerRef.current = null;
              void refreshBoard();
            }, 120);
          }
        } catch {
          // ignore malformed event
        }
      };
    } catch {
      // EventSource not available
    }

    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      source?.close();
    };
  }, [authReady, uid, refreshBoard, bumpTaskLogRefresh, emitBoardEvent]);

  const loginLocal = useCallback(async (email: string, password: string) => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const nextUser = await loginLocalAccount({ email, password });
      setUser(nextUser);
      setProfile({
        ownerId: nextUser.uid,
        displayName: nextUser.displayName,
        seeded: false,
        createdAt: null,
        updatedAt: null,
      });
      setHasUsers(true);
      setDatabaseReady(true);
      return true;
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
      return false;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const registerLocal = useCallback(
    async (email: string, displayName: string, password: string) => {
      setSigningIn(true);
      setAuthError(null);
      try {
        const nextUser = await registerLocalAccount({ email, displayName, password });
        setUser(nextUser);
        setProfile({
          ownerId: nextUser.uid,
          displayName: nextUser.displayName,
          seeded: false,
          createdAt: null,
          updatedAt: null,
        });
        setHasUsers(true);
        setDatabaseReady(true);
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Account registration failed.');
        return false;
      } finally {
        setSigningIn(false);
      }
    },
    [],
  );

  const signOutUser = useCallback(async () => {
    await logoutLocalAccount().catch(() => {});
    setUser(null);
    clearWorkspaceState();
  }, [clearWorkspaceState]);

  const addBacklogTask = useCallback(
    async (data: { title: string; description: string; priority: PriorityLevel; projectId?: string }) => {
      if (!uid) return;
      await createTask(uid, {
        projectId: data.projectId,
        code: generateNextTaskCode(tasksRef.current),
        title: data.title,
        description: data.description,
        priority: data.priority,
        column: 'backlog',
        assigneeId: 'none',
        liveStatus: 'Waiting for Chief of Staff triage',
        order: tasksRef.current.length + 1,
      });
      await refreshBoard();
    },
    [uid, refreshBoard],
  );

  const loadSampleBoard = useCallback(async () => {
    if (!uid || seeding) return;
    setSeeding(true);
    try {
      const snap = await seedSampleBoard(uid);
      setTasks(snap.tasks);
      setMessages(snap.messages);
      setProfile((prev) => (prev ? { ...prev, seeded: true } : prev));
      pushToast('success', 'Loaded starter board.');
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not load starter board.');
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
        await refreshBoard();
        bumpTaskLogRefresh(taskId);
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : 'Could not save card changes.');
        throw err;
      }
    },
    [uid, refreshBoard, bumpTaskLogRefresh, pushToast],
  );

  const deleteTask = useCallback(
    async (taskId: string) => {
      if (!uid) return;
      try {
        const { pending } = await deleteTaskApi(uid, taskId);
        if (pending) {
          pushToast('info', 'Closing its change on the code host. The card disappears when that is done.');
        } else {
          setTasks((prev) => prev.filter((t) => t.id !== taskId));
          pushToast('success', 'Card deleted.');
        }
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : 'Could not delete card.');
        throw err;
      }
    },
    [uid, pushToast],
  );

  const clearDoneTasks = useCallback(async () => {
    if (!uid) return;
    try {
      const { deleted, pending } = await clearDoneTasksApi();
      setTasks((prev) => (pending === 0 ? prev.filter((t) => t.column !== 'done') : prev));
      await refreshBoard();
      const cards = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`;
      pushToast(
        'success',
        pending > 0
          ? `Cleared ${cards(deleted)}. ${cards(pending)} with open changes will go once those are closed.`
          : `Cleared ${cards(deleted)} from Done.`,
      );
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'Could not clear the Done column.');
      throw err;
    }
  }, [uid, refreshBoard, pushToast]);

  const saveSettings = useCallback(
    async (nextDisplayName: string, nextSettings: WorkspaceSettingsDTO) => {
      if (!uid) return;
      await saveWorkspaceSettings(uid, nextSettings);
      setProfile((prev) => (prev ? { ...prev, displayName: nextDisplayName } : prev));
      setWorkspaceSettings(nextSettings);
    },
    [uid],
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
      await refreshBoard();
    },
    [uid, refreshBoard],
  );

  const toggleConnectorEnabled = useCallback(
    async (connectorId: string, enabled: boolean) => {
      if (!uid) return;
      const existing = mcpConnectorsRef.current.find((c) => c.id === connectorId);
      if (!existing) return;
      await toggleMcpConnectorEnabled(uid, existing, enabled);
      await refreshBoard();
    },
    [uid, refreshBoard],
  );

  const updateConnectorScope = useCallback(
    async (connectorId: string, agentScopeMode: McpAgentScopeMode, scopedActors: ActorId[]) => {
      if (!uid) return;
      const existing = mcpConnectorsRef.current.find((c) => c.id === connectorId);
      if (!existing) return;
      await updateMcpConnectorScope(uid, existing, agentScopeMode, scopedActors);
      await refreshBoard();
    },
    [uid, refreshBoard],
  );

  const removeConnector = useCallback(
    async (connectorId: string) => {
      if (!uid) return;
      await deleteMcpConnector(uid, connectorId);
      await refreshBoard();
    },
    [uid, refreshBoard],
  );

  const seedBoard = useCallback(async () => {
    if (!uid) return;
    const snap = await seedSampleBoard(uid);
    setTasks(snap.tasks);
    setMessages(snap.messages);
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
      authMode,
      databaseReady,
      hasUsers,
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
      projects,
      loadingBoard,
      seeding,
      taskLogRefreshMap,
      tasksRef,
      settingsRef,
      agentOverridesRef,
      mcpConnectorsRef,
      bumpTaskLogRefresh,
      refreshBoard,
      subscribeBoardEvents,
      refreshAuth,
      loginLocal,
      registerLocal,
      signOutUser,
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
      authMode,
      databaseReady,
      hasUsers,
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
      projects,
      loadingBoard,
      seeding,
      taskLogRefreshMap,
      bumpTaskLogRefresh,
      refreshBoard,
      subscribeBoardEvents,
      refreshAuth,
      loginLocal,
      registerLocal,
      signOutUser,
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
