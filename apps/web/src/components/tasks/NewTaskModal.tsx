import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { describeProject } from '../../lib/projectLabels';
import { VALIDATION_LIMITS, type PriorityLevel, type ProjectDTO } from '@dispatch/contracts';
import { Select } from '../Select';

export interface NewTaskModalProps {
  open: boolean;
  defaultPriority?: PriorityLevel;
  projects: ProjectDTO[];
  /** Preselected project, such as the one the board is filtered to. */
  defaultProjectId?: string | null;
  onClose: () => void;
  onSubmit: (data: {
    title: string;
    description: string;
    priority: PriorityLevel;
    projectId?: string;
  }) => Promise<void>;
}

export function NewTaskModal({
  open,
  defaultPriority = 'medium',
  projects,
  defaultProjectId,
  onClose,
  onSubmit,
}: NewTaskModalProps) {
  const fallbackProjectId = defaultProjectId ?? projects.find((p) => p.isDefault)?.id ?? projects[0]?.id ?? '';
  const [projectId, setProjectId] = useState(fallbackProjectId);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<PriorityLevel>(defaultPriority);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trapRef = useFocusTrap(open);

  useEffect(() => {
    if (open) {
      setTitle('');
      setDescription('');
      setPriority(defaultPriority);
      setProjectId(fallbackProjectId);
      setError(null);
    }
  }, [open, defaultPriority, fallbackProjectId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError('Enter a short task title.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        title: trimmed,
        description: description.trim(),
        priority,
        ...(projectId ? { projectId } : {}),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save task.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#111318]/40 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-task-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={trapRef}
        className="bg-white border-t sm:border border-[#E2E5E9] rounded-t-2xl sm:rounded-xl w-full sm:max-w-md shadow-xl max-h-[92dvh] flex flex-col overflow-hidden"
      >
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-[#D1D5DB]" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between px-5 py-3.5 sm:py-4 border-b border-[#E2E5E9] shrink-0">
          <h2 id="new-task-title" className="text-[15.5px] sm:text-[15px] font-semibold text-[#111318]">
            Add work to Backlog
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 -mr-1.5 sm:mr-0 text-[#64748B] hover:text-[#111318] rounded-lg cursor-pointer"
          >
            <X className="w-4.5 h-4.5 sm:w-4 sm:h-4" />
          </button>
        </div>

        <form
          onSubmit={handleSave}
          className="px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-5 space-y-4 overflow-y-auto"
        >
          <div>
            <label
              htmlFor="task-title-input"
              className="block text-[12.5px] font-medium text-[#334155] mb-1"
            >
              Title
            </label>
            <input
              id="task-title-input"
              autoFocus
              maxLength={VALIDATION_LIMITS.titleMax}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Compare pricing tiers for launch"
              className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 text-[16px] sm:text-[13.5px] bg-white border border-[#D5DAE0] rounded-lg focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </div>

          <div>
            <label
              htmlFor="task-desc-input"
              className="block text-[12.5px] font-medium text-[#334155] mb-1"
            >
              Brief & acceptance criteria
            </label>
            <textarea
              id="task-desc-input"
              rows={4}
              maxLength={VALIDATION_LIMITS.descriptionMax}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Give Elena enough context so she can assign the right specialist."
              className="w-full px-3 py-2 text-[16px] sm:text-[13.5px] bg-white border border-[#D5DAE0] rounded-lg focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 resize-none leading-relaxed"
            />
          </div>

          <div>
            <span className="block text-[12.5px] font-medium text-[#334155] mb-1.5">Priority</span>
            <div className="flex items-center gap-1 p-1 bg-[#EAEDF1] rounded-lg">
              {(['low', 'medium', 'high'] as PriorityLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setPriority(level)}
                  className={`flex-1 min-h-[40px] sm:min-h-0 py-1.5 text-[13px] sm:text-[12.5px] font-medium rounded-md capitalize transition-colors cursor-pointer ${
                    priority === level
                      ? 'bg-white text-[#111318] shadow-xs'
                      : 'text-[#64748B] hover:text-[#111318]'
                  }`}
                >
                  {level}
                </button>
              ))}
            </div>
          </div>

          {projects.length > 1 && (
            <div>
              <label htmlFor="new-task-project" className="block text-[12.5px] font-medium text-[#334155] mb-1.5">
                Project
              </label>
              <Select<string>
                id="new-task-project"
                value={projectId}
                options={projects.map((p) => ({ value: p.id, label: p.name, description: describeProject(p) }))}
                onChange={setProjectId}
              />
            </div>
          )}

          {error && <p className="text-[12.5px] text-[#B91C1C]">{error}</p>}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] sm:min-h-0 px-4 py-2 text-[13.5px] sm:text-[13px] font-medium text-[#475569] hover:text-[#111318] rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] sm:min-h-0 px-5 sm:px-4 py-2 text-[13.5px] sm:text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Adding…' : 'Add to Backlog'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
