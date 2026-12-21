import fs from 'fs';
import path from 'path';
import { CancelledFailure, Context } from '@temporalio/activity';
import { createFxEngine } from 'libfx/node';
import {
  ACTOR_ROSTER,
  VALIDATION_LIMITS,
  describeRunEventForLog,
  type BoardTaskDTO,
  type SpecialistStepInput,
  type SpecialistStepOutput,
  type TurnReason,
} from '@dispatch/contracts';
import { logger, withExtractedSpan } from '@dispatch/platform';
import {
  ChangeLimitError,
  attemptToken,
  buildGuardedMcpSession,
  buildWorkerInstructions,
  buildWorkerTools,
  getDateAnchor,
  logUsageMetrics,
  normalizeAgentOverrides,
  normalizeMcpConnectors,
  resolveLlmEngineConfig,
  resolveModelId,
  wipRef,
  type ProjectToolContext,
  type SandboxSession,
  type TaskWorkspace,
} from '@dispatch/runtime';
import {
  RUN_KEY_TTL_SECONDS,
  activeRunKey,
  agentAuthor,
  loadTaskContext,
  openTaskWorkspace,
  targetBranch,
  publishTask,
  runMetaKey,
  type AgentActivityDeps,
  type TaskContext,
} from './taskContext.js';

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

/** Tools whose use can change files, after which progress is saved. */
const FILE_CHANGING_TOOLS = new Set(['write_file', 'delete_file', 'run_code', 'run_command']);
/** Shortest gap between two progress saves while a turn runs. */
const CHECKPOINT_INTERVAL_MS = 5000;
const MAX_ATTEMPTS = 3;

function activityContext(): Context | null {
  try {
    return Context.current();
  } catch {
    return null;
  }
}

