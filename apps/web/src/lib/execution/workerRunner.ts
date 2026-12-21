import { streamSsePost, streamSseReconnect } from '../sse';
import {
  appendTaskLog,
  updateTaskProgress,
  type LocalUser,
  type StoredTask,
} from '../store';
import { formatWorkerToolStart, isConfigOrAuthError, toBoardTaskDTO } from '../workspaceHelpers';
import { formatTokenCount, getEffectiveActorRole } from '@dispatch/contracts';
import {
  ACTOR_ROSTER,
  VALIDATION_LIMITS,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type McpApprovalRequestEvent,
  type McpConnectorDTO,
  type McpDriftEvent,
  type McpStepUpEvent,
  type WorkerActorId,
  type WorkerReportDTO,
  type WorkspaceSettingsDTO,
} from '@dispatch/contracts';

export interface RunWorkerExecutionParams {
  uid: string;
  user: LocalUser;
  taskSnapshot: BoardTaskDTO;
  actorId: WorkerActorId;
  signal: AbortSignal;
  getTasks: () => StoredTask[];
  getSettings: () => WorkspaceSettingsDTO;
  getAgentOverrides: () => Partial<Record<ActorId, AgentOverrideDTO>>;
  getMcpConnectors: () => McpConnectorDTO[];
  setCaption: (taskId: string, caption: string) => void;
  setTranscript: (taskId: string, transcript: string) => void;
  bumpTaskLogRefresh: (taskId: string) => void;
  refreshBoard: () => Promise<void>;
  enqueueWorkerReport: (report: WorkerReportDTO) => void;
  enqueueApproval: (approval: McpApprovalRequestEvent) => void;
  enqueueStepUp: (stepUp: McpStepUpEvent) => void;
  pushToast: (kind: 'info' | 'success' | 'error', text: string) => void;
}

