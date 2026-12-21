import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, ShieldCheck, Trash2 } from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import { McpAuthSection } from './mcp/McpAuthSection';
import { McpToolAllowlistSection } from './mcp/McpToolAllowlistSection';
import { McpConnectorListView } from './mcp/McpConnectorListView';
import {
  ALL_ACTORS,
  createBlankConnector,
  statusMeta,
  type FilterMode,
  type LiveDiscoveredExtra,
} from './mcp/mcpHelpers';
import {
  ACTOR_ROSTER,
  MCP_PRESETS,
  MCP_VALIDATION_LIMITS,
  type McpConnectorDTO,
  type McpDiscoverResponse,
  type McpPresetDefinition,
  type McpStatusResponse,
  type McpWritePolicy,
} from '../shared/types';
import {
  disconnectMcpOAuth,
  discoverMcpConnectorTools,
  fetchMcpStatus,
  openMcpOAuthPopup,
  saveMcpConnectorCredentials,
  startMcpOAuth,
} from '../lib/mcpApi';
import { sanitizeMcpSlug } from '../lib/store';

interface McpConnectorsPanelProps {
  connectors: McpConnectorDTO[];
  getIdToken: () => Promise<string>;
  onSaveConnector: (connector: McpConnectorDTO) => Promise<void>;
  onToggleConnectorEnabled: (connectorId: string, enabled: boolean) => Promise<void>;
  onDeleteConnector: (connectorId: string) => Promise<void>;
}

