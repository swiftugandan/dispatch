import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApp } from './server/app.ts';
import { loadServerConfig } from './server/infra/config.ts';
import {
  RedisCoordinationStore,
  UpstashCoordinationStore,
  type CoordinationStore,
} from './server/infra/coordination.ts';
import { PostgresDatabaseStore, type DatabaseStore } from './server/infra/database.ts';
import { closeLocalLlmProxy } from './server/infra/llmProvider.ts';
import { logger } from './server/infra/logger.ts';
import { S3WorkspaceObjectStore, type WorkspaceObjectStore } from './server/infra/objectStorage.ts';
import { createSandboxExecutor } from './server/infra/sandboxExecutor.ts';
import { PostgresMcpVaultStore } from './server/mcpVault.ts';
import { TemporalClientOrchestrator, type TemporalOrchestrator } from './server/temporal/client.ts';
import { startTemporalWorker, type RunningTemporalWorker } from './server/temporal/worker.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function bootstrap() {
  const config = loadServerConfig();
  const log = logger.child({ role: config.role });

  // 1. Initialize PostgreSQL store (if DATABASE_URL is configured)
  let db: DatabaseStore | null = null;
  if (config.databaseUrl) {
    db = new PostgresDatabaseStore(config.databaseUrl, {
      chiefModel: config.defaultChiefModel,
      workerModel: config.defaultWorkerModel,
    });
    try {
      await db.migrate();
      log.info('postgres_migrated');
    } catch (err) {
      log.error('postgres_migration_failed', { error: err });
    }
  } else {
    log.warn('postgres_not_configured', {
      hint: 'Set DATABASE_URL to enable durable local PostgreSQL storage.',
    });
  }

  // 2. Initialize Redis / Upstash coordination store
  let coord: CoordinationStore | null = null;
  if (config.redisUrl) {
    coord = new RedisCoordinationStore(config.redisUrl);
    log.info('coordination_initialized', { backend: 'redis' });
  } else if (config.upstashRedisRestUrl && config.upstashRedisRestToken) {
    coord = new UpstashCoordinationStore(
      config.upstashRedisRestUrl,
      config.upstashRedisRestToken,
    );
    log.info('coordination_initialized', { backend: 'upstash' });
  } else {
    log.warn('coordination_not_configured', {
      hint: 'Set REDIS_URL (or UPSTASH_REDIS_REST_URL) for SSE streams, Pub/Sub, and distributed locks.',
    });
  }

  // 3. Initialize S3-compatible object storage (MinIO / S3 / GCS HMAC / R2)
  let objectStore: WorkspaceObjectStore | null = null;
  if (
    config.objectStorageBucket &&
    config.objectStorageAccessKeyId &&
    config.objectStorageSecretAccessKey
  ) {
    objectStore = new S3WorkspaceObjectStore({
      endpoint: config.objectStorageEndpoint || undefined,
      region: config.objectStorageRegion,
      bucket: config.objectStorageBucket,
      accessKeyId: config.objectStorageAccessKeyId,
      secretAccessKey: config.objectStorageSecretAccessKey,
      forcePathStyle: config.objectStorageForcePathStyle,
    });
    log.info('object_storage_initialized', {
      bucket: config.objectStorageBucket,
      endpoint: config.objectStorageEndpoint || 'aws-default',
    });
  } else {
    log.warn('object_storage_not_configured', {
      hint: 'Set OBJECT_STORAGE_BUCKET and credentials (e.g. local MinIO) for task file artifacts.',
    });
  }

  // 4. Initialize Temporal Client Orchestrator
  let temporal: TemporalOrchestrator | null = null;
  if (config.temporalAddress) {
    temporal = new TemporalClientOrchestrator(config);
    log.info('temporal_client_initialized', {
      address: config.temporalAddress,
      namespace: config.temporalNamespace,
      taskQueue: config.temporalTaskQueue,
    });
  } else {
    log.warn('temporal_not_configured', {
      hint: 'Set TEMPORAL_ADDRESS (e.g. temporal:7233) to run durable specialist workflows.',
    });
  }

  const vault = db ? new PostgresMcpVaultStore(db, config.mcpCredentialKey) : null;

  // 5. Start Temporal Worker when DISPATCH_ROLE is 'worker' or 'all'
  let runningWorker: RunningTemporalWorker | null = null;
  const shouldRunWorker = config.role === 'worker' || config.role === 'all';
  if (shouldRunWorker) {
    if (config.temporalAddress && db && coord && vault && objectStore) {
      const sandbox = createSandboxExecutor(config.sandboxRuntime, objectStore);
      try {
        runningWorker = await startTemporalWorker({
          config,
          db,
          coord,
          vault,
          sandbox,
        });
      } catch (err) {
        log.error('temporal_worker_start_failed', { error: err });
        if (config.role === 'worker') {
          throw err;
        }
      }
    } else if (config.role === 'worker') {
      throw new Error(
        'DISPATCH_ROLE=worker requires DATABASE_URL, REDIS_URL, TEMPORAL_ADDRESS, and OBJECT_STORAGE_* environment variables.',
      );
    }
  }

  // 6. Start HTTP Server (full API + SPA for 'api'/'all', or lightweight probe server for 'worker')
  let httpServer: http.Server | null = null;
  let markDraining = () => {};

  if (config.role === 'worker') {
    let draining = false;
    markDraining = () => {
      draining = true;
    };
    const probeApp = express();
    probeApp.disable('x-powered-by');
    probeApp.get('/api/health', (_req, res) => {
      res.json({ ok: true, role: 'worker', sandboxRuntime: config.sandboxRuntime });
    });
    probeApp.get('/api/ready', async (_req, res) => {
      if (draining || !runningWorker) {
        res.status(503).json({ ok: false, role: 'worker', status: 'draining' });
        return;
      }
      res.json({ ok: true, role: 'worker', status: 'ready' });
    });
    httpServer = probeApp.listen(config.port, '0.0.0.0', () => {
      log.info('worker_probe_server_listening', { port: config.port });
    });
  } else {
    const created = createApp({
      config,
      db,
      coord,
      vault,
      temporal,
      objectStore,
    });
    markDraining = created.markDraining;
    const { app } = created;

    const isProd = config.nodeEnv === 'production';
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(__dirname, 'dist');
      app.use(
        '/assets',
        express.static(path.join(distDir, 'assets'), {
          maxAge: '1y',
          immutable: true,
        }),
      );
      app.use(
        express.static(distDir, {
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('.html')) {
              res.setHeader('Cache-Control', 'no-cache');
            }
          },
        }),
      );
      app.get('*', (_req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }

    httpServer = app.listen(config.port, '0.0.0.0', () => {
      log.info('server_listening', {
        port: config.port,
        appUrl: config.appUrl,
        authMode: config.authMode,
        llmProvider: config.llmProvider,
        sandboxRuntime: config.sandboxRuntime,
        offlineMode: config.offlineMode,
      });
    });
  }

  // 7. 12-Factor Graceful Shutdown Drain on SIGTERM / SIGINT
  let shuttingDown = false;
  const handleShutdown = async (signalName: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutdown_initiated', { signal: signalName });
    markDraining();

    const forceTimer = setTimeout(() => {
      log.error('shutdown_forced_timeout');
      process.exit(1);
    }, 15_000);
    forceTimer.unref?.();

    if (runningWorker) {
      await runningWorker.shutdown().catch(() => {});
    }
    if (httpServer) {
      await new Promise<void>((resolve) => {
        httpServer!.close(() => resolve());
        (httpServer as { closeAllConnections?: () => void }).closeAllConnections?.();
      });
    }
    await Promise.allSettled([
      closeLocalLlmProxy(),
      temporal?.close(),
      coord?.close(),
      db?.close(),
    ]);

    clearTimeout(forceTimer);
    log.info('shutdown_complete');
    process.exit(0);
  };

  process.once('SIGTERM', () => void handleShutdown('SIGTERM'));
  process.once('SIGINT', () => void handleShutdown('SIGINT'));
}

bootstrap().catch((err) => {
  logger.error('server_bootstrap_failed', { error: err });
  process.exit(1);
});
