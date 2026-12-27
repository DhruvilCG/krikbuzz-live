import type { NextFunction, Request, Response } from 'express';
import { authenticate, type PublicUser } from '../services/auth/authService';
import { forbidden, unauthorized } from '../utils/errors';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: PublicUser } }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) throw unauthorized();
  req.user = await authenticate(token);
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (req.user?.role !== 'ADMIN') throw forbidden('Administrator access is required.');
  next();
}