export function McpConnectorsPanel({
  connectors,
  getIdToken,
  onSaveConnector,
  onToggleConnectorEnabled,
  onDeleteConnector,
}: McpConnectorsPanelProps) {
  const [statusData, setStatusData] = useState<McpStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');

  // Drill-in editor state
  const [draft, setDraft] = useState<McpConnectorDTO | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Credential write-only inputs (never populated from server)
  const [bearerInput, setBearerInput] = useState('');
  const [headerRows, setHeaderRows] = useState<Array<{ key: string; value: string }>>([
    { key: 'X-API-Key', value: '' },
  ]);
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(false);
  const [oauthClientSecretInput, setOauthClientSecretInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Tool discovery & inspector state
  const [discovering, setDiscovering] = useState(false);
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [liveExtras, setLiveExtras] = useState<Record<string, LiveDiscoveredExtra>>({});
  const [toolSearch, setToolSearch] = useState('');
  const [expandedToolName, setExpandedToolName] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError(null);
    try {
      const token = await getIdToken();
      const list = connectors.map((c) => ({ id: c.id, authType: c.authType }));
      if (draft && !list.some((item) => item.id === draft.id)) {
        list.push({ id: draft.id, authType: draft.authType });
      }
      const res = await fetchMcpStatus(token, list);
      setStatusData(res);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Could not fetch connector status.');
    } finally {
      setLoadingStatus(false);
    }
  }, [connectors, draft, getIdToken]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const openNewConnector = (preset?: McpPresetDefinition) => {
    const fresh = createBlankConnector(preset);
    setDraft(fresh);
    setIsNewDraft(true);
    setSlugTouched(Boolean(preset));
    setBearerInput('');
    setHeaderRows([{ key: 'X-API-Key', value: '' }]);
    setOauthClientSecretInput('');
    setShowAdvancedOAuth(false);
    setEditorError(null);
    setEditorNotice(null);
    setConfirmDelete(false);
    setLastLatencyMs(null);
    setLiveExtras({});
    setToolSearch('');
    setExpandedToolName(null);
  };

  const openEditConnector = (connector: McpConnectorDTO) => {
    setDraft({
      ...connector,
      scopedActors: [...connector.scopedActors],
      allowedTools: [...connector.allowedTools],
      pinnedHashes: { ...connector.pinnedHashes },
      discoveredTools: [...connector.discoveredTools],
      headerNames: [...connector.headerNames],
    });
    setIsNewDraft(false);
    setSlugTouched(true);
    setBearerInput('');
    setHeaderRows(
      connector.headerNames.length > 0
        ? connector.headerNames.map((k) => ({ key: k, value: '' }))
        : [{ key: 'X-API-Key', value: '' }],
    );
    setOauthClientSecretInput('');
    setShowAdvancedOAuth(Boolean(connector.oauthClientId));
    setEditorError(null);
    setEditorNotice(null);
    setConfirmDelete(false);
    setLastLatencyMs(null);
    setLiveExtras({});
    setToolSearch('');
    setExpandedToolName(null);
  };

  const closeEditor = () => {
    setDraft(null);
    setEditorError(null);
    setEditorNotice(null);
    setConfirmDelete(false);
  };

  const copyText = (field: string, value: string) => {
    if (!value) return;
    void navigator.clipboard?.writeText(value);
    setCopiedField(field);
    window.setTimeout(() => setCopiedField((cur) => (cur === field ? null : cur)), 1800);
  };

  const handleSaveCredentials = async () => {
    if (!draft) return;
    setAuthBusy(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const token = await getIdToken();
      if (draft.authType === 'bearer') {
        if (!bearerInput.trim()) {
          setEditorError('Enter a Bearer token before saving.');
          setAuthBusy(false);
          return;
        }
        await saveMcpConnectorCredentials(token, {
          connectorId: draft.id,
          authType: 'bearer',
          bearerToken: bearerInput.trim(),
        });
        setBearerInput('');
        setEditorNotice('Bearer token saved securely on the server.');
      } else if (draft.authType === 'headers') {
        const map: Record<string, string> = {};
        for (const row of headerRows) {
          const k = row.key.trim();
          const v = row.value.trim();
          if (k && v) map[k] = v;
        }
        if (Object.keys(map).length === 0) {
          setEditorError('Provide at least one header name and value.');
          setAuthBusy(false);
          return;
        }
        await saveMcpConnectorCredentials(token, {
          connectorId: draft.id,
          authType: 'headers',
          headers: map,
        });
        setDraft((prev) => (prev ? { ...prev, headerNames: Object.keys(map) } : prev));
        setHeaderRows(Object.keys(map).map((k) => ({ key: k, value: '' })));
        setEditorNotice('Custom headers saved securely on the server.');
      }
      await refreshStatus();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not save credentials.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleClearCredentials = async () => {
    if (!draft) return;
    setAuthBusy(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const token = await getIdToken();
      if (draft.authType === 'oauth') {
        await disconnectMcpOAuth(token, draft.id);
      } else {
        await saveMcpConnectorCredentials(token, {
          connectorId: draft.id,
          authType: draft.authType,
          clear: true,
        });
      }
      setEditorNotice('Stored credentials cleared from server vault.');
      await refreshStatus();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not clear credentials.');
    } finally {
      setAuthBusy(false);
    }
  };

  const runDiscovery = async (targetDraft: McpConnectorDTO) => {
    setDiscovering(true);
    setEditorError(null);
    try {
      const token = await getIdToken();
      const result: McpDiscoverResponse = await discoverMcpConnectorTools(token, targetDraft);
      setLastLatencyMs(result.latencyMs);
      const prevDescByName = new Map(
        targetDraft.discoveredTools.map((t) => [t.name, t.description]),
      );
      const extras: Record<string, LiveDiscoveredExtra> = {};
      const compactTools = result.tools.map((t) => {
        extras[t.name] = {
          rawDescription: t.rawDescription,
          previousDescription: prevDescByName.get(t.name),
          inputSchema: t.inputSchema,
          driftedFromPin: t.driftedFromPin,
          previousHash: t.previousHash,
        };
        return {
          name: t.name,
          description: t.description,
          riskClass: t.riskClass,
          schemaHash: t.schemaHash,
          readOnlyHint: t.readOnlyHint,
          destructiveHint: t.destructiveHint,
        };
      });
      setLiveExtras(extras);

      const driftedNames = new Set(result.tools.filter((t) => t.driftedFromPin).map((t) => t.name));
      const existingAllowed = targetDraft.allowedTools.filter(
        (name) => compactTools.some((t) => t.name === name) && !driftedNames.has(name),
      );
      const isFirstDiscovery = !targetDraft.lastDiscoveredAt;
      const nextAllowed =
        isFirstDiscovery && existingAllowed.length === 0
          ? compactTools.filter((t) => t.riskClass === 'read').map((t) => t.name)
          : existingAllowed;

      const nextPins: Record<string, string> = { ...targetDraft.pinnedHashes };
      for (const name of nextAllowed) {
        const found = compactTools.find((t) => t.name === name);
        if (found?.schemaHash && !driftedNames.has(name)) {
          nextPins[name] = found.schemaHash;
        }
      }

      setDraft((prev) =>
        prev
          ? {
              ...prev,
              discoveredTools: compactTools,
              allowedTools: nextAllowed,
              pinnedHashes: nextPins,
              negotiatedProtocolVersion: result.negotiatedProtocolVersion,
              serverName: result.serverName,
              serverVersion: result.serverVersion,
              lastDiscoveredAt: new Date().toISOString(),
            }
          : prev,
      );

      if (driftedNames.size > 0) {
        setEditorNotice(
          `Discovered ${compactTools.length} tools. ${driftedNames.size} tool(s) had schema changes and were quarantined for review.`,
        );
      } else {
        setEditorNotice(
          `Discovered ${compactTools.length} tool${compactTools.length === 1 ? '' : 's'} in ${result.latencyMs}ms.`,
        );
      }
      await refreshStatus();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Discovery failed.');
    } finally {
      setDiscovering(false);
    }
  };

  const handleOAuthConnect = async (extraScopes?: string) => {
    if (!draft) return;
    if (!draft.url.trim().startsWith('https://')) {
      setEditorError('Enter a valid https:// MCP endpoint URL before connecting OAuth.');
      return;
    }
    setAuthBusy(true);
    setEditorError(null);
    setEditorNotice(null);
    try {
      const token = await getIdToken();
      const started = await startMcpOAuth(token, {
        connectorId: draft.id,
        url: draft.url.trim(),
        oauthClientId: draft.oauthClientId.trim() || undefined,
        oauthClientSecret: oauthClientSecretInput.trim() || undefined,
        oauthScope: draft.oauthScope.trim() || undefined,
        extraScopes,
        oauthRegistrationMode: draft.oauthRegistrationMode,
      });

      const updatedDraft: McpConnectorDTO = {
        ...draft,
        oauthClientId: started.clientId || draft.oauthClientId,
        oauthRegistrationMode: started.registrationMode,
        oauthScope: started.scope || draft.oauthScope,
      };
      setDraft(updatedDraft);
      setOauthClientSecretInput('');

      const popupOutcome = await openMcpOAuthPopup({
        authorizeUrl: started.authorizeUrl,
        connectorId: draft.id,
        checkConnectedAfterClose: async () => {
          const freshToken = await getIdToken();
          const st = await fetchMcpStatus(freshToken, [{ id: draft.id, authType: 'oauth' }]);
          setStatusData(st);
          return st.connectors[draft.id]?.state === 'connected';
        },
      });

      if (!popupOutcome.ok) {
        setEditorError(popupOutcome.error || 'OAuth authorization did not complete.');
      } else {
        setEditorNotice('OAuth 2.1 authorized. Running tool discovery…');
        await refreshStatus();
        await runDiscovery(updatedDraft);
      }
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not start OAuth 2.1 flow.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      setEditorError('Connector name is required.');
      return;
    }
    if (!draft.url.trim().startsWith('https://')) {
      setEditorError('Endpoint URL must start with https://.');
      return;
    }
    setSaving(true);
    setEditorError(null);
    try {
      const toSave: McpConnectorDTO = {
        ...draft,
        slug: sanitizeMcpSlug(draft.slug || draft.name),
      };
      await onSaveConnector(toSave);
      closeEditor();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not save connector.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const token = await getIdToken();
      await disconnectMcpOAuth(token, draft.id).catch(() => {});
      await onDeleteConnector(draft.id);
      closeEditor();
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Could not delete connector.');
      setSaving(false);
    }
  };

  const toggleToolAllowed = (toolName: string, schemaHash: string) => {
    if (!draft) return;
    const isAllowed = draft.allowedTools.includes(toolName);
    const nextAllowed = isAllowed
      ? draft.allowedTools.filter((t) => t !== toolName)
      : [...draft.allowedTools, toolName];
    const nextPins = { ...draft.pinnedHashes };
    if (!isAllowed && schemaHash) {
      nextPins[toolName] = schemaHash;
      setLiveExtras((prev) => {
        if (!prev[toolName]) return prev;
        return {
          ...prev,
          [toolName]: { ...prev[toolName], driftedFromPin: false },
        };
      });
    }
    setDraft({ ...draft, allowedTools: nextAllowed, pinnedHashes: nextPins });
  };

  const applyBulkTools = (mode: 'read' | 'all' | 'none') => {
    if (!draft) return;
    if (mode === 'none') {
      setDraft({ ...draft, allowedTools: [] });
      return;
    }
    const target =
      mode === 'read'
        ? draft.discoveredTools.filter((t) => t.riskClass === 'read')
        : draft.discoveredTools;
    const nextPins = { ...draft.pinnedHashes };
    for (const t of target) {
      if (t.schemaHash) nextPins[t.name] = t.schemaHash;
    }
    setDraft({
      ...draft,
      allowedTools: target.map((t) => t.name),
      pinnedHashes: nextPins,
    });
  };

  const filteredConnectors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return connectors.filter((c) => {
      const runtime = statusData?.connectors[c.id];
      const meta = statusMeta(c, runtime);
      if (filterMode === 'active' && !c.enabled) return false;
      if (filterMode === 'attention' && !meta.needsAttention) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.url.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        c.discoveredTools.some((t) => t.name.toLowerCase().includes(q))
      );
    });
  }, [connectors, filterMode, searchQuery, statusData]);

  if (draft) {
    const runtime = statusData?.connectors[draft.id];
    const st = statusMeta(draft, runtime);

    return (
      <div>
        <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E2E5E9]">
          <button
            type="button"
            onClick={closeEditor}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#4B5563] hover:text-[#111318] cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            All connectors
          </button>
          <span className={`text-[12.5px] font-medium ${st.colorClass}`}>{st.label}</span>
        </div>

        <div className="mt-5">
          <h3 className="font-display text-[16px] font-semibold text-[#111318]">
            {isNewDraft ? 'Add Streamable HTTP MCP Connector' : draft.name || 'Configure Connector'}
          </h3>
          <p className="mt-1 text-[13px] text-[#6B7280]">
            Connect a remote MCP server over Streamable HTTP, verify its tools with SHA-256 schema
            pinning, and control which agents can invoke it.
          </p>
        </div>

        {isNewDraft && (
          <div className="mt-4 pb-4 border-b border-[#E2E5E9]">
            <div className="text-[12px] font-medium text-[#4B5563] mb-2">Quick-start presets</div>
            <div className="flex flex-wrap gap-2">
              {MCP_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            name: preset.name,
                            slug: preset.slug,
                            url: preset.url,
                            authType: preset.authType,
                          }
                        : prev,
                    );
                    setSlugTouched(true);
                  }}
                  className="px-2.5 py-1.5 text-[12.5px] font-medium text-[#111318] bg-[#F6F7F8] hover:bg-[#ECEEF1] border border-[#E2E5E9] rounded-sm transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Section 1: Endpoint & Identity */}
        <div className="mt-5 pb-5 border-b border-[#E2E5E9] space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="mcp-name"
                className="block text-[13px] font-medium text-[#111318] mb-1.5"
              >
                Connector name
              </label>
              <input
                id="mcp-name"
                type="text"
                maxLength={MCP_VALIDATION_LIMITS.nameMax}
                placeholder="e.g. Linear Workspace"
                value={draft.name}
                onChange={(e) => {
                  const nextName = e.target.value;
                  setDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          name: nextName,
                          slug: slugTouched ? prev.slug : sanitizeMcpSlug(nextName),
                        }
                      : prev,
                  );
                }}
                className="w-full px-3 py-2 text-[13.5px] text-[#111318] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label
                htmlFor="mcp-slug"
                className="block text-[13px] font-medium text-[#111318] mb-1.5"
              >
                Tool namespace prefix
              </label>
              <div className="flex items-center">
                <span className="px-2.5 py-2 text-[12.5px] font-mono text-[#6B7280] bg-[#F6F7F8] border border-r-0 border-[#D1D5DB] rounded-l-sm">
                  mcp_
                </span>
                <input
                  id="mcp-slug"
                  type="text"
                  maxLength={MCP_VALIDATION_LIMITS.slugMax}
                  placeholder="linear"
                  value={draft.slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            slug: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''),
                          }
                        : prev,
                    );
                  }}
                  className="flex-1 min-w-0 px-2.5 py-2 text-[13px] font-mono text-[#111318] bg-white border border-[#D1D5DB] rounded-r-sm focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor="mcp-url"
              className="block text-[13px] font-medium text-[#111318] mb-1.5"
            >
              Streamable HTTP endpoint URL
            </label>
            <input
              id="mcp-url"
              type="url"
              maxLength={MCP_VALIDATION_LIMITS.urlMax}
              placeholder="https://mcp.example.com/mcp"
              value={draft.url}
              onChange={(e) => setDraft((prev) => (prev ? { ...prev, url: e.target.value } : prev))}
              className="w-full px-3 py-2 text-[13px] font-mono text-[#111318] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
            />
            <p className="mt-1 text-[12px] text-[#6B7280]">
              HTTPS public endpoints only. Requests are DNS-pinned against private/internal IPs.
            </p>
          </div>
        </div>

        {/* Section 2: Authentication */}
        <McpAuthSection
          draft={draft}
          runtime={runtime}
          statusData={statusData}
          bearerInput={bearerInput}
          headerRows={headerRows}
          showAdvancedOAuth={showAdvancedOAuth}
          oauthClientSecretInput={oauthClientSecretInput}
          authBusy={authBusy}
          copiedField={copiedField}
          onChangeDraft={setDraft}
          onChangeBearerInput={setBearerInput}
          onChangeHeaderRows={setHeaderRows}
          onToggleAdvancedOAuth={() => setShowAdvancedOAuth((p) => !p)}
          onChangeOAuthClientSecret={setOauthClientSecretInput}
          onCopyText={copyText}
          onOAuthConnect={handleOAuthConnect}
          onSaveCredentials={handleSaveCredentials}
          onClearCredentials={handleClearCredentials}
        />

        {/* Section 3: Tool Allowlist & Schema Pinning */}
        <McpToolAllowlistSection
          draft={draft}
          connectors={connectors}
          discovering={discovering}
          lastLatencyMs={lastLatencyMs}
          liveExtras={liveExtras}
          toolSearch={toolSearch}
          expandedToolName={expandedToolName}
          onRunDiscovery={runDiscovery}
          onChangeToolSearch={setToolSearch}
          onToggleExpandTool={setExpandedToolName}
          onToggleToolAllowed={toggleToolAllowed}
          onApplyBulkTools={applyBulkTools}
        />

        {/* Section 4: Write-Action Guardrail Policy */}
        <div className="py-5 border-b border-[#E2E5E9]">
          <div className="text-[13.5px] font-medium text-[#111318]">
            Write-action guardrail policy
          </div>
          <p className="text-[12px] text-[#6B7280] mt-0.5">
            Controls how agents invoke allowlisted tools classified as Write or Destructive.
          </p>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: 'confirm',
                  title: 'Confirm before writes',
                  desc: 'Recommended. Pauses for inline approval.',
                },
                {
                  id: 'block',
                  title: 'Block all writes',
                  desc: 'Strict read-only enforcement.',
                },
                {
                  id: 'allow',
                  title: 'Allow writes automatically',
                  desc: 'Trusted servers only. No prompt.',
                },
              ] as Array<{ id: McpWritePolicy; title: string; desc: string }>
            ).map((opt) => {
              const active = draft.writePolicy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setDraft((prev) => (prev ? { ...prev, writePolicy: opt.id } : prev))
                  }
                  className={`p-3 rounded-md border text-left transition-colors cursor-pointer ${
                    active
                      ? 'border-[#1D4ED8] bg-[#EFF6FF]/60'
                      : 'border-[#E2E5E9] bg-white hover:border-[#9CA3AF]'
                  }`}
                >
                  <div className="text-[12.5px] font-semibold text-[#111318]">{opt.title}</div>
                  <div className="text-[11.5px] text-[#6B7280] mt-0.5">{opt.desc}</div>
                </button>
              );
            })}
          </div>
          {draft.writePolicy === 'allow' && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-[#D97706]/40 bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Automatic writes enabled: scoped agents will execute allowlisted write and
                destructive tools on this server without pausing for operator approval. Only enable
                this on trusted servers with least-privilege credentials.
              </span>
            </div>
          )}
        </div>

        {/* Section 5: Per-Agent Scoping */}
        <div className="py-5 border-b border-[#E2E5E9]">
          <div className="text-[13.5px] font-medium text-[#111318]">Agent access scoping</div>
          <p className="text-[12px] text-[#6B7280] mt-0.5">
            Choose whether every agent or only specific specialists can invoke this connector.
          </p>
          <div className="mt-3 flex items-center gap-4 text-[13px]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="mcp-scope-mode"
                checked={draft.agentScopeMode === 'all'}
                onChange={() =>
                  setDraft((prev) =>
                    prev ? { ...prev, agentScopeMode: 'all', scopedActors: [...ALL_ACTORS] } : prev,
                  )
                }
              />
              <span>All workspace agents</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="mcp-scope-mode"
                checked={draft.agentScopeMode === 'selected'}
                onChange={() =>
                  setDraft((prev) => (prev ? { ...prev, agentScopeMode: 'selected' } : prev))
                }
              />
              <span>Selected agents only</span>
            </label>
          </div>

          {draft.agentScopeMode === 'selected' && (
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ALL_ACTORS.map((actorId) => {
                const actor = ACTOR_ROSTER[actorId];
                const checked = draft.scopedActors.includes(actorId);
                return (
                  <label
                    key={actorId}
                    className="flex items-center gap-2.5 px-3 py-2 rounded-md border border-[#E2E5E9] bg-white hover:bg-[#F9FAFB] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setDraft((prev) => {
                          if (!prev) return prev;
                          const next = prev.scopedActors.includes(actorId)
                            ? prev.scopedActors.filter((id) => id !== actorId)
                            : [...prev.scopedActors, actorId];
                          return { ...prev, scopedActors: next };
                        })
                      }
                      className="h-4 w-4 rounded border-[#D1D5DB] text-[#1D4ED8]"
                    />
                    <ActorAvatar actorId={actorId} size="xs" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[#111318]">{actor.name}</div>
                      <div className="text-[11px] text-[#6B7280] truncate">{actor.role}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* Feedback & Actions */}
        {editorError && (
          <p role="alert" className="mt-4 text-[12.5px] text-[#DC2626]">
            {editorError}
          </p>
        )}
        {editorNotice && (
          <p className="mt-4 text-[12.5px] text-[#16A34A] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            {editorNotice}
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          {!isNewDraft ? (
            !confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#6B7280] hover:text-[#DC2626] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete connector
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDeleteDraft}
                  className="px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-sm cursor-pointer disabled:opacity-50"
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="text-[12.5px] text-[#6B7280] hover:text-[#111318] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={closeEditor}
              className="px-3.5 py-2 text-[13px] text-[#4B5563] hover:text-[#111318] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveDraft}
              className="px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {saving ? 'Saving…' : isNewDraft ? 'Save connector' : 'Save changes'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <McpConnectorListView
      connectors={connectors}
      filteredConnectors={filteredConnectors}
      statusData={statusData}
      loadingStatus={loadingStatus}
      statusError={statusError}
      searchQuery={searchQuery}
      filterMode={filterMode}
      onChangeSearch={setSearchQuery}
      onChangeFilter={setFilterMode}
      onOpenNew={openNewConnector}
      onOpenEdit={openEditConnector}
      onToggleEnabled={onToggleConnectorEnabled}
    />
  );
}
