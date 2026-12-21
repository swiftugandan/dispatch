import dotenv from 'dotenv';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApp } from '@dispatch/api';
import { createDrizzleDatabase, type DatabaseStore } from '@dispatch/db';
import {
  createCoordinationStore,
  createWorkspaceObjectStore,
  initTelemetry,
  loadServerConfig,
  logger,
  startInternalMetricsServer,
  type CoordinationStore,
  type WorkspaceObjectStore,
} from '@dispatch/platform';
import {
  PostgresMcpVaultStore,
  TemporalClientOrchestrator,
  closeLocalLlmProxy,
  createSandboxExecutor,
  type TemporalOrchestrator,
} from '@dispatch/runtime';
import { startTemporalWorker, type RunningTemporalWorker } from '@dispatch/worker';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function bootstrap() {
  const config = loadServerConfig();
  const log = logger.child({ role: config.role });

  // Dedicated one-shot advisory-locked migration role (for init containers / CLI)
  if (config.role === 'migrate') {
    if (!config.databaseUrl) {
      throw new Error('DATABASE_URL is required when DISPATCH_ROLE=migrate.');
    }
    const migrateDb = createDrizzleDatabase(config.databaseUrl);
    try {
      await migrateDb.migrate();
    } finally {
      await migrateDb.close();
    }
    log.info('dispatch_migrations_complete');
    process.exit(0);
  }

  // 1. Initialize OpenTelemetry SDK (no-op when OTEL_EXPORTER_OTLP_ENDPOINT is unset)
  const telemetry = initTelemetry({
    otelServiceName: config.otelServiceName,
    otelExporterEndpoint: config.otelExporterEndpoint,
  });

  // 2. Initialize PostgreSQL via Drizzle ORM + advisory-locked migrations
  let db: DatabaseStore | null = null;
  if (config.databaseUrl) {
    db = createDrizzleDatabase(config.databaseUrl, {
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

  // 3. Initialize Redis / Upstash coordination store
  const coord: CoordinationStore | null = createCoordinationStore(config);
  if (coord) {
    log.info('coordination_initialized', {
      backend: config.redisUrl ? 'redis' : 'upstash',
    });
  } else {
    log.warn('coordination_not_configured', {
      hint: 'Set REDIS_URL (or UPSTASH_REDIS_REST_URL) for SSE streams, Pub/Sub, and distributed locks.',
    });
  }

  // 4. Initialize S3-compatible object storage (MinIO / S3 / GCS HMAC / R2)
  const objectStore: WorkspaceObjectStore | null = createWorkspaceObjectStore(config);
  if (objectStore) {
    log.info('object_storage_initialized', {
      bucket: config.objectStorageBucket,
      endpoint: config.objectStorageEndpoint || 'aws-default',
    });
  } else {
    log.warn('object_storage_not_configured', {
      hint: 'Set OBJECT_STORAGE_BUCKET and credentials (e.g. local MinIO) for task file artifacts.',
    });
  }

  // 5. Initialize Temporal Client Orchestrator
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

  // 6. Start isolated internal Prometheus metrics server (never mounted on public HTTP port)
  const metricsServer = await startInternalMetricsServer({
    metricsPort: config.metricsPort,
    metricsHost: config.metricsHost,
    metricsToken: config.metricsToken,
  });

  // 7. Start Temporal Worker when DISPATCH_ROLE is 'worker' or 'all'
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

  // 8. Start HTTP Server (full API + SPA for 'api'/'all', or lightweight probe server for 'worker')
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
        configFile: path.resolve(__dirname, 'apps/web/vite.config.ts'),
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(__dirname, 'apps/web/dist');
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
        metricsPort: config.metricsPort,
      });
    });
  }

  // 9. Ordered 12-Factor Graceful Shutdown Drain on SIGTERM / SIGINT
  let shuttingDown = false;
  const handleShutdown = async (signalName: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutdown_initiated', { signal: signalName });
    markDraining();

    const forceTimer = setTimeout(() => {
      log.error('shutdown_forced_timeout');
      process.exit(1);
    }, 20_000);
    forceTimer.unref?.();

    if (config.shutdownDrainDelayMs > 0) {
      await new Promise((r) => setTimeout(r, config.shutdownDrainDelayMs));
    }

    if (runningWorker) {
      await runningWorker.shutdown().catch(() => {});
    }
    if (httpServer) {
      await new Promise<void>((resolve) => {
        httpServer!.close(() => resolve());
        (httpServer as { closeAllConnections?: () => void }).closeAllConnections?.();
      });
    }
    await closeLocalLlmProxy().catch(() => {});
    // Flush OTel spans BEFORE closing backing pools
    await telemetry.shutdown().catch(() => {});
    if (metricsServer) {
      await metricsServer.close().catch(() => {});
    }
    await Promise.allSettled([temporal?.close(), coord?.close(), db?.close()]);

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