export async function runWorkerExecution(params: RunWorkerExecutionParams): Promise<void> {
  const {
    uid,
    taskSnapshot,
    actorId,
    signal,
    getTasks,
    getSettings,
    getAgentOverrides,
    getMcpConnectors,
    setCaption,
    setTranscript,
    bumpTaskLogRefresh,
    refreshBoard,
    enqueueWorkerReport,
    enqueueApproval,
    enqueueStepUp,
    pushToast,
  } = params;

  let deliverableCaptured = taskSnapshot.deliverable || '';
  let submittedSummary = '';
  const createdFiles = new Set<string>();
  let lastStatus = `${ACTOR_ROSTER[actorId].name} working…`;
  let streamTranscript = '';
  let runMetricsDetail = '';
  let activeRunId: string | undefined;
  let lastEventId: string | undefined;
  let finishedStream = false;

  try {
    await updateTaskProgress(uid, taskSnapshot.id, {
      column: 'in_progress',
      liveStatus: lastStatus,
    });

    await appendTaskLog(uid, taskSnapshot.id, {
      actorId,
      kind: 'status',
      title: 'Started durable Temporal run',
      detail: `${ACTOR_ROSTER[actorId].name} picked up ${taskSnapshot.code} via Temporal + libfx.`,
    });
    bumpTaskLogRefresh(taskSnapshot.id);

    const settings = getSettings();
    const agentOverrides = getAgentOverrides();

    let hadError = false;
    let errorMessage = '';

    const handleEvent = async (event: Record<string, unknown>, eventId?: string) => {
      if (eventId) lastEventId = eventId;
      const type = event.type;
      if (type === 'status' && typeof event.status === 'string') {
        lastStatus = event.status;
        setCaption(taskSnapshot.id, lastStatus);
      } else if (type === 'text_delta' && typeof event.delta === 'string') {
        streamTranscript += event.delta;
        const trimmedLine = streamTranscript.trim().split('\n').pop() ?? '';
        if (trimmedLine) {
          setCaption(taskSnapshot.id, trimmedLine.slice(0, 120));
        }
        setTranscript(taskSnapshot.id, streamTranscript.slice(-4000));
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
        setCaption(taskSnapshot.id, label);
        await appendTaskLog(uid, taskSnapshot.id, {
          actorId,
          kind: 'tool',
          title: label.slice(0, 120),
          detail: detail.slice(0, 1000),
        });
        bumpTaskLogRefresh(taskSnapshot.id);
      } else if (type === 'steered' && typeof event.text === 'string') {
        setCaption(taskSnapshot.id, 'Adjusted direction from Elena');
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
        setCaption(
          taskSnapshot.id,
          `Approval needed: ${approval.connectorName} · ${approval.toolName}`,
        );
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
        setCaption(taskSnapshot.id, `${connName}: ${msg}`.slice(0, 120));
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
        finishedStream = true;
        errorMessage = String(event.message ?? 'Agent run failed.');
      } else if (type === 'done') {
        finishedStream = true;
        if (Array.isArray(event.workspaceFiles)) {
          for (const fp of event.workspaceFiles) {
            if (typeof fp === 'string' && fp.trim()) {
              createdFiles.add(fp.trim());
            }
          }
        }
        const modelName = String(event.model ?? settings.workerModel);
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
      }
    };

    try {
      const result = await streamSsePost(
        '/api/agent/run',
        {
          task: taskSnapshot,
          actorId,
          boardTasks: getTasks().map(toBoardTaskDTO),
          model: settings.workerModel,
          agentOverrides,
          mcpConnectors: getMcpConnectors(),
        },
        handleEvent,
        signal,
        undefined,
        (runId) => {
          activeRunId = runId;
        },
      );
      if (result.runId) activeRunId = result.runId;
      if (result.lastEventId) lastEventId = result.lastEventId;
    } catch (streamErr) {
      if (streamErr instanceof DOMException && streamErr.name === 'AbortError') {
        throw streamErr;
      }
      if (!activeRunId) throw streamErr;
      // Attempt Last-Event-ID reconnect against Redis Streams
      for (let attempt = 0; attempt < 3 && !finishedStream && !signal.aborted; attempt += 1) {
        await new Promise((r) => setTimeout(r, 750 * (attempt + 1)));
        try {
          const nextLast = await streamSseReconnect(activeRunId, lastEventId, handleEvent, signal);
          if (nextLast) lastEventId = nextLast;
          if (finishedStream) break;
        } catch (reErr) {
          if (attempt === 2) throw reErr;
        }
      }
    }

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
      await refreshBoard();
      pushToast('error', `${ACTOR_ROSTER[actorId].name} paused on ${taskSnapshot.code}.`);
      if (!isConfigOrAuthError(errorMessage)) {
        enqueueWorkerReport({
          taskId: taskSnapshot.id,
          code: taskSnapshot.code,
          title: taskSnapshot.title,
          actorId,
          actorName: ACTOR_ROSTER[actorId].name,
          actorRole: getEffectiveActorRole(actorId, getAgentOverrides()),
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
      await refreshBoard();
      enqueueWorkerReport({
        taskId: taskSnapshot.id,
        code: taskSnapshot.code,
        title: taskSnapshot.title,
        actorId,
        actorName: ACTOR_ROSTER[actorId].name,
        actorRole: getEffectiveActorRole(actorId, getAgentOverrides()),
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
      await refreshBoard();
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
      await refreshBoard();
      pushToast('error', `${ACTOR_ROSTER[actorId].name} hit an error on ${taskSnapshot.code}.`);
      if (!isConfigOrAuthError(msg)) {
        enqueueWorkerReport({
          taskId: taskSnapshot.id,
          code: taskSnapshot.code,
          title: taskSnapshot.title,
          actorId,
          actorName: ACTOR_ROSTER[actorId].name,
          actorRole: getEffectiveActorRole(actorId, getAgentOverrides()),
          outcome: 'failed',
          summary: msg.slice(0, 240),
          deliverablePreview: '',
          filesCreated: Array.from(createdFiles),
          errorMessage: msg,
          revisionCount: taskSnapshot.revisionCount,
        });
      }
    }
  }
}
