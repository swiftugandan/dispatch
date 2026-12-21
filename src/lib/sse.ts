import { buildApiClientError, parseJsonSafe } from './apiError';

export function parseSseEventBlock(rawBlock: string): string | null {
  const dataLines: string[] = [];
  for (const rawLine of rawBlock.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(':')) continue;
    if (rawLine.startsWith('data:')) {
      const value = rawLine.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }
  if (dataLines.length === 0) return null;
  const joined = dataLines.join('\n').trim();
  return joined || null;
}

export async function streamSsePost(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: Record<string, unknown>) => void | Promise<void>,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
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

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? '';

    for (const rawBlock of parts) {
      const jsonStr = parseSseEventBlock(rawBlock);
      if (!jsonStr) continue;
      try {
        const parsed = JSON.parse(jsonStr);
        await onEvent(parsed);
      } catch (parseErr) {
        console.warn('Skipped malformed SSE payload:', parseErr);
      }
    }
  }

  const trailing = parseSseEventBlock(buffer);
  if (trailing) {
    try {
      await onEvent(JSON.parse(trailing));
    } catch {
      // ignore trailing partial chunk
    }
  }
}
