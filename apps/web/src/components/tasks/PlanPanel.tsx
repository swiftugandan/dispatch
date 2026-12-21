import { ChevronRight, ListChecks } from 'lucide-react';
import { ACTOR_ROSTER, type BoardTaskDTO, type WorkerActorId } from '@dispatch/contracts';
import { LAND_TONE_CLASSES, describeCardStatus, planSteps } from '../../lib/landState';
import { ActorAvatar } from '../ActorAvatar';
import { LandStateChip } from './LandStateChip';

interface PlanPanelProps {
  task: BoardTaskDTO;
  tasks: BoardTaskDTO[];
  activeWorkerTaskIds: Record<string, WorkerActorId>;
  onOpenTask: (taskId: string) => void;
}

/**
 * A plan's steps, in order, with who owns each and where it stands; or, for a step, the plan it
 * belongs to. Renders nothing for a card that is neither.
 */
export function PlanPanel({ task, tasks, activeWorkerTaskIds, onOpenTask }: PlanPanelProps) {
  const steps = planSteps(task, tasks);
  const plan = task.parentTaskId ? tasks.find((t) => t.id === task.parentTaskId) : undefined;

  if (steps.length === 0 && plan) {
    return (
      <button
        type="button"
        onClick={() => onOpenTask(plan.id)}
        className="w-full flex items-center gap-2 px-3.5 py-2.5 rounded-xl border border-[#E2E5E9] bg-white hover:border-[#CBD5E1] text-left text-[12.5px] text-[#475569] cursor-pointer transition-colors"
      >
        <ListChecks className="w-4 h-4 text-[#64748B] shrink-0" aria-hidden="true" />
        <span className="shrink-0">Step of</span>
        <span className="font-mono font-medium text-[#334155] shrink-0">{plan.code}</span>
        <span className="truncate text-[#111318] font-medium">{plan.title}</span>
        <ChevronRight className="w-4 h-4 ml-auto text-[#94A3B8] shrink-0" aria-hidden="true" />
      </button>
    );
  }
  if (steps.length === 0) return null;

  const status = describeCardStatus(task, tasks, false);
  const tone = status ? LAND_TONE_CLASSES[status.tone] : null;
  return (
    <section className="rounded-xl border border-[#E2E5E9] bg-white overflow-hidden" aria-label={`Plan for ${task.code}`}>
      <div className="px-4 pt-3.5 pb-3 border-b border-[#F1F5F9]">
        <div className="flex items-center gap-2">
          {tone && <span className={`w-2 h-2 rounded-full shrink-0 ${tone.dot}`} aria-hidden="true" />}
          <h3 className="text-[13px] font-semibold text-[#111318]">Plan</h3>
          {status && <span className="text-[12px] text-[#64748B] tabular-nums">{status.label}</span>}
        </div>
        {task.chiefNotes && <p className="mt-1 text-[12.5px] text-[#475569] leading-relaxed">{task.chiefNotes}</p>}
      </div>
      <ol className="divide-y divide-[#F1F5F9]">
        {steps.map((step, index) => {
          const running = Boolean(activeWorkerTaskIds[step.id]);
          const stepStatus = describeCardStatus(step, tasks, running);
          const owner = step.assigneeId !== 'none' ? ACTOR_ROSTER[step.assigneeId] : null;
          return (
            <li key={step.id}>
              <button
                type="button"
                onClick={() => onOpenTask(step.id)}
                className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-[#F8FAFC] cursor-pointer transition-colors"
              >
                <span className="w-5 text-[11.5px] text-[#94A3B8] tabular-nums shrink-0">{index + 1}</span>
                {owner ? (
                  <ActorAvatar actorId={owner.id} size="sm" active={running} className="shrink-0" />
                ) : (
                  <span className="w-6 h-6 rounded-full bg-[#F1F5F9] shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[12.5px]">
                    <span className="font-mono font-medium text-[#475569] shrink-0">{step.code}</span>
                    <span className="truncate font-medium text-[#111318]">{step.title}</span>
                  </span>
                  <span className="block text-[11.5px] text-[#64748B]">{owner ? `${owner.name} · ${owner.role}` : 'Unassigned'}</span>
                </span>
                {stepStatus && <LandStateChip status={stepStatus} className="shrink-0" />}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
