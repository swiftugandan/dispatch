import type { StoredMcpConnector, StoredTask } from './store';
import { ACTOR_ROSTER, type ActorId, type BoardTaskDTO, type McpConnectorDTO } from '@dispatch/contracts';

export function toMcpConnectorDTO(c: StoredMcpConnector): McpConnectorDTO {
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    url: c.url,
    enabled: Boolean(c.enabled),
    authType: c.authType,
    oauthClientId: c.oauthClientId ?? '',
    oauthScope: c.oauthScope ?? '',
    oauthRegistrationMode: c.oauthRegistrationMode ?? 'none',
    headerNames: Array.isArray(c.headerNames) ? c.headerNames : [],
    agentScopeMode: c.agentScopeMode ?? 'all',
    scopedActors: Array.isArray(c.scopedActors) ? c.scopedActors : [],
    writePolicy: c.writePolicy ?? 'confirm',
    allowedTools: Array.isArray(c.allowedTools) ? c.allowedTools : [],
    pinnedHashes: c.pinnedHashes ?? {},
    discoveredTools: Array.isArray(c.discoveredTools) ? c.discoveredTools : [],
    negotiatedProtocolVersion: c.negotiatedProtocolVersion ?? '',
    serverName: c.serverName ?? '',
    serverVersion: c.serverVersion ?? '',
    lastDiscoveredAt: c.lastDiscoveredAt ?? null,
  };
}

export function toBoardTaskDTO(t: StoredTask): BoardTaskDTO {
  return {
    id: t.id,
    code: t.code,
    title: t.title,
    description: t.description,
    column: t.column,
    priority: t.priority,
    assigneeId: t.assigneeId,
    liveStatus: t.liveStatus,
    deliverable: t.deliverable,
    chiefNotes: t.chiefNotes,
    revisionCount: t.revisionCount,
    order: t.order,
  };
}

export function isConfigOrAuthError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('gemini_api_key') ||
    lower.includes('authentication required') ||
    lower.includes('verified email') ||
    lower.includes('rate-limited') ||
    lower.includes('quota')
  );
}

export function formatToolActionLabel(
  toolName: string,
  input: Record<string, unknown> | undefined,
): string {
  if (!input) return toolName.replace(/_/g, ' ');
  switch (toolName) {
    case 'assign_task': {
      const who =
        typeof input.assigneeId === 'string' && input.assigneeId in ACTOR_ROSTER
          ? ACTOR_ROSTER[input.assigneeId as ActorId].name
          : String(input.assigneeId ?? '');
      return `Assigned ${String(input.taskId ?? '')} → ${who}`;
    }
    case 'create_task':
      return `Created "${String(input.title ?? 'task').slice(0, 48)}"`;
    case 'revise_plan':
      return `Revised plan ${String(input.plan ?? '')}`;
    case 'plan_task': {
      const steps = Array.isArray(input.steps) ? input.steps.length : 0;
      return `Planned ${String(input.taskId ?? input.title ?? 'work')} in ${steps} steps`;
    }
    case 'move_task':
      return `Moved ${String(input.taskId ?? '')} → ${String(input.column ?? '').replace(/_/g, ' ')}`;
    case 'review_task':
      return `Reviewed ${String(input.taskId ?? '')} (${String(input.verdict ?? 'approve')})`;
    case 'steer_active_agent':
      return `Steered active agent on ${String(input.taskId ?? '')}`;
    case 'inspect_deliverable':
      return `Inspected ${String(input.taskId ?? '')}`;
    case 'list_board':
      return 'Checked board state';
    case 'web_search':
      return `Searched: "${String(input.query ?? '').slice(0, 60)}"`;
    case 'read_url':
      return `Read: ${String(input.url ?? '').slice(0, 60)}`;
    case 'inspect_board_deliverable':
      return `Read peer card ${String(input.taskRef ?? '')}`;
    case 'list_files':
      return 'Listed sandbox files';
    case 'read_file':
      return `Read ${String(input.path ?? '')}`;
    case 'write_file':
      return `Wrote ${String(input.path ?? '')}`;
    case 'delete_file':
      return `Deleted ${String(input.path ?? '')}`;
    case 'run_code':
      return `Ran ${String(input.language ?? 'code')}${input.filename ? ` (${String(input.filename)})` : ''}`;
    case 'run_command':
      return `Ran ${String(input.command ?? 'cmd')}`;
    default:
      return toolName.replace(/_/g, ' ');
  }
}
