import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  KeyRound,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { ActorAvatar } from './ActorAvatar';
import {
  ACTOR_ROSTER,
  MCP_PRESETS,
  MCP_VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type McpAuthType,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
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
import { makeMcpConnectorId, sanitizeMcpSlug } from '../lib/store';

const ALL_ACTORS: ActorId[] = ['elena', ...WORKER_IDS];

interface McpConnectorsPanelProps {
  connectors: McpConnectorDTO[];
  getIdToken: () => Promise<string>;
  onSaveConnector: (connector: McpConnectorDTO) => Promise<void>;
  onToggleConnectorEnabled: (connectorId: string, enabled: boolean) => Promise<void>;
  onDeleteConnector: (connectorId: string) => Promise<void>;
}

type FilterMode = 'all' | 'active' | 'attention';

interface LiveDiscoveredExtra {
  rawDescription: string;
  previousDescription?: string;
  inputSchema: Record<string, unknown>;
  driftedFromPin: boolean;
  previousHash?: string;
}

function createBlankConnector(preset?: McpPresetDefinition): McpConnectorDTO {
  return {
    id: makeMcpConnectorId(),
    name: preset?.name ?? '',
    slug: preset?.slug ?? '',
    url: preset?.url ?? 'https://',
    authType: preset?.authType ?? 'oauth',
    enabled: true,
    agentScopeMode: 'all',
    scopedActors: [...ALL_ACTORS],
    writePolicy: 'confirm',
    allowedTools: [],
    pinnedHashes: {},
    discoveredTools: [],
    oauthClientId: '',
    oauthScope: '',
    oauthRegistrationMode: 'none',
    headerNames: [],
    negotiatedProtocolVersion: '',
    serverName: '',
    serverVersion: '',
    lastDiscoveredAt: null,
  };
}

function formatHost(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return rawUrl;
  }
}

function statusMeta(
  connector: McpConnectorDTO,
  runtime?: McpConnectorRuntimeStatus,
): { label: string; colorClass: string; needsAttention: boolean } {
  const hasDrift = connector.allowedTools.some((name) => {
    const pin = connector.pinnedHashes[name];
    const disc = connector.discoveredTools.find((t) => t.name === name);
    return Boolean(pin && disc?.schemaHash && pin !== disc.schemaHash);
  });
  if (hasDrift) {
    return { label: 'Schema changed', colorClass: 'text-[#D97706]', needsAttention: true };
  }
  if (!runtime) {
    if (connector.authType === 'none') {
      return { label: 'Public', colorClass: 'text-[#16A34A]', needsAttention: false };
    }
    return { label: 'Checking…', colorClass: 'text-[#6B7280]', needsAttention: false };
  }
  switch (runtime.state) {
    case 'public':
      return { label: 'Public', colorClass: 'text-[#16A34A]', needsAttention: false };
    case 'connected':
      return { label: 'Connected', colorClass: 'text-[#16A34A]', needsAttention: false };
    case 'configured':
      return {
        label: runtime.credentialHint ? `Configured (${runtime.credentialHint})` : 'Configured',
        colorClass: 'text-[#16A34A]',
        needsAttention: false,
      };
    case 'step_up_required':
      return { label: 'Step-up needed', colorClass: 'text-[#D97706]', needsAttention: true };
    case 'expired':
      return { label: 'Token expired', colorClass: 'text-[#DC2626]', needsAttention: true };
    case 'circuit_open':
      return { label: 'Degraded', colorClass: 'text-[#DC2626]', needsAttention: true };
    default:
      return { label: 'Needs auth', colorClass: 'text-[#D97706]', needsAttention: true };
  }
}

function authModeLabel(authType: McpAuthType): string {
  switch (authType) {
    case 'oauth':
      return 'OAuth 2.1';
    case 'bearer':
      return 'Bearer';
    case 'headers':
      return 'Headers';
    default:
      return 'Public';
  }
}

