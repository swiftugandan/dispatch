export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'bearertoken',
  'secret',
  'clientsecret',
  'apikey',
  'authorization',
  'cookie',
  'sessionsecret',
  'mcpcredentialkey',
  'databaseurl',
  'redisurl',
]);

function normalizeLevel(raw: string | undefined): LogLevel {
  const lower = (raw ?? 'info').trim().toLowerCase();
  if (lower === 'debug' || lower === 'info' || lower === 'warn' || lower === 'error') {
    return lower;
  }
  return 'info';
}

function sanitizeMeta(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message.slice(0, 500),
    };
  }
  if (typeof value === 'string') {
    return value.length > 800 ? `${value.slice(0, 800)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key.toLowerCase().replace(/[^a-z0-9]/g, ''))) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeMeta(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export interface Logger {
  debug(event: string, meta?: Record<string, unknown>): void;
  info(event: string, meta?: Record<string, unknown>): void;
  warn(event: string, meta?: Record<string, unknown>): void;
  error(event: string, meta?: Record<string, unknown>): void;
  child(defaultMeta: Record<string, unknown>): Logger;
}

export function createLogger(
  defaultMeta: Record<string, unknown> = {},
  levelOverride?: LogLevel,
): Logger {
  const write = (level: LogLevel, event: string, meta?: Record<string, unknown>) => {
    const activeLevel = levelOverride ?? normalizeLevel(process.env['LOG_LEVEL']);
    if (LEVEL_RANK[level] < LEVEL_RANK[activeLevel]) return;

    const entry = {
      timestamp: new Date().toISOString(),
      severity: level.toUpperCase(),
      event,
      ...(sanitizeMeta({ ...defaultMeta, ...(meta ?? {}) }) as Record<string, unknown>),
    };
    const line = `${JSON.stringify(entry)}\n`;
    if (level === 'error' || level === 'warn') {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }
  };

  return {
    debug: (event, meta) => write('debug', event, meta),
    info: (event, meta) => write('info', event, meta),
    warn: (event, meta) => write('warn', event, meta),
    error: (event, meta) => write('error', event, meta),
    child: (extra) => createLogger({ ...defaultMeta, ...extra }, levelOverride),
  };
}

export const logger = createLogger({ service: 'dispatch' });
