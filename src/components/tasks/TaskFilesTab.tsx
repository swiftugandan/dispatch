import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, FileCode2, MessageSquare, RefreshCw } from 'lucide-react';
import { formatBytes } from '../../shared/format';
import type { WorkspaceFileEntry } from '../../shared/types';
import type { StoredTask } from '../../lib/store';

interface TaskFilesTabProps {
  task: StoredTask;
  wsFiles: WorkspaceFileEntry[];
  wsTotalBytes: number;
  wsMaxBytes: number;
  loadingFiles: boolean;
  filesError: string | null;
  getIdToken: () => Promise<string>;
  onRefresh: () => void;
  onFilesError: (msg: string | null) => void;
  onAskElena: (prompt: string) => void;
  onCloseDrawer: () => void;
}

export function TaskFilesTab({
  task,
  wsFiles,
  wsTotalBytes,
  wsMaxBytes,
  loadingFiles,
  filesError,
  getIdToken,
  onRefresh,
  onFilesError,
  onAskElena,
  onCloseDrawer,
}: TaskFilesTabProps) {
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<{
    path: string;
    content: string;
    size: number;
    truncated: boolean;
    isBinary: boolean;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const copyFileTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSelectedFilePath(null);
    setFilePreview(null);
  }, [task.id]);

  useEffect(() => {
    return () => {
      if (copyFileTimerRef.current !== null) window.clearTimeout(copyFileTimerRef.current);
    };
  }, []);

  const handleSelectWorkspaceFile = async (relPath: string) => {
    setSelectedFilePath(relPath);
    setLoadingPreview(true);
    onFilesError(null);
    try {
      const token = await getIdToken();
      const resp = await fetch(
        `/api/workspace/${encodeURIComponent(task.id)}/file?path=${encodeURIComponent(relPath)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `Could not read ${relPath}`);
      }
      const data = (await resp.json()) as {
        path: string;
        size: number;
        content: string;
        truncated: boolean;
        isBinary: boolean;
      };
      setFilePreview(data);
    } catch (err) {
      setFilePreview(null);
      onFilesError(err instanceof Error ? err.message : 'Could not preview file.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleDownloadWorkspaceFile = async (relPath: string) => {
    try {
      const token = await getIdToken();
      const resp = await fetch(
        `/api/workspace/${encodeURIComponent(task.id)}/download?path=${encodeURIComponent(relPath)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!resp.ok) {
        const data = (await resp.json().catch(() => ({}))) as { error?: string };
        onFilesError(data.error || `Could not download ${relPath} (${resp.status}).`);
        return;
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = relPath.split('/').pop() || 'artifact';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      onFilesError('Could not download file.');
    }
  };

  const handleCopyFilePreview = async () => {
    if (!filePreview?.content) return;
    try {
      await navigator.clipboard.writeText(filePreview.content);
      setCopiedFile(true);
      if (copyFileTimerRef.current !== null) window.clearTimeout(copyFileTimerRef.current);
      copyFileTimerRef.current = window.setTimeout(() => setCopiedFile(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F1F5F9]">
        <p className="text-[12px] text-[#64748B] tabular-nums">
          {wsFiles.length} {wsFiles.length === 1 ? 'file' : 'files'} · {formatBytes(wsTotalBytes)} /{' '}
          {formatBytes(wsMaxBytes)}
        </p>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loadingFiles}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium text-[#334155] bg-[#F3F4F6] hover:bg-[#E5E7EB] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {filesError && (
        <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[12px] text-[#991B1B]">
          {filesError}
        </div>
      )}

      {wsFiles.length === 0 && !loadingFiles ? (
        <div className="bg-[#F9FAFB] border border-dashed border-[#D5DAE0] rounded-xl p-8 text-center">
          <FileCode2 className="w-6 h-6 text-[#94A3B8] mx-auto mb-2" />
          <p className="text-[13.5px] font-medium text-[#111318]">No sandbox files yet</p>
          <p className="mt-1 text-[12.5px] text-[#64748B] max-w-sm mx-auto leading-relaxed">
            Each card has its own isolated compute folder supporting Python, Node, Bun, and GCC. Ask
            Elena to have a specialist write and run code on this task.
          </p>
          <button
            type="button"
            onClick={() => {
              onAskElena(
                `Please ask Devon to build and test a working script in the sandbox for ${task.code} (${task.title}).`,
              );
              onCloseDrawer();
            }}
            className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Ask Elena to run code
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="divide-y divide-[#F1F5F9] border border-[#E2E5E9] rounded-xl overflow-hidden bg-white">
            {wsFiles.map((f) => {
              const active = selectedFilePath === f.path;
              return (
                <div
                  key={f.path}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12.5px] transition-colors ${
                    active ? 'bg-[#F0F4FF]' : 'hover:bg-[#F9FAFB]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => void handleSelectWorkspaceFile(f.path)}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                    <span className="font-mono text-[#111318] truncate">{f.path}</span>
                  </button>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="text-[11.5px] text-[#64748B] font-mono tabular-nums">
                      {formatBytes(f.size)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDownloadWorkspaceFile(f.path)}
                      title={`Download ${f.path}`}
                      aria-label={`Download ${f.path}`}
                      className="p-1 text-[#64748B] hover:text-[#1D4ED8] rounded cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {loadingPreview && <p className="text-[12.5px] text-[#64748B]">Loading preview…</p>}

          {!loadingPreview && filePreview && (
            <div className="border border-[#E2E5E9] rounded-xl overflow-hidden bg-[#F9FAFB]">
              <div className="px-3.5 py-2 bg-white border-b border-[#E2E5E9] flex items-center justify-between gap-2">
                <span className="font-mono text-[12px] font-medium text-[#111318] truncate">
                  {filePreview.path}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!filePreview.isBinary && (
                    <button
                      type="button"
                      onClick={() => void handleCopyFilePreview()}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium text-[#334155] hover:bg-[#F3F4F6] rounded cursor-pointer"
                    >
                      {copiedFile ? (
                        <>
                          <Check className="w-3 h-3 text-[#15803D]" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copy
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDownloadWorkspaceFile(filePreview.path)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium text-[#334155] hover:bg-[#F3F4F6] rounded cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    Download
                  </button>
                </div>
              </div>
              {filePreview.isBinary ? (
                <p className="p-4 text-[12.5px] text-[#64748B]">
                  Binary artifact ({formatBytes(filePreview.size)}). Use Download to open it
                  locally.
                </p>
              ) : (
                <pre className="p-4 text-[12px] leading-relaxed font-mono text-[#1E293B] overflow-x-auto max-h-[380px] overflow-y-auto whitespace-pre">
                  {filePreview.content || '(empty file)'}
                </pre>
              )}
              {filePreview.truncated && (
                <p className="px-4 py-2 text-[11.5px] text-[#64748B] border-t border-[#E2E5E9] bg-white">
                  Preview capped at 128 KB. Download the file to view all{' '}
                  {formatBytes(filePreview.size)}.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
