import http from 'http';
import crypto from 'crypto';
import {
  context,
  propagation,
  trace,
  SpanStatusCode,
  type Context,
  type Span,
  type Tracer,
} from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import pino from 'pino';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { ServerConfig } from './config.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.authorization',
  'headers.cookie',
  '*.password',
  '*.passwordHash',
  '*.bearerToken',
  '*.accessToken',
  '*.refreshToken',
  '*.oauthClientSecret',
  '*.apiKey',
  '*.secret',
  '*.sessionSecret',
  '*.mcpCredentialKey',
];

const rootPino = pino({
  level: (process.env.LOG_LEVEL ?? 'info').trim().toLowerCase(),
  redact: {
    paths: REDACT_PATHS,
    censor: '[REDACTED]',
  },
  formatters: {
    level(label) {
      return { level: label };
    },
  },
  mixin() {
    const activeSpan = trace.getSpan(context.active());
    if (!activeSpan) return {};
    const sc = activeSpan.spanContext();
    if (!sc || !sc.traceId) return {};
    return {
      traceId: sc.traceId,
      spanId: sc.spanId,
    };
  },
});

export interface StructuredLogger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  child(contextFields: Record<string, unknown>): StructuredLogger;
}

function normalizeFields(fields?: Record<string, unknown>): Record<string, unknown> {
  if (!fields) return {};
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(fields)) {
    if (val instanceof Error) {
      out[key] = { name: val.name, message: val.message };
    } else if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

function wrapPino(instance: pino.Logger): StructuredLogger {
  return {
    debug(event, fields) {
      instance.debug({ event, ...normalizeFields(fields) });
    },
    info(event, fields) {
      instance.info({ event, ...normalizeFields(fields) });
    },
    warn(event, fields) {
      instance.warn({ event, ...normalizeFields(fields) });
    },
    error(event, fields) {
      instance.error({ event, ...normalizeFields(fields) });
    },
    child(contextFields) {
      return wrapPino(instance.child(normalizeFields(contextFields)));
    },
  };
}

export const logger: StructuredLogger = wrapPino(rootPino);

// --- Prometheus Metrics Registry ---

export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry, prefix: 'dispatch_' });

