import http from 'http';
import { createDrizzleDatabase } from '@dispatch/db';
import {
  createCoordinationStore,
  initTelemetry,
  loadServerConfig,
  logger,
  startInternalMetricsServer,
} from '@dispatch/platform';
import {
  PostgresMcpVaultStore,
  ProjectService,
  TemporalClientOrchestrator,
  closeLocalLlmProxy,
  createCodeHost,
  createSandboxExecutor,
} from '@dispatch/runtime';
import { startTemporalWorker } from './worker.js';

async function main() {
  const config = loadServerConfig({ ...process.env, DISPATCH_ROLE: 'worker' });
  const telemetry = initTelemetry({
    otelServiceName: config.otelServiceName,
    otelExporterEndpoint: config.otelExporterEndpoint,
  });

  if (!config.databaseUrl) {
    throw new Error('DATABASE_URL is required for @dispatch/worker.');
  }
  const db = createDrizzleDatabase(config.databaseUrl, {
    chiefModel: config.defaultChiefModel,
    workerModel: config.defaultWorkerModel,
  });
  await db.migrate();
  const coord = createCoordinationStore(config);
  const vault = new PostgresMcpVaultStore(db, config.mcpCredentialKey);
  if (!coord) {
    throw new Error('Redis is required for @dispatch/worker.');
  }

  const sandbox = createSandboxExecutor(config.sandboxRuntime, {
    imageDir: config.sandboxImageDir,
  });
  const codeHost = createCodeHost(config);
  const projects = codeHost ? new ProjectService(db, codeHost, config) : null;
  const temporal = new TemporalClientOrchestrator(config);
  const worker = await startTemporalWorker({ config, db, coord, vault, sandbox, projects, temporal });

  let draining = false;
  const bootTimeMs = Date.now();
  const healthServer = http.createServer(async (req, res) => {
    if (req.url === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          ok: true,
          role: 'worker',
          sandboxRuntime: config.sandboxRuntime,
          uptimeSeconds: Math.floor((Date.now() - bootTimeMs) / 1000),
        }),
      );
      return;
    }
    if (req.url === '/api/ready') {
      if (draining) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, status: 'draining' }));
        return;
      }
      const [database, coordination] = await Promise.all([
        db.ping().catch(() => false),
        coord.ping().catch(() => false),
      ]);
      const ok = database && coordination;
      res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok, status: ok ? 'ready' : 'not_ready', role: 'worker' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    healthServer.listen(config.port, '0.0.0.0', () => resolve());
  });

  const metricsServer = await startInternalMetricsServer({
    metricsPort: config.metricsPort,
    metricsHost: config.metricsHost,
    metricsToken: config.metricsToken,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    draining = true;
    logger.info('dispatch_worker_shutdown_initiated', { signal });

    if (config.shutdownDrainDelayMs > 0) {
      await new Promise((r) => setTimeout(r, config.shutdownDrainDelayMs));
    }

    await worker.shutdown().catch(() => {});
    await temporal.close().catch(() => {});
    await new Promise<void>((resolve) => healthServer.close(() => resolve()));
    await closeLocalLlmProxy().catch(() => {});
    await telemetry.shutdown().catch(() => {});
    if (metricsServer) await metricsServer.close().catch(() => {});
    await coord.close().catch(() => {});
    await db.close().catch(() => {});
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error('dispatch_worker_boot_failed', { error: err });
  process.exit(1);
});
