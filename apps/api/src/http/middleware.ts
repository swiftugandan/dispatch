import crypto from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';
import {
  httpRequestDurationSeconds,
  startHttpRequestSpan,
  type CoordinationStore,
} from '@dispatch/platform';
import { isAllowedRequestOrigin } from '@dispatch/runtime';
import type { AuthenticatedRequest } from '../auth/localAuth.js';
import { sendApiError, type ApiErrorDetail } from './errors.js';

export interface RateLimitBackend {
  check(key: string, maxRequests: number, windowMs: number): Promise<boolean> | boolean;
  reset?(): void;
}

export class RateLimiter implements RateLimitBackend {
  private readonly buckets = new Map<string, number[]>();

  check(key: string, maxRequests: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((t) => t > cutoff);
    if (timestamps.length >= maxRequests) {
      this.buckets.set(key, timestamps);
      return false;
    }
    timestamps.push(now);
    this.buckets.set(key, timestamps);
    if (this.buckets.size > 500) {
      for (const [k, vals] of this.buckets.entries()) {
        const fresh = vals.filter((t) => t > cutoff);
        if (fresh.length === 0) this.buckets.delete(k);
        else this.buckets.set(k, fresh);
      }
    }
    return true;
  }

  reset(): void {
    this.buckets.clear();
  }
}

export class DistributedRateLimiter implements RateLimitBackend {
  private readonly coord: CoordinationStore;

  constructor(coord: CoordinationStore) {
    this.coord = coord;
  }

  async check(key: string, maxRequests: number, windowMs: number): Promise<boolean> {
    return this.coord.checkRateLimit(key, maxRequests, windowMs);
  }
}

export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incomingReqId =
    typeof req.headers['x-request-id'] === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(req.headers['x-request-id'])
      ? req.headers['x-request-id']
      : null;
  const requestId = incomingReqId ?? crypto.randomUUID().slice(0, 12);
  const startedNs = process.hrtime.bigint();
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  startHttpRequestSpan(
    `HTTP ${req.method}`,
    req.headers as Record<string, string | string[] | undefined>,
    {
      'http.method': req.method,
      'http.target': req.path,
      'dispatch.request_id': requestId,
    },
    (finishSpan) => {
      res.on('finish', () => {
        const elapsedSec = Number(process.hrtime.bigint() - startedNs) / 1e9;
        const routePattern =
          typeof req.route?.path === 'string'
            ? `${req.baseUrl}${req.route.path}`
            : req.path.startsWith('/api/')
              ? req.path.replace(/\/[a-zA-Z0-9_-]{12,}/g, '/:id')
              : 'static';
        httpRequestDurationSeconds.observe(
          {
            method: req.method,
            route: routePattern,
            status: String(res.statusCode),
          },
          elapsedSec,
        );
        finishSpan(res.statusCode);
      });
      res.on('close', () => {
        if (!res.writableEnded) finishSpan(res.statusCode || 499);
      });
      next();
    },
  );
}

export function requireAllowedOrigin(req: Request, res: Response, next: NextFunction): void {
  const configuredAppUrl =
    typeof req.app?.locals?.appUrl === 'string' ? req.app.locals.appUrl : undefined;
  if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin, configuredAppUrl)) {
    sendApiError(res, 403, 'FORBIDDEN_ORIGIN', 'Forbidden origin.');
    return;
  }
  next();
}

function formatZodIssues(
  issues: Array<{ path: PropertyKey[]; message: string }>,
): ApiErrorDetail[] {
  return issues.slice(0, 6).map((issue) => ({
    path: issue.path.map(String).join('.') || 'body',
    message: issue.message,
  }));
}

export function validateBody<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const details = formatZodIssues(parsed.error.issues);
      const firstMessage = details[0]?.message || 'Invalid request payload.';
      sendApiError(res, 400, 'VALIDATION_ERROR', firstMessage, details);
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export function validateQuery<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.query ?? {});
    if (!parsed.success) {
      const details = formatZodIssues(parsed.error.issues);
      const firstMessage = details[0]?.message || 'Invalid query parameters.';
      sendApiError(res, 400, 'VALIDATION_ERROR', firstMessage, details);
      return;
    }
    (req as Request & { validatedQuery?: T }).validatedQuery = parsed.data;
    next();
  };
}

export function validateParams<T>(schema: ZodType<T>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.params ?? {});
    if (!parsed.success) {
      const details = formatZodIssues(parsed.error.issues);
      const firstMessage = details[0]?.message || 'Invalid route parameters.';
      sendApiError(res, 400, 'VALIDATION_ERROR', firstMessage, details);
      return;
    }
    (req as Request & { validatedParams?: T }).validatedParams = parsed.data;
    next();
  };
}

export function createRateLimitMiddleware(
  limiter: RateLimitBackend,
  options: {
    bucket: string;
    maxRequests: number;
    windowMs: number;
    message?: string;
    keyFn?: (req: Request) => string;
  },
): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const subject = options.keyFn?.(req) ?? req.user?.uid ?? req.ip ?? 'anon';
    try {
      const allowed = await limiter.check(
        `${options.bucket}:${subject}`,
        options.maxRequests,
        options.windowMs,
      );
      if (!allowed) {
        sendApiError(
          res,
          429,
          'RATE_LIMITED',
          options.message || 'Too many requests. Please wait a moment.',
        );
        return;
      }
      next();
    } catch {
      next();
    }
  };
}
