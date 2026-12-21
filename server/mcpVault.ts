import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { McpAuthType, McpConnectorRuntimeStatus, McpVaultHealthState } from '../src/shared/types.ts';

export interface McpStoredCredential {
  authType: McpAuthType;
  bearerToken?: string;
  bearerHint?: string;
  headers?: Record<string, string>;
  headerNames?: string[];
  oauthAccessToken?: string;
  oauthRefreshToken?: string;
  oauthExpiresAt?: number | null;
  oauthTokenEndpoint?: string;
  oauthClientId?: string;
  oauthClientSecret?: string;
  oauthScope?: string;
  oauthTokenAuthMethod?: 'none' | 'client_secret_post' | 'client_secret_basic';
  oauthResource?: string;
  requiredScope?: string;
  lastError?: string | null;
  updatedAt: number;
}

interface EncryptedEnvelope {
  v: 1;
  iv: string;
  tag: string;
  ct: string;
}

interface PersistedVaultFile {
  version: 1;
  records: Record<string, EncryptedEnvelope>;
}

const MAX_VAULT_RECORDS = 2000;
const VAULT_DIR = path.resolve('.dispatch-vault');
const VAULT_FILE = path.join(VAULT_DIR, 'mcp-vault.enc.json');
const HKDF_SALT = Buffer.from('dispatch-mcp-vault-v1', 'utf8');
const HKDF_INFO = Buffer.from('aes-256-gcm-credential-encryption', 'utf8');

const globalVault = globalThis as typeof globalThis & {
  __dispatchMcpVault?: Map<string, McpStoredCredential>;
  __dispatchMcpVaultLoaded?: boolean;
};

const memoryVault = (globalVault.__dispatchMcpVault ??= new Map<string, McpStoredCredential>());

function vaultKey(ownerId: string, connectorId: string): string {
  return `${ownerId}:${connectorId}`;
}

function getMasterSecretRaw(): string | null {
  const raw = process.env['MCP_CREDENTIAL_KEY']?.trim();
  if (!raw || raw.length < 16) return null;
  return raw;
}

export function getVaultPersistenceMode(): 'encrypted_vault' | 'session_memory' {
  return getMasterSecretRaw() ? 'encrypted_vault' : 'session_memory';
}

function deriveEncryptionKey(masterSecret: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(masterSecret, 'utf8'), HKDF_SALT, HKDF_INFO, 32),
  );
}

export function encryptCredentialRecord(
  record: McpStoredCredential,
  ownerId: string,
  connectorId: string,
  masterSecret: string,
): EncryptedEnvelope {
  const key = deriveEncryptionKey(masterSecret);
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(vaultKey(ownerId, connectorId), 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(record), 'utf8');
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  };
}

export function decryptCredentialRecord(
  envelope: EncryptedEnvelope,
  ownerId: string,
  connectorId: string,
  masterSecret: string,
): McpStoredCredential {
  if (!envelope || envelope.v !== 1) {
    throw new Error('Unsupported encrypted credential envelope version.');
  }
  const key = deriveEncryptionKey(masterSecret);
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ct = Buffer.from(envelope.ct, 'base64');
  const aad = Buffer.from(vaultKey(ownerId, connectorId), 'utf8');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext) as McpStoredCredential;
}

function ensureVaultLoaded(): void {
  if (globalVault.__dispatchMcpVaultLoaded) return;
  globalVault.__dispatchMcpVaultLoaded = true;
  const masterSecret = getMasterSecretRaw();
  if (!masterSecret) return;
  try {
    if (!fs.existsSync(VAULT_FILE)) return;
    const raw = fs.readFileSync(VAULT_FILE, 'utf8');
    const parsed = JSON.parse(raw) as PersistedVaultFile;
    if (!parsed || parsed.version !== 1 || !parsed.records || typeof parsed.records !== 'object') {
      return;
    }
    for (const [key, env] of Object.entries(parsed.records)) {
      const sepIdx = key.indexOf(':');
      if (sepIdx <= 0) continue;
      const ownerId = key.slice(0, sepIdx);
      const connectorId = key.slice(sepIdx + 1);
      try {
        const rec = decryptCredentialRecord(env, ownerId, connectorId, masterSecret);
        memoryVault.set(key, rec);
      } catch {
        // Ignore corrupted or key-rotated entries safely
      }
    }
  } catch {
    // Ignore read errors on startup
  }
}

