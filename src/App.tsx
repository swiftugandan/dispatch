import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { LogOut, MessageSquare, PanelRightOpen, Plus, Settings } from 'lucide-react';
import { ActorStage } from './components/ActorStage';
import { ChiefDock } from './components/ChiefDock';
import { KanbanBoard } from './components/KanbanBoard';
import { LandingPage } from './components/LandingPage';
import { TaskListView } from './components/TaskListView';
import { ToastHost, type ToastItem } from './components/ToastHost';
import { WorkspaceToolbar, type WorkspaceViewMode } from './components/WorkspaceToolbar';

const AdminSettingsModal = lazy(() =>
  import('./components/AdminSettingsModal').then((m) => ({ default: m.AdminSettingsModal })),
);
const NewTaskModal = lazy(() =>
  import('./components/TaskModals').then((m) => ({ default: m.NewTaskModal })),
);
const TaskInspectorDrawer = lazy(() =>
  import('./components/TaskModals').then((m) => ({ default: m.TaskInspectorDrawer })),
);
import { auth, db, googleProvider, testConnection } from './lib/firebase';
import {
  fetchMcpStatus,
  openMcpOAuthPopup,
  resolveMcpApproval,
  startMcpOAuth,
} from './lib/mcpApi';
import { streamSsePost } from './lib/sse';
import {
  appendTaskLog,
  clearChiefConversation,
  createTaskDoc,
  deleteAgentOverride,
  deleteMcpConnector,
  deleteTaskDoc,
  ensureUserProfile,
  loadChunkedCheckpoint,
  moveTaskColumn,
  saveAgentOverride,
  saveChiefMessage,
  saveChunkedCheckpoint,
  saveMcpConnector,
  saveWorkspaceSettings,
  seedSampleBoard,
  toggleMcpConnectorEnabled,
  updateMcpConnectorScope,
  updateProfileDisplayName,
  updateTaskAssignment,
  updateTaskDetails,
  updateTaskProgress,
  type StoredAgentOverride,
  type StoredMcpConnector,
  type StoredMessage,
  type StoredProfile,
  type StoredSettings,
  type StoredTask,
} from './lib/store';
import { formatTokenCount, generateNextTaskCode, getEffectiveActorRole } from './shared/format';
import {
  ACTOR_ROSTER,
  ALLOWED_MODELS,
  COLUMN_LABELS,
  COLUMN_ORDER,
  DEFAULT_WORKSPACE_SETTINGS,
  MCP_VALIDATION_LIMITS,
  MODEL_CATALOG,
  VALIDATION_LIMITS,
  type ActorId,
  type AgentModelOverride,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type ChiefBoardMutation,
  type ColumnId,
  type McpAgentScopeMode,
  type McpApprovalAction,
  type McpApprovalRequestEvent,
  type McpConnectorDTO,
  type McpDriftEvent,
  type McpStepUpEvent,
  type ModelId,
  type PriorityLevel,
  type WorkerActorId,
  type WorkerReportDTO,
  type WorkspaceSettingsDTO,
} from './shared/types';

function toMcpConnectorDTO(c: StoredMcpConnector): McpConnectorDTO {
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    url: c.url,
    enabled: Boolean(c.enabled),
    authType: c.authType,
    oauthClientId: c.oauthClientId ?? '',
    oauthScope: c.oauthScope ?? '',
    oauthRegistrationMode: c.oauthRegistrationMode ?? 'none',
    headerNames: Array.isArray(c.headerNames) ? c.headerNames : [],
    agentScopeMode: c.agentScopeMode ?? 'all',
    scopedActors: Array.isArray(c.scopedActors) ? c.scopedActors : [],
    writePolicy: c.writePolicy ?? 'confirm',
    allowedTools: Array.isArray(c.allowedTools) ? c.allowedTools : [],
    pinnedHashes: c.pinnedHashes ?? {},
    discoveredTools: Array.isArray(c.discoveredTools) ? c.discoveredTools : [],
    negotiatedProtocolVersion: c.negotiatedProtocolVersion ?? '',
    serverName: c.serverName ?? '',
    serverVersion: c.serverVersion ?? '',
    lastDiscoveredAt: c.lastDiscoveredAt ?? null,
  };
}

function toBoardTaskDTO(t: StoredTask): BoardTaskDTO {
  return {
    id: t.id,
    code: t.code,
    title: t.title,
    description: t.description,
    column: t.column,
    priority: t.priority,
    assigneeId: t.assigneeId,
    liveStatus: t.liveStatus,
    deliverable: t.deliverable,
    chiefNotes: t.chiefNotes,
    revisionCount: t.revisionCount,
    order: t.order,
  };
}

function nextTaskCode(existing: StoredTask[]): string {
  return generateNextTaskCode(existing);
}

function isConfigOrAuthError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('gemini_api_key') ||
    lower.includes('authentication required') ||
    lower.includes('verified email') ||
    lower.includes('rate-limited') ||
    lower.includes('quota')
  );
}

