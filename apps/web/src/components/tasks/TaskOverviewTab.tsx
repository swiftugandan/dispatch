import { useState, type FormEvent } from 'react';
import { MessageSquare, Pencil, RotateCcw, Square } from 'lucide-react';
import { ActorAvatar } from '../ActorAvatar';
import { Select, type SelectOption } from '../Select';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  VALIDATION_LIMITS,
  type ColumnId,
  type PriorityLevel,
  type WorkerActorId,
} from '@dispatch/contracts';
import type { StoredTask } from '../../lib/store';

const STAGE_OPTIONS: SelectOption<ColumnId>[] = COLUMN_ORDER.map((id) => ({
  value: id,
  label: COLUMN_LABELS[id],
}));

interface TaskOverviewTabProps {
  task: StoredTask;
  /** A plan has no owner of its own: its steps do, and the plan panel shows Elena's approach. */
  isPlan: boolean;
  isRunning: boolean;
  liveStreamText: string;
  activeWorkerId?: WorkerActorId;
  wordCount: number;
  suggestedChiefPrompt: string;
  actionLabel: string;
  onAskElena: (prompt: string) => void;
  onCloseDrawer: () => void;
  onMoveTask: (taskId: string, targetColumn: ColumnId) => Promise<void>;
  onUpdateDetails: (
    taskId: string,
    updates: { title: string; description: string; priority: PriorityLevel },
  ) => Promise<void>;
  onStopWorker?: (taskId: string) => void;
  onResumeWorker?: (task: StoredTask) => void;
  onOpenDeliverableTab: () => void;
}

