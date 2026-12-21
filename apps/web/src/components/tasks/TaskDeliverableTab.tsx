import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, MessageSquare } from 'lucide-react';
import { ErrorBoundary } from '../ErrorBoundary';
import { MarkdownView } from '../MarkdownView';
import type { StoredTask } from '../../lib/store';

interface TaskDeliverableTabProps {
  task: StoredTask;
  wordCount: number;
  suggestedChiefPrompt: string;
  actionLabel: string;
  onAskElena: (prompt: string) => void;
  onCloseDrawer: () => void;
}

export function TaskDeliverableTab({
  task,
  wordCount,
  suggestedChiefPrompt,
  actionLabel,
  onAskElena,
  onCloseDrawer,
}: TaskDeliverableTabProps) {
  const [copiedMd, setCopiedMd] = useState(false);
  const copyMdTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyMdTimerRef.current !== null) window.clearTimeout(copyMdTimerRef.current);
    };
  }, []);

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

  if (!task.deliverable) {
    return (
      <div className="bg-[#F9FAFB] border border-dashed border-[#D5DAE0] rounded-xl p-8 text-center">
        <p className="text-[13.5px] font-medium text-[#111318]">No deliverable submitted yet</p>
        <p className="mt-1 text-[12.5px] text-[#64748B] max-w-sm mx-auto leading-relaxed">
          Once Elena assigns a specialist and their run finishes, the formatted report will appear
          here.
        </p>
        <button
          type="button"
          onClick={() => {
            onAskElena(suggestedChiefPrompt);
            onCloseDrawer();
          }}
          className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-medium text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg cursor-pointer"
        >
          <MessageSquare className="w-3.5 h-3.5" />
          {actionLabel}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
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
    </div>
  );
}
