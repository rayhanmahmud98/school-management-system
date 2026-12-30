import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { env } from './config/env.ts';
import { requireCsrfProtection } from './middleware/csrf.ts';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.ts';
import { apiRouter } from './routes/index.ts';

export function createApp(): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Attach request identifier and baseline security headers.
  app.use((req, res, next) => {
    const incomingId = req.headers['x-request-id'];
    req.requestId =
      typeof incomingId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(incomingId)
        ? incomingId
        : crypto.randomUUID();

    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Strict origin allowlist CORS when explicitly configured (never wildcard with credentials).
  if (env.corsAllowedOrigins.length > 0) {
    app.use('/api', (req, res, next) => {
      const origin = req.headers.origin;
      if (typeof origin === 'string' && env.corsAllowedOrigins.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
      next();
    });
  }

  const defaultJsonParser = express.json({ limit: '1mb' });
  app.use((req, res, next) => {
    if (
      /^\/api\/(students|staff)\/[^/]+\/(photo|documents)\/?$/.test(req.path) ||
      /^\/api\/finance\/expenses\/[^/]+\/attachments\/?$/.test(req.path) ||
      /^\/api\/finance\/reconciliation\/sessions\/[^/]+\/attachments\/?$/.test(req.path) ||
      /^\/api\/finance\/imports\/payments\/preview\/?$/.test(req.path)
    ) {
      next();
      return;
    }
    defaultJsonParser(req, res, next);
  });
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(cookieParser());

  // Enforce CSRF checks on all state-changing API routes.
  app.use('/api', requireCsrfProtection);
  app.use('/api', apiRouter);

  // Return structured JSON 404 for unknown /api routes before SPA fallback.
  app.use('/api', notFoundHandler);
  app.use(errorHandler);

  return app;
}
