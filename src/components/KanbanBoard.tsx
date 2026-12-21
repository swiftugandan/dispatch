import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Plus } from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  type ColumnId,
  type PriorityLevel,
  type WorkerActorId,
} from '../shared/types';
import type { StoredTask } from '../lib/store';

interface KanbanBoardProps {
  tasks: StoredTask[];
  totalTaskCount: number;
  activeWorkerTaskIds: Record<string, WorkerActorId>;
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

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function KanbanBoard({
  tasks,
  totalTaskCount,
  activeWorkerTaskIds,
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
}: KanbanBoardProps) {
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<ColumnId | null>(null);

  if (loading) {
    return (
      <div className="flex-1 overflow-x-auto p-5 kanban-scroll">
        <div className="grid grid-cols-5 gap-4 min-w-[1060px]">
          {COLUMN_ORDER.map((col) => (
            <div key={col} className="space-y-3">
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
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="max-w-lg w-full bg-white border border-[#E2E5E9] rounded-xl p-8 text-center">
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
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="text-center max-w-sm bg-white border border-[#E2E5E9] rounded-xl px-8 py-7">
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
      <div className="flex-1 overflow-auto p-5 kanban-scroll">
        <div className="grid grid-cols-5 gap-4 min-w-[1040px] items-start h-full">
          {COLUMN_ORDER.map((columnId) => {
            const laneTasks = tasks
              .filter((t) => t.column === columnId)
              .sort((a, b) => a.order - b.order);
            const isDropTarget = dragOverColumn === columnId && draggingTaskId !== null;
            const highCount = laneTasks.filter((t) => t.priority === 'high').length;

            return (
              <div
                key={columnId}
                onDragOver={(e) => handleDragOver(e, columnId)}
                onDragLeave={() => {
                  if (dragOverColumn === columnId) setDragOverColumn(null);
                }}
                onDrop={(e) => handleDrop(e, columnId)}
                className={`flex flex-col min-w-0 rounded-xl transition-colors ${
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
                      className="p-1 text-[#64748B] hover:text-[#1D4ED8] hover:bg-[#EFF6FF] rounded transition-colors cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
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
                          <button
                            type="button"
                            onClick={() => onSelectTask(task)}
                            className={`w-full text-left bg-white border rounded-xl p-3.5 transition-colors group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
                              isRunning
                                ? 'border-[#93C5FD]'
                                : 'border-[#E2E5E9] hover:border-[#CBD5E1]'
                            }`}
                          >
                            {/* Quiet unboxed metadata line */}
                            <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748B] tabular-nums">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-mono font-medium text-[#475569]">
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

                            {/* Live execution status */}
                            {(isRunning || (liveCaption && columnId !== 'backlog')) && (
                              <p
                                className={`mt-2.5 text-[11.5px] leading-snug line-clamp-2 ${
                                  isRunning ? 'font-mono font-medium text-[#1D4ED8]' : 'text-[#475569]'
                                }`}
                              >
                                {liveCaption}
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
                              ) : (
                                <span className="text-[11.5px] text-[#94A3B8]">Unassigned</span>
                              )}

                              {task.deliverable && (
                                <span className="text-[11px] text-[#15803D] font-medium whitespace-nowrap tabular-nums">
                                  {columnId === 'done'
                                    ? 'Approved'
                                    : wordCount > 0
                                      ? `${wordCount}w draft`
                                      : 'Draft ready'}
                                </span>
                              )}
                            </div>
                          </button>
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
          className="px-5 py-2.5 bg-white border-t border-[#DBEAFE] flex items-center gap-4 overflow-x-auto kanban-scroll shrink-0"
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
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
