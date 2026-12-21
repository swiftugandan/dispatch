import http from 'http';
import type { FxFetch } from 'libfx/node';
import {
  llmLatencySeconds,
  llmRequestsTotal,
  withSpan,
  type ServerConfig,
} from '@dispatch/platform';

export interface ResolvedLlmEngineConfig {
  provider:
    | 'google'
    | {
        name: string;
        baseUrl: string;
        modelDefaults: {
          contextWindow: number;
          maxOutputTokens: number;
          supportsToolUse: boolean;
        };
      };
  providerLabel: string;
  model: string;
  apiKey: string;
  fetch: FxFetch;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

let activeLoopbackProxy: {
  upstreamBase: string;
  localBaseUrl: string;
  server: http.Server;
} | null = null;

/**
 * libfx custom-provider requires `baseUrl` to be `https://` or `http://` on loopback.
 * Inside Docker Compose where Ollama / vLLM / llama.cpp runs on an internal hostname like
 * `http://ollama:11434/v1`, we bind a tiny loopback forwarder on `127.0.0.1:0`.
 */
async function ensureLoopbackBaseUrl(rawBaseUrl: string): Promise<string> {
  const cleanBase = rawBaseUrl.replace(/\/+$/, '');
  const parsed = new URL(cleanBase);
  if (
    parsed.protocol === 'https:' ||
    (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname))
  ) {
    return cleanBase;
  }
  if (parsed.protocol !== 'http:') {
    throw new Error('LOCAL_LLM_BASE_URL must use http:// or https://.');
  }

  if (activeLoopbackProxy && activeLoopbackProxy.upstreamBase === cleanBase) {
    return activeLoopbackProxy.localBaseUrl;
  }

  await closeLocalLlmProxy();

  const upstreamOrigin = parsed.origin;
  const upstreamPathPrefix = parsed.pathname.replace(/\/+$/, '');

  const server = http.createServer((req, res) => {
    const reqPath = req.url ?? '/';
    const targetUrl = new URL(`${upstreamOrigin}${reqPath}`);
    const upstreamReq = http.request(
      targetUrl,
      {
        method: req.method,
        headers: {
          ...req.headers,
          host: parsed.host,
        },
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Local LLM upstream unreachable: ${err.message}` }));
      } else {
        res.destroy();
      }
    });
    req.pipe(upstreamReq);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind local LLM loopback proxy.');
  }
  const localBaseUrl = `http://127.0.0.1:${addr.port}${upstreamPathPrefix}`;
  activeLoopbackProxy = {
    upstreamBase: cleanBase,
    localBaseUrl,
    server,
  };
  return localBaseUrl;
}

export async function closeLocalLlmProxy(): Promise<void> {
  if (!activeLoopbackProxy) return;
  const srv = activeLoopbackProxy.server;
  activeLoopbackProxy = null;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
}

const OPENAI_REASONING_MODEL_RE = /^(?:[\w.-]+\/)?(gpt-5|o\d)/i;

/**
 * OpenAI's GPT-5 and o-series chat models (including Azure OpenAI deployments of them) reject
 * `max_tokens` and any non-default sampling parameter. Rewrite an OpenAI-compatible chat request
 * body so those models accept it; bodies for other models are returned unchanged.
 */
export function adaptOpenAiChatBody(rawBody: string): string {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return rawBody;
  }
  if (typeof body.model !== 'string' || !OPENAI_REASONING_MODEL_RE.test(body.model)) {
    return rawBody;
  }
  if ('max_tokens' in body) {
    body.max_completion_tokens ??= body.max_tokens;
    delete body.max_tokens;
  }
  delete body.temperature;
  delete body.top_p;
  return JSON.stringify(body);
}

/**
 * Azure OpenAI streams a leading chunk that has an empty `choices` array and only carries
 * content-filter results. Strict OpenAI stream parsers reject it, so it is dropped. A chunk with
 * empty `choices` that carries `usage` (the final usage chunk) is kept.
 */
export function isEmptyOpenAiStreamEvent(sseEvent: string): boolean {
  const dataLine = sseEvent.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return false;
  const payload = dataLine.slice(5).trim();
  if (!payload || payload === '[DONE]') return false;
  try {
    const chunk = JSON.parse(payload) as { choices?: unknown; usage?: unknown };
    return Array.isArray(chunk.choices) && chunk.choices.length === 0 && !chunk.usage;
  } catch {
    return false;
  }
}

function dropEmptyOpenAiStreamEvents(resp: Response): Response {
  const contentType = resp.headers.get('content-type') ?? '';
  if (!resp.body || !contentType.includes('text/event-stream')) return resp;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  const emit = (controller: TransformStreamDefaultController<Uint8Array>, event: string) => {
    if (!isEmptyOpenAiStreamEvent(event)) controller.enqueue(encoder.encode(`${event}\n\n`));
  };
  const filtered = resp.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // A CRLF pair can straddle two chunks, so normalise after appending to the buffer.
        buffer = (buffer + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          emit(controller, buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf('\n\n');
        }
      },
      flush(controller) {
        if (buffer.trim()) emit(controller, buffer.trimEnd());
      },
    }),
  );
  // The re-encoded body no longer matches the upstream length or encoding.
  const headers = new Headers(resp.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  return new Response(filtered, { status: resp.status, statusText: resp.statusText, headers });
}

export function createDispatchFetch(
  providerLabel = 'local_openai',
  model = 'default',
  role: 'chief' | 'worker' = 'worker',
): FxFetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has('User-Agent')) {
      headers.set('User-Agent', 'dispatch-agent/1.0');
    }
    const startedNs = process.hrtime.bigint();
    return withSpan(
      'llm.http_request',
      {
        'llm.provider': providerLabel,
        'llm.model': model,
        'llm.role': role,
      },
      async () => {
        try {
          const body =
            providerLabel === 'local_openai' && typeof init?.body === 'string'
              ? adaptOpenAiChatBody(init.body)
              : init?.body;
          const resp = await globalThis.fetch(input, {
            ...init,
            body,
            headers,
            redirect: init?.redirect ?? 'manual',
          });
          const result = providerLabel === 'local_openai' ? dropEmptyOpenAiStreamEvents(resp) : resp;
          const outcome = resp.ok ? 'ok' : `http_${resp.status}`;
          const elapsedSec = Number(process.hrtime.bigint() - startedNs) / 1e9;
          llmRequestsTotal.inc({ provider: providerLabel, model, role, outcome });
          llmLatencySeconds.observe({ provider: providerLabel, model, role, outcome }, elapsedSec);
          return result;
        } catch (err) {
          const elapsedSec = Number(process.hrtime.bigint() - startedNs) / 1e9;
          llmRequestsTotal.inc({
            provider: providerLabel,
            model,
            role,
            outcome: 'network_error',
          });
          llmLatencySeconds.observe(
            { provider: providerLabel, model, role, outcome: 'network_error' },
            elapsedSec,
          );
          throw err;
        }
      },
    );
  };
}

