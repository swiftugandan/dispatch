import crypto from 'crypto';
import type { ServerResponse } from 'http';
import {
  ACTOR_ROSTER,
  ALL_ACTOR_IDS,
  COLUMN_ORDER,
  MCP_VALIDATION_LIMITS,
  VALID_MCP_AUTH_TYPES,
  VALID_MCP_REG_MODES,
  VALID_MCP_WRITE_POLICIES,
  VALIDATION_LIMITS,
  WORKER_IDS,
  countWords,
  type ActorId,
  type AgentOverrideDTO,
  type BoardTaskDTO,
  type ColumnId,
  type McpAuthType,
  type McpConnectorDTO,
  type ModelId,
  type PriorityLevel,
  type WorkerActorId,
} from '@dispatch/contracts';
import { assertSafePublicUrlSync, llmTokensTotal, logger } from '@dispatch/platform';

export const DEFAULT_MODEL_ID: ModelId = 'qwen2.5-coder:14b';
export const MAX_CONCURRENT_WORKERS_PER_USER = 4;
export const MAX_TASKS_PER_REQUEST = 200;
export const MAX_CHECKPOINT_BYTES = 4 * 1024 * 1024;
export const MAX_CHIEF_TURN_MS = 180_000;
export const MAX_WORKER_TURN_MS = 240_000;

const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._:/-]{1,96}$/;

export type SseResponseLike = ServerResponse;

export function clampString(val: unknown, max: number): string {
  const str = typeof val === 'string' ? val : String(val ?? '');
  return str.slice(0, max);
}

export function isWorkerId(val: unknown): val is WorkerActorId {
  return typeof val === 'string' && (WORKER_IDS as string[]).includes(val);
}

export function isColumnId(val: unknown): val is ColumnId {
  return typeof val === 'string' && (COLUMN_ORDER as string[]).includes(val);
}

export function isPriority(val: unknown): val is PriorityLevel {
  return val === 'low' || val === 'medium' || val === 'high';
}

export function isValidMcpAuthType(val: unknown): val is McpAuthType {
  return typeof val === 'string' && (VALID_MCP_AUTH_TYPES as readonly string[]).includes(val);
}

export function resolveModelId(raw: unknown, fallback: ModelId = DEFAULT_MODEL_ID): ModelId {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed && trimmed !== 'default' && SAFE_MODEL_ID_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return fallback;
}

export function normalizeAgentOverrides(raw: unknown): Partial<Record<ActorId, AgentOverrideDTO>> {
  const result: Partial<Record<ActorId, AgentOverrideDTO>> = {};
  if (!raw || typeof raw !== 'object') return result;
  const record = raw as Record<string, unknown>;
  for (const id of ALL_ACTOR_IDS) {
    const entry = record[id];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const modelRaw = typeof obj.model === 'string' ? obj.model.trim() : '';
    const model =
      modelRaw === 'default' || !modelRaw
        ? 'default'
        : SAFE_MODEL_ID_RE.test(modelRaw)
          ? modelRaw
          : 'default';
    result[id] = {
      actorId: id,
      role: clampString(obj.role, 60).trim() || ACTOR_ROSTER[id].role,
      specialty: clampString(obj.specialty, 240).trim(),
      instructions: clampString(obj.instructions, 4000).trim(),
      model,
    };
  }
  return result;
}

export function normalizeBoardTasks(raw: unknown): BoardTaskDTO[] {
  if (!Array.isArray(raw)) return [];
  const tasks: BoardTaskDTO[] = [];
  for (const item of raw.slice(0, MAX_TASKS_PER_REQUEST)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = clampString(obj.id, 128).trim();
    if (!id) continue;
    const rawAssignee = obj.assigneeId;
    const assigneeId: BoardTaskDTO['assigneeId'] = isWorkerId(rawAssignee) ? rawAssignee : 'none';
    const orderNum = Number(obj.order);
    const revNum = Number(obj.revisionCount);
    tasks.push({
      id,
      code: clampString(obj.code, 16).trim() || 'D-01',
      title: clampString(obj.title, VALIDATION_LIMITS.titleMax).trim() || 'Untitled Task',
      description: clampString(obj.description, VALIDATION_LIMITS.descriptionMax),
      column: isColumnId(obj.column) ? obj.column : 'backlog',
      priority: isPriority(obj.priority) ? obj.priority : 'medium',
      assigneeId,
      liveStatus: clampString(obj.liveStatus, VALIDATION_LIMITS.liveStatusMax),
      deliverable: clampString(obj.deliverable, VALIDATION_LIMITS.deliverableMax),
      chiefNotes: clampString(obj.chiefNotes, VALIDATION_LIMITS.chiefNotesMax),
      revisionCount: Number.isFinite(revNum) ? Math.min(100, Math.max(0, Math.round(revNum))) : 0,
      order: Number.isFinite(orderNum) ? Math.min(1_000_000, Math.max(-1_000_000, orderNum)) : 0,
    });
  }
  return tasks;
}

