import { AlertTriangle, RefreshCw, Search } from 'lucide-react';
import {
  ACTOR_ROSTER,
  MCP_VALIDATION_LIMITS,
  type ActorId,
  type McpConnectorDTO,
} from '@dispatch/contracts';
import { ALL_ACTORS, type LiveDiscoveredExtra } from './mcpHelpers';

interface McpToolAllowlistSectionProps {
  draft: McpConnectorDTO;
  connectors: McpConnectorDTO[];
  discovering: boolean;
  lastLatencyMs: number | null;
  liveExtras: Record<string, LiveDiscoveredExtra>;
  toolSearch: string;
  expandedToolName: string | null;
  onRunDiscovery: (targetDraft: McpConnectorDTO) => Promise<void>;
  onChangeToolSearch: (val: string) => void;
  onToggleExpandTool: (toolName: string | null) => void;
  onToggleToolAllowed: (toolName: string, schemaHash: string) => void;
  onApplyBulkTools: (mode: 'read' | 'all' | 'none') => void;
}

export function McpToolAllowlistSection({
  draft,
  connectors,
  discovering,
  lastLatencyMs,
  liveExtras,
  toolSearch,
  expandedToolName,
  onRunDiscovery,
  onChangeToolSearch,
  onToggleExpandTool,
  onToggleToolAllowed,
  onApplyBulkTools,
}: McpToolAllowlistSectionProps) {
  const filteredTools = draft.discoveredTools.filter((t) => {
    const q = toolSearch.trim().toLowerCase();
    if (!q) return true;
    return t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q);
  });

  const effectiveConnectors = [...connectors.filter((c) => c.id !== draft.id), draft].filter(
    (c) => c.enabled,
  );
  const overBudgetActors: Array<{ name: string; total: number }> = [];
  const targetActors: ActorId[] = draft.agentScopeMode === 'all' ? ALL_ACTORS : draft.scopedActors;
  for (const actorId of targetActors) {
    const totalForActor = effectiveConnectors.reduce((sum, c) => {
      const applies = c.agentScopeMode === 'all' || c.scopedActors.includes(actorId);
      return applies ? sum + c.allowedTools.length : sum;
    }, 0);
    if (totalForActor > MCP_VALIDATION_LIMITS.softActiveToolBudgetPerAgent) {
      overBudgetActors.push({ name: ACTOR_ROSTER[actorId].name, total: totalForActor });
    }
  }
  const maxOverBudgetCount = overBudgetActors.reduce((m, a) => Math.max(m, a.total), 0);
  const activeToolBudgetWarning = overBudgetActors.length > 0;

  return (
    <div className="py-5 border-b border-[#E2E5E9]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-[13.5px] font-medium text-[#111318]">
            Tool Allowlist & SHA-256 Schema Pinning
          </div>
          <p className="text-[12px] text-[#6B7280] mt-0.5">
            Only checked tools are exposed to agents. Every allowlisted tool is cryptographically
            pinned so silent remote schema changes are quarantined automatically.
          </p>
        </div>
        <button
          type="button"
          disabled={discovering || !draft.url.trim().startsWith('https://')}
          onClick={() => void onRunDiscovery(draft)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#111318] bg-white border border-[#D1D5DB] hover:border-[#111318] rounded-sm disabled:opacity-50 whitespace-nowrap cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${discovering ? 'animate-spin' : ''}`} />
          {discovering ? 'Discovering…' : 'Test & Discover Tools'}
        </button>
      </div>

      {(draft.negotiatedProtocolVersion || draft.serverName || lastLatencyMs !== null) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] font-mono tabular-nums text-[#4B5563] border-y border-[#E2E5E9] py-2">
          {draft.serverName && (
            <span>
              Server: <strong className="text-[#111318] font-medium">{draft.serverName}</strong>
              {draft.serverVersion ? ` v${draft.serverVersion}` : ''}
            </span>
          )}
          {draft.negotiatedProtocolVersion && (
            <span>Protocol: {draft.negotiatedProtocolVersion}</span>
          )}
          {lastLatencyMs !== null && <span>Latency: {lastLatencyMs}ms</span>}
          <span>
            Allowlisted: {draft.allowedTools.length}/{draft.discoveredTools.length}
          </span>
        </div>
      )}

      {activeToolBudgetWarning && (
        <div className="mt-3 flex items-start gap-2 rounded-md border border-[#D97706]/40 bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E]">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            {overBudgetActors.map((a) => `${a.name} (${a.total})`).join(', ')} will have up to{' '}
            {maxOverBudgetCount} active external tools across enabled connectors. Keeping active MCP
            tools under {MCP_VALIDATION_LIMITS.softActiveToolBudgetPerAgent} per agent preserves
            crisp tool selection accuracy and lower latency.
          </span>
        </div>
      )}

      {draft.discoveredTools.length === 0 ? (
        <div className="mt-3 rounded-md border border-dashed border-[#D1D5DB] bg-[#F9FAFB] px-4 py-6 text-center">
          <p className="text-[13px] text-[#4B5563]">
            No tools discovered yet. Run <strong>Test & Discover Tools</strong> to fetch the
            server’s tool catalog and pin schemas.
          </p>
        </div>
      ) : (
        <div className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={toolSearch}
                onChange={(e) => onChangeToolSearch(e.target.value)}
                placeholder="Filter tools by name or description…"
                className="w-full h-8 pl-8 pr-2.5 text-[12.5px] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div className="flex items-center gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => onApplyBulkTools('read')}
                className="text-[#1D4ED8] hover:underline cursor-pointer"
              >
                Allow Read-Only
              </button>
              <span className="text-[#D1D5DB]">·</span>
              <button
                type="button"
                onClick={() => onApplyBulkTools('all')}
                className="text-[#4B5563] hover:text-[#111318] cursor-pointer"
              >
                Select All
              </button>
              <span className="text-[#D1D5DB]">·</span>
              <button
                type="button"
                onClick={() => onApplyBulkTools('none')}
                className="text-[#4B5563] hover:text-[#111318] cursor-pointer"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="border border-[#E2E5E9] rounded-md divide-y divide-[#E2E5E9] max-h-[280px] overflow-y-auto kanban-scroll bg-white">
            {filteredTools.map((tool) => {
              const checked = draft.allowedTools.includes(tool.name);
              const extra = liveExtras[tool.name];
              const drifted =
                extra?.driftedFromPin ||
                Boolean(
                  draft.pinnedHashes[tool.name] &&
                    tool.schemaHash &&
                    draft.pinnedHashes[tool.name] !== tool.schemaHash,
                );
              const expanded = expandedToolName === tool.name;
              const riskColor =
                tool.riskClass === 'destructive'
                  ? 'text-[#DC2626]'
                  : tool.riskClass === 'write'
                    ? 'text-[#D97706]'
                    : 'text-[#16A34A]';

              return (
                <div key={tool.name} className="px-3 py-2">
                  <div className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`Allow tool ${tool.name}`}
                      onChange={() => onToggleToolAllowed(tool.name, tool.schemaHash)}
                      className="mt-1 h-4 w-4 rounded border-[#D1D5DB] text-[#1D4ED8] cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() => onToggleExpandTool(expanded ? null : tool.name)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[12.5px] font-medium text-[#111318] truncate">
                          {tool.name}
                        </span>
                        <div className="flex items-center gap-2 shrink-0 text-[11.5px]">
                          {drifted && (
                            <span className="font-medium text-[#D97706]">Changed — Review</span>
                          )}
                          <span className={`font-medium capitalize ${riskColor}`}>
                            {tool.riskClass}
                          </span>
                        </div>
                      </div>
                      {tool.description && (
                        <p className="text-[12px] text-[#6B7280] line-clamp-1 mt-0.5">
                          {tool.description}
                        </p>
                      )}
                    </button>
                  </div>

                  {expanded && (
                    <div className="mt-2 ml-6 rounded border border-[#E2E5E9] bg-[#F9FAFB] p-2.5 text-[11.5px] space-y-1.5">
                      {drifted &&
                      extra?.previousDescription !== undefined &&
                      extra.previousDescription !== (extra.rawDescription || tool.description) ? (
                        <div className="space-y-1.5 rounded border border-[#D97706]/35 bg-[#FFFBEB]/70 p-2">
                          <div className="font-medium text-[#92400E]">
                            Schema drift detected — review changes before re-pinning
                          </div>
                          <div>
                            <div className="text-[11px] font-medium text-[#6B7280]">
                              Previous approved description
                            </div>
                            <div className="text-[#4B5563] line-through whitespace-pre-wrap">
                              {extra.previousDescription || '(none)'}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] font-medium text-[#92400E]">
                              New remote description
                            </div>
                            <div className="text-[#111318] whitespace-pre-wrap">
                              {extra.rawDescription || tool.description || '(none)'}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <span className="font-medium text-[#374151]">Verbatim description: </span>
                          <span className="text-[#111318] whitespace-pre-wrap">
                            {extra?.rawDescription || tool.description || '(none)'}
                          </span>
                        </div>
                      )}
                      <div className="font-mono text-[#6B7280]">
                        SHA-256 Pin: {tool.schemaHash ? tool.schemaHash.slice(0, 24) : 'n/a'}…
                        {drifted && (extra?.previousHash || draft.pinnedHashes[tool.name]) && (
                          <span className="text-[#D97706] ml-2">
                            (was {(extra?.previousHash || draft.pinnedHashes[tool.name]).slice(0, 12)}
                            …)
                          </span>
                        )}
                      </div>
                      {extra?.inputSchema && (
                        <pre className="max-h-32 overflow-auto rounded bg-white p-2 border border-[#E2E5E9] font-mono text-[11px] text-[#111318]">
                          {JSON.stringify(extra.inputSchema, null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
