export type DispatchRole = 'api' | 'worker' | 'all' | 'migrate';
export type AuthMode = 'local_owner' | 'local_password';
export type LlmProviderMode = 'local_openai' | 'gemini';
export type SandboxRuntimeMode = 'unkernel' | 'node';

export interface PublicRuntimeConfig {
  authMode: AuthMode;
  llmProvider: LlmProviderMode;
  offlineMode: boolean;
  sandboxRuntime: SandboxRuntimeMode;
  defaultChiefModel: string;
  defaultWorkerModel: string;
  repoUrl: string;
  appName: string;
}

export interface ServerConfig {
  port: number;
  metricsPort: number;
  metricsHost: string;
  metricsToken: string;
  nodeEnv: string;
  appUrl: string;
  role: DispatchRole;
  authMode: AuthMode;
  localOwnerId: string;
  localOwnerEmail: string;
  localOwnerName: string;
  sessionSecret: string;
  mcpCredentialKey: string;
  offlineMode: boolean;
  mcpAllowLocalUrls: boolean;
  llmProvider: LlmProviderMode;
  localLlmBaseUrl: string;
  localLlmApiKey: string;
  geminiApiKey: string;
  defaultChiefModel: string;
  defaultWorkerModel: string;
  databaseUrl: string;
  redisUrl: string;
  upstashRedisRestUrl: string;
  upstashRedisRestToken: string;
  temporalAddress: string;
  temporalNamespace: string;
  temporalTaskQueue: string;
  temporalApiKey: string;
  temporalTls: boolean;
  objectStorageEndpoint: string;
  objectStorageRegion: string;
  objectStorageBucket: string;
  objectStorageAccessKeyId: string;
  objectStorageSecretAccessKey: string;
  objectStorageForcePathStyle: boolean;
  sandboxRuntime: SandboxRuntimeMode;
  /** Directory holding the prebuilt unkernel guest image (see buildUnkernelImage); empty when none. */
  sandboxImageDir: string;
  workerMaxConcurrentActivities: number;
  trustProxy: boolean | number;
  shutdownDrainDelayMs: number;
  otelExporterEndpoint: string;
  otelServiceName: string;
  logLevel: string;
  repoUrl: string;
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function parseTrustProxy(raw: string | undefined, fallback: boolean | number): boolean | number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'false' || v === '0' || v === 'off' || v === 'no') return false;
  if (v === 'true' || v === 'on' || v === 'yes') return true;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 16) return n === 0 ? false : n;
  return fallback;
}

