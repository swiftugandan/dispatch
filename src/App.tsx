import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { LogOut, MessageSquare, PanelRightOpen, Plus } from 'lucide-react';
import { ActorAvatar } from './components/ActorAvatar';
import { ActorStage } from './components/ActorStage';
import { ChiefDock } from './components/ChiefDock';
import { KanbanBoard } from './components/KanbanBoard';
import { TaskListView } from './components/TaskListView';
import { NewTaskModal, TaskInspectorDrawer } from './components/TaskModals';
import { WorkspaceToolbar, type WorkspaceViewMode } from './components/WorkspaceToolbar';
import { auth, db, googleProvider, handleFirestoreError, OperationType, testConnection } from './lib/firebase';
import { streamSsePost } from './lib/sse';
import {
  appendTaskLog,
  clearChiefConversation,
  createTaskDoc,
  deleteTaskDoc,
  ensureUserProfile,
  loadChunkedCheckpoint,
  moveTaskColumn,
  saveChiefMessage,
  saveChunkedCheckpoint,
  seedSampleBoard,
  updateTaskAssignment,
  updateTaskDetails,
  updateTaskProgress,
  type StoredMessage,
  type StoredProfile,
  type StoredTask,
} from './lib/store';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  type ActorId,
  type BoardTaskDTO,
  type ChiefBoardMutation,
  type ColumnId,
  type PriorityLevel,
  type WorkerActorId,
  type WorkerReportDTO,
} from './shared/types';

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
  let maxNum = 0;
  for (const t of existing) {
    const match = t.code.match(/(\d+)$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `D-${String(maxNum + 1).padStart(2, '0')}`;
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
  const [logRefreshKey, setLogRefreshKey] = useState(0);

  // Chief of Staff live streaming state
  const [chiefDraft, setChiefDraft] = useState('');
  const [chiefBusy, setChiefBusy] = useState(false);
  const [chiefStreamText, setChiefStreamText] = useState('');
  const [chiefActiveTools, setChiefActiveTools] = useState<string[]>([]);
  const [chiefError, setChiefError] = useState<string | null>(null);

  // Live Worker Actors execution state
  const [activeWorkerTaskIds, setActiveWorkerTaskIds] = useState<Record<string, WorkerActorId>>({});
  const [liveCaptions, setLiveCaptions] = useState<Record<string, string>>({});
  const [liveTranscripts, setLiveTranscripts] = useState<Record<string, string>>({});

  const tasksRef = useRef<StoredTask[]>([]);
  const activeWorkersRef = useRef<Set<string>>(new Set());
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
    return () => {
      if (reportDrainTimerRef.current !== null) {
        window.clearTimeout(reportDrainTimerRef.current);
      }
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
      limit(50),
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
        handleFirestoreError(error, OperationType.LIST, tasksPath);
      },
    );

    const msgsPath = `users/${uid}/messages`;
    const msgsQuery = query(
      collection(db, 'users', uid, 'messages'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'asc'),
      limit(80),
    );
    const unsubMsgs = onSnapshot(
      msgsQuery,
      (snap) => {
        const rows: StoredMessage[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<StoredMessage, 'id'>),
        }));
        setMessages(rows);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, msgsPath);
      },
    );

    return () => {
      active = false;
      unsubTasks();
      unsubMsgs();
    };
  }, [authReady, uid, user]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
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
      if (!uid) return;
      if (activeWorkersRef.current.has(taskSnapshot.id)) return;

      activeWorkersRef.current.add(taskSnapshot.id);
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
        setLogRefreshKey((k) => k + 1);

        const existingCheckpoint = await loadChunkedCheckpoint(uid, `worker_${taskSnapshot.id}`).catch(
          () => null,
        );
        const idToken = user ? await user.getIdToken() : '';

        let hadError = false;
        let errorMessage = '';

        await streamSsePost(
          '/api/agent/run',
          {
            task: taskSnapshot,
            actorId,
            checkpoint: existingCheckpoint,
            boardTasks: tasksRef.current.map(toBoardTaskDTO),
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
              await appendTaskLog(uid, taskSnapshot.id, {
                actorId,
                kind: 'tool',
                title: label.slice(0, 120),
                detail:
                  name === 'submit_deliverable'
                    ? String(inputObj?.summary ?? 'Saved deliverable for Elena to review.')
                    : name === 'write_file'
                      ? `Saved ${String(inputObj?.path ?? '')} (${String(inputObj?.content ?? '').length} chars)`
                      : name === 'run_code'
                        ? `Language: ${String(inputObj?.language ?? '')}${inputObj?.filename ? ` · ${String(inputObj.filename)}` : ''}`
                        : JSON.stringify(inputObj ?? {}).slice(0, 1000),
              });
              setLogRefreshKey((k) => k + 1);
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
              setLogRefreshKey((k) => k + 1);
            } else if (type === 'deliverable' && typeof event.deliverable === 'string') {
              deliverableCaptured = event.deliverable;
            } else if (type === 'error') {
              hadError = true;
              errorMessage = String(event.message ?? 'Agent run failed.');
            } else if (type === 'done') {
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
                  String(event.model ?? 'gemini-helium'),
                ).catch((e) => console.warn('Worker checkpoint save failed:', e));
              }
            }
          },
          undefined,
          idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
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
          setLogRefreshKey((k) => k + 1);
          enqueueWorkerReport({
            taskId: taskSnapshot.id,
            code: taskSnapshot.code,
            title: taskSnapshot.title,
            actorId,
            actorName: ACTOR_ROSTER[actorId].name,
            actorRole: ACTOR_ROSTER[actorId].role,
            outcome: 'failed',
            summary: errorMessage.slice(0, 240),
            deliverablePreview: '',
            filesCreated: Array.from(createdFiles),
            errorMessage,
            revisionCount: taskSnapshot.revisionCount,
          });
        } else {
          const finalDeliverable = deliverableCaptured || streamTranscript.slice(0, 24000);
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
          await appendTaskLog(uid, taskSnapshot.id, {
            actorId,
            kind: 'status',
            title: 'Reported back to Elena',
            detail: summaryLine,
          });
          setLogRefreshKey((k) => k + 1);
          enqueueWorkerReport({
            taskId: taskSnapshot.id,
            code: taskSnapshot.code,
            title: taskSnapshot.title,
            actorId,
            actorName: ACTOR_ROSTER[actorId].name,
            actorRole: ACTOR_ROSTER[actorId].role,
            outcome: 'submitted',
            summary: summaryLine,
            deliverablePreview: finalDeliverable.slice(0, 1800),
            filesCreated: Array.from(createdFiles),
            revisionCount: taskSnapshot.revisionCount,
          });
        }
      } catch (err) {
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
        enqueueWorkerReport({
          taskId: taskSnapshot.id,
          code: taskSnapshot.code,
          title: taskSnapshot.title,
          actorId,
          actorName: ACTOR_ROSTER[actorId].name,
          actorRole: ACTOR_ROSTER[actorId].role,
          outcome: 'failed',
          summary: msg.slice(0, 240),
          deliverablePreview: '',
          filesCreated: Array.from(createdFiles),
          errorMessage: msg,
          revisionCount: taskSnapshot.revisionCount,
        });
      } finally {
        activeWorkersRef.current.delete(taskSnapshot.id);
        setActiveWorkerTaskIds((prev) => {
          const next = { ...prev };
          delete next[taskSnapshot.id];
          return next;
        });
      }
    },
    [uid, user, enqueueWorkerReport],
  );

  // Core Chief of Staff turn executor (supports human messages and automatic worker reports)
  const executeChiefTurn = useCallback(
    async (
      turnInput:
        | { kind: 'human'; text: string }
        | { kind: 'worker_report'; reports: WorkerReportDTO[] },
    ) => {
      if (!uid || chiefBusyRef.current) return;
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
      if (!isAutoReport) setChiefDraft('');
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
        const chiefCheckpoint = await loadChunkedCheckpoint(uid, 'chief').catch(() => null);
        const currentSnapshot = tasksRef.current.map(toBoardTaskDTO);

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
              }
            : {
                kind: 'human',
                message: trimmedHuman,
                tasks: currentSnapshot,
                checkpoint: chiefCheckpoint,
                lastBoardHash: lastBoardHashRef.current,
                lastDateKey: lastDateKeyRef.current,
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
                const newId = await createTaskDoc(uid, {
                  code: m.code,
                  title: m.title,
                  description: m.description,
                  priority: m.priority,
                  column: m.column,
                  assigneeId: m.assigneeId,
                  chiefNotes: m.chiefNotes,
                  liveStatus:
                    m.assigneeId === 'none'
                      ? 'Queued in backlog'
                      : m.dispatchImmediately
                        ? `${ACTOR_ROSTER[m.assigneeId].name} starting…`
                        : `Assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
                });
                tempIdToRealId.set(m.tempId, newId);
                await appendTaskLog(uid, newId, {
                  actorId: 'elena',
                  kind: 'assignment',
                  title:
                    m.assigneeId === 'none'
                      ? 'Created card in backlog'
                      : `Created & assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
                  detail: m.chiefNotes || m.description,
                });
                if (m.dispatchImmediately && m.assigneeId !== 'none') {
                  toDispatch.push({
                    actorId: m.assigneeId,
                    task: {
                      id: newId,
                      code: m.code,
                      title: m.title,
                      description: m.description,
                      column: 'in_progress',
                      priority: m.priority,
                      assigneeId: m.assigneeId,
                      liveStatus: `${ACTOR_ROSTER[m.assigneeId].name} starting…`,
                      deliverable: '',
                      chiefNotes: m.chiefNotes,
                      revisionCount: 0,
                      order: currentSnapshot.length + 1,
                    },
                  });
                }
              } else if (m.type === 'assign_task') {
                const realId = tempIdToRealId.get(m.taskId) ?? m.taskId;
                const existing = tasksRef.current.find((t) => t.id === realId || t.code === realId);
                if (existing) {
                  await updateTaskAssignment(uid, existing.id, {
                    column: m.column,
                    assigneeId: m.assigneeId,
                    chiefNotes: m.chiefNotes,
                    liveStatus: m.liveStatus,
                  });
                  await appendTaskLog(uid, existing.id, {
                    actorId: 'elena',
                    kind: 'assignment',
                    title: `Assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
                    detail: m.chiefNotes,
                  });
                  if (m.dispatchImmediately) {
                    toDispatch.push({
                      actorId: m.assigneeId,
                      task: {
                        ...toBoardTaskDTO(existing),
                        column: 'in_progress',
                        assigneeId: m.assigneeId,
                        chiefNotes: m.chiefNotes,
                      },
                    });
                  }
                }
              } else if (m.type === 'move_task') {
                const realId = tempIdToRealId.get(m.taskId) ?? m.taskId;
                const existing = tasksRef.current.find((t) => t.id === realId || t.code === realId);
                if (existing) {
                  await moveTaskColumn(uid, existing.id, m.column, m.liveStatus, existing.order);
                  await appendTaskLog(uid, existing.id, {
                    actorId: 'elena',
                    kind: 'status',
                    title: `Moved to ${m.column.replace(/_/g, ' ')}`,
                    detail: m.chiefNotes ?? m.liveStatus,
                  });
                }
              } else if (m.type === 'review_task') {
                const realId = tempIdToRealId.get(m.taskId) ?? m.taskId;
                const existing = tasksRef.current.find((t) => t.id === realId || t.code === realId);
                if (existing) {
                  const targetActor: WorkerActorId =
                    m.assigneeId ?? (existing.assigneeId !== 'none' ? existing.assigneeId : 'devon');
                  // Prevent infinite auto-revision ping-pong: max 1 automatic redispatch per card.
                  const allowAutoRedispatch = !isAutoReport || existing.revisionCount < 1;
                  const shouldRedispatch = Boolean(m.redispatch) && allowAutoRedispatch;
                  const nextCol =
                    m.verdict === 'approve'
                      ? 'done'
                      : shouldRedispatch
                        ? 'in_progress'
                        : isAutoReport
                          ? 'in_review'
                          : 'assigned';
                  await updateTaskAssignment(uid, existing.id, {
                    column: nextCol,
                    assigneeId: m.verdict === 'approve' ? existing.assigneeId : targetActor,
                    chiefNotes: m.chiefNotes,
                    liveStatus:
                      m.verdict === 'approve'
                        ? 'Approved by Elena'
                        : shouldRedispatch
                          ? 'Revision dispatched by Elena'
                          : 'Revision notes from Elena',
                    revisionCount:
                      m.verdict === 'revise' ? existing.revisionCount + 1 : existing.revisionCount,
                  });
                  await appendTaskLog(uid, existing.id, {
                    actorId: 'elena',
                    kind: 'review',
                    title: m.verdict === 'approve' ? 'Approved to Done' : 'Requested revision',
                    detail: m.chiefNotes,
                  });
                  if (m.verdict === 'revise' && shouldRedispatch) {
                    toDispatch.push({
                      actorId: targetActor,
                      task: {
                        ...toBoardTaskDTO(existing),
                        column: 'in_progress',
                        assigneeId: targetActor,
                        chiefNotes: m.chiefNotes,
                        revisionCount: existing.revisionCount + 1,
                      },
                    });
                  }
                }
              }
              setLogRefreshKey((k) => k + 1);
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
        scheduleReportDrain();
      }
    },
    [uid, dispatchWorkerAgent, scheduleReportDrain],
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
    await moveTaskColumn(
      uid,
      taskId,
      targetColumn,
      `Moved to ${COLUMN_LABELS[targetColumn]}`,
      targetOrder,
    );
    await appendTaskLog(uid, taskId, {
      actorId: 'elena',
      kind: 'status',
      title: `Moved to ${COLUMN_LABELS[targetColumn]}`,
      detail: `Card dragged manually from ${COLUMN_LABELS[existing.column]}.`,
    }).catch(() => {});
    setLogRefreshKey((k) => k + 1);
  };

  const handleUpdateTaskDetails = async (
    taskId: string,
    updates: { title: string; description: string; priority: PriorityLevel },
  ) => {
    if (!uid) return;
    await updateTaskDetails(uid, taskId, updates);
    setLogRefreshKey((k) => k + 1);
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
  }, [user, newTaskOpen, selectedTaskId]);

  const handleGetIdToken = useCallback(async () => {
    if (!user) throw new Error('Not signed in.');
    return user.getIdToken();
  }, [user]);

  // Auth loading state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center">
        <p className="text-sm text-[#6B7280]">Loading Dispatch…</p>
      </div>
    );
  }

  // Unauthenticated Landing Gate
  if (!user) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex flex-col">
        <header className="px-6 py-4 flex items-center justify-between gap-8 border-b border-[#E2E5E9] bg-white">
          <span className="font-display text-[17px] font-bold tracking-tight text-[#111318] whitespace-nowrap shrink-0">
            Dispatch
          </span>
          <button
            type="button"
            disabled={signingIn}
            onClick={handleSignIn}
            className="px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer"
          >
            {signingIn ? 'Signing in…' : 'Sign in with Google'}
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center px-6 py-16">
          <div className="max-w-3xl w-full text-center">
            <div className="flex items-center justify-center gap-3 sm:gap-5 mb-9 flex-wrap">
              {(['sora', 'marcus', 'elena', 'devon', 'nadia'] as ActorId[]).map((actorId) => {
                const meta = ACTOR_ROSTER[actorId];
                const isChief = actorId === 'elena';
                return (
                  <div key={actorId} className="flex flex-col items-center gap-2">
                    <ActorAvatar actorId={actorId} size={isChief ? 'lg' : 'md'} />
                    <div className="text-center leading-tight">
                      <div className="text-[12.5px] font-semibold text-[#111318]">{meta.name}</div>
                      <div className="text-[11px] text-[#6B7280]">{meta.role}</div>
                    </div>
                  </div>
                );
              })}
            </div>

            <h1
              className="font-display font-bold tracking-tight text-[#111318] mx-auto max-w-2xl"
              style={{ fontSize: 'clamp(2rem, 4vw, 3rem)', textWrap: 'balance', lineHeight: 1.12 }}
            >
              One Chief of Staff. A full board of working agents.
            </h1>

            <p className="mt-4 text-[15.5px] text-[#4B5563] max-w-xl mx-auto leading-relaxed">
              Drop work into Backlog and talk solely with Elena. She delegates cards to Sora,
              Marcus, Devon, and Nadia, streams their tool loops live across the Kanban board, and
              persists every session checkpoint to Firestore.
            </p>

            <div className="mt-8 flex flex-col items-center gap-3">
              <button
                type="button"
                disabled={signingIn}
                onClick={handleSignIn}
                className="px-6 py-3 text-[14px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {signingIn ? 'Opening Google Sign-In…' : 'Open your workspace'}
              </button>
              {authError && <p className="text-[12.5px] text-[#B91C1C] max-w-sm">{authError}</p>}
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-[#F6F7F8] overflow-hidden">
      {/* Top Bar Contract: single clean row, 3 balanced zones */}
      <header className="px-5 h-14 bg-white border-b border-[#E2E5E9] flex items-center justify-between gap-8 shrink-0">
        <span className="font-display text-[17px] font-bold tracking-tight text-[#111318] whitespace-nowrap shrink-0">
          Dispatch
        </span>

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

        <div className="flex items-center gap-2 shrink-0">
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
            className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Elena
          </button>

          <button
            type="button"
            onClick={() => setNewTaskOpen(true)}
            title="New task (N)"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            New task
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="p-2 text-[#6B7280] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors shrink-0 cursor-pointer"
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
              onDraftChange={setChiefDraft}
              onSend={handleSendToChief}
              onStopStreaming={handleStopChiefStreaming}
              onResetThread={() => {
                if (uid) {
                  lastBoardHashRef.current = '';
                  lastDateKeyRef.current = '';
                  void clearChiefConversation(uid);
                }
              }}
              onOpenTaskByRef={handleOpenTaskByRef}
              onCollapseDesktop={() => setChiefDockCollapsed(true)}
              inputRef={chiefInputRef}
            />
          </div>
        )}

        {/* Mobile / Tablet Slide-Over Chief of Staff Dock */}
        {mobileDockOpen && (
          <div className="lg:hidden fixed inset-0 z-40 bg-[#111318]/30 flex justify-end">
            <div className="w-full max-w-md h-full bg-white shadow-xl">
              <ChiefDock
                messages={messages}
                tasks={tasks}
                activeWorkerCount={Object.keys(activeWorkerTaskIds).length}
                streamingText={chiefStreamText}
                activeTools={chiefActiveTools}
                busy={chiefBusy}
                errorText={chiefError}
                draftPrompt={chiefDraft}
                onDraftChange={setChiefDraft}
                onSend={handleSendToChief}
                onStopStreaming={handleStopChiefStreaming}
                onResetThread={() => {
                  if (uid) {
                  lastBoardHashRef.current = '';
                  lastDateKeyRef.current = '';
                  void clearChiefConversation(uid);
                }
                }}
                onOpenTaskByRef={handleOpenTaskByRef}
                onCloseMobile={() => setMobileDockOpen(false)}
                inputRef={chiefInputRef}
              />
            </div>
          </div>
        )}
      </div>

      {/* Add Backlog Task Modal */}
      <NewTaskModal
        open={newTaskOpen}
        onClose={() => setNewTaskOpen(false)}
        onSubmit={handleAddBacklogTask}
      />

      {/* Task & Actor Deliverable Inspector */}
      <TaskInspectorDrawer
        task={selectedTask}
        userId={user.uid}
        getIdToken={handleGetIdToken}
        isRunning={selectedTask ? Boolean(activeWorkerTaskIds[selectedTask.id]) : false}
        liveStreamText={selectedTask ? liveTranscripts[selectedTask.id] ?? '' : ''}
        activeWorkerId={selectedTask ? activeWorkerTaskIds[selectedTask.id] : undefined}
        logRefreshKey={logRefreshKey}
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
        onUpdateDetails={handleUpdateTaskDetails}
        onDelete={async (taskId) => {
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
        }}
      />
    </div>
  );
}
