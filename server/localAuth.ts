import crypto from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ServerConfig } from './infra/config.ts';
import type { DatabaseStore, LocalUserRecord } from './infra/database.ts';
import { sendApiError } from './http/errors.ts';

export const SESSION_COOKIE_NAME = 'dispatch_session';
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export interface AuthenticatedUser {
  uid: string;
  email: string;
  displayName: string;
  role: 'owner' | 'member';
  authMode: 'local_owner' | 'local_password';
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function resolveSessionSecret(config: ServerConfig): string {
  if (config.sessionSecret && config.sessionSecret.length >= 16) {
    return config.sessionSecret;
  }
  if (config.mcpCredentialKey && config.mcpCredentialKey.length >= 16) {
    return crypto
      .createHash('sha256')
      .update(`dispatch-session:${config.mcpCredentialKey}`)
      .digest('hex');
  }
  // Ephemeral per-process fallback for local_owner development when SESSION_SECRET is omitted
  return ephemeralProcessSecret;
}

const ephemeralProcessSecret = crypto.randomBytes(32).toString('hex');

export function signSessionId(sessionId: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(sessionId).digest('base64url');
  return `${sessionId}.${sig}`;
}

export function verifySignedSessionCookie(
  rawCookie: string | undefined,
  secret: string,
): string | null {
  if (!rawCookie || typeof rawCookie !== 'string') return null;
  const dotIdx = rawCookie.indexOf('.');
  if (dotIdx <= 0) return null;
  const sessionId = rawCookie.slice(0, dotIdx);
  const sig = rawCookie.slice(dotIdx + 1);
  if (!sessionId || !sig) return null;
  const expected = crypto.createHmac('sha256', secret).update(sessionId).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return sessionId;
}

export function getSessionCookieOptions(config: ServerConfig) {
  const isHttps = config.appUrl.startsWith('https://');
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: isHttps,
    path: '/',
    maxAge: SESSION_TTL_MS,
  };
}

function toAuthenticatedUser(
  record: LocalUserRecord,
  authMode: 'local_owner' | 'local_password',
): AuthenticatedUser {
  return {
    uid: record.id,
    email: record.email,
    displayName: record.displayName,
    role: record.role,
    authMode,
  };
}

export async function resolveAuthenticatedUser(
  req: Request,
  deps: { config: ServerConfig; db: DatabaseStore | null },
): Promise<AuthenticatedUser | null> {
  const { config, db } = deps;
  if (!db) return null;

  if (config.authMode === 'local_owner') {
    const owner = await db.ensureLocalOwner({
      id: config.localOwnerId,
      email: config.localOwnerEmail,
      displayName: config.localOwnerName,
    });
    return toAuthenticatedUser(owner, 'local_owner');
  }

  const secret = resolveSessionSecret(config);
  const rawCookie = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const sessionId = verifySignedSessionCookie(rawCookie, secret);
  if (!sessionId) return null;

  const session = await db.getSession(sessionId);
  if (!session) return null;

  const user = await db.getUserById(session.userId);
  if (!user) return null;

  return toAuthenticatedUser(user, 'local_password');
}

export function createLocalAuthMiddleware(deps: {
  config: ServerConfig;
  db: DatabaseStore | null;
}): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!deps.db) {
      sendApiError(
        res,
        503,
        'DATABASE_NOT_CONFIGURED',
        'PostgreSQL DATABASE_URL is not configured on this Dispatch server.',
      );
      return;
    }

    try {
      const user = await resolveAuthenticatedUser(req, deps);
      if (!user) {
        sendApiError(res, 401, 'AUTH_REQUIRED', 'Sign in to access your local Dispatch workspace.');
        return;
      }
      req.user = user;
      next();
    } catch {
      sendApiError(res, 503, 'AUTH_SERVICE_UNAVAILABLE', 'Could not verify session with database.');
    }
  };
}
