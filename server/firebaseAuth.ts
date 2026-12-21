import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { sendApiError } from './http/errors.ts';

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedProjectId: string | null = null;
let cachedCerts: { keys: Record<string, string>; expiresAt: number } | null = null;

function getFirebaseProjectId(): string {
  if (cachedProjectId) return cachedProjectId;
  const fromEnv = process.env.FIREBASE_PROJECT_ID?.trim() || process.env.VITE_FIREBASE_PROJECT_ID?.trim();
  if (fromEnv) {
    cachedProjectId = fromEnv;
    return fromEnv;
  }
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
    if (raw.projectId) {
      cachedProjectId = raw.projectId;
      return raw.projectId;
    }
  }
  throw new Error('Firebase projectId is not configured on the server.');
}

async function getGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.keys;
  }
  const resp = await globalThis.fetch(GOOGLE_CERTS_URL, {
    method: 'GET',
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    throw new Error('Failed to fetch Firebase signing keys.');
  }
  const keys = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(Math.max(parseInt(maxAgeMatch[1], 10), 60), 3600) : 300;
  cachedCerts = { keys, expiresAt: now + ttlSec * 1000 };
  return keys;
}

function base64UrlToBuffer(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  return Buffer.from(padded, 'base64');
}

function safeParseJwtJson<T>(segment: string, label: string): T {
  try {
    return JSON.parse(base64UrlToBuffer(segment).toString('utf8')) as T;
  } catch {
    throw new Error(`Malformed auth token ${label}.`);
  }
}

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
}

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedFirebaseUser> {
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    throw new Error('Malformed auth token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = safeParseJwtJson<{ alg?: string; kid?: string }>(headerB64, 'header');
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new Error('Unsupported auth token algorithm.');
  }

  let certs = await getGooglePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    // Force a single refresh in case Google rotated signing keys while our cache was warm.
    certs = await getGooglePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new Error('Auth token signing key not recognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(certPem, base64UrlToBuffer(sigB64));
  if (!validSig) {
    throw new Error('Invalid auth token signature.');
  }

  const payload = safeParseJwtJson<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  }>(payloadB64, 'payload');

  const projectId = getFirebaseProjectId();
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Auth token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Auth token issuer mismatch.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
    throw new Error('Auth token expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 60) {
    throw new Error('Auth token issued-at time invalid.');
  }
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    throw new Error('Auth token subject invalid.');
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: payload.email_verified === true,
  };
}

export async function extractVerifiedUser(req: Request): Promise<VerifiedFirebaseUser | null> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  if (!token) return null;
  return verifyFirebaseIdToken(token);
}

export interface AuthenticatedRequest extends Request {
  firebaseUser?: VerifiedFirebaseUser;
}

const SAFE_AUTH_ERROR_PREFIXES = [
  'Malformed auth token',
  'Unsupported auth token',
  'Auth token ',
  'Invalid auth token',
  'Failed to fetch Firebase signing keys',
  'Firebase projectId is not configured',
];

export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = await extractVerifiedUser(req);
    if (!user) {
      sendApiError(res, 401, 'UNAUTHORIZED', 'Authentication required.');
      return;
    }
    if (!user.emailVerified) {
      sendApiError(res, 403, 'EMAIL_UNVERIFIED', 'Verified email address required.');
      return;
    }
    req.firebaseUser = user;
    next();
  } catch (err) {
    const raw = err instanceof Error ? err.message : '';
    const safeMsg = SAFE_AUTH_ERROR_PREFIXES.some((prefix) => raw.startsWith(prefix))
      ? raw
      : 'Invalid authentication token.';
    sendApiError(res, 401, 'INVALID_TOKEN', safeMsg);
  }
}