/** How long a rate-limited request waits at most before it is sent again, and how often. */
const RATE_LIMIT_MAX_WAIT_SECONDS = 60;
const RATE_LIMIT_RETRIES = 5;

/**
 * Sends a rate-limited request (429) again after the pause the provider asks for, capped at a
 * minute, so the agent continues as soon as the provider allows. The engine only sees the 429 if
 * every retry is refused; on its own it would back off for several minutes, whatever the
 * provider said. `onRateLimited` hears about each pause.
 */
export function retryRateLimits(
  fetch: FxFetch,
  onRateLimited?: (waitSeconds: number, attempt: number) => void,
): FxFetch {
  return async (input, init) => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(input, init);
      // A streamed request body cannot be sent twice.
      const replayable = init?.body === undefined || init.body === null || typeof init.body === 'string';
      if (response.status !== 429 || attempt > RATE_LIMIT_RETRIES || !replayable) return response;
      const header = Number(response.headers.get('retry-after'));
      const asked = Number.isFinite(header) && header > 0 ? header : 2 ** attempt;
      const wait = Math.min(Math.ceil(asked), RATE_LIMIT_MAX_WAIT_SECONDS);
      onRateLimited?.(wait, attempt);
      await response.body?.cancel().catch(() => {});
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) return reject(signal.reason);
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, wait * 1000);
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  };
}

export async function resolveLlmEngineConfig(
  config: ServerConfig,
  requestedModel?: string | null,
  role: 'chief' | 'worker' = 'worker',
  onRateLimited?: (waitSeconds: number, attempt: number) => void,
): Promise<ResolvedLlmEngineConfig> {
  const fallbackModel = role === 'chief' ? config.defaultChiefModel : config.defaultWorkerModel;
  const model =
    typeof requestedModel === 'string' && requestedModel.trim() && requestedModel !== 'default'
      ? requestedModel.trim()
      : fallbackModel;

  if (config.llmProvider === 'gemini') {
    if (!config.geminiApiKey) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Set GEMINI_API_KEY or switch LLM_PROVIDER=local_openai for Ollama/llama.cpp.',
      );
    }
    return {
      provider: 'google',
      providerLabel: 'gemini',
      model,
      apiKey: config.geminiApiKey,
      fetch: retryRateLimits(createDispatchFetch('gemini', model, role), onRateLimited),
    };
  }

  const baseUrl = await ensureLoopbackBaseUrl(config.localLlmBaseUrl);
  return {
    provider: {
      name: 'local_openai',
      baseUrl,
      modelDefaults: {
        contextWindow: 32768,
        maxOutputTokens: 8192,
        supportsToolUse: true,
      },
    },
    providerLabel: 'local_openai',
    model,
    apiKey: config.localLlmApiKey || 'ollama',
    fetch: retryRateLimits(createDispatchFetch('local_openai', model, role), onRateLimited),
  };
}
