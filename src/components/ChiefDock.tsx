import { useEffect, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUp, Check, Copy, PanelRightClose, RotateCcw, Square, X } from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import { MarkdownView } from './MarkdownView';
import type { StoredMessage, StoredTask } from '../lib/store';

interface ChiefDockProps {
  messages: StoredMessage[];
  tasks: StoredTask[];
  activeWorkerCount: number;
  streamingText: string;
  activeTools: string[];
  busy: boolean;
  errorText: string | null;
  draftPrompt: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => void;
  onStopStreaming: () => void;
  onResetThread: () => void;
  onOpenTaskByRef: (refText: string) => void;
  onCollapseDesktop?: () => void;
  onCloseMobile?: () => void;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
}

const QUICK_PROMPTS = [
  'Triage the backlog and assign the team.',
  'What is everyone working on right now?',
  'Review any cards waiting in In Review.',
];

function extractTaskRef(action: string): string | null {
  const codeMatch = action.match(/\b(D-\d+)\b/i);
  if (codeMatch) return codeMatch[1].toUpperCase();
  const idMatch = action.match(/\b(task_[a-zA-Z0-9_]+)\b/);
  if (idMatch) return idMatch[1];
  return null;
}

export function ChiefDock({
  messages,
  tasks,
  activeWorkerCount,
  streamingText,
  activeTools,
  busy,
  errorText,
  draftPrompt,
  onDraftChange,
  onSend,
  onStopStreaming,
  onResetThread,
  onOpenTaskByRef,
  onCollapseDesktop,
  onCloseMobile,
  inputRef,
}: ChiefDockProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, streamingText, activeTools.length]);

  const handleSubmit = () => {
    const trimmed = draftPrompt.trim();
    if (!trimmed || busy) return;
    onSend(trimmed);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const backlogCount = tasks.filter((t) => t.column === 'backlog').length;
  const reviewCount = tasks.filter((t) => t.column === 'in_review').length;
  const doneCount = tasks.filter((t) => t.column === 'done').length;

  return (
    <aside
      aria-label="Chief of Staff channel"
      className="flex flex-col h-full bg-white border-l border-[#E2E5E9] w-full lg:w-[390px] xl:w-[420px] shrink-0"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#E2E5E9] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <ActorAvatar actorId="elena" size="sm" active={busy} />
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold text-[#111318] leading-tight truncate">
              Elena
            </h2>
            <p className="text-[11.5px] text-[#64748B] leading-tight truncate">
              {busy ? 'Coordinating team…' : 'Chief of Staff · Direct channel'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {messages.length > 0 && !confirmReset && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmReset(true)}
              title="Reset conversation and checkpoint"
              aria-label="Reset conversation"
              className="p-2 text-[#64748B] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors disabled:opacity-40 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          {confirmReset && (
            <div className="flex items-center gap-1 text-[12px]">
              <button
                type="button"
                onClick={() => {
                  setConfirmReset(false);
                  onResetThread();
                }}
                className="px-2 py-1 font-medium text-[#B91C1C] hover:bg-[#FEF2F2] rounded cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2 py-1 text-[#64748B] hover:text-[#111318] rounded cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
          {onCollapseDesktop && (
            <button
              type="button"
              onClick={onCollapseDesktop}
              title="Collapse panel (Cmd/Ctrl + /)"
              aria-label="Collapse Chief of Staff panel"
              className="hidden lg:inline-flex p-2 text-[#64748B] hover:text-[#111318] hover:bg-[#F3F4F6] rounded-lg transition-colors cursor-pointer"
            >
              <PanelRightClose className="w-4 h-4" />
            </button>
          )}
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close Chief of Staff panel"
              className="lg:hidden p-2 text-[#64748B] hover:text-[#111318] rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-4 space-y-4 kanban-scroll"
      >
        {messages.length === 0 && !busy && (
          <div className="space-y-4 pt-1">
            <div className="bg-[#F9FAFB] border border-[#E2E5E9] rounded-xl p-4">
              <p className="text-[13.5px] text-[#1F2937] leading-relaxed">
                Brief me directly. Drop work into Backlog, then tell me what to triage, steer
                mid-run, or review — I coordinate Sora, Marcus, Devon, and Nadia across the board.
              </p>
            </div>

            {/* Compact clickable Board Pulse */}
            <div className="bg-white border border-[#E2E5E9] rounded-xl p-3.5">
              <p className="text-[11.5px] font-medium text-[#64748B] mb-2">Board pulse</p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onDraftChange('Triage the backlog and assign the team.')}
                  className="text-left px-2.5 py-2 rounded-lg bg-[#F9FAFB] hover:bg-[#F0F4FF] border border-transparent hover:border-[#DBEAFE] transition-colors cursor-pointer"
                >
                  <div className="text-[15px] font-semibold text-[#111318] tabular-nums leading-tight">
                    {backlogCount}
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">In backlog</div>
                </button>
                <button
                  type="button"
                  onClick={() => onDraftChange('What is everyone working on right now?')}
                  className="text-left px-2.5 py-2 rounded-lg bg-[#F9FAFB] hover:bg-[#F0F4FF] border border-transparent hover:border-[#DBEAFE] transition-colors cursor-pointer"
                >
                  <div className="text-[15px] font-semibold text-[#111318] tabular-nums leading-tight">
                    {activeWorkerCount}
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">Running now</div>
                </button>
                <button
                  type="button"
                  onClick={() => onDraftChange('Review any cards waiting in In Review.')}
                  className="text-left px-2.5 py-2 rounded-lg bg-[#F9FAFB] hover:bg-[#F0F4FF] border border-transparent hover:border-[#DBEAFE] transition-colors cursor-pointer"
                >
                  <div className="text-[15px] font-semibold text-[#111318] tabular-nums leading-tight">
                    {reviewCount}
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">In review</div>
                </button>
                <button
                  type="button"
                  onClick={() => onDraftChange('Summarize what the team has finished so far.')}
                  className="text-left px-2.5 py-2 rounded-lg bg-[#F9FAFB] hover:bg-[#F0F4FF] border border-transparent hover:border-[#DBEAFE] transition-colors cursor-pointer"
                >
                  <div className="text-[15px] font-semibold text-[#111318] tabular-nums leading-tight">
                    {doneCount}
                  </div>
                  <div className="text-[11.5px] text-[#64748B]">Completed</div>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11.5px] font-medium text-[#64748B] px-1">Quick instructions</p>
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => onSend(prompt)}
                  className="w-full text-left px-3 py-2 text-[13px] text-[#1F2937] bg-white border border-[#E2E5E9] hover:border-[#BFDBFE] hover:bg-[#F8FAFF] rounded-lg transition-colors cursor-pointer"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const handoffReceipts =
            msg.role === 'chief'
              ? msg.actions.filter(
                  (a) => a.startsWith('Report from ') || a.startsWith('Interrupted · '),
                )
              : [];
          const toolActions =
            msg.role === 'chief'
              ? msg.actions.filter(
                  (a) => !a.startsWith('Report from ') && !a.startsWith('Interrupted · '),
                )
              : [];

          return (
            <div
              key={msg.id}
              className={`flex flex-col group ${msg.role === 'human' ? 'items-end' : 'items-start'}`}
            >
              {handoffReceipts.length > 0 && (
                <div className="mb-1 px-1 space-y-0.5 max-w-[92%]">
                  {handoffReceipts.map((receipt, idx) => {
                    const refToken = extractTaskRef(receipt);
                    const isFailed = receipt.startsWith('Interrupted · ');
                    const cls = `inline-flex items-center gap-1 text-[11.5px] font-medium leading-snug ${
                      isFailed ? 'text-[#B45309]' : 'text-[#0F766E]'
                    }`;
                    if (refToken) {
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => onOpenTaskByRef(refToken)}
                          className={`${cls} hover:underline cursor-pointer block`}
                          title={`Open ${refToken}`}
                        >
                          <ArrowDownLeft className="w-3 h-3 shrink-0" />
                          <span>{receipt}</span>
                        </button>
                      );
                    }
                    return (
                      <p key={idx} className={cls}>
                        <ArrowDownLeft className="w-3 h-3 shrink-0" />
                        <span>{receipt}</span>
                      </p>
                    );
                  })}
                </div>
              )}

              <div
                className={`max-w-[92%] rounded-xl px-3.5 py-2.5 relative ${
                  msg.role === 'human'
                    ? 'bg-[#1D4ED8] text-white text-[13.5px] leading-relaxed'
                    : 'bg-[#F9FAFB] border border-[#E2E5E9] text-[#111318]'
                }`}
              >
                {msg.role === 'human' ? (
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                ) : (
                  <MarkdownView content={msg.content} />
                )}
              </div>

              {msg.role === 'chief' && (
                <div className="mt-1 px-1 flex items-start justify-between gap-2 w-full max-w-[92%]">
                  <div className="space-y-0.5 min-w-0 flex-1">
                    {toolActions.map((action, idx) => {
                      const refToken = extractTaskRef(action);
                      if (refToken) {
                        return (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => onOpenTaskByRef(refToken)}
                            className="block text-left text-[11.5px] text-[#1D4ED8] hover:underline font-mono leading-snug cursor-pointer"
                            title={`Inspect ${refToken}`}
                          >
                            {action}
                          </button>
                        );
                      }
                      return (
                        <p key={idx} className="text-[11.5px] text-[#64748B] font-mono leading-snug">
                          {action}
                        </p>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(msg.id, msg.content)}
                    title="Copy response"
                    aria-label="Copy response"
                    className="p-1 text-[#94A3B8] hover:text-[#334155] rounded opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity shrink-0 cursor-pointer"
                  >
                    {copiedId === msg.id ? (
                      <Check className="w-3.5 h-3.5 text-[#15803D]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {/* Live streaming turn from Elena */}
        {busy && (
          <div className="flex flex-col items-start">
            {activeTools.length > 0 && (
              <div className="mb-2 px-1 space-y-0.5">
                {activeTools.map((label, idx) => (
                  <p key={idx} className="text-[11.5px] text-[#1D4ED8] font-mono">
                    {label}
                  </p>
                ))}
              </div>
            )}
            <div className="max-w-[92%] rounded-xl px-3.5 py-2.5 bg-[#F9FAFB] border border-[#93C5FD] text-[#111318]">
              {streamingText ? (
                <MarkdownView content={streamingText} />
              ) : (
                <p className="text-[13px] text-[#475569]">Reviewing board and dispatching team…</p>
              )}
            </div>
          </div>
        )}

        {errorText && (
          <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[12.5px] text-[#991B1B] leading-relaxed">
            {errorText}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="p-3.5 border-t border-[#E2E5E9] bg-[#FAFAFB] shrink-0">
        {messages.length > 0 && !busy && (
          <div className="flex items-center gap-1.5 mb-2 overflow-x-auto pb-0.5 kanban-scroll">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => onDraftChange(prompt)}
                className="px-2.5 py-1 text-[11.5px] text-[#475569] hover:text-[#1D4ED8] bg-white border border-[#E2E5E9] hover:border-[#BFDBFE] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2 bg-white border border-[#D5DAE0] focus-within:border-[#1D4ED8] focus-within:ring-2 focus-within:ring-[#1D4ED8]/15 rounded-xl p-2 transition-shadow">
          <textarea
            ref={inputRef}
            rows={2}
            value={draftPrompt}
            disabled={busy}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder="Message Elena to assign, steer, or review work…"
            className="flex-1 resize-none text-[13.5px] text-[#111318] placeholder-[#94A3B8] focus:outline-none bg-transparent leading-relaxed min-h-[44px] max-h-[140px]"
          />
          {busy ? (
            <button
              type="button"
              onClick={onStopStreaming}
              aria-label="Stop Elena response"
              title="Stop streaming"
              className="w-9 h-9 rounded-lg bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] border border-[#FECACA] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!draftPrompt.trim()}
              onClick={handleSubmit}
              aria-label="Send message to Elena"
              className="w-9 h-9 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white flex items-center justify-center shrink-0 transition-colors disabled:opacity-40 cursor-pointer"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
