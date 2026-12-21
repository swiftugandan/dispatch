import { useState, type FormEvent } from 'react';
import { Check, ExternalLink, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import type { BoardTaskDTO, ProjectDTO } from '@dispatch/contracts';
import { describeLandState, LAND_TONE_CLASSES } from '../../lib/landState';
import { discardTask, retryTask, reviewTask } from '../../lib/projectsApi';
import type { StoredTask } from '../../lib/store';
import { SavedIndicator } from './SavedIndicator';
import { useToast } from '../../contexts/ToastContext';

interface TaskChangePanelProps {
  task: StoredTask;
  project: ProjectDTO | null;
  /** The open task this one builds on. */
  dependency: BoardTaskDTO | null;
  isRunning: boolean;
  onChanged: () => void;
  /** Render only when there is a decision to make, as on the Changes tab next to the diff. */
  decisionsOnly?: boolean;
}

/**
 * Where the task's change stands, and the decisions the owner can make about it: approve or send
 * back a change that is ready, and retry, take over or discard one that needs a person.
 */
export function TaskChangePanel({ task, project, dependency, isRunning, onChanged, decisionsOnly = false }: TaskChangePanelProps) {
  const { pushToast } = useToast();
  const status = describeLandState(task, isRunning, dependency);
  const [mode, setMode] = useState<'idle' | 'revise' | 'confirm-discard'>('idle');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  if (!status) return null;
  const state = task.landState ?? 'open';
  const canReview = !isRunning && (state === 'ready' || state === 'awaiting_person' || (state === 'open' && task.column === 'in_review'));
  const needsPerson = !isRunning && state === 'needs_person';
  if (decisionsOnly && !canReview && !needsPerson) return null;
  const tone = LAND_TONE_CLASSES[status.tone];

  const act = async (fn: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await fn();
      pushToast('success', success);
      setMode('idle');
      setNotes('');
      onChanged();
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const submitRevision = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = notes.trim();
    if (!trimmed) return;
    void act(() => reviewTask(task.id, 'revise', trimmed), 'Sent back with your notes.');
  };

  return (
    <section aria-label="Change status" className="rounded-xl border border-[#E2E5E9] bg-white">
      <div className="px-4 py-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full shrink-0 ${tone.dot}`} aria-hidden="true" />
            <h3 className="text-[13px] font-semibold text-[#111318]">{status.label}</h3>
            {project && <span className="text-[12px] text-[#64748B] truncate">in {project.name}</span>}
            {isRunning && <SavedIndicator savedAt={task.savedAt} className="ml-auto" />}
          </div>
          <p className="mt-1 text-[12.5px] text-[#475569] leading-relaxed">
            {status.detail}
          </p>
          {dependency && (
            <p className="mt-1 text-[12px] text-[#64748B]">
              Builds on <span className="font-mono font-medium text-[#334155]">{dependency.code}</span> · {dependency.title}
            </p>
          )}
          {task.changeSummary && (
            <p className="mt-2 text-[12.5px] text-[#1E293B] leading-relaxed whitespace-pre-wrap">{task.changeSummary}</p>
          )}
        </div>
        {task.prUrl && !decisionsOnly && (
          <a
            href={task.prUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Pull request #{task.prNumber}
          </a>
        )}
      </div>

      {canReview && mode !== 'revise' && (
        <div className="px-4 pb-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(() => reviewTask(task.id, 'approve', ''), 'Approved.')}
            className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#15803D] hover:bg-[#166534] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setMode('revise')}
            className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 text-[12.5px] font-medium text-[#334155] bg-[#F3F4F6] hover:bg-[#E5E7EB] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Request changes
          </button>
        </div>
      )}

      {canReview && mode === 'revise' && (
        <form onSubmit={submitRevision} className="px-4 pb-4 space-y-2">
          <label htmlFor="revision-notes" className="block text-[12px] font-medium text-[#334155]">
            What should change?
          </label>
          <textarea
            id="revision-notes"
            rows={3}
            autoFocus
            maxLength={4000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full px-3 py-2 text-[16px] sm:text-[13px] bg-white border border-[#D5DAE0] rounded-lg focus:outline-none focus:border-[#1D4ED8] resize-y leading-relaxed"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setMode('idle')}
              className="px-3 py-1.5 text-[12.5px] text-[#64748B] hover:text-[#111318] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !notes.trim()}
              className="px-3.5 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {busy ? 'Sending…' : 'Send back'}
            </button>
          </div>
        </form>
      )}

      {needsPerson && (
        <div className="px-4 pb-3 flex flex-wrap items-center gap-2">
          {task.assigneeId !== 'none' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act(() => retryTask(task.id), 'Trying again.')}
              className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Try again
            </button>
          )}
          {task.prUrl && (
            <a
              href={task.prUrl}
              target="_blank"
              rel="noreferrer"
              title="Push to the branch yourself; Dispatch picks your commits up for review"
              className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 text-[12.5px] font-medium text-[#334155] bg-[#F3F4F6] hover:bg-[#E5E7EB] rounded-lg transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Take over
            </a>
          )}
          {mode === 'confirm-discard' ? (
            <span className="inline-flex items-center gap-2 text-[12.5px]">
              <button
                type="button"
                disabled={busy}
                onClick={() => void act(() => discardTask(task.id), 'Discarding the change.')}
                className="px-3 py-1.5 font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-lg disabled:opacity-50 cursor-pointer"
              >
                Discard change and card
              </button>
              <button
                type="button"
                onClick={() => setMode('idle')}
                className="px-2 py-1.5 text-[#64748B] hover:text-[#111318] cursor-pointer"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setMode('confirm-discard')}
              className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-3 py-1.5 text-[12.5px] font-medium text-[#B91C1C] hover:bg-[#FEF2F2] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Discard
            </button>
          )}
        </div>
      )}
    </section>
  );
}
