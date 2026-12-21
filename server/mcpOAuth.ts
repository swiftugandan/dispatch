import crypto from 'crypto';
import type { McpOAuthRegistrationMode } from '../src/shared/types.ts';
import type { CoordinationStore } from './infra/coordination.ts';
import {
  parseWwwAuthenticateHeader,
  safeRequestPublicHttp,
} from './mcpClient.ts';
import type { McpVaultStore } from './mcpVault.ts';
import { assertSafePublicUrlSync } from './urlSafety.ts';

export const MCP_OAUTH_STATE_COOKIE = 'mcp_oauth_state_nonce';
export const MCP_OAUTH_CALLBACK_PATH = '/auth/mcp/callback';
export const MCP_CIMD_PATH = '/oauth/mcp-client-metadata.json';

const STATE_TTL_SECONDS = 10 * 60;
const REFRESH_LOCK_TTL_MS = 15_000;

export interface PendingMcpOAuthState {
  ownerId: string;
  connectorId: string;
  nonceHash: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  tokenAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  resource: string;
  requestedScope: string;
  registrationMode: McpOAuthRegistrationMode;
  expiresAt: number;
}

export function getAppUrl(override?: string): string {
  const raw = override || process.env['APP_URL'] || `http://localhost:${process.env['PORT'] || '3000'}`;
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(appUrlOverride?: string): string {
  return new URL(getAppUrl(appUrlOverride)).origin;
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  appUrlOverride?: string,
): boolean {
  if (!originHeader) return false;
  return originHeader === getExpectedOrigin(appUrlOverride);
}

export function getMcpCallbackUrl(appUrlOverride?: string): string {
  return `${getAppUrl(appUrlOverride)}${MCP_OAUTH_CALLBACK_PATH}`;
}

export function getMcpClientMetadataUrl(appUrlOverride?: string): string {
  return `${getAppUrl(appUrlOverride)}${MCP_CIMD_PATH}`;
}

export function buildClientMetadataDocument(appUrlOverride?: string) {
  const appUrl = getAppUrl(appUrlOverride);
  const clientId = getMcpClientMetadataUrl(appUrlOverride);
  return {
    client_id: clientId,
    client_name: 'Dispatch',
    client_uri: appUrl,
    redirect_uris: [getMcpCallbackUrl(appUrlOverride)],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

export function canonicalizeMcpResourceUri(rawUrl: string): string {
  const u = new URL(rawUrl);
  u.hash = '';
  const pathClean = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${pathClean}${u.search}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { codeVerifier, codeChallenge };
}

function oauthStateKey(state: string): string {
  return `dispatch:oauth:state:${state}`;
}

export async function createPendingOAuthState(
  coord: CoordinationStore,
  entry: Omit<PendingMcpOAuthState, 'nonceHash' | 'expiresAt'>,
): Promise<{ state: string; nonce: string }> {
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const record: PendingMcpOAuthState = {
    ...entry,
    nonceHash: sha256Hex(nonce),
    expiresAt: Date.now() + STATE_TTL_SECONDS * 1000,
  };
  await coord.setEx(oauthStateKey(state), STATE_TTL_SECONDS, JSON.stringify(record));
  return { state, nonce };
}

export async function consumePendingOAuthState(
  coord: CoordinationStore,
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<PendingMcpOAuthState | null> {
  if (!incomingState || !cookieNonce) return null;
  const raw = await coord.getDel(oauthStateKey(incomingState));
  if (!raw) return null;
  let entry: PendingMcpOAuthState;
  try {
    entry = JSON.parse(raw) as PendingMcpOAuthState;
  } catch {
    return null;
  }
  if (!entry || entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return null;
  }
  return entry;
}

export interface DiscoveredOAuthMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  cimdSupported: boolean;
  pkceS256Supported: boolean;
  scopesSupported: string[];
  resource: string;
  tokenAuthMethodsSupported: string[];
}

async function fetchJsonOptional(
  url: string,
  httpRequest: typeof safeRequestPublicHttp,
  requireHttps: boolean,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await httpRequest(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeoutMs: 8000,
      maxBytes: 256 * 1024,
      forbidRedirects: false,
      requireHttps,
    });
    if (res.status < 200 || res.status >= 300) return null;
    const parsed = JSON.parse(res.bodyText);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function assertSafeOAuthEndpoint(
  rawUrl: string,
  label: string,
  allowLocalUrls: boolean,
): string {
  let parsed: URL;
  try {
    parsed = assertSafePublicUrlSync(rawUrl, { allowLocalUrls });
  } catch {
    throw new Error(`Invalid or unsafe OAuth ${label} URL.`);
  }
  if (!allowLocalUrls && parsed.protocol !== 'https:') {
    throw new Error(`OAuth ${label} URL must use https://.`);
  }
  return parsed.href;
}

export async function discoverMcpOAuthMetadata(
  mcpUrl: string,
  httpRequest: typeof safeRequestPublicHttp = safeRequestPublicHttp,
  allowLocalUrls = false,
): Promise<DiscoveredOAuthMetadata> {
  const parsedMcp = assertSafePublicUrlSync(mcpUrl, { allowLocalUrls });
  if (!allowLocalUrls && parsedMcp.protocol !== 'https:') {
    throw new Error('OAuth 2.1 MCP discovery requires an https:// endpoint.');
  }
  const requireHttps = !allowLocalUrls;
  const canonicalResource = canonicalizeMcpResourceUri(mcpUrl);

  let resourceMetadataUrl: string | null = null;
  let initialScopes: string[] = [];
  try {
    const probe = await httpRequest(mcpUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'Dispatch', version: '1.0.0' },
        },
      }),
      timeoutMs: 7000,
      maxBytes: 64 * 1024,
      forbidRedirects: true,
      requireHttps,
    });
    if (probe.status === 401 || probe.status === 403) {
      const parsed = parseWwwAuthenticateHeader(probe.headers.get('www-authenticate'));
      if (parsed.params['resource_metadata']) {
        try {
          resourceMetadataUrl = assertSafeOAuthEndpoint(
            parsed.params['resource_metadata'],
            'resource_metadata',
            allowLocalUrls,
          );
        } catch {
          resourceMetadataUrl = null;
        }
      }
      if (parsed.params['scope']) {
        initialScopes = parsed.params['scope'].split(/\s+/).filter(Boolean);
      }
    }
  } catch {
    // Fallback to well-known discovery
  }

  const prmCandidates: string[] = [];
  if (resourceMetadataUrl) prmCandidates.push(resourceMetadataUrl);
  const cleanPath = parsedMcp.pathname.replace(/^\/+|\/+$/g, '');
  if (cleanPath) {
    prmCandidates.push(`${parsedMcp.origin}/.well-known/oauth-protected-resource/${cleanPath}`);
  }
  prmCandidates.push(`${parsedMcp.origin}/.well-known/oauth-protected-resource`);

  let prm: Record<string, unknown> | null = null;
  for (const candidate of prmCandidates) {
    prm = await fetchJsonOptional(candidate, httpRequest, requireHttps);
    if (prm) break;
  }

  const authServers = Array.isArray(prm?.['authorization_servers'])
    ? (prm?.['authorization_servers'] as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];
  const authServerIssuer = authServers[0]
    ? assertSafeOAuthEndpoint(authServers[0], 'authorization_server issuer', allowLocalUrls)
    : parsedMcp.origin;
  const prmScopes = Array.isArray(prm?.['scopes_supported'])
    ? (prm?.['scopes_supported'] as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];

  let prmResource = canonicalResource;
  if (typeof prm?.['resource'] === 'string' && prm['resource'].trim()) {
    const validatedResource = assertSafeOAuthEndpoint(
      prm['resource'].trim(),
      'resource',
      allowLocalUrls,
    );
    const parsedResource = new URL(validatedResource);
    if (parsedResource.origin !== parsedMcp.origin) {
      throw new Error(
        'Protected resource metadata resource origin does not match the MCP server origin.',
      );
    }
    prmResource = validatedResource;
  }

  const issuerUrl = new URL(authServerIssuer);
  const issuerPath = issuerUrl.pathname.replace(/^\/+|\/+$/g, '');
  const asCandidates: string[] = [];
  if (issuerPath) {
    asCandidates.push(`${issuerUrl.origin}/.well-known/oauth-authorization-server/${issuerPath}`);
    asCandidates.push(`${issuerUrl.origin}/.well-known/openid-configuration/${issuerPath}`);
    asCandidates.push(`${issuerUrl.origin}/${issuerPath}/.well-known/openid-configuration`);
  } else {
    asCandidates.push(`${issuerUrl.origin}/.well-known/oauth-authorization-server`);
    asCandidates.push(`${issuerUrl.origin}/.well-known/openid-configuration`);
  }

  let asMeta: Record<string, unknown> | null = null;
  for (const candidate of asCandidates) {
    asMeta = await fetchJsonOptional(candidate, httpRequest, requireHttps);
    if (
      asMeta &&
      typeof asMeta['authorization_endpoint'] === 'string' &&
      typeof asMeta['token_endpoint'] === 'string'
    ) {
      break;
    }
  }

  if (
    !asMeta ||
    typeof asMeta['authorization_endpoint'] !== 'string' ||
    typeof asMeta['token_endpoint'] !== 'string'
  ) {
    throw new Error(
      'Could not discover OAuth 2.1 authorization metadata for this MCP server. Verify the URL supports MCP OAuth or use Bearer/Header authentication.',
    );
  }

  const authorizationEndpoint = assertSafeOAuthEndpoint(
    asMeta['authorization_endpoint'],
    'authorization_endpoint',
    allowLocalUrls,
  );
  const tokenEndpoint = assertSafeOAuthEndpoint(
    asMeta['token_endpoint'],
    'token_endpoint',
    allowLocalUrls,
  );
  const registrationEndpoint =
    typeof asMeta['registration_endpoint'] === 'string' && asMeta['registration_endpoint'].trim()
      ? assertSafeOAuthEndpoint(
          asMeta['registration_endpoint'],
          'registration_endpoint',
          allowLocalUrls,
        )
      : undefined;

  const codeChallengeMethods = Array.isArray(asMeta['code_challenge_methods_supported'])
    ? (asMeta['code_challenge_methods_supported'] as unknown[]).map(String)
    : ['S256'];
  const pkceS256Supported = codeChallengeMethods.includes('S256');
  if (!pkceS256Supported) {
    throw new Error('Authorization server does not advertise PKCE S256 support required by OAuth 2.1.');
  }

  const asScopes = Array.isArray(asMeta['scopes_supported'])
    ? (asMeta['scopes_supported'] as unknown[]).filter((s): s is string => typeof s === 'string')
    : [];
  const tokenAuthMethodsSupported = Array.isArray(asMeta['token_endpoint_auth_methods_supported'])
    ? (asMeta['token_endpoint_auth_methods_supported'] as unknown[]).map(String)
    : ['none', 'client_secret_post'];

  return {
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
    cimdSupported: asMeta['client_id_metadata_document_supported'] === true,
    pkceS256Supported,
    scopesSupported:
      initialScopes.length > 0 ? initialScopes : prmScopes.length > 0 ? prmScopes : asScopes,
    resource: prmResource,
    tokenAuthMethodsSupported,
  };
}

