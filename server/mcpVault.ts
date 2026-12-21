import crypto from 'crypto';
import type {
  McpAuthType,
  McpConnectorRuntimeStatus,
  McpVaultHealthState,
} from '../src/shared/types.ts';
import type { DatabaseStore } from './infra/database.ts';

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

export interface EncryptedEnvelope {
  v: 1;
  iv: string;
  tag: string;
  ct: string;
}

const HKDF_SALT = Buffer.from('dispatch-mcp-vault-v1', 'utf8');
const HKDF_INFO = Buffer.from('aes-256-gcm-credential-encryption', 'utf8');

function vaultAad(ownerId: string, connectorId: string): Buffer {
  return Buffer.from(`${ownerId}:${connectorId}`, 'utf8');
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
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(vaultAad(ownerId, connectorId));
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
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(vaultAad(ownerId, connectorId));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  return JSON.parse(plaintext) as McpStoredCredential;
}

export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••';
  return `…${trimmed.slice(-4)}`;
}

export interface McpVaultStore {
  isConfigured(): boolean;
  saveCredentials(
    ownerId: string,
    connectorId: string,
    patch: Partial<McpStoredCredential> & { authType: McpAuthType },
  ): Promise<McpStoredCredential>;
  getCredentials(ownerId: string, connectorId: string): Promise<McpStoredCredential | null>;
  deleteCredentials(ownerId: string, connectorId: string): Promise<void>;
  markStepUpRequired(
    ownerId: string,
    connectorId: string,
    requiredScope: string,
    lastError: string,
  ): Promise<void>;
  clearLastError(ownerId: string, connectorId: string): Promise<void>;
  summarizeStatus(
    ownerId: string,
    connectorId: string,
    authType: McpAuthType,
    circuitOpenUntil?: number | null,
  ): Promise<McpConnectorRuntimeStatus>;
}

/**
 * Stateless, PostgreSQL-backed AES-256-GCM MCP credential vault.
 * Every credential row is encrypted with a key derived via HKDF-SHA256 from MCP_CREDENTIAL_KEY
 * and authenticated with AAD = `${ownerId}:${connectorId}` so cross-tenant swaps fail decryption.
 */
export class PostgresMcpVaultStore implements McpVaultStore {
  private readonly db: DatabaseStore;
  private readonly masterSecret: string;

  constructor(db: DatabaseStore, masterSecret: string) {
    this.db = db;
    this.masterSecret = masterSecret.trim();
  }

  isConfigured(): boolean {
    return this.masterSecret.length >= 16;
  }

  private assertKey(): string {
    if (!this.isConfigured()) {
      throw new Error(
        'MCP_CREDENTIAL_KEY (minimum 16 characters) must be configured to store or decrypt MCP credentials.',
      );
    }
    return this.masterSecret;
  }

  async getCredentials(ownerId: string, connectorId: string): Promise<McpStoredCredential | null> {
    const row = await this.db.getVaultEnvelope(ownerId, connectorId);
    if (!row) return null;
    const key = this.assertKey();
    try {
      return decryptCredentialRecord(
        { v: 1, iv: row.iv, tag: row.tag, ct: row.ciphertext },
        ownerId,
        connectorId,
        key,
      );
    } catch {
      return null;
    }
  }

  async saveCredentials(
    ownerId: string,
    connectorId: string,
    patch: Partial<McpStoredCredential> & { authType: McpAuthType },
  ): Promise<McpStoredCredential> {
    const key = this.assertKey();
    const existing = await this.getCredentials(ownerId, connectorId);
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
    const env = encryptCredentialRecord(merged, ownerId, connectorId, key);
    await this.db.upsertVaultEnvelope({
      ownerId,
      connectorId,
      version: env.v,
      iv: env.iv,
      tag: env.tag,
      ciphertext: env.ct,
    });
    return merged;
  }

  async deleteCredentials(ownerId: string, connectorId: string): Promise<void> {
    await this.db.deleteVaultEnvelope(ownerId, connectorId);
  }

  async markStepUpRequired(
    ownerId: string,
    connectorId: string,
    requiredScope: string,
    lastError: string,
  ): Promise<void> {
    const existing = await this.getCredentials(ownerId, connectorId);
    if (!existing) return;
    await this.saveCredentials(ownerId, connectorId, {
      ...existing,
      requiredScope,
      lastError,
    });
  }

  async clearLastError(ownerId: string, connectorId: string): Promise<void> {
    const existing = await this.getCredentials(ownerId, connectorId);
    if (!existing || (!existing.lastError && !existing.requiredScope)) return;
    await this.saveCredentials(ownerId, connectorId, {
      ...existing,
      requiredScope: undefined,
      lastError: null,
    });
  }

  async summarizeStatus(
    ownerId: string,
    connectorId: string,
    authType: McpAuthType,
    circuitOpenUntil: number | null = null,
  ): Promise<McpConnectorRuntimeStatus> {
    const rec = this.isConfigured() ? await this.getCredentials(ownerId, connectorId) : null;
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
}
