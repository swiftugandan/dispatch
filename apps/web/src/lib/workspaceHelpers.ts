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

export function formatWorkerToolStart(
  name: string,
  inputObj: Record<string, unknown> | undefined,
): { label: string; detail: string } {
  const label =
    typeof inputObj?.title === 'string'
      ? inputObj.title
      : name === 'web_search'
        ? `Searching web: "${String(inputObj?.query ?? '').slice(0, 64)}"`
        : name === 'read_url'
          ? `Reading URL: ${String(inputObj?.url ?? '').slice(0, 64)}`
          : name === 'inspect_board_deliverable'
            ? `Reading card ${String(inputObj?.taskRef ?? '')}`
            : name === 'write_file'
              ? `Writing ${String(inputObj?.path ?? '')}`
              : name === 'read_file'
                ? `Reading ${String(inputObj?.path ?? '')}`
                : name === 'delete_file'
                  ? `Deleting ${String(inputObj?.path ?? '')}`
                  : name === 'list_files'
                    ? 'Listing workspace files'
                    : name === 'run_code'
                      ? `Running ${String(inputObj?.language ?? 'code')} script`
                      : name === 'run_command'
                        ? `Running ${String(inputObj?.command ?? 'command')}`
                        : name === 'submit_deliverable'
                          ? 'Submitted final deliverable'
                          : name.replace(/_/g, ' ');

  const detail =
    name === 'submit_deliverable'
      ? String(inputObj?.summary ?? 'Saved deliverable for Elena to review.')
      : name === 'write_file'
        ? `Saved ${String(inputObj?.path ?? '')} (${String(inputObj?.content ?? '').length} chars)`
        : name === 'run_code'
          ? `Language: ${String(inputObj?.language ?? '')}${inputObj?.filename ? ` · ${String(inputObj.filename)}` : ''}`
          : name === 'record_finding' && typeof inputObj?.finding === 'string'
            ? inputObj.finding
            : name === 'record_decision' && typeof inputObj?.decision === 'string'
              ? inputObj.decision
              : name === 'record_step' && typeof inputObj?.step === 'string'
                ? inputObj.step
                : name === 'check_criterion' && typeof inputObj?.criterion === 'string'
                  ? inputObj.criterion
                  : JSON.stringify(inputObj ?? {});

  return { label, detail };
}
