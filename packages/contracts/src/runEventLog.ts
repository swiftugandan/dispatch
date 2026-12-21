import type { ActorId, LogKind } from './domain.js';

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

export interface RunEventLogEntry {
  actorId: ActorId;
  kind: LogKind;
  title: string;
  detail: string;
}

/**
 * The activity-log entry a streamed run event produces, or null when the event is not logged.
 * The worker persists these as the run progresses, so the log stays complete even when no
 * browser tab is attached to the run.
 */
export function describeRunEventForLog(
  actorId: ActorId,
  event: Record<string, unknown>,
): RunEventLogEntry | null {
  switch (event.type) {
    case 'tool_start': {
      const name = String(event.name ?? 'tool');
      const input = event.input as Record<string, unknown> | undefined;
      const { label, detail } = formatWorkerToolStart(name, input);
      return { actorId, kind: 'tool', title: label.slice(0, 120), detail: detail.slice(0, 1000) };
    }
    case 'steered':
      return typeof event.text === 'string'
        ? {
            actorId: 'elena',
            kind: 'status',
            title: 'Mid-run steering applied',
            detail: event.text.slice(0, 1000),
          }
        : null;
    case 'mcp_drift': {
      const drift = event.drift as
        | { connectorName?: string; quarantinedTools?: string[] }
        | undefined;
      if (!drift) return null;
      return {
        actorId,
        kind: 'error',
        title: `MCP schema drift: ${drift.connectorName ?? 'connector'}`,
        detail: `Quarantined tools pending re-approval: ${(drift.quarantinedTools ?? []).join(', ')}`,
      };
    }
    case 'mcp_tool': {
      const outcome = String(event.outcome ?? 'ok');
      const hashPrefix =
        typeof event.schemaHashPrefix === 'string' ? event.schemaHashPrefix.trim() : '';
      const durationMs = Number(event.durationMs ?? 0);
      const parts = [
        outcome,
        hashPrefix ? `pin ${hashPrefix}` : '',
        String(event.detail ?? ''),
        durationMs > 0 ? `${durationMs}ms` : '',
      ].filter(Boolean);
      return {
        actorId,
        kind: outcome === 'error' || outcome === 'denied' || outcome === 'blocked' ? 'error' : 'tool',
        title: `${String(event.connectorName ?? 'MCP')}: ${String(event.toolName ?? 'tool')}`,
        detail: parts.join(' · ').slice(0, 1000),
      };
    }
    default:
      return null;
  }
}
