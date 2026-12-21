import {
  ACTOR_ROSTER,
  type BoardTaskDTO,
  type ChiefBoardMutation,
  type ReviewSignalPayload,
  type WorkerActorId,
} from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import type { CoordinationStore } from '@dispatch/platform';

/** Work Elena's turn asked for that must happen after her board changes are saved. */
export type ChiefFollowUp =
  | { kind: 'dispatch'; taskId: string; actorId: WorkerActorId }
  | { kind: 'review'; taskId: string; review: ReviewSignalPayload };

export interface MutationContext {
  ownerId: string;
  db: DatabaseStore;
  coord: CoordinationStore | null;
  /** True when Elena is reviewing worker reports rather than answering a person. */
  isAutoReport: boolean;
  maxAutoRevisions: number;
  /** Project new tasks go to. */
  defaultProjectId: string | null;
}

/**
 * Applies Elena's board changes on the server, in order, and collects the follow-up work (starting
 * specialists, recording reviews) to run once they are all saved.
 */
export class ChiefMutationApplier {
  private readonly tempIdToRealId = new Map<string, string>();
  private readonly followUps: ChiefFollowUp[] = [];
  private chain: Promise<void> = Promise.resolve();
  private readonly errors: string[] = [];
  readonly summaries: string[] = [];

  constructor(private readonly ctx: MutationContext) {}

  /** Queues a mutation; mutations apply strictly in the order Elena made them. */
  enqueue(mutation: ChiefBoardMutation): void {
    this.chain = this.chain
      .then(() => this.apply(mutation))
      .catch((err) => {
        this.errors.push(err instanceof Error ? err.message : String(err));
      });
  }

  /** Waits for every queued mutation and returns the follow-up work. */
  async settle(): Promise<{ followUps: ChiefFollowUp[]; errors: string[] }> {
    await this.chain;
    return { followUps: [...this.followUps], errors: [...this.errors] };
  }

  private async publish(taskId: string): Promise<void> {
    await this.ctx.coord?.publishBoardEvent(this.ctx.ownerId, { type: 'task_updated', taskId }).catch(() => {});
  }

  private async log(taskId: string, entry: { kind: 'assignment' | 'status' | 'review'; title: string; detail: string }): Promise<void> {
    await this.ctx.db.appendTaskLog(this.ctx.ownerId, taskId, { actorId: 'elena', ...entry });
    await this.ctx.coord
      ?.publishBoardEvent(this.ctx.ownerId, { type: 'task_log_added', taskId })
      .catch(() => {});
  }

  private async find(ref: string): Promise<BoardTaskDTO | null> {
    const resolved = this.tempIdToRealId.get(ref) ?? ref;
    const direct = await this.ctx.db.getTask(this.ctx.ownerId, resolved);
    if (direct) return direct;
    const all = await this.ctx.db.listTasks(this.ctx.ownerId);
    return all.find((t) => t.code === resolved) ?? null;
  }

