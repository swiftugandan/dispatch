import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  MessageSquare,
  Pencil,
  RotateCcw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { ActorAvatar } from '../ActorAvatar';
import { ErrorBoundary } from '../ErrorBoundary';
import { MarkdownView } from '../MarkdownView';
import { McpApprovalCard, McpStepUpCard } from '../McpApprovalCard';
import { Select, type SelectOption } from '../Select';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import {
  ACTOR_ROSTER,
  COLUMN_LABELS,
  COLUMN_ORDER,
  VALIDATION_LIMITS,
  type ColumnId,
  type McpApprovalAction,
  type McpApprovalRequestEvent,
  type McpStepUpEvent,
  type PriorityLevel,
  type WorkerActorId,
  type WorkspaceFileEntry,
  type WorkspaceListResponse,
} from '../../shared/types';
import { countWords } from '../../shared/format';
import { loadTaskLogs, type StoredTask, type StoredTaskLog } from '../../lib/store';
import { TaskFilesTab } from './TaskFilesTab';
import { TaskActivityTab } from './TaskActivityTab';

const STAGE_OPTIONS: SelectOption<ColumnId>[] = COLUMN_ORDER.map((id) => ({
  value: id,
  label: COLUMN_LABELS[id],
}));

type InspectorTab = 'overview' | 'deliverable' | 'files' | 'activity';

export interface TaskInspectorDrawerProps {
  task: StoredTask | null;
  userId: string;
  getIdToken: () => Promise<string>;
  isRunning: boolean;
  liveStreamText: string;
  activeWorkerId?: WorkerActorId;
  logRefreshKey: number;
  hasPrev: boolean;
  hasNext: boolean;
  onSelectPrev: () => void;
  onSelectNext: () => void;
  onClose: () => void;
  onAskElena: (prompt: string) => void;
  onMoveTask: (taskId: string, targetColumn: ColumnId) => Promise<void>;
  onStopWorker?: (taskId: string) => void;
  onResumeWorker?: (task: StoredTask) => void;
  pendingApprovals?: McpApprovalRequestEvent[];
  pendingStepUps?: McpStepUpEvent[];
  onRespondMcpApproval?: (
    approvalId: string,
    action: McpApprovalAction,
    reason?: string,
  ) => Promise<void>;
  onAuthorizeMcpStepUp?: (connectorId: string, requiredScope: string) => Promise<void>;
  onDismissMcpStepUp?: (connectorId: string) => void;
  onUpdateDetails: (
    taskId: string,
    updates: { title: string; description: string; priority: PriorityLevel },
  ) => Promise<void>;
  onDelete: (taskId: string) => Promise<void>;
}