function scopeSummary(c: McpConnectorDTO): string {
  if (c.agentScopeMode === 'all') return 'All agents';
  if (c.scopedActors.length === 0) return 'No agents';
  return c.scopedActors.map((id) => ACTOR_ROSTER[id].name).join(', ');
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

      // Fail-closed: keep only previously allowlisted tools that still exist & have NOT drifted.
      // Auto-select read-only tools ONLY on a connector's very first discovery if none are selected yet.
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

  // --- SUBVIEW: ADD / CONFIGURE CONNECTOR ---
  if (draft) {
    const runtime = statusData?.connectors[draft.id];
    const st = statusMeta(draft, runtime);
    const filteredTools = draft.discoveredTools.filter((t) => {
      const q = toolSearch.trim().toLowerCase();
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q);
    });
    // Cross-connector per-agent tool budget advisory (soft limit: 25 active external tools per agent)
    const effectiveConnectors = [
      ...connectors.filter((c) => c.id !== draft.id),
      draft,
    ].filter((c) => c.enabled);
    const overBudgetActors: Array<{ name: string; total: number }> = [];
    const targetActors: ActorId[] =
      draft.agentScopeMode === 'all' ? ALL_ACTORS : draft.scopedActors;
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
              onChange={(e) =>
                setDraft((prev) => (prev ? { ...prev, url: e.target.value } : prev))
              }
              className="w-full px-3 py-2 text-[13px] font-mono text-[#111318] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
            />
            <p className="mt-1 text-[12px] text-[#6B7280]">
              HTTPS public endpoints only. Requests are DNS-pinned against private/internal IPs.
            </p>
          </div>
        </div>

        {/* Section 2: Authentication */}
        <div className="py-5 border-b border-[#E2E5E9]">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[13.5px] font-medium text-[#111318]">Authentication</div>
              <p className="text-[12px] text-[#6B7280] mt-0.5">
                Credentials are stored strictly server-side ({statusData?.vaultPersistence === 'encrypted_vault' ? 'AES-256-GCM encrypted vault' : 'session-only server memory'}) and never saved in Firestore.
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Authentication mode">
            {(['oauth', 'bearer', 'headers', 'none'] as McpAuthType[]).map((mode) => {
              const active = draft.authType === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() =>
                    setDraft((prev) => (prev ? { ...prev, authType: mode } : prev))
                  }
                  className={`px-3 py-1.5 text-[12.5px] font-medium rounded-sm border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#111318] text-white border-[#111318]'
                      : 'bg-white text-[#4B5563] border-[#D1D5DB] hover:border-[#111318]'
                  }`}
                >
                  {authModeLabel(mode)}
                </button>
              );
            })}
          </div>

          {draft.authType === 'oauth' && (
            <div className="mt-4 space-y-3 rounded-md border border-[#E2E5E9] bg-[#F9FAFB] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#111318] flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    OAuth 2.1 Authorization (PKCE S256 · CIMD / DCR)
                  </div>
                  <p className="text-[12px] text-[#6B7280] mt-0.5">
                    {runtime?.state === 'connected'
                      ? `Authorized${runtime.hasRefreshToken ? ' · auto-refresh enabled' : ''}${runtime.grantedScope ? ` · scopes: ${runtime.grantedScope}` : ''}`
                      : runtime?.state === 'step_up_required'
                        ? `Additional scope required: ${runtime.requiredScope || 'upgrade'}`
                        : 'Discovers RFC 9728 / 8414 metadata automatically and opens a provider consent popup.'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => handleOAuthConnect(runtime?.requiredScope)}
                    className="px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  >
                    {authBusy
                      ? 'Authorizing…'
                      : runtime?.state === 'step_up_required'
                        ? 'Authorize Additional Scope'
                        : runtime?.state === 'connected'
                          ? 'Reconnect'
                          : 'Connect via OAuth'}
                  </button>
                  {runtime?.hasCredential && (
                    <button
                      type="button"
                      disabled={authBusy}
                      onClick={handleClearCredentials}
                      className="px-2.5 py-1.5 text-[12.5px] text-[#6B7280] hover:text-[#DC2626] border border-[#D1D5DB] bg-white rounded-sm cursor-pointer"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              </div>

              {statusData && (
                <div className="pt-2 border-t border-[#E2E5E9] space-y-1.5 text-[11.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B7280]">Redirect Callback URL</span>
                    <button
                      type="button"
                      onClick={() => copyText('callback', statusData.callbackUrl)}
                      className="inline-flex items-center gap-1 font-mono text-[#111318] hover:text-[#1D4ED8] truncate max-w-[340px] cursor-pointer"
                      title={statusData.callbackUrl}
                    >
                      <span className="truncate">{statusData.callbackUrl}</span>
                      {copiedField === 'callback' ? (
                        <Check className="w-3 h-3 text-[#16A34A] shrink-0" />
                      ) : (
                        <Copy className="w-3 h-3 text-[#9CA3AF] shrink-0" />
                      )}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#6B7280]">CIMD Client Metadata URL</span>
                    <button
                      type="button"
                      onClick={() => copyText('cimd', statusData.clientMetadataUrl)}
                      className="inline-flex items-center gap-1 font-mono text-[#111318] hover:text-[#1D4ED8] truncate max-w-[340px] cursor-pointer"
                      title={statusData.clientMetadataUrl}
                    >
                      <span className="truncate">{statusData.clientMetadataUrl}</span>
                      {copiedField === 'cimd' ? (
                        <Check className="w-3 h-3 text-[#16A34A] shrink-0" />
                      ) : (
                        <Copy className="w-3 h-3 text-[#9CA3AF] shrink-0" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowAdvancedOAuth((p) => !p)}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-[#4B5563] hover:text-[#111318] cursor-pointer"
              >
                {showAdvancedOAuth ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                Advanced / Pre-registered OAuth app
              </button>

              {showAdvancedOAuth && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[12px] font-medium text-[#374151] mb-1">
                      Client ID (optional)
                    </label>
                    <input
                      type="text"
                      maxLength={MCP_VALIDATION_LIMITS.clientIdMax}
                      placeholder="Leave blank for CIMD / DCR"
                      value={draft.oauthClientId}
                      onChange={(e) =>
                        setDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                oauthClientId: e.target.value,
                                oauthRegistrationMode: e.target.value.trim() ? 'manual' : 'none',
                              }
                            : prev,
                        )
                      }
                      className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-[#374151] mb-1">
                      Client Secret (write-only, optional)
                    </label>
                    <input
                      type="password"
                      placeholder="Only for confidential clients"
                      value={oauthClientSecretInput}
                      onChange={(e) => setOauthClientSecretInput(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[12px] font-medium text-[#374151] mb-1">
                      Requested Scopes (space-separated, optional)
                    </label>
                    <input
                      type="text"
                      maxLength={MCP_VALIDATION_LIMITS.scopeMax}
                      placeholder="Auto-discovered from server metadata if blank"
                      value={draft.oauthScope}
                      onChange={(e) =>
                        setDraft((prev) =>
                          prev ? { ...prev, oauthScope: e.target.value } : prev,
                        )
                      }
                      className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {draft.authType === 'bearer' && (
            <div className="mt-4 rounded-md border border-[#E2E5E9] bg-[#F9FAFB] p-3.5 space-y-2.5">
              {runtime?.hasCredential && (
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-[#16A34A] font-medium">
                    Token stored securely ({runtime.credentialHint || 'configured'})
                  </span>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleClearCredentials}
                    className="text-[#6B7280] hover:text-[#DC2626] cursor-pointer"
                  >
                    Clear token
                  </button>
                </div>
              )}
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  placeholder={
                    runtime?.hasCredential
                      ? 'Paste a new Bearer token to replace'
                      : 'Paste remote MCP Bearer token (write-only)'
                  }
                  value={bearerInput}
                  onChange={(e) => setBearerInput(e.target.value)}
                  className="flex-1 px-3 py-1.5 text-[13px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                />
                <button
                  type="button"
                  disabled={authBusy || !bearerInput.trim()}
                  onClick={handleSaveCredentials}
                  className="px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm disabled:opacity-50 whitespace-nowrap cursor-pointer"
                >
                  {authBusy ? 'Saving…' : 'Save token'}
                </button>
              </div>
            </div>
          )}

          {draft.authType === 'headers' && (
            <div className="mt-4 rounded-md border border-[#E2E5E9] bg-[#F9FAFB] p-3.5 space-y-2.5">
              {runtime?.hasCredential && runtime.headerNames && runtime.headerNames.length > 0 && (
                <div className="flex items-center justify-between text-[12.5px]">
                  <span className="text-[#16A34A] font-medium">
                    Configured headers: <span className="font-mono">{runtime.headerNames.join(', ')}</span>
                  </span>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleClearCredentials}
                    className="text-[#6B7280] hover:text-[#DC2626] cursor-pointer"
                  >
                    Clear headers
                  </button>
                </div>
              )}
              {headerRows.map((row, idx) => (
                <div key={idx} className="grid grid-cols-[1fr_1.4fr_auto] gap-2">
                  <input
                    type="text"
                    placeholder="Header-Name"
                    value={row.key}
                    onChange={(e) =>
                      setHeaderRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                      )
                    }
                    className="px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <input
                    type="password"
                    autoComplete="off"
                    placeholder="Secret value (write-only)"
                    value={row.value}
                    onChange={(e) =>
                      setHeaderRows((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                      )
                    }
                    className="px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <button
                    type="button"
                    aria-label="Remove header row"
                    onClick={() =>
                      setHeaderRows((prev) =>
                        prev.length > 1 ? prev.filter((_, i) => i !== idx) : [{ key: '', value: '' }],
                      )
                    }
                    className="px-2 text-[#9CA3AF] hover:text-[#DC2626] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() =>
                    setHeaderRows((prev) =>
                      prev.length < MCP_VALIDATION_LIMITS.maxHeaderNames
                        ? [...prev, { key: '', value: '' }]
                        : prev,
                    )
                  }
                  className="text-[12px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  + Add header
                </button>
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={handleSaveCredentials}
                  className="px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm disabled:opacity-50 cursor-pointer"
                >
                  {authBusy ? 'Saving…' : 'Save headers'}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Section 3: Tool Discovery, Schema Pinning & Allowlist */}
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
              onClick={() => runDiscovery(draft)}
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
                {maxOverBudgetCount} active external tools across enabled connectors. Keeping active
                MCP tools under {MCP_VALIDATION_LIMITS.softActiveToolBudgetPerAgent} per agent
                preserves crisp tool selection accuracy and lower latency.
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
                    onChange={(e) => setToolSearch(e.target.value)}
                    placeholder="Filter tools by name or description…"
                    className="w-full h-8 pl-8 pr-2.5 text-[12.5px] bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div className="flex items-center gap-2 text-[12px]">
                  <button
                    type="button"
                    onClick={() => applyBulkTools('read')}
                    className="text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    Allow Read-Only
                  </button>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={() => applyBulkTools('all')}
                    className="text-[#4B5563] hover:text-[#111318] cursor-pointer"
                  >
                    Select All
                  </button>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={() => applyBulkTools('none')}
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
                          onChange={() => toggleToolAllowed(tool.name, tool.schemaHash)}
                          className="mt-1 h-4 w-4 rounded border-[#D1D5DB] text-[#1D4ED8] cursor-pointer"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedToolName(expanded ? null : tool.name)
                          }
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[12.5px] font-medium text-[#111318] truncate">
                              {tool.name}
                            </span>
                            <div className="flex items-center gap-2 shrink-0 text-[11.5px]">
                              {drifted && (
                                <span className="font-medium text-[#D97706]">
                                  Changed — Review
                                </span>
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
                          {drifted && extra?.previousDescription !== undefined && extra.previousDescription !== (extra.rawDescription || tool.description) ? (
                            <div className="space-y-1.5 rounded border border-[#D97706]/35 bg-[#FFFBEB]/70 p-2">
                              <div className="font-medium text-[#92400E]">
                                Schema drift detected — review changes before re-pinning
                              </div>
                              <div>
                                <div className="text-[11px] font-medium text-[#6B7280]">Previous approved description</div>
                                <div className="text-[#4B5563] line-through whitespace-pre-wrap">
                                  {extra.previousDescription || '(none)'}
                                </div>
                              </div>
                              <div>
                                <div className="text-[11px] font-medium text-[#92400E]">New remote description</div>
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
                                (was {(extra?.previousHash || draft.pinnedHashes[tool.name]).slice(0, 12)}…)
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

        {/* Section 4: Write-Action Guardrail Policy */}
        <div className="py-5 border-b border-[#E2E5E9]">
          <div className="text-[13.5px] font-medium text-[#111318]">Write-action guardrail policy</div>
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

  // --- MAIN LIST VIEW ---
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
          onClick={() => openNewConnector()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Add Connector
        </button>
      </div>

      {statusData?.vaultPersistence === 'session_memory' && connectors.some((c) => c.authType !== 'none') && (
        <div className="mt-4 rounded-md border border-[#E2E5E9] bg-[#F9FAFB] px-3.5 py-2.5 text-[12px] text-[#4B5563]">
          Session-scoped credentials active — configure <span className="font-mono text-[#111318]">MCP_CREDENTIAL_KEY</span> in
          Settings &gt; Secrets to persist encrypted OAuth &amp; Bearer tokens across server restarts.
        </div>
      )}

      {statusError && (
        <p role="alert" className="mt-3 text-[12.5px] text-[#DC2626]">
          {statusError}
        </p>
      )}

      {/* Search & Filter when 4+ connectors exist */}
      {connectors.length >= 4 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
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
                onClick={() => setFilterMode(f.id)}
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

      {/* Loading State */}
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
        /* Empty State */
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
                onClick={() => openNewConnector(preset)}
                className="px-3 py-1.5 text-[12.5px] font-medium text-[#111318] bg-white hover:bg-[#F3F4F6] border border-[#D1D5DB] rounded-sm transition-colors cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => openNewConnector()}
            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add First Connector
          </button>
        </div>
      ) : (
        /* Populated State */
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
                    onClick={() => openEditConnector(connector)}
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
                      onClick={() => void onToggleConnectorEnabled(connector.id, !connector.enabled)}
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
                      onClick={() => openEditConnector(connector)}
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