function persistVaultIfEnabled(): void {
  const masterSecret = getMasterSecretRaw();
  if (!masterSecret) return;
  try {
    fs.mkdirSync(VAULT_DIR, { recursive: true, mode: 0o700 });
    const records: Record<string, EncryptedEnvelope> = {};
    for (const [key, rec] of memoryVault.entries()) {
      const sepIdx = key.indexOf(':');
      if (sepIdx <= 0) continue;
      const ownerId = key.slice(0, sepIdx);
      const connectorId = key.slice(sepIdx + 1);
      records[key] = encryptCredentialRecord(rec, ownerId, connectorId, masterSecret);
    }
    const payload: PersistedVaultFile = { version: 1, records };
    const tmpPath = `${VAULT_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, VAULT_FILE);
  } catch (err) {
    console.error('Failed to persist encrypted MCP vault:', err instanceof Error ? err.message : err);
  }
}

export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••';
  return `…${trimmed.slice(-4)}`;
}

export function saveMcpCredentials(
  ownerId: string,
  connectorId: string,
  patch: Partial<McpStoredCredential> & { authType: McpAuthType },
): McpStoredCredential {
  ensureVaultLoaded();
  const key = vaultKey(ownerId, connectorId);
  const existing = memoryVault.get(key);
  while (memoryVault.size >= MAX_VAULT_RECORDS && !existing) {
    const oldestKey = memoryVault.keys().next().value;
    if (!oldestKey) break;
    memoryVault.delete(oldestKey);
  }
  const merged: McpStoredCredential = {
    ...(existing ?? {}),
    ...patch,
    updatedAt: Date.now(),
  };
  if (patch.bearerToken !== undefined) {
    merged.bearerHint = patch.bearerToken ? maskSecretHint(patch.bearerToken) : undefined;
  }
  if (patch.headers !== undefined) {
    merged.headerNames = Object.keys(patch.headers);
  }
  memoryVault.set(key, merged);
  persistVaultIfEnabled();
  return merged;
}

export function getMcpCredentials(
  ownerId: string,
  connectorId: string,
): McpStoredCredential | null {
  ensureVaultLoaded();
  return memoryVault.get(vaultKey(ownerId, connectorId)) ?? null;
}

export function deleteMcpCredentials(ownerId: string, connectorId: string): void {
  ensureVaultLoaded();
  memoryVault.delete(vaultKey(ownerId, connectorId));
  persistVaultIfEnabled();
}

export function markMcpStepUpRequired(
  ownerId: string,
  connectorId: string,
  requiredScope: string,
  lastError: string,
): void {
  ensureVaultLoaded();
  const key = vaultKey(ownerId, connectorId);
  const existing = memoryVault.get(key);
  if (!existing) return;
  memoryVault.set(key, {
    ...existing,
    requiredScope,
    lastError,
    updatedAt: Date.now(),
  });
  persistVaultIfEnabled();
}

export function clearMcpLastError(ownerId: string, connectorId: string): void {
  ensureVaultLoaded();
  const key = vaultKey(ownerId, connectorId);
  const existing = memoryVault.get(key);
  if (!existing || (!existing.lastError && !existing.requiredScope)) return;
  memoryVault.set(key, {
    ...existing,
    requiredScope: undefined,
    lastError: null,
    updatedAt: Date.now(),
  });
  persistVaultIfEnabled();
}

export function summarizeMcpCredentialStatus(
  ownerId: string,
  connectorId: string,
  authType: McpAuthType,
  circuitOpenUntil: number | null = null,
): McpConnectorRuntimeStatus {
  ensureVaultLoaded();
  const rec = memoryVault.get(vaultKey(ownerId, connectorId));
  const now = Date.now();
  const circuitActive = Boolean(circuitOpenUntil && circuitOpenUntil > now);

  if (circuitActive) {
    return {
      connectorId,
      state: 'circuit_open',
      hasCredential: Boolean(rec),
      credentialHint: rec?.bearerHint,
      headerNames: rec?.headerNames,
      expiresAt: rec?.oauthExpiresAt ?? null,
      hasRefreshToken: Boolean(rec?.oauthRefreshToken),
      grantedScope: rec?.oauthScope,
      requiredScope: rec?.requiredScope,
      circuitOpenUntil,
      lastError: rec?.lastError ?? 'Temporarily paused after consecutive connection failures.',
    };
  }

  if (authType === 'none') {
    return {
      connectorId,
      state: 'public',
      hasCredential: false,
      circuitOpenUntil: null,
      lastError: rec?.lastError ?? null,
    };
  }

  if (authType === 'bearer') {
    const hasToken = Boolean(rec?.bearerToken);
    return {
      connectorId,
      state: hasToken ? 'configured' : 'needs_auth',
      hasCredential: hasToken,
      credentialHint: rec?.bearerHint,
      circuitOpenUntil: null,
      lastError: rec?.lastError ?? null,
    };
  }

  if (authType === 'headers') {
    const hasHeaders = Boolean(rec?.headers && Object.keys(rec.headers).length > 0);
    return {
      connectorId,
      state: hasHeaders ? 'configured' : 'needs_auth',
      hasCredential: hasHeaders,
      headerNames: rec?.headerNames ?? [],
      circuitOpenUntil: null,
      lastError: rec?.lastError ?? null,
    };
  }

  // OAuth 2.1
  if (!rec?.oauthAccessToken) {
    return {
      connectorId,
      state: 'needs_auth',
      hasCredential: false,
      hasRefreshToken: Boolean(rec?.oauthRefreshToken),
      grantedScope: rec?.oauthScope,
      requiredScope: rec?.requiredScope,
      circuitOpenUntil: null,
      lastError: rec?.lastError ?? null,
    };
  }

  let state: McpVaultHealthState = 'connected';
  if (rec.requiredScope) {
    state = 'step_up_required';
  } else if (rec.oauthExpiresAt && rec.oauthExpiresAt <= now + 30_000 && !rec.oauthRefreshToken) {
    state = 'expired';
  }

  return {
    connectorId,
    state,
    hasCredential: true,
    expiresAt: rec.oauthExpiresAt ?? null,
    hasRefreshToken: Boolean(rec.oauthRefreshToken),
    grantedScope: rec.oauthScope,
    requiredScope: rec.requiredScope,
    circuitOpenUntil: null,
    lastError: rec.lastError ?? null,
  };
}