  private async apply(m: ChiefBoardMutation): Promise<void> {
    const { ownerId, db } = this.ctx;
    if (m.type === 'create_task') {
      const liveStatus = m.liveStatus
        ? m.liveStatus
        : m.assigneeId === 'none'
          ? 'Queued in backlog'
          : m.dispatchImmediately
            ? `${ACTOR_ROSTER[m.assigneeId].name} starting…`
            : `Assigned to ${ACTOR_ROSTER[m.assigneeId].name}`;
      const order = (await db.listTasks(ownerId)).length + 1;
      const created = await db.createTask(ownerId, {
        code: m.code,
        title: m.title,
        description: m.description,
        priority: m.priority,
        column: m.column,
        assigneeId: m.assigneeId,
        chiefNotes: m.chiefNotes,
        liveStatus,
        deliverable: '',
        revisionCount: 0,
        order,
        projectId: m.projectId ?? this.ctx.defaultProjectId,
        dependsOnTaskId: m.dependsOn ? (this.tempIdToRealId.get(m.dependsOn) ?? m.dependsOn) : null,
        parentTaskId: m.parentTaskId ? (this.tempIdToRealId.get(m.parentTaskId) ?? m.parentTaskId) : null,
      });
      this.tempIdToRealId.set(m.tempId, created.id);
      this.summaries.push(`Created ${created.code}`);
      await this.log(created.id, {
        kind: 'assignment',
        title:
          m.assigneeId === 'none'
            ? 'Created card in backlog'
            : `Created & assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
        detail: m.chiefNotes || m.description,
      });
      if (m.overlapWarning) {
        await this.log(created.id, { kind: 'status', title: 'Possible overlap', detail: m.overlapWarning });
      }
      await this.publish(created.id);
      if (m.dispatchImmediately && m.assigneeId !== 'none') {
        this.followUps.push({ kind: 'dispatch', taskId: created.id, actorId: m.assigneeId });
      }
      return;
    }

    if (m.type === 'assign_task') {
      const existing = await this.find(m.taskId);
      if (!existing) return;
      await db.updateTask(ownerId, existing.id, {
        column: m.column,
        assigneeId: m.assigneeId,
        chiefNotes: m.chiefNotes,
        liveStatus: m.liveStatus,
      });
      this.summaries.push(`Assigned ${existing.code} to ${ACTOR_ROSTER[m.assigneeId].name}`);
      await this.log(existing.id, {
        kind: 'assignment',
        title: `Assigned to ${ACTOR_ROSTER[m.assigneeId].name}`,
        detail: m.chiefNotes,
      });
      await this.publish(existing.id);
      if (m.dispatchImmediately) {
        this.followUps.push({ kind: 'dispatch', taskId: existing.id, actorId: m.assigneeId });
      }
      return;
    }

    if (m.type === 'move_task') {
      const existing = await this.find(m.taskId);
      if (!existing) return;
      await db.updateTask(ownerId, existing.id, {
        column: m.column,
        liveStatus: m.liveStatus,
        ...(m.chiefNotes !== undefined ? { chiefNotes: m.chiefNotes } : {}),
      });
      this.summaries.push(`Moved ${existing.code} to ${m.column.replace(/_/g, ' ')}`);
      await this.log(existing.id, {
        kind: 'status',
        title: `Moved to ${m.column.replace(/_/g, ' ')}`,
        detail: m.chiefNotes ?? m.liveStatus,
      });
      await this.publish(existing.id);
      return;
    }

    if (m.type === 'review_task') {
      const existing = await this.find(m.taskId);
      if (!existing) return;
      const targetActor: WorkerActorId =
        m.assigneeId ?? (existing.assigneeId !== 'none' ? existing.assigneeId : 'devon');
      const allowAutoRedispatch = !this.ctx.isAutoReport || existing.revisionCount < this.ctx.maxAutoRevisions;
      const redispatch = m.verdict === 'revise' && Boolean(m.redispatch) && allowAutoRedispatch;
      // The task's workflow owns what a verdict means for its change: landing it, holding it for a
      // person, or sending it back. Elena's notes are saved here so the card shows them at once.
      await db.updateTask(ownerId, existing.id, { chiefNotes: m.chiefNotes });
      this.summaries.push(
        m.verdict === 'approve' ? `Approved ${existing.code}` : `Requested changes on ${existing.code}`,
      );
      await this.log(existing.id, {
        kind: 'review',
        title: m.verdict === 'approve' ? 'Elena approved the work' : 'Elena requested changes',
        detail: m.chiefNotes,
      });
      await this.publish(existing.id);
      this.followUps.push({
        kind: 'review',
        taskId: existing.id,
        review: {
          verdict: m.verdict,
          by: 'elena',
          notes: m.chiefNotes,
          redispatch,
          assigneeId: targetActor,
        },
      });
      return;
    }

    if (m.type === 'plan_task') {
      const plan = await this.find(m.taskId);
      if (!plan) return;
      // A plan has no work of its own: it sits in progress, unassigned, while its steps run.
      await db.updateTask(ownerId, plan.id, {
        column: 'in_progress',
        assigneeId: 'none',
        chiefNotes: m.summary,
        liveStatus: `Plan · 0 of ${m.stepCodes.length} done`,
      });
      this.summaries.push(`Planned ${plan.code} in ${m.stepCodes.length} steps`);
      await this.log(plan.id, {
        kind: 'assignment',
        title: `Planned in ${m.stepCodes.length} steps`,
        detail: [m.summary, `Steps: ${m.stepCodes.join(', ')}`].filter(Boolean).join('\n\n'),
      });
      await this.publish(plan.id);
      return;
    }

    if (m.type === 'revise_plan') {
      const plan = await this.find(m.taskId);
      if (!plan) return;
      const resolve = (ref: string) => this.tempIdToRealId.get(ref) ?? ref;
      const changed: string[] = [];
      for (const u of m.updates) {
        const step = await this.find(u.taskId);
        if (!step) continue;
        await db.updateTask(ownerId, step.id, {
          ...(u.title !== undefined ? { title: u.title } : {}),
          ...(u.description !== undefined ? { description: u.description } : {}),
          ...(u.assigneeId !== undefined ? { assigneeId: u.assigneeId } : {}),
          ...(u.dependsOn !== undefined ? { dependsOnTaskId: u.dependsOn ? resolve(u.dependsOn) : null } : {}),
          ...(u.liveStatus !== undefined ? { liveStatus: u.liveStatus } : {}),
        });
        changed.push(step.code);
        await this.log(step.id, { kind: 'assignment', title: `Plan ${plan.code} revised`, detail: m.reason });
        await this.publish(step.id);
      }
      for (const removal of m.removals) {
        // Only steps that never started can be dropped, so there is no work to close anywhere.
        await db.deleteTask(ownerId, removal.taskId);
        await this.ctx.coord?.publishBoardEvent(ownerId, { type: 'task_deleted', taskId: removal.taskId }).catch(() => {});
      }
      for (const stepId of m.startNow) {
        const step = await this.find(stepId);
        if (!step || step.assigneeId === 'none') continue;
        await db.updateTask(ownerId, step.id, { column: 'in_progress' });
        this.followUps.push({ kind: 'dispatch', taskId: step.id, actorId: step.assigneeId });
      }
      const steps = (await db.listTasks(ownerId)).filter((t) => t.parentTaskId === plan.id && t.landState !== 'discarded');
      const done = steps.filter((t) => t.landState === 'landed' || t.landState === 'no_changes').length;
      const complete = steps.length > 0 && done === steps.length;
      await db.updateTask(ownerId, plan.id, {
        column: complete ? 'done' : 'in_progress',
        liveStatus: complete ? `All ${steps.length} steps done` : `Plan · ${done} of ${steps.length} done`,
      });
      const parts = [
        m.added.length > 0 ? `added ${m.added.join(', ')}` : '',
        changed.length > 0 ? `changed ${changed.join(', ')}` : '',
        m.removals.length > 0 ? `dropped ${m.removals.map((r) => r.code).join(', ')}` : '',
      ].filter(Boolean);
      this.summaries.push(`Revised ${plan.code}: ${parts.join('; ')}`);
      await this.log(plan.id, { kind: 'assignment', title: `Plan revised: ${parts.join('; ')}`, detail: m.reason });
      await this.publish(plan.id);
      return;
    }

    if (m.type === 'steered_agent') {
      this.summaries.push(`Steered ${ACTOR_ROSTER[m.actorId].name}`);
    }
  }
}
