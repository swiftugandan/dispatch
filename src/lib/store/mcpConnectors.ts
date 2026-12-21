import { deleteDoc, doc, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  MCP_VALIDATION_LIMITS,
  WORKER_IDS,
  type ActorId,
  type McpConnectorDTO,
  type McpDiscoveredToolDTO,
} from '../../shared/types';
import { clamp, makeId } from './common';

const ALL_ACTOR_ID_LIST: ActorId[] = ['elena', ...WORKER_IDS];

export function makeMcpConnectorId(): string {
  return makeId('mcp');
}

export function sanitizeMcpSlug(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MCP_VALIDATION_LIMITS.slugMax);
  return clean || 'connector';
}

function sanitizeMcpConnectorPayload(connector: McpConnectorDTO) {
  const safeName = clamp(connector.name.trim() || 'MCP Connector', MCP_VALIDATION_LIMITS.nameMax);
  const safeSlug = sanitizeMcpSlug(connector.slug || connector.name);
  const rawUrl = clamp(connector.url.trim(), MCP_VALIDATION_LIMITS.urlMax);
  const safeUrl = rawUrl.startsWith('https://')
    ? rawUrl
    : `https://${rawUrl.replace(/^https?:\/\//i, '')}`;
  const safeAuthType =
    connector.authType === 'bearer' ||
    connector.authType === 'headers' ||
    connector.authType === 'oauth'
      ? connector.authType
      : 'none';
  const safeScopeMode = connector.agentScopeMode === 'selected' ? 'selected' : 'all';
  const safeActors = Array.from(
    new Set(connector.scopedActors.filter((id): id is ActorId => ALL_ACTOR_ID_LIST.includes(id))),
  ).slice(0, 5);
  const safeWritePolicy =
    connector.writePolicy === 'block' || connector.writePolicy === 'allow'
      ? connector.writePolicy
      : 'confirm';
  const safeAllowedTools = Array.from(
    new Set(
      connector.allowedTools
        .map((t) => clamp(t.trim(), MCP_VALIDATION_LIMITS.toolNameMax))
        .filter(Boolean),
    ),
  ).slice(0, MCP_VALIDATION_LIMITS.maxAllowedTools);

  const safePinnedHashes: Record<string, string> = {};
  for (const [k, v] of Object.entries(connector.pinnedHashes ?? {}).slice(
    0,
    MCP_VALIDATION_LIMITS.maxAllowedTools,
  )) {
    const cleanKey = clamp(k.trim(), MCP_VALIDATION_LIMITS.toolNameMax);
    if (cleanKey && typeof v === 'string' && v.length <= 64) {
      safePinnedHashes[cleanKey] = v.toLowerCase();
    }
  }

  const safeDiscovered: McpDiscoveredToolDTO[] = (connector.discoveredTools ?? [])
    .slice(0, MCP_VALIDATION_LIMITS.maxDiscoveredTools)
    .map((t) => ({
      name: clamp(t.name.trim() || 'tool', MCP_VALIDATION_LIMITS.toolNameMax),
      description: clamp(t.description ?? '', MCP_VALIDATION_LIMITS.toolDescriptionMax),
      riskClass: t.riskClass === 'read' || t.riskClass === 'destructive' ? t.riskClass : 'write',
      schemaHash: clamp(t.schemaHash ?? '', 64),
      readOnlyHint: Boolean(t.readOnlyHint),
      destructiveHint: Boolean(t.destructiveHint),
    }));

  const safeRegMode =
    connector.oauthRegistrationMode === 'cimd' ||
    connector.oauthRegistrationMode === 'dcr' ||
    connector.oauthRegistrationMode === 'manual'
      ? connector.oauthRegistrationMode
      : 'none';

  const safeHeaderNames = Array.from(
    new Set(
      (connector.headerNames ?? [])
        .map((h) => clamp(h.trim(), MCP_VALIDATION_LIMITS.headerNameMax))
        .filter(Boolean),
    ),
  ).slice(0, MCP_VALIDATION_LIMITS.maxHeaderNames);

  return {
    name: safeName,
    slug: safeSlug,
    url: safeUrl,
    authType: safeAuthType,
    enabled: Boolean(connector.enabled),
    agentScopeMode: safeScopeMode,
    scopedActors: safeActors,
    writePolicy: safeWritePolicy,
    allowedTools: safeAllowedTools,
    pinnedHashes: safePinnedHashes,
    discoveredTools: safeDiscovered,
    oauthClientId: clamp((connector.oauthClientId ?? '').trim(), MCP_VALIDATION_LIMITS.clientIdMax),
    oauthScope: clamp((connector.oauthScope ?? '').trim(), MCP_VALIDATION_LIMITS.scopeMax),
    oauthRegistrationMode: safeRegMode,
    headerNames: safeHeaderNames,
    negotiatedProtocolVersion: clamp((connector.negotiatedProtocolVersion ?? '').trim(), 32),
    serverName: clamp((connector.serverName ?? '').trim(), 120),
    serverVersion: clamp((connector.serverVersion ?? '').trim(), 64),
    lastDiscoveredAt: clamp((connector.lastDiscoveredAt ?? '').trim(), 64),
  };
}

export async function saveMcpConnector(
  userId: string,
  connector: McpConnectorDTO,
): Promise<void> {
  const safeId =
    connector.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || makeMcpConnectorId();
  const docPath = `users/${userId}/mcpConnectors/${safeId}`;
  const ref = doc(db, 'users', userId, 'mcpConnectors', safeId);
  const payload = sanitizeMcpConnectorPayload(connector);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        tx.update(ref, {
          ...payload,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(ref, {
          ownerId: userId,
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, docPath);
  }
}

export async function toggleMcpConnectorEnabled(
  userId: string,
  connectorId: string,
  enabled: boolean,
): Promise<void> {
  const docPath = `users/${userId}/mcpConnectors/${connectorId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'mcpConnectors', connectorId), {
      enabled: Boolean(enabled),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function updateMcpConnectorScope(
  userId: string,
  connectorId: string,
  agentScopeMode: 'all' | 'selected',
  scopedActors: ActorId[],
): Promise<void> {
  const docPath = `users/${userId}/mcpConnectors/${connectorId}`;
  const safeActors = Array.from(
    new Set(scopedActors.filter((id): id is ActorId => ALL_ACTOR_ID_LIST.includes(id))),
  ).slice(0, 5);
  try {
    await updateDoc(doc(db, 'users', userId, 'mcpConnectors', connectorId), {
      agentScopeMode: agentScopeMode === 'selected' ? 'selected' : 'all',
      scopedActors: safeActors,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteMcpConnector(userId: string, connectorId: string): Promise<void> {
  const docPath = `users/${userId}/mcpConnectors/${connectorId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'mcpConnectors', connectorId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}
