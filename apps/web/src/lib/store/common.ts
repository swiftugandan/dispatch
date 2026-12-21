import type {
  ActorId,
  AgentOverrideDTO,
  BoardTaskDTO,
  LogKind,
  McpConnectorDTO,
  WorkspaceSettingsDTO,
} from '@dispatch/contracts';

export interface LocalUser {
  uid: string;
  email: string;
  displayName: string;
  role: 'owner' | 'member';
  authMode: 'local_owner' | 'local_password';
}

export interface AuthMeResponse {
  authenticated: boolean;
  authMode: 'local_owner' | 'local_password';
  databaseReady: boolean;
  hasUsers: boolean;
  user: LocalUser | null;
}

/**
 * Lightweight zero-dependency timestamp wrapper exposing toDate() and toMillis()
 * so board views, logs, and chat messages stay strongly typed without Firebase SDK.
 */
export interface StoredTimestamp {
  iso: string;
  toDate: () => Date;
  toMillis: () => number;
}

export function toStoredTimestamp(value?: string | Date | null): StoredTimestamp | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms)) return null;
  const iso = date.toISOString();
  return {
    iso,
    toDate: () => new Date(ms),
    toMillis: () => ms,
  };
}

export interface StoredTask extends BoardTaskDTO {
  ownerId: string;
  createdAt: StoredTimestamp | null;
  updatedAt: StoredTimestamp | null;
}

export interface StoredTaskLog {
  id: string;
  ownerId: string;
  taskId: string;
  actorId: ActorId;
  kind: LogKind;
  title: string;
  detail: string;
  createdAt: StoredTimestamp | null;
}

export interface StoredMessage {
  id: string;
  ownerId: string;
  role: 'human' | 'chief';
  content: string;
  actions: string[];
  createdAt: StoredTimestamp | null;
}

export interface StoredProfile {
  ownerId: string;
  displayName: string;
  seeded: boolean;
  createdAt: StoredTimestamp | null;
  updatedAt: StoredTimestamp | null;
}

export interface StoredSettings extends WorkspaceSettingsDTO {
  ownerId: string;
  createdAt: StoredTimestamp | null;
  updatedAt: StoredTimestamp | null;
}

export interface StoredAgentOverride extends AgentOverrideDTO {
  ownerId: string;
  createdAt: StoredTimestamp | null;
  updatedAt: StoredTimestamp | null;
}

export interface StoredMcpConnector extends McpConnectorDTO {
  ownerId: string;
  createdAt: StoredTimestamp | null;
  updatedAt: StoredTimestamp | null;
}

export function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${rand}_${Date.now().toString(36)}`;
}

export function clamp(text: string, max: number): string {
  return text.slice(0, max);
}

export function sanitizeCode(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16);
  return cleaned || 'D-01';
}

export function sanitizeMcpSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return cleaned || 'connector';
}

export function clampOrder(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1_000_000, Math.max(-1_000_000, val));
}

export function clampRevisionCount(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(100, Math.max(0, Math.round(val)));
}
