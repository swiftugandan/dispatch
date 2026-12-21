import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { bundleWorkflowCode } from '@temporalio/worker';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_WORKFLOW_BUNDLE_PATH = path.resolve(
  __dirname,
  '../../dist/temporal-workflow-bundle.js',
);

export async function buildTemporalWorkflowBundle(
  outPath = DEFAULT_WORKFLOW_BUNDLE_PATH,
): Promise<string> {
  const { code } = await bundleWorkflowCode({
    workflowsPath: path.resolve(__dirname, 'workflows.ts'),
  });
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, code, 'utf8');
  return outPath;
}

const isDirectEntry =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;

if (isDirectEntry) {
  buildTemporalWorkflowBundle()
    .then((outPath) => {
      console.log(`Bundled Temporal workflows -> ${outPath}`);
    })
    .catch((err) => {
      console.error('Failed to bundle Temporal workflows:', err);
      process.exit(1);
    });
}
