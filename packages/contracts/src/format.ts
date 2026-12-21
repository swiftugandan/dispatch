import { ACTOR_ROSTER, type ActorId, type AgentOverrideDTO, type BoardTaskDTO } from './domain.js';

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function generateNextTaskCode(tasks: Array<Pick<BoardTaskDTO, 'code'>>): string {
  let maxNum = 0;
  for (const t of tasks) {
    const match = t.code.match(/(\d+)$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `D-${String(maxNum + 1).padStart(2, '0')}`;
}

export function extractTaskRef(input: unknown): string {
  if (typeof input === 'string') return input.trim();
  return '';
}

export function getEffectiveActorRole(
  actorId: ActorId,
  overrides?: Partial<Record<ActorId, AgentOverrideDTO>>,
): string {
  return overrides?.[actorId]?.role?.trim() || ACTOR_ROSTER[actorId].role;
}

export function getEffectiveActorSpecialty(
  actorId: ActorId,
  overrides?: Partial<Record<ActorId, AgentOverrideDTO>>,
): string {
  return overrides?.[actorId]?.specialty?.trim() || ACTOR_ROSTER[actorId].specialty;
}

export function formatRelativeTime(dateMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - dateMs) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(dateMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}k`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}
