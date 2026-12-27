import type { NextFunction, Request, Response } from 'express';
import { hit } from '../services/rateLimiter';
import { tooMany } from '../utils/errors';

/** Per-user when signed in, per-IP otherwise. */
export const rateLimit = (name: string, limit: number, windowMs: number) => async (req: Request, _res: Response, next: NextFunction) => {
  const result = await hit(`${name}:${req.user?.id ?? req.ip}`, limit, windowMs);
  if (!result.allowed) throw tooMany('Too many requests. Please slow down.', result.retryAfterMs);
  next();
};
