import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Plus, RotateCcw, Square } from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import { LandStateChip } from './tasks/LandStateChip';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  type ColumnId,
  type PriorityLevel,
  type WorkerActorId,
} from '@dispatch/contracts';
import { countWords } from '@dispatch/contracts';
import { describeCardStatus, planSteps } from '../lib/landState';
import type { StoredTask } from '../lib/store';

interface KanbanBoardProps {
  tasks: StoredTask[];
  /** Every task, unfiltered: plans count all their steps whatever the filters show. */
  allTasks: StoredTask[];
  /** Project names by id, to label cards when several projects share the board; null to hide. */
  projectNames: Record<string, string> | null;
  defaultProjectId: string | null;
  totalTaskCount: number;
  activeWorkerTaskIds: Record<string, WorkerActorId>;
  pendingApprovalTaskIds?: Set<string>;
  liveStreams: Record<string, string>;
  hasActiveFilters: boolean;
  loading: boolean;
  hasSeeded: boolean;
  seeding: boolean;
  onSelectTask: (task: StoredTask) => void;
  onMoveTask: (taskId: string, targetColumn: ColumnId) => void;
  onOpenNewTask: () => void;
  onLoadSampleBoard: () => void;
  onClearFilters: () => void;
  onAskChiefToTriage: () => void;
  onAskChiefToSteer: (task: StoredTask) => void;
  onStopWorker?: (taskId: string) => void;
  onResumeWorker?: (task: StoredTask) => void;
  /** Deletes every card in Done. */
  onClearDone?: () => Promise<void>;
}

const PRIORITY_TEXT_CLASS: Record<PriorityLevel, string> = {
  high: 'text-[#B91C1C] font-medium',
  medium: 'text-[#B45309]',
  low: 'text-[#64748B]',
};

const PRIORITY_LABEL: Record<PriorityLevel, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

const EMPTY_LANE_COPY: Record<ColumnId, string> = {
  backlog: 'Drop work items here for Elena to triage.',
  assigned: 'Elena places newly delegated cards here.',
  in_progress: 'Active agent work streams live in this lane.',
  in_review: 'Completed drafts wait here for Elena’s review.',
  done: 'Approved deliverables land here.',
};

