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
import { streamSsePost } from '../lib/sse';
import {
  appendTaskLog,
  clearChiefConversation,
  createTaskDoc,
  loadChunkedCheckpoint,
  moveTaskColumn,
  saveChiefMessage,
  saveChunkedCheckpoint,
  updateTaskAssignment,
  updateTaskProgress,
  type StoredTask,
} from '../lib/store';
import {
  formatToolActionLabel,
  formatWorkerToolStart,
  isConfigOrAuthError,
  toBoardTaskDTO,
} from '../lib/workspaceHelpers';
import { formatTokenCount, getEffectiveActorRole } from '../shared/format';
import {
  ACTOR_ROSTER,
  VALIDATION_LIMITS,
  type BoardTaskDTO,
  type ChiefBoardMutation,
  type McpApprovalRequestEvent,
  type McpDriftEvent,
  type McpStepUpEvent,
  type ModelId,
  type WorkerActorId,
  type WorkerReportDTO,
} from '../shared/types';
import { useMcpGovernance } from './McpGovernanceContext';
import { useToast } from './ToastContext';
import { useWorkspaceData } from './WorkspaceDataContext';

interface ExecutionContextValue {
  chiefDraft: string;
  setChiefDraft: (val: string) => void;
  chiefBusy: boolean;
  chiefStreamText: string;
  chiefActiveTools: string[];
  chiefError: string | null;
  lastFailedChiefText: string | null;
  activeWorkerTaskIds: Record<string, WorkerActorId>;
  liveCaptions: Record<string, string>;
  liveTranscripts: Record<string, string>;
  sendToChief: (text: string) => Promise<void>;
  stopChiefStreaming: () => void;
  resetChiefThread: () => Promise<void>;
  dispatchWorkerAgent: (taskSnapshot: BoardTaskDTO, actorId: WorkerActorId) => Promise<void>;
  resumeWorker: (task: StoredTask) => void;
  stopWorker: (taskId: string) => void;
}

const ExecutionContext = createContext<ExecutionContextValue | null>(null);

export function ExecutionProvider({ children }: { children: ReactNode }) {
  const { pushToast } = useToast();
  const {
    uid,
    user,
    tasksRef,
    settingsRef,
    agentOverridesRef,
    mcpConnectorsRef,
    bumpTaskLogRefresh,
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

  const [activeWorkerTaskIds, setActiveWorkerTaskIds] = useState<Record<string, WorkerActorId>>({});
  const [liveCaptions, setLiveCaptions] = useState<Record<string, string>>({});
  const [liveTranscripts, setLiveTranscripts] = useState<Record<string, string>>({});

  const activeWorkersRef = useRef<Map<string, AbortController>>(new Map());
  const chiefAbortRef = useRef<AbortController | null>(null);
  const chiefBusyRef = useRef<boolean>(false);
  const lastBoardHashRef = useRef<string>('');
  const lastDateKeyRef = useRef<string>('');
  const workerReportQueueRef = useRef<WorkerReportDTO[]>([]);
  const reportDrainTimerRef = useRef<number | null>(null);
  const executeChiefTurnRef = useRef<
    | ((
        opts: { kind: 'human'; text: string } | { kind: 'worker_report'; reports: WorkerReportDTO[] },
      ) => Promise<void>)
    | null
  >(null);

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
              const { label, detail } = formatWorkerToolStart(name, inputObj);
              if (name === 'submit_deliverable' && typeof inputObj?.summary === 'string') {
                submittedSummary = inputObj.summary.trim();
              } else if (name === 'write_file' && typeof inputObj?.path === 'string') {
                createdFiles.add(inputObj.path.trim());
              } else if (name === 'run_code' && typeof inputObj?.filename === 'string') {
                createdFiles.add(inputObj.filename.trim());
              }
              setLiveCaptions((prev) => ({ ...prev, [taskSnapshot.id]: label }));
              await appendTaskLog(uid, taskSnapshot.id, {
                actorId,
                kind: 'tool',
                title: label.slice(0, 120),
                detail: detail.slice(0, 1000),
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
              enqueueApproval(approval);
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
                  : typeof event.progress === 'number' &&
                      typeof event.total === 'number' &&
                      event.total > 0
                    ? `${Math.round((event.progress / event.total) * 100)}%`
                    : `Running ${String(event.toolName ?? 'tool')}…`;
              setLiveCaptions((prev) => ({
                ...prev,
                [taskSnapshot.id]: `${connName}: ${msg}`.slice(0, 120),
              }));
            } else if (type === 'mcp_step_up' && event.stepUp) {
              const stepUp = event.stepUp as McpStepUpEvent;
              enqueueStepUp({ ...stepUp, taskId: stepUp.taskId ?? taskSnapshot.id });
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
                kind:
                  outcome === 'error' || outcome === 'denied' || outcome === 'blocked'
                    ? 'error'
                    : 'tool',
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
            liveStatus: 'Reported to Elena · In Review',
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
      bumpTaskLogRefresh,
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
                      task: { ...updatedDto, column: 'in_progress' },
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
                      task: { ...updatedDto, column: 'in_progress' },
                    });
                  }
                }
              }
            } else if (type === 'mcp_approval' && event.approval) {
              enqueueApproval(event.approval as McpApprovalRequestEvent);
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
              enqueueStepUp({ ...stepUp, taskId: undefined });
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
            setChiefError(
              'Elena returned no response or tool actions. Please try sending your message again.',
            );
          }
        } else {
          const replyText = accumulatedText.trim() || `Completed: ${actionSummaries.join('; ')}.`;
          await saveChiefMessage(uid, {
            role: 'chief',
            content: replyText,
            actions: actionSummaries.slice(0, 16),
          });
        }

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
      bumpTaskLogRefresh,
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
  }, [uid]);

  const value = useMemo<ExecutionContextValue>(
    () => ({
      chiefDraft,
      setChiefDraft,
      chiefBusy,
      chiefStreamText,
      chiefActiveTools,
      chiefError,
      lastFailedChiefText,
      activeWorkerTaskIds,
      liveCaptions,
      liveTranscripts,
      sendToChief,
      stopChiefStreaming,
      resetChiefThread,
      dispatchWorkerAgent,
      resumeWorker,
      stopWorker,
    }),
    [
      chiefDraft,
      chiefBusy,
      chiefStreamText,
      chiefActiveTools,
      chiefError,
      lastFailedChiefText,
      activeWorkerTaskIds,
      liveCaptions,
      liveTranscripts,
      sendToChief,
      stopChiefStreaming,
      resetChiefThread,
      dispatchWorkerAgent,
      resumeWorker,
      stopWorker,
    ],
  );

  return <ExecutionContext.Provider value={value}>{children}</ExecutionContext.Provider>;
}

export function useExecution(): ExecutionContextValue {
  const ctx = useContext(ExecutionContext);
  if (!ctx) throw new Error('useExecution must be used within ExecutionProvider');
  return ctx;
}
