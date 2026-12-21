import type { Dispatch, SetStateAction } from 'react';
import { AlertTriangle, ArrowLeft, ShieldCheck, Trash2 } from 'lucide-react';
import { ActorAvatar } from '../ActorAvatar';
import {
  ACTOR_ROSTER,
  MCP_PRESETS,
  MCP_VALIDATION_LIMITS,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
  type McpStatusResponse,
  type McpWritePolicy,
} from '@dispatch/contracts';
import { sanitizeMcpSlug } from '../../lib/store';
import { McpAuthSection } from './McpAuthSection';
import { McpToolAllowlistSection } from './McpToolAllowlistSection';
import { ALL_ACTORS, statusMeta, type LiveDiscoveredExtra } from './mcpHelpers';

interface McpConnectorEditorViewProps {
  draft: McpConnectorDTO;
  isNewDraft: boolean;
  slugTouched: boolean;
  connectors: McpConnectorDTO[];
  runtime?: McpConnectorRuntimeStatus;
  statusData: McpStatusResponse | null;
  bearerInput: string;
  headerRows: Array<{ key: string; value: string }>;
  showAdvancedOAuth: boolean;
  oauthClientSecretInput: string;
  authBusy: boolean;
  copiedField: string | null;
  discovering: boolean;
  lastLatencyMs: number | null;
  liveExtras: Record<string, LiveDiscoveredExtra>;
  toolSearch: string;
  expandedToolName: string | null;
  saving: boolean;
  editorError: string | null;
  editorNotice: string | null;
  confirmDelete: boolean;
  onChangeDraft: Dispatch<SetStateAction<McpConnectorDTO | null>>;
  onMarkSlugTouched: () => void;
  onChangeBearerInput: (val: string) => void;
  onChangeHeaderRows: Dispatch<SetStateAction<Array<{ key: string; value: string }>>>;
  onToggleAdvancedOAuth: () => void;
  onChangeOAuthClientSecret: (val: string) => void;
  onCopyText: (field: string, value: string) => void;
  onOAuthConnect: (extraScopes?: string) => Promise<void>;
  onSaveCredentials: () => Promise<void>;
  onClearCredentials: () => Promise<void>;
  onRunDiscovery: (draft: McpConnectorDTO) => Promise<void>;
  onChangeToolSearch: (val: string) => void;
  onToggleExpandTool: (toolName: string | null) => void;
  onToggleToolAllowed: (toolName: string, schemaHash: string) => void;
  onApplyBulkTools: (mode: 'read' | 'all' | 'none') => void;
  onSetConfirmDelete: (val: boolean) => void;
  onSaveDraft: () => Promise<void>;
  onDeleteDraft: () => Promise<void>;
  onClose: () => void;
}

export function McpConnectorEditorView({
  draft,
  isNewDraft,
  slugTouched,
  connectors,
  runtime,
  statusData,
  bearerInput,
  headerRows,
  showAdvancedOAuth,
  oauthClientSecretInput,
  authBusy,
  copiedField,
  discovering,
  lastLatencyMs,
  liveExtras,
  toolSearch,
  expandedToolName,
  saving,
  editorError,
  editorNotice,
  confirmDelete,
  onChangeDraft,
  onMarkSlugTouched,
  onChangeBearerInput,
  onChangeHeaderRows,
  onToggleAdvancedOAuth,
  onChangeOAuthClientSecret,
  onCopyText,
  onOAuthConnect,
  onSaveCredentials,
  onClearCredentials,
  onRunDiscovery,
  onChangeToolSearch,
  onToggleExpandTool,
  onToggleToolAllowed,
  onApplyBulkTools,
  onSetConfirmDelete,
  onSaveDraft,
  onDeleteDraft,
  onClose,
}: McpConnectorEditorViewProps) {
  const st = statusMeta(draft, runtime);

  return (
    <div>
      <div className="flex items-center justify-between gap-4 pb-4 border-b border-[#E2E5E9]">
        <button
          type="button"
          onClick={onClose}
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
                  onChangeDraft((prev) =>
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
                  onMarkSlugTouched();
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
                onChangeDraft((prev) =>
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
                  onMarkSlugTouched();
                  onChangeDraft((prev) =>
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
            onChange={(e) => onChangeDraft((prev) => (prev ? { ...prev, url: e.target.value } : prev))}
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
        onChangeDraft={onChangeDraft}
        onChangeBearerInput={onChangeBearerInput}
        onChangeHeaderRows={onChangeHeaderRows}
        onToggleAdvancedOAuth={onToggleAdvancedOAuth}
        onChangeOAuthClientSecret={onChangeOAuthClientSecret}
        onCopyText={onCopyText}
        onOAuthConnect={onOAuthConnect}
        onSaveCredentials={onSaveCredentials}
        onClearCredentials={onClearCredentials}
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
        onRunDiscovery={onRunDiscovery}
        onChangeToolSearch={onChangeToolSearch}
        onToggleExpandTool={onToggleExpandTool}
        onToggleToolAllowed={onToggleToolAllowed}
        onApplyBulkTools={onApplyBulkTools}
      />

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
                  onChangeDraft((prev) => (prev ? { ...prev, writePolicy: opt.id } : prev))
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
              Automatic writes enabled: scoped agents will execute allowlisted write and destructive
              tools on this server without pausing for operator approval. Only enable this on
              trusted servers with least-privilege credentials.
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
                onChangeDraft((prev) =>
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
                onChangeDraft((prev) => (prev ? { ...prev, agentScopeMode: 'selected' } : prev))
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
                      onChangeDraft((prev) => {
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
              onClick={() => onSetConfirmDelete(true)}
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
                onClick={() => void onDeleteDraft()}
                className="px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-sm cursor-pointer disabled:opacity-50"
              >
                Confirm delete
              </button>
              <button
                type="button"
                onClick={() => onSetConfirmDelete(false)}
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
            onClick={onClose}
            className="px-3.5 py-2 text-[13px] text-[#4B5563] hover:text-[#111318] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onSaveDraft()}
            className="px-4 py-2 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            {saving ? 'Saving…' : isNewDraft ? 'Save connector' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}
