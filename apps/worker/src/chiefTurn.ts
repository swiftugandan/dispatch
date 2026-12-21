import crypto from 'crypto';
import { Context } from '@temporalio/activity';
import type { ChiefTurnInput } from '@dispatch/contracts';
import { logger } from '@dispatch/platform';
import { ChiefMutationApplier, runChiefTurn } from '@dispatch/runtime';
import { RUN_KEY_TTL_SECONDS, runMetaKey, type AgentActivityDeps } from './taskContext.js';

/** Redis key naming Elena's running turn, so any browser can attach to its stream. */
export const chiefActiveKey = (ownerId: string) => `dispatch:chief:active:${ownerId}`;

function activityContext(): Context | null {
  try {
    return Context.current();
  } catch {
    return null;
  }
}

function newRunId(): string {
  return `run_${crypto.randomBytes(10).toString('hex')}`;
}

/**
 * Runs one of Elena's turns: streams it to Redis for any attached browser, applies her board
 * changes, saves her reply, then starts the work she asked for.
 */
export async function runChiefTurnActivity(deps: AgentActivityDeps, input: ChiefTurnInput): Promise<void> {
  const { ownerId, turnId } = input;
  const { db, coord, temporal } = deps;
  const log = logger.child({ component: 'chief-turn-activity', ownerId, turnId });
  const activity = activityContext();

  await coord.setEx(runMetaKey(turnId), RUN_KEY_TTL_SECONDS, JSON.stringify({ ownerId, kind: 'chief' }));
  await coord.setEx(
    chiefActiveKey(ownerId),
    RUN_KEY_TTL_SECONDS,
    JSON.stringify({ turnId, kind: input.human === null ? 'worker_report' : 'human' }),
  );
  await coord.publishBoardEvent(ownerId, { type: 'chief_turn_started', runId: turnId }).catch(() => {});

  const heartbeat = setInterval(() => activity?.heartbeat(), 10_000);
  const emit = async (payload: Record<string, unknown>) => {
    await coord.appendRunEvent(turnId, payload).catch(() => {});
  };

  try {
    const settings = (await db.getWorkspaceSettings(ownerId)) as unknown as Record<string, unknown>;
    const rawMax = Number(settings.maxAutoRevisions);
    const projects = deps.projects ? await deps.projects.list(ownerId) : [];
    const defaultProject = projects.find((p) => p.isDefault) ?? null;
    const applier = new ChiefMutationApplier({
      ownerId,
      db,
      coord,
      isAutoReport: input.human === null,
      maxAutoRevisions: Number.isFinite(rawMax) ? Math.min(3, Math.max(0, Math.round(rawMax))) : 1,
      defaultProjectId: defaultProject?.id ?? null,
    });

    const result = await runChiefTurn({
      ownerId,
      human: input.human,
      reports: input.reports,
      config: deps.config,
      db,
      coord,
      vault: deps.vault,
      applier,
      projects: projects.map((p) => ({ id: p.id, name: p.name, kind: p.kind, isDefault: p.isDefault })),
      emit,
      signal: activity?.cancellationSignal ?? new AbortController().signal,
    });

    const { followUps, errors } = await applier.settle();
    if (errors.length > 0) log.warn('chief_mutation_errors', { errors });

    const content = result.error
      ? result.error === 'Stopped.'
        ? ''
        : `I couldn't finish that: ${result.error}`
      : result.replyText;
    if (content) {
      await db.appendMessage(ownerId, {
        sender: 'elena',
        content,
        actions: applier.summaries.map((label) => ({ label, kind: 'board' })),
      });
      await coord.publishBoardEvent(ownerId, { type: 'chief_message_added' }).catch(() => {});
    }

    for (const followUp of followUps) {
      try {
        if (followUp.kind === 'dispatch') {
          await temporal.signalTask(ownerId, followUp.taskId, 'runTurnSignal', {
            runId: newRunId(),
            actorId: followUp.actorId,
            reason: { kind: 'assignment' },
          });
        } else {
          await temporal.signalTask(ownerId, followUp.taskId, 'reviewSignal', followUp.review);
        }
      } catch (err) {
        log.error('chief_follow_up_failed', { error: err, followUp });
      }
    }

    if (result.error) await emit({ type: 'error', message: result.error });
  } catch (err) {
    log.error('chief_turn_failed', { error: err });
    await emit({ type: 'error', message: 'Elena could not finish this turn. Please try again.' });
    throw err;
  } finally {
    clearInterval(heartbeat);
    const current = await coord.get(chiefActiveKey(ownerId)).catch(() => null);
    if (current?.includes(turnId)) await coord.del(chiefActiveKey(ownerId)).catch(() => {});
    await coord.appendRunEvent(turnId, { type: 'run_finished' }).catch(() => '');
    await coord.publishBoardEvent(ownerId, { type: 'chief_turn_finished', runId: turnId }).catch(() => {});
  }
}