function parseIntClamped(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawRole = (env['DISPATCH_ROLE'] ?? 'all').trim().toLowerCase();
  const role: DispatchRole =
    rawRole === 'api' || rawRole === 'worker' || rawRole === 'all' || rawRole === 'migrate'
      ? rawRole
      : 'all';

  const rawAuthMode = (env['AUTH_MODE'] ?? 'local_owner').trim().toLowerCase();
  const authMode: AuthMode = rawAuthMode === 'local_password' ? 'local_password' : 'local_owner';

  const geminiApiKey = (env['GEMINI_API_KEY'] ?? env['API_KEY'] ?? '').trim();
  const rawProvider = (env['LLM_PROVIDER'] ?? '').trim().toLowerCase();
  const llmProvider: LlmProviderMode =
    rawProvider === 'gemini'
      ? 'gemini'
      : rawProvider === 'local_openai'
        ? 'local_openai'
        : geminiApiKey && !env['LOCAL_LLM_BASE_URL']
          ? 'gemini'
          : 'local_openai';

  const defaultModelForProvider =
    llmProvider === 'gemini' ? 'gemini-helium' : 'qwen2.5-coder:14b';

  const rawSandbox = (env['SANDBOX_RUNTIME'] ?? 'unkernel').trim().toLowerCase();
  const sandboxRuntime: SandboxRuntimeMode = rawSandbox === 'node' ? 'node' : 'unkernel';

  const port = parseIntClamped(env['PORT'], 3000, 1, 65535);
  const metricsPort = parseIntClamped(env['METRICS_PORT'], 0, 0, 65535);
  const appUrl = (env['APP_URL'] ?? `http://localhost:${port}`).trim().replace(/\/+$/, '');

  return {
    port,
    metricsPort,
    metricsHost: (env['METRICS_HOST'] ?? '127.0.0.1').trim() || '127.0.0.1',
    metricsToken: (env['METRICS_TOKEN'] ?? '').trim(),
    nodeEnv: (env['NODE_ENV'] ?? 'development').trim(),
    appUrl,
    role,
    authMode,
    localOwnerId: (env['LOCAL_OWNER_ID'] ?? 'local-owner').trim() || 'local-owner',
    localOwnerEmail: (env['LOCAL_OWNER_EMAIL'] ?? 'owner@dispatch.local').trim().toLowerCase(),
    localOwnerName: (env['LOCAL_OWNER_NAME'] ?? 'Local Operator').trim() || 'Local Operator',
    sessionSecret: (env['SESSION_SECRET'] ?? '').trim(),
    mcpCredentialKey: (env['MCP_CREDENTIAL_KEY'] ?? '').trim(),
    offlineMode: parseBool(env['OFFLINE_MODE'], false),
    mcpAllowLocalUrls: parseBool(env['MCP_ALLOW_LOCAL_URLS'], false),
    llmProvider,
    localLlmBaseUrl: (env['LOCAL_LLM_BASE_URL'] ?? 'http://127.0.0.1:11434/v1').trim(),
    localLlmApiKey: (env['LOCAL_LLM_API_KEY'] ?? 'ollama').trim() || 'ollama',
    geminiApiKey,
    defaultChiefModel: (env['DEFAULT_CHIEF_MODEL'] ?? defaultModelForProvider).trim(),
    defaultWorkerModel: (env['DEFAULT_WORKER_MODEL'] ?? defaultModelForProvider).trim(),
    databaseUrl: (env['DATABASE_URL'] ?? '').trim(),
    redisUrl: (env['REDIS_URL'] ?? '').trim(),
    upstashRedisRestUrl: (env['UPSTASH_REDIS_REST_URL'] ?? '').trim(),
    upstashRedisRestToken: (env['UPSTASH_REDIS_REST_TOKEN'] ?? '').trim(),
    temporalAddress: (env['TEMPORAL_ADDRESS'] ?? '').trim(),
    temporalNamespace: (env['TEMPORAL_NAMESPACE'] ?? 'default').trim() || 'default',
    temporalTaskQueue: (env['TEMPORAL_TASK_QUEUE'] ?? 'dispatch-agents').trim() || 'dispatch-agents',
    temporalApiKey: (env['TEMPORAL_API_KEY'] ?? '').trim(),
    temporalTls: parseBool(env['TEMPORAL_TLS'], false),
    objectStorageEndpoint: (env['OBJECT_STORAGE_ENDPOINT'] ?? '').trim(),
    objectStorageRegion: (env['OBJECT_STORAGE_REGION'] ?? 'us-east-1').trim() || 'us-east-1',
    objectStorageBucket: (env['OBJECT_STORAGE_BUCKET'] ?? '').trim(),
    objectStorageAccessKeyId: (env['OBJECT_STORAGE_ACCESS_KEY_ID'] ?? '').trim(),
    objectStorageSecretAccessKey: (env['OBJECT_STORAGE_SECRET_ACCESS_KEY'] ?? '').trim(),
    objectStorageForcePathStyle: parseBool(env['OBJECT_STORAGE_FORCE_PATH_STYLE'], true),
    sandboxRuntime,
    sandboxImageDir: (env['SANDBOX_IMAGE_DIR'] ?? '').trim(),
    workerMaxConcurrentActivities: parseIntClamped(env['WORKER_MAX_CONCURRENT_ACTIVITIES'], 4, 1, 64),
    trustProxy: parseTrustProxy(env['TRUST_PROXY'], false),
    shutdownDrainDelayMs: parseIntClamped(env['SHUTDOWN_DRAIN_DELAY_MS'], 0, 0, 30_000),
    otelExporterEndpoint: (env['OTEL_EXPORTER_OTLP_ENDPOINT'] ?? '').trim(),
    otelServiceName: (env['OTEL_SERVICE_NAME'] ?? `dispatch-${role}`).trim() || `dispatch-${role}`,
    logLevel: (env['LOG_LEVEL'] ?? 'info').trim().toLowerCase(),
    repoUrl: (env['REPO_URL'] ?? 'https://github.com/swiftugandan/dispatch').trim(),
  };
}

/**
 * Strict public allowlist exported via GET /runtime-config.js.
 * Never includes credentials, connection strings, API keys, or internal hostnames.
 */
export function buildPublicRuntimeConfig(config: ServerConfig): PublicRuntimeConfig {
  return {
    authMode: config.authMode,
    llmProvider: config.llmProvider,
    offlineMode: config.offlineMode,
    sandboxRuntime: config.sandboxRuntime,
    defaultChiefModel: config.defaultChiefModel,
    defaultWorkerModel: config.defaultWorkerModel,
    repoUrl: config.repoUrl,
    appName: 'Dispatch',
  };
}

export function renderRuntimeConfigScript(pub: PublicRuntimeConfig): string {
  const safeJson = JSON.stringify(pub)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `window.__DISPATCH_RUNTIME_CONFIG__ = Object.freeze(${safeJson});\n`;
}