export function TaskOverviewTab({
  task,
  isPlan,
  isRunning,
  liveStreamText,
  activeWorkerId,
  wordCount,
  suggestedChiefPrompt,
  actionLabel,
  onAskElena,
  onCloseDrawer,
  onMoveTask,
  onUpdateDetails,
  onStopWorker,
  onResumeWorker,
  onOpenDeliverableTab,
}: TaskOverviewTabProps) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState<PriorityLevel>('medium');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const assigneeMeta = task.assigneeId !== 'none' ? ACTOR_ROSTER[task.assigneeId] : null;
  const actorRunning = activeWorkerId ? ACTOR_ROSTER[activeWorkerId] : null;

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = editTitle.trim();
    if (!trimmed) {
      setEditError('Title cannot be empty.');
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      await onUpdateDetails(task.id, {
        title: trimmed,
        description: editDescription.trim(),
        priority: editPriority,
      });
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update card.');
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#F1F5F9]">
        <div className="flex items-center gap-3 min-w-0">
          {assigneeMeta ? (
            <>
              <ActorAvatar actorId={assigneeMeta.id} size="sm" active={isRunning} />
              <div className="min-w-0">
                <div className="text-[13.5px] font-semibold text-[#111318]">
                  {assigneeMeta.name}
                  <span className="font-normal text-[#64748B]"> · {assigneeMeta.role}</span>
                </div>
                <p className="text-[12px] text-[#64748B] truncate">
                  {isRunning
                    ? `${actorRunning?.name ?? assigneeMeta.name} is actively executing`
                    : task.liveStatus || 'Assigned'}
                </p>
              </div>
            </>
          ) : isPlan ? (
            <p className="text-[13px] text-[#64748B]">Elena coordinates this plan; each step has its own owner.</p>
          ) : (
            <p className="text-[13px] text-[#64748B]">
              Unassigned — route this card through Elena to start work.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {task.column === 'in_progress' &&
            !isRunning &&
            task.assigneeId !== 'none' &&
            onResumeWorker && (
              <button
                type="button"
                onClick={() => onResumeWorker(task)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-0 px-3.5 sm:px-3 py-1.5 text-[13px] sm:text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Restart
              </button>
            )}
          <button
            type="button"
            onClick={() => {
              onAskElena(suggestedChiefPrompt);
              onCloseDrawer();
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-0 px-3.5 sm:px-3 py-1.5 text-[13px] sm:text-[12.5px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            {actionLabel}
          </button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 pb-4 border-b border-[#F1F5F9]">
        <div className="min-w-0 flex-1">
          <label
            htmlFor="inspector-stage-select"
            className="text-[12.5px] font-semibold text-[#334155]"
          >
            Stage
          </label>
          <p className="text-[12px] text-[#64748B]">Move this card across board lanes</p>
        </div>
        <div className="w-full sm:w-[180px] shrink-0">
          <Select
            id="inspector-stage-select"
            value={task.column}
            options={STAGE_OPTIONS}
            onChange={(nextCol) => {
              if (nextCol !== task.column) {
                void onMoveTask(task.id, nextCol);
              }
            }}
          />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-[12.5px] font-semibold text-[#334155]">Brief</h3>
          {!editing && (
            <button
              type="button"
              onClick={() => {
                setEditTitle(task.title);
                setEditDescription(task.description);
                setEditPriority(task.priority);
                setEditError(null);
                setEditing(true);
              }}
              className="inline-flex items-center gap-1 text-[12px] text-[#64748B] hover:text-[#1D4ED8] cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
              Edit details
            </button>
          )}
        </div>

        {editing ? (
          <form
            onSubmit={handleSaveEdit}
            className="space-y-3 bg-[#F9FAFB] border border-[#E2E5E9] rounded-xl p-4"
          >
            <div>
              <label
                htmlFor="edit-card-title"
                className="block text-[11.5px] font-medium text-[#475569] mb-1"
              >
                Title
              </label>
              <input
                id="edit-card-title"
                maxLength={VALIDATION_LIMITS.titleMax}
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full min-h-[42px] sm:min-h-0 px-3 py-1.5 text-[16px] sm:text-[13.5px] bg-white border border-[#D5DAE0] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label
                htmlFor="edit-card-desc"
                className="block text-[11.5px] font-medium text-[#475569] mb-1"
              >
                Description
              </label>
              <textarea
                id="edit-card-desc"
                rows={4}
                maxLength={VALIDATION_LIMITS.descriptionMax}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                className="w-full px-3 py-1.5 text-[16px] sm:text-[13px] bg-white border border-[#D5DAE0] rounded-lg focus:outline-none focus:border-[#1D4ED8] resize-y leading-relaxed"
              />
            </div>
            <div>
              <span className="block text-[11.5px] font-medium text-[#475569] mb-1">Priority</span>
              <div className="flex items-center gap-1 p-0.5 bg-[#EAEDF1] rounded-lg max-w-xs">
                {(['low', 'medium', 'high'] as PriorityLevel[]).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setEditPriority(level)}
                    className={`flex-1 py-1 text-[12px] font-medium rounded-md capitalize cursor-pointer ${
                      editPriority === level
                        ? 'bg-white text-[#111318] shadow-xs'
                        : 'text-[#64748B] hover:text-[#111318]'
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>
            {editError && <p className="text-[12px] text-[#B91C1C]">{editError}</p>}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="px-3 py-1.5 text-[12.5px] text-[#64748B] hover:text-[#111318] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-3.5 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {savingEdit ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        ) : (
          <p className="text-[13.5px] text-[#2B303A] leading-relaxed whitespace-pre-wrap">
            {task.description || 'No description provided.'}
          </p>
        )}
      </div>

      {task.chiefNotes && !isPlan && (
        <div className="bg-[#F8FAFF] border border-[#DBEAFE] rounded-xl p-4">
          <div className="flex items-center gap-2 mb-1.5">
            <ActorAvatar actorId="elena" size="xs" />
            <h3 className="text-[12.5px] font-semibold text-[#1E3A8A]">Elena’s notes</h3>
          </div>
          <p className="text-[13px] text-[#1E293B] leading-relaxed whitespace-pre-wrap">
            {task.chiefNotes}
          </p>
        </div>
      )}

      {isRunning && (
        <div className="bg-[#F9FAFB] border border-[#93C5FD] rounded-xl p-4">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <h3 className="text-[12.5px] font-semibold text-[#1D4ED8]">
              Live output from {actorRunning?.name ?? 'agent'}
            </h3>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  onAskElena(`Please steer ${task.code} (${task.title}): `);
                  onCloseDrawer();
                }}
                className="text-[11.5px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
              >
                Steer via Elena
              </button>
              {onStopWorker && (
                <button
                  type="button"
                  onClick={() => onStopWorker(task.id)}
                  className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#B91C1C] hover:underline cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  Stop run
                </button>
              )}
            </div>
          </div>
          <p className="text-[12.5px] text-[#2B303A] leading-relaxed whitespace-pre-wrap font-mono">
            {liveStreamText || 'Starting…'}
          </p>
        </div>
      )}

      {!isRunning && task.column === 'in_progress' && (
        <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12.5px] text-[#92400E] leading-snug">
            Nobody is working on this card right now. Its saved progress is kept: restart it, or
            move it back to Assigned.
          </p>
          <button
            type="button"
            onClick={() => void onMoveTask(task.id, 'assigned')}
            className="px-3 py-1.5 text-[12px] font-medium text-[#92400E] bg-white border border-[#FCD34D] hover:bg-[#FEF3C7] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            Move to Assigned
          </button>
        </div>
      )}

      {task.deliverable && (
        <button
          type="button"
          onClick={onOpenDeliverableTab}
          className="w-full text-left bg-[#F9FAFB] hover:bg-[#F3F4F6] border border-[#E2E5E9] rounded-xl p-3.5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-semibold text-[#111318]">Deliverable ready</span>
            <span className="text-[#1D4ED8] font-medium tabular-nums">
              Read {wordCount} words →
            </span>
          </div>
          <p className="mt-1 text-[12.5px] text-[#64748B] line-clamp-2">
            {deliverablePreview(task.deliverable)}
          </p>
        </button>
      )}
    </div>
  );
}

/** The deliverable's opening as plain prose: headings dropped, list markers and emphasis removed. */
function deliverablePreview(markdown: string): string {
  return markdown
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ''))
    .join(' ')
    .replace(/[*_`>[\]]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}