export const httpRequestDurationSeconds = new Histogram({
  name: 'dispatch_http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

export const sseActiveConnections = new Gauge({
  name: 'dispatch_sse_active_connections',
  help: 'Currently open Server-Sent Event streams',
  labelNames: ['stream_type'] as const,
  registers: [metricsRegistry],
});

export const llmRequestsTotal = new Counter({
  name: 'dispatch_llm_requests_total',
  help: 'Total LLM inference requests by provider, model, role, and outcome',
  labelNames: ['provider', 'model', 'role', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const llmTokensTotal = new Counter({
  name: 'dispatch_llm_tokens_total',
  help: 'Total LLM tokens consumed by direction, provider, and model',
  labelNames: ['direction', 'provider', 'model'] as const,
  registers: [metricsRegistry],
});

export const llmLatencySeconds = new Histogram({
  name: 'dispatch_llm_latency_seconds',
  help: 'LLM HTTP request latency in seconds',
  labelNames: ['provider', 'model', 'role', 'outcome'] as const,
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 45, 90],
  registers: [metricsRegistry],
});

export const mcpToolCallsTotal = new Counter({
  name: 'dispatch_mcp_tool_calls_total',
  help: 'Total guarded MCP tool invocations by risk class and outcome',
  labelNames: ['risk_class', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const sandboxExecDurationSeconds = new Histogram({
  name: 'dispatch_sandbox_exec_duration_seconds',
  help: 'Isolated sandbox execution duration in seconds',
  labelNames: ['runtime', 'outcome'] as const,
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20],
  registers: [metricsRegistry],
});

// --- OpenTelemetry Tracing Helpers ---

export interface TelemetryHandle {
  enabled: boolean;
  serviceName: string;
  shutdown(): Promise<void>;
}

export function initTelemetry(config: Pick<ServerConfig, 'otelExporterEndpoint' | 'otelServiceName'>): TelemetryHandle {
  const endpoint = config.otelExporterEndpoint.trim();
  if (!endpoint) {
    return {
      enabled: false,
      serviceName: config.otelServiceName,
      async shutdown() {},
    };
  }

  const traceExporter = new OTLPTraceExporter({
    url: endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/+$/, '')}/v1/traces`,
  });

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: config.otelServiceName,
      [ATTR_SERVICE_VERSION]: '0.1.0',
    }),
    traceExporter,
  });

  sdk.start();
  logger.info('otel_telemetry_started', {
    serviceName: config.otelServiceName,
    endpoint,
  });

  return {
    enabled: true,
    serviceName: config.otelServiceName,
    async shutdown() {
      await sdk.shutdown().catch((err) => {
        logger.warn('otel_shutdown_warning', { error: err });
      });
    },
  };
}

export function getTracer(scope = 'dispatch'): Tracer {
  return trace.getTracer(scope, '0.1.0');
}

export function extractTraceContext(
  carrier?: Record<string, string | string[] | undefined> | null,
): Context {
  if (!carrier) return context.active();
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(carrier)) {
    if (typeof v === 'string' && v.length > 0) {
      normalized[k.toLowerCase()] = v;
    } else if (Array.isArray(v) && typeof v[0] === 'string' && v[0].length > 0) {
      normalized[k.toLowerCase()] = v[0];
    }
  }
  return propagation.extract(context.active(), normalized);
}

export function injectTraceContext(): Record<string, string> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier;
}

export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>,
  scope = 'dispatch',
  parentContext?: Context,
): Promise<T> {
  const tracer = getTracer(scope);
  const ctx = parentContext ?? context.active();
  return tracer.startActiveSpan(name, { attributes }, ctx, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      span.end();
    }
  });
}

export async function withExtractedSpan<T>(
  name: string,
  carrier: Record<string, string | string[] | undefined> | undefined | null,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>,
  scope = 'dispatch',
): Promise<T> {
  return withSpan(name, attributes, fn, scope, extractTraceContext(carrier));
}

export function startHttpRequestSpan(
  name: string,
  headers: Record<string, string | string[] | undefined>,
  attributes: Record<string, string | number | boolean>,
  runNext: (finishSpan: (statusCode: number) => void) => void,
): void {
  const parentCtx = extractTraceContext(headers);
  const tracer = getTracer('dispatch.http');
  const span = tracer.startSpan(name, { attributes }, parentCtx);
  const activeCtx = trace.setSpan(parentCtx, span);
  let ended = false;
  const finishSpan = (statusCode: number) => {
    if (ended) return;
    ended = true;
    span.setAttribute('http.status_code', statusCode);
    span.setStatus({
      code: statusCode >= 500 ? SpanStatusCode.ERROR : SpanStatusCode.OK,
    });
    span.end();
  };
  context.with(activeCtx, () => runNext(finishSpan));
}

// --- Isolated Internal Prometheus /metrics Server ---

export interface MetricsServerHandle {
  port: number;
  host: string;
  close(): Promise<void>;
}

function timingSafeTokenMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function startInternalMetricsServer(
  config: Pick<ServerConfig, 'metricsPort' | 'metricsHost' | 'metricsToken'>,
): Promise<MetricsServerHandle | null> {
  if (!config.metricsPort || config.metricsPort <= 0) {
    return null;
  }

  const server = http.createServer(async (req, res) => {
    if (req.url !== '/metrics' || req.method !== 'GET') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found\n');
      return;
    }
    if (config.metricsToken) {
      const auth = String(req.headers.authorization ?? '');
      const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!provided || !timingSafeTokenMatch(config.metricsToken, provided)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unauthorized\n');
        return;
      }
    }
    try {
      const payload = await metricsRegistry.metrics();
      res.writeHead(200, {
        'Content-Type': metricsRegistry.contentType,
        'Cache-Control': 'no-store',
      });
      res.end(payload);
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Metrics collection failed\n');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.metricsPort, config.metricsHost, () => {
      server.off('error', reject);
      resolve();
    });
  });

  logger.info('internal_metrics_server_started', {
    host: config.metricsHost,
    port: config.metricsPort,
    tokenProtected: Boolean(config.metricsToken),
  });

  return {
    port: config.metricsPort,
    host: config.metricsHost,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
