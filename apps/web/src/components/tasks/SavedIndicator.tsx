import { useEffect, useState } from 'react';
import { CloudCheck } from 'lucide-react';

/** "Saved 3 s ago": how fresh the running specialist's last checkpoint is. */
export function formatSavedAgo(savedAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(savedAt)) / 1000));
  if (seconds < 5) return 'Saved just now';
  if (seconds < 60) return `Saved ${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Saved ${minutes} min ago`;
  return `Saved at ${new Date(savedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

export function SavedIndicator({ savedAt, className = '' }: { savedAt: string | null | undefined; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!savedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [savedAt]);

  if (!savedAt || Number.isNaN(Date.parse(savedAt))) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11.5px] text-[#64748B] tabular-nums whitespace-nowrap ${className}`}
      title={new Date(savedAt).toLocaleString()}
    >
      <CloudCheck className="w-3.5 h-3.5 text-[#94A3B8]" aria-hidden="true" />
      {formatSavedAgo(savedAt, now)}
    </span>
  );
}
