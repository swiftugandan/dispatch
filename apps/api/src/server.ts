import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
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
} from '@dispatch/runtime';
import { createApp } from './app.js';

async function main() {
  const config = loadServerConfig({ ...process.env, DISPATCH_ROLE: 'api' });
  const telemetry = initTelemetry({
    otelServiceName: config.otelServiceName,
    otelExporterEndpoint: config.otelExporterEndpoint,
  });

  const db = config.databaseUrl ? createDrizzleDatabase(config.databaseUrl, {
    chiefModel: config.defaultChiefModel,
    workerModel: config.defaultWorkerModel,
  }) : null;
  if (db) {
    await db.migrate();
  }
  const coord = createCoordinationStore(config);
  const codeHost = createCodeHost(config);
  const projects = db && codeHost ? new ProjectService(db, codeHost, config) : null;
  const temporal = config.temporalAddress ? new TemporalClientOrchestrator(config) : null;
  const vault = db ? new PostgresMcpVaultStore(db, config.mcpCredentialKey) : null;

  const { app, markDraining } = createApp({
    config,
    db,
    coord,
    vault,
    temporal,
    projects,
  });

  const webDistDir = path.resolve(process.cwd(), 'apps/web/dist');
  if (fs.existsSync(webDistDir)) {
    app.use(express.static(webDistDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (
        req.path.startsWith('/api/') ||
        req.path.startsWith('/auth/') ||
        req.path.startsWith('/oauth/') ||
        req.path === '/runtime-config.js'
      ) {
        next();
        return;
      }
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  const metricsServer = await startInternalMetricsServer({
    metricsPort: config.metricsPort,
    metricsHost: config.metricsHost,
    metricsToken: config.metricsToken,
  });

  const httpServer = http.createServer(app);
  await new Promise<void>((resolve) => {
    httpServer.listen(config.port, '0.0.0.0', () => resolve());
  });

  logger.info('dispatch_api_started', {
    port: config.port,
    authMode: config.authMode,
    llmProvider: config.llmProvider,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('dispatch_api_shutdown_initiated', { signal });
    markDraining();

    if (config.shutdownDrainDelayMs > 0) {
      await new Promise((r) => setTimeout(r, config.shutdownDrainDelayMs));
    }

    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 10_000);
      httpServer.close(() => {
        clearTimeout(t);
        resolve();
      });
    });

    await closeLocalLlmProxy().catch(() => {});
    await telemetry.shutdown().catch(() => {});
    if (metricsServer) await metricsServer.close().catch(() => {});
    if (temporal) await temporal.close().catch(() => {});
    if (coord) await coord.close().catch(() => {});
    if (db) await db.close().catch(() => {});
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error('dispatch_api_boot_failed', { error: err });
  process.exit(1);
});
