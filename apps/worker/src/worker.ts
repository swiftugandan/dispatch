import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { logger } from '@dispatch/platform';
import { createAgentActivities, type AgentActivityDeps } from './activities.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolveWorkflowBundlePath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'packages/workflows/dist/temporal-workflow-bundle.js'),
    path.resolve(__dirname, '../../../packages/workflows/dist/temporal-workflow-bundle.js'),
    path.resolve(process.cwd(), 'dist/temporal-workflow-bundle.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

export function resolveDevWorkflowsPath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'packages/workflows/src/workflows.ts'),
    path.resolve(__dirname, '../../../packages/workflows/src/workflows.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

export interface RunningTemporalWorker {
  shutdown(): Promise<void>;
}

export async function startTemporalWorker(
  deps: AgentActivityDeps,
): Promise<RunningTemporalWorker> {
  const { config } = deps;
  if (!config.temporalAddress) {
    throw new Error('TEMPORAL_ADDRESS is required to start the Temporal worker.');
  }

  const connection = await NativeConnection.connect({
    address: config.temporalAddress,
    ...(config.temporalTls ? { tls: true } : {}),
    ...(config.temporalApiKey ? { apiKey: config.temporalApiKey } : {}),
  });

  const activities = createAgentActivities(deps);
  const prebundledPath = resolveWorkflowBundlePath();
  const usePrebundled = fs.existsSync(prebundledPath);
  const workflowOption = usePrebundled
    ? { workflowBundle: { codePath: prebundledPath } }
    : { workflowsPath: resolveDevWorkflowsPath() };

  const worker = await Worker.create({
    connection,
    namespace: config.temporalNamespace,
    taskQueue: config.temporalTaskQueue,
    ...workflowOption,
    activities,
    maxConcurrentActivityTaskExecutions: config.workerMaxConcurrentActivities,
    // On SIGTERM running steps are cancelled and get this long to save their progress to the
    // project before the process exits; another worker then continues from that save.
    shutdownGraceTime: '8s',
  });

  const runPromise = worker.run().catch((err) => {
    logger.error('temporal_worker_crashed', { error: err });
  });

  logger.info('temporal_worker_started', {
    address: config.temporalAddress,
    namespace: config.temporalNamespace,
    taskQueue: config.temporalTaskQueue,
    maxConcurrentActivities: config.workerMaxConcurrentActivities,
    sandboxRuntime: config.sandboxRuntime,
    codeHost: deps.projects ? deps.projects.codeHost.kind : 'none',
    workflowBundleMode: usePrebundled ? 'prebundled' : 'runtime_dev',
  });

  let closed = false;
  return {
    async shutdown() {
      if (closed) return;
      closed = true;
      logger.info('temporal_worker_draining');
      worker.shutdown();
      await runPromise;
      await connection.close().catch(() => {});
      logger.info('temporal_worker_stopped');
    },
  };
}