export async function resolveOAuthClientIdentity(opts: {
  meta: DiscoveredOAuthMetadata;
  manualClientId?: string;
  manualClientSecret?: string;
  existingRegistrationMode?: McpOAuthRegistrationMode;
  httpRequest?: typeof safeRequestPublicHttp;
  appUrl?: string;
  allowLocalUrls?: boolean;
}): Promise<{
  clientId: string;
  clientSecret?: string;
  tokenAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  registrationMode: McpOAuthRegistrationMode;
}> {
  const httpRequest = opts.httpRequest ?? safeRequestPublicHttp;
  const cimdUrl = getMcpClientMetadataUrl(opts.appUrl);
  const trimmedClientId = opts.manualClientId?.trim() || '';
  const isStoredCimdClient =
    opts.existingRegistrationMode === 'cimd' &&
    (!trimmedClientId || trimmedClientId.endsWith(MCP_CIMD_PATH));

  if (trimmedClientId && !isStoredCimdClient) {
    const hasSecret = Boolean(opts.manualClientSecret?.trim());
    const authMethod: 'none' | 'client_secret_post' | 'client_secret_basic' = !hasSecret
      ? 'none'
      : opts.meta.tokenAuthMethodsSupported.includes('client_secret_basic') &&
          !opts.meta.tokenAuthMethodsSupported.includes('client_secret_post')
        ? 'client_secret_basic'
        : 'client_secret_post';
    return {
      clientId: trimmedClientId,
      clientSecret: opts.manualClientSecret?.trim() || undefined,
      tokenAuthMethod: authMethod,
      registrationMode: opts.existingRegistrationMode === 'dcr' ? 'dcr' : 'manual',
    };
  }

  if (opts.meta.cimdSupported && cimdUrl.startsWith('https://')) {
    return {
      clientId: cimdUrl,
      tokenAuthMethod: 'none',
      registrationMode: 'cimd',
    };
  }

  if (opts.meta.registrationEndpoint) {
    const regResp = await httpRequest(opts.meta.registrationEndpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_name: 'Dispatch',
        client_uri: getAppUrl(opts.appUrl),
        redirect_uris: [getMcpCallbackUrl(opts.appUrl)],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
      timeoutMs: 10_000,
      maxBytes: 128 * 1024,
      forbidRedirects: true,
      requireHttps: !opts.allowLocalUrls,
    });
    if (regResp.status >= 200 && regResp.status < 300) {
      const regData = JSON.parse(regResp.bodyText) as {
        client_id?: string;
        client_secret?: string;
        token_endpoint_auth_method?: string;
      };
      if (regData.client_id) {
        const authMethod: 'none' | 'client_secret_post' | 'client_secret_basic' =
          regData.client_secret
            ? regData.token_endpoint_auth_method === 'client_secret_basic'
              ? 'client_secret_basic'
              : 'client_secret_post'
            : 'none';
        return {
          clientId: regData.client_id,
          clientSecret: regData.client_secret,
          tokenAuthMethod: authMethod,
          registrationMode: 'dcr',
        };
      }
    }
  }

  throw new Error(
    `This MCP server requires a pre-registered OAuth Client ID. Register the redirect callback URL (${getMcpCallbackUrl(opts.appUrl)}) with the provider and enter the Client ID under Advanced OAuth settings.`,
  );
}

