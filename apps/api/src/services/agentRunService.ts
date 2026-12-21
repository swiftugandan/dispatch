import crypto from 'crypto';
import { AppError, type WorkerActorId } from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import {
  withSpan,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import {
  WorkflowAlreadyRunningError,
  buildTaskWorkflowId,
  normalizeAgentOverrides,
  normalizeBoardTasks,
  normalizeMcpConnectors,
  type TemporalOrchestrator,
} from '@dispatch/runtime';

export interface AgentRunServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
}

export class AgentRunService {
  private readonly deps: AgentRunServiceDeps;

  constructor(deps: AgentRunServiceDeps) {
    this.deps = deps;
  }

  getCoordinationStore(): CoordinationStore | null {
    return this.deps.coord;
  }

  async startSpecialistRun(
    ownerId: string,
    body: Record<string, unknown> & {
      task: { id: string };
      actorId: WorkerActorId;
      model?: string;
    },
  ): Promise<{ runId: string; workflowId: string }> {
    const { temporal, coord, db, config } = this.deps;
    if (!temporal || !coord) {
      throw new AppError(
        503,
        'EXECUTION_ENGINE_UNAVAILABLE',
        'Temporal and Redis must be configured to run durable specialist workflows.',
      );
    }

    const normalizedTask = normalizeBoardTasks([body.task])[0];
    if (!normalizedTask) {
      throw new AppError(400, 'INVALID_TASK', 'Valid task payload is required.');
    }

    const taskId = normalizedTask.id;
    const actorId = body.actorId;
    const runId = `run_${crypto.randomBytes(10).toString('hex')}`;
    const workflowId = buildTaskWorkflowId(ownerId, taskId);

    return withSpan(
      'agent.start_specialist_run',
      { 'dispatch.owner_id': ownerId, 'dispatch.task_id': taskId, 'dispatch.actor_id': actorId },
      async () => {
        const boardTasks =
          Array.isArray(body.boardTasks) && body.boardTasks.length > 0
            ? normalizeBoardTasks(body.boardTasks)
            : db
              ? await db.listTasks(ownerId)
              : [normalizedTask];

        const agentOverrides = normalizeAgentOverrides(
          body.agentOverrides ?? (db ? await db.getAgentOverrides(ownerId) : {}),
        );
        const mcpConnectors = normalizeMcpConnectors(
          body.mcpConnectors ?? (db ? await db.listMcpConnectors(ownerId) : []),
          { allowLocalUrls: config.mcpAllowLocalUrls },
        );

        const activeKey = `dispatch:active:${ownerId}:${taskId}`;
        const activePayload = JSON.stringify({
          runId,
          workflowId,
          actorId,
          startedAt: Date.now(),
        });
        const hadExistingActive = (await coord.get(activeKey)) !== null;

        await coord.setEx(
          `dispatch:run:meta:${runId}`,
          3600,
          JSON.stringify({ ownerId, taskId, actorId, workflowId }),
        );
        if (!hadExistingActive) {
          await coord.setEx(activeKey, 3600, activePayload);
        }

        try {
          await temporal.startTaskRun({
            runId,
            ownerId,
            taskId,
            actorId,
            task: normalizedTask,
            boardTasks,
            model: typeof body.model === 'string' ? body.model : undefined,
            agentOverrides,
            mcpConnectors,
          });
        } catch (err) {
          await coord.del(`dispatch:run:meta:${runId}`).catch(() => {});
          if (!hadExistingActive) {
            const cur = await coord.get(activeKey).catch(() => null);
            if (cur) {
              try {
                const parsed = JSON.parse(cur) as { runId?: string };
                if (parsed.runId === runId) {
                  await coord.del(activeKey).catch(() => {});
                }
              } catch {
                // ignore malformed value
              }
            }
          }
          if (err instanceof WorkflowAlreadyRunningError) {
            throw new AppError(409, 'TASK_ALREADY_RUNNING', 'This task is already running live.');
          }
          throw new AppError(
            503,
            'TEMPORAL_START_FAILED',
            err instanceof Error ? err.message : 'Could not start Temporal workflow.',
          );
        }

        if (hadExistingActive) {
          await coord.setEx(activeKey, 3600, activePayload);
        }

        return { runId, workflowId };
      },
    );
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
    const { coord, temporal } = this.deps;
    if (!coord || !temporal) {
      throw new AppError(
        503,
        'EXECUTION_ENGINE_UNAVAILABLE',
        'Temporal and Redis are required to steer active runs.',
      );
    }
    const activeRaw = await coord.get(`dispatch:active:${ownerId}:${taskId}`);
    if (!activeRaw) {
      throw new AppError(404, 'ACTIVE_TURN_NOT_FOUND', 'No active turn found for this task.');
    }
    let active: { runId: string; workflowId: string; actorId: WorkerActorId };
    try {
      active = JSON.parse(activeRaw) as typeof active;
    } catch {
      throw new AppError(404, 'ACTIVE_TURN_NOT_FOUND', 'Active run metadata expired.');
    }

    await coord.pushSteer(active.runId, guidance);
    await temporal.signalSteer(active.workflowId, guidance).catch(() => {});
    return { actorId: active.actorId, taskId, runId: active.runId };
  }
}
