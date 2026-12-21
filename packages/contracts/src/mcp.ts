import type { ActorId } from './domain.js';

export type McpAuthType = 'none' | 'bearer' | 'headers' | 'oauth';
export type McpWritePolicy = 'confirm' | 'block' | 'allow';
export type McpToolRiskClass = 'read' | 'write' | 'destructive';
export type McpAgentScopeMode = 'all' | 'selected';
export type McpOAuthRegistrationMode = 'none' | 'cimd' | 'dcr' | 'manual';

export const MCP_VALIDATION_LIMITS = {
  maxConnectorsPerUser: 24,
  nameMax: 60,
  slugMax: 24,
  urlMax: 500,
  scopeMax: 400,
  clientIdMax: 256,
  maxHeaderNames: 12,
  headerNameMax: 64,
  maxAllowedTools: 100,
  maxDiscoveredTools: 100,
  toolNameMax: 128,
  toolDescriptionMax: 600,
  softActiveToolBudgetPerAgent: 25,
  hardActiveToolBudgetPerAgent: 60,
  approvalTimeoutMs: 120_000,
} as const;

export interface McpDiscoveredToolDTO {
  name: string;
  description: string;
  riskClass: McpToolRiskClass;
  schemaHash: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export interface McpConnectorDTO {
  id: string;
  name: string;
  slug: string;
  url: string;
  authType: McpAuthType;
  enabled: boolean;
  agentScopeMode: McpAgentScopeMode;
  scopedActors: ActorId[];
  writePolicy: McpWritePolicy;
  allowedTools: string[];
  pinnedHashes: Record<string, string>;
  discoveredTools: McpDiscoveredToolDTO[];
  oauthClientId: string;
  oauthScope: string;
  oauthRegistrationMode: McpOAuthRegistrationMode;
  headerNames: string[];
  negotiatedProtocolVersion: string;
  serverName: string;
  serverVersion: string;
  lastDiscoveredAt: string | null;
}

export type McpVaultHealthState =
  | 'public'
  | 'connected'
  | 'configured'
  | 'needs_auth'
  | 'expired'
  | 'step_up_required'
  | 'circuit_open';

export interface McpConnectorRuntimeStatus {
  connectorId: string;
  state: McpVaultHealthState;
  hasCredential: boolean;
  credentialHint?: string;
  headerNames?: string[];
  expiresAt?: number | null;
  hasRefreshToken?: boolean;
  grantedScope?: string;
  requiredScope?: string;
  circuitOpenUntil?: number | null;
  lastError?: string | null;
}

export interface McpStatusResponse {
  ok: boolean;
  vaultPersistence: 'encrypted_vault' | 'session_memory';
  callbackUrl: string;
  clientMetadataUrl: string;
  connectors: Record<string, McpConnectorRuntimeStatus>;
}

export interface McpDiscoverResponse {
  ok: boolean;
  connectorId: string;
  negotiatedProtocolVersion: string;
  serverName: string;
  serverVersion: string;
  latencyMs: number;
  tools: Array<
    McpDiscoveredToolDTO & {
      rawDescription: string;
      inputSchema: Record<string, unknown>;
      driftedFromPin: boolean;
      previousHash?: string;
    }
  >;
}

export interface McpApprovalRequestEvent {
  approvalId: string;
  connectorId: string;
  connectorName: string;
  toolName: string;
  namespacedTool: string;
  riskClass: McpToolRiskClass;
  args: Record<string, unknown>;
  toolDescription: string;
  schemaHash: string;
  actorId: ActorId;
  taskId?: string;
  expiresAt: number;
}

export type McpApprovalAction = 'approve_once' | 'approve_turn' | 'deny';

export interface McpStepUpEvent {
  connectorId: string;
  connectorName: string;
  requiredScope: string;
  message: string;
  actorId: ActorId;
  taskId?: string;
}

export interface McpDriftEvent {
  connectorId: string;
  connectorName: string;
  quarantinedTools: string[];
}

export interface McpPresetDefinition {
  id: string;
  label: string;
  name: string;
  slug: string;
  url: string;
  authType: McpAuthType;
  description: string;
}

export const MCP_PRESETS: McpPresetDefinition[] = [
  {
    id: 'linear',
    label: 'Linear',
    name: 'Linear Workspace',
    slug: 'linear',
    url: 'https://mcp.linear.app/mcp',
    authType: 'oauth',
    description: 'Issues, cycles, projects, and team roadmaps over Streamable HTTP.',
  },
  {
    id: 'notion',
    label: 'Notion',
    name: 'Notion Workspace',
    slug: 'notion',
    url: 'https://mcp.notion.com/mcp',
    authType: 'oauth',
    description: 'Search pages, databases, and structured knowledge bases.',
  },
  {
    id: 'sentry',
    label: 'Sentry',
    name: 'Sentry Monitoring',
    slug: 'sentry',
    url: 'https://mcp.sentry.dev/mcp',
    authType: 'oauth',
    description: 'Inspect production errors, stack traces, and release health.',
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    name: 'Cloudflare Docs',
    slug: 'cloudflare',
    url: 'https://docs.mcp.cloudflare.com/mcp',
    authType: 'none',
    description: 'Public Streamable HTTP MCP server for Cloudflare platform documentation.',
  },
];
