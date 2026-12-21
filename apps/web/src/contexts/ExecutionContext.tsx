import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { followRun, type RunEvent, type RunSource } from '../lib/execution/runStream';
import { fetchActiveChiefTurn, stopChiefTurn, stopSpecialistRun } from '../lib/projectsApi';
import { clearChiefConversation, fetchActiveRuns, type StoredTask } from '../lib/store';
import { formatToolActionLabel } from '../lib/workspaceHelpers';
import {
  ACTOR_ROSTER,
  formatWorkerToolStart,
  type BoardTaskDTO,
  type McpApprovalRequestEvent,
  type McpDriftEvent,
  type McpStepUpEvent,
  type WorkerActorId,
} from '@dispatch/contracts';
import { useMcpGovernance } from './McpGovernanceContext';
import { useToast } from './ToastContext';
import { useWorkspaceData, type BoardEvent } from './WorkspaceDataContext';

export interface ExecutionActionsContextValue {
  chiefBusy: boolean;
  activeWorkerTaskIds: Record<string, WorkerActorId>;
  setChiefDraft: (val: string) => void;
  sendToChief: (text: string) => Promise<void>;
  stopChiefStreaming: () => void;
  resetChiefThread: () => Promise<void>;
  dispatchWorkerAgent: (taskSnapshot: BoardTaskDTO, actorId: WorkerActorId) => Promise<void>;
  resumeWorker: (task: StoredTask) => void;
  stopWorker: (taskId: string) => void;
}

export interface ChiefStreamContextValue {
  chiefDraft: string;
  chiefBusy: boolean;
  chiefStreamText: string;
  chiefActiveTools: string[];
  chiefError: string | null;
  lastFailedChiefText: string | null;
}

export interface WorkerStreamContextValue {
  liveCaptions: Record<string, string>;
  liveTranscripts: Record<string, string>;
}

const ExecutionActionsContext = createContext<ExecutionActionsContextValue | null>(null);
const ChiefStreamContext = createContext<ChiefStreamContextValue | null>(null);
const WorkerStreamContext = createContext<WorkerStreamContextValue | null>(null);

interface FollowedRun {
  runId: string | null;
  taskId: string;
  controller: AbortController;
}

/**
 * Shows the turns that run on the server. Specialists and Elena work in durable workflows that
 * keep going without a browser; this provider starts turns on request and follows the event
 * stream of every turn of this owner, wherever it was started, so each open tab shows the same
 * live state.
 */
