import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Plus } from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  type PriorityLevel,
  type WorkerActorId,
} from '@dispatch/contracts';
import { formatRelativeTime } from '@dispatch/contracts';
import type { StoredTask } from '../lib/store';

interface TaskListViewProps {
  tasks: StoredTask[];
  activeWorkerTaskIds: Record<string, WorkerActorId>;
  liveCaptions: Record<string, string>;
  hasActiveFilters: boolean;
  onSelectTask: (task: StoredTask) => void;
  onOpenNewTask: () => void;
  onClearFilters: () => void;
}

type SortKey = 'code' | 'title' | 'column' | 'priority' | 'assignee';

const PRIORITY_RANK: Record<PriorityLevel, number> = { high: 3, medium: 2, low: 1 };
const PRIORITY_TEXT: Record<PriorityLevel, string> = {
  high: 'text-[#B91C1C]',
  medium: 'text-[#B45309]',
  low: 'text-[#64748B]',
};

function formatShortTime(ts: StoredTask['updatedAt']): string {
  if (!ts) return '—';
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return '—';
  return formatRelativeTime(ms);
}

export function TaskListView({
  tasks,
  activeWorkerTaskIds,
  liveCaptions,
  hasActiveFilters,
  onSelectTask,
  onOpenNewTask,
  onClearFilters,
}: TaskListViewProps) {
  const [sortKey, setSortKey] = useState<SortKey>('column');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'priority' ? 'desc' : 'asc');
    }
  };

  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...tasks].sort((a, b) => {
      switch (sortKey) {
        case 'code':
          return a.code.localeCompare(b.code) * dir;
        case 'title':
          return a.title.localeCompare(b.title) * dir;
        case 'column': {
          const diff = COLUMN_ORDER.indexOf(a.column) - COLUMN_ORDER.indexOf(b.column);
          return diff !== 0 ? diff * dir : a.order - b.order;
        }
        case 'priority':
          return (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) * dir;
        case 'assignee': {
          const nameA = a.assigneeId === 'none' ? 'zzz' : ACTOR_ROSTER[a.assigneeId].name;
          const nameB = b.assigneeId === 'none' ? 'zzz' : ACTOR_ROSTER[b.assigneeId].name;
          return nameA.localeCompare(nameB) * dir;
        }
      }
    });
  }, [tasks, sortKey, sortDir]);

  if (tasks.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="text-center max-w-sm">
          <p className="text-[14px] font-medium text-[#111318]">
            {hasActiveFilters ? 'No cards match your current filters' : 'No cards yet'}
          </p>
          <p className="mt-1 text-[13px] text-[#64748B]">
            {hasActiveFilters
              ? 'Try clearing search or priority filters to view the full board.'
              : 'Add a work item to Backlog and Elena will coordinate the team.'}
          </p>
          <div className="mt-4">
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={onClearFilters}
                className="px-3.5 py-2 text-[13px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg cursor-pointer"
              >
                Reset filters
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenNewTask}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add backlog task
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const SortHeader = ({ label, id, className = '' }: { label: string; id: SortKey; className?: string }) => (
    <th className={`text-left font-medium text-[12px] text-[#64748B] px-3 py-2.5 select-none ${className}`}>
      <button
        type="button"
        onClick={() => toggleSort(id)}
        className="inline-flex items-center gap-1 hover:text-[#111318] transition-colors cursor-pointer"
      >
        <span>{label}</span>
        {sortKey === id && (sortDir === 'asc' ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />)}
      </button>
    </th>
  );

  return (
    <div className="flex-1 overflow-auto p-4 sm:p-5 kanban-scroll pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      {/* Mobile touch-friendly stacked rows (< md) */}
      <div className="md:hidden bg-white border border-[#E2E5E9] rounded-xl divide-y divide-[#F1F5F9] overflow-hidden">
        {sorted.map((task) => {
          const isRunning = Boolean(activeWorkerTaskIds[task.id]);
          const meta = task.assigneeId !== 'none' ? ACTOR_ROSTER[task.assigneeId] : null;
          const statusText = isRunning
            ? liveCaptions[task.id] || 'Executing…'
            : task.deliverable
              ? 'Draft ready'
              : task.liveStatus || '';

          return (
            <button
              key={task.id}
              type="button"
              onClick={() => onSelectTask(task)}
              className="w-full text-left px-4 py-3.5 min-h-[68px] flex items-center justify-between gap-3 active:bg-[#F8FAFC] hover:bg-[#F8FAFC] transition-colors cursor-pointer"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[11.5px] text-[#64748B] tabular-nums">
                  <span className="font-mono font-medium text-[#475569]">{task.code}</span>
                  <span aria-hidden="true">·</span>
                  <span>{COLUMN_LABELS[task.column]}</span>
                  <span aria-hidden="true">·</span>
                  <span className={`capitalize font-medium ${PRIORITY_TEXT[task.priority]}`}>
                    {task.priority}
                  </span>
                </div>
                <div className="mt-1 text-[14px] font-semibold text-[#111318] leading-snug line-clamp-2">
                  {task.title}
                </div>
                <div className="mt-2 flex items-center gap-2 text-[12px] min-w-0">
                  {meta ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <ActorAvatar actorId={meta.id} size="xs" active={isRunning} />
                      <span className="font-medium text-[#334155]">{meta.name}</span>
                    </div>
                  ) : (
                    <span className="text-[#64748B] shrink-0">Unassigned</span>
                  )}
                  {statusText && (
                    <>
                      <span aria-hidden="true" className="text-[#CBD5E1] shrink-0">·</span>
                      <span
                        className={`truncate ${
                          isRunning
                            ? 'text-[#1D4ED8] font-medium'
                            : task.deliverable
                              ? 'text-[#15803D]'
                              : 'text-[#64748B]'
                        }`}
                      >
                        {statusText}
                      </span>
                    </>
                  )}
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
            </button>
          );
        })}
      </div>

      {/* Tablet & Desktop sortable table (md+) */}
      <div className="hidden md:block bg-white border border-[#E2E5E9] rounded-xl overflow-hidden">
        <table className="w-full border-collapse">
          <thead className="bg-[#F9FAFB] border-b border-[#E5E7EB]">
            <tr>
              <SortHeader label="ID" id="code" className="w-20" />
              <SortHeader label="Task" id="title" />
              <SortHeader label="Stage" id="column" className="w-32" />
              <SortHeader label="Priority" id="priority" className="w-24" />
              <SortHeader label="Agent" id="assignee" className="w-36" />
              <th className="hidden lg:table-cell text-left font-medium text-[12px] text-[#64748B] px-3 py-2.5 w-48">
                Status
              </th>
              <th className="hidden lg:table-cell text-right font-medium text-[12px] text-[#64748B] px-4 py-2.5 w-24">
                Updated
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F1F5F9]">
            {sorted.map((task) => {
              const isRunning = Boolean(activeWorkerTaskIds[task.id]);
              const meta = task.assigneeId !== 'none' ? ACTOR_ROSTER[task.assigneeId] : null;
              const statusText = isRunning
                ? liveCaptions[task.id] || 'Executing…'
                : task.deliverable
                  ? 'Draft ready'
                  : task.liveStatus || '—';

              return (
                <tr
                  key={task.id}
                  onClick={() => onSelectTask(task)}
                  className="hover:bg-[#F8FAFC] transition-colors cursor-pointer group h-12"
                >
                  <td className="px-3 py-2.5 font-mono text-[12px] text-[#475569] tabular-nums whitespace-nowrap">
                    {task.code}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="text-[13.5px] font-medium text-[#111318] group-hover:text-[#1D4ED8] transition-colors truncate max-w-md">
                      {task.title}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-[12.5px] text-[#334155] whitespace-nowrap">
                    {COLUMN_LABELS[task.column]}
                  </td>
                  <td className={`px-3 py-2.5 text-[12.5px] font-medium capitalize whitespace-nowrap ${PRIORITY_TEXT[task.priority]}`}>
                    {task.priority}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    {meta ? (
                      <div className="flex items-center gap-2">
                        <ActorAvatar actorId={meta.id} size="xs" active={isRunning} />
                        <span className="text-[12.5px] text-[#334155]">{meta.name}</span>
                      </div>
                    ) : (
                      <span className="text-[12px] text-[#64748B]">Unassigned</span>
                    )}
                  </td>
                  <td className={`hidden lg:table-cell px-3 py-2.5 text-[12px] truncate max-w-[200px] ${isRunning ? 'text-[#1D4ED8] font-medium' : task.deliverable ? 'text-[#15803D]' : 'text-[#64748B]'}`}>
                    {statusText}
                  </td>
                  <td className="hidden lg:table-cell px-4 py-2.5 text-right text-[12px] text-[#64748B] tabular-nums whitespace-nowrap">
                    {formatShortTime(task.updatedAt)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
