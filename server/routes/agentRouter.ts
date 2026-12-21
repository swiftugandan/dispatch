import { Router, type RequestHandler, type Response } from 'express';
import { createFxEngine, type FxEngineTurn } from 'libfx/node';
import {
  ACTOR_ROSTER,
  VALIDATION_LIMITS,
  type BoardTaskDTO,
  type WorkerActorId,
  type WorkerReportDTO,
} from '../../src/shared/types.ts';
import {
  agentRunRequestSchema,
  chiefChatRequestSchema,
  steerAgentRequestSchema,
} from '../../src/shared/schemas.ts';
import type { AuthenticatedRequest } from '../firebaseAuth.ts';
import { safePublicError, sendApiError } from '../http/errors.ts';
import {
  createRateLimitMiddleware,
  validateBody,
  type RateLimiter,
} from '../http/middleware.ts';
import { buildGuardedMcpSession } from '../mcpGuard.ts';
import type { ActiveWorkerRegistry } from '../runtime/activeTurns.ts';
import {
  MAX_CHIEF_TURN_MS,
  MAX_CONCURRENT_WORKERS_PER_USER,
  MAX_WORKER_TURN_MS,
  clampString,
  computeBoardHash,
  createAiStudioFetch,
  decodeCheckpoint,
  encodeCheckpoint,
  formatBoardSnapshot,
  getApiKey,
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
} from '../runtime/sse.ts';
import {
  buildChiefInstructions,
  createChiefTools,
  type ChiefRuntimeSettings,
} from '../tools/chiefTools.ts';
import { buildWorkerInstructions, buildWorkerTools } from '../tools/workerTools.ts';
import { listWorkspaceFiles } from '../workspaceSandbox.ts';

export interface AgentRouterDeps {
  authMiddleware: RequestHandler;
  rateLimiter: RateLimiter;
  activeTurns: ActiveWorkerRegistry;
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();

