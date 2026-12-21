import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, CircleDashed, CircleX, ExternalLink, FileText, GitCompareArrows, RefreshCw } from 'lucide-react';
import type {
  ChangedFileDTO,
  FileVersionsDTO,
  ProjectTreeEntryDTO,
  TaskChangesResponse,
  TaskCheckDTO,
} from '@dispatch/contracts';
import { diffLines, diffStats, toHunks, type DiffLine } from '../../lib/diff';
import { fetchProjectFile, fetchProjectTree, fetchTaskChanges, fetchTaskFileVersions } from '../../lib/projectsApi';
import type { StoredTask } from '../../lib/store';
import { ErrorBoundary } from '../ErrorBoundary';
import { SavedIndicator } from './SavedIndicator';
import { MarkdownView } from '../MarkdownView';

const PROSE_EXT = /\.(md|markdown|mdx|txt|rst|adoc)$/i;
const MARKDOWN_EXT = /\.(md|markdown|mdx)$/i;

const STATUS_BADGE: Record<ChangedFileDTO['status'], { letter: string; className: string; label: string }> = {
  added: { letter: 'A', className: 'text-[#15803D] bg-[#F0FDF4]', label: 'Added' },
  modified: { letter: 'M', className: 'text-[#B45309] bg-[#FFFBEB]', label: 'Modified' },
  deleted: { letter: 'D', className: 'text-[#B91C1C] bg-[#FEF2F2]', label: 'Deleted' },
  renamed: { letter: 'R', className: 'text-[#1D4ED8] bg-[#EFF6FF]', label: 'Renamed' },
};

interface TaskChangesTabProps {
  task: StoredTask;
  isRunning: boolean;
  /** Bumps when the task's activity changes, so the list follows saved work. */
  refreshKey: number;
  onCountChange: (count: number) => void;
}

