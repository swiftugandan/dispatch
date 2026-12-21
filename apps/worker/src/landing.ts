import {
  ACTOR_ROSTER,
  getEffectiveActorRole,
  type BoardTaskDTO,
  type FinalizeTurnInput,
  type FinalizeTurnOutput,
  type LandState,
  type PullRequestObservation,
  type ReviewSignalPayload,
  type TaskCheckSummaryDTO,
  type TurnReason,
  type WorkerActorId,
  type WorkerReportDTO,
} from '@dispatch/contracts';
import { logger } from '@dispatch/platform';
import {
  REVIEW_CONTEXT,
  WIP_REF_PREFIX,
  contextMatches,
  normalizeAgentOverrides,
  requiredContexts,
  taskBranchName,
  type CommitStatus,
  type PullRequestInfo,
  type TaskWorkspace,
} from '@dispatch/runtime';
import {
  RUN_KEY_TTL_SECONDS,
  activeRunKey,
  agentAuthor,
  clearActiveRunIfOwned,
  loadTaskContext,
  logTask,
  openTaskWorkspace,
  publishTask,
  runMetaKey,
  targetBranch,
  type AgentActivityDeps,
  type TaskContext,
} from './taskContext.js';
import { onTaskDiscarded, onTaskSettled, refreshPlan } from './plans.js';

const log = logger.child({ component: 'landing' });

/** Errors that mean the model or its credentials are misconfigured; Elena cannot fix those. */
const CONFIG_ERROR_RE = /(api key|unauthorized|forbidden|not configured|must be configured|\b401\b|\b403\b)/i;
const LOG_TAIL_MAX = 4000;

function reviewPendingDescription(project: TaskContext['project']): string {
  return project.landMode === 'on_approval' ? 'Waiting for review' : "Waiting for Elena's review";
}

function pullRequestTitle(task: BoardTaskDTO, draft: boolean): string {
  return `${draft ? 'WIP: ' : ''}${task.code}: ${task.title}`.slice(0, 250);
}

function pullRequestBody(task: BoardTaskDTO, actorId: WorkerActorId, changeSummary: string, summary: string): string {
  return [
    changeSummary || summary || task.description,
    '',
    '---',
    `Dispatch task ${task.code} · ${task.title} · by ${ACTOR_ROSTER[actorId].name}`,
  ].join('\n');
}

async function buildReport(
  deps: AgentActivityDeps,
  ownerId: string,
  task: BoardTaskDTO,
  actorId: WorkerActorId,
  outcome: 'submitted' | 'failed',
  summary: string,
  changedPaths: string[],
  errorMessage?: string,
): Promise<WorkerReportDTO> {
  const overrides = normalizeAgentOverrides(await deps.db.getAgentOverrides(ownerId).catch(() => ({})));
  return {
    taskId: task.id,
    code: task.code,
    title: task.title,
    actorId,
    actorName: ACTOR_ROSTER[actorId].name,
    actorRole: getEffectiveActorRole(actorId, overrides),
    outcome,
    summary: summary.slice(0, 240),
    deliverablePreview: outcome === 'submitted' ? task.deliverable.slice(0, 1800) : '',
    filesCreated: changedPaths.slice(0, 40),
    ...(errorMessage ? { errorMessage } : {}),
    revisionCount: task.revisionCount,
  };
}

async function deleteWipRefs(ws: TaskWorkspace, taskId: string): Promise<void> {
  const refs = await ws.listRemoteRefs(`${WIP_REF_PREFIX}/${taskId}`).catch(() => [] as string[]);
  for (const ref of refs) await ws.deleteRemoteRef(ref);
}

async function withWorkspace<T>(
  deps: AgentActivityDeps,
  ctx: TaskContext,
  actorId: WorkerActorId | 'elena',
  fn: (ws: TaskWorkspace) => Promise<T>,
): Promise<T> {
  const ws = await openTaskWorkspace(deps, ctx, actorId);
  try {
    return await fn(ws);
  } finally {
    ws.dispose();
  }
}

function summarizeChecks(project: TaskContext['project'], statuses: CommitStatus[]): TaskCheckSummaryDTO {
  const contexts = requiredContexts(project);
  let passed = 0;
  let pending = 0;
  const failed: string[] = [];
  for (const pattern of contexts) {
    const matches = statuses.filter((s) => contextMatches(pattern, s.context));
    if (matches.length === 0) {
      pending += 1;
    } else if (matches.some((s) => s.state === 'failure' || s.state === 'error')) {
      failed.push(...matches.filter((s) => s.state === 'failure' || s.state === 'error').map((s) => s.context));
    } else if (matches.every((s) => s.state === 'success')) {
      passed += 1;
    } else {
      pending += 1;
    }
  }
  return { total: contexts.length, passed, pending, failed };
}

