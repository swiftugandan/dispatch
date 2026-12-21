import http from 'http';
import https from 'https';
import zlib from 'zlib';
import {
  DEFAULT_MAX_FETCH_BYTES,
  resolveSafePublicTarget,
  type ResolvedPublicTarget,
} from './urlSafety.ts';

export const MCP_PROTOCOL_VERSION = '2025-11-25';
export const MCP_SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;

export interface SafeHttpRequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  forbidRedirects?: boolean;
  requireHttps?: boolean;
  allowLocalUrls?: boolean;
  signal?: AbortSignal;
  onSseEvent?: (event: { event?: string; data: string; id?: string }) => void;
}

export interface SafeHttpResponse {
  status: number;
  headers: Headers;
  bodyText: string;
  finalUrl: string;
}

export class McpUnauthorizedError extends Error {
  readonly wwwAuthenticate: string | null;
  constructor(message: string, wwwAuthenticate: string | null) {
    super(message);
    this.name = 'McpUnauthorizedError';
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

export class McpInsufficientScopeError extends Error {
  readonly requiredScope: string;
  readonly wwwAuthenticate: string | null;
  constructor(message: string, requiredScope: string, wwwAuthenticate: string | null) {
    super(message);
    this.name = 'McpInsufficientScopeError';
    this.requiredScope = requiredScope;
    this.wwwAuthenticate = wwwAuthenticate;
  }
}

export function parseWwwAuthenticateHeader(header: string | null): {
  scheme: string;
  params: Record<string, string>;
} {
  if (!header) return { scheme: '', params: {} };
  const trimmed = header.trim();
  const spaceIdx = trimmed.indexOf(' ');
  if (spaceIdx === -1) return { scheme: trimmed.toLowerCase(), params: {} };
  const scheme = trimmed.slice(0, spaceIdx).toLowerCase();
  const rest = trimmed.slice(spaceIdx + 1);
  const params: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(rest)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] !== undefined ? match[2] : (match[3] ?? '');
    params[key] = val;
  }
  return { scheme, params };
}

function createSseLineDecoder(
  onEvent: (event: { event?: string; data: string; id?: string }) => void,
) {
  let buffer = '';
  let currentEvent: string | undefined;
  let currentId: string | undefined;
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length > 0) {
      onEvent({
        event: currentEvent,
        id: currentId,
        data: dataLines.join('\n'),
      });
    }
    currentEvent = undefined;
    currentId = undefined;
    dataLines = [];
  };

  return {
    push(chunk: string) {
      buffer += chunk.replace(/\r\n/g, '\n');
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line === '') {
          flush();
        } else if (!line.startsWith(':')) {
          const colonIdx = line.indexOf(':');
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          const rawVal = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
          const val = rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal;
          if (field === 'event') currentEvent = val;
          else if (field === 'id') currentId = val;
          else if (field === 'data') dataLines.push(val);
        }
        newlineIdx = buffer.indexOf('\n');
      }
    },
    end() {
      if (buffer.length > 0) {
        const line = buffer;
        buffer = '';
        if (line.startsWith('data:')) {
          const rawVal = line.slice(5);
          dataLines.push(rawVal.startsWith(' ') ? rawVal.slice(1) : rawVal);
        }
      }
      flush();
    },
  };
}

