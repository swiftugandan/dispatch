import { getBackendInfo } from 'libfx/node';
import { ALLOWED_COMMAND_LIST, WORKSPACE_LIMITS } from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import {
  buildPublicRuntimeConfig,
  renderRuntimeConfigScript,
  type CoordinationStore,
  type ServerConfig,
} from '@dispatch/platform';
import type { ProjectService, TemporalOrchestrator } from '@dispatch/runtime';
import type { AuthenticatedUser } from '../auth/localAuth.js';

export interface AdminServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
  projects: ProjectService | null;
  isDraining: () => boolean;
  bootTimeMs: number;
  getBackendInfoFn?: typeof getBackendInfo;
}

export class AdminService {
  private readonly deps: AdminServiceDeps;
  private readonly readBackendInfo: typeof getBackendInfo;

  constructor(deps: AdminServiceDeps) {
    this.deps = deps;
    this.readBackendInfo = deps.getBackendInfoFn ?? getBackendInfo;
  }

  renderPublicConfigScript(): string {
    return renderRuntimeConfigScript(buildPublicRuntimeConfig(this.deps.config));
  }

  getHealth() {
    return {
      ok: true,
      role: this.deps.config.role,
      sandboxRuntime: this.deps.config.sandboxRuntime,
      uptimeSeconds: Math.floor((Date.now() - this.deps.bootTimeMs) / 1000),
    };
  }

  async getReadiness() {
    if (this.deps.isDraining()) {
      return {
        statusCode: 503,
        body: {
          ok: false,
          status: 'draining',
          checks: {
            database: false,
            coordination: false,
            temporal: false,
            codeHost: false,
          },
        },
      };
    }

    const [database, coordination, temporal, codeHost] = await Promise.all([
      this.deps.db ? this.deps.db.ping().catch(() => false) : Promise.resolve(false),
      this.deps.coord ? this.deps.coord.ping().catch(() => false) : Promise.resolve(false),
      this.deps.temporal ? this.deps.temporal.ping().catch(() => false) : Promise.resolve(false),
      this.pingCodeHost(),
    ]);

    // A code host is optional; when one is configured it must answer.
    const ready = database && coordination && temporal && codeHost !== false;
    return {
      statusCode: ready ? 200 : 503,
      body: {
        ok: ready,
        status: ready ? 'ready' : 'not_ready',
        role: this.deps.config.role,
        checks: {
          database,
          coordination,
          temporal,
          codeHost,
        },
      },
    };
  }

  private async pingCodeHost(): Promise<boolean | null> {
    if (!this.deps.projects) return null;
    return this.deps.projects.codeHost.ping().catch(() => false);
  }

  async getAdminStatus(user: AuthenticatedUser) {
    const activePrefix = `dispatch:active:${user.uid}:`;
    const [backend, database, coordination, temporal, codeHost, activeKeys] =
      await Promise.all([
        this.readBackendInfo(),
        this.deps.db ? this.deps.db.ping().catch(() => false) : Promise.resolve(false),
        this.deps.coord ? this.deps.coord.ping().catch(() => false) : Promise.resolve(false),
        this.deps.temporal ? this.deps.temporal.ping().catch(() => false) : Promise.resolve(false),
        this.pingCodeHost(),
        this.deps.coord ? this.deps.coord.listKeys(activePrefix).catch(() => []) : Promise.resolve([]),
      ]);

    const activeWorkerTaskIds = activeKeys
      .map((k) => k.slice(activePrefix.length))
      .filter(Boolean);

    return {
      ok: true,
      isAdmin: user.role === 'owner',
      email: user.email,
      model: this.deps.config.defaultChiefModel,
      llmProvider: this.deps.config.llmProvider,
      authMode: this.deps.config.authMode,
      offlineMode: this.deps.config.offlineMode,
      role: this.deps.config.role,
      sandboxRuntime: this.deps.config.sandboxRuntime,
      libfxBackend: backend.backend,
      uptimeSeconds: Math.floor((Date.now() - this.deps.bootTimeMs) / 1000),
      computeSandbox: {
        enabled: true,
        runtime: this.deps.config.sandboxRuntime,
        maxFileWriteBytes: WORKSPACE_LIMITS.maxFileWriteBytes,
        defaultTimeoutMs: WORKSPACE_LIMITS.defaultTimeoutMs,
        maxTimeoutMs: WORKSPACE_LIMITS.maxTimeoutMs,
        allowedCommands: ALLOWED_COMMAND_LIST,
      },
      backingServices: {
        database,
        coordination,
        temporal,
        codeHost,
      },
      codeHost: this.deps.projects ? this.deps.projects.codeHost.kind : null,
      activeWorkerCount: activeWorkerTaskIds.length,
      activeWorkerTaskIds,
    };
  }
}
