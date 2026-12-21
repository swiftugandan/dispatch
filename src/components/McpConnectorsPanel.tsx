import { useCallback, useEffect, useMemo, useState } from 'react';
import { McpConnectorEditorView } from './mcp/McpConnectorEditorView';
import { McpConnectorListView } from './mcp/McpConnectorListView';
import {
  createBlankConnector,
  statusMeta,
  type FilterMode,
  type LiveDiscoveredExtra,
} from './mcp/mcpHelpers';
import type {
  McpConnectorDTO,
  McpDiscoverResponse,
  McpPresetDefinition,
  McpStatusResponse,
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

  const [draft, setDraft] = useState<McpConnectorDTO | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorNotice, setEditorNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [bearerInput, setBearerInput] = useState('');
  const [headerRows, setHeaderRows] = useState<Array<{ key: string; value: string }>>([
    { key: 'X-API-Key', value: '' },
  ]);
  const [showAdvancedOAuth, setShowAdvancedOAuth] = useState(false);
  const [oauthClientSecretInput, setOauthClientSecretInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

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
    setDraft(createBlankConnector(preset));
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

      setEditorNotice(
        driftedNames.size > 0
          ? `Discovered ${compactTools.length} tools. ${driftedNames.size} tool(s) had schema changes and were quarantined for review.`
          : `Discovered ${compactTools.length} tool${compactTools.length === 1 ? '' : 's'} in ${result.latencyMs}ms.`,
      );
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
      await onSaveConnector({
        ...draft,
        slug: sanitizeMcpSlug(draft.slug || draft.name),
      });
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
      setLiveExtras((prev) =>
        prev[toolName]
          ? { ...prev, [toolName]: { ...prev[toolName], driftedFromPin: false } }
          : prev,
      );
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
    return (
      <McpConnectorEditorView
        draft={draft}
        isNewDraft={isNewDraft}
        slugTouched={slugTouched}
        connectors={connectors}
        runtime={statusData?.connectors[draft.id]}
        statusData={statusData}
        bearerInput={bearerInput}
        headerRows={headerRows}
        showAdvancedOAuth={showAdvancedOAuth}
        oauthClientSecretInput={oauthClientSecretInput}
        authBusy={authBusy}
        copiedField={copiedField}
        discovering={discovering}
        lastLatencyMs={lastLatencyMs}
        liveExtras={liveExtras}
        toolSearch={toolSearch}
        expandedToolName={expandedToolName}
        saving={saving}
        editorError={editorError}
        editorNotice={editorNotice}
        confirmDelete={confirmDelete}
        onChangeDraft={setDraft}
        onMarkSlugTouched={() => setSlugTouched(true)}
        onChangeBearerInput={setBearerInput}
        onChangeHeaderRows={setHeaderRows}
        onToggleAdvancedOAuth={() => setShowAdvancedOAuth((p) => !p)}
        onChangeOAuthClientSecret={setOauthClientSecretInput}
        onCopyText={copyText}
        onOAuthConnect={handleOAuthConnect}
        onSaveCredentials={handleSaveCredentials}
        onClearCredentials={handleClearCredentials}
        onRunDiscovery={runDiscovery}
        onChangeToolSearch={setToolSearch}
        onToggleExpandTool={setExpandedToolName}
        onToggleToolAllowed={toggleToolAllowed}
        onApplyBulkTools={applyBulkTools}
        onSetConfirmDelete={setConfirmDelete}
        onSaveDraft={handleSaveDraft}
        onDeleteDraft={handleDeleteDraft}
        onClose={closeEditor}
      />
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