export async function exchangeAuthorizationCode(opts: {
  pending: PendingMcpOAuthState;
  code: string;
  httpRequest?: typeof safeRequestPublicHttp;
  appUrl?: string;
  allowLocalUrls?: boolean;
}): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt: number | null;
  scope?: string;
}> {
  const httpRequest = opts.httpRequest ?? safeRequestPublicHttp;
  const { pending, code } = opts;

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: getMcpCallbackUrl(opts.appUrl),
    code_verifier: pending.codeVerifier,
    resource: pending.resource,
  });
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/x-www-form-urlencoded',
  };

  if (pending.tokenAuthMethod === 'client_secret_basic' && pending.clientSecret) {
    const basic = Buffer.from(`${pending.clientId}:${pending.clientSecret}`, 'utf8').toString('base64');
    headers['Authorization'] = `Basic ${basic}`;
  } else {
    form.set('client_id', pending.clientId);
    if (pending.clientSecret) {
      form.set('client_secret', pending.clientSecret);
    }
  }

  const res = await httpRequest(pending.tokenEndpoint, {
    method: 'POST',
    headers,
    body: form.toString(),
    timeoutMs: 12_000,
    maxBytes: 128 * 1024,
    forbidRedirects: true,
    requireHttps: !opts.allowLocalUrls,
  });

  let data: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  } = {};
  try {
    data = JSON.parse(res.bodyText);
  } catch {
    // Non-JSON response
  }

  if (res.status < 200 || res.status >= 300 || !data.access_token) {
    throw new Error(data.error_description || data.error || `Token exchange failed (HTTP ${res.status})`);
  }

  const expiresInSec = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : null;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: expiresInSec ? Date.now() + expiresInSec * 1000 : null,
    scope: typeof data.scope === 'string' ? data.scope : pending.requestedScope || undefined,
  };
}

