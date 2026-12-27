import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { allowedOrigins, env, isProd } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/errors';
import { rateLimit } from './middleware/rateLimit';
import { api } from './routes';
import { logger } from './utils/logger';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'], mediaSrc: ["'self'", 'blob:'], connectSrc: ["'self'", 'ws:', 'wss:', 'blob:'], workerSrc: ["'self'", 'blob:'],
        upgradeInsecureRequests: null,
      },
    },
  }));
  app.use(cors({ origin: allowedOrigins, methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'], maxAge: 600 }));
  app.use(compression());
  app.use(pinoHttp({ logger, autoLogging: { ignore: (r) => r.url === '/api/health' }, customLogLevel: (_q, r, e) => (r.statusCode === 503 ? 'debug' : e || r.statusCode >= 500 ? 'error' : 'debug') }));
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', rateLimit('api', 3000, 60_000), api);
  app.use('/api', notFoundHandler);

  // In production the API also serves the built client, so one process is the whole product.
  const client = join(dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  if (isProd && existsSync(client)) {
    app.use('/assets', express.static(join(client, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(client, { maxAge: 0 }));
    app.get(/^(?!\/(api|ws|socket\.io)).*/, (_req, res) => res.sendFile(join(client, 'index.html')));
  }
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
