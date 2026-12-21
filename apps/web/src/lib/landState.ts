import type { BoardTaskDTO } from '@dispatch/contracts';

export type LandTone = 'neutral' | 'info' | 'progress' | 'warning' | 'danger' | 'success';

export interface LandStatus {
  label: string;
  tone: LandTone;
  /** One sentence for the inspector: what is happening and what, if anything, the owner can do. */
  detail: string;
}

/**
 * The open task this one builds on, if any: it lands only after that one.
 */
export function pendingDependency(task: BoardTaskDTO, tasks: BoardTaskDTO[]): BoardTaskDTO | null {
  if (!task.dependsOnTaskId) return null;
  const dependency = tasks.find((t) => t.id === task.dependsOnTaskId);
  return dependency && dependency.landState !== 'landed' ? dependency : null;
}

/**
 * Where a task's change stands on its way into the project, in the owner's words. Returns null
 * while there is nothing to say (no change yet and nobody working). `waitsFor` is the open task
 * it builds on.
 */
export function describeLandState(
  task: BoardTaskDTO,
  isRunning: boolean,
  waitsFor: BoardTaskDTO | null = null,
): LandStatus | null {
  const state = task.landState ?? 'open';
  const checks = task.checks;

  if (isRunning) {
    if (state === 'conflicted') {
      return { label: 'Fixing conflict', tone: 'progress', detail: 'The project changed under this work; the specialist is merging the two.' };
    }
    if (state === 'check_failed') {
      return { label: 'Fixing checks', tone: 'progress', detail: 'A required check failed; the specialist is fixing it.' };
    }
    return { label: 'Working', tone: 'progress', detail: 'A specialist is working on this now. Their work is saved as they go, so nothing is lost if they stop.' };
  }

  switch (state) {
    case 'ready': {
      if (checks && checks.failed.length > 0) {
        return { label: 'Checks failed', tone: 'danger', detail: `Failing: ${checks.failed.join(', ')}.` };
      }
      return {
        label: 'Waiting for review',
        tone: 'warning',
        detail: waitsFor
          ? `The change is ready for review. It builds on ${waitsFor.code} and lands after it.`
          : 'The change is ready for review. It lands once it is approved and its checks pass.',
      };
    }
    case 'awaiting_person':
      return {
        label: 'Waiting for you',
        tone: 'warning',
        detail: 'Elena approved the change. It lands when you approve it.',
      };
    case 'landing': {
      if (waitsFor) {
        return {
          label: `After ${waitsFor.code}`,
          tone: 'info',
          detail: `Approved. It builds on ${waitsFor.code} and lands right after it.`,
        };
      }
      if (checks && checks.total > 1 && checks.passed < checks.total) {
        return {
          label: `Checks ${checks.passed} of ${checks.total}`,
          tone: 'info',
          detail: 'Approved. The change lands as soon as the remaining checks pass.',
        };
      }
      return { label: 'Landing', tone: 'info', detail: 'Approved. The code host is merging the change.' };
    }
    case 'landed':
      return { label: 'Landed', tone: 'success', detail: 'The change is part of the project.' };
    case 'conflicted':
      return {
        label: 'Conflict',
        tone: 'warning',
        detail: 'The project changed under this work. The specialist will merge the two next.',
      };
    case 'check_failed':
      return {
        label: 'Checks failed',
        tone: 'danger',
        detail: checks?.failed.length ? `Failing: ${checks.failed.join(', ')}. The specialist will fix them next.` : 'A required check failed.',
      };
    case 'needs_person':
      return { label: 'Needs you', tone: 'danger', detail: task.needsPersonReason || 'Dispatch could not finish this on its own.' };
    case 'no_changes':
      return { label: 'No file changes', tone: 'neutral', detail: 'This task finished without changing project files.' };
    case 'discarded':
      return { label: 'Closed', tone: 'neutral', detail: 'The change was closed without landing.' };
    default:
      return null;
  }
}

export const LAND_TONE_CLASSES: Record<LandTone, { chip: string; dot: string }> = {
  neutral: { chip: 'bg-[#F1F5F9] text-[#475569]', dot: 'bg-[#94A3B8]' },
  info: { chip: 'bg-[#EFF6FF] text-[#1D4ED8]', dot: 'bg-[#3B82F6]' },
  progress: { chip: 'bg-[#EFF6FF] text-[#1D4ED8]', dot: 'bg-[#3B82F6] animate-pulse' },
  warning: { chip: 'bg-[#FFFBEB] text-[#B45309]', dot: 'bg-[#F59E0B]' },
  danger: { chip: 'bg-[#FEF2F2] text-[#B91C1C]', dot: 'bg-[#EF4444]' },
  success: { chip: 'bg-[#F0FDF4] text-[#15803D]', dot: 'bg-[#22C55E]' },
};

const SETTLED_STATES = new Set(['landed', 'no_changes']);

/** The steps of a plan card, without discarded ones; empty for any other card. */
export function planSteps(task: BoardTaskDTO, tasks: BoardTaskDTO[]): BoardTaskDTO[] {
  return tasks.filter((t) => t.parentTaskId === task.id && t.landState !== 'discarded');
}

/**
 * What a card's chip says. A plan shows its progress, a step that waits for another says what it
 * waits for, and any other card shows where its change stands.
 */
export function describeCardStatus(task: BoardTaskDTO, tasks: BoardTaskDTO[], isRunning: boolean): LandStatus | null {
  const steps = planSteps(task, tasks);
  if (steps.length > 0) {
    const done = steps.filter((s) => SETTLED_STATES.has(s.landState ?? 'open')).length;
    const stuck = steps.filter((s) => s.landState === 'needs_person');
    if (done === steps.length) {
      return { label: `All ${steps.length} steps done`, tone: 'success', detail: 'Every step of this plan is finished and in the project.' };
    }
    if (stuck.length > 0) {
      return {
        label: `${stuck.map((s) => s.code).join(', ')} needs you`,
        tone: 'danger',
        detail: `${done} of ${steps.length} steps are done. ${stuck.map((s) => s.code).join(', ')} needs a decision from you.`,
      };
    }
    return {
      label: `${done} of ${steps.length} steps done`,
      tone: 'info',
      detail: 'The team works through the steps below; each one starts as soon as the work it needs is done.',
    };
  }
  if (!isRunning && task.column === 'assigned' && task.dependsOnTaskId && (task.landState ?? 'open') === 'open') {
    const base = tasks.find((t) => t.id === task.dependsOnTaskId);
    if (base && !SETTLED_STATES.has(base.landState ?? 'open')) {
      return { label: `After ${base.code}`, tone: 'neutral', detail: `Starts by itself when ${base.code} (${base.title}) is done.` };
    }
  }
  return describeLandState(task, isRunning, pendingDependency(task, tasks));
}