function executePinnedHttpRequest(
  target: ResolvedPublicTarget,
  opts: Required<Pick<SafeHttpRequestOptions, 'method' | 'timeoutMs' | 'maxBytes'>> & {
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    onSseEvent?: SafeHttpRequestOptions['onSseEvent'];
  },
): Promise<{ status: number; headers: Headers; bodyText: string; location?: string }> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      const err = new Error('Request aborted.');
      err.name = 'AbortError';
      reject(err);
      return;
    }

    const isHttps = target.url.protocol === 'https:';
    const mod = isHttps ? https : http;
    const reqHeaders: Record<string, string> = {
      'User-Agent': 'DispatchMCP/1.0',
      'Accept-Encoding': 'identity',
      ...opts.headers,
    };
    if (opts.body !== undefined) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(opts.body, 'utf8'));
    }

    let settled = false;
    const finish = (err?: Error, value?: { status: number; headers: Headers; bodyText: string; location?: string }) => {
      if (settled) return;
      settled = true;
      if (opts.signal && onAbort) {
        opts.signal.removeEventListener('abort', onAbort);
      }
      if (err) reject(err);
      else resolve(value!);
    };

    const req = mod.request(
      target.url,
      {
        method: opts.method,
        timeout: opts.timeoutMs,
        headers: reqHeaders,
        lookup: (_hostname, lookupOpts, cb) => {
          if (lookupOpts && typeof lookupOpts === 'object' && lookupOpts.all) {
            cb(null, [{ address: target.pinnedAddress, family: target.pinnedFamily }]);
            return;
          }
          cb(null, target.pinnedAddress, target.pinnedFamily);
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) v.forEach((item) => headers.append(k, item));
          else headers.set(k, v);
        }
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;

        if ((status >= 300 && status < 400) || status === 202 || status === 204 || status === 304) {
          res.resume();
          finish(undefined, { status, headers, bodyText: '', location });
          return;
        }

        const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
        const stream: NodeJS.ReadableStream =
          encoding === 'gzip'
            ? res.pipe(zlib.createGunzip())
            : encoding === 'deflate'
              ? res.pipe(zlib.createInflate())
              : encoding === 'br'
                ? res.pipe(zlib.createBrotliDecompress())
                : res;

        const isSse = (headers.get('content-type') || '').toLowerCase().includes('text/event-stream');
        const sseDecoder = isSse && opts.onSseEvent ? createSseLineDecoder(opts.onSseEvent) : null;
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        stream.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
          totalBytes += buf.byteLength;
          if (totalBytes > opts.maxBytes) {
            const remaining = opts.maxBytes - (totalBytes - buf.byteLength);
            if (remaining > 0) {
              const slice = buf.subarray(0, remaining);
              chunks.push(slice);
              sseDecoder?.push(slice.toString('utf8'));
            }
            res.destroy();
            sseDecoder?.end();
            finish(undefined, {
              status,
              headers,
              bodyText: Buffer.concat(chunks).toString('utf8'),
            });
            return;
          }
          chunks.push(buf);
          sseDecoder?.push(buf.toString('utf8'));
        });

        stream.on('end', () => {
          sseDecoder?.end();
          finish(undefined, {
            status,
            headers,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });

        stream.on('error', (err) => {
          finish(err instanceof Error ? err : new Error(String(err)));
        });
      },
    );

    const onAbort = () => {
      const err = new Error('Request aborted.');
      err.name = 'AbortError';
      req.destroy(err);
      finish(err);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    req.on('timeout', () => {
      const err = new Error('MCP HTTP request timed out.');
      err.name = 'TimeoutError';
      req.destroy(err);
      finish(err);
    });
    req.on('error', (err) => {
      finish(err instanceof Error ? err : new Error(String(err)));
    });

    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });
}

/**
 * DNS-pinned public HTTP client used for Streamable HTTP MCP calls and OAuth 2.1 discovery/token calls.
 * Enforces HTTPS-only when requested and refuses 3xx redirects when carrying credentials.
 */
