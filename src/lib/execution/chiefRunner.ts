import type { User } from 'firebase/auth';
import { streamSsePost } from '../sse';
import {
  appendTaskLog,
  createTaskDoc,
  loadChunkedCheckpoint,
  moveTaskColumn,
  saveChiefMessage,
  saveChunkedCheckpoint,
  updateTaskAssignment,
  type StoredTask,
} from '../store';
import { formatToolActionLabel, toBoardTaskDTO } from '../workspaceHelpers';
import {
  ACTOR_ROSTER,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type ChiefBoardMutation,
  type McpApprovalRequestEvent,
  type McpConnectorDTO,
  type McpDriftEvent,
  type McpStepUpEvent,
  type ModelId,
  type WorkerActorId,
  type WorkerReportDTO,
  type WorkspaceSettingsDTO,
} from '../../shared/types';

export type ChiefTurnInput =
  | { kind: 'human'; text: string }
  | { kind: 'worker_report'; reports: WorkerReportDTO[] };

export interface RunChiefExecutionParams {
  uid: string;
  user: User;
  turnInput: ChiefTurnInput;
  handoffReceipts: string[];
  signal: AbortSignal;
  getTasks: () => StoredTask[];
  getSettings: () => WorkspaceSettingsDTO;
  getAgentOverrides: () => Partial<Record<ActorId, AgentOverrideDTO>>;
  getMcpConnectors: () => McpConnectorDTO[];
  getLastBoardHash: () => string;
  setLastBoardHash: (val: string) => void;
  getLastDateKey: () => string;
  setLastDateKey: (val: string) => void;
  setChiefStreamText: (text: string) => void;
  appendChiefTool: (label: string, replaceLast?: boolean) => void;
  setChiefError: (err: string | null) => void;
  setLastFailedChiefText: (text: string | null) => void;
  bumpTaskLogRefresh: (taskId: string) => void;
  dispatchWorkerAgent: (task: BoardTaskDTO, actorId: WorkerActorId) => Promise<void>;
  enqueueApproval: (approval: McpApprovalRequestEvent) => void;
  enqueueStepUp: (stepUp: McpStepUpEvent) => void;
  pushToast: (kind: 'info' | 'success' | 'error', text: string) => void;
}

export async function runChiefExecution(params: RunChiefExecutionParams): Promise<void> {
  const {
    uid,
    user,
    turnInput,
    handoffReceipts,
    signal,
    getTasks,
    getSettings,
    getAgentOverrides,
    getMcpConnectors,
    getLastBoardHash,
    setLastBoardHash,
    getLastDateKey,
    setLastDateKey,
    setChiefStreamText,
    appendChiefTool,
    setChiefError,
    setLastFailedChiefText,
    bumpTaskLogRefresh,
    dispatchWorkerAgent,
    enqueueApproval,
    enqueueStepUp,
    pushToast,
  } = params;

  const isAutoReport = turnInput.kind === 'worker_report';
  const trimmedHuman = turnInput.kind === 'human' ? turnInput.text.trim() : '';
  const actionSummaries: string[] = [...handoffReceipts];
  const toDispatch: Array<{ task: BoardTaskDTO; actorId: WorkerActorId }> = [];
  const tempIdToRealId = new Map<string, string>();
  let accumulatedText = '';
  let hadError = false;
  let errMsg = '';

  try {
    if (!isAutoReport) {
      await saveChiefMessage(uid, { role: 'human', content: trimmedHuman });
    }

    const settings = getSettings();
    const agentOverrides = getAgentOverrides();
    const chiefModelOverride = agentOverrides.elena?.model;
    const effectiveChiefModel: ModelId =
      chiefModelOverride && chiefModelOverride !== 'default'
        ? chiefModelOverride
        : settings.chiefModel;

    const [chiefCheckpoint, idToken] = await Promise.all([
      loadChunkedCheckpoint(uid, 'chief', effectiveChiefModel).catch(() => null),
      user.getIdToken(),
    ]);

    const currentSnapshot = getTasks().map(toBoardTaskDTO);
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
      const fromLive = getTasks().find((t) => t.id === resolvedId || t.code === resolvedId);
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
            lastBoardHash: getLastBoardHash(),
            lastDateKey: getLastDateKey(),
            settings,
            agentOverrides,
            mcpConnectors: getMcpConnectors(),
          }
        : {
            kind: 'human',
            message: trimmedHuman,
            tasks: currentSnapshot,
            checkpoint: chiefCheckpoint,
            lastBoardHash: getLastBoardHash(),
            lastDateKey: getLastDateKey(),
            settings,
            agentOverrides,
            mcpConnectors: getMcpConnectors(),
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
          appendChiefTool(label);
          actionSummaries.push(label);
        } else if (type === 'mutation' && event.mutation) {
          await applyChiefBoardMutation({
            uid,
            mutation: event.mutation as ChiefBoardMutation,
            isAutoReport,
            maxAutoRevisions: getSettings().maxAutoRevisions,
            turnTasksById,
            tempIdToRealId,
            upsertTurnTask,
            findTurnTask,
            bumpTaskLogRefresh,
            toDispatch,
          });
        } else if (type === 'mcp_approval' && event.approval) {
          enqueueApproval(event.approval as McpApprovalRequestEvent);
        } else if (type === 'mcp_progress') {
          const connName = String(event.connectorName ?? 'MCP');
          const msg =
            typeof event.message === 'string' && event.message.trim()
              ? event.message.trim()
              : `Running ${String(event.toolName ?? 'tool')}…`;
          appendChiefTool(`${connName}: ${msg}`.slice(0, 96), true);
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
          appendChiefTool(label, true);
          actionSummaries.push(label);
        } else if (type === 'error') {
          hadError = true;
          errMsg = String(event.message ?? 'Chief of Staff request failed.');
        } else if (type === 'done') {
          if (typeof event.boardHash === 'string') setLastBoardHash(event.boardHash);
          if (typeof event.dateKey === 'string') setLastDateKey(event.dateKey);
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
      signal,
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
  }
}

async function applyChiefBoardMutation(opts: {
  uid: string;
  mutation: ChiefBoardMutation;
  isAutoReport: boolean;
  maxAutoRevisions: number;
  turnTasksById: Map<string, BoardTaskDTO>;
  tempIdToRealId: Map<string, string>;
  upsertTurnTask: (dto: BoardTaskDTO) => void;
  findTurnTask: (ref: string) => BoardTaskDTO | undefined;
  bumpTaskLogRefresh: (taskId: string) => void;
  toDispatch: Array<{ task: BoardTaskDTO; actorId: WorkerActorId }>;
}): Promise<void> {
  const {
    uid,
    mutation: m,
    isAutoReport,
    maxAutoRevisions,
    turnTasksById,
    tempIdToRealId,
    upsertTurnTask,
    findTurnTask,
    bumpTaskLogRefresh,
    toDispatch,
  } = opts;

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
    if (!existing) return;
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
  } else if (m.type === 'move_task') {
    const existing = findTurnTask(m.taskId);
    if (!existing) return;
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
  } else if (m.type === 'review_task') {
    const existing = findTurnTask(m.taskId);
    if (!existing) return;
    const targetActor: WorkerActorId =
      m.assigneeId ?? (existing.assigneeId !== 'none' ? existing.assigneeId : 'devon');
    const allowAutoRedispatch = !isAutoReport || existing.revisionCount < maxAutoRevisions;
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
