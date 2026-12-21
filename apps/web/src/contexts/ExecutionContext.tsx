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
import { runChiefExecution, type ChiefTurnInput } from '../lib/execution/chiefRunner';
import { runWorkerExecution } from '../lib/execution/workerRunner';
import { clearChiefConversation, fetchActiveRuns, type StoredTask } from '../lib/store';
import { toBoardTaskDTO } from '../lib/workspaceHelpers';
import {
  ACTOR_ROSTER,
  type BoardTaskDTO,
  type WorkerActorId,
  type WorkerReportDTO,
} from '@dispatch/contracts';
import { useMcpGovernance } from './McpGovernanceContext';
import { useToast } from './ToastContext';
import { useWorkspaceData } from './WorkspaceDataContext';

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

export function ExecutionProvider({ children }: { children: ReactNode }) {
  const { pushToast } = useToast();
  const {
    uid,
    user,
    tasks,
    tasksRef,
    settingsRef,
    agentOverridesRef,
    mcpConnectorsRef,
    bumpTaskLogRefresh,
    refreshBoard,
  } = useWorkspaceData();
  const {
    enqueueApproval,
    clearApprovalsForTask,
    clearChiefApprovals,
    enqueueStepUp,
  } = useMcpGovernance();

  const [chiefDraft, setChiefDraft] = useState('');
  const [chiefBusy, setChiefBusy] = useState(false);
  const [chiefStreamText, setChiefStreamText] = useState('');
  const [chiefActiveTools, setChiefActiveTools] = useState<string[]>([]);
  const [chiefError, setChiefError] = useState<string | null>(null);
  const [lastFailedChiefText, setLastFailedChiefText] = useState<string | null>(null);

  const [localActiveWorkerTaskIds, setActiveWorkerTaskIds] = useState<
    Record<string, WorkerActorId>
  >({});
  // Runs the server reports as executing, including ones started from another tab or before a reload.
  const [remoteActiveWorkerTaskIds, setRemoteActiveWorkerTaskIds] = useState<
    Record<string, WorkerActorId>
  >({});
  const activeWorkerTaskIds = useMemo(
    () => ({ ...remoteActiveWorkerTaskIds, ...localActiveWorkerTaskIds }),
    [remoteActiveWorkerTaskIds, localActiveWorkerTaskIds],
  );
  const [liveCaptions, setLiveCaptions] = useState<Record<string, string>>({});
  const [liveTranscripts, setLiveTranscripts] = useState<Record<string, string>>({});

  const activeWorkersRef = useRef<Map<string, AbortController>>(new Map());
  const chiefAbortRef = useRef<AbortController | null>(null);
  const chiefBusyRef = useRef<boolean>(false);
  const lastBoardHashRef = useRef<string>('');
  const lastDateKeyRef = useRef<string>('');
  const workerReportQueueRef = useRef<WorkerReportDTO[]>([]);
  const reportDrainTimerRef = useRef<number | null>(null);
  const executeChiefTurnRef = useRef<((opts: ChiefTurnInput) => Promise<void>) | null>(null);

  useEffect(() => {
    const workers = activeWorkersRef.current;
    return () => {
      if (reportDrainTimerRef.current !== null) {
        window.clearTimeout(reportDrainTimerRef.current);
      }
      chiefAbortRef.current?.abort();
      for (const ctrl of workers.values()) {
        ctrl.abort();
      }
      workers.clear();
    };
  }, []);

  const inProgressKey = useMemo(
    () =>
      tasks
        .filter((t) => t.column === 'in_progress' && t.assigneeId !== 'none')
        .map((t) => t.id)
        .sort()
        .join(','),
    [tasks],
  );

  useEffect(() => {
    if (!uid) return;
    let cancelled = false;
    const sync = async () => {
      try {
        const runs = await fetchActiveRuns();
        if (cancelled) return;
        const next: Record<string, WorkerActorId> = {};
        const knownTaskIds = new Set(tasksRef.current.map((t) => t.id));
        for (const run of runs) {
          if (knownTaskIds.has(run.taskId)) next[run.taskId] = run.actorId;
        }
        setRemoteActiveWorkerTaskIds((prev) => {
          const prevKeys = Object.keys(prev);
          const nextKeys = Object.keys(next);
          const same =
            prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === next[k]);
          return same ? prev : next;
        });
      } catch {
        // Keep the last known state; the next tick retries.
      }
    };
    void sync();
    if (!inProgressKey) return () => {
      cancelled = true;
    };
    const timer = window.setInterval(() => void sync(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [uid, inProgressKey, tasksRef]);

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
    [scheduleReportDrain, settingsRef],
  );

  const setCaption = useCallback((taskId: string, caption: string) => {
    setLiveCaptions((prev) => (prev[taskId] === caption ? prev : { ...prev, [taskId]: caption }));
  }, []);

  const setTranscript = useCallback((taskId: string, transcript: string) => {
    setLiveTranscripts((prev) => ({ ...prev, [taskId]: transcript }));
  }, []);

  const appendChiefTool = useCallback((label: string, dedupeTail = false) => {
    setChiefActiveTools((prev) => {
      if (dedupeTail && prev[prev.length - 1] === label) return prev;
      return dedupeTail ? [...prev.slice(-7), label] : [...prev, label];
    });
  }, []);

  const dispatchWorkerAgent = useCallback(
    async (taskSnapshot: BoardTaskDTO, actorId: WorkerActorId) => {
      if (!uid || !user) return;
      if (activeWorkersRef.current.has(taskSnapshot.id)) return;

      const abortController = new AbortController();
      activeWorkersRef.current.set(taskSnapshot.id, abortController);
      setActiveWorkerTaskIds((prev) => ({ ...prev, [taskSnapshot.id]: actorId }));
      setCaption(taskSnapshot.id, `${ACTOR_ROSTER[actorId].name} is starting…`);
      setTranscript(taskSnapshot.id, '');

      try {
        await runWorkerExecution({
          uid,
          user,
          taskSnapshot,
          actorId,
          signal: abortController.signal,
          getTasks: () => tasksRef.current,
          getSettings: () => settingsRef.current,
          getAgentOverrides: () => agentOverridesRef.current,
          getMcpConnectors: () => mcpConnectorsRef.current,
          setCaption,
          setTranscript,
          bumpTaskLogRefresh,
          refreshBoard,
          enqueueWorkerReport,
          enqueueApproval,
          enqueueStepUp,
          pushToast,
        });
      } finally {
        if (activeWorkersRef.current.get(taskSnapshot.id) === abortController) {
          activeWorkersRef.current.delete(taskSnapshot.id);
        }
        setActiveWorkerTaskIds((prev) => {
          const next = { ...prev };
          delete next[taskSnapshot.id];
          return next;
        });
        clearApprovalsForTask(taskSnapshot.id);
      }
    },
    [
      uid,
      user,
      tasksRef,
      settingsRef,
      agentOverridesRef,
      mcpConnectorsRef,
      setCaption,
      setTranscript,
      bumpTaskLogRefresh,
      refreshBoard,
      enqueueWorkerReport,
      enqueueApproval,
      enqueueStepUp,
      clearApprovalsForTask,
      pushToast,
    ],
  );

  const resumeWorker = useCallback(
    (task: StoredTask) => {
      if (task.assigneeId === 'none') return;
      if (activeWorkersRef.current.has(task.id)) return;
      pushToast('info', `Resuming ${ACTOR_ROSTER[task.assigneeId].name} on ${task.code}…`);
      void dispatchWorkerAgent(toBoardTaskDTO(task), task.assigneeId);
    },
    [dispatchWorkerAgent, pushToast],
  );

  const stopWorker = useCallback(
    (taskId: string) => {
      const controller = activeWorkersRef.current.get(taskId);
      if (controller) {
        controller.abort();
        const task = tasksRef.current.find((t) => t.id === taskId);
        pushToast('info', task ? `Stopped ${task.code}.` : 'Stopped active run.');
      }
    },
    [tasksRef, pushToast],
  );

  const executeChiefTurn = useCallback(
    async (turnInput: ChiefTurnInput) => {
      if (!uid || !user || chiefBusyRef.current) return;
      const isAutoReport = turnInput.kind === 'worker_report';
      const trimmedHuman = turnInput.kind === 'human' ? turnInput.text.trim() : '';
      if (!isAutoReport && !trimmedHuman) return;

      const handoffReceipts = isAutoReport
        ? turnInput.reports.map((r) =>
            r.outcome === 'failed'
              ? `Interrupted · ${r.actorName} · ${r.code}`
              : `Report from ${r.actorName} · ${r.code}`,
          )
        : [];

      chiefBusyRef.current = true;
      setChiefBusy(true);
      if (!isAutoReport) {
        setChiefDraft('');
        setLastFailedChiefText(null);
      }
      setChiefStreamText('');
      setChiefActiveTools(handoffReceipts);
      setChiefError(null);

      const abortController = new AbortController();
      chiefAbortRef.current = abortController;

      try {
        await runChiefExecution({
          uid,
          user,
          turnInput,
          handoffReceipts,
          signal: abortController.signal,
          getTasks: () => tasksRef.current,
          getSettings: () => settingsRef.current,
          getAgentOverrides: () => agentOverridesRef.current,
          getMcpConnectors: () => mcpConnectorsRef.current,
          getLastBoardHash: () => lastBoardHashRef.current,
          setLastBoardHash: (val) => {
            lastBoardHashRef.current = val;
          },
          getLastDateKey: () => lastDateKeyRef.current,
          setLastDateKey: (val) => {
            lastDateKeyRef.current = val;
          },
          setChiefStreamText,
          appendChiefTool,
          setChiefError,
          setLastFailedChiefText,
          bumpTaskLogRefresh,
          refreshBoard,
          dispatchWorkerAgent,
          enqueueApproval,
          enqueueStepUp,
          pushToast,
        });
      } finally {
        if (chiefAbortRef.current === abortController) {
          chiefAbortRef.current = null;
        }
        chiefBusyRef.current = false;
        setChiefBusy(false);
        setChiefStreamText('');
        setChiefActiveTools([]);
        clearChiefApprovals();
        scheduleReportDrain();
      }
    },
    [
      uid,
      user,
      tasksRef,
      settingsRef,
      agentOverridesRef,
      mcpConnectorsRef,
      appendChiefTool,
      bumpTaskLogRefresh,
      refreshBoard,
      dispatchWorkerAgent,
      scheduleReportDrain,
      enqueueApproval,
      enqueueStepUp,
      clearChiefApprovals,
      pushToast,
    ],
  );

  useEffect(() => {
    executeChiefTurnRef.current = executeChiefTurn;
  }, [executeChiefTurn]);

  const sendToChief = useCallback(
    async (text: string) => {
      await executeChiefTurn({ kind: 'human', text });
    },
    [executeChiefTurn],
  );

  const stopChiefStreaming = useCallback(() => {
    chiefAbortRef.current?.abort();
  }, []);

  const resetChiefThread = useCallback(async () => {
    if (!uid) return;
    lastBoardHashRef.current = '';
    lastDateKeyRef.current = '';
    await clearChiefConversation(uid);
    await refreshBoard();
  }, [uid, refreshBoard]);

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
    [
      chiefBusy,
      activeWorkerTaskIds,
      sendToChief,
      stopChiefStreaming,
      resetChiefThread,
      dispatchWorkerAgent,
      resumeWorker,
      stopWorker,
    ],
  );

  const chiefStreamValue = useMemo<ChiefStreamContextValue>(
    () => ({
      chiefDraft,
      chiefBusy,
      chiefStreamText,
      chiefActiveTools,
      chiefError,
      lastFailedChiefText,
    }),
    [chiefDraft, chiefBusy, chiefStreamText, chiefActiveTools, chiefError, lastFailedChiefText],
  );

  const workerStreamValue = useMemo<WorkerStreamContextValue>(
    () => ({
      liveCaptions,
      liveTranscripts,
    }),
    [liveCaptions, liveTranscripts],
  );

  return (
    <ExecutionActionsContext.Provider value={actionsValue}>
      <ChiefStreamContext.Provider value={chiefStreamValue}>
        <WorkerStreamContext.Provider value={workerStreamValue}>
          {children}
        </WorkerStreamContext.Provider>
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