/** What the agent needs to know about why this turn runs, beyond the task brief. */
export function describeTurnReason(reason: TurnReason): string {
  switch (reason.kind) {
    case 'assignment':
      return '';
    case 'revision':
      return `Elena asked for a revision:\n${reason.notes || '(no notes)'}`;
    case 'conflict':
      return [
        'The project changed while you worked, and the latest project state has been merged into your work.',
        `These files now contain conflict markers (<<<<<<<, =======, >>>>>>>) where your change and the incoming change overlap:\n${reason.paths.map((p) => `- ${p}`).join('\n')}`,
        reason.incomingCommits.length > 0
          ? `The incoming changes:\n${reason.incomingCommits.map((c) => `- ${c}`).join('\n')}`
          : '',
        'Open each file, keep the intent of both sides, and remove every marker. Run any tests that cover the files. Then check list_conflicts, review git_diff, and submit.',
      ]
        .filter(Boolean)
        .join('\n\n');
    case 'check_failed':
      return [
        'The project checks failed on your change. Fix the cause, then submit again.',
        ...reason.checks.map((c) =>
          [`Check "${c.context}": ${c.description || 'failed'}`, c.logTail ? `Log tail:\n${c.logTail}` : '']
            .filter(Boolean)
            .join('\n'),
        ),
      ].join('\n\n');
    case 'review_comments':
      return [
        'People left review comments on your change. Address each one, then submit again.',
        ...reason.comments.map(
          (c) => `- ${c.author}${c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ''}` : ''}: ${c.body}`,
        ),
      ].join('\n');
    case 'person_pushed':
      return `A person added commits to your work:\n${reason.commits.map((c) => `- ${c}`).join('\n')}\nRead what they changed and build on it; do not undo it.`;
  }
}

function readmeExcerpt(workDir: string): string {
  for (const name of ['README.md', 'README', 'readme.md', 'README.txt']) {
    const full = path.join(workDir, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const text = fs.readFileSync(full, 'utf8');
      return text.length > 1500 ? `${text.slice(0, 1500)}\n…` : text;
    }
  }
  return '';
}

function topLevelEntries(workDir: string): string {
  const entries = fs
    .readdirSync(workDir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.git'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 60)
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  return entries.length > 0 ? entries.join('\n') : '(empty)';
}

/**
 * The task's working tree for one step: a checkout of its project when a code host is
 * configured, otherwise a throwaway folder. Saving progress is a no-op without a project.
 */
interface StepWorkspace {
  workDir: string;
  projectTools?: ProjectToolContext;
  orientation: string;
  /** Saves the tree; returns every path changed so far. Throws ChangeLimitError over limits. */
  save(final: boolean): Promise<string[]>;
  dispose(): void;
}

async function prepareWorkspace(
  deps: AgentActivityDeps,
  input: SpecialistStepInput,
  token: string,
  onFenced: () => void,
): Promise<StepWorkspace> {
  const { ownerId, taskId, actorId } = input;
  const ctx = await loadTaskContext(deps, ownerId, taskId);
  if (!ctx) {
    const workDir = fs.mkdtempSync(path.join(deps.config.scratchDir, 'dispatch-scratch-'));
    return {
      workDir,
      orientation: '',
      save: async () => [],
      dispose: () => fs.rmSync(workDir, { recursive: true, force: true }),
    };
  }

  // Claim the task for this attempt. An earlier attempt that is somehow still running loses its
  // right to save progress from here on.
  await deps.db.updateTaskGit(ownerId, taskId, { activeAttempt: token });
  const ws = await openTaskWorkspace(deps, ctx, actorId);
  try {
    const start = await startingPoint(ws, ctx);
    await ws.checkout(start.sha);
    const baseSha = ctx.git.baseSha ?? start.base;
    if (!ctx.git.baseSha) {
      await deps.db.updateTaskGit(ownerId, taskId, { baseSha }, { expectAttempt: token });
    }
    const plan = await describePlan(deps, ownerId, ctx.task);
    return projectWorkspace(deps, input, ctx, ws, baseSha, token, onFenced, plan);
  } catch (err) {
    ws.dispose();
    throw err;
  }
}

async function startingPoint(ws: TaskWorkspace, ctx: TaskContext): Promise<{ sha: string; base: string }> {
  // A task that builds on another starts from that task's branch, so the work it builds on is there.
  const target = targetBranch(ctx);
  const targetHead =
    target === ctx.project.defaultBranch
      ? await ws.defaultHead(target)
      : ((await ws.revParse(`refs/remotes/origin/${target}`)) ?? (await ws.defaultHead(ctx.project.defaultBranch)));
  // Latest saved progress first, then the published branch, then where the task starts from.
  if (ctx.git.wipSha && (await ws.revParse(ctx.git.wipSha))) {
    return { sha: ctx.git.wipSha, base: targetHead };
  }
  if (ctx.git.branch) {
    const branchHead = await ws.revParse(`refs/remotes/origin/${ctx.git.branch}`);
    if (branchHead) return { sha: branchHead, base: targetHead };
  }
  return { sha: targetHead, base: targetHead };
}

function projectWorkspace(
  deps: AgentActivityDeps,
  input: SpecialistStepInput,
  ctx: TaskContext,
  ws: TaskWorkspace,
  baseSha: string,
  token: string,
  onFenced: () => void,
  plan: string,
): StepWorkspace {
  const { ownerId, taskId, actorId } = input;
  const ref = wipRef(taskId, token);
  let lastSaved: string[] = [...ctx.git.touchedPaths];
  let saveChain: Promise<string[]> = Promise.resolve(lastSaved);

  const saveOnce = async (final: boolean): Promise<string[]> => {
    const result = await ws.checkpoint({
      base: baseSha,
      message: `${final ? 'Progress' : 'Work in progress'} on ${ctx.task.code} (step ${input.stepNumber})`,
      author: agentAuthor(actorId),
      limits: ctx.project.limits,
    });
    if (result.sha) {
      await ws.push(result.sha, ref, { force: true });
      const owned = await deps.db.updateTaskGit(
        ownerId,
        taskId,
        { wipSha: result.sha, touchedPaths: result.changedPaths, savedAt: new Date() },
        { expectAttempt: token },
      );
      if (!owned) {
        onFenced();
        throw new Error('Another attempt took over this task; this attempt stops here.');
      }
      // Every save moves the "Saved N s ago" indicator, so the board hears about each one.
      await publishTask(deps, ownerId, taskId);
    }
    lastSaved = result.changedPaths;
    return result.changedPaths;
  };

  const projectTools: ProjectToolContext = {
    projectName: ctx.project.name,
    status: async () => {
      const changed = await ws.changedSince(baseSha);
      return changed.map((c) => `${c.status.padEnd(8)} ${c.path}`).join('\n');
    },
    diff: () => ws.diffText(baseSha),
    log: () => ws.logText(`refs/remotes/origin/${ctx.project.defaultBranch}`),
    conflicts: async () => ws.unresolvedConflicts((await ws.changedSince(baseSha)).map((c) => c.path)),
    activity: async () => {
      const open = await deps.db.listOpenProjectTasks(ownerId, ctx.project.id);
      return open
        .filter((t) => t.id !== taskId)
        .map((t) => ({
          code: t.code,
          title: t.title,
          assignee: t.assigneeId === 'none' ? 'unassigned' : ACTOR_ROSTER[t.assigneeId].name,
          paths: t.touchedPaths.slice(0, 40),
        }));
    },
    setChangeSummary: async (summary) => {
      await deps.db.updateTaskGit(ownerId, taskId, { changeSummary: summary }, { expectAttempt: token });
    },
  };

  const readme = readmeExcerpt(ws.workDir);
  const orientation = [
    `Project: ${ctx.project.name} (${ctx.project.kind}). Your working directory is a checkout of it.`,
    `Top level:\n${topLevelEntries(ws.workDir)}`,
    readme ? `README excerpt:\n${readme}` : '',
    plan,
    ctx.dependency?.state === 'open'
      ? `This task builds on ${ctx.dependency.code}, which has not landed yet. Its work is already in your checkout; build on it and leave it as it is. Your change lands after ${ctx.dependency.code}.`
      : '',
    ctx.git.touchedPaths.length > 0
      ? `Files this task has already changed:\n${ctx.git.touchedPaths.map((p) => `- ${p}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    workDir: ws.workDir,
    projectTools,
    orientation,
    save(final) {
      // Saves run one at a time, in order.
      saveChain = saveChain.catch(() => lastSaved).then(() => saveOnce(final));
      return saveChain;
    },
    dispose: () => ws.dispose(),
  };
}

function buildPrompt(opts: {
  input: SpecialistStepInput;
  task: BoardTaskDTO;
  orientation: string;
  attempt: number;
}): string {
  const { input, task, orientation, attempt } = opts;
  if (input.stepNumber > 1 && input.resumeNote) return input.resumeNote;
  const reasonBlock = describeTurnReason(input.reason);
  const isFollowUp = input.reason.kind !== 'assignment';
  return [
    getDateAnchor(),
    `Assigned Task: ${task.code} — ${task.title}`,
    `Priority: ${task.priority}`,
    `Task Description:\n${task.description || '(none provided)'}`,
    task.chiefNotes && input.reason.kind !== 'revision' ? `Elena's Briefing:\n${task.chiefNotes}` : '',
    orientation,
    reasonBlock,
    attempt > 1
      ? 'Your previous attempt at this step was interrupted. The files reflect the progress it saved; continue from there.'
      : '',
    task.deliverable && isFollowUp
      ? `Your previous deliverable (revise and improve it rather than starting over):\n${task.deliverable.slice(0, VALIDATION_LIMITS.deliverableMax)}`
      : '',
    'Begin now. Use your tools, log key steps, and call submit_deliverable when complete.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function runSpecialistStep(
  deps: AgentActivityDeps,
  input: SpecialistStepInput,
): Promise<SpecialistStepOutput> {
  const { ownerId, taskId, actorId, runId, workflowId } = input;
  const log = logger.child({ component: 'specialist-step', runId, taskId, actorId, ownerId });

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
      const activity = activityContext();
      const attempt = activity?.info.attempt || 1;
      const token = attemptToken(runId, input.stepNumber, attempt);

      const emit = async (payload: Record<string, unknown>) => {
        await deps.coord.appendRunEvent(runId, payload).catch(() => {});
        // The activity log is written here so it stays complete when no browser is attached.
        const entry = describeRunEventForLog(actorId, payload);
        if (entry) {
          try {
            await deps.db.appendTaskLog(ownerId, taskId, entry);
            await deps.coord.publishBoardEvent(ownerId, { type: 'task_log_added', taskId }).catch(() => {});
          } catch (logErr) {
            log.warn('task_log_append_failed', { error: logErr });
          }
        }
      };
      const setLiveStatus = (status: string) => {
        void deps.db
          .updateTask(ownerId, taskId, { liveStatus: status.slice(0, 200) })
          .then(() => publishTask(deps, ownerId, taskId))
          .catch(() => {});
      };

      const abortController = new AbortController();
      let fenced = false;
      const onCancel = () => abortController.abort();
      activity?.cancellationSignal.addEventListener('abort', onCancel, { once: true });
      const heartbeatTimer = setInterval(() => {
        activity?.heartbeat({ stepNumber: input.stepNumber, attempt });
        void deps.coord
          .setEx(activeRunKey(ownerId, taskId), RUN_KEY_TTL_SECONDS, JSON.stringify({ runId, workflowId, actorId }))
          .catch(() => {});
        void deps.coord
          .setEx(runMetaKey(runId), RUN_KEY_TTL_SECONDS, JSON.stringify({ ownerId, taskId, actorId, workflowId }))
          .catch(() => {});
      }, 10_000);

      let workspace: StepWorkspace | null = null;
      let sandboxSession: SandboxSession | null = null;
      let mcpSession: Awaited<ReturnType<typeof buildGuardedMcpSession>> | null = null;
      let engine: Awaited<ReturnType<typeof createFxEngine>> | null = null;
      let steerPoller: ReturnType<typeof setInterval> | null = null;
      let saveTimer: ReturnType<typeof setTimeout> | null = null;
      let model = input.model || deps.config.defaultWorkerModel;

      try {
        const task = await deps.db.getTask(ownerId, taskId);
        if (!task) throw new Error('The task no longer exists.');
        workspace = await prepareWorkspace(deps, input, token, () => {
          fenced = true;
          abortController.abort();
        });
        const ws = workspace;
        sandboxSession = await deps.sandbox.openSession(ws.workDir);

        const checkpointScope = `task:${taskId}`;
        const existingCheckpoint = await deps.db.getCheckpoint(ownerId, checkpointScope);
        const boardTasks = await deps.db.listTasks(ownerId);
        let latestDeliverable = task.deliverable;
        let latestSummary = '';
        let pauseRequestedForApproval = false;

        const tools = buildWorkerTools(
          actorId,
          boardTasks,
          (status) => {
            void emit({ type: 'status', status });
            setLiveStatus(status);
          },
          (deliverable, summary) => {
            latestDeliverable = deliverable;
            latestSummary = summary;
            void emit({ type: 'deliverable', deliverable });
            void deps.db
              .updateTask(ownerId, taskId, { deliverable })
              .then(() => publishTask(deps, ownerId, taskId))
              .catch(() => {});
          },
          sandboxSession,
          abortController.signal,
          { offlineMode: deps.config.offlineMode, searchUrl: deps.config.searchUrl, project: ws.projectTools },
        );

        const connectors = normalizeMcpConnectors(await deps.db.listMcpConnectors(ownerId), {
          allowLocalUrls: deps.config.mcpAllowLocalUrls,
        });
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
              setLiveStatus(`Awaiting approval: ${approval.toolName}`);
            },
            onProgress: (progress) => {
              void emit({ type: 'status', status: `${progress.connectorName}: ${progress.message}`.slice(0, 180) });
              void emit({ type: 'mcp_progress', ...progress });
            },
            onDriftDetected: (drift) => void emit({ type: 'mcp_drift', drift }),
            onStepUpRequired: (stepUp) => void emit({ type: 'mcp_step_up', stepUp }),
            onToolEvent: (info) => void emit({ type: 'mcp_tool', ...info }),
          },
        });

        const overrides = normalizeAgentOverrides(await deps.db.getAgentOverrides(ownerId));
        const settings = (await deps.db.getWorkspaceSettings(ownerId)) as unknown as Record<string, unknown>;
        const actorOverride = overrides[actorId];
        const requestedModel =
          actorOverride?.model && actorOverride.model !== 'default'
            ? actorOverride.model
            : input.model || resolveModelId(settings.workerModel, deps.config.defaultWorkerModel);
        // A rate-limited request waits and is sent again; say so on the card, so the agent does
        // not look stuck while it waits.
        const name = ACTOR_ROSTER[actorId].name;
        const onRateLimited = (wait: number, attemptNo: number) => {
          log.warn('llm_rate_limited', { retryAfterSeconds: wait, attempt: attemptNo });
          setLiveStatus(`Model provider is busy; ${name} continues in ${wait} s`);
          if (attemptNo > 1) return;
          void deps.db
            .appendTaskLog(ownerId, taskId, {
              actorId,
              kind: 'status',
              title: 'Waiting for the model provider',
              detail: `The model provider is rate limiting requests and asked for a pause of ${wait} s. ${name} continues by itself after it.`,
            })
            .then(() => deps.coord.publishBoardEvent(ownerId, { type: 'task_log_added', taskId }))
            .catch(() => {});
        };
        const llm = await resolveLlmEngineConfig(deps.config, requestedModel, 'worker', onRateLimited);
        model = llm.model;

        const instructionsBase = buildWorkerInstructions(actorId, true, actorOverride);
        const instructions =
          mcpSession.systemNotes.length > 0
            ? `${instructionsBase}\n\n## External MCP Connectors\n${mcpSession.systemNotes.join('\n')}`
            : instructionsBase;

        let lastDiagError = '';
        let lastTransportStatus: number | null = null;
        const sharedEngineOpts = {
          model: llm.model,
          credentials: async () => ({ apiKey: llm.apiKey }),
          fetch: llm.fetch,
          instructions,
          tools: [...tools, ...mcpSession.tools],
          checkpoint: existingCheckpoint?.bytes,
          onEvent: (ev: { type: string; error?: string; status?: number }) => {
            if (ev.type === 'transport.error' && ev.error) {
              lastDiagError = ev.error;
              log.error('llm_transport_error', { error: ev.error, model: llm.model });
            } else if (ev.type === 'transport.response' && typeof ev.status === 'number' && ev.status >= 400) {
              lastTransportStatus = ev.status;
              log.warn('llm_transport_http_error', { status: ev.status, model: llm.model });
            }
          },
        };
        engine =
          llm.provider === 'google'
            ? await createFxEngine({ provider: 'google', ...sharedEngineOpts })
            : await createFxEngine({ provider: llm.provider, ...sharedEngineOpts });

        await emit({ type: 'status', status: `${ACTOR_ROSTER[actorId].name} is working…` });
        const turn = engine.prompt(buildPrompt({ input, task, orientation: ws.orientation, attempt }), {
          signal: abortController.signal,
        });

        steerPoller = setInterval(async () => {
          try {
            for (const guidance of await deps.coord.popSteers(runId)) {
              turn.steer(guidance);
              await emit({ type: 'steered', text: guidance });
            }
          } catch {
            // A missed poll is retried on the next tick.
          }
        }, 700);

        // Progress is saved shortly after the agent changes files, at most once per interval. A
        // change over the project's limits is not saved; the agent is told so it can cut back.
        let lastSaveAt = 0;
        let limitNotice = '';
        const runSave = () => {
          saveTimer = null;
          lastSaveAt = Date.now();
          ws.save(false).then(
            () => {
              limitNotice = '';
            },
            (err) => {
              if (err instanceof ChangeLimitError) {
                if (err.message !== limitNotice) {
                  limitNotice = err.message;
                  turn.steer(`Your change is over the project's limits and cannot be saved: ${err.message}`);
                  void emit({ type: 'status', status: 'Change is over the project limits' });
                }
              } else if (!fenced) {
                log.warn('progress_save_failed', { error: err });
              }
            },
          );
        };
        const requestSave = () => {
          if (saveTimer) return;
          saveTimer = setTimeout(runSave, Math.max(0, lastSaveAt + CHECKPOINT_INTERVAL_MS - Date.now()));
        };

        let streamedText = '';
        // What the agent says after its last tool call: its closing summary, which is the report.
        let closingText = '';
        for await (const event of turn) {
          if (event.type === 'text_delta') {
            streamedText += event.delta;
            closingText += event.delta;
            await emit({ type: 'text_delta', delta: event.delta });
          } else if (event.type === 'user_message') {
            await emit({ type: 'steered', text: event.text });
          } else if (event.type === 'tool_start') {
            closingText = '';
            await emit({ type: 'tool_start', id: event.id, name: event.name, input: event.input });
          } else if (event.type === 'tool_end') {
            await emit({
              type: 'tool_end',
              id: event.id,
              name: event.name,
              content: event.content?.slice(0, 800) ?? '',
              isError: event.isError,
            });
            if (FILE_CHANGING_TOOLS.has(event.name)) requestSave();
          }
        }

        const result = await turn.result;
        logUsageMetrics(`worker:${actorId}:${task.code}`, result.usage, llm.model, llm.providerLabel);

        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = null;
        }
        if (activity?.cancellationSignal.aborted) throw cancellationError(activity);
        if (fenced) throw new Error('Another attempt took over this task.');

        try {
          const cp = await engine.checkpoint();
          if (cp && cp.byteLength > 0) await deps.db.saveCheckpoint(ownerId, checkpointScope, cp, llm.model);
        } catch (cpErr) {
          log.warn('checkpoint_save_failed', { error: cpErr });
        }

        let changedPaths: string[];
        try {
          changedPaths = await ws.save(true);
        } catch (err) {
          if (err instanceof ChangeLimitError) {
            const message = `The change could not be saved: ${err.message}`;
            await emit({ type: 'error', message });
            return { outcome: 'failed', errorMessage: message, changedPaths: [], model };
          }
          throw err;
        }

        const pendingApproval = mcpSession.getPendingPauseApproval();
        if (pauseRequestedForApproval && pendingApproval) {
          log.info('activity_paused_for_mcp_approval', {
            approvalId: pendingApproval.approvalId,
            toolName: pendingApproval.toolName,
          });
          return { outcome: 'awaiting_approval', pendingApproval, changedPaths, model };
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
            attempt < MAX_ATTEMPTS
          ) {
            const retryErr = new Error(errMsg) as Error & { status?: number };
            if (lastTransportStatus !== null) retryErr.status = lastTransportStatus;
            throw retryErr;
          }
          await emit({ type: 'error', message: errMsg });
          return { outcome: 'failed', errorMessage: errMsg, changedPaths, model };
        }

        if (result.stopReason === 'cancelled' && !streamedText && !pauseRequestedForApproval) {
          const errMsg = lastDiagError || 'The worker turn was interrupted before responding.';
          if (isTransientAgentError(new Error(errMsg)) && attempt < MAX_ATTEMPTS) throw new Error(errMsg);
          await emit({ type: 'error', message: errMsg });
          return { outcome: 'failed', errorMessage: errMsg, changedPaths, model };
        }

        const finalText = (closingText.trim() || latestSummary || streamedText).slice(0, 4000);
        const deliverable = latestDeliverable || streamedText.slice(0, VALIDATION_LIMITS.deliverableMax);
        if (deliverable !== task.deliverable) {
          await deps.db.updateTask(ownerId, taskId, { deliverable }).catch(() => undefined);
        }
        await emit({
          type: 'done',
          stopReason: result.stopReason,
          usage: result.usage,
          finalText,
          model: llm.model,
          changedPaths,
        });
        return { outcome: 'completed', stopReason: result.stopReason, finalText, deliverable, changedPaths, model };
      } catch (err) {
        if (activity?.cancellationSignal.aborted) {
          // Stopped by the owner or the worker is shutting down: keep what was done, then let
          // Temporal decide whether another worker continues.
          await workspace?.save(true).catch(() => undefined);
          throw cancellationError(activity);
        }
        if (fenced) throw err;
        const message = err instanceof Error ? err.message : 'Agent execution failed.';
        if (isTransientAgentError(err) && attempt < MAX_ATTEMPTS) {
          await workspace?.save(true).catch(() => undefined);
          log.warn('activity_transient_failure_retrying', { attempt, error: err });
          await emit({
            type: 'status',
            status: `Temporary provider/network error (attempt ${attempt}/${MAX_ATTEMPTS}) — retrying…`,
          });
          throw err;
        }
        log.error('activity_failed', { attempt, error: err });
        const changedPaths = (await workspace?.save(true).catch(() => [] as string[])) ?? [];
        await emit({ type: 'error', message });
        return { outcome: 'failed', errorMessage: message, changedPaths, model };
      } finally {
        clearInterval(heartbeatTimer);
        if (saveTimer) clearTimeout(saveTimer);
        if (steerPoller) clearInterval(steerPoller);
        activity?.cancellationSignal.removeEventListener('abort', onCancel);
        if (mcpSession) await mcpSession.close().catch(() => {});
        if (engine) await engine.close().catch(() => {});
        if (sandboxSession) await sandboxSession.dispose().catch(() => {});
        workspace?.dispose();
      }
    },
  );
}