export function createLandingActivities(deps: AgentActivityDeps) {
  const { db, coord } = deps;

  return {
    async loadTaskStateActivity(input: { ownerId: string; taskId: string }) {
      const task = await db.getTask(input.ownerId, input.taskId);
      if (!task) return null;
      const git = await db.getTaskGit(input.ownerId, input.taskId);
      return {
        landState: git?.landState ?? 'open',
        prNumber: git?.prNumber ?? null,
        assigneeId: task.assigneeId === 'none' ? null : task.assigneeId,
      };
    },

    async beginTurnActivity(input: {
      ownerId: string;
      taskId: string;
      runId: string;
      workflowId: string;
      actorId: WorkerActorId;
      reason: TurnReason;
    }): Promise<void> {
      const { ownerId, taskId, runId, workflowId, actorId } = input;
      await coord.setEx(activeRunKey(ownerId, taskId), RUN_KEY_TTL_SECONDS, JSON.stringify({ runId, workflowId, actorId }));
      await coord.setEx(runMetaKey(runId), RUN_KEY_TTL_SECONDS, JSON.stringify({ ownerId, taskId, actorId, workflowId }));

      const git = await db.getTaskGit(ownerId, taskId);
      if (git && ['landed', 'no_changes', 'discarded'].includes(git.landState)) {
        // The previous change is finished; this turn starts a new one from the project's state.
        await db.updateTaskGit(ownerId, taskId, {
          landState: 'open',
          prNumber: null,
          branchSha: null,
          baseSha: null,
          wipSha: null,
          touchedPaths: [],
          changeSummary: '',
          mergeCommitSha: null,
          checkSummary: null,
          needsPersonReason: '',
        });
      } else if (git?.landState === 'needs_person') {
        await db.updateTaskGit(ownerId, taskId, { landState: 'open', needsPersonReason: '' });
      }

      const name = ACTOR_ROSTER[actorId].name;
      const label: Record<TurnReason['kind'], string> = {
        assignment: `${name} starting…`,
        revision: `${name} revising…`,
        conflict: `${name} resolving a conflict…`,
        check_failed: `${name} fixing failed checks…`,
        review_comments: `${name} addressing review comments…`,
        person_pushed: `${name} picking up your commits…`,
      };
      await db.updateTask(ownerId, taskId, {
        column: 'in_progress',
        assigneeId: actorId,
        liveStatus: label[input.reason.kind],
      });
      await logTask(deps, ownerId, taskId, {
        actorId,
        kind: 'status',
        title: input.reason.kind === 'assignment' ? 'Started work' : label[input.reason.kind].replace('…', ''),
        detail: `${name} picked up the task.`,
      });
      await coord.publishBoardEvent(ownerId, { type: 'run_started', taskId, actorId, runId }).catch(() => {});
    },

    async finalizeTurnActivity(input: FinalizeTurnInput): Promise<FinalizeTurnOutput> {
      const { ownerId, taskId, actorId, outcome } = input;
      const task = await db.getTask(ownerId, taskId);
      if (!task) return { landState: 'discarded', prNumber: null, report: null };
      const name = ACTOR_ROSTER[actorId].name;
      const ctx = await loadTaskContext(deps, ownerId, taskId);

      let landState: LandState = ctx?.git.landState ?? 'open';
      let prNumber = ctx?.git.prNumber ?? null;
      let changedPaths: string[] = ctx?.git.touchedPaths ?? [];
      let effectiveOutcome = outcome;
      let errorMessage = input.errorMessage ?? '';
      let carriedApproval = false;
      let pushed = false;

      if (ctx) {
        const result = await publishChange(deps, ctx, input);
        landState = result.landState;
        prNumber = result.prNumber;
        changedPaths = result.changedPaths;
        carriedApproval = result.carriedApproval;
        pushed = result.pushed;
        if (result.unresolved.length > 0 && outcome === 'completed') {
          effectiveOutcome = 'failed';
          errorMessage = `Conflict markers remain in: ${result.unresolved.join(', ')}.`;
        }
      }

      if (effectiveOutcome === 'completed') {
        const status =
          landState === 'landing'
            ? 'Fixed · lands when checks pass'
            : changedPaths.length > 0
              ? 'Reported to Elena · In Review'
              : 'Reported to Elena · no file changes';
        await db.updateTask(ownerId, taskId, { column: 'in_review', liveStatus: status });
        await logTask(deps, ownerId, taskId, {
          actorId,
          kind: 'output',
          title: carriedApproval ? (pushed ? 'Pushed a fix' : 'Nothing new to push') : 'Moved to In Review',
          detail: carriedApproval
            ? pushed
              ? `${name} fixed the change; it lands once the checks pass.`
              : `${name} finished without changing the files, so the checks run against the same version.`
            : `${name} completed the work and reported back to Elena.`,
        });
      } else if (effectiveOutcome === 'failed') {
        await db.updateTask(ownerId, taskId, {
          column: 'assigned',
          liveStatus: `Interrupted: ${errorMessage.slice(0, 140)}`,
        });
        await logTask(deps, ownerId, taskId, {
          actorId,
          kind: 'error',
          title: 'Execution interrupted',
          detail: errorMessage || 'The run failed.',
        });
      } else {
        await db.updateTask(ownerId, taskId, { column: 'assigned', liveStatus: 'Stopped by owner' });
        await logTask(deps, ownerId, taskId, {
          actorId,
          kind: 'status',
          title: 'Stopped by owner',
          detail: `Paused live execution on ${task.code}. Saved work stays on the task.`,
        });
      }
      await publishTask(deps, ownerId, taskId);

      const fresh = (await db.getTask(ownerId, taskId)) ?? task;
      let report: WorkerReportDTO | null = null;
      if (effectiveOutcome === 'completed' && !carriedApproval) {
        report = await buildReport(deps, ownerId, fresh, actorId, 'submitted', input.summary || `${name} completed the work.`, changedPaths);
      } else if (effectiveOutcome === 'failed' && !CONFIG_ERROR_RE.test(errorMessage)) {
        report = await buildReport(deps, ownerId, fresh, actorId, 'failed', errorMessage, changedPaths, errorMessage);
      }
      return { landState, prNumber, report };
    },

    async clearActiveRunActivity(input: { ownerId: string; taskId: string; runId: string }): Promise<void> {
      await clearActiveRunIfOwned(coord, input.ownerId, input.taskId, input.runId);
      // Every turn's event stream ends here, however the turn ended, so followers can let go.
      await coord.appendRunEvent(input.runId, { type: 'run_finished' }).catch(() => '');
      await coord
        .publishBoardEvent(input.ownerId, { type: 'run_finished', taskId: input.taskId, runId: input.runId })
        .catch(() => {});
    },

    async rejectRunActivity(input: { ownerId: string; taskId: string; runId: string; message: string }): Promise<void> {
      await coord.appendRunEvent(input.runId, { type: 'error', message: input.message }).catch(() => '');
      await coord.appendRunEvent(input.runId, { type: 'run_finished' }).catch(() => '');
    },

    async reportToChiefActivity(input: { ownerId: string; report: WorkerReportDTO }): Promise<void> {
      const settings = await db.getWorkspaceSettings(input.ownerId);
      if (!settings.autoReportEnabled) {
        // The owner reviews finished work themselves; the change waits for their verdict.
        await logTask(deps, input.ownerId, input.report.taskId, {
          actorId: input.report.actorId,
          kind: 'status',
          title: input.report.outcome === 'failed' ? 'Stopped with a blocker' : 'Waiting for your review',
          detail: input.report.summary,
        });
        return;
      }
      await logTask(deps, input.ownerId, input.report.taskId, {
        actorId: input.report.actorId,
        kind: 'status',
        title: input.report.outcome === 'failed' ? 'Reported blocker to Elena' : 'Reported back to Elena',
        detail: input.report.summary,
      });
      await deps.temporal.sendChiefInput(input.ownerId, { kind: 'worker_report', report: input.report });
    },

    async recordReviewActivity(input: {
      ownerId: string;
      taskId: string;
      review: ReviewSignalPayload;
    }): Promise<{ landState: LandState }> {
      const { ownerId, taskId, review } = input;
      const task = await db.getTask(ownerId, taskId);
      if (!task) return { landState: 'discarded' };
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      const reviewer = review.by === 'elena' ? 'Elena' : 'a person';

      if (review.verdict === 'revise') {
        const assigneeId = review.assigneeId ?? (task.assigneeId === 'none' ? undefined : task.assigneeId);
        await db.updateTask(ownerId, taskId, {
          column: review.redispatch ? 'in_progress' : 'assigned',
          revisionCount: task.revisionCount + 1,
          chiefNotes: review.notes || task.chiefNotes,
          liveStatus: `Revision requested by ${reviewer}`,
          ...(assigneeId ? { assigneeId } : {}),
        });
        if (ctx?.git.prNumber && ctx.git.branchSha) {
          await ctx.host
            .setStatus(ctx.project.repo, ctx.git.branchSha, {
              context: REVIEW_CONTEXT,
              state: 'pending',
              description: `Changes requested by ${reviewer}`,
            })
            .catch((err) => log.warn('review_status_failed', { error: err }));
        }
        if (ctx) await db.updateTaskGit(ownerId, taskId, { landState: 'open' });
        if (review.by === 'person') {
          await logTask(deps, ownerId, taskId, {
            actorId: 'elena',
            kind: 'review',
            title: 'Changes requested',
            detail: review.notes,
          });
        }
        await publishTask(deps, ownerId, taskId);
        return { landState: 'open' };
      }

      // Approve.
      if (!ctx || !ctx.git.prNumber || !ctx.git.branchSha) {
        if (ctx) await db.updateTaskGit(ownerId, taskId, { landState: 'no_changes' });
        await db.updateTask(ownerId, taskId, {
          column: 'done',
          liveStatus: ctx ? 'Done · no file changes' : `Approved by ${reviewer}`,
        });
        if (review.by === 'person') {
          await logTask(deps, ownerId, taskId, { actorId: 'elena', kind: 'review', title: 'Approved', detail: review.notes || 'Approved by a person.' });
        }
        await publishTask(deps, ownerId, taskId);
        if (ctx) await onTaskSettled(deps, ownerId, taskId);
        return { landState: ctx ? 'no_changes' : 'open' };
      }

      const { project, host } = ctx;
      const head = ctx.git.branchSha;
      if (project.landMode === 'on_approval' && review.by === 'elena') {
        await host.setStatus(project.repo, head, {
          context: REVIEW_CONTEXT,
          state: 'pending',
          description: 'Elena approved · waiting for a person',
        });
        await db.updateTaskGit(ownerId, taskId, { landState: 'awaiting_person' });
        await db.updateTask(ownerId, taskId, { liveStatus: 'Approved by Elena · waiting for you' });
        await publishTask(deps, ownerId, taskId);
        return { landState: 'awaiting_person' };
      }

      await host.setStatus(project.repo, head, {
        context: REVIEW_CONTEXT,
        state: 'success',
        description: `Approved by ${reviewer}`,
      });
      await host.updatePullRequest(project.repo, ctx.git.prNumber, { title: pullRequestTitle(ctx.task, false), draft: false });
      const pr = await host.getPullRequest(project.repo, ctx.git.prNumber);
      const target = pr ? await reconcilePullRequestBase(deps, ownerId, ctx, pr) : 'default';
      const waitsFor = target === 'stacked' ? ctx.dependency?.code : null;
      // A change that builds on an open task lands after it; the next host read retargets it.
      if (!waitsFor) await host.enableAutoMerge(project.repo, ctx.git.prNumber, head);
      await db.updateTaskGit(ownerId, taskId, { landState: 'landing' });
      await db.updateTask(ownerId, taskId, {
        liveStatus: waitsFor ? `Approved · lands after ${waitsFor}` : 'Approved · lands when checks pass',
      });
      if (review.by === 'person') {
        await logTask(deps, ownerId, taskId, { actorId: 'elena', kind: 'review', title: 'Approved', detail: review.notes || 'Approved by a person.' });
      }
      await publishTask(deps, ownerId, taskId);
      return { landState: 'landing' };
    },

    async observePullRequestActivity(input: { ownerId: string; taskId: string }): Promise<PullRequestObservation> {
      const { ownerId, taskId } = input;
      const empty: PullRequestObservation = {
        state: 'missing',
        mergeable: null,
        headSha: null,
        mergeCommitSha: null,
        failedChecks: [],
        pendingChecks: [],
        newComments: [],
        foreignCommits: [],
        dependencyProblem: null,
      };
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      if (!ctx || !ctx.git.prNumber) return empty;
      const { host, project, git } = ctx;
      const pr = await host.getPullRequest(project.repo, git.prNumber!);
      if (!pr) return empty;
      if (pr.state !== 'open') {
        return { ...empty, state: pr.state, headSha: pr.headSha, mergeCommitSha: pr.mergeCommitSha };
      }
      const target = await reconcilePullRequestBase(deps, ownerId, ctx, pr);
      if (target === 'orphaned') {
        const what = ctx.dependency?.code || 'The task this change builds on';
        return {
          ...empty,
          state: 'open',
          headSha: pr.headSha,
          dependencyProblem: `${what} was discarded, so this change rests on work that will not land. Start it again from ${project.defaultBranch}, or discard it.`,
        };
      }

      const statuses = await host.listStatuses(project.repo, pr.headSha);
      const checks = summarizeChecks(project, statuses);
      if (JSON.stringify(checks) !== JSON.stringify(git.checkSummary)) {
        await db.updateTaskGit(ownerId, taskId, { checkSummary: checks });
        await publishTask(deps, ownerId, taskId);
      }
      const failedStatuses = statuses.filter(
        (s) =>
          (s.state === 'failure' || s.state === 'error') &&
          s.context !== REVIEW_CONTEXT &&
          requiredContexts(project).some((p) => contextMatches(p, s.context)),
      );
      const failedChecks = await Promise.all(
        failedStatuses.map(async (s) => ({
          context: s.context,
          description: s.description,
          targetUrl: s.targetUrl,
          logTail: (await host.checkLogTail(project.repo, s).catch(() => '')).slice(-LOG_TAIL_MAX),
        })),
      );

      const seen = new Set(git.seenCommentIds);
      const comments = (await host.listComments(project.repo, pr.number).catch(() => []))
        .filter((c) => c.author !== host.botLogin && !seen.has(c.id) && c.body.trim());
      if (comments.length > 0) {
        await db.updateTaskGit(ownerId, taskId, { seenCommentIds: [...git.seenCommentIds, ...comments.map((c) => c.id)] });
      }

      let foreignCommits: string[] = [];
      if (git.branchSha && pr.headSha !== git.branchSha) {
        const commits = await host.listCommits(project.repo, pr.headBranch, 30).catch(() => []);
        const cut = commits.findIndex((c) => c.sha === git.branchSha);
        foreignCommits = (cut >= 0 ? commits.slice(0, cut) : commits.slice(0, 5)).map(
          (c) => `${c.sha.slice(0, 8)} ${c.author}: ${c.message.split('\n')[0]}`,
        );
      }

      const pendingChecks = requiredContexts(project).filter(
        (p) => !statuses.some((s) => contextMatches(p, s.context) && s.state === 'success'),
      );
      const approvedToLand = git.landState === 'landing';
      if (approvedToLand && target === 'default' && pendingChecks.length === 0 && pr.mergeable === true && pr.headSha === git.branchSha) {
        // Approved, and everything passed, so the change should land. A merge the host scheduled
        // earlier only runs when a status changes, and none may come, so merge now.
        const outcome = await host.mergeNow(project.repo, pr.number, pr.headSha).catch((err) => {
          log.warn('merge_now_failed', { error: err, taskId });
          return 'not_ready' as const;
        });
        if (outcome === 'merged') {
          const merged = await host.getPullRequest(project.repo, pr.number);
          return { ...empty, state: 'merged', headSha: pr.headSha, mergeCommitSha: merged?.mergeCommitSha ?? null };
        }
      }

      return {
        state: 'open',
        // Right after a retarget the host has not yet rechecked the pull request against its new base.
        mergeable: target === 'retargeted' ? null : pr.mergeable,
        headSha: pr.headSha,
        mergeCommitSha: null,
        failedChecks,
        pendingChecks,
        newComments: comments.map((c) => ({ id: c.id, author: c.author, body: c.body, path: c.path, line: c.line })),
        foreignCommits,
        dependencyProblem: null,
      };
    },

    async markLandedActivity(input: { ownerId: string; taskId: string; mergeCommitSha: string | null }): Promise<void> {
      const { ownerId, taskId } = input;
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      await db.updateTaskGit(ownerId, taskId, {
        landState: 'landed',
        mergeCommitSha: input.mergeCommitSha,
        wipSha: null,
        activeAttempt: null,
        needsPersonReason: '',
      });
      await db.updateTask(ownerId, taskId, {
        column: 'done',
        liveStatus: ctx ? `Landed in ${ctx.project.name}` : 'Landed',
      });
      await logTask(deps, ownerId, taskId, {
        actorId: 'elena',
        kind: 'output',
        title: 'Landed',
        detail: ctx
          ? `The change merged into ${ctx.project.name}${input.mergeCommitSha ? ` as ${input.mergeCommitSha.slice(0, 8)}` : ''}.`
          : 'The change merged.',
      });
      const dependents = await dependentsOf(deps, ownerId, taskId);
      if (ctx) {
        // Changes built on this one now merge into the default branch. Retarget them before the
        // branch they target is deleted, so the host does not close them.
        for (const dependent of dependents) {
          if (dependent.prNumber) {
            await ctx.host
              .updatePullRequest(ctx.project.repo, dependent.prNumber, { base: ctx.project.defaultBranch })
              .catch((err) => log.warn('retarget_failed', { error: err, taskId: dependent.id }));
          }
        }
        await withWorkspace(deps, ctx, 'elena', (ws) => deleteWipRefs(ws, taskId)).catch(() => undefined);
        if (ctx.git.branch) await ctx.host.deleteBranch(ctx.project.repo, ctx.git.branch).catch(() => undefined);
        await coord.publishBoardEvent(ownerId, { type: 'project_updated', taskId }).catch(() => {});
      }
      await publishTask(deps, ownerId, taskId);
      await nudge(deps, ownerId, dependents);
      await onTaskSettled(deps, ownerId, taskId);
    },

    /**
     * Checks a pull request the host reports as unmergeable by merging the default branch into it.
     * Hosts also report a pull request as unmergeable for a short time while they recheck it, so
     * git decides: a clean merge changes nothing and returns no paths. A conflicted merge is pushed
     * with its markers, for the specialist to resolve.
     */
    async prepareConflictActivity(input: { ownerId: string; taskId: string }): Promise<{ paths: string[]; incomingCommits: string[] }> {
      const { ownerId, taskId } = input;
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      if (!ctx || !ctx.git.branch || !ctx.git.branchSha) return { paths: [], incomingCommits: [] };
      const { git } = ctx;
      // The branch the pull request merges into: the default branch, or the branch of the task
      // this one builds on.
      const target = targetBranch(ctx);
      const result = await withWorkspace(deps, ctx, 'elena', async (ws) => {
        // The branch it builds on can vanish between reads when that task lands; the next read
        // retargets the pull request, so there is nothing to merge now.
        const targetHead = await ws.revParse(`refs/remotes/origin/${target}`);
        if (!targetHead) return null;
        const branchHead = (await ws.revParse(`refs/remotes/origin/${git.branch}`)) ?? git.branchSha!;
        await ws.checkout(branchHead);
        const merged = await ws.mergeWithMarkers(
          targetHead,
          `Merge ${target} into ${git.branch}`,
          agentAuthor('elena'),
        );
        if (merged.conflictedPaths.length === 0) return null;
        const forkPoint = (await ws.mergeBase(branchHead, targetHead)) ?? git.baseSha ?? targetHead;
        const incoming = await ws.commitsBetween(forkPoint, targetHead, 15);
        await ws.push(merged.sha, `refs/heads/${git.branch}`, { leaseSha: branchHead });
        return {
          sha: merged.sha,
          targetHead,
          paths: merged.conflictedPaths,
          incomingCommits: incoming.map((c) => `${c.sha.slice(0, 8)} ${c.author}: ${c.subject}`),
        };
      });
      if (!result) return { paths: [], incomingCommits: [] };
      await db.updateTaskGit(ownerId, taskId, {
        branchSha: result.sha,
        baseSha: result.targetHead,
        wipSha: null,
        landState: 'conflicted',
      });
      const count = result.paths.length;
      await db.updateTask(ownerId, taskId, { liveStatus: `Conflicts in ${count} file${count === 1 ? '' : 's'}` });
      await logTask(deps, ownerId, taskId, {
        actorId: 'elena',
        kind: 'status',
        title: 'Merged in the latest project changes',
        detail: `Conflicts to resolve: ${result.paths.join(', ')}`,
      });
      await publishTask(deps, ownerId, taskId);
      return { paths: result.paths, incomingCommits: result.incomingCommits };
    },

    async acceptForeignCommitsActivity(input: { ownerId: string; taskId: string; commits: string[] }): Promise<void> {
      const { ownerId, taskId } = input;
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      if (!ctx || !ctx.git.prNumber) return;
      const pr = await ctx.host.getPullRequest(ctx.project.repo, ctx.git.prNumber);
      if (!pr) return;
      await db.updateTaskGit(ownerId, taskId, { branchSha: pr.headSha, wipSha: null, landState: 'ready' });
      await ctx.host
        .setStatus(ctx.project.repo, pr.headSha, {
          context: REVIEW_CONTEXT,
          state: 'pending',
          description: reviewPendingDescription(ctx.project),
        })
        .catch(() => undefined);
      await db.updateTask(ownerId, taskId, { column: 'in_review', liveStatus: 'You pushed changes · waiting for review' });
      await logTask(deps, ownerId, taskId, {
        actorId: 'elena',
        kind: 'status',
        title: 'A person pushed commits',
        detail: input.commits.join('\n'),
      });
      await publishTask(deps, ownerId, taskId);
      const task = await db.getTask(ownerId, taskId);
      const actorId = task && task.assigneeId !== 'none' ? task.assigneeId : 'devon';
      if (task) {
        const report = await buildReport(
          deps,
          ownerId,
          task,
          actorId,
          'submitted',
          `A person pushed ${input.commits.length} commit${input.commits.length === 1 ? '' : 's'} to this change: ${input.commits.join('; ')}`.slice(0, 240),
          ctx.git.touchedPaths,
        );
        await deps.temporal.sendChiefInput(ownerId, { kind: 'worker_report', report });
      }
    },

    async markNeedsPersonActivity(input: { ownerId: string; taskId: string; reason: string }): Promise<void> {
      const { ownerId, taskId, reason } = input;
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      if (ctx?.git.prNumber) await ctx.host.cancelAutoMerge(ctx.project.repo, ctx.git.prNumber).catch(() => undefined);
      await db.updateTaskGit(ownerId, taskId, { landState: 'needs_person', needsPersonReason: reason });
      await db.updateTask(ownerId, taskId, { column: 'in_review', liveStatus: 'Needs you' });
      await logTask(deps, ownerId, taskId, { actorId: 'elena', kind: 'error', title: 'Needs you', detail: reason });
      await publishTask(deps, ownerId, taskId);
      const parentTaskId = (await db.getTask(ownerId, taskId))?.parentTaskId;
      if (parentTaskId) await refreshPlan(deps, ownerId, parentTaskId).catch(() => undefined);
    },

    async markClosedActivity(input: { ownerId: string; taskId: string }): Promise<void> {
      const { ownerId, taskId } = input;
      await db.updateTaskGit(ownerId, taskId, {
        landState: 'discarded',
        prNumber: null,
        branchSha: null,
        wipSha: null,
        touchedPaths: [],
        checkSummary: null,
      });
      await db.updateTask(ownerId, taskId, { column: 'assigned', liveStatus: 'Change closed without landing' });
      await logTask(deps, ownerId, taskId, {
        actorId: 'elena',
        kind: 'status',
        title: 'Change closed',
        detail: 'The change was closed on the code host without landing.',
      });
      await publishTask(deps, ownerId, taskId);
      await nudge(deps, ownerId, await dependentsOf(deps, ownerId, taskId));
    },

    async discardTaskActivity(input: { ownerId: string; taskId: string }): Promise<void> {
      const { ownerId, taskId } = input;
      const ctx = await loadTaskContext(deps, ownerId, taskId);
      const dependents = await dependentsOf(deps, ownerId, taskId);
      if (ctx) {
        if (ctx.git.prNumber) await ctx.host.closePullRequest(ctx.project.repo, ctx.git.prNumber).catch(() => undefined);
        // Changes built on this one still target its branch; keep it so they stay open for a
        // person to decide on.
        if (ctx.git.branch && dependents.every((d) => !d.prNumber)) {
          await ctx.host.deleteBranch(ctx.project.repo, ctx.git.branch).catch(() => undefined);
        }
        await withWorkspace(deps, ctx, 'elena', (ws) => deleteWipRefs(ws, taskId)).catch(() => undefined);
      }
      await coord.del(activeRunKey(ownerId, taskId)).catch(() => {});
      await db.deleteCheckpoint(ownerId, `task:${taskId}`).catch(() => {});
      await db.deleteTask(ownerId, taskId);
      await coord.publishBoardEvent(ownerId, { type: 'task_deleted', taskId }).catch(() => {});
      await nudge(deps, ownerId, dependents);
      if (ctx) await onTaskDiscarded(deps, ownerId, ctx.task, dependents);
    },
  };
}

