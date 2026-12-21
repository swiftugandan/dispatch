import type {
  McpApprovalAction,
  McpAuthType,
  McpConnectorDTO,
  McpConnectorRuntimeStatus,
  McpDiscoverResponse,
  McpOAuthRegistrationMode,
  McpStatusResponse,
} from '../shared/types';
import { ApiClientError, buildApiClientError, parseJsonSafe } from './apiError';

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

export async function fetchMcpStatus(
  idToken: string,
  connectors: Array<{ id: string; authType: McpAuthType }>,
): Promise<McpStatusResponse> {
  const res = await fetch('/api/mcp/status', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ connectors }),
  });
  const data = await parseJsonSafe<
    McpStatusResponse & { error?: string; code?: string; details?: unknown }
  >(res);
  if (!res.ok || !data?.ok) {
    throw buildApiClientError(res.status, data, 'Could not load connector runtime status.');
  }
  return data;
}

export async function saveMcpConnectorCredentials(
  idToken: string,
  payload: {
    connectorId: string;
    authType: McpAuthType;
    clear?: boolean;
    bearerToken?: string;
    headers?: Record<string, string>;
    oauthClientSecret?: string;
  },
): Promise<{ ok: boolean; status: McpConnectorRuntimeStatus }> {
  const res = await fetch('/api/mcp/credentials', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    status?: McpConnectorRuntimeStatus;
    error?: string;
    code?: string;
    details?: unknown;
  }>(res);
  if (!res.ok || !data?.ok || !data.status) {
    throw buildApiClientError(res.status, data, 'Could not save connector credentials.');
  }
  return { ok: true, status: data.status };
}

export async function startMcpOAuth(
  idToken: string,
  payload: {
    connectorId: string;
    url: string;
    oauthClientId?: string;
    oauthClientSecret?: string;
    oauthScope?: string;
    extraScopes?: string;
    oauthRegistrationMode?: McpOAuthRegistrationMode;
  },
): Promise<{
  authorizeUrl: string;
  clientId: string;
  registrationMode: McpOAuthRegistrationMode;
  scope: string;
}> {
  const res = await fetch('/api/mcp/oauth/start', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonSafe<{
    ok?: boolean;
    authorizeUrl?: string;
    clientId?: string;
    registrationMode?: McpOAuthRegistrationMode;
    scope?: string;
    error?: string;
    code?: string;
    details?: unknown;
  }>(res);
  if (!res.ok || !data?.ok || !data.authorizeUrl) {
    throw buildApiClientError(res.status, data, 'Could not initiate OAuth 2.1 authorization.');
  }
  return {
    authorizeUrl: data.authorizeUrl,
    clientId: data.clientId || '',
    registrationMode: data.registrationMode || 'none',
    scope: data.scope || '',
  };
}

export async function disconnectMcpOAuth(idToken: string, connectorId: string): Promise<void> {
  const res = await fetch('/api/mcp/oauth/disconnect', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ connectorId }),
  });
  if (!res.ok) {
    const data = await parseJsonSafe<{ error?: string; code?: string; details?: unknown }>(res);
    throw buildApiClientError(res.status, data, 'Could not disconnect OAuth credentials.');
  }
}

export async function discoverMcpConnectorTools(
  idToken: string,
  connector: McpConnectorDTO,
): Promise<McpDiscoverResponse> {
  const res = await fetch('/api/mcp/discover', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ connector }),
  });
  const data = await parseJsonSafe<
    McpDiscoverResponse & {
      error?: string;
      code?: string;
      details?: unknown;
      needsAuth?: boolean;
      stepUpRequired?: boolean;
      requiredScope?: string;
    }
  >(res);
  if (!res.ok || !data?.ok) {
    const err = buildApiClientError(
      res.status,
      data,
      'Failed to discover MCP tools.',
    ) as ApiClientError & {
      needsAuth?: boolean;
      stepUpRequired?: boolean;
      requiredScope?: string;
    };
    err.needsAuth = data?.needsAuth;
    err.stepUpRequired = data?.stepUpRequired;
    err.requiredScope = data?.requiredScope;
    throw err;
  }
  return data;
}

export async function resolveMcpApproval(
  idToken: string,
  payload: {
    approvalId: string;
    action: McpApprovalAction;
    reason?: string;
  },
): Promise<void> {
  const res = await fetch('/api/mcp/approval', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await parseJsonSafe<{ error?: string; code?: string; details?: unknown }>(res);
    throw buildApiClientError(res.status, data, 'Could not submit approval decision.');
  }
}

/**
 * Launches the external OAuth 2.1 authorization URL directly in a popup window,
 * validates exact same-origin postMessage + popup source identity, and polls popup.closed
 * as a COOP fallback so strict-COOP IdPs never leave the UI stuck.
 */
export function openMcpOAuthPopup(opts: {
  authorizeUrl: string;
  connectorId: string;
  checkConnectedAfterClose: () => Promise<boolean>;
}): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const popup = window.open(
      opts.authorizeUrl,
      `dispatch_mcp_oauth_${opts.connectorId}`,
      'width=620,height=720,menubar=no,toolbar=no,status=no',
    );
    if (!popup) {
      resolve({
        ok: false,
        error: 'Popup was blocked by the browser. Allow popups for this site and try again.',
      });
      return;
    }

    let settled = false;
    let pollTimer: number | null = null;

    const cleanup = () => {
      window.removeEventListener('message', handleMessage);
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const finish = (result: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (event.source !== popup) return;
      const msg = event.data as { type?: string; connectorId?: string; error?: string } | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'MCP_OAUTH_SUCCESS') {
        finish({ ok: true });
      } else if (msg.type === 'MCP_OAUTH_ERROR') {
        finish({ ok: false, error: msg.error || 'OAuth authorization failed.' });
      }
    };

    window.addEventListener('message', handleMessage);

    pollTimer = window.setInterval(async () => {
      if (!popup.closed) return;
      cleanup();
      try {
        const connected = await opts.checkConnectedAfterClose();
        if (connected) {
          finish({ ok: true });
        } else {
          finish({ ok: false, error: 'Authorization window was closed before completing.' });
        }
      } catch {
        finish({ ok: false, error: 'Authorization window was closed.' });
      }
    }, 500);
  });
}
