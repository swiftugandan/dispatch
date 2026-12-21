import type { Timestamp } from 'firebase/firestore';
import type {
  ActorId,
  AgentOverrideDTO,
  BoardTaskDTO,
  LogKind,
  McpConnectorDTO,
  WorkspaceSettingsDTO,
} from '../../shared/types';

export interface StoredTask extends BoardTaskDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredTaskLog {
  id: string;
  ownerId: string;
  taskId: string;
  actorId: ActorId;
  kind: LogKind;
  title: string;
  detail: string;
  createdAt: Timestamp | null;
}

export interface StoredMessage {
  id: string;
  ownerId: string;
  role: 'human' | 'chief';
  content: string;
  actions: string[];
  createdAt: Timestamp | null;
}

export interface StoredProfile {
  ownerId: string;
  displayName: string;
  seeded: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredSettings extends WorkspaceSettingsDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredAgentOverride extends AgentOverrideDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface StoredMcpConnector extends McpConnectorDTO {
  ownerId: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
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

export function clampOrder(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(1_000_000, Math.max(-1_000_000, val));
}

export function clampRevisionCount(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.min(100, Math.max(0, Math.round(val)));
}