function formatToolActionLabel(toolName: string, input: Record<string, unknown> | undefined): string {
  if (!input) return toolName.replace(/_/g, ' ');
  switch (toolName) {
    case 'assign_task': {
      const who = typeof input.assigneeId === 'string' && input.assigneeId in ACTOR_ROSTER
        ? ACTOR_ROSTER[input.assigneeId as ActorId].name
        : String(input.assigneeId ?? '');
      return `Assigned ${String(input.taskId ?? '')} → ${who}`;
    }
    case 'create_task':
      return `Created "${String(input.title ?? 'task').slice(0, 48)}"`;
    case 'move_task':
      return `Moved ${String(input.taskId ?? '')} → ${String(input.column ?? '').replace(/_/g, ' ')}`;
    case 'review_task':
      return `Reviewed ${String(input.taskId ?? '')} (${String(input.verdict ?? 'approve')})`;
    case 'steer_active_agent':
      return `Steered active agent on ${String(input.taskId ?? '')}`;
    case 'inspect_deliverable':
      return `Inspected ${String(input.taskId ?? '')}`;
    case 'list_board':
      return 'Checked board state';
    case 'web_search':
      return `Searched: "${String(input.query ?? '').slice(0, 60)}"`;
    case 'read_url':
      return `Read: ${String(input.url ?? '').slice(0, 60)}`;
    case 'inspect_board_deliverable':
      return `Read peer card ${String(input.taskRef ?? '')}`;
    case 'list_files':
      return 'Listed sandbox files';
    case 'read_file':
      return `Read ${String(input.path ?? '')}`;
    case 'write_file':
      return `Wrote ${String(input.path ?? '')}`;
    case 'delete_file':
      return `Deleted ${String(input.path ?? '')}`;
    case 'run_code':
      return `Ran ${String(input.language ?? 'code')}${input.filename ? ` (${String(input.filename)})` : ''}`;
    case 'run_command':
      return `Ran ${String(input.command ?? 'cmd')}`;
    default:
      return toolName.replace(/_/g, ' ');
  }
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<StoredProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [showLanding, setShowLanding] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettingsDTO>(
    DEFAULT_WORKSPACE_SETTINGS,
  );
  const settingsRef = useRef<WorkspaceSettingsDTO>(DEFAULT_WORKSPACE_SETTINGS);
  const [agentOverrides, setAgentOverrides] = useState<Partial<Record<ActorId, AgentOverrideDTO>>>({});
  const agentOverridesRef = useRef<Partial<Record<ActorId, AgentOverrideDTO>>>({});
  const [mcpConnectors, setMcpConnectors] = useState<StoredMcpConnector[]>([]);
  const mcpConnectorsRef = useRef<McpConnectorDTO[]>([]);
  const [pendingMcpApprovals, setPendingMcpApprovals] = useState<McpApprovalRequestEvent[]>([]);
  const [pendingMcpStepUps, setPendingMcpStepUps] = useState<McpStepUpEvent[]>([]);

  useEffect(() => {
    settingsRef.current = workspaceSettings;
  }, [workspaceSettings]);

  useEffect(() => {
    agentOverridesRef.current = agentOverrides;
  }, [agentOverrides]);

  useEffect(() => {
    mcpConnectorsRef.current = mcpConnectors.map(toMcpConnectorDTO);
  }, [mcpConnectors]);

  // Synced Firestore workspace data
  const [tasks, setTasks] = useState<StoredTask[]>([]);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [loadingBoard, setLoadingBoard] = useState(true);
  const [seeding, setSeeding] = useState(false);

  // UI state
  const [filterActor, setFilterActor] = useState<ActorId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<PriorityLevel | 'all'>('all');
  const [viewMode, setViewMode] = useState<WorkspaceViewMode>('board');
  const [chiefDockCollapsed, setChiefDockCollapsed] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [mobileDockOpen, setMobileDockOpen] = useState(false);
  const [taskLogRefreshMap, setTaskLogRefreshMap] = useState<Record<string, number>>({});

  const bumpTaskLogRefresh = useCallback((taskId: string) => {
    setTaskLogRefreshMap((prev) => ({
      ...prev,
      [taskId]: (prev[taskId] ?? 0) + 1,
    }));
  }, []);

  // Chief of Staff live streaming state
  const [chiefDraft, setChiefDraft] = useState('');
  const [chiefBusy, setChiefBusy] = useState(false);
  const [chiefStreamText, setChiefStreamText] = useState('');
  const [chiefActiveTools, setChiefActiveTools] = useState<string[]>([]);
  const [chiefError, setChiefError] = useState<string | null>(null);
  const [lastFailedChiefText, setLastFailedChiefText] = useState<string | null>(null);

  // Quiet accessible toast notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (tone: ToastItem['tone'], message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, tone === 'error' ? 6000 : 4000);
      toastTimersRef.current.set(id, timer);
    },
    [],
  );

  // Live Worker Actors execution state
  const [activeWorkerTaskIds, setActiveWorkerTaskIds] = useState<Record<string, WorkerActorId>>({});
  const [liveCaptions, setLiveCaptions] = useState<Record<string, string>>({});
  const [liveTranscripts, setLiveTranscripts] = useState<Record<string, string>>({});

  const tasksRef = useRef<StoredTask[]>([]);
  const activeWorkersRef = useRef<Map<string, AbortController>>(new Map());
  const chiefInputRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const chiefAbortRef = useRef<AbortController | null>(null);
  const chiefBusyRef = useRef<boolean>(false);
  const lastBoardHashRef = useRef<string>('');
  const lastDateKeyRef = useRef<string>('');
  const workerReportQueueRef = useRef<WorkerReportDTO[]>([]);
  const reportDrainTimerRef = useRef<number | null>(null);
  const executeChiefTurnRef = useRef<
    ((opts: { kind: 'human'; text: string } | { kind: 'worker_report'; reports: WorkerReportDTO[] }) => Promise<void>) | null
  >(null);

  useEffect(() => {
    const timers = toastTimersRef.current;
    const workers = activeWorkersRef.current;
    return () => {
      if (reportDrainTimerRef.current !== null) {
        window.clearTimeout(reportDrainTimerRef.current);
      }
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      for (const ctrl of workers.values()) {
        ctrl.abort();
      }
      workers.clear();
    };
  }, []);

  const scheduleReportDrain = useCallback(() => {
    if (chiefBusyRef.current) return;
    if (workerReportQueueRef.current.length === 0) return;
    if (reportDrainTimerRef.current !== null) return;
    reportDrainTimerRef.current = window.setTimeout(() => {
      reportDrainTimerRef.current = null;
      if (chiefBusyRef.current) return;
      const batch = workerReportQueueRef.current.splice(0, 8);
      if (batch.length > 0 && executeChiefTurnRef.current) {
        void executeChiefTurnRef.current({ kind: 'worker_report', reports: batch });
      }
    }, 350);
  }, []);

  const enqueueWorkerReport = useCallback(
    (report: WorkerReportDTO) => {
      if (!settingsRef.current.autoReportEnabled) return;
      workerReportQueueRef.current.push(report);
      scheduleReportDrain();
    },
    [scheduleReportDrain],
  );

  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  // Boot connection check + Auth listener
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
        setPendingMcpApprovals([]);
        setPendingMcpStepUps([]);
        setTasks([]);
        setMessages([]);
        setLoadingBoard(false);
      }
    });
    return unsub;
  }, []);

  // Load profile + attach live scoped listeners when signed in
  const uid = user?.uid ?? null;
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
    const tasksQuery = query(
      collection(db, 'users', uid, 'tasks'),
      where('ownerId', '==', uid),
      orderBy('order', 'asc'),
      limit(200),
    );
    const unsubTasks = onSnapshot(
      tasksQuery,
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
    const msgsQuery = query(
      collection(db, 'users', uid, 'messages'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(120),
    );
    const unsubMsgs = onSnapshot(
      msgsQuery,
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
    const agentsQuery = query(
      collection(db, 'users', uid, 'agents'),
      where('ownerId', '==', uid),
      limit(10),
    );
    const unsubAgents = onSnapshot(
      agentsQuery,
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
    const connectorsQuery = query(
      collection(db, 'users', uid, 'mcpConnectors'),
      where('ownerId', '==', uid),
      limit(MCP_VALIDATION_LIMITS.maxConnectorsPerUser),
    );
    const unsubConnectors = onSnapshot(
      connectorsQuery,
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

  const handleSignIn = async () => {
    if (user) {
      setShowLanding(false);
      return;
    }
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      setShowLanding(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  // Run a specialist agent actor via libfx + Gemini SSE endpoint
  const dispatchWorkerAgent = useCallback(
    async (taskSnapshot: BoardTaskDTO, actorId: WorkerActorId) => {
      if (!uid || !user) return;
      if (activeWorkersRef.current.has(taskSnapshot.id)) return;

      const abortController = new AbortController();
      activeWorkersRef.current.set(taskSnapshot.id, abortController);
      setActiveWorkerTaskIds((prev) => ({ ...prev, [taskSnapshot.id]: actorId }));
      setLiveCaptions((prev) => ({
        ...prev,
        [taskSnapshot.id]: `${ACTOR_ROSTER[actorId].name} is starting…`,
      }));
      setLiveTranscripts((prev) => ({ ...prev, [taskSnapshot.id]: '' }));

      let deliverableCaptured = taskSnapshot.deliverable || '';
      let submittedSummary = '';
      const createdFiles = new Set<string>();
      let lastStatus = `${ACTOR_ROSTER[actorId].name} working…`;
      let streamTranscript = '';
      let runMetricsDetail = '';

      try {
        await updateTaskProgress(uid, taskSnapshot.id, {
          column: 'in_progress',
          liveStatus: lastStatus,
        });

        await appendTaskLog(uid, taskSnapshot.id, {
          actorId,
          kind: 'status',
          title: 'Started execution',
          detail: `${ACTOR_ROSTER[actorId].name} picked up ${taskSnapshot.code} via libfx.`,
        });
        bumpTaskLogRefresh(taskSnapshot.id);

        const workerModelOverride = agentOverridesRef.current[actorId]?.model;
        const effectiveWorkerModel: ModelId =
          workerModelOverride && workerModelOverride !== 'default'
            ? workerModelOverride
            : settingsRef.current.workerModel;
        const existingCheckpoint = await loadChunkedCheckpoint(
          uid,
          `worker_${taskSnapshot.id}`,
          effectiveWorkerModel,
        ).catch(() => null);
        const idToken = await user.getIdToken();

        let hadError = false;
        let errorMessage = '';

        await streamSsePost(
          '/api/agent/run',
          {
            task: taskSnapshot,
            actorId,
            checkpoint: existingCheckpoint,
            boardTasks: tasksRef.current.map(toBoardTaskDTO),
            model: settingsRef.current.workerModel,
            agentOverrides: agentOverridesRef.current,
            mcpConnectors: mcpConnectorsRef.current,
          },
          async (event) => {
            const type = event.type;
            if (type === 'status' && typeof event.status === 'string') {
              lastStatus = event.status;
              setLiveCaptions((prev) => ({ ...prev, [taskSnapshot.id]: lastStatus }));
            } else if (type === 'text_delta' && typeof event.delta === 'string') {
              streamTranscript += event.delta;
              const trimmedLine = streamTranscript.trim().split('\n').pop() ?? '';
              if (trimmedLine) {
                setLiveCaptions((prev) => ({
                  ...prev,
                  [taskSnapshot.id]: trimmedLine.slice(0, 120),
                }));
              }
              setLiveTranscripts((prev) => ({
                ...prev,
                [taskSnapshot.id]: streamTranscript.slice(-4000),
              }));
            } else if (type === 'tool_start') {
              const name = String(event.name ?? 'tool');
              const inputObj = event.input as Record<string, unknown> | undefined;
              const label =
                typeof inputObj?.title === 'string'
                  ? inputObj.title
                  : name === 'web_search'
                    ? `Searching web: "${String(inputObj?.query ?? '').slice(0, 64)}"`
                    : name === 'read_url'
                      ? `Reading URL: ${String(inputObj?.url ?? '').slice(0, 64)}`
                      : name === 'inspect_board_deliverable'
                        ? `Reading card ${String(inputObj?.taskRef ?? '')}`
                        : name === 'write_file'
                          ? `Writing ${String(inputObj?.path ?? '')}`
                          : name === 'read_file'
                            ? `Reading ${String(inputObj?.path ?? '')}`
                            : name === 'delete_file'
                              ? `Deleting ${String(inputObj?.path ?? '')}`
                              : name === 'list_files'
                                ? 'Listing workspace files'
                                : name === 'run_code'
                                  ? `Running ${String(inputObj?.language ?? 'code')} script`
                                  : name === 'run_command'
                                    ? `Running ${String(inputObj?.command ?? 'command')}`
                                    : name === 'submit_deliverable'
                                      ? 'Submitted final deliverable'
                                      : name.replace(/_/g, ' ');
              if (name === 'submit_deliverable' && typeof inputObj?.summary === 'string') {
                submittedSummary = inputObj.summary.trim();
              } else if (name === 'write_file' && typeof inputObj?.path === 'string') {
                createdFiles.add(inputObj.path.trim());
              } else if (name === 'run_code' && typeof inputObj?.filename === 'string') {
                createdFiles.add(inputObj.filename.trim());
              }
              setLiveCaptions((prev) => ({
                ...prev,
                [taskSnapshot.id]: label,
              }));
              const toolDetail =
                name === 'submit_deliverable'
                  ? String(inputObj?.summary ?? 'Saved deliverable for Elena to review.')
                  : name === 'write_file'
                    ? `Saved ${String(inputObj?.path ?? '')} (${String(inputObj?.content ?? '').length} chars)`
                    : name === 'run_code'
                      ? `Language: ${String(inputObj?.language ?? '')}${inputObj?.filename ? ` · ${String(inputObj.filename)}` : ''}`
                      : name === 'record_finding' && typeof inputObj?.finding === 'string'
                        ? inputObj.finding
                        : name === 'record_decision' && typeof inputObj?.decision === 'string'
                          ? inputObj.decision
                          : name === 'record_step' && typeof inputObj?.step === 'string'
                            ? inputObj.step
                            : name === 'check_criterion' && typeof inputObj?.criterion === 'string'
                              ? inputObj.criterion
                              : JSON.stringify(inputObj ?? {});
              await appendTaskLog(uid, taskSnapshot.id, {
                actorId,
                kind: 'tool',
                title: label.slice(0, 120),
                detail: toolDetail.slice(0, 1000),
              });
              bumpTaskLogRefresh(taskSnapshot.id);
            } else if (type === 'steered' && typeof event.text === 'string') {
              setLiveCaptions((prev) => ({
                ...prev,
                [taskSnapshot.id]: 'Adjusted direction from Elena',
              }));
              await appendTaskLog(uid, taskSnapshot.id, {
                actorId: 'elena',
                kind: 'status',
                title: 'Mid-run steering applied',
                detail: event.text.slice(0, 1000),
              });
              bumpTaskLogRefresh(taskSnapshot.id);
            } else if (type === 'deliverable' && typeof event.deliverable === 'string') {
              deliverableCaptured = event.deliverable;
            } else if (type === 'mcp_approval' && event.approval) {
              const approval = event.approval as McpApprovalRequestEvent;
              setPendingMcpApprovals((prev) => [
                ...prev.filter((item) => item.approvalId !== approval.approvalId),
                approval,
              ]);
              setLiveCaptions((prev) => ({
                ...prev,
                [taskSnapshot.id]: `Approval needed: ${approval.connectorName} · ${approval.toolName}`,
              }));
              pushToast(
                'info',
                `${ACTOR_ROSTER[actorId].name} needs approval for ${approval.connectorName} (${taskSnapshot.code}).`,
              );
            } else if (type === 'mcp_progress') {
              const connName = String(event.connectorName ?? 'MCP');
              const msg =
                typeof event.message === 'string' && event.message.trim()
                  ? event.message.trim()
                  : typeof event.progress === 'number' && typeof event.total === 'number' && event.total > 0
                    ? `${Math.round((event.progress / event.total) * 100)}%`
                    : `Running ${String(event.toolName ?? 'tool')}…`;
              setLiveCaptions((prev) => ({
                ...prev,
                [taskSnapshot.id]: `${connName}: ${msg}`.slice(0, 120),
              }));
            } else if (type === 'mcp_step_up' && event.stepUp) {
              const stepUp = event.stepUp as McpStepUpEvent;
              const enriched: McpStepUpEvent = { ...stepUp, taskId: stepUp.taskId ?? taskSnapshot.id };
              setPendingMcpStepUps((prev) => [
                ...prev.filter(
                  (s) =>
                    !(s.connectorId === enriched.connectorId && s.taskId === enriched.taskId),
                ),
                enriched,
              ]);
              pushToast(
                'info',
                `${stepUp.connectorName} needs additional OAuth scope (${stepUp.requiredScope || 'step-up'}).`,
              );
            } else if (type === 'mcp_drift' && event.drift) {
              const drift = event.drift as McpDriftEvent;
              const toolList = drift.quarantinedTools.slice(0, 3).join(', ');
              pushToast(
                'error',
                `${drift.connectorName} schema changed — quarantined ${toolList}. Re-discover in Connectors.`,
              );
              await appendTaskLog(uid, taskSnapshot.id, {
                actorId,
                kind: 'error',
                title: `MCP schema drift: ${drift.connectorName}`,
                detail: `Quarantined tools pending re-approval: ${drift.quarantinedTools.join(', ')}`,
              });
              bumpTaskLogRefresh(taskSnapshot.id);
            } else if (type === 'mcp_tool') {
              const connName = String(event.connectorName ?? 'MCP');
              const toolName = String(event.toolName ?? 'tool');
              const outcome = String(event.outcome ?? 'ok');
              const detail = String(event.detail ?? '');
              const durationMs = Number(event.durationMs ?? 0);
              const hashPrefix =
                typeof event.schemaHashPrefix === 'string' && event.schemaHashPrefix.trim()
                  ? event.schemaHashPrefix.trim()
                  : '';
              const parts = [
                outcome,
                hashPrefix ? `pin ${hashPrefix}` : '',
                detail,
                durationMs > 0 ? `${durationMs}ms` : '',
              ].filter(Boolean);
              await appendTaskLog(uid, taskSnapshot.id, {
                actorId,
                kind: outcome === 'error' || outcome === 'denied' || outcome === 'blocked' ? 'error' : 'tool',
                title: `${connName}: ${toolName}`,
                detail: parts.join(' · ').slice(0, 1000),
              });
              bumpTaskLogRefresh(taskSnapshot.id);
            } else if (type === 'error') {
              hadError = true;
              errorMessage = String(event.message ?? 'Agent run failed.');
            } else if (type === 'done') {
              if (Array.isArray(event.workspaceFiles)) {
                for (const fp of event.workspaceFiles) {
                  if (typeof fp === 'string' && fp.trim()) {
                    createdFiles.add(fp.trim());
                  }
                }
              }
              const modelName = String(event.model ?? 'gemini-helium');
              const usage = event.usage as
                | {
                    inputTokens?: number | null;
                    outputTokens?: number | null;
                    cacheReadTokens?: number | null;
                  }
                | undefined;
              if (usage) {
                const input = Number(usage.inputTokens ?? 0);
                const output = Number(usage.outputTokens ?? 0);
                const cacheRead = Number(usage.cacheReadTokens ?? 0);
                const totalPrompt = input + cacheRead;
                const hitPct = totalPrompt > 0 ? Math.round((cacheRead / totalPrompt) * 100) : 0;
                const parts = [`Model: ${modelName}`];
                if (input > 0 || cacheRead > 0) {
                  parts.push(`${formatTokenCount(totalPrompt)} in (${hitPct}% cached)`);
                }
                if (output > 0) {
                  parts.push(`${formatTokenCount(output)} out`);
                }
                runMetricsDetail = parts.join(' · ');
              }
              if (
                typeof event.checkpoint === 'string' &&
                typeof event.checkpointBytes === 'number' &&
                event.checkpointBytes > 0
              ) {
                await saveChunkedCheckpoint(
                  uid,
                  `worker_${taskSnapshot.id}`,
                  event.checkpoint,
                  event.checkpointBytes,
                  modelName,
                ).catch((e) => console.warn('Worker checkpoint save failed:', e));
              }
            }
          },
          abortController.signal,
          { Authorization: `Bearer ${idToken}` },
        );

        if (hadError) {
          await updateTaskProgress(uid, taskSnapshot.id, {
            column: 'assigned',
            liveStatus: `Interrupted: ${errorMessage.slice(0, 140)}`,
          });
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'error',
            title: 'Execution interrupted',
            detail: errorMessage,
          });
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'status',
            title: 'Reported blocker to Elena',
            detail: errorMessage.slice(0, 1000),
          });
          bumpTaskLogRefresh(taskSnapshot.id);
          pushToast('error', `${ACTOR_ROSTER[actorId].name} paused on ${taskSnapshot.code}.`);
          if (!isConfigOrAuthError(errorMessage)) {
            enqueueWorkerReport({
              taskId: taskSnapshot.id,
              code: taskSnapshot.code,
              title: taskSnapshot.title,
              actorId,
              actorName: ACTOR_ROSTER[actorId].name,
              actorRole: getEffectiveActorRole(actorId, agentOverridesRef.current),
              outcome: 'failed',
              summary: errorMessage.slice(0, 240),
              deliverablePreview: '',
              filesCreated: Array.from(createdFiles),
              errorMessage,
              revisionCount: taskSnapshot.revisionCount,
            });
          }
        } else {
          const finalDeliverable =
            deliverableCaptured || streamTranscript.slice(0, VALIDATION_LIMITS.deliverableMax);
          const summaryLine =
            submittedSummary ||
            streamTranscript.trim().split('\n').slice(-2).join(' ').slice(0, 240) ||
            `${ACTOR_ROSTER[actorId].name} completed the deliverable and placed it in In Review.`;
          await updateTaskProgress(uid, taskSnapshot.id, {
            column: 'in_review',
            liveStatus: `Reported to Elena · In Review`,
            deliverable: finalDeliverable,
          });
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'output',
            title: 'Moved to In Review',
            detail: `${ACTOR_ROSTER[actorId].name} completed the deliverable and reported back to Elena.`,
          });
          if (runMetricsDetail) {
            await appendTaskLog(uid, taskSnapshot.id, {
              actorId,
              kind: 'output',
              title: 'Run metrics',
              detail: runMetricsDetail,
            });
          }
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'status',
            title: 'Reported back to Elena',
            detail: summaryLine,
          });
          bumpTaskLogRefresh(taskSnapshot.id);
          enqueueWorkerReport({
            taskId: taskSnapshot.id,
            code: taskSnapshot.code,
            title: taskSnapshot.title,
            actorId,
            actorName: ACTOR_ROSTER[actorId].name,
            actorRole: getEffectiveActorRole(actorId, agentOverridesRef.current),
            outcome: 'submitted',
            summary: summaryLine,
            deliverablePreview: finalDeliverable.slice(0, 1800),
            filesCreated: Array.from(createdFiles),
            revisionCount: taskSnapshot.revisionCount,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          await updateTaskProgress(uid, taskSnapshot.id, {
            column: 'assigned',
            liveStatus: 'Stopped by owner',
          }).catch(() => {});
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'status',
            title: 'Stopped by owner',
            detail: `Paused live execution on ${taskSnapshot.code}.`,
          }).catch(() => {});
          bumpTaskLogRefresh(taskSnapshot.id);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          await updateTaskProgress(uid, taskSnapshot.id, {
            column: 'assigned',
            liveStatus: `Error: ${msg.slice(0, 140)}`,
          }).catch(() => {});
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'error',
            title: 'Run error',
            detail: msg,
          }).catch(() => {});
          bumpTaskLogRefresh(taskSnapshot.id);
          pushToast('error', `${ACTOR_ROSTER[actorId].name} hit an error on ${taskSnapshot.code}.`);
          if (!isConfigOrAuthError(msg)) {
            enqueueWorkerReport({
              taskId: taskSnapshot.id,
              code: taskSnapshot.code,
              title: taskSnapshot.title,
              actorId,
              actorName: ACTOR_ROSTER[actorId].name,
              actorRole: getEffectiveActorRole(actorId, agentOverridesRef.current),
              outcome: 'failed',
              summary: msg.slice(0, 240),
              deliverablePreview: '',
              filesCreated: Array.from(createdFiles),
              errorMessage: msg,
              revisionCount: taskSnapshot.revisionCount,
            });
          }
        }
      } finally {
        if (activeWorkersRef.current.get(taskSnapshot.id) === abortController) {
          activeWorkersRef.current.delete(taskSnapshot.id);
        }
        setActiveWorkerTaskIds((prev) => {
          const next = { ...prev };
          delete next[taskSnapshot.id];
          return next;
        });
        setPendingMcpApprovals((prev) =>
          prev.filter((item) => item.taskId !== taskSnapshot.id),
        );
      }
    },
    [uid, user, enqueueWorkerReport, pushToast, bumpTaskLogRefresh],
  );

  const handleResumeWorker = useCallback(
    (task: StoredTask) => {
      if (task.assigneeId === 'none') return;
      if (activeWorkersRef.current.has(task.id)) return;
      pushToast('info', `Resuming ${ACTOR_ROSTER[task.assigneeId].name} on ${task.code}…`);
      void dispatchWorkerAgent(toBoardTaskDTO(task), task.assigneeId);
    },
    [dispatchWorkerAgent, pushToast],
  );

  const handleStopWorker = useCallback(
    (taskId: string) => {
      const controller = activeWorkersRef.current.get(taskId);
      if (controller) {
        controller.abort();
        const task = tasksRef.current.find((t) => t.id === taskId);
        pushToast('info', task ? `Stopped ${task.code}.` : 'Stopped active run.');
      }
    },
    [pushToast],
  );

  // Core Chief of Staff turn executor (supports human messages and automatic worker reports)
  const executeChiefTurn = useCallback(
    async (
      turnInput:
        | { kind: 'human'; text: string }
        | { kind: 'worker_report'; reports: WorkerReportDTO[] },
    ) => {
      if (!uid || !user || chiefBusyRef.current) return;
      const isAutoReport = turnInput.kind === 'worker_report';
      const handoffReceipts = isAutoReport
        ? turnInput.reports.map((r) =>
            r.outcome === 'failed'
              ? `Interrupted · ${r.actorName} · ${r.code}`
              : `Report from ${r.actorName} · ${r.code}`,
          )
        : [];

      const trimmedHuman = turnInput.kind === 'human' ? turnInput.text.trim() : '';
      if (!isAutoReport && !trimmedHuman) return;

      chiefBusyRef.current = true;
      setChiefBusy(true);
      if (!isAutoReport) {
        setChiefDraft('');
        setLastFailedChiefText(null);
      }
      setChiefStreamText('');
      setChiefActiveTools(handoffReceipts);
      setChiefError(null);

      const actionSummaries: string[] = [...handoffReceipts];
      const toDispatch: Array<{ task: BoardTaskDTO; actorId: WorkerActorId }> = [];
      const tempIdToRealId = new Map<string, string>();
      let accumulatedText = '';
      let hadError = false;
      let errMsg = '';

      const abortController = new AbortController();
      chiefAbortRef.current = abortController;

      try {
        if (!isAutoReport) {
          await saveChiefMessage(uid, { role: 'human', content: trimmedHuman });
        }
        const chiefModelOverride = agentOverridesRef.current.elena?.model;
        const effectiveChiefModel: ModelId =
          chiefModelOverride && chiefModelOverride !== 'default'
            ? chiefModelOverride
            : settingsRef.current.chiefModel;
        const [chiefCheckpoint, idToken] = await Promise.all([
          loadChunkedCheckpoint(uid, 'chief', effectiveChiefModel).catch(() => null),
          user.getIdToken(),
        ]);
        const currentSnapshot = tasksRef.current.map(toBoardTaskDTO);
        const turnTasksById = new Map<string, BoardTaskDTO>();
        const turnTasksByCode = new Map<string, BoardTaskDTO>();
        const upsertTurnTask = (dto: BoardTaskDTO) => {
          turnTasksById.set(dto.id, dto);
          turnTasksByCode.set(dto.code, dto);
        };
        const findTurnTask = (ref: string): BoardTaskDTO | undefined => {
          const resolvedId = tempIdToRealId.get(ref) ?? ref;
          const fromMap = turnTasksById.get(resolvedId) ?? turnTasksByCode.get(resolvedId);
          if (fromMap) return fromMap;
          const fromLive = tasksRef.current.find(
            (t) => t.id === resolvedId || t.code === resolvedId,
          );
          if (fromLive) {
            const dto = toBoardTaskDTO(fromLive);
            upsertTurnTask(dto);
            return dto;
          }
          return undefined;
        };
        for (const dto of currentSnapshot) {
          upsertTurnTask(dto);
        }

        await streamSsePost(
          '/api/chief/chat',
          isAutoReport
            ? {
                kind: 'worker_report',
                reports: turnInput.reports,
                tasks: currentSnapshot,
                checkpoint: chiefCheckpoint,
                lastBoardHash: lastBoardHashRef.current,
                lastDateKey: lastDateKeyRef.current,
                settings: settingsRef.current,
                agentOverrides: agentOverridesRef.current,
                mcpConnectors: mcpConnectorsRef.current,
              }
            : {
                kind: 'human',
                message: trimmedHuman,
                tasks: currentSnapshot,
                checkpoint: chiefCheckpoint,
                lastBoardHash: lastBoardHashRef.current,
                lastDateKey: lastDateKeyRef.current,
                settings: settingsRef.current,
                agentOverrides: agentOverridesRef.current,
                mcpConnectors: mcpConnectorsRef.current,
              },
          async (event) => {
            const type = event.type;
            if (type === 'text_delta' && typeof event.delta === 'string') {
              accumulatedText += event.delta;
              setChiefStreamText(accumulatedText);
            } else if (type === 'tool_start') {
              const label = formatToolActionLabel(
                String(event.name ?? 'tool'),
                event.input as Record<string, unknown> | undefined,
              );
              setChiefActiveTools((prev) => [...prev, label]);
              actionSummaries.push(label);
            } else if (type === 'mutation' && event.mutation) {
              const m = event.mutation as ChiefBoardMutation;
              if (m.type === 'create_task') {
                const liveStatus =
                  m.assigneeId === 'none'
                    ? 'Queued in backlog'
                    : m.dispatchImmediately
                      ? `${ACTOR_ROSTER[m.assigneeId].name} starting…`
                      : `Assigned to ${ACTOR_ROSTER[m.assigneeId].name}`;
                const nextOrder = turnTasksById.size + 1;
                const newId = await createTaskDoc(uid, {
                  code: m.code,
                  title: m.title,
                  description: m.description,
                  priority: m.priority,
                  column: m.column,
                  assigneeId: m.assigneeId,
                  chiefNotes: m.chiefNotes,
                  liveStatus,
                  order: nextOrder,
                });
                tempIdToRealId.set(m.tempId, newId);
                const createdDto: BoardTaskDTO = {
                  id: newId,
                  code: m.code,
                  title: m.title,
                  description: m.description,
                  column: m.column,
                  priority: m.priority,
                  assigneeId: m.assigneeId,
                  liveStatus,
                  deliverable: '',
                  chiefNotes: m.chiefNotes,
                  revisionCount: 0,
                  order: nextOrder,
                };
                upsertTurnTask(createdDto);
                await appendTaskLog(uid, newId, {
                  actorId: 'elena',
                  kind: 'assignment',
                  title:
                    m.assigneeId === 'none'
                      ? 'Created card in backlog'
                      : `Created & assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
                  detail: m.chiefNotes || m.description,
                });
                bumpTaskLogRefresh(newId);
                if (m.dispatchImmediately && m.assigneeId !== 'none') {
                  toDispatch.push({
                    actorId: m.assigneeId,
                    task: { ...createdDto, column: 'in_progress' },
                  });
                }
              } else if (m.type === 'assign_task') {
                const existing = findTurnTask(m.taskId);
                if (existing) {
                  await updateTaskAssignment(uid, existing.id, {
                    column: m.column,
                    assigneeId: m.assigneeId,
                    chiefNotes: m.chiefNotes,
                    liveStatus: m.liveStatus,
                  });
                  const updatedDto: BoardTaskDTO = {
                    ...existing,
                    column: m.column,
                    assigneeId: m.assigneeId,
                    chiefNotes: m.chiefNotes,
                    liveStatus: m.liveStatus,
                  };
                  upsertTurnTask(updatedDto);
                  await appendTaskLog(uid, existing.id, {
                    actorId: 'elena',
                    kind: 'assignment',
                    title: `Assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
                    detail: m.chiefNotes,
                  });
                  bumpTaskLogRefresh(existing.id);
                  if (m.dispatchImmediately) {
                    toDispatch.push({
                      actorId: m.assigneeId,
                      task: {
                        ...updatedDto,
                        column: 'in_progress',
                      },
                    });
                  }
                }
              } else if (m.type === 'move_task') {
                const existing = findTurnTask(m.taskId);
                if (existing) {
                  await moveTaskColumn(uid, existing.id, m.column, m.liveStatus, existing.order);
                  upsertTurnTask({
                    ...existing,
                    column: m.column,
                    liveStatus: m.liveStatus,
                    chiefNotes: m.chiefNotes ?? existing.chiefNotes,
                  });
                  await appendTaskLog(uid, existing.id, {
                    actorId: 'elena',
                    kind: 'status',
                    title: `Moved to ${m.column.replace(/_/g, ' ')}`,
                    detail: m.chiefNotes ?? m.liveStatus,
                  });
                  bumpTaskLogRefresh(existing.id);
                }
              } else if (m.type === 'review_task') {
                const existing = findTurnTask(m.taskId);
                if (existing) {
                  const targetActor: WorkerActorId =
                    m.assigneeId ?? (existing.assigneeId !== 'none' ? existing.assigneeId : 'devon');
                  // Prevent infinite auto-revision ping-pong using configured limit in Admin Settings.
                  const maxRevs = settingsRef.current.maxAutoRevisions;
                  const allowAutoRedispatch = !isAutoReport || existing.revisionCount < maxRevs;
                  const shouldRedispatch = Boolean(m.redispatch) && allowAutoRedispatch;
                  const nextCol =
                    m.verdict === 'approve'
                      ? 'done'
                      : shouldRedispatch
                        ? 'in_progress'
                        : isAutoReport
                          ? 'in_review'
                          : 'assigned';
                  const nextRevCount =
                    m.verdict === 'revise' ? existing.revisionCount + 1 : existing.revisionCount;
                  const nextLiveStatus =
                    m.verdict === 'approve'
                      ? 'Approved by Elena'
                      : shouldRedispatch
                        ? 'Revision dispatched by Elena'
                        : 'Revision notes from Elena';
                  await updateTaskAssignment(uid, existing.id, {
                    column: nextCol,
                    assigneeId: m.verdict === 'approve' ? existing.assigneeId : targetActor,
                    chiefNotes: m.chiefNotes,
                    liveStatus: nextLiveStatus,
                    revisionCount: nextRevCount,
                  });
                  const updatedDto: BoardTaskDTO = {
                    ...existing,
                    column: nextCol,
                    assigneeId: m.verdict === 'approve' ? existing.assigneeId : targetActor,
                    chiefNotes: m.chiefNotes,
                    liveStatus: nextLiveStatus,
                    revisionCount: nextRevCount,
                  };
                  upsertTurnTask(updatedDto);
                  await appendTaskLog(uid, existing.id, {
                    actorId: 'elena',
                    kind: 'review',
                    title: m.verdict === 'approve' ? 'Approved to Done' : 'Requested revision',
                    detail: m.chiefNotes,
                  });
                  bumpTaskLogRefresh(existing.id);
                  if (m.verdict === 'revise' && shouldRedispatch) {
                    toDispatch.push({
                      actorId: targetActor,
                      task: {
                        ...updatedDto,
                        column: 'in_progress',
                      },
                    });
                  }
                }
              }
            } else if (type === 'mcp_approval' && event.approval) {
              const approval = event.approval as McpApprovalRequestEvent;
              setPendingMcpApprovals((prev) => [
                ...prev.filter((item) => item.approvalId !== approval.approvalId),
                approval,
              ]);
            } else if (type === 'mcp_progress') {
              const connName = String(event.connectorName ?? 'MCP');
              const msg =
                typeof event.message === 'string' && event.message.trim()
                  ? event.message.trim()
                  : `Running ${String(event.toolName ?? 'tool')}…`;
              setChiefActiveTools((prev) => {
                const label = `${connName}: ${msg}`.slice(0, 96);
                return prev[prev.length - 1] === label ? prev : [...prev.slice(-7), label];
              });
            } else if (type === 'mcp_step_up' && event.stepUp) {
              const stepUp = event.stepUp as McpStepUpEvent;
              setPendingMcpStepUps((prev) => [
                ...prev.filter((s) => !(s.connectorId === stepUp.connectorId && !s.taskId)),
                { ...stepUp, taskId: undefined },
              ]);
              pushToast(
                'info',
                `${stepUp.connectorName} requires additional OAuth scope (${stepUp.requiredScope || 'step-up'}).`,
              );
            } else if (type === 'mcp_drift' && event.drift) {
              const drift = event.drift as McpDriftEvent;
              pushToast(
                'error',
                `${drift.connectorName} schema changed — quarantined ${drift.quarantinedTools.slice(0, 3).join(', ')}. Re-discover in Connectors.`,
              );
            } else if (type === 'mcp_tool') {
              const connName = String(event.connectorName ?? 'MCP');
              const toolName = String(event.toolName ?? 'tool');
              const outcome = String(event.outcome ?? 'ok');
              const label = `MCP ${connName}: ${toolName} (${outcome})`;
              setChiefActiveTools((prev) => [...prev.slice(-7), label]);
              actionSummaries.push(label);
            } else if (type === 'error') {
              hadError = true;
              errMsg = String(event.message ?? 'Chief of Staff request failed.');
            } else if (type === 'done') {
              if (typeof event.boardHash === 'string') {
                lastBoardHashRef.current = event.boardHash;
              }
              if (typeof event.dateKey === 'string') {
                lastDateKeyRef.current = event.dateKey;
              }
              if (
                typeof event.checkpoint === 'string' &&
                typeof event.checkpointBytes === 'number' &&
                event.checkpointBytes > 0
              ) {
                await saveChunkedCheckpoint(
                  uid,
                  'chief',
                  event.checkpoint,
                  event.checkpointBytes,
                  String(event.model ?? 'gemini-helium'),
                ).catch((e) => console.warn('Chief checkpoint save failed:', e));
              }
            }
          },
          abortController.signal,
          { Authorization: `Bearer ${idToken}` },
        );

        if (hadError) {
          if (isAutoReport) {
            const fallbackBody = turnInput.reports
              .map((r) => {
                const filesNote =
                  r.filesCreated.length > 0 ? ` Files: ${r.filesCreated.join(', ')}.` : '';
                if (r.outcome === 'failed') {
                  return `**${r.actorName} (${r.code})** hit a blocker: ${r.errorMessage || r.summary}.${filesNote}`;
                }
                return `**${r.actorName} (${r.code})** reported back and moved the card to **In Review**. ${r.summary}${filesNote}`;
              })
              .join('\n\n');
            await saveChiefMessage(uid, {
              role: 'chief',
              content: `${fallbackBody}\n\n*(Automatic review paused: ${errMsg})*`,
              actions: actionSummaries.slice(0, 16),
            }).catch(() => {});
          } else {
            setLastFailedChiefText(trimmedHuman);
          }
          setChiefError(errMsg);
        } else if (!accumulatedText.trim() && actionSummaries.length === handoffReceipts.length) {
          if (isAutoReport) {
            const fallbackBody = turnInput.reports
              .map((r) =>
                r.outcome === 'failed'
                  ? `**${r.actorName} (${r.code})** was interrupted: ${r.summary}`
                  : `**${r.actorName} (${r.code})** submitted work to **In Review**. ${r.summary}`,
              )
              .join('\n\n');
            await saveChiefMessage(uid, {
              role: 'chief',
              content: fallbackBody,
              actions: actionSummaries.slice(0, 16),
            }).catch(() => {});
          } else {
            setLastFailedChiefText(trimmedHuman);
            setChiefError('Elena returned no response or tool actions. Please try sending your message again.');
          }
        } else {
          const replyText =
            accumulatedText.trim() ||
            `Completed: ${actionSummaries.join('; ')}.`;
          await saveChiefMessage(uid, {
            role: 'chief',
            content: replyText,
            actions: actionSummaries.slice(0, 16),
          });
        }

        // Kick off all newly assigned specialist agent actors in parallel
        for (const item of toDispatch) {
          void dispatchWorkerAgent(item.task, item.actorId);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (accumulatedText.trim() || actionSummaries.length > handoffReceipts.length) {
            await saveChiefMessage(uid, {
              role: 'chief',
              content: accumulatedText.trim()
                ? `${accumulatedText.trim()}\n\n*(Stopped)*`
                : `Stopped after: ${actionSummaries.join('; ')}.`,
              actions: actionSummaries.slice(0, 16),
            }).catch(() => {});
          }
          setChiefError('Stopped response from Elena.');
        } else {
          if (isAutoReport) {
            const errText = err instanceof Error ? err.message : String(err);
            const fallbackBody = turnInput.reports
              .map((r) =>
                r.outcome === 'failed'
                  ? `**${r.actorName} (${r.code})** hit a blocker: ${r.errorMessage || r.summary}`
                  : `**${r.actorName} (${r.code})** finished and moved the card to **In Review**. ${r.summary}`,
              )
              .join('\n\n');
            await saveChiefMessage(uid, {
              role: 'chief',
              content: `${fallbackBody}\n\n*(Automatic review paused: ${errText})*`,
              actions: actionSummaries.slice(0, 16),
            }).catch(() => {});
          } else {
            setLastFailedChiefText(trimmedHuman);
          }
          setChiefError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (chiefAbortRef.current === abortController) {
          chiefAbortRef.current = null;
        }
        chiefBusyRef.current = false;
        setChiefBusy(false);
        setChiefStreamText('');
        setChiefActiveTools([]);
        setPendingMcpApprovals((prev) => prev.filter((item) => Boolean(item.taskId)));
        scheduleReportDrain();
      }
    },
    [uid, user, dispatchWorkerAgent, scheduleReportDrain, pushToast],
  );

  useEffect(() => {
    executeChiefTurnRef.current = executeChiefTurn;
  }, [executeChiefTurn]);

  // Send message strictly to Elena (Chief of Staff)
  const handleSendToChief = useCallback(
    async (text: string) => {
      await executeChiefTurn({ kind: 'human', text });
    },
    [executeChiefTurn],
  );

  const handleStopChiefStreaming = useCallback(() => {
    chiefAbortRef.current?.abort();
  }, []);

  const handleAddBacklogTask = async (data: {
    title: string;
    description: string;
    priority: PriorityLevel;
  }) => {
    if (!uid) return;
    await createTaskDoc(uid, {
      code: nextTaskCode(tasksRef.current),
      title: data.title,
      description: data.description,
      priority: data.priority,
      column: 'backlog',
      assigneeId: 'none',
      liveStatus: 'Waiting for Chief of Staff triage',
      order: tasksRef.current.length + 1,
    });
  };

  const handleLoadSampleBoard = async () => {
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
  };

  const handleAskElenaAboutTask = (prompt: string) => {
    setChiefDraft(prompt);
    setChiefDockCollapsed(false);
    setMobileDockOpen(true);
    setTimeout(() => chiefInputRef.current?.focus(), 60);
  };

  const handleMoveTask = async (taskId: string, targetColumn: ColumnId) => {
    if (!uid) return;
    const existing = tasksRef.current.find((t) => t.id === taskId);
    if (!existing || existing.column === targetColumn) return;
    const targetOrder = tasksRef.current.filter((t) => t.column === targetColumn).length + 1;
    const nextStatus = `Moved to ${COLUMN_LABELS[targetColumn]}`;
    const prevTasks = tasksRef.current;

    // Optimistic update for instantaneous drag-and-drop & keyboard lane moves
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
  };

  const handleUpdateTaskDetails = async (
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
  };

  const handleOpenTaskByRef = (refText: string) => {
    const normalized = refText.trim().toLowerCase();
    const match = tasksRef.current.find(
      (t) => t.id.toLowerCase() === normalized || t.code.toLowerCase() === normalized,
    );
    if (match) {
      setSelectedTaskId(match.id);
    }
  };

  const handleClearFilters = () => {
    setFilterActor('all');
    setSearchQuery('');
    setPriorityFilter('all');
  };

  // Filtered + deterministically ordered task list shared by Board, List, and Inspector prev/next
  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (filterActor !== 'all' && filterActor !== 'elena' && t.assigneeId !== filterActor) {
        return false;
      }
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) {
        return false;
      }
      if (q) {
        const hay = `${t.code} ${t.title} ${t.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, filterActor, priorityFilter, searchQuery]);

  const orderedNavTasks = useMemo(() => {
    return [...filteredTasks].sort((a, b) => {
      const colDiff = COLUMN_ORDER.indexOf(a.column) - COLUMN_ORDER.indexOf(b.column);
      return colDiff !== 0 ? colDiff : a.order - b.order;
    });
  }, [filteredTasks]);

  const hasActiveFilters =
    filterActor !== 'all' || priorityFilter !== 'all' || searchQuery.trim().length > 0;

  const selectedTask = selectedTaskId ? tasks.find((t) => t.id === selectedTaskId) ?? null : null;
  const selectedIndex = selectedTask
    ? orderedNavTasks.findIndex((t) => t.id === selectedTask.id)
    : -1;

  // Global keyboard shortcuts: Cmd/Ctrl+K search, Cmd/Ctrl+/ toggle Elena dock, N new task
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable;

      if (e.key === 'Escape' && mobileDockOpen) {
        setMobileDockOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '/') {
        e.preventDefault();
        setChiefDockCollapsed((prev) => !prev);
        return;
      }
      if (!inField && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'n') {
        if (!newTaskOpen && !selectedTaskId) {
          e.preventDefault();
          setNewTaskOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user, newTaskOpen, selectedTaskId, mobileDockOpen]);

  const handleGetIdToken = useCallback(async () => {
    if (!user) throw new Error('Not signed in.');
    return user.getIdToken();
  }, [user]);

  const handleRespondMcpApproval = useCallback(
    async (approvalId: string, action: McpApprovalAction, reason?: string) => {
      const token = await handleGetIdToken();
      await resolveMcpApproval(token, { approvalId, action, reason });
      setPendingMcpApprovals((prev) => prev.filter((item) => item.approvalId !== approvalId));
    },
    [handleGetIdToken],
  );

  const handleAuthorizeMcpStepUp = useCallback(
    async (connectorId: string, requiredScope: string) => {
      const connector = mcpConnectorsRef.current.find((c) => c.id === connectorId);
      if (!connector) {
        throw new Error('Connector was removed. Re-add it in Admin Settings → Connectors.');
      }
      const token = await handleGetIdToken();
      const started = await startMcpOAuth(token, {
        connectorId: connector.id,
        url: connector.url,
        oauthClientId: connector.oauthClientId || undefined,
        oauthScope: connector.oauthScope || undefined,
        extraScopes: requiredScope || undefined,
        oauthRegistrationMode: connector.oauthRegistrationMode,
      });
      const popupResult = await openMcpOAuthPopup({
        authorizeUrl: started.authorizeUrl,
        connectorId: connector.id,
        checkConnectedAfterClose: async () => {
          const freshToken = await handleGetIdToken();
          const st = await fetchMcpStatus(freshToken, [
            { id: connector.id, authType: connector.authType },
          ]);
          return st.connectors[connector.id]?.state === 'connected';
        },
      });
      if (!popupResult.ok) {
        throw new Error(popupResult.error || 'Step-up authorization did not complete.');
      }
      if (user && (started.scope !== connector.oauthScope || started.clientId !== connector.oauthClientId)) {
        await saveMcpConnector(user.uid, {
          ...connector,
          oauthClientId: started.clientId || connector.oauthClientId,
          oauthRegistrationMode: started.registrationMode || connector.oauthRegistrationMode,
          oauthScope: started.scope || connector.oauthScope,
        }).catch(() => {});
      }
      setPendingMcpStepUps((prev) => prev.filter((s) => s.connectorId !== connectorId));
      pushToast('success', `Authorized additional permissions for ${connector.name}.`);
    },
    [handleGetIdToken, pushToast, user],
  );

  const handleDismissMcpStepUp = useCallback((connectorId: string) => {
    setPendingMcpStepUps((prev) => prev.filter((s) => s.connectorId !== connectorId));
  }, []);

  const mcpConnectorDTOs = useMemo(
    () => mcpConnectors.map(toMcpConnectorDTO),
    [mcpConnectors],
  );

  const chiefPendingApprovals = useMemo(
    () => pendingMcpApprovals.filter((a) => !a.taskId),
    [pendingMcpApprovals],
  );

  const chiefPendingStepUps = useMemo(
    () => pendingMcpStepUps.filter((s) => !s.taskId),
    [pendingMcpStepUps],
  );

  const selectedTaskPendingApprovals = useMemo(
    () => (selectedTask ? pendingMcpApprovals.filter((a) => a.taskId === selectedTask.id) : []),
    [pendingMcpApprovals, selectedTask],
  );

  const selectedTaskPendingStepUps = useMemo(
    () => (selectedTask ? pendingMcpStepUps.filter((s) => s.taskId === selectedTask.id) : []),
    [pendingMcpStepUps, selectedTask],
  );

  const pendingApprovalTaskIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of pendingMcpApprovals) {
      if (a.taskId) ids.add(a.taskId);
    }
    return ids;
  }, [pendingMcpApprovals]);

  const effectiveChiefModelId: ModelId =
    agentOverrides.elena?.model && agentOverrides.elena.model !== 'default'
      ? agentOverrides.elena.model
      : workspaceSettings.chiefModel;
  const chiefModelLabel =
    MODEL_CATALOG.find((m) => m.id === effectiveChiefModelId)?.label ?? effectiveChiefModelId;
  const chiefRoleLabel = getEffectiveActorRole('elena', agentOverrides);

  // Auth loading state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center">
        <p className="text-sm text-[#6B7280]">Loading Dispatch…</p>
      </div>
    );
  }

  // Landing Page (also accessible while signed in via the Dispatch header wordmark)
  if (!user || showLanding) {
    return (
      <LandingPage
        isSignedIn={Boolean(user)}
        signingIn={signingIn}
        authError={authError}
        onSignIn={handleSignIn}
      />
    );
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-[#F6F7F8] overflow-hidden">
      {/* Top Bar Contract: single clean row, 3 balanced zones */}
      <header className="px-4 sm:px-5 h-14 bg-white border-b border-[#E2E5E9] flex items-center justify-between gap-3 sm:gap-8 shrink-0">
        <button
          type="button"
          onClick={() => {
            setShowLanding(true);
            window.scrollTo({ top: 0 });
          }}
          title="View landing page"
          className="font-display text-[17px] font-bold tracking-tight text-[#111318] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Dispatch
        </button>

        <div className="hidden md:flex items-center gap-6 text-[13px] text-[#6B7280] tabular-nums">
          <span className="whitespace-nowrap shrink-0">
            {tasks.length} {tasks.length === 1 ? 'card' : 'cards'}
          </span>
          <span className="whitespace-nowrap shrink-0">
            {Object.keys(activeWorkerTaskIds).length} active
          </span>
          <span className="whitespace-nowrap shrink-0">
            {tasks.filter((t) => t.column === 'done').length} done
          </span>
        </div>

        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          {chiefDockCollapsed && (
            <button
              type="button"
              onClick={() => setChiefDockCollapsed(false)}
              title="Open Elena panel (Cmd/Ctrl + /)"
              className="hidden lg:inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <PanelRightOpen className="w-3.5 h-3.5" />
              Elena
            </button>
          )}

          <button
            type="button"
            onClick={() => setMobileDockOpen(true)}
            className="lg:hidden inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MessageSquare className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            <span>Elena</span>
          </button>

          <button
            type="button"
            onClick={() => setNewTaskOpen(true)}
            aria-label="New task"
            title="New task (N)"
            className="inline-flex items-center justify-center gap-1.5 min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 px-2.5 sm:px-3.5 py-1.5 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span className="hidden sm:inline">New task</span>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Admin settings"
            title="Admin settings"
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-2 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-2 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split Workspace: Actor Stage + Toolbar + Board/List | Chief of Staff Command Dock */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <ActorStage
            tasks={tasks}
            activeWorkerTaskIds={activeWorkerTaskIds}
            liveCaptions={liveCaptions}
            chiefStreaming={chiefBusy}
            filterActor={filterActor}
            agentOverrides={agentOverrides}
            disabledActors={workspaceSettings.disabledActors}
            onFilterActor={setFilterActor}
            onFocusChief={() => {
              setChiefDockCollapsed(false);
              setMobileDockOpen(true);
              setTimeout(() => chiefInputRef.current?.focus(), 60);
            }}
          />

          <WorkspaceToolbar
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            priorityFilter={priorityFilter}
            onPriorityFilterChange={setPriorityFilter}
            totalCount={tasks.length}
            visibleCount={filteredTasks.length}
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            searchInputRef={searchInputRef}
          />

          {viewMode === 'board' ? (
            <KanbanBoard
              tasks={filteredTasks}
              totalTaskCount={tasks.length}
              activeWorkerTaskIds={activeWorkerTaskIds}
              pendingApprovalTaskIds={pendingApprovalTaskIds}
              liveStreams={liveCaptions}
              hasActiveFilters={hasActiveFilters}
              loading={loadingBoard}
              hasSeeded={Boolean(profile?.seeded)}
              seeding={seeding}
              onSelectTask={(task) => setSelectedTaskId(task.id)}
              onMoveTask={(taskId, col) => void handleMoveTask(taskId, col)}
              onOpenNewTask={() => setNewTaskOpen(true)}
              onLoadSampleBoard={handleLoadSampleBoard}
              onClearFilters={handleClearFilters}
              onAskChiefToTriage={() =>
                void handleSendToChief('Triage the backlog and assign the team.')
              }
              onAskChiefToSteer={(task) =>
                handleAskElenaAboutTask(`Please steer ${task.code} (${task.title}): `)
              }
              onStopWorker={handleStopWorker}
              onResumeWorker={handleResumeWorker}
            />
          ) : (
            <TaskListView
              tasks={filteredTasks}
              activeWorkerTaskIds={activeWorkerTaskIds}
              liveCaptions={liveCaptions}
              hasActiveFilters={hasActiveFilters}
              onSelectTask={(task) => setSelectedTaskId(task.id)}
              onOpenNewTask={() => setNewTaskOpen(true)}
              onClearFilters={handleClearFilters}
            />
          )}
        </main>

        {/* Desktop Chief of Staff Dock */}
        {!chiefDockCollapsed && (
          <div className="hidden lg:flex h-full shrink-0">
            <ChiefDock
              messages={messages}
              tasks={tasks}
              activeWorkerCount={Object.keys(activeWorkerTaskIds).length}
              streamingText={chiefStreamText}
              activeTools={chiefActiveTools}
              busy={chiefBusy}
              errorText={chiefError}
              draftPrompt={chiefDraft}
              chiefModelLabel={chiefModelLabel}
              chiefRoleLabel={chiefRoleLabel}
              pendingApprovals={chiefPendingApprovals}
              pendingStepUps={chiefPendingStepUps}
              onRespondMcpApproval={handleRespondMcpApproval}
              onAuthorizeMcpStepUp={handleAuthorizeMcpStepUp}
              onDismissMcpStepUp={handleDismissMcpStepUp}
              onDraftChange={setChiefDraft}
              onSend={handleSendToChief}
              onRetryLast={
                lastFailedChiefText ? () => void handleSendToChief(lastFailedChiefText) : undefined
              }
              onStopStreaming={handleStopChiefStreaming}
              onResetThread={() => {
                if (uid) {
                  lastBoardHashRef.current = '';
                  lastDateKeyRef.current = '';
                  void clearChiefConversation(uid).catch((err) =>
                    pushToast('error', err instanceof Error ? err.message : 'Could not clear thread.'),
                  );
                }
              }}
              onOpenTaskByRef={handleOpenTaskByRef}
              onCollapseDesktop={() => setChiefDockCollapsed(true)}
              inputRef={chiefInputRef}
            />
          </div>
        )}

        {/* Mobile Bottom Sheet / Tablet Slide-Over Chief of Staff Dock */}
        {mobileDockOpen && (
          <div
            className="lg:hidden fixed inset-0 z-40 bg-[#111318]/40 backdrop-blur-[1px] flex items-end sm:items-stretch sm:justify-end"
            onClick={(e) => {
              if (e.target === e.currentTarget) setMobileDockOpen(false);
            }}
          >
            <div className="w-full sm:max-w-md h-[92dvh] sm:h-full bg-white shadow-2xl rounded-t-2xl sm:rounded-none overflow-hidden flex flex-col">
              <div className="sm:hidden pt-2.5 pb-1 flex justify-center bg-white shrink-0">
                <span className="w-10 h-1 rounded-full bg-[#D1D5DB]" aria-hidden="true" />
              </div>
              <div className="flex-1 min-h-0">
                <ChiefDock
                  messages={messages}
                  tasks={tasks}
                  activeWorkerCount={Object.keys(activeWorkerTaskIds).length}
                  streamingText={chiefStreamText}
                  activeTools={chiefActiveTools}
                  busy={chiefBusy}
                  errorText={chiefError}
                  draftPrompt={chiefDraft}
                  chiefModelLabel={chiefModelLabel}
                  chiefRoleLabel={chiefRoleLabel}
                  pendingApprovals={chiefPendingApprovals}
                  pendingStepUps={chiefPendingStepUps}
                  onRespondMcpApproval={handleRespondMcpApproval}
                  onAuthorizeMcpStepUp={handleAuthorizeMcpStepUp}
                  onDismissMcpStepUp={handleDismissMcpStepUp}
                  onDraftChange={setChiefDraft}
                  onSend={handleSendToChief}
                  onRetryLast={
                    lastFailedChiefText
                      ? () => void handleSendToChief(lastFailedChiefText)
                      : undefined
                  }
                  onStopStreaming={handleStopChiefStreaming}
                  onResetThread={() => {
                    if (uid) {
                      lastBoardHashRef.current = '';
                      lastDateKeyRef.current = '';
                      void clearChiefConversation(uid).catch((err) =>
                        pushToast('error', err instanceof Error ? err.message : 'Could not clear thread.'),
                      );
                    }
                  }}
                  onOpenTaskByRef={handleOpenTaskByRef}
                  onCloseMobile={() => setMobileDockOpen(false)}
                  inputRef={chiefInputRef}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add Backlog Task Modal */}
      {newTaskOpen && (
        <Suspense fallback={null}>
          <NewTaskModal
            open={newTaskOpen}
            defaultPriority={workspaceSettings.defaultPriority}
            onClose={() => setNewTaskOpen(false)}
            onSubmit={handleAddBacklogTask}
          />
        </Suspense>
      )}

      {/* Admin Settings Modal */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <AdminSettingsModal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            userEmail={user.email}
            userId={user.uid}
            userEmailVerified={user.emailVerified}
            displayName={profile?.displayName || user.displayName || 'Workspace Owner'}
            settings={workspaceSettings}
            agentOverrides={agentOverrides}
            mcpConnectors={mcpConnectorDTOs}
            taskCount={tasks.length}
            doneCount={tasks.filter((t) => t.column === 'done').length}
            messageCount={messages.length}
            getIdToken={handleGetIdToken}
            onSaveSettings={async (nextDisplayName, nextSettings) => {
              await saveWorkspaceSettings(user.uid, nextSettings);
              if (nextDisplayName !== (profile?.displayName || '')) {
                await updateProfileDisplayName(user.uid, nextDisplayName);
                setProfile((prev) => (prev ? { ...prev, displayName: nextDisplayName } : prev));
              }
              setWorkspaceSettings(nextSettings);
            }}
            onSaveAgentOverride={async (override) => {
              await saveAgentOverride(user.uid, override);
              setAgentOverrides((prev) => ({ ...prev, [override.actorId]: override }));
            }}
            onResetAgentOverride={async (actorId) => {
              await deleteAgentOverride(user.uid, actorId);
              setAgentOverrides((prev) => {
                const next = { ...prev };
                delete next[actorId];
                return next;
              });
            }}
            onSaveMcpConnector={async (connector) => {
              await saveMcpConnector(user.uid, connector);
            }}
            onToggleMcpConnectorEnabled={async (connectorId, enabled) => {
              await toggleMcpConnectorEnabled(user.uid, connectorId, enabled);
            }}
            onUpdateMcpConnectorScope={async (
              connectorId: string,
              agentScopeMode: McpAgentScopeMode,
              scopedActors: ActorId[],
            ) => {
              await updateMcpConnectorScope(user.uid, connectorId, agentScopeMode, scopedActors);
            }}
            onDeleteMcpConnector={async (connectorId) => {
              await deleteMcpConnector(user.uid, connectorId);
            }}
            onResetConversation={async () => {
              await clearChiefConversation(user.uid);
              lastBoardHashRef.current = '';
              lastDateKeyRef.current = '';
            }}
            onClearDoneTasks={async () => {
              const doneTasks = tasks.filter((t) => t.column === 'done');
              const token = await user.getIdToken();
              for (const doneTask of doneTasks) {
                await deleteTaskDoc(user.uid, doneTask.id);
                try {
                  await fetch(`/api/workspace/${encodeURIComponent(doneTask.id)}`, {
                    method: 'DELETE',
                    headers: { Authorization: `Bearer ${token}` },
                  });
                } catch {
                  // best-effort cleanup of temp sandbox folder
                }
              }
            }}
            onSeedBoard={async () => {
              await seedSampleBoard(user.uid);
            }}
            onExportWorkspace={() => {
              const payload = {
                exportedAt: new Date().toISOString(),
                workspace: profile?.displayName || user.displayName || 'Dispatch',
                settings: workspaceSettings,
                agentOverrides,
                mcpConnectors: mcpConnectorDTOs,
                tasks: tasks.map(toBoardTaskDTO),
                messages: messages.map((m) => ({
                  role: m.role,
                  content: m.content,
                  actions: m.actions,
                })),
              };
              const blob = new Blob([JSON.stringify(payload, null, 2)], {
                type: 'application/json',
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `dispatch-workspace-${new Date().toISOString().slice(0, 10)}.json`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
              pushToast('success', 'Workspace exported.');
            }}
          />
        </Suspense>
      )}

      {/* Task & Actor Deliverable Inspector */}
      {selectedTask && (
        <Suspense fallback={null}>
          <TaskInspectorDrawer
            task={selectedTask}
            userId={user.uid}
            getIdToken={handleGetIdToken}
            isRunning={Boolean(activeWorkerTaskIds[selectedTask.id])}
            liveStreamText={liveTranscripts[selectedTask.id] ?? ''}
            activeWorkerId={activeWorkerTaskIds[selectedTask.id]}
            logRefreshKey={taskLogRefreshMap[selectedTask.id] ?? 0}
            hasPrev={selectedIndex > 0}
            hasNext={selectedIndex >= 0 && selectedIndex < orderedNavTasks.length - 1}
            onSelectPrev={() => {
              if (selectedIndex > 0) {
                setSelectedTaskId(orderedNavTasks[selectedIndex - 1].id);
              }
            }}
            onSelectNext={() => {
              if (selectedIndex >= 0 && selectedIndex < orderedNavTasks.length - 1) {
                setSelectedTaskId(orderedNavTasks[selectedIndex + 1].id);
              }
            }}
            onClose={() => setSelectedTaskId(null)}
            onAskElena={handleAskElenaAboutTask}
            onMoveTask={handleMoveTask}
            onUpdateDetails={handleUpdateTaskDetails}
            onStopWorker={handleStopWorker}
            onResumeWorker={handleResumeWorker}
            pendingApprovals={selectedTaskPendingApprovals}
            pendingStepUps={selectedTaskPendingStepUps}
            onRespondMcpApproval={handleRespondMcpApproval}
            onAuthorizeMcpStepUp={handleAuthorizeMcpStepUp}
            onDismissMcpStepUp={handleDismissMcpStepUp}
            onDelete={async (taskId) => {
              try {
                await deleteTaskDoc(user.uid, taskId);
                try {
                  const token = await user.getIdToken();
                  await fetch(`/api/workspace/${encodeURIComponent(taskId)}`, {
                    method: 'DELETE',
                    headers: { Authorization: `Bearer ${token}` },
                  });
                } catch {
                  // workspace cleanup best-effort
                }
                pushToast('success', 'Card deleted.');
              } catch (err) {
                pushToast('error', err instanceof Error ? err.message : 'Could not delete card.');
                throw err;
              }
            }}
          />
        </Suspense>
      )}

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