export function KanbanBoard({
  tasks,
  totalTaskCount,
  activeWorkerTaskIds,
  pendingApprovalTaskIds,
  liveStreams,
  hasActiveFilters,
  loading,
  hasSeeded,
  seeding,
  onSelectTask,
  onMoveTask,
  onOpenNewTask,
  onLoadSampleBoard,
  onClearFilters,
  onAskChiefToTriage,
  onAskChiefToSteer,
  onStopWorker,
  onResumeWorker,
  onClearDone,
  allTasks,
  projectNames,
  defaultProjectId,
}: KanbanBoardProps) {
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [clearDone, setClearDone] = useState<'idle' | 'confirm' | 'busy'>('idle');
  const [dragOverColumn, setDragOverColumn] = useState<ColumnId | null>(null);
  const [activeMobileLane, setActiveMobileLane] = useState<ColumnId>('backlog');
  const [didPickInitialLane, setDidPickInitialLane] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Automatically pick the first non-empty lane on initial load for mobile users.
  useEffect(() => {
    if (didPickInitialLane || loading || tasks.length === 0) return;
    const firstNonEmpty = COLUMN_ORDER.find((col) => tasks.some((t) => t.column === col));
    if (firstNonEmpty) setActiveMobileLane(firstNonEmpty);
    setDidPickInitialLane(true);
  }, [didPickInitialLane, loading, tasks]);

  if (loading) {
    return (
      <div className="flex-1 overflow-x-auto p-4 sm:p-5 kanban-scroll">
        <div className="flex flex-col md:flex-row gap-4 items-stretch md:items-start">
          {COLUMN_ORDER.map((col, idx) => (
            <div
              key={col}
              className={`space-y-3 w-full md:w-[276px] lg:w-[250px] xl:flex-1 xl:min-w-[180px] shrink-0 xl:shrink ${
                idx > 0 ? 'hidden md:block' : ''
              }`}
            >
              <div className="h-5 w-24 bg-[#E5E7EB] rounded animate-pulse" />
              <div className="h-28 bg-white border border-[#E2E5E9] rounded-xl animate-pulse" />
              <div className="h-24 bg-white border border-[#E2E5E9] rounded-xl animate-pulse opacity-60" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (totalTaskCount === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-lg w-full bg-white border border-[#E2E5E9] rounded-xl p-6 sm:p-8 text-center">
          <div className="flex items-center justify-center -space-x-2 mb-5">
            <ActorAvatar actorId="sora" size="md" />
            <ActorAvatar actorId="marcus" size="md" />
            <ActorAvatar actorId="elena" size="lg" />
            <ActorAvatar actorId="devon" size="md" />
            <ActorAvatar actorId="nadia" size="md" />
          </div>
          <h2 className="text-xl font-semibold text-[#111318] tracking-tight">
            Your agent team is ready for work
          </h2>
          <p className="mt-2 text-sm text-[#4B5563] leading-relaxed">
            Add cards to Backlog and brief Elena, your Chief of Staff. She assigns each task to
            Sora, Marcus, Devon, or Nadia, tracks live execution, and reviews every deliverable.
          </p>
          <div className="mt-6 flex items-center justify-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={onOpenNewTask}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add backlog task
            </button>
            {!hasSeeded && (
              <button
                type="button"
                disabled={seeding}
                onClick={onLoadSampleBoard}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-[#111318] bg-[#F3F4F6] hover:bg-[#E5E7EB] border border-[#E2E5E9] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                {seeding ? 'Loading sample board…' : 'Load sample board'}
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (tasks.length === 0 && hasActiveFilters) {
    return (
      <div className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="text-center max-w-sm w-full bg-white border border-[#E2E5E9] rounded-xl px-6 sm:px-8 py-6 sm:py-7">
          <p className="text-[14.5px] font-semibold text-[#111318]">
            No matching cards on the board
          </p>
          <p className="mt-1.5 text-[13px] text-[#64748B] leading-relaxed">
            Your active search or filter hid all {totalTaskCount}{' '}
            {totalTaskCount === 1 ? 'card' : 'cards'}. Reset filters to see the full workflow.
          </p>
          <button
            type="button"
            onClick={onClearFilters}
            className="mt-4 px-4 py-2 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg transition-colors cursor-pointer"
          >
            Reset filters
          </button>
        </div>
      </div>
    );
  }

  const hasBacklogUnassigned = tasks.some((t) => t.column === 'backlog');
  const activeEntries = Object.entries(activeWorkerTaskIds)
    .map(([taskId, actorId]) => ({
      task: tasks.find((t) => t.id === taskId),
      actorId,
    }))
    .filter((item): item is { task: StoredTask; actorId: WorkerActorId } => Boolean(item.task));

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, taskId: string) => {
    e.dataTransfer.setData('text/plain', taskId);
    e.dataTransfer.effectAllowed = 'move';
    setDraggingTaskId(taskId);
  };

  const handleDragEnd = () => {
    setDraggingTaskId(null);
    setDragOverColumn(null);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, columnId: ColumnId) => {
    if (!draggingTaskId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverColumn !== columnId) {
      setDragOverColumn(columnId);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>, targetColumn: ColumnId) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData('text/plain') || draggingTaskId;
    setDraggingTaskId(null);
    setDragOverColumn(null);
    if (!taskId) return;
    const found = tasks.find((t) => t.id === taskId);
    if (found && found.column !== targetColumn) {
      onMoveTask(taskId, targetColumn);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Mobile single-lane stage switcher (< md) */}
      <div
        role="tablist"
        aria-label="Board stages"
        className="md:hidden px-4 bg-white border-b border-[#E2E5E9] flex items-center gap-4 overflow-x-auto no-scrollbar shrink-0"
      >
        {COLUMN_ORDER.map((colId, idx) => {
          const count = tasks.filter((t) => t.column === colId).length;
          const active = activeMobileLane === colId;
          return (
            <button
              key={colId}
              id={`board-tab-${colId}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`board-panel-${colId}`}
              tabIndex={active ? 0 : -1}
              onClick={() => setActiveMobileLane(colId)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  const next = COLUMN_ORDER[(idx + 1) % COLUMN_ORDER.length];
                  setActiveMobileLane(next);
                  document.getElementById(`board-tab-${next}`)?.focus();
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const prev = COLUMN_ORDER[(idx - 1 + COLUMN_ORDER.length) % COLUMN_ORDER.length];
                  setActiveMobileLane(prev);
                  document.getElementById(`board-tab-${prev}`)?.focus();
                }
              }}
              className={`min-h-[44px] flex items-center gap-1.5 border-b-2 text-[13px] whitespace-nowrap shrink-0 tabular-nums transition-colors cursor-pointer ${
                active
                  ? 'border-[#1D4ED8] text-[#111318] font-semibold'
                  : 'border-transparent text-[#64748B] font-medium hover:text-[#111318]'
              }`}
            >
              <span>{COLUMN_LABELS[colId]}</span>
              <span className={`font-mono text-[11.5px] ${active ? 'text-[#1D4ED8]' : 'text-[#64748B]'}`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-auto p-4 sm:p-5 scroll-px-4 sm:scroll-px-5 kanban-scroll md:snap-x md:snap-mandatory">
        <div className="flex flex-col md:flex-row gap-4 items-stretch md:items-start min-h-full">
          {COLUMN_ORDER.map((columnId) => {
            const laneTasks = tasks
              .filter((t) => t.column === columnId)
              // Cards that need a person come first in their lane.
              .sort(
                (a, b) =>
                  Number(b.landState === 'needs_person') - Number(a.landState === 'needs_person') || a.order - b.order,
              );
            const isDropTarget = dragOverColumn === columnId && draggingTaskId !== null;
            const highCount = laneTasks.filter((t) => t.priority === 'high').length;
            const isMobileVisible = activeMobileLane === columnId;

            return (
              <div
                key={columnId}
                id={`board-panel-${columnId}`}
                role={isDesktop ? 'region' : 'tabpanel'}
                aria-label={isDesktop ? `${COLUMN_LABELS[columnId]} lane` : undefined}
                aria-labelledby={isDesktop ? undefined : `board-tab-${columnId}`}
                onDragOver={(e) => handleDragOver(e, columnId)}
                onDragLeave={(e) => {
                  if (
                    dragOverColumn === columnId &&
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setDragOverColumn(null);
                  }
                }}
                onDrop={(e) => handleDrop(e, columnId)}
                className={`${
                  isMobileVisible ? 'flex' : 'hidden md:flex'
                } w-full md:w-[276px] lg:w-[250px] xl:flex-1 xl:min-w-[180px] shrink-0 xl:shrink flex-col md:snap-start rounded-xl transition-colors ${
                  isDropTarget ? 'bg-[#F0F6FF] ring-1 ring-dashed ring-[#93C5FD] p-1.5 -m-1.5' : ''
                }`}
              >
                <div className="flex items-center justify-between px-1 pb-2.5 mb-2.5 border-b border-[#E2E5E9]">
                  <div className="flex items-baseline gap-1.5 min-w-0">
                    <h2 className="text-[13px] font-semibold text-[#111318] tracking-tight whitespace-nowrap">
                      {COLUMN_LABELS[columnId]}
                    </h2>
                    <span className="font-mono text-[12px] text-[#64748B] tabular-nums">
                      {laneTasks.length}
                    </span>
                    {highCount > 0 && columnId !== 'done' && (
                      <span className="text-[11px] text-[#B91C1C] tabular-nums whitespace-nowrap">
                        · {highCount} high
                      </span>
                    )}
                  </div>
                  {columnId === 'backlog' && (
                    <button
                      type="button"
                      onClick={onOpenNewTask}
                      aria-label="Add task to backlog"
                      title="Add task to backlog (N)"
                      className="p-2 md:p-1 -my-2 md:-my-1 -mr-1 md:mr-0 text-[#64748B] hover:text-[#1D4ED8] hover:bg-[#EFF6FF] rounded transition-colors cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  )}
                  {/* Clearing deletes every done card, so it is offered only while all of them show. */}
                  {columnId === 'done' && onClearDone && laneTasks.length > 0 && !hasActiveFilters && (
                    clearDone === 'idle' ? (
                      <button
                        type="button"
                        onClick={() => setClearDone('confirm')}
                        title="Remove every card in Done from the board"
                        className="px-2 py-1 -my-1 -mr-1 text-[12px] font-medium text-[#64748B] hover:text-[#111318] hover:bg-[#EAEDF1] rounded transition-colors cursor-pointer"
                      >
                        Clear
                      </button>
                    ) : (
                      <span className="flex items-center gap-1 -my-1 -mr-1 text-[12px]">
                        <button
                          type="button"
                          disabled={clearDone === 'busy'}
                          onClick={() => {
                            setClearDone('busy');
                            void onClearDone().finally(() => setClearDone('idle'));
                          }}
                          className="px-2 py-1 font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded disabled:opacity-60 cursor-pointer whitespace-nowrap"
                        >
                          {clearDone === 'busy' ? 'Clearing…' : `Clear ${laneTasks.length}`}
                        </button>
                        <button
                          type="button"
                          disabled={clearDone === 'busy'}
                          onClick={() => setClearDone('idle')}
                          className="px-1.5 py-1 text-[#64748B] hover:text-[#111318] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </span>
                    )
                  )}
                </div>

                <div className="flex flex-col gap-2.5 min-h-[160px]">
                  <AnimatePresence initial={false} mode="popLayout">
                    {laneTasks.map((task) => {
                      const isRunning = Boolean(activeWorkerTaskIds[task.id]);
                      const isDragging = draggingTaskId === task.id;
                      const assigneeMeta =
                        task.assigneeId !== 'none' ? ACTOR_ROSTER[task.assigneeId] : null;
                      const liveCaption = isRunning
                        ? liveStreams[task.id] || task.liveStatus || 'Executing turn…'
                        : task.liveStatus;
                      const wordCount = task.deliverable ? countWords(task.deliverable) : 0;

                      const isInterrupted =
                        columnId === 'in_progress' && !isRunning && task.assigneeId !== 'none';
                      const needsApproval = Boolean(pendingApprovalTaskIds?.has(task.id));
                      const landStatus = describeCardStatus(task, allTasks, isRunning);
                      const plan = task.parentTaskId ? allTasks.find((t) => t.id === task.parentTaskId) : undefined;
                      // A step shares its plan's project, which the plan card already shows.
                      const projectName = plan ? null : (projectNames?.[task.projectId ?? defaultProjectId ?? ''] ?? null);
                      const stepOwners = [
                        ...new Set(planSteps(task, allTasks).flatMap((s) => (s.assigneeId === 'none' ? [] : [s.assigneeId]))),
                      ];

                      return (
                        <motion.div
                          key={task.id}
                          layout
                          layoutId={`card-${task.id}`}
                          initial={{ opacity: 0, y: 10, scale: 0.98 }}
                          animate={{ opacity: isDragging ? 0.55 : 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.96 }}
                          transition={{ type: 'spring', stiffness: 360, damping: 32 }}
                          draggable={!isRunning}
                          onDragStart={(e) =>
                            handleDragStart(e as unknown as React.DragEvent<HTMLDivElement>, task.id)
                          }
                          onDragEnd={handleDragEnd}
                        >
                          <div
                            className={`bg-white border rounded-xl transition-colors group ${
                              needsApproval
                                ? 'border-[#D97706]'
                                : isRunning
                                  ? 'border-[#93C5FD]'
                                  : isInterrupted
                                    ? 'border-[#FCD34D]'
                                    : 'border-[#E2E5E9] hover:border-[#CBD5E1]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => onSelectTask(task)}
                              onKeyDown={(e) => {
                                if (isRunning || !e.altKey) return;
                                const idx = COLUMN_ORDER.indexOf(task.column);
                                if (e.key === 'ArrowRight' && idx < COLUMN_ORDER.length - 1) {
                                  e.preventDefault();
                                  onMoveTask(task.id, COLUMN_ORDER[idx + 1]);
                                } else if (e.key === 'ArrowLeft' && idx > 0) {
                                  e.preventDefault();
                                  onMoveTask(task.id, COLUMN_ORDER[idx - 1]);
                                }
                              }}
                              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                              className="w-full text-left p-3.5 cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                            >
                              {/* Quiet unboxed metadata line */}
                              <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748B] tabular-nums">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-mono font-medium text-[#475569] whitespace-nowrap">
                                    {task.code}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span className={PRIORITY_TEXT_CLASS[task.priority]}>
                                    {PRIORITY_LABEL[task.priority]}
                                  </span>
                                  {task.revisionCount > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>Rev {task.revisionCount}</span>
                                    </>
                                  )}
                                  {projectName && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="truncate" title={`Project: ${projectName}`}>{projectName}</span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <h3 className="mt-1.5 text-[13.5px] font-semibold text-[#111318] leading-snug group-hover:text-[#1D4ED8] transition-colors line-clamp-2">
                                {task.title}
                              </h3>

                              {task.description && (
                                <p className="mt-1 text-[12px] text-[#64748B] leading-relaxed line-clamp-2">
                                  {task.description}
                                </p>
                              )}

                              {landStatus && (
                                <div className="mt-2.5 flex">
                                  <LandStateChip status={landStatus} className="max-w-full" />
                                </div>
                              )}

                              {/* Live execution status */}
                              {(needsApproval || isRunning || (liveCaption && columnId !== 'backlog' && !landStatus)) && (
                                <p
                                  className={`${landStatus ? 'mt-1.5' : 'mt-2.5'} text-[11.5px] leading-snug line-clamp-2 ${
                                    needsApproval
                                      ? 'font-medium text-[#D97706]'
                                      : isRunning
                                        ? 'font-mono font-medium text-[#1D4ED8]'
                                        : 'text-[#475569]'
                                  }`}
                                >
                                  {needsApproval
                                    ? 'Approval required · Open card to review action'
                                    : liveCaption}
                                </p>
                              )}

                              {/* Assigned actor row */}
                              <div className="mt-3 pt-2.5 border-t border-[#F1F5F9] flex items-center justify-between gap-2">
                                {assigneeMeta ? (
                                  <div className="flex items-center gap-2 min-w-0">
                                    <ActorAvatar
                                      actorId={assigneeMeta.id}
                                      size="xs"
                                      active={isRunning}
                                    />
                                    <span className="text-[12px] font-medium text-[#334155] truncate">
                                      {assigneeMeta.name}
                                    </span>
                                  </div>
                                ) : stepOwners.length > 0 ? (
                                  <div className="flex items-center gap-2 min-w-0">
                                    <div className="flex items-center -space-x-1.5">
                                      {stepOwners.map((actorId) => (
                                        <ActorAvatar
                                          key={actorId}
                                          actorId={actorId}
                                          size="xs"
                                          active={Object.entries(activeWorkerTaskIds).some(
                                            ([id, worker]) => worker === actorId && allTasks.find((t) => t.id === id)?.parentTaskId === task.id,
                                          )}
                                          className="rounded-full ring-2 ring-white"
                                        />
                                      ))}
                                    </div>
                                    {/* More than two names do not fit; each avatar names its owner on hover. */}
                                    {stepOwners.length <= 2 && (
                                      <span className="text-[12px] font-medium text-[#334155] truncate">
                                        {stepOwners.map((id) => ACTOR_ROSTER[id].name).join(' and ')}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-[11.5px] text-[#94A3B8]">Unassigned</span>
                                )}

                                {plan ? (
                                  <span
                                    className="text-[11px] text-[#64748B] whitespace-nowrap"
                                    title={`Step of ${plan.code} ${plan.title}`}
                                  >
                                    Step of <span className="font-mono">{plan.code}</span>
                                  </span>
                                ) : task.deliverable && columnId !== 'done' && (
                                  <span className="text-[11px] text-[#475569] font-medium whitespace-nowrap tabular-nums">
                                    {wordCount > 0 ? `${wordCount}w summary` : 'Summary ready'}
                                  </span>
                                )}
                              </div>
                            </button>

                            {isInterrupted && onResumeWorker && (
                              <div className="px-3.5 pb-3 -mt-1 flex items-center justify-between gap-2">
                                <span className="text-[11px] text-[#B45309]">Not running</span>
                                <button
                                  type="button"
                                  onClick={() => onResumeWorker(task)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-md transition-colors cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  Restart
                                </button>
                              </div>
                            )}
                          </div>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>

                  {laneTasks.length === 0 && (
                    <div
                      className={`rounded-xl border border-dashed px-3 py-5 text-center transition-colors ${
                        isDropTarget
                          ? 'border-[#60A5FA] bg-[#EFF6FF]/60'
                          : 'border-[#D5DAE0]'
                      }`}
                    >
                      <p className="text-[12px] text-[#64748B] leading-relaxed">
                        {isDropTarget ? `Drop to move to ${COLUMN_LABELS[columnId]}` : EMPTY_LANE_COPY[columnId]}
                      </p>
                      {columnId === 'assigned' && hasBacklogUnassigned && !isDropTarget && (
                        <button
                          type="button"
                          onClick={onAskChiefToTriage}
                          className="mt-2.5 text-[12px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                        >
                          Ask Elena to triage
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live In-Flight Execution Bar — shown ONLY while a worker agent is running */}
      {activeEntries.length > 0 && (
        <div
          aria-live="polite"
          className="px-4 sm:px-5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] bg-white border-t border-[#DBEAFE] flex items-center gap-3 sm:gap-4 overflow-x-auto no-scrollbar kanban-scroll shrink-0"
        >
          <span className="text-[11.5px] font-semibold text-[#1D4ED8] whitespace-nowrap shrink-0 tabular-nums">
            Live ({activeEntries.length})
          </span>
          <div className="flex items-center gap-3 min-w-0">
            {activeEntries.map(({ task, actorId }) => {
              const meta = ACTOR_ROSTER[actorId];
              const caption = liveStreams[task.id] || task.liveStatus || 'Running…';
              return (
                <div
                  key={task.id}
                  className="flex items-center gap-2.5 pr-3 border-r border-[#E2E5E9] last:border-r-0 shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => onSelectTask(task)}
                    className="flex items-center gap-2 text-left hover:text-[#1D4ED8] transition-colors cursor-pointer"
                  >
                    <ActorAvatar actorId={actorId} size="xs" active />
                    <span className="font-mono text-[11.5px] font-medium text-[#111318] whitespace-nowrap">
                      {task.code}
                    </span>
                    <span className="text-[12px] text-[#475569] truncate max-w-[240px]">
                      {meta.name}: {caption}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onAskChiefToSteer(task)}
                    className="text-[11.5px] font-medium text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Steer
                  </button>
                  {onStopWorker && (
                    <button
                      type="button"
                      onClick={() => onStopWorker(task.id)}
                      aria-label={`Stop ${meta.name} on ${task.code}`}
                      title={`Stop ${meta.name}`}
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#B91C1C] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Square className="w-2.5 h-2.5 fill-current" />
                      <span>Stop</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
