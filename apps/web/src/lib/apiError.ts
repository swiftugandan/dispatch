import type { ApiErrorDetail } from '@dispatch/contracts';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: ApiErrorDetail[];

  constructor(message: string, opts: { status: number; code?: string; details?: ApiErrorDetail[] }) {
    super(message);
    this.name = 'ApiClientError';
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details;
  }
}

export async function parseJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function buildApiClientError(
  status: number,
  body: {
    error?: unknown;
    message?: unknown;
    code?: unknown;
    details?: unknown;
  } | null,
  fallback: string,
): ApiClientError {
  const rawError =
    typeof body?.error === 'string' && body.error.trim()
      ? body.error.trim()
      : typeof body?.message === 'string' && body.message.trim()
        ? body.message.trim()
        : fallback;
  const code = typeof body?.code === 'string' ? body.code : undefined;
  const details = Array.isArray(body?.details)
    ? (body.details.filter(
        (d): d is ApiErrorDetail =>
          Boolean(d && typeof d === 'object' && typeof (d as ApiErrorDetail).message === 'string'),
      ) as ApiErrorDetail[])
    : undefined;

  return new ApiClientError(rawError, { status, code, details });
}
