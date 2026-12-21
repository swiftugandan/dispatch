import crypto from 'crypto';
import { ACTOR_ROSTER, type BoardTaskDTO } from '@dispatch/contracts';
import { logger } from '@dispatch/platform';
import { logTask, publishTask, type AgentActivityDeps } from './taskContext.js';

const log = logger.child({ component: 'plans' });

/** A step whose work is finished: it landed, or it was done with no file changes. */
const SETTLED = new Set(['landed', 'no_changes']);

function isSettled(task: BoardTaskDTO): boolean {
  return SETTLED.has(task.landState ?? 'open');
}

/** A step that waits for another one: assigned, never started, nothing published. */
function isWaiting(task: BoardTaskDTO): boolean {
  return task.column === 'assigned' && task.assigneeId !== 'none' && (task.landState ?? 'open') === 'open' && !task.prNumber;
}

/**
 * Moves work on after a task settles. Tasks waiting for it start now, from the project as it is
 * (its work has landed), and the plan it belongs to records the progress. Runs in activities,
 * never in workflow code, so it can change without affecting running workflows.
 */
export async function onTaskSettled(deps: AgentActivityDeps, ownerId: string, taskId: string): Promise<void> {
  try {
    const tasks = await deps.db.listTasks(ownerId);
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const settings = (await deps.db.getWorkspaceSettings(ownerId)) as unknown as Record<string, unknown>;
    const autoStart = settings?.autoDispatchEnabled !== false;
    for (const next of tasks.filter((t) => t.dependsOnTaskId === taskId && isWaiting(t))) {
      if (next.assigneeId === 'none') continue;
      const actor = ACTOR_ROSTER[next.assigneeId];
      if (!autoStart) {
        await deps.db.updateTask(ownerId, next.id, { liveStatus: `Ready for ${actor.name}: ${task.code} is done` });
        await publishTask(deps, ownerId, next.id);
        continue;
      }
      await deps.db.updateTask(ownerId, next.id, { column: 'in_progress', liveStatus: `${actor.name} starting work…` });
      await logTask(deps, ownerId, next.id, {
        actorId: 'elena',
        kind: 'assignment',
        title: `Started after ${task.code}`,
        detail: `${task.code} (${task.title}) is done, so ${actor.name} picks this up with its work in the project.`,
      });
      await deps.temporal.signalTask(ownerId, next.id, 'runTurnSignal', {
        runId: `run_${crypto.randomBytes(10).toString('hex')}`,
        actorId: next.assigneeId,
        reason: { kind: 'assignment' },
      });
      await publishTask(deps, ownerId, next.id);
    }
    if (task.parentTaskId) await refreshPlan(deps, ownerId, task.parentTaskId);
  } catch (err) {
    log.error('advance_after_settle_failed', { error: err, taskId });
  }
}

/**
 * A step was discarded. Steps waiting for it have nothing to build on, so they ask a person, and
 * the plan's count no longer includes it.
 */
export async function onTaskDiscarded(
  deps: AgentActivityDeps,
  ownerId: string,
  discarded: Pick<BoardTaskDTO, 'code' | 'parentTaskId'>,
  dependents: BoardTaskDTO[],
): Promise<void> {
  try {
    for (const next of dependents.filter(isWaiting)) {
      const reason = `${discarded.code} was discarded, so this step has nothing to build on. Try again to start it from the project as it is, or discard it.`;
      await deps.db.updateTaskGit(ownerId, next.id, { landState: 'needs_person', needsPersonReason: reason });
      await deps.db.updateTask(ownerId, next.id, { liveStatus: 'Needs you' });
      await logTask(deps, ownerId, next.id, { actorId: 'elena', kind: 'status', title: 'Needs you', detail: reason });
      await publishTask(deps, ownerId, next.id);
    }
    if (discarded.parentTaskId) await refreshPlan(deps, ownerId, discarded.parentTaskId);
  } catch (err) {
    log.error('discard_follow_up_failed', { error: err });
  }
}

/** Re-reads a plan's steps and updates its progress; completes it when every step is done. */
export async function refreshPlan(deps: AgentActivityDeps, ownerId: string, planId: string): Promise<void> {
  const tasks = await deps.db.listTasks(ownerId);
  const plan = tasks.find((t) => t.id === planId);
  if (!plan || plan.column === 'done') return;
  const steps = tasks.filter((t) => t.parentTaskId === planId && (t.landState ?? 'open') !== 'discarded');
  if (steps.length === 0) return;
  const done = steps.filter(isSettled);
  const stuck = steps.filter((t) => t.landState === 'needs_person');

  if (done.length < steps.length) {
    const progress = `Plan · ${done.length} of ${steps.length} done`;
    await deps.db.updateTask(ownerId, planId, {
      liveStatus: stuck.length > 0 ? `${progress} · ${stuck.map((s) => s.code).join(', ')} needs you` : progress,
    });
    await publishTask(deps, ownerId, planId);
    return;
  }

  await deps.db.updateTask(ownerId, planId, { column: 'done', liveStatus: `All ${steps.length} steps done` });
  await logTask(deps, ownerId, planId, {
    actorId: 'elena',
    kind: 'output',
    title: 'Plan complete',
    detail: steps.map((s) => `${s.code} ${s.title}`).join('\n'),
  });
  await publishTask(deps, ownerId, planId);
  const lines = steps.map((s) => {
    const who = s.assigneeId !== 'none' ? ACTOR_ROSTER[s.assigneeId].name : 'the team';
    const outcome = s.landState === 'landed' ? 'landed' : 'done, no file changes';
    return `- ${s.code} ${s.title} (${who}): ${outcome}`;
  });
  await deps.db.appendMessage(ownerId, {
    sender: 'elena',
    content: `**${plan.code} ${plan.title} is done.** Every step is finished:\n\n${lines.join('\n')}`,
    actions: [{ label: `Completed ${plan.code}`, kind: 'board' }],
  });
  await deps.coord.publishBoardEvent(ownerId, { type: 'chief_message_added' }).catch(() => {});
}
