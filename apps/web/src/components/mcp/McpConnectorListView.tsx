import { ChevronRight, Plug, Plus, Search } from 'lucide-react';
import {
  MCP_PRESETS,
  type McpConnectorDTO,
  type McpPresetDefinition,
  type McpStatusResponse,
} from '@dispatch/contracts';
import {
  authModeLabel,
  formatHost,
  scopeSummary,
  statusMeta,
  type FilterMode,
} from './mcpHelpers';

interface McpConnectorListViewProps {
  connectors: McpConnectorDTO[];
  filteredConnectors: McpConnectorDTO[];
  statusData: McpStatusResponse | null;
  loadingStatus: boolean;
  statusError: string | null;
  searchQuery: string;
  filterMode: FilterMode;
  onChangeSearch: (q: string) => void;
  onChangeFilter: (mode: FilterMode) => void;
  onOpenNew: (preset?: McpPresetDefinition) => void;
  onOpenEdit: (connector: McpConnectorDTO) => void;
  onToggleEnabled: (connectorId: string, enabled: boolean) => Promise<void>;
}

export function McpConnectorListView({
  connectors,
  filteredConnectors,
  statusData,
  loadingStatus,
  statusError,
  searchQuery,
  filterMode,
  onChangeSearch,
  onChangeFilter,
  onOpenNew,
  onOpenEdit,
  onToggleEnabled,
}: McpConnectorListViewProps) {
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="font-display text-[16px] font-semibold text-[#111318]">
            Online MCP Connectors
          </h3>
          <p className="mt-1 text-[13px] text-[#6B7280]">
            Connect remote Streamable HTTP MCP servers with OAuth 2.1, per-agent scoping, SHA-256
            schema pinning, and write-action guardrails.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenNew()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Add Connector
        </button>
      </div>

      {statusData?.vaultPersistence === 'session_memory' &&
        connectors.some((c) => c.authType !== 'none') && (
          <div className="mt-4 rounded-md border border-[#E2E5E9] bg-[#F9FAFB] px-3.5 py-2.5 text-[12px] text-[#4B5563]">
            Session-scoped credentials active — configure{' '}
            <span className="font-mono text-[#111318]">MCP_CREDENTIAL_KEY</span> in Settings &gt;
            Secrets to persist encrypted OAuth &amp; Bearer tokens across server restarts.
          </div>
        )}

      {statusError && (
        <p role="alert" className="mt-3 text-[12.5px] text-[#DC2626]">
          {statusError}
        </p>
      )}

      {connectors.length >= 4 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onChangeSearch(e.target.value)}
              placeholder="Search connectors, endpoints, or tools…"
              className="w-full h-8 pl-8 pr-3 text-[12.5px] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div className="flex items-center gap-1">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'active', label: 'Active' },
                { id: 'attention', label: 'Action Needed' },
              ] as Array<{ id: FilterMode; label: string }>
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => onChangeFilter(f.id)}
                className={`px-2.5 py-1 text-[12px] font-medium rounded-sm border transition-colors cursor-pointer ${
                  filterMode === f.id
                    ? 'bg-[#111318] text-white border-[#111318]'
                    : 'bg-white text-[#4B5563] border-[#E2E5E9] hover:border-[#9CA3AF]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {loadingStatus && connectors.length > 0 && !statusData ? (
        <div className="mt-5 divide-y divide-[#E2E5E9] border-t border-[#E2E5E9]">
          {connectors.map((c) => (
            <div key={c.id} className="h-[60px] flex items-center justify-between gap-4 animate-pulse">
              <div className="space-y-1.5">
                <div className="h-3.5 w-36 bg-[#E5E7EB] rounded" />
                <div className="h-3 w-52 bg-[#F3F4F6] rounded" />
              </div>
              <div className="h-6 w-11 bg-[#E5E7EB] rounded-full" />
            </div>
          ))}
        </div>
      ) : connectors.length === 0 ? (
        <div className="mt-6 rounded-lg border border-[#E2E5E9] bg-[#F9FAFB] p-6 text-center">
          <div className="mx-auto w-10 h-10 rounded-full bg-white border border-[#E2E5E9] flex items-center justify-center">
            <Plug className="w-5 h-5 text-[#1D4ED8]" />
          </div>
          <h4 className="mt-3 text-[14.5px] font-semibold text-[#111318]">
            No MCP connectors configured
          </h4>
          <p className="mt-1 text-[13px] text-[#6B7280] max-w-[44ch] mx-auto">
            Give Elena and your specialists live access to external tools over Streamable HTTP —
            starting with a preset or any HTTPS endpoint.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {MCP_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onOpenNew(preset)}
                className="px-3 py-1.5 text-[12.5px] font-medium text-[#111318] bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] rounded-sm transition-colors cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onOpenNew()}
            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add First Connector
          </button>
        </div>
      ) : (
        <div className="mt-5 border-t border-[#E2E5E9] divide-y divide-[#E2E5E9]">
          {filteredConnectors.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-[#6B7280]">
              No connectors match your filter.
            </p>
          ) : (
            filteredConnectors.map((connector) => {
              const runtime = statusData?.connectors[connector.id];
              const meta = statusMeta(connector, runtime);
              return (
                <div
                  key={connector.id}
                  className="py-3.5 flex items-center justify-between gap-4 hover:bg-[#F9FAFB] -mx-2 px-2 rounded-md transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onOpenEdit(connector)}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <span className="text-[14px] font-semibold text-[#111318]">
                        {connector.name}
                      </span>
                      <span className="text-[12px] text-[#6B7280]">
                        {authModeLabel(connector.authType)}
                      </span>
                      <span className={`text-[12px] font-medium ${meta.colorClass}`}>
                        · {meta.label}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[#6B7280]">
                      <span className="font-mono truncate max-w-[260px]">
                        {formatHost(connector.url)}
                      </span>
                      <span className="font-mono tabular-nums">
                        {connector.allowedTools.length}/{connector.discoveredTools.length} tools
                      </span>
                      <span>{scopeSummary(connector)}</span>
                    </div>
                  </button>

                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={connector.enabled}
                      aria-label={`Enable ${connector.name} workspace-wide`}
                      onClick={() => void onToggleEnabled(connector.id, !connector.enabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer ${
                        connector.enabled
                          ? 'bg-[#1D4ED8] border-[#1D4ED8]'
                          : 'bg-[#E5E7EB] border-[#D1D5DB]'
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                          connector.enabled ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenEdit(connector)}
                      aria-label={`Configure ${connector.name}`}
                      className="p-1 text-[#6B7280] hover:text-[#111318] cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
