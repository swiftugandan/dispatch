import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { logger } from '../infra/logger.ts';
import { createAgentActivities, type AgentActivityDeps } from './activities.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PREBUNDLED_WORKFLOW_PATH = path.resolve(
  __dirname,
  '../../dist/temporal-workflow-bundle.js',
);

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
  const usePrebundled = fs.existsSync(PREBUNDLED_WORKFLOW_PATH);
  const workflowOption = usePrebundled
    ? { workflowBundle: { codePath: PREBUNDLED_WORKFLOW_PATH } }
    : { workflowsPath: path.resolve(__dirname, 'workflows.ts') };

  const worker = await Worker.create({
    connection,
    namespace: config.temporalNamespace,
    taskQueue: config.temporalTaskQueue,
    ...workflowOption,
    activities,
    maxConcurrentActivityTaskExecutions: config.workerMaxConcurrentActivities,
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
