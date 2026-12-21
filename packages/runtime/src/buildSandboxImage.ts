import path from 'node:path';
import { buildUnkernelImage } from './unkernelImage.js';

// Usage: node dist/buildSandboxImage.js [output-dir]   (default: $SANDBOX_IMAGE_DIR or .sandbox-image)
const dir = path.resolve(process.argv[2] ?? process.env['SANDBOX_IMAGE_DIR'] ?? '.sandbox-image');
await buildUnkernelImage(dir, (message) => console.log(`[sandbox-image] ${message}`));
console.log(`[sandbox-image] ready in ${dir}`);
console.log(`[sandbox-image] set SANDBOX_IMAGE_DIR=${dir} to use it`);
process.exit(0);
