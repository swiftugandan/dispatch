import crypto from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodType } from 'zod';
import { isAllowedRequestOrigin } from '../mcpOAuth.ts';
import { sendApiError, type ApiErrorDetail } from './errors.ts';

export class RateLimiter {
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

export function requestContextMiddleware(_req: Request, res: Response, next: NextFunction): void {
  const requestId = crypto.randomUUID().slice(0, 12);
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

export function requireAllowedOrigin(req: Request, res: Response, next: NextFunction): void {
  if (req.headers.origin && !isAllowedRequestOrigin(req.headers.origin)) {
    sendApiError(res, 403, 'FORBIDDEN_ORIGIN', 'Forbidden origin.');
    return;
  }
  next();
}

function formatZodIssues(issues: Array<{ path: PropertyKey[]; message: string }>): ApiErrorDetail[] {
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
  limiter: RateLimiter,
  options: {
    bucket: string;
    maxRequests: number;
    windowMs: number;
    message?: string;
    keyFn?: (req: Request) => string;
  },
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const subject =
      options.keyFn?.(req) ??
      (req as Request & { firebaseUser?: { uid: string } }).firebaseUser?.uid ??
      req.ip ??
      'anon';
    if (!limiter.check(`${options.bucket}:${subject}`, options.maxRequests, options.windowMs)) {
      sendApiError(
        res,
        429,
        'RATE_LIMITED',
        options.message || 'Too many requests. Please wait a moment.',
      );
      return;
    }
    next();
  };
}