/** Tasks that build on `taskId`. */
async function dependentsOf(deps: AgentActivityDeps, ownerId: string, taskId: string): Promise<BoardTaskDTO[]> {
  return (await deps.db.listTasks(ownerId)).filter((t) => t.dependsOnTaskId === taskId);
}

/** Asks each task's workflow to read its pull request again now, instead of at its next poll. */
async function nudge(deps: AgentActivityDeps, ownerId: string, tasks: BoardTaskDTO[]): Promise<void> {
  for (const task of tasks) {
    await deps.temporal.signalRunningTask(ownerId, task.id, 'hostEventSignal', undefined).catch(() => false);
  }
}

/**
 * Keeps a pull request aimed at the right branch. A task that builds on another targets that
 * task's branch until it lands; then the pull request is retargeted to the default branch, where
 * it can land. Returns `stacked` while it must wait, `retargeted` when it was just moved to the
 * default branch, and `orphaned` when the task it builds on was discarded.
 */
async function reconcilePullRequestBase(
  deps: AgentActivityDeps,
  ownerId: string,
  ctx: TaskContext,
  pr: PullRequestInfo,
): Promise<'default' | 'retargeted' | 'stacked' | 'orphaned'> {
  const { project, host, dependency } = ctx;
  if (pr.baseBranch === project.defaultBranch) return 'default';
  let state = dependency?.state ?? 'landed';
  if (state === 'open' && dependency?.prNumber) {
    // The host is ahead of the database between a merge and the other task's next read of it.
    const lower = await host.getPullRequest(project.repo, dependency.prNumber);
    if (lower?.state === 'merged') state = 'landed';
    else if (lower?.state === 'closed') state = 'gone';
  }
  if (state === 'open') return 'stacked';
  if (state === 'gone') return 'orphaned';
  await host.updatePullRequest(project.repo, pr.number, { base: project.defaultBranch });
  await logTask(deps, ownerId, ctx.task.id, {
    actorId: 'elena',
    kind: 'status',
    title: `Now targets ${project.defaultBranch}`,
    detail: dependency
      ? `${dependency.code} landed, so this change can land on its own.`
      : `The pull request now merges into ${project.defaultBranch}.`,
  });
  return 'retargeted';
}