export function normalizeMcpConnectors(
  raw: unknown,
  options: { allowLocalUrls?: boolean } = {},
): McpConnectorDTO[] {
  if (!Array.isArray(raw)) return [];
  const out: McpConnectorDTO[] = [];
  for (const item of raw.slice(0, MCP_VALIDATION_LIMITS.maxConnectorsPerUser)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = clampString(obj.id, 128).trim();
    const url = clampString(obj.url, MCP_VALIDATION_LIMITS.urlMax).trim();
    const validScheme = options.allowLocalUrls
      ? url.startsWith('https://') || url.startsWith('http://')
      : url.startsWith('https://');
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || !validScheme) continue;
    try {
      assertSafePublicUrlSync(url, { allowLocalUrls: options.allowLocalUrls });
    } catch {
      continue;
    }
    const slugRaw = clampString(obj.slug, MCP_VALIDATION_LIMITS.slugMax)
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/^_+|_+$/g, '');
    const slug = slugRaw || 'mcp';
    const authType: McpAuthType = isValidMcpAuthType(obj.authType) ? obj.authType : 'none';
    const agentScopeMode = obj.agentScopeMode === 'selected' ? 'selected' : 'all';
    const scopedActors = Array.isArray(obj.scopedActors)
      ? obj.scopedActors.filter(
          (a): a is ActorId =>
            typeof a === 'string' && (ALL_ACTOR_IDS as readonly string[]).includes(a),
        )
      : [];
    const writePolicy =
      typeof obj.writePolicy === 'string' &&
      (VALID_MCP_WRITE_POLICIES as readonly string[]).includes(obj.writePolicy)
        ? (obj.writePolicy as McpConnectorDTO['writePolicy'])
        : 'confirm';
    const allowedTools = Array.isArray(obj.allowedTools)
      ? obj.allowedTools
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .slice(0, MCP_VALIDATION_LIMITS.maxAllowedTools)
          .map((t) => t.trim().slice(0, MCP_VALIDATION_LIMITS.toolNameMax))
      : [];
    const pinnedHashes: Record<string, string> = {};
    if (
      obj.pinnedHashes &&
      typeof obj.pinnedHashes === 'object' &&
      !Array.isArray(obj.pinnedHashes)
    ) {
      for (const [k, v] of Object.entries(obj.pinnedHashes as Record<string, unknown>).slice(
        0,
        MCP_VALIDATION_LIMITS.maxAllowedTools,
      )) {
        if (typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v)) {
          pinnedHashes[k.slice(0, MCP_VALIDATION_LIMITS.toolNameMax)] = v.toLowerCase();
        }
      }
    }
    const oauthRegistrationMode =
      typeof obj.oauthRegistrationMode === 'string' &&
      (VALID_MCP_REG_MODES as readonly string[]).includes(obj.oauthRegistrationMode)
        ? (obj.oauthRegistrationMode as McpConnectorDTO['oauthRegistrationMode'])
        : 'none';
    out.push({
      id,
      name: clampString(obj.name, MCP_VALIDATION_LIMITS.nameMax).trim() || 'MCP Connector',
      slug,
      url,
      authType,
      enabled: obj.enabled === true,
      agentScopeMode,
      scopedActors,
      writePolicy,
      allowedTools,
      pinnedHashes,
      discoveredTools: [],
      oauthClientId: clampString(obj.oauthClientId, MCP_VALIDATION_LIMITS.clientIdMax).trim(),
      oauthScope: clampString(obj.oauthScope, MCP_VALIDATION_LIMITS.scopeMax).trim(),
      oauthRegistrationMode,
      headerNames: Array.isArray(obj.headerNames)
        ? obj.headerNames
            .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
            .slice(0, MCP_VALIDATION_LIMITS.maxHeaderNames)
        : [],
      negotiatedProtocolVersion: clampString(obj.negotiatedProtocolVersion, 32).trim(),
      serverName: clampString(obj.serverName, 120).trim(),
      serverVersion: clampString(obj.serverVersion, 64).trim(),
      lastDiscoveredAt:
        typeof obj.lastDiscoveredAt === 'string' ? obj.lastDiscoveredAt.slice(0, 64) : null,
    });
  }
  return out;
}

export function getDateAnchor(): string {
  const now = new Date();
  const endDate = now.toISOString().slice(0, 10);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const weekday = now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const readable = now.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return `Current Date Anchor: ${weekday}, ${readable} (${endDate} UTC). Last 7 days window: ${weekAgo} through ${endDate}.`;
}

export function decodeCheckpoint(base64?: string | null): Uint8Array | undefined {
  if (!base64 || typeof base64 !== 'string') return undefined;
  try {
    const buf = Buffer.from(base64, 'base64');
    if (buf.byteLength === 0 || buf.byteLength > MAX_CHECKPOINT_BYTES) return undefined;
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return undefined;
  }
}

export function encodeCheckpoint(bytes: Uint8Array | undefined): string | null {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_CHECKPOINT_BYTES) return null;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

export function setupSse(res: SseResponseLike): void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
}