export function TaskChangesTab({ task, isRunning, refreshKey, onCountChange }: TaskChangesTabProps) {
  const [changes, setChanges] = useState<TaskChangesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manualTick, setManualTick] = useState(0);
  const [pollTick, setPollTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<'changes' | 'browse'>('changes');
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    setChanges(null);
    setSelected(null);
    setMode('changes');
    setLoading(true);
    hasLoadedRef.current = false;
  }, [task.id]);

  // Saved work appears while the specialist is still going.
  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setPollTick((n) => n + 1);
    }, 6000);
    return () => window.clearInterval(timer);
  }, [isRunning]);

  useEffect(() => {
    let cancelled = false;
    const silent = hasLoadedRef.current;
    if (!silent) setLoading(true);
    fetchTaskChanges(task.id)
      .then((res) => {
        if (cancelled) return;
        hasLoadedRef.current = true;
        setChanges(res);
        setError(null);
        onCountChange(res.files.length);
        setSelected((prev) => (prev && res.files.some((f) => f.path === prev) ? prev : (res.files[0]?.path ?? null)));
      })
      .catch((err: unknown) => {
        if (!cancelled && !silent) setError(err instanceof Error ? err.message : 'Could not load the changes.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [task.id, refreshKey, manualTick, pollTick, onCountChange]);

  const files = changes?.files ?? [];
  const selectedFile = files.find((f) => f.path === selected) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F1F5F9]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center p-0.5 bg-[#EAEDF1] rounded-md shrink-0" role="group" aria-label="Show">
            {(['changes', 'browse'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                disabled={m === 'browse' && !changes?.head}
                title={m === 'browse' ? 'The whole project as this task last saved it' : undefined}
                onClick={() => setMode(m)}
                className={`px-2.5 py-1 text-[12px] font-medium rounded capitalize cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  mode === m ? 'bg-white text-[#111318] shadow-xs' : 'text-[#64748B] hover:text-[#111318]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <p className="text-[12px] text-[#64748B] tabular-nums truncate">
            {loading && !changes
              ? 'Loading…'
              : files.length === 0
                ? 'No changed files'
                : `${files.length} ${files.length === 1 ? 'file' : 'files'} changed`}
          </p>
          {isRunning && <SavedIndicator savedAt={task.savedAt} className="hidden sm:inline-flex" />}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {changes?.prUrl && (
            <a
              href={changes.prUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>
                <span className="hidden sm:inline">Pull request </span>#{task.prNumber}
              </span>
            </a>
          )}
          <button
            type="button"
            aria-label="Refresh"
            onClick={() => setManualTick((n) => n + 1)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#334155] bg-[#F3F4F6] hover:bg-[#E5E7EB] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12px] text-[#991B1B]">{error}</div>
      )}

      {changes && changes.checks.length > 0 && <ChecksList checks={changes.checks} />}

      {mode === 'browse' && changes?.head && <BrowseAtCommit projectId={changes.projectId} commit={changes.head} />}

      {mode === 'changes' && !loading && !error && files.length === 0 && <EmptyChanges task={task} isRunning={isRunning} />}

      {mode === 'changes' && files.length > 0 && (
        <>
          <div className="divide-y divide-[#F1F5F9] border border-[#E2E5E9] rounded-xl overflow-hidden bg-white">
            {files.map((f) => {
              const badge = STATUS_BADGE[f.status];
              const active = f.path === selected;
              return (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setSelected(f.path)}
                  aria-pressed={active}
                  className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                    active ? 'bg-[#F0F4FF]' : 'hover:bg-[#F9FAFB]'
                  }`}
                >
                  <span
                    title={badge.label}
                    aria-label={badge.label}
                    className={`w-5 h-5 shrink-0 inline-flex items-center justify-center rounded font-mono text-[10.5px] font-semibold ${badge.className}`}
                  >
                    {badge.letter}
                  </span>
                  <span className="font-mono text-[#111318] truncate min-w-0 flex-1">
                    {f.previousPath ? (
                      <>
                        <span className="text-[#64748B]">{f.previousPath} → </span>
                        {f.path}
                      </>
                    ) : (
                      f.path
                    )}
                  </span>
                  {f.additions !== null && f.deletions !== null && (
                    <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
                      <span className="text-[#15803D]">+{f.additions}</span>{' '}
                      <span className="text-[#B91C1C]">−{f.deletions}</span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {selectedFile && <FileDiff key={`${selectedFile.path}:${changes?.head}`} taskId={task.id} file={selectedFile} />}
        </>
      )}
    </div>
  );
}

const CHECK_ICON: Record<TaskCheckDTO['state'], { icon: typeof CircleCheck; className: string; label: string }> = {
  success: { icon: CircleCheck, className: 'text-[#15803D]', label: 'Passed' },
  pending: { icon: CircleDashed, className: 'text-[#B45309]', label: 'Running or waiting' },
  failure: { icon: CircleX, className: 'text-[#B91C1C]', label: 'Failed' },
  error: { icon: CircleX, className: 'text-[#B91C1C]', label: 'Errored' },
};

function ChecksList({ checks }: { checks: TaskCheckDTO[] }) {
  return (
    <section aria-label="Checks" className="border border-[#E2E5E9] rounded-xl bg-white divide-y divide-[#F1F5F9]">
      {checks.map((check) => {
        const meta = CHECK_ICON[check.state];
        const Icon = meta.icon;
        const name = check.context === 'dispatch/review' ? 'Review' : check.context;
        return (
          <div key={check.context} className="flex items-center gap-2.5 px-3.5 py-2 text-[12.5px]">
            <Icon className={`w-3.5 h-3.5 shrink-0 ${meta.className}`} aria-label={meta.label} />
            <span className="font-medium text-[#111318] shrink-0">{name}</span>
            <span className="text-[#64748B] truncate min-w-0 flex-1">{check.description}</span>
            {check.targetUrl && (
              <a
                href={check.targetUrl}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-[12px] font-medium text-[#1D4ED8] hover:underline"
              >
                Details
              </a>
            )}
          </div>
        );
      })}
    </section>
  );
}

function BrowseAtCommit({ projectId, commit }: { projectId: string; commit: string }) {
  const [entries, setEntries] = useState<ProjectTreeEntryDTO[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [file, setFile] = useState<FileVersionsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchProjectTree(projectId, commit)
      .then((rows) => {
        if (!cancelled) setEntries(rows.filter((r) => r.type === 'blob'));
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not list the files.');
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, commit]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    setFile(null);
    fetchProjectFile(projectId, selected, commit)
      .then((f) => {
        if (!cancelled) setFile(f);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not open the file.');
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, commit, selected]);

  if (error) return <p className="text-[12.5px] text-[#B91C1C]">{error}</p>;
  if (!entries) return <p className="text-[12.5px] text-[#64748B]">Loading files…</p>;

  return (
    <div className="space-y-4">
      <div className="border border-[#E2E5E9] rounded-xl overflow-hidden bg-white max-h-[260px] overflow-y-auto divide-y divide-[#F1F5F9]">
        {entries.map((e) => (
          <button
            key={e.path}
            type="button"
            aria-pressed={e.path === selected}
            onClick={() => setSelected(e.path)}
            className={`w-full flex items-center gap-2 px-3.5 py-2 text-left text-[12.5px] cursor-pointer ${
              e.path === selected ? 'bg-[#F0F4FF]' : 'hover:bg-[#F9FAFB]'
            }`}
          >
            <FileText className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            <span className="font-mono text-[#111318] truncate">{e.path}</span>
          </button>
        ))}
      </div>
      {selected && (
        <div className="border border-[#E2E5E9] rounded-xl overflow-hidden bg-white">
          <div className="px-3.5 py-2 border-b border-[#E2E5E9] font-mono text-[12px] font-medium text-[#111318] truncate">
            {selected}
          </div>
          {!file ? (
            <p className="p-4 text-[12.5px] text-[#64748B]">Loading…</p>
          ) : file.binary || file.tooLarge ? (
            <p className="p-4 text-[12.5px] text-[#64748B]">
              {file.binary ? 'Binary file.' : 'This file is too large to show here.'}
            </p>
          ) : MARKDOWN_EXT.test(selected) ? (
            <div className="p-4 max-h-[520px] overflow-y-auto">
              <ErrorBoundary>
                <MarkdownView content={file.after ?? ''} />
              </ErrorBoundary>
            </div>
          ) : (
            <pre className="p-4 max-h-[520px] overflow-auto text-[12px] leading-relaxed font-mono text-[#1E293B] whitespace-pre">
              {file.after}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function EmptyChanges({ task, isRunning }: { task: StoredTask; isRunning: boolean }) {
  const message =
    task.landState === 'no_changes'
      ? 'This task finished without changing project files. Its result is in the Deliverable tab.'
      : isRunning
        ? 'Nothing saved yet. Changes appear here as the specialist works.'
        : task.assigneeId === 'none'
          ? 'Changes appear here once a specialist works on this card.'
          : 'This card has not changed any project files yet.';
  return (
    <div className="bg-[#F9FAFB] border border-dashed border-[#D5DAE0] rounded-xl p-8 text-center">
      <GitCompareArrows className="w-6 h-6 text-[#94A3B8] mx-auto mb-2" />
      <p className="text-[13.5px] font-medium text-[#111318]">No changes</p>
      <p className="mt-1 text-[12.5px] text-[#64748B] max-w-sm mx-auto leading-relaxed">{message}</p>
    </div>
  );
}

function FileDiff({ taskId, file }: { taskId: string; file: ChangedFileDTO }) {
  const [versions, setVersions] = useState<FileVersionsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isMarkdown = MARKDOWN_EXT.test(file.path);
  const isProse = PROSE_EXT.test(file.path);
  const [view, setView] = useState<'changes' | 'rendered'>('changes');

  useEffect(() => {
    let cancelled = false;
    fetchTaskFileVersions(taskId, file.path)
      .then((v) => {
        if (!cancelled) setVersions(v);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load this file.');
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, file.path]);

  const lines = useMemo(
    () => (versions && !versions.binary && !versions.tooLarge ? diffLines(versions.before ?? '', versions.after ?? '') : []),
    [versions],
  );
  const hunks = useMemo(() => toHunks(lines), [lines]);
  const stats = useMemo(() => diffStats(lines), [lines]);

  return (
    <div className="border border-[#E2E5E9] rounded-xl overflow-hidden bg-white">
      <div className="px-3.5 py-2 border-b border-[#E2E5E9] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <FileText className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
          <span className="font-mono text-[12px] font-medium text-[#111318] truncate">{file.path}</span>
          {versions && !versions.binary && !versions.tooLarge && (
            <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
              <span className="text-[#15803D]">+{stats.added}</span>{' '}
              <span className="text-[#B91C1C]">−{stats.removed}</span>
            </span>
          )}
        </div>
        {isMarkdown && versions?.after != null && (
          <div className="flex items-center p-0.5 bg-[#EAEDF1] rounded-md shrink-0" role="group" aria-label="View">
            {(['changes', 'rendered'] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`px-2 py-0.5 text-[11.5px] font-medium rounded capitalize cursor-pointer ${
                  view === v ? 'bg-white text-[#111318] shadow-xs' : 'text-[#64748B] hover:text-[#111318]'
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        )}
      </div>

      {error ? (
        <p className="p-4 text-[12.5px] text-[#B91C1C]">{error}</p>
      ) : !versions ? (
        <p className="p-4 text-[12.5px] text-[#64748B]">Loading…</p>
      ) : versions.binary ? (
        <p className="p-4 text-[12.5px] text-[#64748B]">Binary file. Open the pull request to see it.</p>
      ) : versions.tooLarge ? (
        <p className="p-4 text-[12.5px] text-[#64748B]">This file is too large to show here. Open the pull request to see it.</p>
      ) : view === 'rendered' && versions.after != null ? (
        <div className="p-4 max-h-[520px] overflow-y-auto">
          <ErrorBoundary>
            <MarkdownView content={versions.after} />
          </ErrorBoundary>
        </div>
      ) : hunks.length === 0 ? (
        <p className="p-4 text-[12.5px] text-[#64748B]">
          {file.status === 'renamed' ? 'Renamed without changes to its content.' : 'No line changes.'}
        </p>
      ) : (
        <div className="max-h-[520px] overflow-auto text-[12px] leading-[1.55] font-mono">
          {hunks.map((hunk, i) => (
            <div key={i}>
              {hunk.skippedBefore > 0 && (
                <div className="px-3.5 py-1 bg-[#F8FAFC] text-[11px] text-[#64748B] font-sans border-y border-[#F1F5F9]">
                  {hunk.skippedBefore} unchanged {hunk.skippedBefore === 1 ? 'line' : 'lines'}
                </div>
              )}
              {hunk.lines.map((line, j) => (
                <DiffRow key={j} line={line} wrap={isProse} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const ROW_CLASSES: Record<DiffLine['op'], { row: string; mark: string; sign: string; word: string }> = {
  equal: { row: '', mark: 'text-[#94A3B8]', sign: ' ', word: '' },
  insert: { row: 'bg-[#F0FDF4]', mark: 'text-[#15803D]', sign: '+', word: 'bg-[#BBF7D0] rounded-[2px]' },
  delete: { row: 'bg-[#FEF2F2]', mark: 'text-[#B91C1C]', sign: '−', word: 'bg-[#FECACA] rounded-[2px]' },
};

function DiffRow({ line, wrap }: { line: DiffLine; wrap: boolean }) {
  const cls = ROW_CLASSES[line.op];
  return (
    <div className={`flex min-w-full w-max ${wrap ? 'w-full' : ''} ${cls.row}`}>
      <span className="w-9 shrink-0 text-right pr-1.5 select-none text-[#94A3B8] tabular-nums">{line.oldNo ?? ''}</span>
      <span className="w-9 shrink-0 text-right pr-1.5 select-none text-[#94A3B8] tabular-nums">{line.newNo ?? ''}</span>
      <span className={`w-4 shrink-0 select-none text-center ${cls.mark}`} aria-hidden="true">
        {cls.sign}
      </span>
      <span className={`pr-4 text-[#1E293B] ${wrap ? 'whitespace-pre-wrap break-words font-sans text-[12.5px] min-w-0 flex-1' : 'whitespace-pre'}`}>
        {line.parts
          ? line.parts.map((part, k) =>
              part.changed ? (
                <mark key={k} className={`text-inherit ${cls.word}`}>
                  {part.text}
                </mark>
              ) : (
                <span key={k}>{part.text}</span>
              ),
            )
          : line.text || '\u00a0'}
      </span>
    </div>
  );
}