/**
 * Publishes a finished turn: pushes the saved work to the task branch, opens or updates its pull
 * request, and sets the review status. Elena's earlier approval carries over to fixes for
 * conflicts and failed checks, so those land without another review.
 */
async function publishChange(
  deps: AgentActivityDeps,
  ctx: TaskContext,
  input: FinalizeTurnInput,
): Promise<{
  landState: LandState;
  prNumber: number | null;
  changedPaths: string[];
  unresolved: string[];
  carriedApproval: boolean;
  /** Whether the turn moved the task branch to a new commit. */
  pushed: boolean;
}> {
  const { ownerId, taskId, actorId, outcome } = input;
  const { project, host, git, task } = ctx;
  const head = git.wipSha ?? git.branchSha;
  const branch = git.branch ?? taskBranchName(task.code);

  return withWorkspace(deps, ctx, actorId, async (ws) => {
    const base = git.baseSha ?? (await ws.defaultHead(project.defaultBranch));
    const changed = head ? await ws.changedBetween(base, head) : [];
    let changedPaths = changed.map((c) => c.path);

    if (!head || changed.length === 0) {
      // Nothing to publish. A pull request from an earlier turn no longer has a change in it.
      if (git.prNumber) {
        await host.closePullRequest(project.repo, git.prNumber).catch(() => undefined);
        await host.deleteBranch(project.repo, branch).catch(() => undefined);
      }
      await deleteWipRefs(ws, taskId);
      await deps.db.updateTaskGit(ownerId, taskId, {
        prNumber: null,
        branchSha: null,
        wipSha: null,
        touchedPaths: [],
        landState: 'open',
        checkSummary: null,
      });
      return { landState: 'open', prNumber: null, changedPaths: [], unresolved: [], carriedApproval: false, pushed: false };
    }

    // The task branch gets one commit per turn, under the turn's summary, so the project's history
    // shows what each turn did. The saves made during the turn only exist to survive a crash, and
    // their hidden refs are deleted once the branch is pushed. Merges (a conflict fix, or commits a
    // person pushed) are kept as they are.
    let publishHead = head;
    const turnStart = git.branchSha ?? base;
    if (turnStart !== head && (await ws.isAncestor(turnStart, head)) && !(await ws.hasMergesBetween(turnStart, head))) {
      publishHead = await ws.squash({
        parent: turnStart,
        head,
        message: turnCommitMessage(task, input.summary || git.changeSummary || ''),
        author: agentAuthor(actorId),
      });
    }
    await ws.checkout(publishHead);
    let unresolved = ws.unresolvedConflicts(changedPaths);
    const remoteHead = await ws.revParse(`refs/remotes/origin/${branch}`);
    if (remoteHead && remoteHead !== publishHead && !(await ws.isAncestor(remoteHead, publishHead))) {
      // Someone pushed to the branch while this turn ran. Keep their commits: merge them in, and
      // let any conflict send the work back like any other conflict.
      const merged = await ws.mergeWithMarkers(remoteHead, `Merge ${branch} from the code host`, agentAuthor(actorId));
      publishHead = merged.sha;
      unresolved = Array.from(new Set([...unresolved, ...merged.conflictedPaths]));
      changedPaths = (await ws.changedBetween(base, publishHead)).map((c) => c.path);
    }
    const completed = outcome === 'completed' && unresolved.length === 0;

    // Whether Elena had approved the previous version of this change. Before a conflict turn the
    // branch head is the merge with markers, so the approved version is its first parent.
    let previouslyApproved = false;
    if (git.branchSha && git.prNumber) {
      const candidates = [git.branchSha];
      if (input.reasonKind === 'conflict') {
        const beforeMerge = await ws.revParse(`${git.branchSha}^1`);
        if (beforeMerge) candidates.push(beforeMerge);
      }
      for (const sha of candidates) {
        const statuses = await host.listStatuses(project.repo, sha).catch(() => []);
        if (statuses.some((s) => s.context === REVIEW_CONTEXT && s.state === 'success')) {
          previouslyApproved = true;
          break;
        }
      }
    }
    const carriedApproval =
      completed && previouslyApproved && (input.reasonKind === 'conflict' || input.reasonKind === 'check_failed');

    // A retry after a partial publish finds the branch already at the commit; no push then.
    if (remoteHead !== publishHead) {
      await ws.push(publishHead, `refs/heads/${branch}`, { leaseSha: remoteHead });
    }
    const fresh = (await deps.db.getTaskGit(ownerId, taskId)) ?? git;
    const title = pullRequestTitle(task, !completed);
    const body = pullRequestBody(task, actorId, fresh.changeSummary, input.summary);
    let prNumber = git.prNumber;
    if (prNumber) {
      await host.updatePullRequest(project.repo, prNumber, { title, body, draft: !completed });
    } else {
      const existing = await host.findOpenPullRequest(project.repo, branch);
      prNumber = existing
        ? existing.number
        : (await host.openPullRequest(project.repo, {
            head: branch,
            base: targetBranch(ctx),
            title,
            body,
            draft: !completed,
          })).number;
      if (existing) await host.updatePullRequest(project.repo, prNumber, { title, body, draft: !completed });
    }

    const pr = await host.getPullRequest(project.repo, prNumber);
    const target = pr ? await reconcilePullRequestBase(deps, ownerId, ctx, pr) : 'default';

    let landState: LandState = 'open';
    if (completed) {
      await host.setStatus(project.repo, publishHead, {
        context: REVIEW_CONTEXT,
        state: carriedApproval ? 'success' : 'pending',
        description: carriedApproval ? 'Approved by Elena' : reviewPendingDescription(project),
      });
      if (project.landMode === 'on_ready' && (target === 'default' || target === 'retargeted')) {
        // The host merges as soon as every required status passes, Elena's review included. A
        // change that builds on an open task waits for it: auto-merge would land it in its branch.
        await host.enableAutoMerge(project.repo, prNumber, publishHead).catch((err) => {
          log.warn('auto_merge_failed', { error: err, taskId });
        });
      }
      landState = carriedApproval ? 'landing' : 'ready';
    }

    await deleteWipRefs(ws, taskId);
    await deps.db.updateTaskGit(ownerId, taskId, {
      branch,
      branchSha: publishHead,
      baseSha: base,
      wipSha: null,
      prNumber,
      touchedPaths: changedPaths,
      landState,
      checkSummary: null,
    });
    const pushed = publishHead !== git.branchSha;
    return { landState, prNumber, changedPaths, unresolved, carriedApproval, pushed };
  });
}

/** The commit message for one turn of work: the task as subject, what the turn did as body. */
function turnCommitMessage(task: { code: string; title: string }, summary: string): string {
  const subject = `${task.code}: ${task.title}`.replace(/\s+/g, ' ').trim().slice(0, 72);
  const body = summary.trim().slice(0, 4000);
  return body ? `${subject}\n\n${body}\n` : `${subject}\n`;
}
