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
    let errText = `Request failed (${response.status})`;
    try {
      const json = await response.json();
      if (json?.error || json?.message) errText = String(json.error || json.message);
    } catch {
      // keep default message
    }
    throw new Error(errText);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const parts = buffer.split('\n\n');
    buffer = parts.pop() ?? '';

    for (const rawBlock of parts) {
      const line = rawBlock
        .split('\n')
        .find((l) => l.startsWith('data:'));
      if (!line) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      try {
        const parsed = JSON.parse(jsonStr);
        await onEvent(parsed);
      } catch (parseErr) {
        console.warn('Skipped malformed SSE payload:', parseErr);
      }
    }
  }

  if (buffer.trim().startsWith('data:')) {
    const jsonStr = buffer.trim().slice(5).trim();
    if (jsonStr) {
      try {
        await onEvent(JSON.parse(jsonStr));
      } catch {
        // ignore trailing partial chunk
      }
    }
  }
}
