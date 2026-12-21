import { getBackendInfo } from 'libfx/node';
import { ALLOWED_COMMAND_LIST, WORKSPACE_LIMITS } from '@dispatch/contracts';
import type { DatabaseStore } from '@dispatch/db';
import {
  buildPublicRuntimeConfig,
  renderRuntimeConfigScript,
  type CoordinationStore,
  type ServerConfig,
  type WorkspaceObjectStore,
} from '@dispatch/platform';
import type { TemporalOrchestrator } from '@dispatch/runtime';
import type { AuthenticatedUser } from '../auth/localAuth.js';

export interface AdminServiceDeps {
  config: ServerConfig;
  db: DatabaseStore | null;
  coord: CoordinationStore | null;
  temporal: TemporalOrchestrator | null;
  objectStore: WorkspaceObjectStore | null;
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
            objectStorage: false,
          },
        },
      };
    }

    const [database, coordination, temporal, objectStorage] = await Promise.all([
      this.deps.db ? this.deps.db.ping().catch(() => false) : Promise.resolve(false),
      this.deps.coord ? this.deps.coord.ping().catch(() => false) : Promise.resolve(false),
      this.deps.temporal ? this.deps.temporal.ping().catch(() => false) : Promise.resolve(false),
      this.deps.objectStore
        ? this.deps.objectStore.ping().catch(() => false)
        : Promise.resolve(false),
    ]);

    const ready = database && coordination && temporal && objectStorage;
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
          objectStorage,
        },
      },
    };
  }

  async getAdminStatus(user: AuthenticatedUser) {
    const activePrefix = `dispatch:active:${user.uid}:`;
    const [backend, database, coordination, temporal, objectStorage, activeKeys] =
      await Promise.all([
        this.readBackendInfo(),
        this.deps.db ? this.deps.db.ping().catch(() => false) : Promise.resolve(false),
        this.deps.coord ? this.deps.coord.ping().catch(() => false) : Promise.resolve(false),
        this.deps.temporal ? this.deps.temporal.ping().catch(() => false) : Promise.resolve(false),
        this.deps.objectStore
          ? this.deps.objectStore.ping().catch(() => false)
          : Promise.resolve(false),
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
        maxTotalBytes: WORKSPACE_LIMITS.maxTotalBytes,
        maxFiles: WORKSPACE_LIMITS.maxFiles,
        defaultTimeoutMs: WORKSPACE_LIMITS.defaultTimeoutMs,
        maxTimeoutMs: WORKSPACE_LIMITS.maxTimeoutMs,
        allowedCommands: ALLOWED_COMMAND_LIST,
      },
      backingServices: {
        database,
        coordination,
        temporal,
        objectStorage,
      },
      activeWorkerCount: activeWorkerTaskIds.length,
      activeWorkerTaskIds,
    };
  }
}
