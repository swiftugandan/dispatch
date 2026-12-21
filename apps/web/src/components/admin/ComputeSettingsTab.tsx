import { RefreshCw } from 'lucide-react';
import { formatBytes } from '@dispatch/contracts';
import type { AdminStatusResponse, WorkspaceSettingsDTO } from '@dispatch/contracts';

function formatUptime(seconds: number): string {
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${seconds % 60}s`;
  return `${seconds}s`;
}

interface ComputeSettingsTabProps {
  settings: WorkspaceSettingsDTO;
  runtimeStatus: AdminStatusResponse | null;
  loadingStatus: boolean;
  statusError: string | null;
  onRefresh: () => void;
}

export function ComputeSettingsTab({
  settings,
  runtimeStatus,
  loadingStatus,
  statusError,
  onRefresh,
}: ComputeSettingsTabProps) {
  return (
    <div>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-display text-[16px] font-semibold text-[#111318]">
            Compute & 12-factor runtime
          </h3>
          <p className="mt-1 text-[13px] text-[#6B7280]">
            Live server diagnostics for PostgreSQL, Redis, Temporal, the code host, and the sandbox.
          </p>
        </div>
        <button
          type="button"
          disabled={loadingStatus}
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#374151] border border-[#D1D5DB] hover:border-[#111318] rounded-sm transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingStatus ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {statusError && <p className="mt-4 text-[13px] text-[#B91C1C]">{statusError}</p>}

      {loadingStatus && !runtimeStatus ? (
        <p className="mt-6 text-[13.5px] text-[#6B7280]">Checking runtime status…</p>
      ) : runtimeStatus ? (
        <div className="mt-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 border border-[#E2E5E9] bg-[#F8F9FA]">
            <div className="p-4 border-b sm:border-b-0 border-r border-[#E2E5E9]">
              <div className="text-[11.5px] text-[#6B7280]">Elena model (saved)</div>
              <div
                className="mt-1 font-mono text-[12.5px] font-medium text-[#111318] truncate"
                title={settings.chiefModel}
              >
                {settings.chiefModel}
              </div>
            </div>
            <div className="p-4 border-b sm:border-b-0 sm:border-r border-[#E2E5E9]">
              <div className="text-[11.5px] text-[#6B7280]">Worker model (saved)</div>
              <div
                className="mt-1 font-mono text-[12.5px] font-medium text-[#111318] truncate"
                title={settings.workerModel}
              >
                {settings.workerModel}
              </div>
            </div>
            <div className="p-4 border-r border-[#E2E5E9]">
              <div className="text-[11.5px] text-[#6B7280]">Sandbox runtime</div>
              <div className="mt-1 font-mono text-[13px] font-medium text-[#111318]">
                {runtimeStatus.sandboxRuntime}
              </div>
            </div>
            <div className="p-4">
              <div className="text-[11.5px] text-[#6B7280]">Server uptime</div>
              <div className="mt-1 font-mono text-[13px] font-medium text-[#111318] tabular-nums">
                {formatUptime(runtimeStatus.uptimeSeconds)}
              </div>
            </div>
          </div>
          <p className="mt-3 text-[12px] text-[#6B7280]">
            Orchestrator:{' '}
            <span className="font-mono text-[#111318]">libfx · {runtimeStatus.libfxBackend}</span> ·
            LLM provider:{' '}
            <span className="font-mono text-[#111318]">{runtimeStatus.llmProvider}</span> · Role:{' '}
            <span className="font-mono text-[#111318]">{runtimeStatus.role}</span> · Code host:{' '}
            <span className="font-mono text-[#111318]">
              {runtimeStatus.codeHost
                ? `${runtimeStatus.codeHost} · ${runtimeStatus.backingServices.codeHost ? 'reachable' : 'unreachable'}`
                : 'none (work stays on the worker)'}
            </span>{' '}
            · Offline mode:{' '}
            <span className="font-mono text-[#111318]">
              {runtimeStatus.offlineMode ? 'enabled' : 'disabled'}
            </span>
          </p>

          <div className="mt-6 pt-5 border-t border-[#E2E5E9]">
            <h4 className="text-[13.5px] font-semibold text-[#111318] mb-3">
              Per-task sandbox quotas
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-[13px]">
              <div>
                <div className="text-[#6B7280]">Max file write</div>
                <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                  {formatBytes(runtimeStatus.computeSandbox.maxFileWriteBytes)}
                </div>
              </div>
              <div>
                <div className="text-[#6B7280]">Default command timeout</div>
                <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                  {runtimeStatus.computeSandbox.defaultTimeoutMs / 1000}s
                </div>
              </div>
              <div>
                <div className="text-[#6B7280]">Longest command</div>
                <div className="font-mono font-medium text-[#111318] tabular-nums mt-0.5">
                  {runtimeStatus.computeSandbox.maxTimeoutMs / 1000}s
                </div>
              </div>
              <div>
                <div className="text-[#6B7280]">Change limits</div>
                <div className="font-medium text-[#111318] mt-0.5">Per project</div>
              </div>
            </div>
          </div>

          <div className="mt-6 pt-5 border-t border-[#E2E5E9]">
            <h4 className="text-[13.5px] font-semibold text-[#111318] mb-1.5">
              Allowed sandbox commands
            </h4>
            <p className="text-[12.5px] text-[#6B7280] mb-3">
              Run inside a throwaway sandbox over the task's project checkout, with scrubbed
              environment variables. Every change is saved to the project's git history.
            </p>
            <p className="font-mono text-[12px] leading-relaxed text-[#374151]">
              {runtimeStatus.computeSandbox.allowedCommands.join(' · ')}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
