import { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronRight, KeyRound, ShieldAlert, X } from 'lucide-react';
import {
  ACTOR_ROSTER,
  type McpApprovalAction,
  type McpApprovalRequestEvent,
  type McpStepUpEvent,
} from '@dispatch/contracts';

interface McpApprovalCardProps {
  approval: McpApprovalRequestEvent;
  onRespond: (approvalId: string, action: McpApprovalAction, reason?: string) => Promise<void>;
}

export function McpApprovalCard({ approval, onRespond }: McpApprovalCardProps) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)),
  );
  const [showRaw, setShowRaw] = useState(false);
  const [showDenyReason, setShowDenyReason] = useState(false);
  const [denyReason, setDenyReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const tick = () => {
      setSecondsLeft(Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [approval.expiresAt]);

  const actor = ACTOR_ROSTER[approval.actorId];
  const isDestructive = approval.riskClass === 'destructive';
  const argEntries = Object.entries(approval.args ?? {});

  const handleAction = async (action: McpApprovalAction) => {
    setBusy(true);
    setError(null);
    try {
      await onRespond(
        approval.approvalId,
        action,
        action === 'deny' && denyReason.trim() ? denyReason.trim() : undefined,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit decision.');
      setBusy(false);
    }
  };

  return (
    <div
      role="region"
      aria-label={`Approve external MCP action ${approval.toolName}`}
      className={`rounded-lg border bg-white p-3.5 text-left ${
        isDestructive ? 'border-[#DC2626]/40' : 'border-[#D97706]/40'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex items-start gap-2.5">
          {isDestructive ? (
            <ShieldAlert className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-[#D97706] shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-[13px] font-semibold text-[#111318]">
                {isDestructive ? 'Destructive action requires approval' : 'Write action requires approval'}
              </span>
              <span
                className={`text-[11px] font-medium uppercase tracking-wide ${
                  isDestructive ? 'text-[#DC2626]' : 'text-[#D97706]'
                }`}
              >
                {approval.riskClass}
              </span>
            </div>
            <p className="mt-0.5 text-[12px] text-[#4B5563]">
              <span className="font-medium text-[#111318]">{actor.name}</span> wants to run{' '}
              <span className="font-mono text-[#111318]">{approval.toolName}</span> on{' '}
              <span className="font-medium text-[#111318]">{approval.connectorName}</span>
            </p>
          </div>
        </div>
        <span className="font-mono text-[11px] tabular-nums text-[#6B7280] shrink-0">
          {secondsLeft}s
        </span>
      </div>

      {argEntries.length > 0 && (
        <div className="mt-2.5 rounded-md border border-[#E2E5E9] bg-[#F6F7F8] px-3 py-2">
          <dl className="space-y-1 text-[12px]">
            {argEntries.slice(0, 6).map(([k, v]) => {
              const formatted =
                typeof v === 'string'
                  ? v.length > 120
                    ? `${v.slice(0, 120)}…`
                    : v
                  : JSON.stringify(v);
              return (
                <div key={k} className="grid grid-cols-[minmax(80px,auto)_1fr] gap-2">
                  <dt className="font-mono text-[#6B7280] truncate">{k}</dt>
                  <dd className="font-mono text-[#111318] break-words">{formatted}</dd>
                </div>
              );
            })}
            {argEntries.length > 6 && (
              <div className="text-[11px] text-[#6B7280]">
                +{argEntries.length - 6} more fields (expand raw details below)
              </div>
            )}
          </dl>
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowRaw((prev) => !prev)}
        className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[#6B7280] hover:text-[#111318] cursor-pointer"
      >
        {showRaw ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Inspect raw description & JSON arguments
      </button>

      {showRaw && (
        <div className="mt-2 space-y-2 rounded-md border border-[#E2E5E9] bg-[#F9FAFB] p-2.5 text-[11px]">
          <div>
            <div className="font-medium text-[#4B5563]">Verbatim tool description</div>
            <p className="mt-0.5 whitespace-pre-wrap text-[#111318] leading-relaxed">
              {approval.toolDescription || '(no description)'}
            </p>
          </div>
          <div>
            <div className="font-medium text-[#4B5563]">
              Schema pin:{' '}
              <span className="font-mono text-[#111318]">
                {approval.schemaHash ? approval.schemaHash.slice(0, 16) : 'unpinned'}
              </span>
            </div>
            <pre className="mt-1 max-h-36 overflow-auto rounded bg-white p-2 border border-[#E2E5E9] font-mono text-[11px] text-[#111318]">
              {JSON.stringify(approval.args, null, 2)}
            </pre>
          </div>
        </div>
      )}

      {showDenyReason && (
        <div className="mt-2.5 flex items-center gap-2">
          <input
            type="text"
            value={denyReason}
            onChange={(e) => setDenyReason(e.target.value)}
            placeholder="Optional guidance for the agent (e.g. Use Staging instead)"
            maxLength={240}
            className="flex-1 h-8 rounded-md border border-[#D1D5DB] bg-white px-2.5 text-[12px] text-[#111318] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1D4ED8]"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => handleAction('deny')}
            className="h-8 px-3 rounded-md bg-[#DC2626] text-white text-[12px] font-medium hover:bg-[#B91C1C] disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            Confirm Deny
          </button>
        </div>
      )}

      {error && <p className="mt-2 text-[12px] text-[#DC2626]">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || secondsLeft === 0}
          onClick={() => handleAction('approve_once')}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[#1D4ED8] text-white text-[12px] font-medium hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap cursor-pointer"
        >
          <Check className="h-3.5 w-3.5" />
          Approve once
        </button>
        {!isDestructive && (
          <button
            type="button"
            disabled={busy || secondsLeft === 0}
            onClick={() => handleAction('approve_turn')}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-[#D1D5DB] bg-white text-[#111318] text-[12px] font-medium hover:bg-[#F6F7F8] disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            Allow for this turn
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!showDenyReason) setShowDenyReason(true);
            else void handleAction('deny');
          }}
          className="inline-flex items-center gap-1 h-8 px-3 rounded-md border border-[#E2E5E9] bg-white text-[#DC2626] text-[12px] font-medium hover:bg-[#FEF2F2] disabled:opacity-50 whitespace-nowrap cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
          Deny
        </button>
      </div>
    </div>
  );
}

interface McpStepUpCardProps {
  stepUp: McpStepUpEvent;
  onAuthorizeStepUp: (connectorId: string, requiredScope: string) => Promise<void>;
  onDismiss: () => void;
}

export function McpStepUpCard({ stepUp, onAuthorizeStepUp, onDismiss }: McpStepUpCardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClick = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAuthorizeStepUp(stepUp.connectorId, stepUp.requiredScope);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Step-up authorization failed.');
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-[#D97706]/40 bg-white p-3.5 text-left">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <KeyRound className="h-4 w-4 text-[#D97706] shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[#111318]">
              Additional OAuth permissions needed
            </div>
            <p className="mt-0.5 text-[12px] text-[#4B5563]">
              <span className="font-medium text-[#111318]">{stepUp.connectorName}</span> requested
              incremental scope{' '}
              {stepUp.requiredScope ? (
                <span className="font-mono text-[#111318]">{stepUp.requiredScope}</span>
              ) : (
                'upgrade'
              )}
              .
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss permission prompt"
          className="text-[#9CA3AF] hover:text-[#4B5563] cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {error && <p className="mt-2 text-[12px] text-[#DC2626]">{error}</p>}
      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={handleClick}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-[#1D4ED8] text-white text-[12px] font-medium hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap cursor-pointer"
        >
          {busy ? 'Authorizing…' : 'Authorize Additional Scope'}
        </button>
      </div>
    </div>
  );
}