  // Chief of Staff (Elena) SSE endpoint powered by libfx + Gemini
  router.post(
    '/api/chief/chat',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'chief',
      maxRequests: 25,
      windowMs: 60_000,
      message: 'Too many requests. Please wait a moment and try again.',
    }),
    validateBody(chiefChatRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;

      setupSse(res);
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
        const apiKey = getApiKey();
        const message = clampString(req.body?.message, 8000).trim();
        const isWorkerReport = req.body?.kind === 'worker_report';
        const reports: WorkerReportDTO[] = Array.isArray(req.body?.reports)
          ? (req.body.reports.slice(0, 8) as WorkerReportDTO[])
          : [];
        const tasks: BoardTaskDTO[] = normalizeBoardTasks(req.body?.tasks);
        const checkpointBase64: string | null =
          typeof req.body?.checkpoint === 'string' ? req.body.checkpoint : null;

        if (!message && (!isWorkerReport || reports.length === 0)) {
          sendSse(res, { type: 'error', message: 'Message cannot be empty.' });
          res.end();
          return;
        }

        const rawSettings = (req.body?.settings ?? {}) as Record<string, unknown>;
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

        const agentOverrides = normalizeAgentOverrides(req.body?.agentOverrides);
        const workspaceChiefModel = resolveModelId(rawSettings.chiefModel);
        const chiefModel =
          agentOverrides.elena?.model && agentOverrides.elena.model !== 'default'
            ? resolveModelId(agentOverrides.elena.model, workspaceChiefModel)
            : workspaceChiefModel;
        const restoredCheckpoint = decodeCheckpoint(checkpointBase64);
        const chiefTools = createChiefTools(
          ownerId,
          tasks,
          (mutation) => {
            sendSse(res, { type: 'mutation', mutation });
          },
          runtimeSettings,
          deps.activeTurns,
          isWorkerReport,
        );

        const mcpConnectors = normalizeMcpConnectors(req.body?.mcpConnectors);
        mcpSession = await buildGuardedMcpSession({
          ownerId,
          actorId: 'elena',
          connectors: mcpConnectors,
          signal: abortController.signal,
          callbacks: {
            onApprovalRequest: (approval) => sendSse(res, { type: 'mcp_approval', approval }),
            onProgress: (progress) => sendSse(res, { type: 'mcp_progress', ...progress }),
            onDriftDetected: (drift) => sendSse(res, { type: 'mcp_drift', drift }),
            onStepUpRequired: (stepUp) => sendSse(res, { type: 'mcp_step_up', stepUp }),
            onToolEvent: (info) => sendSse(res, { type: 'mcp_tool', ...info }),
          },
        });
        const chiefInstructionsBase = buildChiefInstructions(agentOverrides);
        const chiefInstructions =
          mcpSession.systemNotes.length > 0
            ? `${chiefInstructionsBase}\n\n## External MCP Connectors\n${mcpSession.systemNotes.join('\n')}`
            : chiefInstructionsBase;

        let lastDiagError = '';
        engine = await createFxEngine({
          provider: 'google',
          model: chiefModel,
          credentials: async () => ({ apiKey }),
          fetch: createAiStudioFetch(),
          instructions: chiefInstructions,
          tools: [...chiefTools, ...mcpSession.tools],
          checkpoint: restoredCheckpoint,
          onEvent: (ev) => {
            if (ev.type === 'transport.error') {
              lastDiagError = ev.error;
              console.error('[libfx chief transport.error]', ev.error);
            } else if (ev.type === 'transport.response' && ev.status >= 400) {
              console.error('[libfx chief transport.response]', ev.status, ev.model);
            }
          },
        });

        const activeIds = deps.activeTurns.getActiveTaskIdsForOwner(ownerId);
        const boardHash = computeBoardHash(tasks, activeIds);
        const lastBoardHash = typeof req.body?.lastBoardHash === 'string' ? req.body.lastBoardHash : '';
        const todayKey = new Date().toISOString().slice(0, 10);
        const lastDateKey = typeof req.body?.lastDateKey === 'string' ? req.body.lastDateKey : '';
        const hasCheckpoint = Boolean(restoredCheckpoint);

        const dateBlock = !hasCheckpoint || lastDateKey !== todayKey ? getDateAnchor() : '';
        const boardUnchanged = hasCheckpoint && !isWorkerReport && lastBoardHash === boardHash;
        const snapshotBlock = boardUnchanged
          ? `Board state: unchanged since your last turn (use list_board if you need to inspect it).`
          : `Current Board Snapshot:\n${formatBoardSnapshot(tasks, activeIds)}`;

        const settingsConstraints: string[] = [];
        if (!runtimeSettings.autoDispatchEnabled) {
          settingsConstraints.push(
            'Admin policy: auto-dispatch is paused. Stage assignments in Assigned instead of starting workers immediately.',
          );
        }
        if (runtimeSettings.disabledActors.size > 0) {
          const pausedNames = Array.from(runtimeSettings.disabledActors)
            .map((id) => ACTOR_ROSTER[id].name)
            .join(', ');
          settingsConstraints.push(
            `Admin policy: paused specialist(s) — do not assign work to ${pausedNames}.`,
          );
        }
        settingsConstraints.push(
          runtimeSettings.maxAutoRevisions === 0
            ? 'Admin policy: do NOT auto-redispatch revisions on worker reports (hold cards in In Review for human review).'
            : `Admin policy: allow at most ${runtimeSettings.maxAutoRevisions} automatic revision${runtimeSettings.maxAutoRevisions === 1 ? '' : 's'} per task on worker reports.`,
        );
        if (runtimeSettings.chiefCustomGuidance) {
          settingsConstraints.push(
            `Workspace house guidance:\n${runtimeSettings.chiefCustomGuidance}`,
          );
        }
        const settingsBlock = settingsConstraints.join('\n\n');

        let prompt: string;
        if (isWorkerReport && reports.length > 0) {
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

          prompt = [
            dateBlock,
            snapshotBlock,
            `Internal Team Report(s) delivered automatically to Elena (NOT sent by the human):\n\n${formattedReports}`,
            `Instructions:\n- Review each report above using inspect_deliverable if you need the full text.\n- For submitted work: call review_task with verdict "approve" (moves to Done) if it meets the brief cleanly; OR call review_task with verdict "revise" and redispatch: true ONLY if there is a clear concrete gap you can specify; OR keep it in In Review if human input/decision is needed.\n- For interrupted/failed runs: do NOT blindly redispatch; explain the blocker clearly and propose the best next step.\n- Deliver a crisp, executive briefing to the human covering what the worker(s) delivered, any sandbox filenames in the Files tab, your review decision, and next steps.`,
            settingsBlock,
          ]
            .filter(Boolean)
            .join('\n\n---\n\n');
        } else {
          prompt = [dateBlock, snapshotBlock, settingsBlock, `Message from Human:\n${message}`]
            .filter(Boolean)
            .join('\n\n---\n\n');
        }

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
        logUsageMetrics(isWorkerReport ? 'chief:report' : 'chief:human', result.usage);

        if (result.stopReason === 'refused') {
          sendSse(res, {
            type: 'error',
            message:
              emittedText.trim() ||
              'The model request was refused or rate-limited. Check your API quota in Settings > Secrets.',
          });
          return;
        }

        if (result.stopReason === 'cancelled' && !emittedText && !abortController.signal.aborted) {
          sendSse(res, {
            type: 'error',
            message: lastDiagError || 'The AI turn was interrupted before responding. Please try again.',
          });
          return;
        }

        let nextCheckpoint: string | null = null;
        let checkpointBytes = 0;
        try {
          const cp = await engine.checkpoint();
          checkpointBytes = cp.byteLength;
          nextCheckpoint = encodeCheckpoint(cp);
        } catch (cpErr) {
          console.warn('Could not snapshot chief checkpoint:', cpErr);
        }

        sendSse(res, {
          type: 'done',
          stopReason: result.stopReason,
          usage: result.usage,
          checkpoint: nextCheckpoint,
          checkpointBytes,
          boardHash,
          dateKey: todayKey,
          model: chiefModel,
        });
      } catch (err) {
        if (turnTimedOut) {
          sendSse(res, {
            type: 'error',
            message: 'Chief of Staff turn timed out after 3 minutes. Please retry with a narrower request.',
          });
        } else {
          console.error('Chief chat error:', err);
          sendSse(res, {
            type: 'error',
            message: safePublicError(err, 'Chief of Staff request failed. Please try again.'),
          });
        }
      } finally {
        clearTimeout(turnTimeout);
        clearInterval(heartbeat);
        if (mcpSession) {
          try {
            await mcpSession.close();
          } catch {
            // ignore mcp close errors
          }
        }
        if (engine) {
          try {
            await engine.close();
          } catch {
            // ignore close errors
          }
        }
        if (!res.writableEnded) res.end();
      }
    },
  );

  // Agent Actor Execution SSE endpoint powered by libfx + Gemini
  router.post(
    '/api/agent/run',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'worker',
      maxRequests: 20,
      windowMs: 60_000,
      message: 'Too many worker runs started. Please wait a moment.',
    }),
    validateBody(agentRunRequestSchema),
    async (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const taskId = String(req.body.task.id).trim();
      const actorId: WorkerActorId = req.body.actorId;

      if (deps.activeTurns.has(ownerId, taskId)) {
        sendApiError(res, 409, 'TASK_ALREADY_RUNNING', 'This task is already running live.');
        return;
      }
      if (deps.activeTurns.getActiveTaskIdsForOwner(ownerId).length >= MAX_CONCURRENT_WORKERS_PER_USER) {
        sendApiError(
          res,
          429,
          'CONCURRENCY_LIMIT_REACHED',
          `Maximum of ${MAX_CONCURRENT_WORKERS_PER_USER} concurrent agent runs reached.`,
        );
        return;
      }

      setupSse(res);
      const heartbeat = startSseHeartbeat(res);

      const normalizedSingle = normalizeBoardTasks([req.body.task])[0];
      if (!normalizedSingle) {
        clearInterval(heartbeat);
        sendSse(res, { type: 'error', message: 'Invalid task payload.' });
        res.end();
        return;
      }
      const task: BoardTaskDTO = normalizedSingle;
      const checkpointBase64: string | null =
        typeof req.body?.checkpoint === 'string' ? req.body.checkpoint : null;

      const abortController = new AbortController();
      let turnTimedOut = false;
      const turnTimeout = setTimeout(() => {
        turnTimedOut = true;
        abortController.abort();
      }, MAX_WORKER_TURN_MS);
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
      let mcpSession: Awaited<ReturnType<typeof buildGuardedMcpSession>> | null = null;
      let activeTurnRef: FxEngineTurn | null = null;
      try {
        const apiKey = getApiKey();
        const workspaceContext = { ownerId, taskId };
        const restoredCheckpoint = decodeCheckpoint(checkpointBase64);

        const boardTasks: BoardTaskDTO[] = normalizeBoardTasks(req.body?.boardTasks);
        const tools = buildWorkerTools(
          actorId,
          boardTasks,
          (status) => sendSse(res, { type: 'status', status }),
          (deliverable) => sendSse(res, { type: 'deliverable', deliverable }),
          workspaceContext,
          abortController.signal,
        );

        const mcpConnectors = normalizeMcpConnectors(req.body?.mcpConnectors);
        mcpSession = await buildGuardedMcpSession({
          ownerId,
          actorId,
          taskId,
          connectors: mcpConnectors,
          signal: abortController.signal,
          callbacks: {
            onApprovalRequest: (approval) => {
              sendSse(res, {
                type: 'status',
                status: `Awaiting approval: ${approval.toolName}`,
              });
              sendSse(res, { type: 'mcp_approval', approval });
            },
            onProgress: (progress) => {
              sendSse(res, {
                type: 'status',
                status: `${progress.connectorName}: ${progress.message}`.slice(0, 180),
              });
              sendSse(res, { type: 'mcp_progress', ...progress });
            },
            onDriftDetected: (drift) => sendSse(res, { type: 'mcp_drift', drift }),
            onStepUpRequired: (stepUp) => sendSse(res, { type: 'mcp_step_up', stepUp }),
            onToolEvent: (info) => sendSse(res, { type: 'mcp_tool', ...info }),
          },
        });

        const agentOverrides = normalizeAgentOverrides(req.body?.agentOverrides);
        const actorOverride = agentOverrides[actorId];
        const workspaceWorkerModel = resolveModelId(req.body?.model);
        const workerModel =
          actorOverride?.model && actorOverride.model !== 'default'
            ? resolveModelId(actorOverride.model, workspaceWorkerModel)
            : workspaceWorkerModel;
        const workerInstructionsBase = buildWorkerInstructions(actorId, true, actorOverride);
        const workerInstructions =
          mcpSession.systemNotes.length > 0
            ? `${workerInstructionsBase}\n\n## External MCP Connectors\n${mcpSession.systemNotes.join('\n')}`
            : workerInstructionsBase;
        let lastDiagError = '';
        engine = await createFxEngine({
          provider: 'google',
          model: workerModel,
          credentials: async () => ({ apiKey }),
          fetch: createAiStudioFetch(),
          instructions: workerInstructions,
          tools: [...tools, ...mcpSession.tools],
          checkpoint: restoredCheckpoint,
          onEvent: (ev) => {
            if (ev.type === 'transport.error') {
              lastDiagError = ev.error;
              console.error(`[libfx worker:${actorId} transport.error]`, ev.error);
            } else if (ev.type === 'transport.response' && ev.status >= 400) {
              console.error(`[libfx worker:${actorId} transport.response]`, ev.status, ev.model);
            }
          },
        });

        const taskBrief = [
          getDateAnchor(),
          `Assigned Task: ${task.code} — ${task.title}`,
          `Priority: ${task.priority}`,
          `Task Description:\n${task.description || '(none provided)'}`,
          task.chiefNotes ? `Elena's Briefing / Revision Notes:\n${task.chiefNotes}` : '',
          task.deliverable
            ? `Existing Draft (revise & improve rather than ignoring):\n${task.deliverable.slice(0, VALIDATION_LIMITS.deliverableMax)}`
            : '',
          `Begin executing your assignment now. Use web_search and read_url for live facts/sources whenever relevant, log key steps with your tool, and call submit_deliverable with clickable Markdown links when complete.`,
        ]
          .filter(Boolean)
          .join('\n\n');

        const turn = engine.prompt(taskBrief, { signal: abortController.signal });
        activeTurnRef = turn;
        deps.activeTurns.set({ ownerId, taskId, actorId, turn, startedAt: Date.now() });

        sendSse(res, {
          type: 'status',
          status: `${ACTOR_ROSTER[actorId].name} is working…`,
        });

        let streamedText = '';
        for await (const event of turn) {
          if (event.type === 'text_delta') {
            streamedText += event.delta;
            sendSse(res, { type: 'text_delta', delta: event.delta });
          } else if (event.type === 'user_message') {
            sendSse(res, { type: 'steered', text: event.text });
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
              content: event.content?.slice(0, 800) ?? '',
              isError: event.isError,
            });
          }
        }

        const result = await turn.result;
        logUsageMetrics(`worker:${actorId}:${task.code}`, result.usage);

        if (result.stopReason === 'refused') {
          sendSse(res, {
            type: 'error',
            message:
              streamedText.trim() ||
              'The model request was refused or rate-limited. Check your API quota in Settings > Secrets.',
          });
          return;
        }

        if (result.stopReason === 'cancelled' && !streamedText && !abortController.signal.aborted) {
          sendSse(res, {
            type: 'error',
            message: lastDiagError || 'The worker turn was interrupted before responding. Please retry.',
          });
          return;
        }

        let nextCheckpoint: string | null = null;
        let checkpointBytes = 0;
        try {
          const cp = await engine.checkpoint();
          checkpointBytes = cp.byteLength;
          nextCheckpoint = encodeCheckpoint(cp);
        } catch (cpErr) {
          console.warn('Could not snapshot worker checkpoint:', cpErr);
        }

        let workspaceFiles: string[] = [];
        try {
          workspaceFiles = listWorkspaceFiles(ownerId, taskId).files.map((f) => f.path);
        } catch {
          // ignore listing errors
        }

        sendSse(res, {
          type: 'done',
          stopReason: result.stopReason,
          usage: result.usage,
          finalText: streamedText.slice(0, 4000),
          checkpoint: nextCheckpoint,
          checkpointBytes,
          model: workerModel,
          workspaceFiles,
        });
      } catch (err) {
        if (turnTimedOut) {
          sendSse(res, {
            type: 'error',
            message: 'Agent run timed out after 4 minutes. You can resume or narrow the task scope.',
          });
        } else {
          console.error(`Worker ${actorId} error on ${taskId}:`, err);
          sendSse(res, {
            type: 'error',
            message: safePublicError(err, 'Agent execution failed. Please retry.'),
          });
        }
      } finally {
        clearTimeout(turnTimeout);
        clearInterval(heartbeat);
        if (activeTurnRef) {
          deps.activeTurns.deleteIfSame(ownerId, taskId, activeTurnRef);
        }
        if (mcpSession) {
          try {
            await mcpSession.close();
          } catch {
            // ignore mcp close errors
          }
        }
        if (engine) {
          try {
            await engine.close();
          } catch {
            // ignore close errors
          }
        }
        if (!res.writableEnded) res.end();
      }
    },
  );

  // Direct tenant-scoped steering endpoint (invoked when Chief of Staff or user steers an active task)
  router.post(
    '/api/agent/steer',
    deps.authMiddleware,
    createRateLimitMiddleware(deps.rateLimiter, {
      bucket: 'steer',
      maxRequests: 30,
      windowMs: 60_000,
      message: 'Too many steer requests. Please wait a moment.',
    }),
    validateBody(steerAgentRequestSchema),
    (req: AuthenticatedRequest, res: Response) => {
      const ownerId = req.firebaseUser!.uid;
      const { taskId, guidance } = req.body as { taskId: string; guidance: string };
      const active = deps.activeTurns.get(ownerId, taskId);
      if (!active) {
        sendApiError(res, 404, 'ACTIVE_TURN_NOT_FOUND', 'No active turn found for this task.');
        return;
      }
      try {
        active.turn.steer(guidance);
        res.json({ ok: true, actorId: active.actorId, taskId });
      } catch (err) {
        console.error('Steer error:', err);
        sendApiError(res, 500, 'STEER_FAILED', 'Could not apply steering guidance.');
      }
    },
  );

  return router;
}