/**
 * Distributed-lock serialized OAuth 2.1 refresh token exchange backed by Redis + Postgres vault.
 */
export async function refreshMcpAccessToken(opts: {
  vault: McpVaultStore;
  coord: CoordinationStore;
  ownerId: string;
  connectorId: string;
  httpRequest?: typeof safeRequestPublicHttp;
  allowLocalUrls?: boolean;
}): Promise<boolean> {
  const { vault, coord, ownerId, connectorId } = opts;
  const httpRequest = opts.httpRequest ?? safeRequestPublicHttp;
  const lockKey = `dispatch:oauth:refresh:${ownerId}:${connectorId}`;

  const lockToken = await coord.acquireLock(lockKey, REFRESH_LOCK_TTL_MS);
  if (!lockToken) {
    // Another worker/replica is actively refreshing — wait briefly and trust the updated vault record.
    await new Promise((r) => setTimeout(r, 600));
    const latest = await vault.getCredentials(ownerId, connectorId);
    return Boolean(latest?.oauthAccessToken && (!latest.oauthExpiresAt || latest.oauthExpiresAt > Date.now() + 15_000));
  }

  try {
    const rec = await vault.getCredentials(ownerId, connectorId);
    if (!rec?.oauthRefreshToken || !rec.oauthTokenEndpoint || !rec.oauthClientId) {
      return false;
    }

    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: rec.oauthRefreshToken,
    });
    if (rec.oauthResource) form.set('resource', rec.oauthResource);

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    if (rec.oauthTokenAuthMethod === 'client_secret_basic' && rec.oauthClientSecret) {
      const basic = Buffer.from(`${rec.oauthClientId}:${rec.oauthClientSecret}`, 'utf8').toString('base64');
      headers['Authorization'] = `Basic ${basic}`;
    } else {
      form.set('client_id', rec.oauthClientId);
      if (rec.oauthClientSecret) form.set('client_secret', rec.oauthClientSecret);
    }

    const res = await httpRequest(rec.oauthTokenEndpoint, {
      method: 'POST',
      headers,
      body: form.toString(),
      timeoutMs: 10_000,
      maxBytes: 128 * 1024,
      forbidRedirects: true,
      requireHttps: !opts.allowLocalUrls,
    });
    if (res.status < 200 || res.status >= 300) {
      await vault.saveCredentials(ownerId, connectorId, {
        authType: 'oauth',
        lastError: `Token refresh failed (HTTP ${res.status}). Reconnect connector.`,
      });
      return false;
    }
    const data = JSON.parse(res.bodyText) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!data.access_token) return false;
    const expiresAt =
      typeof data.expires_in === 'number' && data.expires_in > 0
        ? Date.now() + data.expires_in * 1000
        : null;
    await vault.saveCredentials(ownerId, connectorId, {
      authType: 'oauth',
      oauthAccessToken: data.access_token,
      oauthRefreshToken: data.refresh_token || rec.oauthRefreshToken,
      oauthExpiresAt: expiresAt,
      oauthScope: typeof data.scope === 'string' ? data.scope : rec.oauthScope,
      lastError: null,
    });
    return true;
  } catch {
    return false;
  } finally {
    await coord.releaseLock(lockKey, lockToken).catch(() => {});
  }
}

export function mergeScopes(existingScope?: string, extraScope?: string): string {
  const parts = new Set<string>();
  for (const raw of [existingScope, extraScope]) {
    if (!raw) continue;
    for (const token of raw.split(/\s+/)) {
      const clean = token.trim();
      if (clean) parts.add(clean);
    }
  }
  return Array.from(parts).join(' ');
}

export function renderMcpOAuthCallbackHtml(
  success: boolean,
  connectorId: string,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'MCP_OAUTH_SUCCESS', connectorId }
    : {
        type: 'MCP_OAUTH_ERROR',
        connectorId,
        error: errorMessage || 'OAuth authorization failed',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Connector authorized. This window will close automatically.'
    : 'Authorization did not complete. You can close this window and retry.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Dispatch MCP Authorization</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; color: #111318; background: #F6F7F8; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
      .card { background: #fff; border: 1px solid #E2E5E9; border-radius: 10px; padding: 24px 28px; max-width: 380px; text-align: center; }
      p { margin: 0; font-size: 14px; line-height: 1.5; color: #4B5563; }
    </style>
  </head>
  <body>
    <div class="card"><p>${statusText}</p></div>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}