export function startSseHeartbeat(res: SseResponseLike): ReturnType<typeof setInterval> {
  return setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    res.write(': keepalive\n\n');
  }, 15_000);
}

export function sendSse(
  res: SseResponseLike,
  payload: Record<string, unknown>,
  eventId?: string,
): void {
  if (res.writableEnded || res.destroyed) return;
  if (eventId) {
    res.write(`id: ${eventId}\ndata: ${JSON.stringify(payload)}\n\n`);
    return;
  }
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function computeBoardHash(tasks: BoardTaskDTO[], activeTaskIds: string[]): string {
  const canonical = JSON.stringify({
    active: [...activeTaskIds].sort(),
    tasks: [...tasks]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((t) => ({
        id: t.id,
        code: t.code,
        title: t.title,
        descriptionHash: crypto
          .createHash('sha1')
          .update(t.description || '')
          .digest('hex')
          .slice(0, 8),
        column: t.column,
        priority: t.priority,
        assigneeId: t.assigneeId,
        liveStatus: t.liveStatus,
        chiefNotesHash: crypto
          .createHash('sha1')
          .update(t.chiefNotes || '')
          .digest('hex')
          .slice(0, 8),
        revisionCount: t.revisionCount,
        landState: t.landState ?? 'open',
        touchedPaths: t.touchedPaths ?? [],
        deliverableHash: crypto
          .createHash('sha1')
          .update(t.deliverable || '')
          .digest('hex')
          .slice(0, 8),
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function logUsageMetrics(
  label: string,
  usage:
    | {
        inputTokens?: number | null;
        outputTokens?: number | null;
        cacheReadTokens?: number | null;
        cacheWriteTokens?: number | null;
      }
    | undefined,
  model = 'default',
  provider = 'local_openai',
): void {
  if (!usage) return;
  const input = Number(usage.inputTokens ?? 0);
  const output = Number(usage.outputTokens ?? 0);
  const cacheRead = Number(usage.cacheReadTokens ?? 0);
  const cacheWrite = Number(usage.cacheWriteTokens ?? 0);
  const totalPrompt = input + cacheRead;
  const hitPct = totalPrompt > 0 ? Math.round((cacheRead / totalPrompt) * 100) : 0;

  if (input > 0) llmTokensTotal.inc({ provider, model, direction: 'input' }, input);
  if (output > 0) llmTokensTotal.inc({ provider, model, direction: 'output' }, output);
  if (cacheRead > 0) llmTokensTotal.inc({ provider, model, direction: 'cache_read' }, cacheRead);

  logger.info('llm_usage', {
    label,
    provider,
    model,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    cacheHitPct: hitPct,
  });
}

export function formatBoardSnapshot(tasks: BoardTaskDTO[], activeTaskIds: string[]): string {
  if (tasks.length === 0) {
    return 'The Kanban board is currently empty.';
  }
  const activeSet = new Set(activeTaskIds);
  const codeOf = new Map(tasks.map((t) => [t.id, t.code]));
  return COLUMN_ORDER.map((col) => {
    const items = tasks.filter((t) => t.column === col);
    if (items.length === 0) return `## ${col.toUpperCase()} (0)\n- (none)`;
    const lines = items.map((t) => {
      const runningTag = activeSet.has(t.id) ? ' [RUNNING LIVE]' : '';
      const assignee =
        t.assigneeId === 'none'
          ? 'Unassigned'
          : `${ACTOR_ROSTER[t.assigneeId].name} (${t.assigneeId})`;
      const deliverableTag = t.deliverable ? ` | deliverable: ${countWords(t.deliverable)}w` : '';
      const landTag = t.landState && t.landState !== 'open' ? ` | change: ${t.landState.replace(/_/g, ' ')}` : '';
      const dependsTag =
        t.dependsOnTaskId && codeOf.has(t.dependsOnTaskId) ? ` | builds on ${codeOf.get(t.dependsOnTaskId)}` : '';
      const steps = tasks.filter((s) => s.parentTaskId === t.id).map((s) => s.code);
      const planTag = steps.length > 0 ? ` | PLAN, no work of its own; steps: ${steps.join(', ')}` : '';
      const stepTag = t.parentTaskId && codeOf.has(t.parentTaskId) ? ` | step of ${codeOf.get(t.parentTaskId)}` : '';
      const paths = t.touchedPaths ?? [];
      const pathsTag =
        paths.length > 0 && t.landState !== 'landed'
          ? ` | files: ${paths.slice(0, 6).join(', ')}${paths.length > 6 ? ` +${paths.length - 6} more` : ''}`
          : '';
      return `- [${t.id}] ${t.code} | "${t.title}" | ${t.priority} | ${assignee}${runningTag} | ${t.liveStatus || 'idle'}${deliverableTag}${landTag}${planTag}${stepTag}${dependsTag}${pathsTag}`;
    });
    return `## ${col.toUpperCase()} (${items.length})\n${lines.join('\n')}`;
  }).join('\n\n');
}