function cancellationError(activity: Context): Error {
  const reason = activity.cancellationSignal.reason;
  return reason instanceof Error ? reason : new CancelledFailure(String(reason ?? 'CANCELLED'));
}

/**
 * For a step of a plan: the plan's brief and every step with its owner, so the specialist does
 * their own step, builds on the steps before it, and leaves the later ones to their owners.
 */
async function describePlan(
  deps: AgentActivityDeps,
  ownerId: string,
  task: Pick<BoardTaskDTO, 'id' | 'parentTaskId'>,
): Promise<string> {
  if (!task.parentTaskId) return '';
  const tasks = await deps.db.listTasks(ownerId);
  const plan = tasks.find((t) => t.id === task.parentTaskId);
  if (!plan) return '';
  const state = (t: BoardTaskDTO) =>
    t.landState === 'landed' || t.landState === 'no_changes' ? 'done' : t.id === task.id ? 'this step' : 'not done yet';
  const steps = tasks
    .filter((t) => t.parentTaskId === plan.id && t.landState !== 'discarded')
    .map((t) => `- ${t.code} ${t.title} (${t.assigneeId === 'none' ? 'unassigned' : ACTOR_ROSTER[t.assigneeId].name}): ${state(t)}`);
  return [
    `This task is one step of the plan ${plan.code} "${plan.title}". Do only this step; the other steps belong to their owners. Finished steps are already in your checkout: read their files and cards (inspect_board_deliverable) and build on them.`,
    `Plan brief:\n${plan.description.slice(0, 1500)}`,
    plan.chiefNotes ? `Approach: ${plan.chiefNotes.slice(0, 600)}` : '',
    `Steps:\n${steps.join('\n')}`,
    'Before you submit, check your work against each acceptance criterion of this step and the spec, and say in your report how each one is met. A criterion that is not met yet is unfinished work: finish it rather than leaving it for the review.',
    'Stay within your specialty. When this step shows work that belongs to another specialist (code or tests to fix, a spec to change, facts to research), do not do it yourself: describe it under "Plan notes" in your report, with where it is and what is expected, and Elena gives it to the right person. Say there too if the rest of the plan should change (scope, order, a missing step, a step no longer needed).',
  ]
    .filter(Boolean)
    .join('\n\n');
}
