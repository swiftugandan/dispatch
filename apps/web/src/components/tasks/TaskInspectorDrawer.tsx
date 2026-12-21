import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Trash2, X } from 'lucide-react';
import { McpApprovalCard, McpStepUpCard } from '../McpApprovalCard';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import {
  COLUMN_LABELS,
  type ColumnId,
  type McpApprovalAction,
  type McpApprovalRequestEvent,
  type McpStepUpEvent,
  type PriorityLevel,
  type WorkerActorId,
  type WorkspaceFileEntry,
  type WorkspaceListResponse,
} from '@dispatch/contracts';
import { countWords } from '@dispatch/contracts';
import { loadTaskLogs, type StoredTask, type StoredTaskLog } from '../../lib/store';
import { TaskActivityTab } from './TaskActivityTab';
import { TaskDeliverableTab } from './TaskDeliverableTab';
import { TaskFilesTab } from './TaskFilesTab';
import { TaskOverviewTab } from './TaskOverviewTab';

type InspectorTab = 'overview' | 'deliverable' | 'files' | 'activity';

export interface TaskInspectorDrawerProps {
  task: StoredTask | null;
  userId: string;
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

  const [wsFiles, setWsFiles] = useState<WorkspaceFileEntry[]>([]);
  const [wsTotalBytes, setWsTotalBytes] = useState(0);
  const [wsMaxBytes, setWsMaxBytes] = useState(5 * 1024 * 1024);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [filesRefreshTick, setFilesRefreshTick] = useState(0);

  const activeTaskId = task?.id;

  useEffect(() => {
    setConfirmDelete(false);
    setWsFiles([]);
    setWsTotalBytes(0);
    setFilesError(null);
    setDeleting(false);
  }, [activeTaskId]);

  // While a run is active, keep the file list current even when this tab did not start the run.
  // Polled refreshes are silent (no spinner or error reset) and skipped while a request is
  // pending or the browser tab is hidden.
  const silentFilesRefreshRef = useRef<string | null>(null);
  const filesRequestPendingRef = useRef(false);
  useEffect(() => {
    if (!isRunning || activeTab !== 'files') return;
    const timer = window.setInterval(() => {
      if (document.hidden || filesRequestPendingRef.current) return;
      silentFilesRefreshRef.current = activeTaskId ?? null;
      setFilesRefreshTick((n) => n + 1);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isRunning, activeTab, activeTaskId]);

  const filesLogKey = activeTab === 'files' ? logRefreshKey : 0;
  useEffect(() => {
    if (!activeTaskId) {
      setWsFiles([]);
      setWsTotalBytes(0);
      return;
    }
    if (activeTab !== 'files') return;
    let cancelled = false;
    const silent = activeTaskId !== null && silentFilesRefreshRef.current === activeTaskId;
    silentFilesRefreshRef.current = null;
    filesRequestPendingRef.current = true;
    if (!silent) {
      setLoadingFiles(true);
      setFilesError(null);
    }
    (async () => {
      try {
        const resp = await fetch(`/api/workspace/${encodeURIComponent(activeTaskId)}/files`, {
          credentials: 'same-origin',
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
        if (!cancelled && !silent) {
          setFilesError(err instanceof Error ? err.message : 'Could not load workspace files.');
        }
      } finally {
        filesRequestPendingRef.current = false;
        if (!cancelled && !silent) setLoadingFiles(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTaskId, activeTab, filesLogKey, filesRefreshTick]);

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

  // While a run is active the worker appends to the activity log on its own, so poll for new
  // entries. Polled refreshes are silent: they keep the current list on failure.
  const [logsPollTick, setLogsPollTick] = useState(0);
  // Holds the task a polled refresh was requested for, so a task switch is never treated as silent.
  const silentLogsRefreshRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isRunning || !activeTaskId) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      silentLogsRefreshRef.current = activeTaskId ?? null;
      setLogsPollTick((n) => n + 1);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [isRunning, activeTaskId]);

  useEffect(() => {
    if (!activeTaskId) {
      setLogs([]);
      return;
    }
    let cancelled = false;
    const silent = activeTaskId !== null && silentLogsRefreshRef.current === activeTaskId;
    silentLogsRefreshRef.current = null;
    if (!silent) setLoadingLogs(true);
    loadTaskLogs(userId, activeTaskId)
      .then((rows) => {
        if (!cancelled) setLogs(rows);
      })
      .catch(() => {
        if (!cancelled && !silent) setLogs([]);
      })
      .finally(() => {
        if (!cancelled && !silent) setLoadingLogs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTaskId, userId, logRefreshKey, logsPollTick]);

  if (!task) return null;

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
            <TaskOverviewTab
              key={task.id}
              task={task}
              isRunning={isRunning}
              liveStreamText={liveStreamText}
              activeWorkerId={activeWorkerId}
              wordCount={wordCount}
              suggestedChiefPrompt={suggestedChiefPrompt}
              actionLabel={actionLabel}
              onAskElena={onAskElena}
              onCloseDrawer={onClose}
              onMoveTask={onMoveTask}
              onUpdateDetails={onUpdateDetails}
              onStopWorker={onStopWorker}
              onResumeWorker={onResumeWorker}
              onOpenDeliverableTab={() => setActiveTab('deliverable')}
            />
          )}

          {activeTab === 'deliverable' && (
            <TaskDeliverableTab
              task={task}
              wordCount={wordCount}
              suggestedChiefPrompt={suggestedChiefPrompt}
              actionLabel={actionLabel}
              onAskElena={onAskElena}
              onCloseDrawer={onClose}
            />
          )}

          {activeTab === 'files' && (
            <TaskFilesTab
              task={task}
              wsFiles={wsFiles}
              wsTotalBytes={wsTotalBytes}
              wsMaxBytes={wsMaxBytes}
              loadingFiles={loadingFiles}
              filesError={filesError}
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
