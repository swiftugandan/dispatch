import { buildApiClientError, parseJsonSafe } from './apiError';

export interface ParsedSseFrame {
  id?: string;
  data: string;
}

export function parseSseEventFrame(rawBlock: string): ParsedSseFrame | null {
  const dataLines: string[] = [];
  let eventId: string | undefined;
  for (const rawLine of rawBlock.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(':')) continue;
    if (rawLine.startsWith('id:')) {
      const value = rawLine.slice(3);
      eventId = (value.startsWith(' ') ? value.slice(1) : value).trim() || undefined;
    } else if (rawLine.startsWith('data:')) {
      const value = rawLine.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }
  if (dataLines.length === 0) return null;
  const joined = dataLines.join('\n').trim();
  return joined ? { id: eventId, data: joined } : null;
}

export function parseSseEventBlock(rawBlock: string): string | null {
  return parseSseEventFrame(rawBlock)?.data ?? null;
}

async function consumeSseBody(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: Record<string, unknown>, eventId?: string) => void | Promise<void>,
): Promise<string | undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastEventId: string | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? '';

    for (const rawBlock of parts) {
      const frame = parseSseEventFrame(rawBlock);
      if (!frame) continue;
      if (frame.id) lastEventId = frame.id;
      try {
        const parsed = JSON.parse(frame.data) as Record<string, unknown>;
        await onEvent(parsed, frame.id);
      } catch (parseErr) {
        console.warn('Skipped malformed SSE payload:', parseErr);
      }
    }
  }

  const trailing = parseSseEventFrame(buffer);
  if (trailing) {
    if (trailing.id) lastEventId = trailing.id;
    try {
      await onEvent(JSON.parse(trailing.data) as Record<string, unknown>, trailing.id);
    } catch {
      // ignore trailing partial chunk
    }
  }

  return lastEventId;
}

export interface StreamSsePostResult {
  runId?: string;
  lastEventId?: string;
}

export async function streamSsePost(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: Record<string, unknown>, eventId?: string) => void | Promise<void>,
  signal?: AbortSignal,
  headers?: Record<string, string>,
  onRunId?: (runId: string) => void,
): Promise<StreamSsePostResult> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(headers ?? {}) },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok || !response.body) {
    const json = await parseJsonSafe<{
      error?: unknown;
      message?: unknown;
      code?: unknown;
      details?: unknown;
    }>(response);
    throw buildApiClientError(response.status, json, `Request failed (${response.status})`);
  }

  const runId = response.headers.get('X-Run-Id') ?? undefined;
  if (runId && onRunId) onRunId(runId);

  const lastEventId = await consumeSseBody(response.body, onEvent);
  return { runId, lastEventId };
}

export async function streamSseReconnect(
  runId: string,
  lastEventId: string | undefined,
  onEvent: (event: Record<string, unknown>, eventId?: string) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const headers: Record<string, string> = {};
  if (lastEventId) headers['Last-Event-ID'] = lastEventId;
  const response = await fetch(`/api/agent/stream/${encodeURIComponent(runId)}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers,
    signal,
  });
  if (!response.ok || !response.body) {
    const json = await parseJsonSafe<{
      error?: unknown;
      message?: unknown;
      code?: unknown;
      details?: unknown;
    }>(response);
    throw buildApiClientError(response.status, json, `Reconnect failed (${response.status})`);
  }
  return consumeSseBody(response.body, onEvent);
}
