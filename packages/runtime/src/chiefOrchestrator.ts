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
  withSpan,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import { ChiefMutationApplier } from './boardMutations.js';
import { resolveLlmEngineConfig } from './llmProvider.js';
import { buildGuardedMcpSession } from './mcp/mcpGuard.js';
import type { McpVaultStore } from './mcp/mcpVault.js';
import {
  MAX_CHIEF_TURN_MS,
  clampString,
  computeBoardHash,
  formatBoardSnapshot,
  getDateAnchor,
  isWorkerId,
  logUsageMetrics,
  normalizeAgentOverrides,
  normalizeMcpConnectors,
  resolveModelId,
} from './sse.js';
import {
  buildChiefInstructions,
  createChiefTools,
  type ChiefProjectInfo,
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
          ? `Files changed: ${r.filesCreated.join(', ')}`
          : 'Files changed: (none)';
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
    `Instructions:\n- Review each report above using inspect_deliverable if you need the full text.\n- For submitted work: call review_task with verdict "approve" if it meets the brief cleanly (the task's change then lands in the project as soon as its checks pass, and the card moves to Done when it has landed); OR call review_task with verdict "revise" and redispatch: true ONLY if there is a clear concrete gap you can specify; OR keep it in In Review if human input/decision is needed.\n- For interrupted/failed runs: do NOT blindly redispatch; explain the blocker clearly and propose the best next step.\n- Deliver a crisp, executive briefing to the human covering what the worker(s) delivered, the files they changed (visible in each card's Changes tab), your review decision, and next steps.`,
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

export interface ChiefTurnResult {
  replyText: string;
  actions: string[];
  error: string | null;
}

const CHIEF_META_TTL_SECONDS = 7 * 24 * 3600;

/**
 * Runs one of Elena's turns on the server. Events stream through `emit` (the caller relays them
 * to any attached browser); board changes are applied through `applier` as she makes them.
 */
export async function runChiefTurn(opts: {
  ownerId: string;
  human: string | null;
  reports: WorkerReportDTO[];
  config: ServerConfig;
  db: DatabaseStore;
  coord: CoordinationStore | null;
  vault: McpVaultStore | null;
  applier: ChiefMutationApplier;
  /** Projects Elena can file work under. */
  projects: ChiefProjectInfo[];
  emit: (payload: Record<string, unknown>) => Promise<void>;
  signal: AbortSignal;
}): Promise<ChiefTurnResult> {
  const { ownerId, config, db, coord, vault, applier, emit } = opts;
  const log = logger.child({ component: 'chief-turn', ownerId });
  const isWorkerReport = opts.human === null;
  const actions: string[] = [];

  return withSpan(
    'chief.turn',
    { 'dispatch.owner_id': ownerId, 'dispatch.kind': isWorkerReport ? 'worker_report' : 'human' },
    async () => {
      const abortController = new AbortController();
      const onOuterAbort = () => abortController.abort();
      opts.signal.addEventListener('abort', onOuterAbort, { once: true });
      let turnTimedOut = false;
      const turnTimeout = setTimeout(() => {
        turnTimedOut = true;
        abortController.abort();
      }, MAX_CHIEF_TURN_MS);

      let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
      let mcpSession: Awaited<ReturnType<typeof buildGuardedMcpSession>> | null = null;
      try {
        const message = clampString(opts.human ?? '', 8000).trim();
        const reports = opts.reports.slice(0, 8);
        const tasks: BoardTaskDTO[] = await db.listTasks(ownerId);
        const rawSettings = (await db.getWorkspaceSettings(ownerId)) as unknown as Record<string, unknown>;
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

        const agentOverrides = normalizeAgentOverrides(await db.getAgentOverrides(ownerId));
        const workspaceChiefModel = resolveModelId(rawSettings.chiefModel, config.defaultChiefModel);
        const chiefModel =
          agentOverrides.elena?.model && agentOverrides.elena.model !== 'default'
            ? resolveModelId(agentOverrides.elena.model, workspaceChiefModel)
            : workspaceChiefModel;
        const llm = await resolveLlmEngineConfig(config, chiefModel, 'chief');
        const restoredCheckpoint = (await db.getCheckpoint(ownerId, 'chief'))?.bytes;

        const activeTaskIds = async (): Promise<string[]> => {
          if (!coord) return [];
          const prefix = `dispatch:active:${ownerId}:`;
          const keys = await coord.listKeys(prefix).catch(() => [] as string[]);
          return keys.map((k) => k.slice(prefix.length));
        };

        const steerController: ChiefSteerController = {
          getActiveTaskIds: activeTaskIds,
          async steerTask(taskId: string, guidance: string) {
            const rawActive = coord
              ? await coord.get(`dispatch:active:${ownerId}:${taskId}`).catch(() => null)
              : null;
            if (!rawActive || !coord) {
              return { appliedLive: false, reason: 'No active run found for this task.' };
            }
            let meta: { runId?: string; actorId?: WorkerActorId } = {};
            try {
              meta = JSON.parse(rawActive) as typeof meta;
            } catch {
              return { appliedLive: false, reason: 'Invalid active run metadata.' };
            }
            if (!meta.runId) return { appliedLive: false, reason: 'Invalid active run metadata.' };
            await coord.pushSteer(meta.runId, guidance);
            return { appliedLive: true, actorId: meta.actorId };
          },
        };

        const chiefTools = createChiefTools(
          ownerId,
          tasks,
          (mutation) => {
            applier.enqueue(mutation);
            void emit({ type: 'mutation', mutation });
          },
          runtimeSettings,
          steerController,
          isWorkerReport,
          {
            offlineMode: config.offlineMode,
            searchUrl: config.searchUrl,
            projects: opts.projects,
            lastIssuedTaskNumber: await db.lastIssuedTaskNumber(ownerId),
          },
        );

        const mcpConnectors = normalizeMcpConnectors(await db.listMcpConnectors(ownerId), {
          allowLocalUrls: config.mcpAllowLocalUrls,
        });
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
              onApprovalRequest: (approval) => void emit({ type: 'mcp_approval', approval }),
              onProgress: (progress) => void emit({ type: 'mcp_progress', ...progress }),
              onDriftDetected: (drift) => void emit({ type: 'mcp_drift', drift }),
              onStepUpRequired: (stepUp) => void emit({ type: 'mcp_step_up', stepUp }),
              onToolEvent: (info) => void emit({ type: 'mcp_tool', ...info }),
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
            } else if (ev.type === 'transport.response' && typeof ev.status === 'number' && ev.status >= 400) {
              log.warn('chief_transport_http_error', { status: ev.status, model: llm.model });
            }
          },
        };
        engine =
          llm.provider === 'google'
            ? await createFxEngine({ provider: 'google', ...sharedEngineOpts })
            : await createFxEngine({ provider: llm.provider, ...sharedEngineOpts });

        const activeIds = await activeTaskIds();
        const boardHash = computeBoardHash(tasks, activeIds);
        const metaKey = `dispatch:chief:meta:${ownerId}`;
        let lastMeta: { boardHash?: string; dateKey?: string } = {};
        try {
          lastMeta = JSON.parse((coord ? await coord.get(metaKey).catch(() => null) : null) ?? '{}') as typeof lastMeta;
        } catch {
          lastMeta = {};
        }
        const todayKey = new Date().toISOString().slice(0, 10);
        const hasCheckpoint = Boolean(restoredCheckpoint);
        const dateBlock = !hasCheckpoint || lastMeta.dateKey !== todayKey ? getDateAnchor() : '';
        const boardUnchanged = hasCheckpoint && !isWorkerReport && lastMeta.boardHash === boardHash;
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
            await emit({ type: 'text_delta', delta: event.delta });
          } else if (event.type === 'tool_start') {
            await emit({ type: 'tool_start', id: event.id, name: event.name, input: event.input });
          } else if (event.type === 'tool_end') {
            await emit({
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
          const text =
            emittedText.trim() ||
            'The model request was refused or rate-limited. Check your LLM provider configuration.';
          return { replyText: '', actions, error: text };
        }
        if (result.stopReason === 'cancelled' && !emittedText) {
          if (opts.signal.aborted) return { replyText: '', actions, error: 'Stopped.' };
          return {
            replyText: '',
            actions,
            error: lastDiagError || 'The AI turn was interrupted before responding. Please try again.',
          };
        }

        try {
          const cp = await engine.checkpoint();
          if (cp.byteLength > 0) await db.saveCheckpoint(ownerId, 'chief', cp, llm.model);
        } catch (cpErr) {
          log.warn('chief_checkpoint_failed', { error: cpErr });
        }
        await coord
          ?.setEx(metaKey, CHIEF_META_TTL_SECONDS, JSON.stringify({ boardHash, dateKey: todayKey }))
          .catch(() => {});
        await emit({ type: 'done', stopReason: result.stopReason, usage: result.usage, model: llm.model });
        return { replyText: emittedText.trim(), actions, error: null };
      } catch (err) {
        if (turnTimedOut) {
          return {
            replyText: '',
            actions,
            error: 'Chief of Staff turn timed out after 3 minutes. Please retry with a narrower request.',
          };
        }
        if (opts.signal.aborted) return { replyText: '', actions, error: 'Stopped.' };
        log.error('chief_turn_error', { error: err });
        return {
          replyText: '',
          actions,
          error: safePublicError(err, 'Chief of Staff request failed. Please try again.'),
        };
      } finally {
        clearTimeout(turnTimeout);
        opts.signal.removeEventListener('abort', onOuterAbort);
        if (mcpSession) await mcpSession.close().catch(() => {});
        if (engine) await engine.close().catch(() => {});
      }
    },
  );
}
