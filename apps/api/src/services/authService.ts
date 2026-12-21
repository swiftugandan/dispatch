import crypto from 'crypto';
import type { Request } from 'express';
import { AppError } from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import type { ServerConfig } from '@dispatch/platform';
import {
  SESSION_TTL_MS,
  hashPassword,
  resolveAuthenticatedUser,
  resolveSessionSecret,
  signSessionId,
  verifyPassword,
  verifySignedSessionCookie,
  type AuthenticatedUser,
} from '../auth/localAuth.js';

export interface AuthServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
}

export class AuthService {
  private readonly config: ServerConfig;
  private readonly db: DatabaseStore | null;

  constructor(deps: AuthServiceDeps) {
    this.config = deps.config;
    this.db = deps.db;
  }

  async getSessionStatus(req: Request): Promise<{
    authenticated: boolean;
    authMode: ServerConfig['authMode'];
    databaseReady: boolean;
    hasUsers: boolean;
    user: AuthenticatedUser | null;
  }> {
    if (!this.db) {
      return {
        authenticated: false,
        authMode: this.config.authMode,
        databaseReady: false,
        hasUsers: false,
        user: null,
      };
    }

    try {
      const user = await resolveAuthenticatedUser(req, { config: this.config, db: this.db });
      const userCount = this.config.authMode === 'local_password' ? await this.db.countUsers() : 1;
      return {
        authenticated: Boolean(user),
        authMode: this.config.authMode,
        databaseReady: true,
        hasUsers: userCount > 0,
        user,
      };
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database is temporarily unavailable.');
    }
  }

  async register(input: {
    email: string;
    displayName: string;
    password: string;
  }): Promise<{ user: AuthenticatedUser; signedCookie: string }> {
    if (!this.db) {
      throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database is not configured.');
    }
    if (this.config.authMode !== 'local_password') {
      throw new AppError(
        400,
        'AUTH_MODE_MISMATCH',
        'Account registration is only enabled when AUTH_MODE=local_password.',
      );
    }

    const normalizedEmail = input.email.toLowerCase().trim();
    const existing = await this.db.getUserByEmail(normalizedEmail);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }

    const existingCount = await this.db.countUsers();
    const userId = `usr_${crypto.randomBytes(10).toString('hex')}`;
    const created = await this.db.createUser({
      id: userId,
      email: normalizedEmail,
      displayName: input.displayName.trim(),
      passwordHash: hashPassword(input.password),
      role: existingCount === 0 ? 'owner' : 'member',
    });

    const sessionId = crypto.randomBytes(24).toString('hex');
    await this.db.createSession({
      id: sessionId,
      userId: created.id,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });

    return {
      user: {
        uid: created.id,
        email: created.email,
        displayName: created.displayName,
        role: created.role,
        authMode: 'local_password',
      },
      signedCookie: signSessionId(sessionId, resolveSessionSecret(this.config)),
    };
  }

  async login(input: {
    email: string;
    password: string;
  }): Promise<{ user: AuthenticatedUser; signedCookie: string | null }> {
    if (!this.db) {
      throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database is not configured.');
    }
    if (this.config.authMode !== 'local_password') {
      const owner = await this.db.ensureLocalOwner({
        id: this.config.localOwnerId,
        email: this.config.localOwnerEmail,
        displayName: this.config.localOwnerName,
      });
      return {
        user: {
          uid: owner.id,
          email: owner.email,
          displayName: owner.displayName,
          role: owner.role,
          authMode: 'local_owner',
        },
        signedCookie: null,
      };
    }

    const user = await this.db.getUserByEmail(input.email.toLowerCase().trim());
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const sessionId = crypto.randomBytes(24).toString('hex');
    await this.db.createSession({
      id: sessionId,
      userId: user.id,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });

    return {
      user: {
        uid: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        authMode: 'local_password',
      },
      signedCookie: signSessionId(sessionId, resolveSessionSecret(this.config)),
    };
  }

  async logout(rawCookie: string | undefined): Promise<void> {
    const sessionId = verifySignedSessionCookie(rawCookie, resolveSessionSecret(this.config));
    if (sessionId && this.db) {
      await this.db.deleteSession(sessionId).catch(() => {});
    }
  }
}
