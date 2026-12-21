import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApp } from './server/app.ts';
import { clearPendingMcpApprovals } from './server/mcpGuard.ts';
import { clearPendingMcpOAuthStates } from './server/mcpOAuth.ts';
import { getVaultPersistenceMode } from './server/mcpVault.ts';
import { cleanupAllSandboxProcesses } from './server/workspaceSandbox.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;

function validateServerEnvironment(): void {
  const warnings: string[] = [];
  if (!process.env.GEMINI_API_KEY?.trim() && !process.env.API_KEY?.trim()) {
    warnings.push('GEMINI_API_KEY is not set; agent execution routes will return configuration errors.');
  }
  if (getVaultPersistenceMode() !== 'encrypted_vault') {
    warnings.push('MCP_VAULT_SECRET is not set; MCP credentials will use ephemeral session memory.');
  }
  for (const warning of warnings) {
    console.warn(`[dispatch startup] ${warning}`);
  }
}

async function startServer() {
  validateServerEnvironment();
  const { app, rateLimiter, activeTurns } = createApp();

  // Mount Vite middleware in dev, or serve dist in production
  const isProd = process.env.NODE_ENV === 'production';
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

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dispatch server listening on http://localhost:${PORT}`);
  });

  const handleShutdown = () => {
    clearPendingMcpApprovals('Server shutting down.');
    clearPendingMcpOAuthStates();
    activeTurns.clear();
    rateLimiter.reset();
    cleanupAllSandboxProcesses();
    const forceTimer = setTimeout(() => process.exit(1), 5000);
    forceTimer.unref?.();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();
  };
  process.once('SIGTERM', handleShutdown);
  process.once('SIGINT', handleShutdown);
}

startServer().catch((err) => {
  clearPendingMcpApprovals('Server startup failed.');
  clearPendingMcpOAuthStates();
  cleanupAllSandboxProcesses();
  console.error('Failed to start server:', err);
  process.exit(1);
});
