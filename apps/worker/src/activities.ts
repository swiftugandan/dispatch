import { Context } from '@temporalio/activity';
import { createFxEngine } from 'libfx/node';
import {
  ACTOR_ROSTER,
  VALIDATION_LIMITS,
  describeRunEventForLog,
  type BoardTaskDTO,
  type SpecialistStepInput,
  type SpecialistStepOutput,
} from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import {
  logger,
  withExtractedSpan,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import {
  buildGuardedMcpSession,
  buildWorkerInstructions,
  buildWorkerTools,
  getDateAnchor,
  logUsageMetrics,
  resolveLlmEngineConfig,
  type McpVaultStore,
  type SandboxExecutor,
} from '@dispatch/runtime';

export interface AgentActivityDeps {
  config: ServerConfig;
  db: DatabaseStore;
  coord: CoordinationStore;
  vault: McpVaultStore;
  sandbox: SandboxExecutor;
}

const TRANSIENT_ERROR_RE =
  /(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|fetch failed|socket hang up|network error|rate[- ]?limit|too many requests|temporarily unavailable|overloaded|service unavailable|bad gateway|gateway timeout|\b429\b|\b500\b|\b502\b|\b503\b|\b504\b)/i;

const PERMANENT_ERROR_RE =
  /(invalid api key|unauthorized|forbidden|permission denied|not configured|must be configured|invalid task|validation failed|\b400\b|\b401\b|\b403\b|\b404\b)/i;

export function isTransientAgentError(err: unknown): boolean {
  const message =
    err instanceof Error
      ? `${err.name}: ${err.message} ${String((err as { code?: unknown }).code ?? '')}`
      : String(err ?? '');
  if (!message.trim()) return false;
  if (PERMANENT_ERROR_RE.test(message)) return false;
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  if (Number.isFinite(status)) {
    if (status === 429 || (status >= 500 && status <= 599)) return true;
    if (status >= 400 && status < 500) return false;
  }
  return TRANSIENT_ERROR_RE.test(message);
}

async function clearActiveRunIfOwned(
  coord: CoordinationStore,
  ownerId: string,
  taskId: string,
  runId: string,
): Promise<void> {
  const key = `dispatch:active:${ownerId}:${taskId}`;
  const raw = await coord.get(key).catch(() => null);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as { runId?: string };
    if (parsed.runId && parsed.runId !== runId) return;
  } catch {
    // Delete malformed entry
  }
  await coord.del(key).catch(() => {});
}

