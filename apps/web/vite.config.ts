import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const webRootDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const repoRootDir = path.resolve(webRootDir, '../..');

export default defineConfig(() => {
  return {
    root: webRootDir,
    plugins: [
      react(),
      tailwindcss(),
      // Copies apps/web/src/assets into apps/web/dist/src/assets so root-relative URLs
      // like "/src/assets/images/..." continue to resolve in production builds.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(webRootDir, 'dist');
          const srcAssets = path.resolve(webRootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    build: {
      outDir: path.resolve(webRootDir, 'dist'),
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/framer-motion') || id.includes('node_modules/motion-')) {
              return 'vendor-motion';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'vendor-icons';
            }
          },
        },
      },
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(webRootDir, 'src'),
        '@dispatch/contracts': path.resolve(repoRootDir, 'packages/contracts/src/index.ts'),
      },
    },
    server: {
      fs: {
        allow: [repoRootDir],
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
