import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { isDatabaseUnavailable } from '../utils/prisma';
import { AppError } from '../utils/errors';
import { logger } from '../utils/logger';

export { isDatabaseUnavailable };
let lastOutageLog = 0;

export function notFoundHandler(req: Request, _res: Response) {
  throw new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`);
}

/** Single place where errors become responses: { error: { code, message, details? } }. */
export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err);
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return void res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: details[0]?.message ?? 'Invalid request.', details } });
  }
  if (err instanceof AppError) {
    if (err.retryAfterMs) res.setHeader('Retry-After', Math.max(1, Math.ceil(err.retryAfterMs / 1000)));
    return void res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details !== undefined && { details: err.details }) } });
  }
  const http = err as { status?: number; type?: string };
  if (http.type === 'entity.parse.failed') return void res.status(400).json({ error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON.' } });
  if (http.type === 'entity.too.large') return void res.status(413).json({ error: { code: 'TOO_LARGE', message: 'The request body is too large.' } });
  if (err instanceof URIError) return void res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed URL.' } });
  if (isDatabaseUnavailable(err)) {
    if (Date.now() - lastOutageLog > 10_000) { lastOutageLog = Date.now(); logger.warn({ path: req.path }, 'database unavailable; answering 503'); }
    res.setHeader('Retry-After', 5);
    return void res.status(503).json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'The service is temporarily unavailable. Please try again in a moment.' } });
  }
  logger.error({ err, path: req.path }, 'unhandled request error');
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' } });
}
