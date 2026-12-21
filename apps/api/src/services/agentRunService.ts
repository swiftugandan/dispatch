import crypto from 'crypto';
import { AppError, type WorkerActorId } from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import { withSpan, type CoordinationStore, type ServerConfig } from '@dispatch/platform';
import { buildTaskWorkflowId, type TemporalOrchestrator } from '@dispatch/runtime';

export interface AgentRunServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
}

const RUN_META_TTL_SECONDS = 3600;

/**
 * Starts, stops and steers specialist turns. Each task's workflow owns its turns; this service
 * only signals it and lets a browser follow the turn's event stream.
 */
export class AgentRunService {
  private readonly deps: AgentRunServiceDeps;

  constructor(deps: AgentRunServiceDeps) {
    this.deps = deps;
  }

  getCoordinationStore(): CoordinationStore | null {
    return this.deps.coord;
  }

  private require() {
    const { temporal, coord, db } = this.deps;
    if (!temporal || !coord || !db) {
      throw new AppError(
        503,
        'EXECUTION_ENGINE_UNAVAILABLE',
        'PostgreSQL, Temporal and Redis must be configured to run specialists.',
      );
    }
    return { temporal, coord, db };
  }

  async startSpecialistRun(
    ownerId: string,
    body: { taskId: string; actorId: WorkerActorId; model?: string },
  ): Promise<{ runId: string }> {
    const { temporal, coord, db } = this.require();
    const { taskId, actorId } = body;
    return withSpan(
      'agent.start_specialist_run',
      { 'dispatch.owner_id': ownerId, 'dispatch.task_id': taskId, 'dispatch.actor_id': actorId },
      async () => {
        const task = await db.getTask(ownerId, taskId);
        if (!task) throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
        if (await coord.get(`dispatch:active:${ownerId}:${taskId}`)) {
          throw new AppError(409, 'TASK_ALREADY_RUNNING', 'This task is already running live.');
        }
        const runId = `run_${crypto.randomBytes(10).toString('hex')}`;
        // Registered before the workflow picks the turn up so the caller can attach at once.
        await coord.setEx(
          `dispatch:run:meta:${runId}`,
          RUN_META_TTL_SECONDS,
          JSON.stringify({ ownerId, taskId, actorId, workflowId: buildTaskWorkflowId(ownerId, taskId) }),
        );
        try {
          await temporal.signalTask(ownerId, taskId, 'runTurnSignal', {
            runId,
            actorId,
            reason: task.revisionCount > 0 && task.chiefNotes ? { kind: 'revision', notes: task.chiefNotes } : { kind: 'assignment' },
            ...(body.model && body.model !== 'default' ? { model: body.model } : {}),
          });
        } catch (err) {
          await coord.del(`dispatch:run:meta:${runId}`).catch(() => {});
          throw new AppError(
            503,
            'TEMPORAL_START_FAILED',
            err instanceof Error ? err.message : 'Could not start the task workflow.',
          );
        }
        return { runId };
      },
    );
  }

  async stopRun(ownerId: string, taskId: string): Promise<boolean> {
    const { temporal } = this.require();
    return temporal.signalRunningTask(ownerId, taskId, 'stopTurnSignal', undefined);
  }

  async verifyStreamAccess(ownerId: string, runId: string): Promise<CoordinationStore> {
    const coord = this.deps.coord;
    if (!coord) {
      throw new AppError(503, 'COORDINATION_UNAVAILABLE', 'Redis stream store is not configured.');
    }
    if (!runId || !/^run_[a-zA-Z0-9_-]{4,64}$/.test(runId)) {
      throw new AppError(400, 'INVALID_RUN_ID', 'Invalid run identifier.');
    }
    const metaRaw = await coord.get(`dispatch:run:meta:${runId}`);
    if (!metaRaw) {
      throw new AppError(404, 'RUN_NOT_FOUND', 'Agent run stream not found or expired.');
    }
    let meta: { ownerId: string };
    try {
      meta = JSON.parse(metaRaw) as { ownerId: string };
    } catch {
      throw new AppError(404, 'RUN_NOT_FOUND', 'Agent run stream metadata invalid.');
    }
    if (meta.ownerId !== ownerId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have access to this agent run.');
    }
    return coord;
  }

  /** Runs currently executing for this owner, regardless of which browser tab started them. */
  async listActiveRuns(
    ownerId: string,
  ): Promise<Array<{ taskId: string; runId: string; actorId: WorkerActorId }>> {
    const { coord } = this.deps;
    if (!coord) return [];
    const prefix = `dispatch:active:${ownerId}:`;
    const keys = await coord.listKeys(prefix).catch(() => [] as string[]);
    const runs: Array<{ taskId: string; runId: string; actorId: WorkerActorId }> = [];
    for (const key of keys) {
      const raw = await coord.get(key).catch(() => null);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { runId?: string; actorId?: WorkerActorId };
        if (parsed.runId && parsed.actorId) {
          runs.push({ taskId: key.slice(prefix.length), runId: parsed.runId, actorId: parsed.actorId });
        }
      } catch {
        // Ignore malformed entries; they expire on their own.
      }
    }
    return runs;
  }

  async steerActiveRun(
    ownerId: string,
    taskId: string,
    guidance: string,
  ): Promise<{ actorId: WorkerActorId; taskId: string; runId: string }> {
    const { coord } = this.require();
    const activeRaw = await coord.get(`dispatch:active:${ownerId}:${taskId}`);
    if (!activeRaw) {
      throw new AppError(404, 'ACTIVE_TURN_NOT_FOUND', 'No active turn found for this task.');
    }
    let active: { runId: string; actorId: WorkerActorId };
    try {
      active = JSON.parse(activeRaw) as typeof active;
    } catch {
      throw new AppError(404, 'ACTIVE_TURN_NOT_FOUND', 'Active run metadata expired.');
    }
    // The running step drains this list and hands each note to the agent mid-turn.
    await coord.pushSteer(active.runId, guidance);
    return { actorId: active.actorId, taskId, runId: active.runId };
  }
}