export async function safeRequestPublicHttp(
  rawUrl: string,
  options: SafeHttpRequestOptions = {},
): Promise<SafeHttpResponse> {
  const method = options.method ?? 'GET';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_FETCH_BYTES;
  const forbidRedirects = options.forbidRedirects ?? true;
  const requireHttps = options.requireHttps ?? !options.allowLocalUrls;
  const allowLocalUrls = options.allowLocalUrls ?? false;
  const headers = options.headers ?? {};
  const maxRedirects = forbidRedirects ? 0 : 3;

  let currentUrl = rawUrl;
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = Math.max(500, deadline - Date.now());
    const target = await resolveSafePublicTarget(currentUrl, { allowLocalUrls });
    if (requireHttps && target.url.protocol !== 'https:') {
      throw new Error('Only https:// endpoints are permitted for remote MCP connections.');
    }

    const res = await executePinnedHttpRequest(target, {
      method,
      headers,
      body: options.body,
      timeoutMs: remainingMs,
      maxBytes,
      signal: options.signal,
      onSseEvent: options.onSseEvent,
    });

    if (res.status >= 300 && res.status < 400) {
      if (forbidRedirects) {
        throw new Error(`Unexpected redirect (${res.status}) refused on credentialed endpoint.`);
      }
      if (!res.location || hop === maxRedirects) {
        throw new Error('Too many redirects while resolving endpoint.');
      }
      currentUrl = new URL(res.location, target.url.href).href;
      continue;
    }

    return {
      status: res.status,
      headers: res.headers,
      bodyText: res.bodyText,
      finalUrl: target.url.href,
    };
  }

  throw new Error('Exceeded maximum redirects.');
}

// --- Per-Connector Circuit Breaker ---

interface CircuitState {
  failures: number[];
  openUntil: number;
}

const CIRCUIT_WINDOW_MS = 60_000;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

const globalCircuits = globalThis as typeof globalThis & {
  __dispatchMcpCircuits?: Map<string, CircuitState>;
};
const circuitMap = (globalCircuits.__dispatchMcpCircuits ??= new Map<string, CircuitState>());

function circuitKey(ownerId: string, connectorId: string): string {
  return `${ownerId}:${connectorId}`;
}

export function getCircuitOpenUntil(ownerId: string, connectorId: string): number | null {
  const entry = circuitMap.get(circuitKey(ownerId, connectorId));
  if (!entry) return null;
  if (entry.openUntil <= Date.now()) return null;
  return entry.openUntil;
}

export function recordCircuitSuccess(ownerId: string, connectorId: string): void {
  circuitMap.delete(circuitKey(ownerId, connectorId));
}

export function recordCircuitFailure(ownerId: string, connectorId: string): number | null {
  const now = Date.now();
  const key = circuitKey(ownerId, connectorId);
  const existing = circuitMap.get(key) ?? { failures: [], openUntil: 0 };
  const fresh = existing.failures.filter((t) => now - t <= CIRCUIT_WINDOW_MS);
  fresh.push(now);
  const openUntil = fresh.length >= CIRCUIT_FAILURE_THRESHOLD ? now + CIRCUIT_COOLDOWN_MS : 0;
  circuitMap.set(key, { failures: fresh, openUntil });
  return openUntil > now ? openUntil : null;
}

export function resetCircuitBreaker(ownerId: string, connectorId: string): void {
  circuitMap.delete(circuitKey(ownerId, connectorId));
}

// --- Streamable HTTP MCP Client (2025-11-25 Spec) ---

export interface RawMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export interface StreamableHttpClientConfig {
  url: string;
  getAuthHeaders: () => Promise<Record<string, string>>;
  onUnauthorizedRefresh?: () => Promise<boolean>;
  onProgress?: (info: { message: string; progress?: number; total?: number }) => void;
  httpRequest?: typeof safeRequestPublicHttp;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  allowLocalUrls?: boolean;
}

interface JsonRpcResponseEnvelope {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  method?: string;
  params?: Record<string, unknown>;
}

export class StreamableHttpMcpClient {
  private readonly url: string;
  private readonly getAuthHeaders: () => Promise<Record<string, string>>;
  private readonly onUnauthorizedRefresh?: () => Promise<boolean>;
  private readonly onProgress?: StreamableHttpClientConfig['onProgress'];
  private readonly httpRequest: typeof safeRequestPublicHttp;
  private readonly connectTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly allowLocalUrls: boolean;

