import type { NextFunction, Request, Response } from 'express';
import {
  AppError,
  safePublicError,
  safeWorkspaceError,
  type ApiErrorBody,
  type ApiErrorDetail,
} from '@dispatch/contracts';
import { logger } from '@dispatch/platform';

export { AppError, safePublicError, safeWorkspaceError, type ApiErrorBody, type ApiErrorDetail };

export function sendApiError(
  res: Response,
  status: number,
  code: string,
  error: string,
  details?: ApiErrorDetail[],
): void {
  if (res.headersSent) return;
  const body: ApiErrorBody = {
    ok: false,
    code,
    error,
    ...(details && details.length > 0 ? { details } : {}),
  };
  res.status(status).json(body);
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
  if (err instanceof AppError) {
    sendApiError(res, err.status, err.code, err.message, err.details);
    return;
  }
  if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: string }).type === 'entity.too.large'
  ) {
    sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds the maximum allowed size.');
    return;
  }
  if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
    sendApiError(res, 400, 'INVALID_JSON', 'Malformed JSON request body.');
    return;
  }
  logger.error('unhandled_api_error', { error: err });
  sendApiError(res, 500, 'INTERNAL_ERROR', safePublicError(err, 'Internal server error.'));
}
