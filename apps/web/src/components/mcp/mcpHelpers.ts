import {
  ACTOR_ROSTER,
  WORKER_IDS,
  type ActorId,
  type McpAuthType,
  type McpConnectorDTO,
  type McpConnectorRuntimeStatus,
  type McpPresetDefinition,
} from '@dispatch/contracts';
import { makeMcpConnectorId } from '../../lib/store';

export const ALL_ACTORS: ActorId[] = ['elena', ...WORKER_IDS];

export type FilterMode = 'all' | 'active' | 'attention';

export interface LiveDiscoveredExtra {
  rawDescription: string;
  previousDescription?: string;
  inputSchema: Record<string, unknown>;
  driftedFromPin: boolean;
  previousHash?: string;
}

export function createBlankConnector(preset?: McpPresetDefinition): McpConnectorDTO {
  return {
    id: makeMcpConnectorId(),
    name: preset?.name ?? '',
    slug: preset?.slug ?? '',
    url: preset?.url ?? 'https://',
    authType: preset?.authType ?? 'oauth',
    enabled: true,
    agentScopeMode: 'all',
    scopedActors: [...ALL_ACTORS],
    writePolicy: 'confirm',
    allowedTools: [],
    pinnedHashes: {},
    discoveredTools: [],
    oauthClientId: '',
    oauthScope: '',
    oauthRegistrationMode: 'none',
    headerNames: [],
    negotiatedProtocolVersion: '',
    serverName: '',
    serverVersion: '',
    lastDiscoveredAt: null,
  };
}

export function formatHost(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function statusMeta(
  connector: McpConnectorDTO,
  runtime?: McpConnectorRuntimeStatus,
): { label: string; colorClass: string; needsAttention: boolean } {
  const hasDrift = connector.allowedTools.some((name) => {
    const pin = connector.pinnedHashes[name];
    const disc = connector.discoveredTools.find((t) => t.name === name);
    return Boolean(pin && disc?.schemaHash && pin !== disc.schemaHash);
  });
  if (hasDrift) {
    return { label: 'Schema changed', colorClass: 'text-[#D97706]', needsAttention: true };
  }
  if (!runtime) {
    if (connector.authType === 'none') {
      return { label: 'Public', colorClass: 'text-[#16A34A]', needsAttention: false };
    }
    return { label: 'Checking…', colorClass: 'text-[#6B7280]', needsAttention: false };
  }
  switch (runtime.state) {
    case 'public':
      return { label: 'Public', colorClass: 'text-[#16A34A]', needsAttention: false };
    case 'connected':
      return { label: 'Connected', colorClass: 'text-[#16A34A]', needsAttention: false };
    case 'configured':
      return {
        label: runtime.credentialHint ? `Configured (${runtime.credentialHint})` : 'Configured',
        colorClass: 'text-[#16A34A]',
        needsAttention: false,
      };
    case 'step_up_required':
      return { label: 'Step-up needed', colorClass: 'text-[#D97706]', needsAttention: true };
    case 'expired':
      return { label: 'Token expired', colorClass: 'text-[#DC2626]', needsAttention: true };
    case 'circuit_open':
      return { label: 'Degraded', colorClass: 'text-[#DC2626]', needsAttention: true };
    default:
      return { label: 'Needs auth', colorClass: 'text-[#D97706]', needsAttention: true };
  }
}

export function authModeLabel(authType: McpAuthType): string {
  switch (authType) {
    case 'oauth':
      return 'OAuth 2.1';
    case 'bearer':
      return 'Bearer';
    case 'headers':
      return 'Headers';
    default:
      return 'Public';
  }
}

export function scopeSummary(c: McpConnectorDTO): string {
  if (c.agentScopeMode === 'all') return 'All agents';
  if (c.scopedActors.length === 0) return 'No agents';
  return c.scopedActors.map((id) => ACTOR_ROSTER[id].name).join(', ');
}
