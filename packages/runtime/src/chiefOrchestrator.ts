import { createFxEngine } from 'libfx/node';
import {
  ACTOR_ROSTER,
  safePublicError,
  type BoardTaskDTO,
  type WorkerActorId,
  type WorkerReportDTO,
} from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import {
  logger,
  sseActiveConnections,
  withSpan,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import { resolveLlmEngineConfig } from './llmProvider.js';
import { buildGuardedMcpSession } from './mcp/mcpGuard.js';
import type { McpVaultStore } from './mcp/mcpVault.js';
import { buildTaskWorkflowId, type TemporalOrchestrator } from './temporalClient.js';
import {
  MAX_CHIEF_TURN_MS,
  clampString,
  computeBoardHash,
  decodeCheckpoint,
  encodeCheckpoint,
  formatBoardSnapshot,
  getDateAnchor,
  isWorkerId,
  logUsageMetrics,
  normalizeAgentOverrides,
  normalizeBoardTasks,
  normalizeMcpConnectors,
  resolveModelId,
  sendSse,
  setupSse,
  startSseHeartbeat,
  type SseResponseLike,
} from './sse.js';
import {
  buildChiefInstructions,
  createChiefTools,
  type ChiefRuntimeSettings,
  type ChiefSteerController,
} from './tools/chiefTools.js';

function buildChiefPrompt(opts: {
  dateBlock: string;
  snapshotBlock: string;
  settingsBlock: string;
  isWorkerReport: boolean;
  reports: WorkerReportDTO[];
  message: string;
}): string {
  const { dateBlock, snapshotBlock, settingsBlock, isWorkerReport, reports, message } = opts;
  if (!isWorkerReport || reports.length === 0) {
    return [dateBlock, snapshotBlock, settingsBlock, `Message from Human:\n${message}`]
      .filter(Boolean)
      .join('\n\n---\n\n');
  }

  const formattedReports = reports
    .slice(0, 8)
    .map((r) => {
      const filesLine =
        Array.isArray(r.filesCreated) && r.filesCreated.length > 0
          ? `Sandbox files created: ${r.filesCreated.join(', ')}`
          : 'Sandbox files created: (none)';
      if (r.outcome === 'failed') {
        return [
          `### ${r.actorName} (${r.actorRole}) → ${r.code} "${r.title}" [INTERRUPTED / FAILED]`,
          `Error / Blocker: ${clampString(r.errorMessage || r.summary, 1000)}`,
          filesLine,
          `Revision count: ${Number(r.revisionCount ?? 0)}`,
        ].join('\n');
      }
      return [
        `### ${r.actorName} (${r.actorRole}) → ${r.code} "${r.title}" [SUBMITTED TO IN REVIEW]`,
        `Worker summary: ${clampString(r.summary, 800)}`,
        filesLine,
        `Revision count: ${Number(r.revisionCount ?? 0)}`,
        r.deliverablePreview
          ? `Deliverable excerpt:\n${clampString(r.deliverablePreview, 1800)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  return [
    dateBlock,
    snapshotBlock,
    `Internal Team Report(s) delivered automatically to Elena (NOT sent by the human):\n\n${formattedReports}`,
    `Instructions:\n- Review each report above using inspect_deliverable if you need the full text.\n- For submitted work: call review_task with verdict "approve" (moves to Done) if it meets the brief cleanly; OR call review_task with verdict "revise" and redispatch: true ONLY if there is a clear concrete gap you can specify; OR keep it in In Review if human input/decision is needed.\n- For interrupted/failed runs: do NOT blindly redispatch; explain the blocker clearly and propose the best next step.\n- Deliver a crisp, executive briefing to the human covering what the worker(s) delivered, any sandbox filenames in the Files tab, your review decision, and next steps.`,
    settingsBlock,
  ]
    .filter(Boolean)
    .join('\n\n---\n\n');
}

function buildChiefSettingsBlock(runtimeSettings: ChiefRuntimeSettings): string {
  const constraints: string[] = [];
  if (!runtimeSettings.autoDispatchEnabled) {
    constraints.push(
      'Admin policy: auto-dispatch is paused. Stage assignments in Assigned instead of starting workers immediately.',
    );
  }
  if (runtimeSettings.disabledActors.size > 0) {
    const pausedNames = Array.from(runtimeSettings.disabledActors)
      .map((id) => ACTOR_ROSTER[id].name)
      .join(', ');
    constraints.push(`Admin policy: paused specialist(s) — do not assign work to ${pausedNames}.`);
  }
  constraints.push(
    runtimeSettings.maxAutoRevisions === 0
      ? 'Admin policy: do NOT auto-redispatch revisions on worker reports (hold cards in In Review for human review).'
      : `Admin policy: allow at most ${runtimeSettings.maxAutoRevisions} automatic revision${runtimeSettings.maxAutoRevisions === 1 ? '' : 's'} per task on worker reports.`,
  );
  if (runtimeSettings.chiefCustomGuidance) {
    constraints.push(`Workspace house guidance:\n${runtimeSettings.chiefCustomGuidance}`);
  }
  return constraints.join('\n\n');
}

export async function runChiefSseTurn(opts: {
  ownerId: string;
  body: Record<string, unknown>;
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  vault: McpVaultStore | null;
  temporal: TemporalOrchestrator | null;
  res: SseResponseLike;
}): Promise<void> {
  const { ownerId, body, config, db, coord, vault, temporal, res } = opts;
  const log = logger.child({ component: 'chief-turn', ownerId });

  return withSpan(
    'chief.turn',
    { 'dispatch.owner_id': ownerId, 'dispatch.kind': String(body.kind || 'human') },
    async () => {
      setupSse(res);
      sseActiveConnections.inc({ stream_type: 'chief' });
      const heartbeat = startSseHeartbeat(res);

      const abortController = new AbortController();
      let turnTimedOut = false;
      const turnTimeout = setTimeout(() => {
        turnTimedOut = true;
        abortController.abort();
      }, MAX_CHIEF_TURN_MS);
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
      let mcpSession: Awaited<ReturnType<typeof buildGuardedMcpSession>> | null = null;
      try {
        const message = clampString(body.message, 8000).trim();
        const isWorkerReport = body.kind === 'worker_report';
        const reports: WorkerReportDTO[] = Array.isArray(body.reports)
          ? (body.reports.slice(0, 8) as WorkerReportDTO[])
          : [];
        const tasks: BoardTaskDTO[] =
          Array.isArray(body.tasks) && body.tasks.length > 0
            ? normalizeBoardTasks(body.tasks)
            : db
              ? await db.listTasks(ownerId)
              : [];

        const rawSettings = (body.settings ??
          (db ? await db.getWorkspaceSettings(ownerId) : {})) as Record<string, unknown>;
        const disabledList = Array.isArray(rawSettings.disabledActors)
          ? rawSettings.disabledActors.filter((id: unknown): id is WorkerActorId => isWorkerId(id))
          : [];
        const rawMaxRev = Number(rawSettings.maxAutoRevisions);
        const maxAutoRevisions = Number.isFinite(rawMaxRev)
          ? Math.min(3, Math.max(0, Math.round(rawMaxRev)))
          : 1;
        const runtimeSettings: ChiefRuntimeSettings = {
          autoDispatchEnabled: rawSettings.autoDispatchEnabled !== false,
          maxAutoRevisions,
          disabledActors: new Set<WorkerActorId>(disabledList),
          chiefCustomGuidance: clampString(rawSettings.chiefCustomGuidance, 1000).trim(),
        };

        const agentOverrides = normalizeAgentOverrides(
          body.agentOverrides ?? (db ? await db.getAgentOverrides(ownerId) : {}),
        );
        const workspaceChiefModel = resolveModelId(
          rawSettings.chiefModel,
          config.defaultChiefModel,
        );
        const chiefModel =
          agentOverrides.elena?.model && agentOverrides.elena.model !== 'default'
            ? resolveModelId(agentOverrides.elena.model, workspaceChiefModel)
            : workspaceChiefModel;

        const llm = await resolveLlmEngineConfig(config, chiefModel, 'chief');

        const checkpointBase64: string | null =
          typeof body.checkpoint === 'string' ? body.checkpoint : null;
        const dbCheckpoint = !checkpointBase64 && db ? await db.getCheckpoint(ownerId, 'chief') : null;
        const restoredCheckpoint = decodeCheckpoint(checkpointBase64) ?? dbCheckpoint?.bytes;

        const steerController: ChiefSteerController = {
          async getActiveTaskIds() {
            const active: string[] = [];
            if (!coord) return active;
            for (const t of tasks) {
              const val = await coord.get(`dispatch:active:${ownerId}:${t.id}`).catch(() => null);
              if (val) active.push(t.id);
            }
            return active;
          },
          async steerTask(taskId: string, guidance: string) {
            const rawActive = coord
              ? await coord.get(`dispatch:active:${ownerId}:${taskId}`).catch(() => null)
              : null;
            if (!rawActive) {
              return { appliedLive: false, reason: 'No active Temporal run found for this task.' };
            }
            let meta: { runId?: string; workflowId?: string; actorId?: WorkerActorId } = {};
            try {
              meta = JSON.parse(rawActive) as typeof meta;
            } catch {
              return { appliedLive: false, reason: 'Invalid active run metadata.' };
            }
            if (meta.runId && coord) {
              await coord.pushSteer(meta.runId, guidance);
            }
            if (temporal) {
              const wfId = meta.workflowId || buildTaskWorkflowId(ownerId, taskId);
              await temporal.signalSteer(wfId, guidance).catch(() => {});
            }
            return { appliedLive: true, actorId: meta.actorId };
          },
        };

        const chiefTools = createChiefTools(
          ownerId,
          tasks,
          (mutation) => sendSse(res, { type: 'mutation', mutation }),
          runtimeSettings,
          steerController,
          isWorkerReport,
          { offlineMode: config.offlineMode },
        );

        const mcpConnectors = normalizeMcpConnectors(
          body.mcpConnectors ?? (db ? await db.listMcpConnectors(ownerId) : []),
          { allowLocalUrls: config.mcpAllowLocalUrls },
        );
        if (vault && coord && mcpConnectors.length > 0) {
          mcpSession = await buildGuardedMcpSession({
            vault,
            coord,
            ownerId,
            actorId: 'elena',
            connectors: mcpConnectors,
            signal: abortController.signal,
            allowLocalUrls: config.mcpAllowLocalUrls,
            callbacks: {
              onApprovalRequest: (approval) => sendSse(res, { type: 'mcp_approval', approval }),
              onProgress: (progress) => sendSse(res, { type: 'mcp_progress', ...progress }),
              onDriftDetected: (drift) => sendSse(res, { type: 'mcp_drift', drift }),
              onStepUpRequired: (stepUp) => sendSse(res, { type: 'mcp_step_up', stepUp }),
              onToolEvent: (info) => sendSse(res, { type: 'mcp_tool', ...info }),
            },
          });
        }

        const chiefInstructionsBase = buildChiefInstructions(agentOverrides);
        const chiefInstructions =
          mcpSession && mcpSession.systemNotes.length > 0
            ? `${chiefInstructionsBase}\n\n## External MCP Connectors\n${mcpSession.systemNotes.join('\n')}`
            : chiefInstructionsBase;

        let lastDiagError = '';
        const sharedEngineOpts = {
          model: llm.model,
          credentials: async () => ({ apiKey: llm.apiKey }),
          fetch: llm.fetch,
          instructions: chiefInstructions,
          tools: [...chiefTools, ...(mcpSession?.tools ?? [])],
          checkpoint: restoredCheckpoint,
          onEvent: (ev: { type: string; error?: string; status?: number }) => {
            if (ev.type === 'transport.error' && ev.error) {
              lastDiagError = ev.error;
              log.error('chief_transport_error', { error: ev.error, model: llm.model });
            } else if (
              ev.type === 'transport.response' &&
              typeof ev.status === 'number' &&
              ev.status >= 400
            ) {
              log.warn('chief_transport_http_error', { status: ev.status, model: llm.model });
            }
          },
        };
        engine =
          llm.provider === 'google'
            ? await createFxEngine({ provider: 'google', ...sharedEngineOpts })
            : await createFxEngine({ provider: llm.provider, ...sharedEngineOpts });

        const activeIds = await steerController.getActiveTaskIds();
        const boardHash = computeBoardHash(tasks, activeIds);
        const lastBoardHash = typeof body.lastBoardHash === 'string' ? body.lastBoardHash : '';
        const todayKey = new Date().toISOString().slice(0, 10);
        const lastDateKey = typeof body.lastDateKey === 'string' ? body.lastDateKey : '';
        const hasCheckpoint = Boolean(restoredCheckpoint);

        const dateBlock = !hasCheckpoint || lastDateKey !== todayKey ? getDateAnchor() : '';
        const boardUnchanged = hasCheckpoint && !isWorkerReport && lastBoardHash === boardHash;
        const snapshotBlock = boardUnchanged
          ? 'Board state: unchanged since your last turn (use list_board if you need to inspect it).'
          : `Current Board Snapshot:\n${formatBoardSnapshot(tasks, activeIds)}`;
        const settingsBlock = buildChiefSettingsBlock(runtimeSettings);

        const prompt = buildChiefPrompt({
          dateBlock,
          snapshotBlock,
          settingsBlock,
          isWorkerReport,
          reports,
          message,
        });

        const turn = engine.prompt(prompt, { signal: abortController.signal });
        let emittedText = '';
        for await (const event of turn) {
          if (event.type === 'text_delta') {
            emittedText += event.delta;
            sendSse(res, { type: 'text_delta', delta: event.delta });
          } else if (event.type === 'tool_start') {
            sendSse(res, {
              type: 'tool_start',
              id: event.id,
              name: event.name,
              input: event.input,
            });
          } else if (event.type === 'tool_end') {
            sendSse(res, {
              type: 'tool_end',
              id: event.id,
              name: event.name,
              content: event.content?.slice(0, 1000) ?? '',
              isError: event.isError,
            });
          }
        }

        const result = await turn.result;
        logUsageMetrics(
          isWorkerReport ? 'chief:report' : 'chief:human',
          result.usage,
          llm.model,
          llm.providerLabel,
        );

        if (result.stopReason === 'refused') {
          sendSse(res, {
            type: 'error',
            message:
              emittedText.trim() ||
              'The model request was refused or rate-limited. Check your LLM provider configuration.',
          });
          return;
        }

        if (result.stopReason === 'cancelled' && !emittedText && !abortController.signal.aborted) {
          sendSse(res, {
            type: 'error',
            message:
              lastDiagError || 'The AI turn was interrupted before responding. Please try again.',
          });
          return;
        }

        let nextCheckpoint: string | null = null;
        let checkpointBytes = 0;
        try {
          const cp = await engine.checkpoint();
          checkpointBytes = cp.byteLength;
          if (db && cp.byteLength > 0) {
            await db.saveCheckpoint(ownerId, 'chief', cp, llm.model);
          }
          nextCheckpoint = encodeCheckpoint(cp);
        } catch (cpErr) {
          log.warn('chief_checkpoint_failed', { error: cpErr });
        }

        sendSse(res, {
          type: 'done',
          stopReason: result.stopReason,
          usage: result.usage,
          checkpoint: nextCheckpoint,
          checkpointBytes,
          boardHash,
          dateKey: todayKey,
          model: llm.model,
        });
      } catch (err) {
        if (turnTimedOut) {
          sendSse(res, {
            type: 'error',
            message:
              'Chief of Staff turn timed out after 3 minutes. Please retry with a narrower request.',
          });
        } else {
          log.error('chief_chat_error', { error: err });
          sendSse(res, {
            type: 'error',
            message: safePublicError(err, 'Chief of Staff request failed. Please try again.'),
          });
        }
      } finally {
        clearTimeout(turnTimeout);
        clearInterval(heartbeat);
        sseActiveConnections.dec({ stream_type: 'chief' });
        if (mcpSession) await mcpSession.close().catch(() => {});
        if (engine) await engine.close().catch(() => {});
        if (!res.writableEnded) res.end();
      }
    },
  );
}