  private sessionId: string | null = null;
  private protocolVersion: string = MCP_PROTOCOL_VERSION;
  private serverInfo: { name?: string; version?: string } = {};
  private nextRpcId = 1;
  private initialized = false;
  private closed = false;

  constructor(config: StreamableHttpClientConfig) {
    this.url = config.url;
    this.getAuthHeaders = config.getAuthHeaders;
    this.onUnauthorizedRefresh = config.onUnauthorizedRefresh;
    this.onProgress = config.onProgress;
    this.httpRequest = config.httpRequest ?? safeRequestPublicHttp;
    this.connectTimeoutMs = config.connectTimeoutMs ?? 8_000;
    this.callTimeoutMs = config.callTimeoutMs ?? 30_000;
    this.allowLocalUrls = config.allowLocalUrls ?? false;
  }

  getServerVersion(): { name?: string; version?: string } {
    return this.serverInfo;
  }

  getNegotiatedProtocolVersion(): string {
    return this.protocolVersion;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }

  private buildHeaders(baseAuth: Record<string, string>, includeProtocolVersion: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      ...baseAuth,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    };
    if (includeProtocolVersion && this.protocolVersion) {
      headers['MCP-Protocol-Version'] = this.protocolVersion;
    }
    if (this.sessionId) {
      headers['MCP-Session-Id'] = this.sessionId;
    }
    return headers;
  }

  private handleHttpAuthError(status: number, headers: Headers, bodyText: string): never {
    const wwwAuth = headers.get('www-authenticate');
    if (status === 401) {
      throw new McpUnauthorizedError(
        'MCP server rejected authorization (401 Unauthorized). Re-authorize connector.',
        wwwAuth,
      );
    }
    if (status === 403) {
      const parsed = parseWwwAuthenticateHeader(wwwAuth);
      const isInsufficientScope =
        parsed.params['error'] === 'insufficient_scope' ||
        bodyText.toLowerCase().includes('insufficient_scope');
      if (isInsufficientScope) {
        const reqScope = parsed.params['scope'] || '';
        throw new McpInsufficientScopeError(
          reqScope
            ? `Additional OAuth permissions required: ${reqScope}`
            : 'Additional OAuth permissions are required for this action.',
          reqScope,
          wwwAuth,
        );
      }
      throw new Error('MCP server denied access (403 Forbidden).');
    }
    const snippet = bodyText.trim().slice(0, 200);
    throw new Error(`MCP server returned HTTP ${status}${snippet ? `: ${snippet}` : ''}`);
  }

  private async sendRpc(
    method: string,
    params: Record<string, unknown> | undefined,
    opts: {
      isNotification?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
      isInitialize?: boolean;
      allowSessionRecovery?: boolean;
      allowAuthRetry?: boolean;
    } = {},
  ): Promise<unknown> {
    const id = opts.isNotification ? undefined : this.nextRpcId++;
    const payload: Record<string, unknown> = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
      ...(id !== undefined ? { id } : {}),
    };

    const authHeaders = await this.getAuthHeaders();
    const headers = this.buildHeaders(authHeaders, !opts.isInitialize);

    let matchedResult: JsonRpcResponseEnvelope | null = null;
    const handleMessage = (raw: string) => {
      if (!raw || raw === '[DONE]') return;
      let parsed: JsonRpcResponseEnvelope | JsonRpcResponseEnvelope[];
      try {
        parsed = JSON.parse(raw) as JsonRpcResponseEnvelope | JsonRpcResponseEnvelope[];
      } catch {
        return;
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const msg of list) {
        if (msg.method === 'notifications/progress' && msg.params) {
          const progress = typeof msg.params['progress'] === 'number' ? msg.params['progress'] : undefined;
          const total = typeof msg.params['total'] === 'number' ? msg.params['total'] : undefined;
          const message =
            typeof msg.params['message'] === 'string'
              ? msg.params['message']
              : progress !== undefined && total !== undefined
                ? `Progress ${progress}/${total}`
                : 'Working on remote MCP tool…';
          this.onProgress?.({ message, progress, total });
        } else if (msg.method === 'notifications/message' && msg.params) {
          const data = msg.params['data'];
          const message = typeof data === 'string' ? data : '';
          if (message) this.onProgress?.({ message: message.slice(0, 140) });
        } else if (id !== undefined && msg.id === id) {
          matchedResult = msg;
        }
      }
    };

    let response: SafeHttpResponse;
    try {
      response = await this.httpRequest(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        timeoutMs: opts.timeoutMs ?? this.callTimeoutMs,
        maxBytes: 2 * 1024 * 1024,
        forbidRedirects: true,
        requireHttps: !this.allowLocalUrls,
        allowLocalUrls: this.allowLocalUrls,
        signal: opts.signal,
        onSseEvent: (ev) => {
          if (ev.data) handleMessage(ev.data);
        },
      });
    } catch (err) {
      // On abort/timeout of an active JSON-RPC call, best-effort send notifications/cancelled
      if (
        id !== undefined &&
        !opts.isInitialize &&
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'))
      ) {
        void this.sendCancellation(id, err.name === 'TimeoutError' ? 'Request timed out' : 'Cancelled by user');
      }
      throw err;
    }

    // Track MCP-Session-Id from response header
    const returnedSession = response.headers.get('mcp-session-id');
    if (returnedSession) {
      this.sessionId = returnedSession;
    }

    // Transparent 401 refresh & single retry
    if (response.status === 401 && opts.allowAuthRetry !== false && this.onUnauthorizedRefresh) {
      const refreshed = await this.onUnauthorizedRefresh();
      if (refreshed) {
        return this.sendRpc(method, params, { ...opts, allowAuthRetry: false });
      }
    }

    // Transparent 404 session-expired recovery (Streamable HTTP spec)
    if (
      response.status === 404 &&
      this.sessionId &&
      !opts.isInitialize &&
      opts.allowSessionRecovery !== false
    ) {
      this.sessionId = null;
      this.initialized = false;
      await this.initialize(opts.signal);
      return this.sendRpc(method, params, { ...opts, allowSessionRecovery: false });
    }

    if (response.status < 200 || response.status >= 300) {
      this.handleHttpAuthError(response.status, response.headers, response.bodyText);
    }

    if (opts.isNotification || response.status === 202 || response.status === 204) {
      return undefined;
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream') && response.bodyText.trim()) {
      handleMessage(response.bodyText);
    }

    if (!matchedResult) {
      throw new Error(`MCP server returned an empty or unmatched JSON-RPC response for ${method}.`);
    }
    const rpcMsg = matchedResult as JsonRpcResponseEnvelope;
    if (rpcMsg.error) {
      throw new Error(rpcMsg.error.message || `MCP JSON-RPC error (${rpcMsg.error.code ?? 'unknown'})`);
    }
    return rpcMsg.result;
  }

  private async sendCancellation(requestId: number, reason: string): Promise<void> {
    if (this.closed) return;
    try {
      const authHeaders = await this.getAuthHeaders();
      const headers = this.buildHeaders(authHeaders, true);
      await this.httpRequest(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId, reason },
        }),
        timeoutMs: 2500,
        forbidRedirects: true,
        requireHttps: !this.allowLocalUrls,
        allowLocalUrls: this.allowLocalUrls,
      });
    } catch {
      // Best-effort cancellation notification
    }
  }

  async initialize(signal?: AbortSignal): Promise<{
    protocolVersion: string;
    serverInfo: { name?: string; version?: string };
  }> {
    if (this.initialized) {
      return { protocolVersion: this.protocolVersion, serverInfo: this.serverInfo };
    }

    let result:
      | {
          protocolVersion?: string;
          serverInfo?: { name?: string; version?: string };
        }
      | undefined;
    let selectedVersion: string = MCP_PROTOCOL_VERSION;
    let lastError: unknown;

    for (let i = 0; i < MCP_SUPPORTED_VERSIONS.length; i += 1) {
      const candidateVersion = MCP_SUPPORTED_VERSIONS[i];
      selectedVersion = candidateVersion;
      this.protocolVersion = candidateVersion;
      try {
        result = (await this.sendRpc(
          'initialize',
          {
            protocolVersion: candidateVersion,
            capabilities: {},
            clientInfo: { name: 'Dispatch', version: '1.0.0' },
          },
          { isInitialize: true, timeoutMs: this.connectTimeoutMs, signal },
        )) as
          | {
              protocolVersion?: string;
              serverInfo?: { name?: string; version?: string };
            }
          | undefined;
        lastError = undefined;
        break;
      } catch (err) {
        lastError = err;
        // Never downgrade-retry on auth errors, aborts, or timeouts
        if (
          err instanceof McpUnauthorizedError ||
          err instanceof McpInsufficientScopeError ||
          (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'))
        ) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : '';
        const looksLikeVersionRejection =
          /HTTP 400|protocol|version|unsupported|-32602/i.test(msg);
        if (!looksLikeVersionRejection || i === MCP_SUPPORTED_VERSIONS.length - 1) {
          throw err;
        }
      }
    }

    if (lastError) {
      throw lastError;
    }

    const negotiated = result?.protocolVersion;
    if (typeof negotiated === 'string' && negotiated.trim()) {
      this.protocolVersion = negotiated.trim().slice(0, 32);
    } else {
      this.protocolVersion = selectedVersion;
    }
    this.serverInfo = {
      name: typeof result?.serverInfo?.name === 'string' ? result.serverInfo.name.slice(0, 120) : undefined,
      version: typeof result?.serverInfo?.version === 'string' ? result.serverInfo.version.slice(0, 64) : undefined,
    };

    await this.sendRpc('notifications/initialized', undefined, {
      isNotification: true,
      timeoutMs: this.connectTimeoutMs,
      signal,
    });
    this.initialized = true;
    return { protocolVersion: this.protocolVersion, serverInfo: this.serverInfo };
  }

  async listTools(params?: { cursor?: string }): Promise<{ tools: RawMcpTool[]; nextCursor?: string }> {
    if (!this.initialized) {
      await this.initialize();
    }
    const result = (await this.sendRpc('tools/list', params?.cursor ? { cursor: params.cursor } : {}, {
      timeoutMs: this.connectTimeoutMs,
    })) as { tools?: RawMcpTool[]; nextCursor?: string } | undefined;
    return {
      tools: Array.isArray(result?.tools) ? result.tools : [],
      nextCursor: typeof result?.nextCursor === 'string' ? result.nextCursor : undefined,
    };
  }

  async callTool(
    params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> },
    _schema?: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<unknown> {
    if (!this.initialized) {
      await this.initialize(options?.signal);
    }
    return this.sendRpc(
      'tools/call',
      {
        name: params.name,
        arguments: params.arguments ?? {},
        ...(params._meta ? { _meta: params._meta } : {}),
      },
      { timeoutMs: this.callTimeoutMs, signal: options?.signal },
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const sid = this.sessionId;
    this.sessionId = null;
    if (!sid) return;
    try {
      const authHeaders = await this.getAuthHeaders();
      const headers: Record<string, string> = {
        ...authHeaders,
        'MCP-Session-Id': sid,
        'MCP-Protocol-Version': this.protocolVersion,
      };
      await this.httpRequest(this.url, {
        method: 'DELETE',
        headers,
        timeoutMs: 3000,
        forbidRedirects: true,
        requireHttps: !this.allowLocalUrls,
        allowLocalUrls: this.allowLocalUrls,
      });
    } catch {
      // Ignore DELETE errors (405 Method Not Allowed is valid per MCP spec)
    }
  }
}