export function ExecutionProvider({ children }: { children: ReactNode }) {
  const { pushToast } = useToast();
  const { uid, tasks, tasksRef, settingsRef, bumpTaskLogRefresh, refreshBoard, subscribeBoardEvents } =
    useWorkspaceData();
  const { enqueueApproval, clearApprovalsForTask, clearChiefApprovals, enqueueStepUp } = useMcpGovernance();

  const [chiefDraft, setChiefDraft] = useState('');
  const [chiefTurnId, setChiefTurnId] = useState<string | null>(null);
  const [chiefStreamText, setChiefStreamText] = useState('');
  const [chiefActiveTools, setChiefActiveTools] = useState<string[]>([]);
  const [chiefError, setChiefError] = useState<string | null>(null);
  const [lastFailedChiefText, setLastFailedChiefText] = useState<string | null>(null);
  const chiefBusy = chiefTurnId !== null;

  const [followedWorkers, setFollowedWorkers] = useState<Record<string, WorkerActorId>>({});
  const [serverActiveWorkers, setServerActiveWorkers] = useState<Record<string, WorkerActorId>>({});
  const activeWorkerTaskIds = useMemo(
    () => ({ ...serverActiveWorkers, ...followedWorkers }),
    [serverActiveWorkers, followedWorkers],
  );
  const [liveCaptions, setLiveCaptions] = useState<Record<string, string>>({});
  const [liveTranscripts, setLiveTranscripts] = useState<Record<string, string>>({});

  const workerRunsRef = useRef<Map<string, FollowedRun>>(new Map());
  const chiefRunRef = useRef<{ turnId: string | null; controller: AbortController } | null>(null);
  const syncActiveRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const workers = workerRunsRef.current;
    return () => {
      chiefRunRef.current?.controller.abort();
      for (const run of workers.values()) run.controller.abort();
      workers.clear();
    };
  }, []);

  const setCaption = useCallback((taskId: string, caption: string) => {
    setLiveCaptions((prev) => (prev[taskId] === caption ? prev : { ...prev, [taskId]: caption }));
  }, []);

  // --- Specialist turns -------------------------------------------------------------------

  const followWorker = useCallback(
    (taskId: string, actorId: WorkerActorId, source: RunSource) => {
      const existing = workerRunsRef.current.get(taskId);
      if (existing && (source.kind === 'start' || existing.runId === source.runId || existing.runId === null)) return;
      existing?.controller.abort();

      const controller = new AbortController();
      const run: FollowedRun = { runId: source.kind === 'join' ? source.runId : null, taskId, controller };
      workerRunsRef.current.set(taskId, run);
      setFollowedWorkers((prev) => ({ ...prev, [taskId]: actorId }));
      setCaption(taskId, `${ACTOR_ROSTER[actorId].name} is starting…`);
      setLiveTranscripts((prev) => ({ ...prev, [taskId]: '' }));

      const code = () => tasksRef.current.find((t) => t.id === taskId)?.code ?? 'the task';
      let transcript = '';
      const onEvent = (event: RunEvent) => {
        const type = event.type;
        if (type === 'status' && typeof event.status === 'string') {
          setCaption(taskId, event.status);
        } else if (type === 'text_delta' && typeof event.delta === 'string') {
          transcript += event.delta;
          const lastLine = transcript.trim().split('\n').pop() ?? '';
          if (lastLine) setCaption(taskId, lastLine.slice(0, 120));
          setLiveTranscripts((prev) => ({ ...prev, [taskId]: transcript.slice(-4000) }));
        } else if (type === 'tool_start') {
          setCaption(taskId, formatWorkerToolStart(String(event.name ?? 'tool'), event.input as Record<string, unknown>).label);
        } else if (type === 'steered') {
          setCaption(taskId, 'Adjusted direction from Elena');
        } else if (type === 'mcp_approval' && event.approval) {
          const approval = event.approval as McpApprovalRequestEvent;
          enqueueApproval(approval);
          setCaption(taskId, `Approval needed: ${approval.connectorName} · ${approval.toolName}`);
          pushToast('info', `${ACTOR_ROSTER[actorId].name} needs approval for ${approval.connectorName} (${code()}).`);
        } else if (type === 'mcp_progress') {
          const message =
            typeof event.message === 'string' && event.message.trim()
              ? event.message.trim()
              : `Running ${String(event.toolName ?? 'tool')}…`;
          setCaption(taskId, `${String(event.connectorName ?? 'MCP')}: ${message}`.slice(0, 120));
        } else if (type === 'mcp_step_up' && event.stepUp) {
          const stepUp = event.stepUp as McpStepUpEvent;
          enqueueStepUp({ ...stepUp, taskId: stepUp.taskId ?? taskId });
          pushToast('info', `${stepUp.connectorName} needs additional OAuth scope (${stepUp.requiredScope || 'step-up'}).`);
        } else if (type === 'mcp_drift' && event.drift) {
          const drift = event.drift as McpDriftEvent;
          pushToast(
            'error',
            `${drift.connectorName} schema changed. Quarantined ${drift.quarantinedTools.slice(0, 3).join(', ')}; re-discover it in Connectors.`,
          );
        } else if (type === 'error' && typeof event.message === 'string') {
          setCaption(taskId, `Stopped: ${event.message.slice(0, 110)}`);
        }
      };

      void followRun(source, {
        signal: controller.signal,
        onEvent,
        onRunId: (runId) => {
          run.runId = runId;
        },
      })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            pushToast('error', err instanceof Error ? err.message : `Could not start work on ${code()}.`);
          }
        })
        .finally(() => {
          if (workerRunsRef.current.get(taskId) !== run) return;
          workerRunsRef.current.delete(taskId);
          setFollowedWorkers((prev) => {
            const next = { ...prev };
            delete next[taskId];
            return next;
          });
          clearApprovalsForTask(taskId);
          bumpTaskLogRefresh(taskId);
          void refreshBoard();
        });
    },
    [tasksRef, setCaption, enqueueApproval, enqueueStepUp, clearApprovalsForTask, bumpTaskLogRefresh, refreshBoard, pushToast],
  );

  const dispatchWorkerAgent = useCallback(
    async (taskSnapshot: BoardTaskDTO, actorId: WorkerActorId) => {
      if (!uid) return;
      followWorker(taskSnapshot.id, actorId, {
        kind: 'start',
        url: '/api/agent/run',
        body: { taskId: taskSnapshot.id, actorId, model: settingsRef.current.workerModel },
      });
    },
    [uid, followWorker, settingsRef],
  );

  const resumeWorker = useCallback(
    (task: StoredTask) => {
      if (task.assigneeId === 'none') return;
      pushToast('info', `Restarting ${ACTOR_ROSTER[task.assigneeId].name} on ${task.code}…`);
      void dispatchWorkerAgent(task, task.assigneeId);
    },
    [dispatchWorkerAgent, pushToast],
  );

  const stopWorker = useCallback(
    (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      setCaption(taskId, 'Stopping…');
      void stopSpecialistRun(taskId)
        .then((stopped) => {
          pushToast('info', stopped ? `Stopping ${task?.code ?? 'the run'}; its progress is saved.` : 'That run had already finished.');
        })
        .catch((err: unknown) => pushToast('error', err instanceof Error ? err.message : 'Could not stop the run.'));
    },
    [tasksRef, setCaption, pushToast],
  );

  // --- Elena's turns ----------------------------------------------------------------------

  const followChief = useCallback(
    (source: RunSource, humanText: string | null) => {
      // A turn this tab follows is never swapped for another one it merely noticed.
      if (chiefRunRef.current && source.kind === 'join') return;
      chiefRunRef.current?.controller.abort();

      const controller = new AbortController();
      const run = { turnId: source.kind === 'join' ? source.runId : null, controller };
      chiefRunRef.current = run;
      setChiefTurnId(run.turnId ?? 'starting');
      setChiefStreamText('');
      setChiefActiveTools(humanText ? [] : ['Reviewing finished work']);
      setChiefError(null);

      let text = '';
      let failure: string | null = null;
      const onEvent = (event: RunEvent) => {
        const type = event.type;
        if (type === 'text_delta' && typeof event.delta === 'string') {
          text += event.delta;
          setChiefStreamText(text);
        } else if (type === 'tool_start') {
          const label = formatToolActionLabel(String(event.name ?? 'tool'), event.input as Record<string, unknown>);
          setChiefActiveTools((prev) => [...prev, label]);
        } else if (type === 'mcp_approval' && event.approval) {
          enqueueApproval(event.approval as McpApprovalRequestEvent);
        } else if (type === 'mcp_progress' || type === 'mcp_tool') {
          const label = `${String(event.connectorName ?? 'MCP')}: ${String(event.message ?? event.toolName ?? 'tool')}`.slice(0, 96);
          setChiefActiveTools((prev) => (prev[prev.length - 1] === label ? prev : [...prev.slice(-7), label]));
        } else if (type === 'mcp_step_up' && event.stepUp) {
          const stepUp = event.stepUp as McpStepUpEvent;
          enqueueStepUp({ ...stepUp, taskId: undefined });
          pushToast('info', `${stepUp.connectorName} requires additional OAuth scope (${stepUp.requiredScope || 'step-up'}).`);
        } else if (type === 'error' && typeof event.message === 'string') {
          failure = event.message;
        }
      };

      void followRun(source, {
        signal: controller.signal,
        onEvent,
        onRunId: (turnId) => {
          run.turnId = turnId;
          setChiefTurnId(turnId);
          void refreshBoard();
        },
      })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) failure = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          if (chiefRunRef.current !== run) return;
          chiefRunRef.current = null;
          setChiefTurnId(null);
          setChiefStreamText('');
          setChiefActiveTools([]);
          clearChiefApprovals();
          if (failure) {
            setChiefError(failure);
            if (humanText) setLastFailedChiefText(humanText);
          }
          void refreshBoard();
          // Another turn may have started meanwhile, such as Elena reviewing reports.
          void syncActiveRef.current?.();
        });
    },
    [enqueueApproval, enqueueStepUp, clearChiefApprovals, refreshBoard, pushToast],
  );

  const sendToChief = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!uid || !text) return;
      setChiefDraft('');
      setLastFailedChiefText(null);
      followChief({ kind: 'start', url: '/api/chief/chat', body: { message: text } }, text);
    },
    [uid, followChief],
  );

  const stopChiefStreaming = useCallback(() => {
    const turnId = chiefRunRef.current?.turnId;
    if (!turnId) return;
    void stopChiefTurn(turnId).catch((err: unknown) =>
      pushToast('error', err instanceof Error ? err.message : 'Could not stop Elena.'),
    );
  }, [pushToast]);

  const resetChiefThread = useCallback(async () => {
    if (!uid) return;
    await clearChiefConversation(uid);
    await refreshBoard();
  }, [uid, refreshBoard]);

  // --- Attaching to turns started elsewhere -----------------------------------------------

  const syncActive = useCallback(async () => {
    try {
      const [runs, chiefTurn] = await Promise.all([fetchActiveRuns(), fetchActiveChiefTurn()]);
      const next: Record<string, WorkerActorId> = {};
      for (const run of runs) {
        next[run.taskId] = run.actorId;
        followWorker(run.taskId, run.actorId, { kind: 'join', runId: run.runId });
      }
      setServerActiveWorkers((prev) => {
        const same =
          Object.keys(prev).length === Object.keys(next).length && Object.keys(next).every((k) => prev[k] === next[k]);
        return same ? prev : next;
      });
      if (chiefTurn && !chiefRunRef.current) followChief({ kind: 'join', runId: chiefTurn.turnId }, null);
    } catch {
      // Keep the last known state; the next event or tick retries.
    }
  }, [followWorker, followChief]);
  useEffect(() => {
    syncActiveRef.current = syncActive;
  }, [syncActive]);

  useEffect(() => {
    if (!uid) return;
    return subscribeBoardEvents((event: BoardEvent) => {
      if (event.type === 'stream_open') {
        void syncActive();
      } else if (event.type === 'run_started' && event.taskId && event.runId && event.actorId) {
        setServerActiveWorkers((prev) => ({ ...prev, [event.taskId!]: event.actorId as WorkerActorId }));
        followWorker(event.taskId, event.actorId as WorkerActorId, { kind: 'join', runId: event.runId });
      } else if (event.type === 'run_finished' && event.taskId) {
        setServerActiveWorkers((prev) => {
          if (!(event.taskId! in prev)) return prev;
          const next = { ...prev };
          delete next[event.taskId!];
          return next;
        });
      } else if (event.type === 'chief_turn_started' && event.runId) {
        followChief({ kind: 'join', runId: event.runId }, null);
      }
    });
  }, [uid, subscribeBoardEvents, syncActive, followWorker, followChief]);

  // A slow safety net for missed events while specialists are at work.
  const inProgressKey = useMemo(
    () =>
      tasks
        .filter((t) => t.column === 'in_progress')
        .map((t) => t.id)
        .sort()
        .join(','),
    [tasks],
  );
  useEffect(() => {
    if (!uid) return;
    void syncActive();
    if (!inProgressKey) return;
    const timer = window.setInterval(() => void syncActive(), 10_000);
    return () => window.clearInterval(timer);
  }, [uid, inProgressKey, syncActive]);

  const actionsValue = useMemo<ExecutionActionsContextValue>(
    () => ({
      chiefBusy,
      activeWorkerTaskIds,
      setChiefDraft,
      sendToChief,
      stopChiefStreaming,
      resetChiefThread,
      dispatchWorkerAgent,
      resumeWorker,
      stopWorker,
    }),
    [chiefBusy, activeWorkerTaskIds, sendToChief, stopChiefStreaming, resetChiefThread, dispatchWorkerAgent, resumeWorker, stopWorker],
  );

  const chiefStreamValue = useMemo<ChiefStreamContextValue>(
    () => ({ chiefDraft, chiefBusy, chiefStreamText, chiefActiveTools, chiefError, lastFailedChiefText }),
    [chiefDraft, chiefBusy, chiefStreamText, chiefActiveTools, chiefError, lastFailedChiefText],
  );

  const workerStreamValue = useMemo<WorkerStreamContextValue>(
    () => ({ liveCaptions, liveTranscripts }),
    [liveCaptions, liveTranscripts],
  );

  return (
    <ExecutionActionsContext.Provider value={actionsValue}>
      <ChiefStreamContext.Provider value={chiefStreamValue}>
        <WorkerStreamContext.Provider value={workerStreamValue}>{children}</WorkerStreamContext.Provider>
      </ChiefStreamContext.Provider>
    </ExecutionActionsContext.Provider>
  );
}

export function useExecutionActions(): ExecutionActionsContextValue {
  const ctx = useContext(ExecutionActionsContext);
  if (!ctx) throw new Error('useExecutionActions must be used within ExecutionProvider');
  return ctx;
}

export function useChiefStream(): ChiefStreamContextValue {
  const ctx = useContext(ChiefStreamContext);
  if (!ctx) throw new Error('useChiefStream must be used within ExecutionProvider');
  return ctx;
}

export function useWorkerStream(): WorkerStreamContextValue {
  const ctx = useContext(WorkerStreamContext);
  if (!ctx) throw new Error('useWorkerStream must be used within ExecutionProvider');
  return ctx;
}