export function createAgentActivities(deps: AgentActivityDeps) {
  return {
    async clearActiveRunActivity(input: {
      ownerId: string;
      taskId: string;
      runId: string;
    }): Promise<void> {
      await clearActiveRunIfOwned(deps.coord, input.ownerId, input.taskId, input.runId);
    },

    async runSpecialistStepActivity(input: SpecialistStepInput): Promise<SpecialistStepOutput> {
      const { ownerId, taskId, actorId, runId, workflowId } = input;
      const log = logger.child({
        component: 'temporal-activity',
        runId,
        taskId,
        actorId,
        ownerId,
      });

      return withExtractedSpan(
        'temporal.activity.run_specialist_step',
        input.traceContext,
        {
          'dispatch.owner_id': ownerId,
          'dispatch.task_id': taskId,
          'dispatch.actor_id': actorId,
          'dispatch.step': input.stepNumber,
        },
        async () => {
          let attempt = 1;
          try {
            attempt = Context.current().info.attempt || 1;
          } catch {
            // Outside Temporal activity context (e.g. unit test)
          }
          const maxAttempts = 3;

          const emit = async (payload: Record<string, unknown>) => {
            await deps.coord.appendRunEvent(runId, payload).catch(() => {});
            // Persist the activity log here, not in the browser, so it stays complete when no
            // tab is attached to the run.
            const entry = describeRunEventForLog(actorId, payload);
            if (entry) {
              try {
                await deps.db.appendTaskLog(ownerId, taskId, entry);
                await deps.coord
                  .publishBoardEvent(ownerId, { type: 'task_log_added', taskId })
                  .catch(() => {});
              } catch (logErr) {
                log.warn('task_log_append_failed', { error: logErr });
              }
            }
          };

          const abortController = new AbortController();
          const heartbeatTimer = setInterval(() => {
            try {
              Context.current().heartbeat({ stepNumber: input.stepNumber, attempt, ts: Date.now() });
            } catch {
              // Outside Temporal activity context
            }
          }, 10_000);

          let sandboxSession: Awaited<ReturnType<SandboxExecutor['openSession']>> | null = null;
          let mcpSession: Awaited<ReturnType<typeof buildGuardedMcpSession>> | null = null;
          let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
          let steerPoller: ReturnType<typeof setInterval> | null = null;

          try {
            sandboxSession = await deps.sandbox.openSession(ownerId, taskId);

            const checkpointScope = `task:${taskId}`;
            const existingCheckpoint = await deps.db.getCheckpoint(ownerId, checkpointScope);
            const currentTask: BoardTaskDTO =
              (await deps.db.getTask(ownerId, taskId)) ?? input.task;
            const boardTasks: BoardTaskDTO[] =
              (await deps.db.listTasks(ownerId).catch(() => input.boardTasks)) || input.boardTasks;

            let latestDeliverable = currentTask.deliverable;
            let pauseRequestedForApproval = false;

            const tools = buildWorkerTools(
              actorId,
              boardTasks,
              (status) => {
                void emit({ type: 'status', status });
                void deps.db
                  .updateTask(ownerId, taskId, { liveStatus: status.slice(0, 200) })
                  .then(() =>
                    deps.coord.publishBoardEvent(ownerId, { type: 'task_updated', taskId }),
                  )
                  .catch(() => {});
              },
              (deliverable) => {
                latestDeliverable = deliverable;
                void emit({ type: 'deliverable', deliverable });
                void deps.db
                  .updateTask(ownerId, taskId, { deliverable })
                  .then(() =>
                    deps.coord.publishBoardEvent(ownerId, { type: 'task_updated', taskId }),
                  )
                  .catch(() => {});
              },
              sandboxSession,
              abortController.signal,
              { offlineMode: deps.config.offlineMode },
            );

            const connectors = input.mcpConnectors ?? (await deps.db.listMcpConnectors(ownerId));
            mcpSession = await buildGuardedMcpSession({
              vault: deps.vault,
              coord: deps.coord,
              ownerId,
              actorId,
              taskId,
              workflowId,
              preApprovedTools: input.preApprovedTools,
              oneShotApprovedTools: input.oneShotApprovedTools,
              pauseOnApproval: true,
              onRequestPause: () => {
                pauseRequestedForApproval = true;
                abortController.abort();
              },
              connectors,
              signal: abortController.signal,
              allowLocalUrls: deps.config.mcpAllowLocalUrls,
              callbacks: {
                onApprovalRequest: (approval) => {
                  void emit({ type: 'status', status: `Awaiting approval: ${approval.toolName}` });
                  void emit({ type: 'mcp_approval', approval });
                  void deps.db
                    .updateTask(ownerId, taskId, {
                      liveStatus: `Awaiting approval: ${approval.toolName}`,
                    })
                    .then(() =>
                      deps.coord.publishBoardEvent(ownerId, { type: 'task_updated', taskId }),
                    )
                    .catch(() => {});
                },
                onProgress: (progress) => {
                  void emit({
                    type: 'status',
                    status: `${progress.connectorName}: ${progress.message}`.slice(0, 180),
                  });
                  void emit({ type: 'mcp_progress', ...progress });
                },
                onDriftDetected: (drift) => void emit({ type: 'mcp_drift', drift }),
                onStepUpRequired: (stepUp) => void emit({ type: 'mcp_step_up', stepUp }),
                onToolEvent: (info) => void emit({ type: 'mcp_tool', ...info }),
              },
            });

            const actorOverride = input.agentOverrides?.[actorId];
            const requestedModel =
              actorOverride?.model && actorOverride.model !== 'default'
                ? actorOverride.model
                : input.model;
            const llm = await resolveLlmEngineConfig(deps.config, requestedModel, 'worker');

            const workerInstructionsBase = buildWorkerInstructions(actorId, true, actorOverride);
            const workerInstructions =
              mcpSession.systemNotes.length > 0
                ? `${workerInstructionsBase}\n\n## External MCP Connectors\n${mcpSession.systemNotes.join('\n')}`
                : workerInstructionsBase;

            let lastDiagError = '';
            let lastTransportStatus: number | null = null;
            const sharedEngineOpts = {
              model: llm.model,
              credentials: async () => ({ apiKey: llm.apiKey }),
              fetch: llm.fetch,
              instructions: workerInstructions,
              tools: [...tools, ...mcpSession.tools],
              checkpoint: existingCheckpoint?.bytes,
              onEvent: (ev: { type: string; error?: string; status?: number }) => {
                if (ev.type === 'transport.error' && ev.error) {
                  lastDiagError = ev.error;
                  log.error('llm_transport_error', { error: ev.error, model: llm.model });
                } else if (
                  ev.type === 'transport.response' &&
                  typeof ev.status === 'number' &&
                  ev.status >= 400
                ) {
                  lastTransportStatus = ev.status;
                  log.warn('llm_transport_http_error', { status: ev.status, model: llm.model });
                }
              },
            };
            engine =
              llm.provider === 'google'
                ? await createFxEngine({ provider: 'google', ...sharedEngineOpts })
                : await createFxEngine({ provider: llm.provider, ...sharedEngineOpts });

            const promptText =
              input.stepNumber > 1 && input.resumeNote
                ? input.resumeNote
                : [
                    getDateAnchor(),
                    `Assigned Task: ${currentTask.code} — ${currentTask.title}`,
                    `Priority: ${currentTask.priority}`,
                    `Task Description:\n${currentTask.description || '(none provided)'}`,
                    currentTask.chiefNotes
                      ? `Elena's Briefing / Revision Notes:\n${currentTask.chiefNotes}`
                      : '',
                    currentTask.deliverable
                      ? `Existing Draft (revise & improve rather than ignoring):\n${currentTask.deliverable.slice(0, VALIDATION_LIMITS.deliverableMax)}`
                      : '',
                    'Begin executing your assignment now. Use available tools, log key steps, and call submit_deliverable when complete.',
                  ]
                    .filter(Boolean)
                    .join('\n\n');

            await emit({
              type: 'status',
              status: `${ACTOR_ROSTER[actorId].name} is working…`,
            });

            const turn = engine.prompt(promptText, { signal: abortController.signal });

            for (const guidance of input.pendingSteers) {
              turn.steer(guidance);
            }

            steerPoller = setInterval(async () => {
              try {
                const steers = await deps.coord.popSteers(runId);
                for (const guidance of steers) {
                  turn.steer(guidance);
                  await emit({ type: 'steered', text: guidance });
                }
              } catch {
                // ignore transient steer poll error
              }
            }, 700);

            // Publish sandbox files while the turn is still running so the Files tab fills in.
            // Syncs run in the background, at most one at a time and at most once per interval;
            // `flush` waits for the last one and runs a final sync so no change is left behind.
            const session = sandboxSession;
            if (!session) throw new Error('Sandbox session is not open.');
            const MID_TURN_SYNC_INTERVAL_MS = 3000;
            let syncInFlight: Promise<unknown> | null = null;
            let syncTimer: ReturnType<typeof setTimeout> | null = null;
            let lastSyncStartedAt = 0;
            let syncFailureLogged = false;
            const runMidTurnSync = () => {
              syncTimer = null;
              if (syncInFlight) return;
              lastSyncStartedAt = Date.now();
              syncInFlight = session
                .syncToObjectStore()
                .catch((syncErr) => {
                  if (syncFailureLogged) return;
                  syncFailureLogged = true;
                  log.warn('workspace_sync_failed', { error: syncErr });
                })
                .finally(() => {
                  syncInFlight = null;
                });
            };
            const requestMidTurnSync = () => {
              if (syncTimer) return;
              const wait = Math.max(0, lastSyncStartedAt + MID_TURN_SYNC_INTERVAL_MS - Date.now());
              syncTimer = setTimeout(runMidTurnSync, wait);
            };
            const flushWorkspaceSync = async (): Promise<string[]> => {
              if (syncTimer) {
                clearTimeout(syncTimer);
                syncTimer = null;
              }
              await syncInFlight;
              return session.syncToObjectStore().catch((syncErr) => {
                log.warn('workspace_sync_failed', { error: syncErr });
                return [] as string[];
              });
            };

            let streamedText = '';
            for await (const event of turn) {
              if (event.type === 'text_delta') {
                streamedText += event.delta;
                await emit({ type: 'text_delta', delta: event.delta });
              } else if (event.type === 'user_message') {
                await emit({ type: 'steered', text: event.text });
              } else if (event.type === 'tool_start') {
                await emit({
                  type: 'tool_start',
                  id: event.id,
                  name: event.name,
                  input: event.input,
                });
              } else if (event.type === 'tool_end') {
                await emit({
                  type: 'tool_end',
                  id: event.id,
                  name: event.name,
                  content: event.content?.slice(0, 800) ?? '',
                  isError: event.isError,
                });
                requestMidTurnSync();
              }
            }

            const result = await turn.result;
            logUsageMetrics(
              `worker:${actorId}:${currentTask.code}`,
              result.usage,
              llm.model,
              llm.providerLabel,
            );

            try {
              const cp = await engine.checkpoint();
              if (cp && cp.byteLength > 0) {
                await deps.db.saveCheckpoint(ownerId, checkpointScope, cp, llm.model);
              }
            } catch (cpErr) {
              log.warn('checkpoint_save_failed', { error: cpErr });
            }

            const workspaceFiles = await flushWorkspaceSync();

            const pendingApproval = mcpSession.getPendingPauseApproval();
            if (pauseRequestedForApproval && pendingApproval) {
              log.info('activity_paused_for_mcp_approval', {
                approvalId: pendingApproval.approvalId,
                toolName: pendingApproval.toolName,
              });
              return {
                outcome: 'awaiting_approval',
                pendingApproval,
                workspaceFiles,
                model: llm.model,
              };
            }

            if (result.stopReason === 'refused') {
              const errMsg =
                streamedText.trim() ||
                lastDiagError ||
                'The model request was refused or rate-limited. Check your LLM provider configuration.';
              if (
                (lastTransportStatus === 429 ||
                  (lastTransportStatus !== null && lastTransportStatus >= 500) ||
                  isTransientAgentError(new Error(errMsg))) &&
                attempt < maxAttempts
              ) {
                const retryErr = new Error(errMsg) as Error & { status?: number };
                if (lastTransportStatus !== null) retryErr.status = lastTransportStatus;
                throw retryErr;
              }
              await emit({ type: 'error', message: errMsg });
              await clearActiveRunIfOwned(deps.coord, ownerId, taskId, runId);
              return { outcome: 'failed', errorMessage: errMsg, workspaceFiles, model: llm.model };
            }

            if (result.stopReason === 'cancelled' && !streamedText && !pauseRequestedForApproval) {
              const errMsg = lastDiagError || 'The worker turn was interrupted before responding.';
              if (isTransientAgentError(new Error(errMsg)) && attempt < maxAttempts) {
                throw new Error(errMsg);
              }
              await emit({ type: 'error', message: errMsg });
              await clearActiveRunIfOwned(deps.coord, ownerId, taskId, runId);
              return { outcome: 'failed', errorMessage: errMsg, workspaceFiles, model: llm.model };
            }

            await deps.db
              .updateTask(ownerId, taskId, {
                column: 'in_review',
                liveStatus: `${ACTOR_ROSTER[actorId].name} submitted deliverable for review`,
                deliverable:
                  latestDeliverable || streamedText.slice(0, VALIDATION_LIMITS.deliverableMax),
              })
              .catch(() => {});
            await deps.coord
              .publishBoardEvent(ownerId, { type: 'task_completed', taskId, actorId })
              .catch(() => {});
            await clearActiveRunIfOwned(deps.coord, ownerId, taskId, runId);

            await emit({
              type: 'done',
              stopReason: result.stopReason,
              usage: result.usage,
              finalText: streamedText.slice(0, 4000),
              model: llm.model,
              workspaceFiles,
            });

            return {
              outcome: 'completed',
              stopReason: result.stopReason,
              finalText: streamedText.slice(0, 4000),
              deliverable: latestDeliverable,
              workspaceFiles,
              model: llm.model,
            };
          } catch (err) {
            const message = err instanceof Error ? err.message : 'Agent execution failed.';
            if (isTransientAgentError(err) && attempt < maxAttempts) {
              log.warn('activity_transient_failure_retrying', {
                attempt,
                maxAttempts,
                error: err,
              });
              await emit({
                type: 'status',
                status: `Temporary provider/network error (attempt ${attempt}/${maxAttempts}) — retrying…`,
              });
              throw err;
            }
            log.error('activity_failed', { attempt, error: err });
            await emit({ type: 'error', message });
            await clearActiveRunIfOwned(deps.coord, ownerId, taskId, runId);
            return {
              outcome: 'failed',
              errorMessage: message,
              workspaceFiles: [],
              model: input.model || deps.config.defaultWorkerModel,
            };
          } finally {
            clearInterval(heartbeatTimer);
            if (steerPoller) clearInterval(steerPoller);
            if (mcpSession) await mcpSession.close().catch(() => {});
            if (engine) await engine.close().catch(() => {});
            if (sandboxSession) await sandboxSession.dispose().catch(() => {});
          }
        },
      );
    },
  };
}
