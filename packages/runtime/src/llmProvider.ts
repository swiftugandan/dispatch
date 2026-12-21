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
          const resp = await globalThis.fetch(input, {
            ...init,
            headers,
            redirect: init?.redirect ?? 'manual',
          });
          const outcome = resp.ok ? 'ok' : `http_${resp.status}`;
          const elapsedSec = Number(process.hrtime.bigint() - startedNs) / 1e9;
          llmRequestsTotal.inc({ provider: providerLabel, model, role, outcome });
          llmLatencySeconds.observe({ provider: providerLabel, model, role, outcome }, elapsedSec);
          return resp;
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

export async function resolveLlmEngineConfig(
  config: ServerConfig,
  requestedModel?: string | null,
  role: 'chief' | 'worker' = 'worker',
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
      fetch: createDispatchFetch('gemini', model, role),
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
    fetch: createDispatchFetch('local_openai', model, role),
  };
}
