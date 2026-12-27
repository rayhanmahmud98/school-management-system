import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApp } from './app.ts';
import { env } from './config/env.ts';
import { closePool } from './db/pool.ts';
import { logger } from './lib/logger.ts';
import { errorHandler } from './middleware/errorHandler.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function startServer(): Promise<void> {
  const app = createApp();

  if (env.isProduction) {
    const clientDistDir = path.join(rootDir, 'dist', 'client');
    app.use(express.static(clientDistDir));
    app.use(async (req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        next();
        return;
      }
      try {
        const indexPath = path.join(clientDistDir, 'index.html');
        const html = await fs.readFile(indexPath, 'utf-8');
        res.status(200).setHeader('Content-Type', 'text/html').end(html);
      } catch (error) {
        next(error);
      }
    });
  } else {
    const vite = await createViteServer({
      root: rootDir,
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(vite.middlewares);

    app.use(async (req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        next();
        return;
      }
      try {
        const templatePath = path.join(rootDir, 'index.html');
        const rawTemplate = await fs.readFile(templatePath, 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
        res.status(200).setHeader('Content-Type', 'text/html').end(transformed);
      } catch (error) {
        vite.ssrFixStacktrace(error as Error);
        next(error);
      }
    });
  }

  app.use(errorHandler);

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info('Server started', {
      host: '0.0.0.0',
      port: env.PORT,
      mode: env.NODE_ENV,
    });
  });

  const shutdown = async (signal: string) => {
    logger.info('Graceful shutdown initiated', { signal });
    server.close(async () => {
      await closePool();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

startServer().catch((error) => {
  logger.error('Failed to start server', {
    error: error instanceof Error ? error.message : 'Unknown error',
  });
  process.exit(1);
});
