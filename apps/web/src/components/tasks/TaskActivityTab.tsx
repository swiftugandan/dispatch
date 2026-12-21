import { useEffect, useState } from 'react';
import { ActorAvatar } from '../ActorAvatar';
import { ACTOR_ROSTER } from '@dispatch/contracts';
import type { StoredTaskLog } from '../../lib/store';

function formatLogTime(ts: StoredTaskLog['createdAt']): string {
  if (!ts) return '';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

interface TaskActivityTabProps {
  taskId: string;
  logs: StoredTaskLog[];
  loadingLogs: boolean;
}

export function TaskActivityTab({ taskId, logs, loadingLogs }: TaskActivityTabProps) {
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setExpandedLogIds({});
  }, [taskId]);

  if (loadingLogs && logs.length === 0) {
    return <p className="text-[13px] text-[#64748B]">Loading activity…</p>;
  }

  if (logs.length === 0) {
    return <p className="text-[13px] text-[#64748B]">No activity recorded yet.</p>;
  }

  return (
    <div className="space-y-3">
      {logs.map((entry) => {
        const meta = ACTOR_ROSTER[entry.actorId];
        const isLong = Boolean(entry.detail && entry.detail.length > 220);
        const expanded = Boolean(expandedLogIds[entry.id]);
        return (
          <div
            key={entry.id}
            className="flex items-start gap-3 pb-3 border-b border-[#F1F5F9] last:border-b-0"
          >
            <ActorAvatar actorId={entry.actorId} size="xs" className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-semibold text-[#111318]">{meta.name}</span>
                  <span aria-hidden="true" className="text-[#94A3B8]">
                    ·
                  </span>
                  <span className="text-[#475569] truncate">{entry.title}</span>
                </div>
                <span className="text-[11px] text-[#64748B] tabular-nums shrink-0">
                  {formatLogTime(entry.createdAt)}
                </span>
              </div>
              {entry.detail && (
                <>
                  <p
                    className={`mt-1 text-[12px] text-[#475569] leading-relaxed font-mono break-words whitespace-pre-wrap ${
                      isLong && !expanded ? 'line-clamp-3' : ''
                    }`}
                  >
                    {entry.detail}
                  </p>
                  {isLong && (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedLogIds((prev) => ({
                          ...prev,
                          [entry.id]: !prev[entry.id],
                        }))
                      }
                      className="mt-1 text-[11.5px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      {expanded ? 'Show less' : 'Expand details'}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