export function TaskInspectorDrawer({
  task,
  userId,
  getIdToken,
  isRunning,
  liveStreamText,
  activeWorkerId,
  logRefreshKey,
  hasPrev,
  hasNext,
  onSelectPrev,
  onSelectNext,
  onClose,
  onAskElena,
  onMoveTask,
  onStopWorker,
  onResumeWorker,
  pendingApprovals = [],
  pendingStepUps = [],
  onRespondMcpApproval,
  onAuthorizeMcpStepUp,
  onDismissMcpStepUp,
  onUpdateDetails,
  onDelete,
}: TaskInspectorDrawerProps) {
  const [activeTab, setActiveTab] = useState<InspectorTab>('overview');
  const trapRef = useFocusTrap(Boolean(task));
  const [logs, setLogs] = useState<StoredTaskLog[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Inline edit state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState<PriorityLevel>('medium');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Deliverable copy state
  const [copiedMd, setCopiedMd] = useState(false);
  const copyMdTimerRef = useRef<number | null>(null);

  // Workspace sandbox files state
  const [wsFiles, setWsFiles] = useState<WorkspaceFileEntry[]>([]);
  const [wsTotalBytes, setWsTotalBytes] = useState(0);
  const [wsMaxBytes, setWsMaxBytes] = useState(5 * 1024 * 1024);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [filesRefreshTick, setFilesRefreshTick] = useState(0);

  useEffect(() => {
    return () => {
      if (copyMdTimerRef.current !== null) window.clearTimeout(copyMdTimerRef.current);
    };
  }, []);

  const activeTaskId = task?.id;

  useEffect(() => {
    setConfirmDelete(false);
    setEditing(false);
    setEditError(null);
    setWsFiles([]);
    setWsTotalBytes(0);
    setFilesError(null);
    setDeleting(false);
  }, [activeTaskId]);

  // Fetch isolated workspace file listing strictly when the Files tab is active
  const filesLogKey = activeTab === 'files' ? logRefreshKey : 0;
  useEffect(() => {
    if (!activeTaskId) {
      setWsFiles([]);
      setWsTotalBytes(0);
      return;
    }
    if (activeTab !== 'files') return;
    let cancelled = false;
    setLoadingFiles(true);
    setFilesError(null);
    (async () => {
      try {
        const token = await getIdToken();
        const resp = await fetch(`/api/workspace/${encodeURIComponent(activeTaskId)}/files`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok) {
          const data = (await resp.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || `Failed to load files (${resp.status})`);
        }
        const data = (await resp.json()) as WorkspaceListResponse;
        if (!cancelled) {
          setWsFiles(data.files);
          setWsTotalBytes(data.totalBytes);
          setWsMaxBytes(data.maxBytes);
        }
      } catch (err) {
        if (!cancelled) {
          setFilesError(err instanceof Error ? err.message : 'Could not load workspace files.');
        }
      } finally {
        if (!cancelled) setLoadingFiles(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTaskId, activeTab, filesLogKey, filesRefreshTick, getIdToken]);

  useEffect(() => {
    if (!task) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;
      if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft' && hasPrev) {
        e.preventDefault();
        onSelectPrev();
      } else if (e.key === 'ArrowRight' && hasNext) {
        e.preventDefault();
        onSelectNext();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [task, onClose, hasPrev, hasNext, onSelectPrev, onSelectNext]);

  useEffect(() => {
    if (!activeTaskId) {
      setLogs([]);
      return;
    }
    let cancelled = false;
    setLoadingLogs(true);
    loadTaskLogs(userId, activeTaskId)
      .then((rows) => {
        if (!cancelled) setLogs(rows);
      })
      .catch(() => {
        if (!cancelled) setLogs([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingLogs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTaskId, userId, logRefreshKey]);

  if (!task) return null;

  const assigneeMeta = task.assigneeId !== 'none' ? ACTOR_ROSTER[task.assigneeId] : null;
  const actorRunning = activeWorkerId ? ACTOR_ROSTER[activeWorkerId] : null;

  const suggestedChiefPrompt = isRunning
    ? `Please steer ${task.code} (${task.title}): `
    : task.column === 'in_review'
      ? `Please review ${task.code} (${task.title}) and either approve it or send back revisions.`
      : task.column === 'backlog'
        ? `Please assign ${task.code} (${task.title}) to the right specialist and start it.`
        : `Give me an update on ${task.code} (${task.title}).`;

  const actionLabel = isRunning
    ? 'Steer via Elena'
    : task.column === 'in_review'
      ? 'Ask Elena to review'
      : task.column === 'backlog'
        ? 'Ask Elena to assign'
        : 'Ask Elena';

  const handleSaveEdit = async (e: React.FormEvent) => {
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

  const handleCopyDeliverable = async () => {
    if (!task.deliverable) return;
    try {
      await navigator.clipboard.writeText(task.deliverable);
      setCopiedMd(true);
      if (copyMdTimerRef.current !== null) window.clearTimeout(copyMdTimerRef.current);
      copyMdTimerRef.current = window.setTimeout(() => setCopiedMd(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const handleDownloadDeliverable = () => {
    if (!task.deliverable) return;
    const blob = new Blob([task.deliverable], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${task.code.toLowerCase()}-${task.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const wordCount = task.deliverable ? countWords(task.deliverable) : 0;

  return (
    <div
      className="fixed inset-0 z-40 bg-[#111318]/35 backdrop-blur-[1px] flex items-end sm:items-stretch sm:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Task ${task.code} details`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={trapRef}
        className="w-full sm:max-w-2xl bg-white h-[94dvh] sm:h-full rounded-t-2xl sm:rounded-none border-t sm:border-t-0 sm:border-l border-[#E2E5E9] flex flex-col shadow-2xl overflow-hidden"
      >
        <div className="sm:hidden pt-2.5 pb-0.5 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-[#D1D5DB]" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="px-4 sm:px-5 pt-3 sm:pt-4 pb-3 border-b border-[#E2E5E9] shrink-0">
          <div className="flex items-start justify-between gap-3 sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-[#64748B] tabular-nums">
                <span className="font-mono font-medium text-[#334155]">{task.code}</span>
                <span aria-hidden="true">·</span>
                <span>{COLUMN_LABELS[task.column]}</span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">{task.priority} priority</span>
                {task.revisionCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Rev {task.revisionCount}</span>
                  </>
                )}
              </div>
              <h2 className="mt-1 text-[16.5px] sm:text-[17px] font-semibold text-[#111318] leading-snug">
                {task.title}
              </h2>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              <button
                type="button"
                disabled={!hasPrev}
                onClick={onSelectPrev}
                aria-label="Previous card"
                title="Previous card"
                className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 text-[#64748B] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg disabled:opacity-35 cursor-pointer"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!hasNext}
                onClick={onSelectNext}
                aria-label="Next card"
                title="Next card"
                className="min-w-[36px] min-h-[36px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 text-[#64748B] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg disabled:opacity-35 cursor-pointer"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close inspector"
                className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 ml-0.5 sm:ml-1 text-[#64748B] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg cursor-pointer"
              >
                <X className="w-4.5 h-4.5 sm:w-4 sm:h-4" />
              </button>
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Task details"
            className="flex items-center gap-5 mt-3 -mb-3 overflow-x-auto no-scrollbar kanban-scroll"
          >
            {(
              [
                { id: 'overview', label: 'Overview' },
                {
                  id: 'deliverable',
                  label: task.deliverable ? `Deliverable · ${wordCount}w` : 'Deliverable',
                },
                {
                  id: 'files',
                  label: wsFiles.length > 0 ? `Files · ${wsFiles.length}` : 'Files',
                },
                { id: 'activity', label: `Activity · ${logs.length}` },
              ] as Array<{ id: InspectorTab; label: string }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[40px] sm:min-h-0 pb-2.5 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap tabular-nums cursor-pointer ${
                    active
                      ? 'border-[#1D4ED8] text-[#111318]'
                      : 'border-transparent text-[#64748B] hover:text-[#111318]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-5 kanban-scroll">
          {((pendingApprovals.length > 0 && onRespondMcpApproval) ||
            (pendingStepUps.length > 0 && onAuthorizeMcpStepUp && onDismissMcpStepUp)) && (
            <div className="mb-5 space-y-2.5">
              {onRespondMcpApproval &&
                pendingApprovals.map((approval) => (
                  <McpApprovalCard
                    key={approval.approvalId}
                    approval={approval}
                    onRespond={onRespondMcpApproval}
                  />
                ))}
              {onAuthorizeMcpStepUp &&
                onDismissMcpStepUp &&
                pendingStepUps.map((stepUp) => (
                  <McpStepUpCard
                    key={`${stepUp.connectorId}:${stepUp.requiredScope}`}
                    stepUp={stepUp}
                    onAuthorizeStepUp={onAuthorizeMcpStepUp}
                    onDismiss={() => onDismissMcpStepUp(stepUp.connectorId)}
                  />
                ))}
            </div>
          )}

          {activeTab === 'overview' && (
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
                        Resume run
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => {
                      onAskElena(suggestedChiefPrompt);
                      onClose();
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
                      <span className="block text-[11.5px] font-medium text-[#475569] mb-1">
                        Priority
                      </span>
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

              {task.chiefNotes && (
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
                          onClose();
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
                    {liveStreamText || 'Starting libfx engine turn…'}
                  </p>
                </div>
              )}

              {!isRunning && task.column === 'in_progress' && (
                <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[12.5px] text-[#92400E] leading-snug">
                    No active execution stream is connected for this card. Reset it to Assigned to
                    re-dispatch cleanly.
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
                  onClick={() => setActiveTab('deliverable')}
                  className="w-full text-left bg-[#F9FAFB] hover:bg-[#F3F4F6] border border-[#E2E5E9] rounded-xl p-3.5 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[#111318]">Deliverable ready</span>
                    <span className="text-[#1D4ED8] font-medium tabular-nums">
                      Read {wordCount} words →
                    </span>
                  </div>
                  <p className="mt-1 text-[12.5px] text-[#64748B] line-clamp-2">
                    {task.deliverable
                      .replace(/[#*_`>[\]]+/g, ' ')
                      .replace(/\s+/g, ' ')
                      .trim()
                      .slice(0, 200)}
                  </p>
                </button>
              )}
            </div>
          )}

          {activeTab === 'deliverable' && (
            <div className="space-y-4">
              {task.deliverable ? (
                <>
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F1F5F9]">
                    <p className="text-[12px] text-[#64748B] tabular-nums">
                      {wordCount} words · {task.deliverable.length.toLocaleString()} chars
                    </p>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopyDeliverable()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#334155] bg-[#F3F4F6] hover:bg-[#E5E7EB] rounded-lg transition-colors cursor-pointer"
                      >
                        {copiedMd ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#15803D]" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy Markdown
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadDeliverable}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#334155] bg-[#F3F4F6] hover:bg-[#E5E7EB] rounded-lg transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download .md
                      </button>
                    </div>
                  </div>
                  <div className="bg-[#F9FAFB] border border-[#E2E5E9] rounded-xl p-5">
                    <ErrorBoundary>
                      <MarkdownView content={task.deliverable} />
                    </ErrorBoundary>
                  </div>
                </>
              ) : (
                <div className="bg-[#F9FAFB] border border-dashed border-[#D5DAE0] rounded-xl p-8 text-center">
                  <p className="text-[13.5px] font-medium text-[#111318]">
                    No deliverable submitted yet
                  </p>
                  <p className="mt-1 text-[12.5px] text-[#64748B] max-w-sm mx-auto leading-relaxed">
                    Once Elena assigns a specialist and their run finishes, the formatted report
                    will appear here.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      onAskElena(suggestedChiefPrompt);
                      onClose();
                    }}
                    className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    {actionLabel}
                  </button>
                </div>
              )}
            </div>
          )}

          {activeTab === 'files' && (
            <TaskFilesTab
              task={task}
              wsFiles={wsFiles}
              wsTotalBytes={wsTotalBytes}
              wsMaxBytes={wsMaxBytes}
              loadingFiles={loadingFiles}
              filesError={filesError}
              getIdToken={getIdToken}
              onRefresh={() => setFilesRefreshTick((n) => n + 1)}
              onFilesError={setFilesError}
              onAskElena={onAskElena}
              onCloseDrawer={onClose}
            />
          )}

          {activeTab === 'activity' && (
            <TaskActivityTab taskId={task.id} logs={logs} loadingLogs={loadingLogs} />
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[#E2E5E9] bg-[#FAFAFB] flex items-center justify-between gap-3 shrink-0">
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-0 px-2.5 py-1.5 text-[12.5px] text-[#64748B] hover:text-[#B91C1C] rounded-lg transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete card
            </button>
          ) : (
            <div className="flex items-center gap-2 text-[12.5px]">
              <button
                type="button"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await onDelete(task.id);
                    onClose();
                  } catch {
                    setDeleting(false);
                  }
                }}
                className="min-h-[40px] sm:min-h-0 px-3 py-1 font-medium text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md cursor-pointer disabled:opacity-50"
              >
                {deleting ? 'Deleting…' : 'Confirm delete'}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(false)}
                className="min-h-[40px] sm:min-h-0 px-2.5 py-1 text-[#64748B] hover:text-[#111318] cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          )}

          <p className="hidden sm:block text-[11.5px] text-[#64748B] whitespace-nowrap">
            Direct changes go through Elena
          </p>
        </div>
      </div>
    </div>
  );
}
