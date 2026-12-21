import type { NextFunction, Request, Response } from 'express';

export interface ApiErrorDetail {
  path: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: ApiErrorDetail[];

  constructor(status: number, code: string, message: string, details?: ApiErrorDetail[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function sendApiError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: ApiErrorDetail[],
): void {
  res.status(status).json({
    ok: false,
    error: message,
    code,
    ...(details && details.length > 0 ? { details } : {}),
  });
}

export function safePublicError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : '';
  if (msg.startsWith('GEMINI_API_KEY is not configured')) return msg;
  if (msg.includes('rate limit') || msg.includes('quota')) return msg;
  return fallback;
}

const SAFE_WORKSPACE_ERROR_PREFIXES = [
  'Invalid task identifier',
  'File path is required',
  'Invalid path character',
  'Use relative paths',
  'Path traversal outside',
  'Access outside the',
  'File not found',
  'Not a regular file',
  'File exceeds ',
];

export function safeWorkspaceError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : '';
  if (SAFE_WORKSPACE_ERROR_PREFIXES.some((prefix) => msg.startsWith(prefix))) {
    return msg;
  }
  return fallback;
}

export function apiErrorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof ApiError) {
    sendApiError(res, err.status, err.code, err.message, err.details);
    return;
  }

  // Handle malformed JSON payloads from express.json()
  if (
    err instanceof SyntaxError &&
    typeof (err as unknown as { status?: unknown }).status === 'number' &&
    (err as unknown as { status: number }).status === 400
  ) {
    sendApiError(res, 400, 'INVALID_JSON', 'Request body must be valid JSON.');
    return;
  }

  // Handle payload-too-large errors from express.json()
  if (
    typeof err === 'object' &&
    err !== null &&
    (err as { type?: unknown }).type === 'entity.too.large'
  ) {
    sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds maximum allowed size.');
    return;
  }

  console.error('[api error]', err);
  sendApiError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
}
