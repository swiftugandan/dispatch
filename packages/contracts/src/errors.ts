import type { ApiErrorDetail } from './runtime.js';

export interface ApiErrorBody {
  ok: false;
  code: string;
  error: string;
  details?: ApiErrorDetail[];
}

export class AppError extends Error {
  readonly status: number;
  readonly statusCode: number;
  readonly code: string;
  readonly details?: ApiErrorDetail[];

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: ApiErrorDetail[],
  ) {
    super(message);
    this.name = 'AppError';
    this.status = statusCode;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: ApiErrorDetail[]) {
    super(400, 'VALIDATION_ERROR', message, details);
    this.name = 'ValidationError';
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required.', code = 'UNAUTHORIZED') {
    super(401, code, message);
    this.name = 'UnauthorizedError';
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden.', code = 'FORBIDDEN') {
    super(403, code, message);
    this.name = 'ForbiddenError';
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found.', code = 'NOT_FOUND') {
    super(404, code, message);
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict.', code = 'CONFLICT') {
    super(409, code, message);
    this.name = 'ConflictError';
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable.', code = 'SERVICE_UNAVAILABLE') {
    super(503, code, message);
    this.name = 'ServiceUnavailableError';
  }
}

const SENSITIVE_ERROR_PATTERN =
  /(postgres|password|secret|credential|authorization|bearer|cookie|api[_ -]?key|sk-|aiza|econnrefused|enotfound|select\s+.+\s+from)/i;

export function safePublicError(err: unknown, fallback = 'Request failed.'): string {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = msg.trim();
  if (!trimmed || trimmed.length > 260 || SENSITIVE_ERROR_PATTERN.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function safeWorkspaceError(err: unknown, fallback = 'Invalid workspace request.'): string {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = msg.trim();
  if (
    /not found|traversal|invalid|limit|exceeds|must be|disallowed|allowlist|empty/i.test(trimmed) &&
    trimmed.length <= 240
  ) {
    return trimmed;
  }
  return fallback;
}
