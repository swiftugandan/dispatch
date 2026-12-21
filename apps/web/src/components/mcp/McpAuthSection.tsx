import { Check, ChevronDown, ChevronRight, Copy, KeyRound, Trash2 } from 'lucide-react';
import {
  MCP_VALIDATION_LIMITS,
  type McpAuthType,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
  type McpStatusResponse,
} from '@dispatch/contracts';
import { authModeLabel } from './mcpHelpers';

interface McpAuthSectionProps {
  draft: McpConnectorDTO;
  runtime?: McpConnectorRuntimeStatus;
  statusData: McpStatusResponse | null;
  bearerInput: string;
  headerRows: Array<{ key: string; value: string }>;
  showAdvancedOAuth: boolean;
  oauthClientSecretInput: string;
  authBusy: boolean;
  copiedField: string | null;
  onChangeDraft: (updater: (prev: McpConnectorDTO | null) => McpConnectorDTO | null) => void;
  onChangeBearerInput: (val: string) => void;
  onChangeHeaderRows: (
    updater: (
      prev: Array<{ key: string; value: string }>,
    ) => Array<{ key: string; value: string }>,
  ) => void;
  onToggleAdvancedOAuth: () => void;
  onChangeOAuthClientSecret: (val: string) => void;
  onCopyText: (field: string, value: string) => void;
  onOAuthConnect: (extraScopes?: string) => Promise<void>;
  onSaveCredentials: () => Promise<void>;
  onClearCredentials: () => Promise<void>;
}

export function McpAuthSection({
  draft,
  runtime,
  statusData,
  bearerInput,
  headerRows,
  showAdvancedOAuth,
  oauthClientSecretInput,
  authBusy,
  copiedField,
  onChangeDraft,
  onChangeBearerInput,
  onChangeHeaderRows,
  onToggleAdvancedOAuth,
  onChangeOAuthClientSecret,
  onCopyText,
  onOAuthConnect,
  onSaveCredentials,
  onClearCredentials,
}: McpAuthSectionProps) {
  return (
    <div className="py-5 border-b border-[#E2E5E9]">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[13.5px] font-medium text-[#111318]">Authentication</div>
          <p className="text-[12px] text-[#6B7280] mt-0.5">
            Credentials are stored strictly server-side in PostgreSQL (
            {statusData?.vaultPersistence === 'encrypted_vault'
              ? 'AES-256-GCM encrypted vault'
              : 'session-only server memory'}
            ) and never exposed to the browser.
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
              onClick={() => onChangeDraft((prev) => (prev ? { ...prev, authType: mode } : prev))}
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
                onClick={() => void onOAuthConnect(runtime?.requiredScope)}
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
                  onClick={() => void onClearCredentials()}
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
                  onClick={() => onCopyText('callback', statusData.callbackUrl)}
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
                  onClick={() => onCopyText('cimd', statusData.clientMetadataUrl)}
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
            onClick={onToggleAdvancedOAuth}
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
                    onChangeDraft((prev) =>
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
                  onChange={(e) => onChangeOAuthClientSecret(e.target.value)}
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
                    onChangeDraft((prev) => (prev ? { ...prev, oauthScope: e.target.value } : prev))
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
                onClick={() => void onClearCredentials()}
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
              onChange={(e) => onChangeBearerInput(e.target.value)}
              className="flex-1 px-3 py-1.5 text-[13px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
            />
            <button
              type="button"
              disabled={authBusy || !bearerInput.trim()}
              onClick={() => void onSaveCredentials()}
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
                Configured headers:{' '}
                <span className="font-mono">{runtime.headerNames.join(', ')}</span>
              </span>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void onClearCredentials()}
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
                  onChangeHeaderRows((prev) =>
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
                  onChangeHeaderRows((prev) =>
                    prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                  )
                }
                className="px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-[#D1D5DB] rounded-sm focus:outline-none focus:border-[#1D4ED8]"
              />
              <button
                type="button"
                aria-label="Remove header row"
                onClick={() =>
                  onChangeHeaderRows((prev) =>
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
                onChangeHeaderRows((prev) =>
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
              onClick={() => void onSaveCredentials()}
              className="px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-sm disabled:opacity-50 cursor-pointer"
            >
              {authBusy ? 'Saving…' : 'Save headers'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
